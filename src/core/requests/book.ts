import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { scopeOf } from "../decisions/scope";
import { digest } from "../decisions/ranges";
import type { ClientId } from "../sync/client";
import type { ChainN, ItemId, ReviewId } from "../types";
import type { Address, EntrySource, Fragment, PartStatus, Receipt, RequestPart, Scope, Target } from "./types";

import { sharedWords } from "./types";

const numberOrNull = (v: unknown) => (v == null ? null : Number(v));
type Row = Record<string, unknown>;
type Detail = { prior?: PartStatus; reason?: string; parents?: string[]; items?: ItemId[]; next?: string[]; reply?: string };

/** Shared by the coordinator and the review service on their existing SQLite
 * connection. The caller owns the transaction, including any projection. */
export class RequestBook {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();
  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  #sql(text: string) {
    let cached = this.#statements.get(text);
    if (!cached) this.#statements.set(text, (cached = this.#db.prepare(text)));
    return cached;
  }

  verifyDispositions(matches: (id: ReviewId, n: ChainN) => boolean) {
    const candidates = this.#sql(
      `SELECT DISTINCT p.review_id,p.chain_n FROM request_part p
      JOIN chain c ON c.review_id=p.review_id AND c.n=p.chain_n
      JOIN review_private d ON d.review_id=p.review_id AND d.namespace='disposition' AND d.name=CAST(p.chain_n AS TEXT)
      WHERE p.origin='legacy' AND p.state='open' AND c.approved_at IS NOT NULL`,
    ).all();
    for (const row of candidates) {
      const id = row.review_id as ReviewId,
        n = Number(row.chain_n) as ChainN;
      if (!matches(id, n)) continue;
      const resolved = this.#sql(
        `UPDATE request_part SET state='resolved'
        WHERE review_id=? AND chain_n=? AND origin='legacy' AND state='open' AND version=1
        AND seq IN (SELECT seq FROM chain_entry WHERE review_id=? AND chain_n=? AND round_n IS NOT NULL)
        RETURNING key`,
      ).all(id, n, id, n);
      for (const part of resolved)
        this.#sql(
          `UPDATE part_event SET detail_json=json_object('state','resolved')
        WHERE review_id=? AND key=? AND action='migrated'`,
        ).run(id, String(part.key));
    }
  }

  source({ review, chain, seq }: Scope, source: EntrySource, replyTo?: string) {
    this.#sql("UPDATE entry_source SET source_json=?,reply_to=? WHERE review_id=? AND chain_n=? AND seq=?").run(
      JSON.stringify(source),
      replyTo ?? null,
      review,
      chain,
      seq,
    );
  }

  /**
   * The receipt `client` was given for this ID in the review: what it answered, false when the ID stands for another
   * payload, or null when there is none. Another client's receipt under the same ID is never found here.
   */
  replay<T>(id: ReviewId, client: ClientId, operation: string, payload: unknown): T | false | null {
    const row = this.#sql("SELECT digest,receipt_json FROM request_operation WHERE review_id=? AND client=? AND operation=?").get(id, client, operation);
    return !row ? null : row.digest !== digest(payload) ? false : (JSON.parse(String(row.receipt_json)) as T);
  }

  remember(id: ReviewId, client: ClientId, receipt: Receipt, payload: unknown, at: string, result: unknown = receipt) {
    this.#sql("INSERT INTO request_operation(review_id,client,operation,digest,receipt_json,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, client, receipt.operation, digest(payload), JSON.stringify(result), at);
  }

  publicWords(review: ReviewId, chain: ChainN, seq: number, text: string) {
    const parts = this.forChain(review, chain).filter((p) => p.seq === seq && p.state !== "superseded");
    return sharedWords(text, parts);
  }

  /** Recorded boundaries only. Never use a report or commit message to infer a request. */
  observationHistory(review: ReviewId) {
    const attempts = this.#sql(
      `SELECT a.head,a.ended_at,a.run_id FROM coordination_attempt a JOIN coordination_assignment b ON b.id=a.assignment_id
        WHERE b.review_id=? ORDER BY a.started_at,a.assignment_id,a.n`,
    ).all(review);
    // Rechecking a stopped writer can discover later commits with the same
    // trailer. Bind attribution to the first terminal checkout inspection.
    const effects = this.#sql(
      `SELECT e.commit_sha,e.path,e.requests_json,a.head,
        a.run_id IS NOT NULL AND e.at BETWEEN a.started_at AND a.ended_at AND EXISTS (
          SELECT 1 FROM json_each((
            SELECT json_extract(v.detail_json,'$.commits') FROM coordination_event v
            WHERE v.assignment_id=e.assignment_id AND v.attempt=e.attempt AND v.kind IN ('done','attention')
            ORDER BY v.seq LIMIT 1
          )) WHERE value=e.commit_sha
        ) AS acknowledged
        FROM coordination_effect e
        LEFT JOIN coordination_attempt a ON a.assignment_id=e.assignment_id AND a.n=e.attempt
        WHERE e.review_id=? AND e.commit_sha IS NOT NULL ORDER BY e.id`,
    ).all(review);
    const operation = this.#sql(`SELECT 1 FROM coordination_operation WHERE review_id=? AND ended_at IS NULL LIMIT 1`).get(review);
    return {
      head: attempts[0]?.head as string | undefined,
      uncertain: attempts.some(a => !a.run_id),
      active: !!operation || attempts.some(a => !a.ended_at),
      effects: effects.map(e => ({
        commit: String(e.commit_sha), path: String(e.path), head: e.head as string | null,
        links: e.acknowledged ? (JSON.parse(String(e.requests_json)) as Address[]).map(r => r.chain + "." + r.seq + ".") : [],
      })),
    };
  }

  /** Only exact parts delivered under a B Send. Never use headings, inferred
   * legacy attribution, private conversation or an unsent sibling as scope. */
  deliveredWords(review: ReviewId) {
    return this.#sql(
      `SELECT p.key,p.version,coalesce(p.fragment,e.text) AS quote,
        CASE WHEN NOT EXISTS (SELECT 1 FROM request_part w WHERE w.review_id=p.review_id
          AND w.chain_n=p.chain_n AND w.seq=p.seq AND w.state='withdrawn') THEN e.text END AS message
      FROM request_part p JOIN chain_entry e USING(review_id,chain_n,seq)
      JOIN entry_source s USING(review_id,chain_n,seq)
      JOIN accepted_send b ON b.review_id=e.review_id AND b.round_n=e.round_n AND b.state='enrolled'
      WHERE p.review_id=? AND p.state IN ('open','resolved') AND e.kind='request' AND s.audience='writer'
        AND EXISTS (SELECT 1 FROM part_attempt f JOIN coordination_attempt a ON a.assignment_id=f.assignment AND a.n=f.attempt
          JOIN coordination_request q ON q.assignment_id=f.assignment AND q.review_id=f.review_id
          WHERE f.review_id=p.review_id AND f.key=p.key AND a.run_id IS NOT NULL
            AND q.chain_n=p.chain_n AND q.seq=p.seq AND q.passed_over=0)
      ORDER BY p.chain_n,p.seq,p.ordinal`,
    ).all(review).map(row => ({
      key: String(row.key), version: Number(row.version), quote: String(row.quote), message: row.message as string | null,
    }));
  }

  eligibleHeadings() {
    // Only text actually delivered to a writer may leave the app. Limit to
    // new requests with an accepted Send and no previous heading attempt.
    return this.#sql(
      `SELECT e.review_id,e.chain_n,e.seq,e.text FROM chain_entry e
      JOIN review v ON v.id=e.review_id
      JOIN accepted_send b ON b.review_id=e.review_id AND b.round_n=e.round_n
      JOIN entry_source s USING(review_id,chain_n,seq)
      WHERE v.settled_at IS NULL AND e.kind='request' AND e.seq=1 AND s.audience='writer' AND length(e.text)<=4000
      AND NOT EXISTS (SELECT 1 FROM request_part p WHERE p.review_id=e.review_id AND p.chain_n=e.chain_n AND p.seq=e.seq AND p.state='withdrawn')
      AND NOT EXISTS (SELECT 1 FROM heading_task h WHERE h.review_id=e.review_id AND h.chain_n=e.chain_n)
      AND NOT EXISTS (SELECT 1 FROM topic_heading h WHERE h.review_id=e.review_id AND h.chain_n=e.chain_n)
      AND NOT EXISTS (SELECT 1 FROM review_private p WHERE p.review_id=e.review_id AND p.namespace='settings' AND p.name='ownership' AND p.value_json='"peer"')
      ORDER BY e.review_id,e.chain_n LIMIT 16`,
    )
      .all()
      .map((row) => ({ review: row.review_id as ReviewId, chain: Number(row.chain_n) as ChainN, text: String(row.text) }));
  }

  headingTask(review: ReviewId, chain: ChainN, job: number) {
    this.#sql("INSERT INTO heading_task VALUES(?,?,?)").run(review, chain, job);
  }

  heading(review: ReviewId, chain: ChainN) {
    return this.#sql("SELECT heading FROM topic_heading WHERE review_id=? AND chain_n=?").get(review, chain)?.heading as string | undefined;
  }

  title(review: ReviewId, chain: ChainN, heading: string, manual: boolean) {
    this.#sql(
      `INSERT INTO topic_heading VALUES (?,?,?,?) ON CONFLICT(review_id,chain_n) DO UPDATE
      SET heading=excluded.heading, manual=excluded.manual WHERE topic_heading.manual=0 OR excluded.manual=1`,
    ).run(review, chain, heading, Number(manual));
  }

  forChain(review: ReviewId, chain: ChainN): RequestPart[] {
    return this.#parts("p.review_id=? AND p.chain_n=?", review, chain);
  }
  all(review: ReviewId): RequestPart[] {
    return this.#parts("p.review_id=?", review);
  }
  get(review: ReviewId, key: string) {
    return this.#parts("p.review_id=? AND p.key=?", review, key)[0];
  }
  // Dispatch follows the instruction and file set. Refresh excerpts quietly.
  // Item approval still requires the full evidence comparison.
  targetScope(review: ReviewId, targets: Target[]) {
    const read = this.#sql("SELECT content_json FROM item_revision WHERE review_id=? AND item_id=? AND n=?");
    return targets.map(({ item, current }) => {
      const row = current && read.get(review, item, current);
      if (!row) return [item, null];
      const content = JSON.parse(String(row.content_json));
      return [item, scopeOf(content).claim, [...content.files].sort()];
    });
  }

  decisionBasis(review: ReviewId, item: ItemId) {
    const links = this.#sql(
      `SELECT p.key,p.version,p.state,l.active,q.outcome,q.reply_seq,a.state AS assignment,t.n,t.run_id,r.outcome AS reported
      FROM part_item l JOIN request_part p USING(review_id,key)
      LEFT JOIN coordination_request q ON q.review_id=p.review_id AND q.chain_n=p.chain_n AND q.seq=p.seq
      LEFT JOIN coordination_assignment a ON a.id=q.assignment_id
      LEFT JOIN coordination_attempt t ON t.assignment_id=a.id AND t.n=(SELECT max(x.n) FROM coordination_attempt x WHERE x.assignment_id=a.id)
      LEFT JOIN part_result r ON r.assignment=t.assignment_id AND r.attempt=t.n AND r.key=p.key
      WHERE l.review_id=? AND l.item_id=? ORDER BY p.key,l.version`,
    ).all(review, item);
    const conversations = this.#sql(
      `SELECT c.n,c.approved_at,c.item_gone_at,v.value_json,
      (SELECT max(seq) FROM chain_entry e WHERE e.review_id=c.review_id AND e.chain_n=c.n) AS seq
      FROM chain c LEFT JOIN review_private v ON v.review_id=c.review_id AND v.namespace='chainVersion' AND v.name=CAST(c.n AS TEXT)
      WHERE c.review_id=? AND c.item_id=? ORDER BY c.n`,
    ).all(review, item);
    return links.length || conversations.length ? digest([links, conversations]) : undefined;
  }

  forItem(review: ReviewId, item: ItemId) {
    return this.#parts(
      `p.review_id=? AND p.state<>'superseded' AND p.key IN
      (SELECT key FROM part_item WHERE review_id=? AND item_id=? AND active=1 AND purpose='target')`,
      review,
      review,
      item,
    );
  }
  #parts(where: string, ...args: SQLInputValue[]): RequestPart[] {
    const rows = this.#sql(
      `SELECT p.*,e.text,e.round_n,v.action,v.detail_json,
      s.batch,b.state AS queue,q.assignment_id,q.reply_seq AS answer,q.outcome AS account,q.commits_json AS observed,
      a.state AS assigned,t.n AS attempt,t.run_id,
      r.assignment,r.attempt AS reported,r.run,r.reply_seq,r.reply_chain,r.outcome,r.reason,r.commits_json,r.evidence_json,
      (SELECT json_group_array(DISTINCT c.value ORDER BY x.attempt)
         FROM part_result x, json_each(x.commits_json) c
         WHERE x.assignment=r.assignment AND x.key=r.key) AS evidence_commits,
      (SELECT json_group_array(json_array(l.item_id,(SELECT max(d.seq) FROM review_decision d
          WHERE d.review_id=l.review_id AND d.scope='item' AND d.subject=l.item_id)))
        FROM part_item l WHERE l.review_id=p.review_id AND l.key=p.key AND l.active=1 AND l.purpose='target') AS decisions,
      (SELECT json_group_array(json_object('item',l.item_id,'revision',l.revision,'current',NULL))
         FROM part_item l WHERE l.review_id=p.review_id AND l.key=p.key AND l.active=0 AND l.purpose='target') AS earlier,
      (SELECT json_group_array(json_object('item',l.item_id,'revision',l.revision,'current',i.revision))
        FROM part_item l LEFT JOIN item i ON i.review_id=l.review_id AND i.id=l.item_id
        WHERE l.review_id=p.review_id AND l.key=p.key AND l.active=1 AND l.purpose='target') AS targets
      FROM request_part p JOIN chain_entry e USING(review_id,chain_n,seq)
      JOIN part_event v ON v.review_id=p.review_id AND v.key=p.key AND v.version=p.version
      LEFT JOIN selected_entry s USING(review_id,chain_n,seq)
      LEFT JOIN accepted_send b ON b.id=s.batch
      LEFT JOIN coordination_request q ON q.review_id=p.review_id AND q.chain_n=p.chain_n AND q.seq=p.seq
      LEFT JOIN coordination_assignment a ON a.id=q.assignment_id
      LEFT JOIN coordination_attempt t ON t.assignment_id=a.id AND t.n=(SELECT max(n) FROM coordination_attempt WHERE assignment_id=a.id)
      LEFT JOIN part_result r ON r.rowid=(SELECT rowid FROM part_result x WHERE x.review_id=p.review_id AND x.key=p.key ORDER BY assignment DESC,attempt DESC LIMIT 1)
      WHERE ${where} ORDER BY p.chain_n,p.seq,p.ordinal`,
    ).all(...args);
    return rows.map((r: Row) => {
      const targets = JSON.parse(String(r.targets)) as Target[];
      const delivery = String(r.assigned ?? r.queue ?? (r.round_n == null ? "pending" : "legacy"));
      const details = JSON.parse(String(r.detail_json)) as Detail;
      const quote = String(r.fragment ?? r.text);
      const key = String(r.key);
      const report = r.outcome
        ? ({
            key,
            outcome: r.outcome,
            reason: r.reason,
            commits: JSON.parse(String(r.commits_json)),
            items: JSON.parse(String(r.evidence_json)),
            assignment: r.assignment,
            attempt: r.reported,
            run: r.run,
            reply: r.reply_seq,
            replyChain: r.reply_chain,
          } as RequestPart["report"])
        : undefined;
      const evidenceCommits = report ? (JSON.parse(String(r.evidence_commits)) as string[]) : undefined;
      return {
        key,
        chain: Number(r.chain_n) as ChainN,
        seq: Number(r.seq),
        version: Number(r.version),
        state: r.state as PartStatus,
        origin: r.origin as RequestPart["origin"],
        quote,
        label: String(r.label ?? quote.replace(/\s+/g, " ").slice(0, 90)),
        targets,
        ...(r.earlier !== "[]" && { earlier: JSON.parse(String(r.earlier)) }),
        parents: JSON.parse(String(r.previous_json ?? "[]")),
        at: String(r.at),
        previous: details.prior ?? null,
        last: String(r.action),
        report,
        evidenceCommits,
        delivery,
        assignment: numberOrNull(r.assignment_id),
        batch: numberOrNull(r.batch),
        expected: digest([
          r.review_id,
          key,
          r.version,
          r.state,
          targets,
          r.decisions,
          delivery,
          r.batch,
          r.assignment_id,
          r.attempt,
          r.run_id,
          r.answer,
          r.account,
          r.observed,
          evidenceCommits,
          report,
        ]),
      };
    });
  }

  #event(review: ReviewId, key: string, version: number, at: string, action: string, actor: string, detail: Detail) {
    this.#sql("INSERT INTO part_event(review_id,key,version,action,actor,at,detail_json) VALUES (?,?,?,?,?,?,?)").run(
      review,
      key,
      version,
      action,
      actor,
      at,
      JSON.stringify(detail),
    );
  }

  transition(id: ReviewId, part: RequestPart, state: PartStatus, at: string, action: string, detail: Detail = {}, actor = "reviewer") {
    const result = this.#sql("UPDATE request_part SET state=?,version=version+1,at=? WHERE review_id=? AND key=? AND version=?").run(
      state,
      at,
      id,
      part.key,
      part.version,
    );
    if (!result.changes) throw Error("This request changed. Refresh before continuing.");
    this.#event(id, part.key, part.version + 1, at, action, actor, { ...detail, prior: part.state });
  }

  #link(id: ReviewId, key: string, version: number, items: readonly ItemId[], actor: string) {
    for (const item of items) {
      const added = this.#sql(
        `INSERT INTO part_item
        SELECT review_id,?,id,revision,'target',?,?,1 FROM item WHERE review_id=? AND id=?`,
      ).run(key, actor, version, id, item);
      if (!added.changes) throw Error("The receiving item was removed.");
    }
  }

  retarget(id: ReviewId, part: RequestPart, items: ItemId[], at: string, actor = "reviewer") {
    this.transition(id, part, part.state, at, "target", { items }, actor);
    this.#sql("UPDATE part_item SET active=0 WHERE review_id=? AND key=? AND active=1 AND purpose='target'").run(id, part.key);
    this.#link(id, part.key, part.version + 1, items, actor);
  }

  // Keep provenance and the old revision. Reuse of an item's name gives it no targets.
  removed(id: ReviewId, item: ItemId, at: string) {
    const linked = this.forItem(id, item);
    for (const part of linked) {
      this.transition(id, part, part.state, at, "removed", { items: [item] }, "system");
      this.#sql("UPDATE part_item SET active=0 WHERE review_id=? AND key=? AND item_id=? AND active=1").run(id, part.key, item);
    }
    return linked;
  }

  replace(id: ReviewId, previous: RequestPart[], pieces: Fragment[], at: string, actor: "planner" | "reviewer") {
    const { chain, seq } = previous[0]!;
    const ordinal = Number(
      this.#sql("SELECT max(ordinal) AS n FROM request_part WHERE review_id=? AND chain_n=? AND seq=?").get(id, chain, seq)!.n,
    );
    const parents = previous.map((p) => p.key);
    const items = [...new Set(previous.flatMap((p) => p.targets.map((t) => t.item)))];
    const action = previous.length === 1 ? "split" : "merge";
    const next = pieces.map((_, i) => [chain, seq, ordinal + i + 1].join("."));
    for (const part of previous) {
      this.transition(id, part, "superseded", at, action, { next }, actor);
      this.#sql("UPDATE part_item SET active=0 WHERE review_id=? AND key=?").run(id, part.key);
    }
    for (const [index, piece] of pieces.entries()) {
      const key = next[index]!;
      this.#sql(
        `INSERT INTO request_part(review_id,key,chain_n,seq,ordinal,state,label,fragment,origin,previous_json,created_at,at)
        VALUES(?,?,?,?,?,'open',?,?,?,?,?,?)`,
      ).run(id, key, chain, seq, ordinal + index + 1, piece.label, piece.quote, actor, JSON.stringify(parents), at, at);
      this.#event(id, key, 1, at, action, actor, { parents });
      this.#link(id, key, 1, items, actor);
    }
    return next;
  }

  // Legacy operations may settle one unsplit request. A newer open sibling must survive.
  resolve(id: ReviewId, chain: ChainN, at: string) {
    const open = this.forChain(id, chain).filter((p) => p.state === "open");
    if (open.length > 1) throw Error("Choose a single request to resolve.");
    for (const p of open) this.transition(id, p, "resolved", at, "resolve");
  }
  withdraw(id: ReviewId, chain: ChainN, numbers: readonly number[], at: string) {
    for (const part of this.forChain(id, chain)) {
      if (part.state === "open" && numbers.includes(part.seq)) this.transition(id, part, "withdrawn", at, "withdraw");
    }
  }
  selected(id: ReviewId, { chain, seq }: Address) {
    return !!this.#sql("SELECT 1 FROM selected_entry WHERE review_id=? AND chain_n=? AND seq=?").get(id, chain, seq);
  }
  selections(id: ReviewId) {
    const rows = this.#sql("SELECT chain_n,seq FROM selected_entry WHERE review_id=?").all(id);
    return new Set(rows.map(r => r.chain_n + "/" + r.seq));
  }
}
