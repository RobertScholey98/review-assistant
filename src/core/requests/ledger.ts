import { digest } from "../decisions/ranges";
import type { DatabaseSync } from "node:sqlite";
import type { AgentChoice, ChainN, ItemId, ReviewId } from "../types";
import type { CoordinatedRequest, RequestRef } from "../coordination/types";
import { RequestBook } from "./book";
import type { Target } from "./types";
import type { ReportInput } from "./report";
import { ref, type Report } from "./types";

export type Submission = {
  review: ReviewId;
  assignment: number;
  attempt: number;
  run: string;
  chain: ChainN;
  raw: string;
  errors: string[];
  valid: Report[];
  agent: AgentChoice;
  head: string;
};

/** Immutable assignment membership is separate from the set still owed on
 * a particular attempt. A retry cannot enrol a later message by association. */
export class Ledger {
  readonly #db: DatabaseSync;
  readonly #parts: RequestBook;
  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#parts = new RequestBook(db);
  }

  freeze(id: number, r: RequestRef) {
    for (const p of this.#parts.forChain(r.review, r.chain))
      if (p.seq === r.seq && p.state === "open") {
        this.#db.prepare("INSERT INTO assignment_part VALUES (?,?,?,?,?)").run(id, r.review, p.key, p.version, JSON.stringify(p.targets));
      }
  }
  outstanding(assignment: number) {
    return this.#db
      .prepare(
        `SELECT f.key,p.chain_n,p.seq,p.version,p.review_id,coalesce(p.fragment,e.text) AS quote,f.scope_json
      FROM assignment_part f JOIN request_part p USING(review_id,key)
      JOIN chain_entry e USING(review_id,chain_n,seq)
      JOIN coordination_request q USING(review_id,chain_n,seq)
      WHERE f.assignment=? AND p.state='open' AND q.passed_over=0
      AND coalesce(q.outcome,'') NOT IN ('changed','unchanged','asked','committed','resolved','superseded','cancelled','acknowledged')
      AND NOT EXISTS (SELECT 1 FROM part_result r WHERE r.assignment=f.assignment AND r.key=p.key
        AND r.outcome IN ('changed','satisfied','unchanged','question'))
      ORDER BY p.chain_n,p.seq,p.ordinal`,
      )
      .all(assignment)
      .map((r) => ({
        key: String(r.key),
        chain: Number(r.chain_n) as ChainN,
        seq: Number(r.seq),
        version: Number(r.version),
        review: r.review_id as ReviewId,
        quote: String(r.quote),
        items: (JSON.parse(String(r.scope_json)) as { item: ItemId }[]).map((t) => t.item),
      }));
  }
  bind(id: number, attempt: number) {
    const insert = this.#db.prepare("INSERT INTO part_attempt VALUES (?,?,?,?,?)");
    for (const p of this.outstanding(id)) insert.run(id, attempt, p.review, p.key, p.version);
  }
  keys(id: number, attempt: number) {
    return this.#db
      .prepare("SELECT key FROM part_attempt WHERE assignment=? AND attempt=? ORDER BY key")
      .all(id, attempt)
      .map((r) => String(r.key));
  }
  // A reply on a previous partial attempt is history, not the answer to
  // the remaining keys on this run.
  owesOnRetry(id: number, chain: ChainN, seq: number) {
    return !!this.#db
      .prepare(
        `SELECT 1 FROM part_attempt p JOIN request_part r USING(review_id,key)
      JOIN coordination_request q ON q.assignment_id=p.assignment AND q.chain_n=r.chain_n AND q.seq=r.seq
      JOIN coordination_attempt t ON t.assignment_id=p.assignment AND t.n=p.attempt
      JOIN coordination_assignment a ON a.id=p.assignment AND a.state='working'
      WHERE p.assignment=? AND r.chain_n=? AND r.seq=? AND p.attempt>1 AND t.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM part_result v WHERE v.assignment=p.assignment AND v.attempt<p.attempt
        AND v.key=p.key AND v.reply_chain=q.chain_n AND v.reply_seq=q.reply_seq)
      AND NOT EXISTS(SELECT 1 FROM writer_report w WHERE w.assignment=p.assignment AND w.attempt=p.attempt AND w.status<>'invalid')`,
      )
      .get(id, chain, seq);
  }
  nothingToRepeat(id: number) {
    return !!this.#db.prepare("SELECT 1 FROM assignment_part WHERE assignment=?").get(id) && !this.outstanding(id).length;
  }

  scopeChange(id: number) {
    const frozen = this.#db
      .prepare(
        `SELECT p.review_id,p.key,p.version,p.state,f.scope_json,f.version AS expected
      FROM assignment_part f JOIN request_part p USING(review_id,key)
      JOIN coordination_request q USING(review_id,chain_n,seq)
      WHERE f.assignment=? AND q.passed_over=0 AND p.state IN ('open','superseded')
      AND NOT EXISTS(SELECT 1 FROM part_result x WHERE x.assignment=f.assignment AND x.key=f.key
        AND x.outcome IN ('changed','satisfied','unchanged','question'))`,
      )
      .all(id);
    const changed = frozen.flatMap((row) => {
      const review = row.review_id as ReviewId;
      const targets = JSON.parse(String(row.scope_json)) as Target[];
      const current = this.#parts.get(review, String(row.key))!;
      if (
        row.state === "open" &&
        row.version === row.expected &&
        digest(this.#parts.targetScope(review, current.targets)) === digest(this.#parts.targetScope(review, targets))
      )
        return [];
      return [{ current, prior: targets }];
    });
    if (!changed.length) return;
    const checkpoint = this.#db
      .prepare(
        `SELECT (SELECT max(id) FROM coordination_hold WHERE assignment_id=?) AS hold,
      (SELECT max(n) FROM coordination_attempt WHERE assignment_id=?) AS attempt`,
      )
      .get(id, id);
    const token = digest([id, checkpoint, changed]);
    const items = [...new Map(changed.flatMap(({ current }) => current.targets.map((t) => [t.item, t.current] as const)))].map(
      ([item, revision]) => ({ item, revision }),
    );
    const blocked = changed.some(
      ({ current, prior }) =>
        current.state !== "open" || current.targets.some((t) => !t.current) || (prior.length > 0 && !current.targets.length),
    );
    return { token, items, blocked, changed };
  }

  /** Keep membership fixed. Only a reviewer who saw the updated targets can
   * advance the scope. Include the newly linked paths in checkout protection. */
  confirm(id: number, change: NonNullable<ReturnType<Ledger["scopeChange"]>>) {
    for (const { current } of change.changed) {
      this.#db
        .prepare("UPDATE assignment_part SET version=?,scope_json=? WHERE assignment=? AND key=?")
        .run(current.version, JSON.stringify(current.targets), id, current.key);
      const q = this.#db
        .prepare("SELECT review_id, files_json FROM coordination_request WHERE assignment_id=? AND chain_n=? AND seq=?")
        .get(id, current.chain, current.seq)!;
      if (!q.files_json) continue;
      const paths: string[] = JSON.parse(String(q.files_json));
      if (!paths.length) continue;
      for (const t of current.targets) {
        const row = this.#db
          .prepare("SELECT content_json FROM item_revision WHERE review_id=? AND item_id=? AND n=?")
          .get(q.review_id!, t.item, t.current);
        if (row) paths.push(...JSON.parse(String(row.content_json)).files);
      }
      this.#db
        .prepare("UPDATE coordination_request SET files_json=? WHERE assignment_id=? AND chain_n=? AND seq=?")
        .run(JSON.stringify([...new Set(paths)]), id, current.chain, current.seq);
    }
  }

  previous(id: number, attempt: number) {
    return this.#db.prepare("SELECT * FROM writer_report WHERE assignment=? AND attempt=?").get(id, attempt);
  }
  skipRepair(id: number, attempt: number) {
    this.#db.prepare("UPDATE writer_report SET status='disputed' WHERE assignment=? AND attempt=? AND status='invalid'").run(id, attempt);
  }
  pending() {
    return this.#db
      .prepare(
        `SELECT w.* FROM writer_report w JOIN coordination_assignment a ON a.id=w.assignment
      WHERE w.status='invalid' AND a.state IN ('attention','done') AND w.job IS NULL`,
      )
      .all();
  }
  attach(id: number, attempt: number, job: number) {
    this.#db.prepare("UPDATE writer_report SET job=? WHERE assignment=? AND attempt=? AND job IS NULL").run(job, id, attempt);
  }
  save(data: Submission, reply: number | null, at: string, repair = false) {
    const { review, assignment: id, attempt, run, chain, raw, errors, valid, agent, head } = data;
    const state = repair ? "repaired" : errors.length ? "invalid" : "accepted";
    if (!repair)
      this.#db
        .prepare(
          `INSERT INTO writer_report VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)
      ON CONFLICT(assignment,attempt) DO UPDATE SET raw=excluded.raw,errors_json=excluded.errors_json,status=excluded.status,
      at=excluded.at,head=excluded.head WHERE writer_report.status='invalid'`,
        )
        .run(id, attempt, review, run, chain, raw, JSON.stringify(errors), state, at, JSON.stringify(agent), head);
    if (repair) this.#db.prepare("UPDATE writer_report SET status='repaired' WHERE assignment=? AND attempt=?").run(id, attempt);
    const insert = this.#db.prepare(`INSERT OR REPLACE INTO part_result VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const p of valid) {
      insert.run(
        id,
        attempt,
        review,
        p.key,
        run,
        reply,
        chain,
        p.outcome,
        p.reason,
        JSON.stringify(p.commits),
        JSON.stringify(p.items ?? []),
        at,
      );
      const part = this.#parts.get(review, p.key)!;
      // Only an explicit, complete report can move an initial target. A
      // reviewer correction takes precedence over any writer suggestion.
      if (
        reply &&
        p.items !== undefined &&
        part.state === "open" &&
        part.version === 1 &&
        part.origin !== "reviewer" &&
        p.items.join() !== part.targets.map((t) => t.item).join()
      )
        this.#parts.retarget(review, part, p.items, at, "writer");
    }
    if (reply)
      this.#db
        .prepare("UPDATE entry_source SET reply_to=? WHERE review_id=? AND chain_n=? AND seq=?")
        .run(valid.map((p) => p.key).join(","), review, chain, reply);
  }

  /** Aggregate fields serve older readers. They cannot convey partial credit. */
  account(request: CoordinatedRequest, commits: ReadonlySet<string>) {
    const parts = this.#parts.forChain(request.review, request.chain).filter((p) => p.seq === request.seq && p.state === "open");
    if (!parts.length) return;
    const reports = parts.flatMap((p) => (p.report?.assignment === request.assignment ? [p.report] : []));
    if (!reports.length) return;
    const evidence = new Set(parts.flatMap((p) => (p.report?.assignment === request.assignment ? (p.evidenceCommits ?? []) : [])));
    const shas = [...evidence].filter((sha) => commits.has(sha));
    const invalid = reports.some((r) => ["invalid", "disputed"].includes(String(this.previous(r.assignment, r.attempt)?.status)));
    const incomplete = invalid || reports.length !== parts.length || reports.some((r) => r.outcome === "partial" || r.outcome === "unable");
    const missing = shas.length !== evidence.size;
    const question = reports.some((r) => r.outcome === "question");
    const outcome = missing ? "unverified" : incomplete ? "unanswered" : question ? "asked" : shas.length ? "changed" : "unchanged";
    const last = reports.at(-1)!;
    const seq = last.replyChain === request.chain ? last.reply : null;
    const claim = question ? "question" : shas.length ? "change" : "none";
    this.#db
      .prepare(
        `UPDATE coordination_request SET outcome=?,commits_json=?,claim=?,reply_seq=?,recovered=0
      WHERE review_id=? AND chain_n=? AND seq=?`,
      )
      .run(outcome, JSON.stringify(shas), claim, seq, request.review, request.chain, request.seq);
    return outcome;
  }

  // Settle exactly the request explicitly set aside in a conflict. If
  // something ran, leave its actual report for inspection. Never dispose
  // of private questions or any other pending entry by association.
  setAside(request: RequestRef, at: string) {
    const { review, chain } = request;
    const parts = this.forRequest(request);
    if (!parts.length || parts.some((p) => p.report)) return;
    for (const part of parts)
      if (part.state === "open")
        this.#parts.transition(review, part, "resolved", at, "set_aside", { reason: "Another request was chosen in a conflict." });
    this.#db
      .prepare(
        `UPDATE chain SET approved_at=? WHERE review_id=? AND n=? AND approved_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM chain_entry WHERE review_id=? AND chain_n=? AND kind<>'request')
      AND NOT EXISTS(SELECT 1 FROM request_part WHERE review_id=? AND chain_n=? AND state='open')`,
      )
      .run(at, review, chain, review, chain, review, chain);
  }

  forRequest(r: RequestRef) {
    return this.#parts.forChain(r.review, r.chain).filter((p) => ref(p) === ref(r) && p.state !== "superseded");
  }

  input(id: number, attempt: number, items: ItemId[], commits: string[]): ReportInput {
    // A commit from the attempt window is a candidate. Exclude known
    // interventions, including a guarded editor save still awaiting recovery.
    const elsewhere = this.#db.prepare(`SELECT 1 FROM review_private v JOIN coordination_assignment a
        ON a.id=? AND a.review_id=v.review_id WHERE v.namespace IN ('edits','proposed') AND v.name=?
      UNION ALL SELECT 1 FROM coordination_effect e JOIN coordination_assignment a ON a.id=? AND a.checkout=e.checkout
        WHERE e.commit_sha=? AND (e.assignment_id IS NOT a.id OR e.attempt IS NOT ?)
      UNION ALL SELECT 1 FROM part_result r JOIN coordination_assignment a ON a.id=? AND a.review_id=r.review_id,
        json_each(r.commits_json) c WHERE c.value=? AND (r.assignment<>a.id OR r.attempt<>?) LIMIT 1`);
    const eligible = commits.filter((sha) => !elsewhere.get(id, sha, id, sha, attempt, id, sha, attempt));
    return { attempt, keys: this.keys(id, attempt), items, commits: eligible };
  }
}
