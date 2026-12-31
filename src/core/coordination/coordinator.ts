/**
 * The durable half of the coordinator: who may write in each checkout, what each writer was asked, and what it did. It
 * keeps its rows in the store's database and writes them in the caller's transaction when there is one. It talks to no
 * agent: `delivery.ts` sends the work and reports back here.
 *
 * A checkout has one lease, whoever holds it: an agent's assignment across every review, a private session that may
 * write outside one, or a write the app makes through `withCheckout`. An assignment's and a session's lease outlive the
 * app, and go only once the writer is known to have stopped, or the user says so.
 */
import { digest } from "../decisions/ranges";
import { Ledger } from "../requests/ledger";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChainN, ReviewId, RoundN, ThreadId, ThreadN } from "../types";
import { checkoutOf, commitsBetween, protectedPath, readCheckout, type CheckoutState, type Commit } from "./checkout";
import { claimOf } from "./claim";
import { routingId, type Routing } from "./orchestrator";
import { plan } from "./plan";
import {
  accountedFor,
  CheckoutBusyError,
  closedByUser,
  requestKey,
  type Assignment,
  type AssignmentState,
  type AssignmentView,
  type Attempt,
  type Claim,
  type Conflict,
  type ConflictResolution,
  type CoordinatedRequest,
  type DirtyFile,
  type FileEffect,
  type Hold,
  type HoldDetail,
  type HoldKind,
  type JournalEntry,
  type Lease,
  type Operation,
  type Outcome,
  type PlannedRequest,
  type RelatedRequest,
  type ReplyOutcome,
  type RequestBasis,
  type RequestRef,
  type ReviewCoordination,
  type SessionLease,
  type Versions,
} from "./types";

type Row = Record<string, unknown>;
type Value = string | number | null;
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const json = <T>(v: unknown): T => JSON.parse(str(v)) as T;

const HOLD_SAMPLE = 20;
function holdSummary(detail: HoldDetail): HoldDetail {
  const files = detail.files;
  if (!files || files.length <= HOLD_SAMPLE) return detail;
  const sample = files.filter(f => f.touches).slice(0, HOLD_SAMPLE);
  for (const file of files) {
    if (sample.length === HOLD_SAMPLE) break;
    if (!file.touches) sample.push(file);
  }
  return { ...detail, files: sample, fileCount: files.length };
}

/** The states of an assignment whose requests are still in hand. */
const OPEN = "('queued','held','preparing','dispatching','working','unknown','unsent','attention')";

/** The app writes running in this process. One whose process is gone, or that this process doesn't know, was cut off. */
const running = new Set<string>();

function alive(pid: number, token: string): boolean {
  if (pid === process.pid) return running.has(token);
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sameVersions = (a: Versions, b: Versions): boolean => {
  const paths = Object.keys(a);
  return paths.length === Object.keys(b).length && paths.every((path) => path in b && a[path] === b[path]);
};

function outcomeOf(request: CoordinatedRequest, commits: readonly string[], approved: boolean): Outcome {
  if (request.replySeq !== null) {
    if (request.claim === "question") return "asked";
    return commits.length > 0 ? "changed" : request.claim === "none" ? "unchanged" : "unverified";
  }
  if (commits.length > 0) return "committed";
  return approved ? "resolved" : "unanswered";
}

const refOf = ({ review, chain, seq }: RequestRef): RequestRef => ({ review, chain, seq });

export type Enrolment = {
  readonly routing?: Routing;
  readonly review: ReviewId;
  readonly round: RoundN;
  readonly checkout: string;
  readonly branch: string;
  readonly head: string;
  /** Every file the requests cover, at `head`. */
  readonly versions: Versions;
  readonly requests: readonly (PlannedRequest & { readonly requestedAt: string; readonly basis: RequestBasis })[];
  /** The plan the user reviewed for this batch, which each of its writers is given as guidance. */
  readonly plan?: string | null;
};

export type Dispatch = Pick<Attempt, "thread" | "threadId" | "head" | "versions" | "sinceRequest" | "sinceAssignment" | "prompt" | "knownRun"> & {
  readonly protectedWork: { untracked: readonly string[]; edits: Versions };
};

/** What was read once a writer stopped. `commits` is everything on the branch since the assignment was first sent. */
export type Ending = {
  readonly result: "stopped" | "failed" | "lost" | "never ran" | "unconfirmed" | "unreachable" | "confirmed stopped";
  /** Whether the writer's own run is known to have ended, so that the checkout can go to another. No reply, commit or clean checkout says so. */
  readonly stopped: boolean;
  readonly state: CheckoutState;
  readonly protectedWork: { paths: ReadonlySet<string>; edits: Versions };
  readonly commits: readonly Commit[];
  readonly approved: ReadonlySet<ChainN>;
};

export class Coordinator {
  readonly ledger:Ledger;
  readonly #db: DatabaseSync;
  readonly #now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.#db = db;
    this.ledger=new Ledger(db);
    this.#now = now;
  }

  // ---- what the app writes ----

  /**
   * Runs `fn` as the only writer in the checkout `folder` is in, for the app's own edits and reverts. It throws
   * `CheckoutBusyError` and runs nothing while an agent or another write has the checkout, or may have. A write inside
   * another one for the same checkout is refused too. What `fn` left on disk is recorded with `reason`, and a throw from
   * it still releases the checkout.
   */
  async withCheckout<T>(folder: string, reason: string, fn: () => Promise<T>, review: ReviewId | null = null): Promise<T> {
    const checkout = await checkoutOf(folder);
    const held = this.lease(checkout);
    if (held?.state === "interrupted") await this.#settleInterrupted(held);
    const token = randomUUID();
    running.add(token);
    let id: number | null = null;
    try {
      id = this.#beginOperation(checkout, reason, token);
      let before: CheckoutState;
      try {
        before = await readCheckout(checkout);
        this.#run("UPDATE coordination_operation SET head_before = ?, dirty_json = ? WHERE id = ?", before.head, JSON.stringify(before.dirty), id);
      } catch (e) {
        this.#endOperation(id, checkout, "failed", "The checkout couldn't be read, so nothing was written.");
        throw e;
      }
      let threw: { readonly error: unknown } | null = null;
      let out: T | undefined;
      try {
        out = await fn();
      } catch (error) {
        threw = { error };
      }
      await this.#recordOperation(id, checkout, reason, before, threw === null ? null : String(threw.error), review);
      if (threw !== null) throw threw.error;
      return out as T;
    } finally {
      running.delete(token);
    }
  }

  /** The test runner already canonicalised the checkout. Claim it synchronously before it spawns a process. */
  claimTests(checkout: string): (() => void) | null {
    const token = randomUUID();
    running.add(token);
    let id: number;
    try {
      id = this.#beginOperation(checkout, "Run project tests", token);
    } catch (error) {
      running.delete(token);
      if (error instanceof CheckoutBusyError) return null;
      throw error;
    }
    return () => {
      if (!running.delete(token)) return;
      // A closed process leaves an interrupted operation, recovered by the next opening.
      if (this.#db.isOpen) this.#endOperation(id, checkout, "done", null);
    };
  }

  #beginOperation(checkout: string, reason: string, token: string): number {
    return this.#tx(() => {
      const lease = this.lease(checkout);
      if (lease !== null) throw new CheckoutBusyError(lease);
      const at = this.#at();
      this.#run("INSERT INTO coordination_operation(checkout, reason, token, pid, state, started_at) VALUES (?, ?, ?, ?, 'running', ?)", checkout, reason, token, process.pid, at);
      const id = this.#lastId();
      this.#run("INSERT INTO coordination_lease(checkout, operation_id, reason, since) VALUES (?, ?, ?, ?)", checkout, id, reason, at);
      this.#event("operation_started", { checkout, operation: id }, { reason });
      return id;
    });
  }

  /** Stores what an app write did: its commits, and the files it left changed, which are then accounted for. */
  async #recordOperation(id: number, checkout: string, reason: string, before: CheckoutState, error: string | null, review: ReviewId | null): Promise<void> {
    let after: CheckoutState;
    let commits: readonly Commit[];
    try {
      after = await readCheckout(checkout);
      commits = await commitsBetween(checkout, before.head, after.head);
    } catch (e) {
      // The write is over either way. Whatever it left reads as unaccounted for, so no agent starts on it.
      return this.#endOperation(id, checkout, error === null ? "done" : "failed", error ?? `What it changed couldn't be read: ${String(e)}`);
    }
    this.#tx(() => {
      const at = this.#at();
      const source = { checkout, operation: id, assignment: null, attempt: null, review, at };
      for (const commit of commits) for (const file of commit.files) this.#effect({ ...source, ...file, commit: commit.sha, requests: [] });
      for (const path of new Set([...Object.keys(before.dirty), ...Object.keys(after.dirty)])) {
        const [was, now] = [before.dirty[path], after.dirty[path]];
        if (was === now || now === undefined) continue;
        this.#effect({ ...source, path, commit: null, change: now === null ? "deleted" : "modified", before: was ?? null, after: now, requests: [] });
        // Edits nobody accounted for stay unaccounted for when the app writes over them.
        if (was === undefined || this.#accountOf(checkout, path, was) !== null) this.#account(checkout, path, now, reason, at);
      }
      this.#run("UPDATE coordination_operation SET head_after = ? WHERE id = ?", after.head, id);
      this.#endOperation(id, checkout, error === null ? "done" : "failed", error);
    });
  }

  #endOperation(id: number, checkout: string, state: "done" | "failed" | "interrupted", error: string | null): void {
    this.#tx(() => {
      this.#run("UPDATE coordination_operation SET state = ?, error = ?, ended_at = ? WHERE id = ?", state, error, this.#at(), id);
      this.#run("DELETE FROM coordination_lease WHERE operation_id = ?", id);
      this.#event(`operation_${state}`, { checkout, operation: id }, error === null ? {} : { error });
    });
  }

  /** Releases each app write that was cut off and changed nothing. One that changed something stays for the user. */
  async recoverOperations(): Promise<void> {
    for (const lease of this.leases()) if (lease.state === "interrupted") await this.#settleInterrupted(lease).catch(() => undefined);
  }

  async #settleInterrupted({ checkout, holder }: Lease): Promise<void> {
    const row = this.#get("SELECT * FROM coordination_operation WHERE id = ? AND state = 'running'", holder.id);
    if (row === undefined) return;
    // With no reading from before it, the write never began.
    const unchanged = row.head_before === null ? true : await readCheckout(checkout).then((now) => now.head === str(row.head_before) && sameVersions(now.dirty, json(row.dirty_json)));
    if (unchanged && this.lease(checkout)?.holder.id === holder.id) this.#endOperation(holder.id, checkout, "interrupted", "The app closed during this write. It had changed nothing.");
  }

  /** The user looked at what a cut-off app write left, and gives the checkout back. False when there is no such write. */
  releaseInterrupted(operation: number): boolean {
    const lease = this.leases().find((l) => l.state === "interrupted" && l.holder.id === operation);
    if (lease === undefined) return false;
    this.#endOperation(operation, lease.checkout, "interrupted", "The app closed during this write. The user checked what it left.");
    return true;
  }

  // ---- private sessions that may write ----

  /**
   * Gives the checkout to a private session that may write and has no assignment. A session that already has it keeps
   * it, since T3 runs one session's messages in turn. It throws `CheckoutBusyError` while anything else has it, or may.
   */
  claimSession(input: { readonly review: ReviewId; readonly checkout: string; readonly thread: ThreadId | null; readonly reason: string }): SessionLease {
    return this.#tx(() => {
      const own = input.thread === null ? undefined : this.sessions().find((s) => s.thread === input.thread && s.checkout === input.checkout);
      if (own !== undefined) return own;
      const id = this.#beginOperation(input.checkout, input.reason, randomUUID());
      this.#run("UPDATE coordination_operation SET session_state = 'preparing', review_id = ?, thread_id = ? WHERE id = ?", input.review, input.thread, id);
      return { id, review: input.review, checkout: input.checkout, state: "preparing", thread: input.thread, run: null, known: null };
    });
  }

  /** Stores where a session's message or run stands. */
  moveSession(id: number, to: Partial<Pick<SessionLease, "state" | "thread" | "run" | "known">>, problem: string | null = null): void {
    this.#tx(() => {
      const found = this.sessions().find((s) => s.id === id);
      if (found === undefined) return;
      const { state, thread, run, known, checkout } = { ...found, ...to };
      this.#run("UPDATE coordination_operation SET session_state = ?, thread_id = ?, run_id = ?, known_run = ?, error = ? WHERE id = ?", state, thread, run, known, problem, id);
      this.#event(`session_${state}`, { checkout, operation: id }, problem === null ? { run } : { run, problem });
    });
  }

  /** The session's run is over, or never began, so the checkout is free. */
  endSession(id: number, error: string | null = null): void {
    const found = this.sessions().find((s) => s.id === id);
    if (found !== undefined) this.#endOperation(id, found.checkout, error === null ? "done" : "failed", error);
  }

  /** The private sessions that hold a checkout, whatever became of their reviews. */
  sessions(): SessionLease[] {
    return this.#all("SELECT o.* FROM coordination_operation o JOIN coordination_lease l ON l.operation_id = o.id WHERE o.session_state IS NOT NULL ORDER BY o.id").map((r) => ({
      id: Number(r.id), review: str(r.review_id) as ReviewId, checkout: str(r.checkout), state: str(r.session_state) as SessionLease["state"],
      thread: strOrNull(r.thread_id) as ThreadId | null, run: strOrNull(r.run_id), known: strOrNull(r.known_run),
    }));
  }

  /** The app opened again. A session nothing was sent to gives its checkout back, and one that may have a message keeps it. */
  recoverSessions(): void {
    for (const { id, state } of this.sessions()) {
      if (state === "preparing") this.endSession(id, "The app closed before anything was sent.");
      else if (state === "sending") this.moveSession(id, { state: "unknown" }, "revdoc closed while sending this. A session may have it.");
    }
  }

  // ---- requests and their groups ----

  /** Remembers the commit a request was written against. The first note stands. */
  noteRequest(request: PlannedRequest & { readonly requestedAt: string }, basis: RequestBasis): void {
    this.#run(
      `INSERT INTO coordination_request(review_id, chain_n, seq, anchor_json, files_json, text, requested_at, head, versions_json, exact)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      request.review, request.chain, request.seq, JSON.stringify(request.anchor), request.files === null ? null : JSON.stringify(request.files), request.text,
      request.requestedAt, basis.head, JSON.stringify(basis.versions), basis.exact ? 1 : 0,
    );
  }

  basis(ref: RequestRef): RequestBasis | null {
    return this.#requests("review_id = ? AND chain_n = ? AND seq = ?", ref.review, ref.chain, ref.seq)[0]?.basis ?? null;
  }

  /** Earlier sent work in this review only. Pending entries never enter this set. */
  openForPlanning(review: ReviewId) {
    return this.#requests(`review_id = ? AND passed_over = 0 AND text <> '' AND assignment_id IN
      (SELECT id FROM coordination_assignment WHERE state IN ${OPEN})`, review)
      .filter(r => !accountedFor(r.outcome));
  }

  /** Groups a round's requests and queues each group for the checkout. A request already in a group stays there. */
  enrol(input: Enrolment): void {
    this.#tx(() => {
      for (const request of input.requests) this.noteRequest(request, request.basis);
      const fresh = input.requests.filter((r) => this.#get("SELECT 1 FROM coordination_request WHERE review_id = ? AND chain_n = ? AND seq = ? AND assignment_id IS NULL", r.review, r.chain, r.seq) !== undefined);
      // Keep local checkout safeguards across reviews. A review can also have
      // unfinished requests in a previous checkout that the planner considered.
      const open = this.#requests(`assignment_id IN (SELECT id FROM coordination_assignment
        WHERE (checkout = ? OR review_id = ?) AND state IN ${OPEN})`, input.checkout, input.routing ? input.review : null)
        .filter((r) => !accountedFor(r.outcome));
      const { groups, duplicates } = plan(fresh, open, input.routing);
      const at = this.#at();
      for (const group of groups) {
        const held = group.conflicts.length > 0;
        const files = new Set(group.requests.flatMap((r) => r.files ?? []));
        const versions = Object.fromEntries(Object.entries(input.versions).filter(([path]) => files.has(path)));
        this.#run(
          "INSERT INTO coordination_assignment(review_id, round_n, checkout, branch, state, grouping, head, versions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          input.review, input.round, input.checkout, input.branch, held ? "held" : "queued", group.grouping, input.head, JSON.stringify(versions), at,
        );
        const id = this.#lastId();
        for (const r of group.requests) {
          this.ledger.freeze(id,r);
          this.#run("UPDATE coordination_request SET anchor_json=?,files_json=?,text=? WHERE review_id=? AND chain_n=? AND seq=?",
            JSON.stringify(r.anchor),r.files===null?null:JSON.stringify(r.files),r.text,r.review,r.chain,r.seq);
          const duplicate = duplicates.get(requestKey(r));
          this.#run(
            "UPDATE coordination_request SET assignment_id = ?, round_n = ?, duplicate_json = ? WHERE review_id = ? AND chain_n = ? AND seq = ?",
            id, input.round, duplicate === undefined ? null : JSON.stringify(duplicate), r.review, r.chain, r.seq,
          );
        }
        const requests = group.requests.map(refOf);
        // The plan is kept with the batch's own assignments, so a later batch is never given it.
        this.#event("assigned", { checkout: input.checkout, review: input.review, assignment: id }, {
          requests, grouping: group.grouping, head: input.head, versions, duplicates: group.requests.flatMap((r) => duplicates.get(requestKey(r)) ?? []),
          ...(input.plan ? { plan: input.plan } : {}),
          writerModel: input.routing?.writers.get(routingId(group.requests[0]!)),
        });
        if (held) this.#hold(id, "conflict", conflictMessage(group.conflicts), conflictDetail(group.conflicts));
      }
      // Resolve edges after regrouping. Only the exact outgoing messages can
      // introduce dependencies. No inferred ordering across unrelated groups.
      const groupOf=(r:RequestRef)=>numOrNull(this.#get("SELECT assignment_id FROM coordination_request WHERE review_id=? AND chain_n=? AND seq=?",r.review,r.chain,r.seq)?.assignment_id);
      for(const edge of input.routing?.dependencies??[]) {
        const a=groupOf(edge.after),b=groupOf(edge.before);
        if(a===null || b===null || a===b) throw Error("The proposed prerequisites do not identify distinct assignments.");
        this.#run("INSERT OR IGNORE INTO assignment_dependency VALUES(?,?,?,?,?)",a,b,input.review,edge.before.chain,edge.before.seq);
        if(this.#get(`WITH RECURSIVE predecessors(id) AS (VALUES(?) UNION SELECT prerequisite FROM assignment_dependency d
          JOIN predecessors p ON p.id=d.assignment) SELECT 1 FROM predecessors WHERE id=?`,b,a))
          throw Error("Regrouping created a circular prerequisite. Check the plan.");
      }
    });
  }

  // ---- an assignment's way through ----

  // The chosen alternative may share the prerequisite's assignment.
  // Only a result for the named request establishes the prerequisite.
  #unmet(id: number) {
    return this.#all(`SELECT DISTINCT d.prerequisite,a.state FROM assignment_dependency d
      LEFT JOIN coordination_assignment a ON a.id=d.prerequisite
      LEFT JOIN coordination_request q ON q.assignment_id=d.prerequisite AND q.review_id=d.review_id
        AND q.chain_n=d.before_chain AND q.seq=d.before_seq
      WHERE d.assignment=? AND (a.state IS NOT 'done' OR q.passed_over IS NOT 0
        OR coalesce(q.outcome,'') NOT IN ('changed','unchanged')
        OR EXISTS (SELECT 1 FROM assignment_part f JOIN request_part p USING(review_id,key)
          WHERE f.assignment=d.prerequisite AND p.chain_n=d.before_chain AND p.seq=d.before_seq
            AND (SELECT x.outcome FROM part_result x WHERE x.assignment=f.assignment AND x.key=f.key
                 ORDER BY x.attempt DESC LIMIT 1)='unchanged'))`, id);
  }

  waitsFor(id: number) {
    return this.#unmet(id).map(row => Number(row.prerequisite));
  }

  /** Gives the checkout to its oldest ready assignment. Unrelated work
   * can pass a failed prerequisite, but dependent work needs a decision. */
  take(checkout: string): Assignment | null {
    return this.#tx(() => {
      if (this.lease(checkout) !== null) return null;
      const next = this.#assignments("checkout = ? AND state = 'queued' ORDER BY id", checkout).find(a => {
        const unmet = this.#unmet(a.id);
        const stopped = unmet.find(p => !p.state || ["done", "cancelled", "attention", "unsent"].includes(String(p.state)));
        if (stopped) this.hold(a.id, "checkout", `Prerequisite ${stopped.prerequisite} did not complete the requested work. Check it before retrying, or cancel this work and send a revised request.`);
        return !unmet.length;
      });
      if (next === undefined) return null;
      this.#run("INSERT INTO coordination_lease(checkout, assignment_id, reason, since) VALUES (?, ?, ?, ?)", checkout, next.id, `round ${next.round} of review ${next.review}`, this.#at());
      this.#move(next.id, "preparing");
      return this.assignment(next.id);
    });
  }

  /** Puts an assignment nothing was sent for back, with why. The checkout goes to the next one. */
  hold(id: number, kind: HoldKind, message: string, detail: HoldDetail = {}): void {
    this.#tx(() => {
      // The user may have settled every request of it while the checkout was read.
      if (this.requestsIn(id).every((r) => accountedFor(r.outcome))) return this.close(id);
      this.#move(id, "held", message);
      this.#release(id);
      this.#hold(id, kind, message, detail);
    });
  }

  /** Stores an attempt and its whole prompt before anything leaves the app. Answers its number. */
  dispatching(id: number, dispatch: Dispatch): number {
    return this.#tx(() => {
      const n = (this.attempts(id).at(-1)?.n ?? 0) + 1;
      const { knownRun: known } = dispatch;
      this.#run(
        `INSERT INTO coordination_attempt(assignment_id, n, thread_n, thread_id, head, versions_json, since_request_json, since_assignment_json, prompt, run_known, known_run, started_at, protected_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, n, dispatch.thread, dispatch.threadId, dispatch.head, JSON.stringify(dispatch.versions), JSON.stringify(dispatch.sinceRequest), JSON.stringify(dispatch.sinceAssignment),
        dispatch.prompt, known === undefined ? 0 : 1, known ?? null, this.#at(), JSON.stringify(dispatch.protectedWork),
      );
      this.ledger.bind(id,n);
      this.#run("UPDATE coordination_assignment SET sent_head = COALESCE(sent_head, ?) WHERE id = ?", dispatch.head, id);
      this.#move(id, "dispatching", null, { attempt: n, head: dispatch.head, sinceRequest: dispatch.sinceRequest, sinceAssignment: dispatch.sinceAssignment });
      return n;
    });
  }

  /** T3 has the message, `thread` is the session that writes, and `run` the run T3 named for it. `thread` is null for one the review no longer has. */
  delivered(id: number, thread: ThreadN | null, threadId: ThreadId, run: string | null = null): void {
    this.#tx(() => {
      this.#run(`UPDATE coordination_attempt SET thread_n = ?, thread_id = ?, run_id = ? WHERE assignment_id = ? AND n = ${LAST_ATTEMPT}`, thread, threadId, run, id, id);
      this.#move(id, "working", null, { thread, threadId, run });
    });
  }

  /** A named first turn or the direct continuation of an answered provider
   * question belongs to the same attempt. Leave uncertain sends on hold. */
  bindActiveRun(review: ReviewId, thread: ThreadId, previous: string | null, run: string) {
    this.#run(`UPDATE coordination_attempt AS t SET run_id = ?
      WHERE t.thread_id = ? AND t.run_id IS ? AND t.ended_at IS NULL
        AND t.n = (SELECT max(x.n) FROM coordination_attempt x WHERE x.assignment_id = t.assignment_id)
        AND t.assignment_id IN (SELECT id FROM coordination_assignment WHERE review_id = ? AND state = 'working')`,
      run, thread, previous, review);
  }

  /** T3 says it took nothing, so no writer runs and the checkout is free. */
  undelivered(id: number, error: string): void {
    this.#tx(() => {
      // What an earlier attempt left is still its own to finish.
      this.#endAttempt(id, "not sent", this.attempts(id).at(-2)?.leftovers ?? {});
      this.#dropPassedOver(id);
      if (this.requestsIn(id).every((r) => accountedFor(r.outcome))) this.#move(id, "done");
      else this.#move(id, "unsent", error);
      this.#release(id);
    });
  }

  /** A writer may be running, and nothing says so. The checkout stays taken. */
  uncertain(id: number, problem: string): void {
    const found = this.assignment(id);
    if (found?.state !== "unknown" || found.problem !== problem) this.#move(id, "unknown", problem);
  }

  /** What a reading showed of the writer's runs, kept so that a restart can still tell its run from an earlier one. */
  saw(id: number, known: string | null | undefined, ran: boolean): void {
    if (known !== undefined) this.#run(`UPDATE coordination_attempt SET run_known = 1, known_run = ? WHERE assignment_id = ? AND n = ${LAST_ATTEMPT} AND run_known = 0`, known, id, id);
    if (ran) this.#run(`UPDATE coordination_attempt SET ran = 1 WHERE assignment_id = ? AND n = ${LAST_ATTEMPT}`, id, id);
  }

  /** An unknown writer that a reading shows at work. */
  seenWorking(id: number): void {
    if (this.assignment(id)?.state === "unknown") this.#move(id, "working");
  }

  /**
   * The assigned writer's reply to a chain, in the transaction that writes the reply. It answers the requests of that
   * chain this writer was given, and no others: not a later one, nor one the user settled. `outcome` is what the writer
   * says it did, and `assignment` the one it answers for, each null when it doesn't say. Answers the assignment that took
   * the reply, or null for a thread that was given no such request.
   */
  reported(report:import("../requests/ledger").Submission,seq:number|null) {
    const {assignment,attempt,review,chain,valid}=report;
    this.#event(seq?"report_received":"report_repaired",{review,assignment,attempt},{chain,seq,keys:valid.map(r=>r.key)});
    // Keep attribution explicit. Final credit waits for an independent Git
    // reading at the end of the writer turn.
    if(seq) for(const r of this.requestsIn(assignment)) {
      const own=valid.filter(p=>p.key.startsWith(r.chain+"."+r.seq+"."));
      if(!own.length || r.chain!==chain) continue;
      this.#run("UPDATE coordination_request SET reply_seq=?,claim=? WHERE assignment_id=? AND chain_n=? AND seq=?",seq,
        own.some(p=>p.outcome==="question")?"question":own.some(p=>p.commits.length)?"change":"none",assignment,r.chain,r.seq);
    }
  }

  reply(review: ReviewId, thread: ThreadN, chain: ChainN, seq: number, text: string, outcome: ReplyOutcome | null = null, assignment: number | null = null): number | null {
    const mine = this.requestsOf(review, thread, assignment).filter((r) => r.chain === chain);
    const to = mine[0]?.assignment ?? null;
    if (to === null) return null;
    if (mine.length !== 1 || this.ledger.forRequest(mine[0]!).length>1) {
      this.#event("reply_ambiguous", { review, assignment: to, attempt: this.deliveryState(to)?.attempt }, { chain, seq, thread });
      return to;
    }
    const claim = claimOf(text, outcome);
    for (const r of mine) {
      // A retry's second reply is checked afresh.
      this.#run("UPDATE coordination_request SET reply_seq = ?, claim = ?, recovered = 0, outcome = CASE WHEN outcome IN ('committed','unverified','unanswered') THEN NULL ELSE outcome END WHERE review_id = ? AND chain_n = ? AND seq = ?", seq, claim, review, chain, r.seq);
    }
    this.#event("replied", { review, assignment: to }, { chain, seq, thread, claim, declared: outcome !== null });
    return to;
  }

  /**
   * Checks an assignment against what git and its replies show. The checkout is released only when its writer is known to
   * have stopped. Until then it stays taken and the assignment reads unknown, though every request may be accounted for.
   */
  finish(id: number, { result, stopped, state, commits, approved, protectedWork }: Ending): void {
    this.#tx(() => {
      const found = this.assignment(id);
      if (found === null) return;
      const at = this.#at();
      const attempt = this.attempts(id).at(-1) ?? null;
      const requests = this.requestsIn(id);
      const credited = this.#credit(id, commits);
      for (const commit of commits) {
        const named = requests.filter((r) => !closedByUser(r.outcome) && credited(r).includes(commit)).map(refOf);
        for (const file of commit.files) this.#effect({ ...file, checkout: found.checkout, operation: null, assignment: id, attempt: attempt?.n ?? null, review: found.review, commit: commit.sha, requests: named, at });
      }
      this.#tally(id, commits, approved);
      if (stopped) this.#dropPassedOver(id);
      // One that stopped before can only lose what it left. A file changed since is someone else's.
      const before = found.state === "attention" ? (attempt?.leftovers ?? {}) : null;
      // Never turn a user's file into a retry's own work, even if it was staged or modified during this run.
      const { paths: protectedPaths, edits } = protectedWork;
      const affected = new Set<string>();
      // A missing entry matters too. Restoring a file to HEAD would discard its pre-existing edits.
      for (const [path, version] of Object.entries(edits)) {
        if (!Object.hasOwn(state.dirty, path) || state.dirty[path] !== version) affected.add(path);
      }
      const start = commits.findIndex(c => c.sha === attempt?.head);
      for (const commit of commits.slice(start + 1)) {
        for (const file of commit.files) if (protectedPath(protectedPaths, file.path)) affected.add(file.path);
      }
      const leftovers: Versions = Object.fromEntries(Object.entries(state.dirty).filter(([path, version]) => {
        if (protectedPath(protectedPaths, path)) {
          if (state.staged.includes(path) || (!Object.hasOwn(edits, path) && this.#accountOf(found.checkout, path, version) === null)) affected.add(path);
          return false;
        }
        return (before === null || (Object.hasOwn(before, path) && before[path] === version)) && this.#accountOf(found.checkout, path, version) === null;
      }));
      const warning = [
        ...(affected.size ? [`Check changes to protected files: ${[...affected].slice(0, 8).join(", ")}.`] : []),
        ...(state.branch !== found.branch ? [`The writer left ${state.branch ?? "a detached commit"} checked out, not ${found.branch}.`] : []),
      ].join(" ") || null;
      const problem = problemOf(this.requestsIn(id), Object.keys(leftovers), warning);
      if (!stopped) return this.uncertain(id, `${NO_ENDING[result] ?? "The writer may still be running."} ${problem ?? "Every request is accounted for, which doesn't show that the writer stopped."}`);
      if (before === null) {
        for (const [path, version] of Object.entries(leftovers)) {
          this.#effect({ checkout: found.checkout, operation: null, assignment: id, attempt: attempt?.n ?? null, review: found.review, commit: null, path, change: version === null ? "deleted" : "modified", before: null, after: version, requests: [], at });
        }
      }
      this.#endAttempt(id, result, leftovers, warning);
      this.#move(id, problem === null ? "done" : "attention", problem, { result, run: attempt?.run ?? null, commits: commits.map((c) => c.sha), leftovers: Object.keys(leftovers) });
      this.#release(id);
    });
  }

  /**
   * The commits that count for a chain in this assignment: those that name it in a trailer and were made by no other
   * assignment with a request of the same chain. A chain's trailer is the same for all its requests, so a follow-up's
   * commit would otherwise pass for the answer to an earlier one.
   */
  #credit(id: number, commits: readonly Commit[]): (of: Pick<RequestRef, "review" | "chain">) => readonly Commit[] {
    const found = new Map<string, readonly Commit[]>();
    return ({ review, chain }) => {
      const name = `${review}/${chain}`;
      const known = found.get(name);
      if (known !== undefined) return known;
      // A chain trailer cannot distinguish messages grouped into one assignment.
      if (this.requestsIn(id).filter(r => r.chain === chain).length !== 1) return [];
      const named = commits.filter((commit) => commit.trailers.includes(name));
      const others = named.length === 0 ? [] : this.#requests("review_id = ? AND chain_n = ? AND assignment_id <> ?", review, chain, id);
      const theirs = new Set(others.flatMap((r) => r.commits));
      // One that is writing now has not had its commits counted yet, so a new one is taken for its. This one's own are known, unless it is the writer.
      const own = new Set(this.requestsIn(id).filter((r) => r.chain === chain && r.review === review).flatMap((r) => r.commits));
      const writing = !WRITING.has(this.assignment(id)?.state ?? "done") && others.some((r) => r.assignment !== null && WRITING.has(this.assignment(r.assignment)?.state ?? "done"));
      const mine = named.filter((commit) => own.has(commit.sha) || (!theirs.has(commit.sha) && !writing));
      found.set(name, mine);
      return mine;
    };
  }

  /** Stores what became of each request, from the branch's commits. One already accounted for only gains the commits made since. */
  #tally(id: number, commits: readonly Commit[], approved: ReadonlySet<ChainN>): void {
    const credited = this.#credit(id, commits);
    for (const r of this.requestsIn(id)) {
      if(closedByUser(r.outcome)) continue;
      if(this.ledger.account(r,new Set(commits.map(c=>c.sha)))) continue;
      const own=this.ledger.forRequest(r);
      const mine = credited(r).map((commit) => commit.sha);
      if(mine.length && !r.replySeq && r.outcome!=="committed") this.#event("commit_observed",{review:r.review,assignment:id,attempt:this.attempts(id).at(-1)?.n??null},
        {chain:r.chain,entry:r.seq,commits:mine,confidence:"trailer only",report:"missing"});
      if (closedByUser(r.outcome) || (accountedFor(r.outcome) && (r.replySeq === null || r.recovered || mine.length <= r.commits.length))) continue;
      this.#run("UPDATE coordination_request SET outcome = ?, commits_json = ? WHERE review_id = ? AND chain_n = ? AND seq = ?", outcomeOf(r, mine, own.length ? own.every(p=>p.state!=="open") : approved.has(r.chain)), JSON.stringify(mine), r.review, r.chain, r.seq);
    }
  }

  /** Its writer has stopped, so what the user passed over and it didn't do is done with. A commit still gets its reply. */
  #dropPassedOver(id: number): void {
    const changed=this.#all("UPDATE coordination_request SET outcome = 'superseded' WHERE assignment_id = ? AND passed_over = 1 AND (outcome IS NULL OR outcome IN ('unanswered','unverified')) RETURNING review_id,chain_n,seq", id);
    for(const row of changed) this.ledger.setAside({review:row.review_id as ReviewId,chain:Number(row.chain_n) as ChainN,seq:Number(row.seq)},this.#at());
  }

  /** Re-read Git facts. Only a real writer message can supply a reply. */
  reconcile(id:number,commits:readonly Commit[],approved:ReadonlySet<ChainN>, _legacy?:null):readonly CoordinatedRequest[] {
    return this.#tx(() => {
      const found = this.assignment(id);
      if (found === null) return [];
      this.#tally(id, commits, approved);
      if (found.state === "attention") {
        const problem = this.#remainingProblem(id, this.requestsIn(id));
        if (problem !== found.problem) this.#move(id, problem === null ? "done" : "attention", problem);
      } else this.#run("UPDATE coordination_request SET outcome = NULL WHERE assignment_id = ? AND outcome = 'unanswered'", id);
      return this.requestsIn(id).filter((r) => !accountedFor(r.outcome) && r.outcome!=="committed");
    });
  }

  /** Drops an assignment whose review was deleted before anything was sent. */
  cancelTaken(id: number): void {
    this.#tx(() => {
      this.#move(id, "cancelled");
      this.#release(id);
    });
  }

  missingReport(id:number) {
    this.#tx(()=>{
      this.#move(id,"attention",this.#remainingProblem(id,this.requestsIn(id))??"A commit has no report. Inspect the change.");
      this.#release(id);
    });
  }

  /** Ends an assignment with nothing left to send. */
  close(id: number): void {
    this.#tx(() => {
      this.#move(id, "done");
      this.#release(id);
    });
  }

  /** Follows a branch that was checked out in another folder since, or a review whose tip branch was changed. */
  rehome(id: number, checkout: string, branch: string): void {
    this.#run("UPDATE coordination_assignment SET checkout = ?, branch = ? WHERE id = ?", checkout, branch, id);
  }

  /** Puts a stopped assignment back in the queue. `fresh` gives it a new session. A conflict is the user's to settle first. */
  requeue(id: number, fresh: boolean, scopeToken?: string): boolean {
    return this.#tx(() => {
      const change = this.ledger.scopeChange(id);
      if (this.waitsFor(id).length || change?.token !== scopeToken || change?.blocked) return false;
      if (change) this.ledger.confirm(id, change);
      this.#settleHold(id, "checked again");
      this.#run("UPDATE coordination_assignment SET fresh = ? WHERE id = ?", fresh ? 1 : 0, id);
      // What nobody answered waits for a writer again.
      this.#run("UPDATE coordination_request SET outcome = NULL WHERE assignment_id = ? AND outcome = 'unanswered'", id);
      this.#move(id, "queued", null, { fresh, ...(change && { confirmedScope: change.items }) });
      return true;
    });
  }

  /**
   * The app opened again. What was never sent is queued again. What may have been sent keeps its checkout and reads
   * unknown until a reading or the user says otherwise.
   */
  recover(): void {
    this.#tx(() => {
      for (const { id, state } of this.#assignments("state IN ('preparing','dispatching')")) {
        if (state === "preparing") {
          this.#move(id, "queued");
          this.#release(id);
        } else this.uncertain(id, "revdoc closed while sending this. A writer may have it.");
      }
    });
  }

  // ---- what the user settles ----

  /**
   * Settles a conflict. `keep` sets aside the requests that contradict the kept one, and no others, though they may share
   * its chain. What else of the hold still contradicts itself is held again. Null when the hold is not an open conflict,
   * or `keep` names no request of it that can still be chosen.
   */
  resolveConflict(holdId: number, resolution: ConflictResolution): Assignment | null {
    return this.#tx(() => {
      const hold = this.#holds("id = ? AND resolved_at IS NULL", holdId)[0];
      if (hold === undefined || hold.kind !== "conflict") return null;
      if (resolution.kind === "both") {
        this.#guide(hold.assignment, resolution.guidance);
        this.#settleHold(hold.assignment, JSON.stringify(resolution));
        this.#move(hold.assignment, "queued", null, { resolution });
        return this.assignment(hold.assignment);
      }
      const { request: kept } = resolution;
      const refs = hold.detail.requests ?? [];
      const is = (a: RequestRef, b: RequestRef): boolean => requestKey(a) === requestKey(b);
      const now = this.#requests("review_id = ? AND chain_n = ? AND seq = ?", kept.review, kept.chain, kept.seq)[0];
      if (!refs.some((r) => is(r, kept)) || (now !== undefined && closedByUser(now.outcome))) return null;
      // A hold from before the pairs were kept was only ever between chains.
      const against = hold.detail.pairs?.flatMap(({ a, b }) => (is(a, kept) ? [b] : is(b, kept) ? [a] : [])) ?? refs.filter((r) => !(r.review === kept.review && r.chain === kept.chain));
      const dropped = [...new Map(against.map((r) => [requestKey(r), refOf(r)])).values()];
      const touched = new Set([hold.assignment]);
      for (const ref of dropped) {
        const r = this.#requests("review_id = ? AND chain_n = ? AND seq = ?", ref.review, ref.chain, ref.seq)[0];
        if (r === undefined || r.assignment === null || accountedFor(r.outcome)) continue;
        // One a writer has goes on, and the kept one follows it. If that writer stops without it, nobody takes it up again.
        this.#run("UPDATE coordination_request SET passed_over = 1 WHERE review_id = ? AND chain_n = ? AND seq = ?", r.review, r.chain, r.seq);
        if (WRITING.has(this.assignment(r.assignment)?.state ?? "done")) continue;
        this.#dropPassedOver(r.assignment);
        touched.add(r.assignment);
      }
      const of = (r: RequestRef): string => `chain ${r.chain}, entry ${r.seq}${r.review === hold.review ? "" : ` of review ${r.review}`}`;
      const aside = dropped.length === 0 ? "" : ` It sets aside ${dropped.map(of).join("; ")}. Don't do that, whatever the conversation shows.`;
      this.#guide(hold.assignment, `The user chose ${of(kept)} where these requests conflict. Follow it, and leave out what contradicts it.${aside}`);
      // A hold elsewhere can have been about a request that is out of the way now.
      for (const { id } of this.#assignments("checkout = ? AND state = 'held'", hold.checkout)) touched.add(id);
      for (const id of touched) this.#settled(id, resolution, id === hold.assignment);
      return this.assignment(hold.assignment);
    });
  }

  /** Takes an assignment on after the user set a request aside: to its end, back to the queue, or to what is left of its conflict. `chosen` is for the one they settled. */
  #settled(id: number, resolution: ConflictResolution, chosen: boolean): void {
    const found = this.assignment(id);
    if (found === null || found.state === "preparing") return;
    const requests = this.requestsIn(id);
    if (found.state === "attention") {
      const problem = this.#remainingProblem(id, requests);
      if (problem !== found.problem) this.#move(id, problem === null ? "done" : "attention", problem, { resolution });
      return;
    }
    const open = this.#holds("assignment_id = ? AND resolved_at IS NULL", id)[0];
    if (requests.every((r) => accountedFor(r.outcome))) {
      this.#settleHold(id, JSON.stringify(resolution));
      return this.#move(id, "done", null, { resolution });
    }
    if (open?.kind !== "conflict" || (open.detail.pairs === undefined && !chosen)) return;
    const pairs = open.detail.pairs ?? [];
    const aside = (r: RequestRef): boolean => {
      const row = this.#get("SELECT outcome, passed_over FROM coordination_request WHERE review_id = ? AND chain_n = ? AND seq = ?", r.review, r.chain, r.seq);
      return row !== undefined && (Number(row.passed_over) === 1 || closedByUser(strOrNull(row.outcome) as Outcome | null));
    };
    const left = pairs.filter(({ a, b }) => !aside(a) && !aside(b) && !(chosen && resolution.kind === "keep" && [a, b].some((r) => requestKey(r) === requestKey(resolution.request))));
    if (left.length > 0 && left.length === pairs.length) return;
    this.#settleHold(id, JSON.stringify(resolution));
    if (left.length === 0) return this.#move(id, "queued", null, { resolution });
    this.#hold(id, "conflict", conflictMessage(left), conflictDetail(left));
  }

  /** Adds to what the writer is told of the user's choices. A group can have more than one conflict to settle. */
  #guide(id: number, words: string): void {
    const before = this.assignment(id)?.guidance ?? null;
    this.#run("UPDATE coordination_assignment SET guidance = ? WHERE id = ?", before === null ? words : `${before}\n${words}`, id);
  }

  /**
   * The user says the uncommitted files an assignment is held for are theirs and stay as they are. It counts for the
   * content the hold saw, and not for a file a held request covers, which must be committed or put away first. Answers
   * the files it couldn't take, or null when there is no such hold.
   */
  accountForEdits(holdId: number, note: string): readonly string[] | null {
    return this.#tx(() => {
      const hold = this.#holds("id = ? AND resolved_at IS NULL", holdId)[0];
      if (hold === undefined || hold.kind !== "edits") return null;
      const files = hold.detail.files ?? [];
      const touching = files.filter((file) => file.touches).map((file) => file.path);
      if (touching.length > 0) return touching;
      for (const file of files) this.#account(hold.checkout, file.path, file.version, note, this.#at());
      this.#event("edits_accounted", { checkout: hold.checkout, review: hold.review, assignment: hold.assignment }, { fileCount: files.length, note });
      if (!this.requeue(hold.assignment, this.assignment(hold.assignment)?.fresh ?? false)) {
        this.#settleHold(hold.assignment, "edits accounted for");
        this.hold(hold.assignment, "checkout", "The edits are accounted for. Check the updated scope and prerequisites before continuing.");
      }
      return [];
    });
  }

  /** The user takes what a stopped writer left as it is. Its requests are closed, and nothing is sent. */
  acknowledge(id: number, note: string, expected: string): boolean {
    return this.#closeRequests(id, ["attention"], "acknowledged", "done", note, expected);
  }

  /** Takes an assignment no writer has out of the queue. */
  cancel(id: number, expected: string): boolean {
    return this.#closeRequests(id, ["queued", "held", "unsent", "attention"], "cancelled", "cancelled", null, expected);
  }

  #closeRequests(id: number, from: readonly AssignmentState[], outcome: Outcome, state: AssignmentState, note: string | null, expected: string): boolean {
    return this.#tx(() => {
      const found = this.assignment(id);
      if (found === null || !from.includes(found.state) || !expected || this.#view(found).expected !== expected) return false;
      for (const r of this.requestsIn(id)) {
        if (!accountedFor(r.outcome)) this.#run("UPDATE coordination_request SET outcome = ? WHERE review_id = ? AND chain_n = ? AND seq = ?", outcome, r.review, r.chain, r.seq);
      }
      this.#settleHold(id, outcome);
      this.#move(id, state, null, note === null ? {} : { note });
      return true;
    });
  }

  /**
   * Deletes a deleted review's rows. One whose writer is still in the checkout keeps the assignment, with no words, until
   * that writer stops.
   */
  forgetReview(review: ReviewId): void {
    this.#tx(() => {
      for (const { id, state } of this.assignments(review)) {
        if (state === "preparing" || state === "dispatching" || state === "working" || state === "unknown") {
          this.#run("UPDATE coordination_assignment SET purge = 1, guidance = NULL WHERE id = ?", id);
          this.#run("UPDATE coordination_event SET detail_json = json_remove(detail_json, '$.plan') WHERE assignment_id = ? AND kind = 'assigned'", id);
          this.#run("UPDATE coordination_request SET text = '', anchor_json = '{\"kind\":\"review\"}' WHERE assignment_id = ?", id);
          this.#run("UPDATE coordination_attempt SET prompt = '' WHERE assignment_id = ?", id);
        } else this.#forget(id);
      }
      this.#run("DELETE FROM coordination_request WHERE review_id = ? AND assignment_id IS NULL", review);
    });
  }

  #forget(id: number): void {
    for (const table of ["request", "attempt", "hold", "effect", "event"]) this.#run(`DELETE FROM coordination_${table} WHERE assignment_id = ?`, id);
    this.#run("DELETE FROM coordination_assignment WHERE id = ?", id);
  }

  // ---- reading ----

  status(review: ReviewId): ReviewCoordination {
    const assignments = this.assignments(review);
    const checkouts = new Set([...assignments, ...this.sessions().filter((s) => s.review === review)].map((a) => a.checkout));
    return { assignments, leases: this.leases().filter((lease) => checkouts.has(lease.checkout)) };
  }

  assignments(review: ReviewId, round: RoundN | null = null): AssignmentView[] {
    const found = round === null ? this.#assignments("review_id = ? ORDER BY id", review) : this.#assignments("review_id = ? AND round_n = ? ORDER BY id", review, round);
    return found.map((a) => this.#view(a));
  }

  current(id: number, expected: string) {
    const a = this.assignment(id);
    return !!a && !!expected && this.#view(a).expected === expected;
  }

  #view(a: Assignment): AssignmentView {
    const hold = this.#holds("assignment_id = ? AND resolved_at IS NULL", a.id)[0];
    const waitsFor = this.waitsFor(a.id);
    const scope = ["held", "attention", "unsent"].includes(a.state) ? this.ledger.scopeChange(a.id) : undefined;
    const requests = this.requestsIn(a.id);
    const inspect = a.state === "attention" && requests.some(r => r.outcome === "unanswered") && this.ledger.nothingToRepeat(a.id);
    const attempts = this.attempts(a.id);
    const last = attempts.at(-1);
    const expected = a.state === "done" || a.state === "cancelled" ? undefined : digest([
      a, hold?.id, waitsFor, scope?.token, requests, last?.n, last?.threadId, last?.run, last?.result,
      last?.head, last?.leftovers, requests.map(r => this.ledger.forRequest(r).map(p => p.expected)),
    ]);
    return {
      ...a, expected, requests, attempts,
      ...(scope && { scopeChange: { token: scope.token, items: scope.items, blocked: scope.blocked } }),
      ...(inspect && { inspectionOnly: true }),
      ...(waitsFor.length ? { waitsFor } : {}),
      hold: hold ? { ...hold, detail: holdSummary(hold.detail) } : null,
    };
  }

  assignment(id: number): Assignment | null {
    return this.#assignments("id = ?", id)[0] ?? null;
  }

  /** The decision guard needs the current attempt identity, never its prompt or checkout inventory. */
  deliveryState(assignment: number) {
    const row = this.#get(`SELECT a.state, t.n, t.run_id FROM coordination_assignment a
      LEFT JOIN coordination_attempt t ON t.assignment_id = a.id
      WHERE a.id = ? ORDER BY t.n DESC LIMIT 1`, assignment);
    return row && { state: str(row.state), attempt: numOrNull(row.n), run: strOrNull(row.run_id) };
  }

  /** Same guard fields for every assignment on the overview, without loading prompts or inventories. */
  deliveryStates(review: ReviewId) {
    const rows = this.#all(`SELECT a.id, a.state, t.n, t.run_id FROM coordination_assignment a
      LEFT JOIN coordination_attempt t ON t.assignment_id=a.id AND t.n=(
        SELECT max(n) FROM coordination_attempt WHERE assignment_id=a.id)
      WHERE a.review_id=?`, review);
    return new Map(rows.map(r => [Number(r.id), { state: str(r.state), attempt: numOrNull(r.n), run: strOrNull(r.run_id) }]));
  }

  attempts(assignment: number): Attempt[] {
    // Old attempts can hold multi-megabyte messages. Leave the original on disk and never load the private baseline here.
    return this.#all(`SELECT n, thread_n, thread_id, head, versions_json, since_request_json, since_assignment_json,
      CASE WHEN length(prompt) > 16000 THEN substr(prompt, 1, 16000) || char(10) || '… (message preview)' ELSE prompt END AS prompt,
      run_known, known_run, ran, run_id, result, leftovers_json, started_at, ended_at
      FROM coordination_attempt WHERE assignment_id = ? ORDER BY n`, assignment).map((r) => ({
      assignment, n: Number(r.n), thread: numOrNull(r.thread_n) as ThreadN | null, threadId: strOrNull(r.thread_id) as ThreadId | null, head: str(r.head), versions: json(r.versions_json),
      sinceRequest: json(r.since_request_json), sinceAssignment: json(r.since_assignment_json), prompt: str(r.prompt), knownRun: Number(r.run_known) === 1 ? strOrNull(r.known_run) : undefined,
      ran: Number(r.ran) === 1, run: strOrNull(r.run_id), result: strOrNull(r.result), leftovers: json(r.leftovers_json), startedAt: str(r.started_at), endedAt: strOrNull(r.ended_at),
    }));
  }

  /** A bounded handover from earlier writers. Never give the next one prior messages or unsent drafts. */
  recentFixes(review: ReviewId, assignment: number) {
    return this.#all(
      `SELECT chain_n, commits_json FROM coordination_request
       WHERE review_id = ? AND assignment_id <> ? AND passed_over = 0 AND outcome = 'changed'
       ORDER BY assignment_id DESC, seq DESC LIMIT 8`, review, assignment,
    ).map(row => ({ chain: Number(row.chain_n), commits: json<string[]>(row.commits_json).slice(-3) }));
  }

  requestsInReview(review: ReviewId): CoordinatedRequest[] {
    return this.#requests("review_id = ?", review);
  }

  requestsFor(review: ReviewId, chain: ChainN): CoordinatedRequest[] {
    return this.#requests("review_id = ? AND chain_n = ?", review, chain);
  }

  requestsIn(assignment: number): CoordinatedRequest[] {
    return this.#requests("assignment_id = ?", assignment);
  }

  /**
   * The requests a thread has in hand or still owes an answer, without those the user settled. They are the ones of the
   * assignment it is writing now, or else of its latest that needs the user. A chain it was given again since is left
   * out of the older one, since nothing in a reply says which of the two it answers, unless `assignment` does.
   */
  requestsOf(review: ReviewId, thread: ThreadN, assignment: number | null = null): CoordinatedRequest[] {
    const given = this.#all(
      `SELECT t.assignment_id AS id, t.n AS attempt, a.state AS state FROM coordination_attempt t JOIN coordination_assignment a ON a.id = t.assignment_id
       WHERE a.review_id = ? AND t.thread_n = ? AND t.n = (SELECT max(x.n) FROM coordination_attempt x WHERE x.assignment_id = t.assignment_id AND x.result IS NOT 'not sent') ORDER BY t.rowid DESC`, review, thread,
    ).map((r) => ({ id: Number(r.id), attempt: Number(r.attempt), state: str(r.state) as AssignmentState }));
    const owes = ({ state }: { readonly state: AssignmentState }): boolean => WRITING.has(state) || state === "attention";
    const at = given.findIndex((a) => (assignment === null ? WRITING.has(a.state) : a.id === assignment && owes(a)));
    const found = at >= 0 || assignment !== null ? at : given.findIndex(owes);
    const mine = given[found];
    if (mine === undefined) return [];
    const report = this.ledger.previous(mine.id, mine.attempt);
    if (report && report.status !== "invalid") return [];
    const since = new Set(assignment !== null || WRITING.has(mine.state) ? [] : given.slice(0, found).flatMap((a) => this.requestsIn(a.id).map((r) => r.chain)));
    // A chain-only report is saved once per attempt. It gives no request
    // credit, but the writer should not be prompted to submit it again.
    const reported = this.#all(`SELECT json_extract(detail_json, '$.chain') AS chain FROM coordination_event
      WHERE review_id = ? AND assignment_id = ? AND attempt = ? AND kind = 'reply_ambiguous'`, review, mine.id, mine.attempt);
    for (const row of reported) since.add(Number(row.chain) as ChainN);
    return this.requestsIn(mine.id).filter((r) => !closedByUser(r.outcome) && !since.has(r.chain));
  }

  /** The requests of a review that are not `assignment`'s to do: the user set them aside, or they wait for their own turn. */
  withheld(review: ReviewId, assignment: number): RequestRef[] {
    return this.#requests("review_id = ? AND assignment_id IS NOT NULL AND (outcome = 'superseded' OR passed_over = 1 OR (assignment_id <> ? AND outcome IS NULL))", review, assignment).map(refOf);
  }

  /**
   * The open requests of the same review that other assignments hold and that bear on `assignment`'s: they share a file
   * or an item with it, or one of the two is about the whole review. A writer is told of them so it knows what else is
   * under way, and does none of them. What the user set aside, what is accounted for, and what was never sent are left
   * out. Those being written come first.
   */
  related(assignment: number): RelatedRequest[] {
    const own = this.assignment(assignment);
    if (own === null) return [];
    const mine = this.requestsIn(assignment);
    const files = new Set(mine.flatMap((r) => r.files ?? []));
    const items = new Set(mine.flatMap((r) => (r.anchor.kind === "review" ? [] : [r.anchor.item])));
    const wide = mine.some((r) => r.files === null);
    const states = new Map(this.#assignments(`review_id = ? AND id <> ? AND state IN ${OPEN}`, own.review, assignment).map((a) => [a.id, a.state]));
    const bears = (r: CoordinatedRequest): boolean =>
      wide || r.files === null || r.files.some((file) => files.has(file)) || (r.anchor.kind !== "review" && items.has(r.anchor.item));
    const found = this.#requests("review_id = ? AND assignment_id IS NOT NULL AND assignment_id <> ? AND passed_over = 0 AND text <> ''", own.review, assignment)
      .filter((r) => r.assignment !== null && states.has(r.assignment) && !accountedFor(r.outcome) && !closedByUser(r.outcome) && bears(r))
      .map((r): RelatedRequest => ({ ...refOf(r), anchor: r.anchor, files: r.files, text: r.text, assignment: r.assignment ?? 0, writing: WRITING.has(states.get(r.assignment ?? 0) ?? "queued") }));
    return [...found.filter((r) => r.writing), ...found.filter((r) => !r.writing)];
  }

  /** The last session that worked on one of the chains in this checkout and finished, for a follow-up to go back to. */
  lastThread(review: ReviewId, checkout: string, chains: ReadonlySet<ChainN>): { readonly thread: ThreadN; readonly threadId: ThreadId } | null {
    for (const a of this.#assignments("review_id = ? AND checkout = ? AND state IN ('done','queued','preparing','attention') ORDER BY id DESC", review, checkout)) {
      const last = this.attempts(a.id).at(-1);
      if (last?.thread != null && last.threadId !== null && this.requestsIn(a.id).some((r) => chains.has(r.chain))) return { thread: last.thread, threadId: last.threadId };
    }
    return null;
  }

  wrote(review: ReviewId, thread: ThreadN): boolean {
    return this.#get("SELECT 1 FROM coordination_attempt t JOIN coordination_assignment a ON a.id = t.assignment_id WHERE a.review_id = ? AND t.thread_n = ?", review, thread) !== undefined;
  }

  /** The assignments whose writer holds a checkout, for the poller to read. */
  outstanding(): Assignment[] {
    return this.#assignments("state IN ('working','unknown') ORDER BY id");
  }

  queuedCheckouts(): string[] {
    return this.#all("SELECT DISTINCT checkout FROM coordination_assignment WHERE state = 'queued'").map((r) => str(r.checkout));
  }

  leases(): Lease[] {
    return this.#leases("1 = 1");
  }

  lease(checkout: string): Lease | null {
    return this.#leases("l.checkout = ?", checkout)[0] ?? null;
  }

  /**
   * Whether closing the app would cut off the holder of any checkout, or may: an agent, a test run, or a write this
   * process is making. A write an earlier process left behind doesn't count, whoever has its pid now. The app runs once
   * for each home, so that process is gone.
   */
  inUse(): boolean {
    return this.#all("SELECT l.assignment_id, o.session_state, o.token FROM coordination_lease l LEFT JOIN coordination_operation o ON o.id = l.operation_id")
      .some((r) => r.assignment_id !== null || r.session_state !== null || running.has(str(r.token)));
  }

  holds(review: ReviewId): Hold[] {
    return this.#holds("resolved_at IS NULL AND assignment_id IN (SELECT id FROM coordination_assignment WHERE review_id = ?) ORDER BY id", review);
  }

  holdById(id: number): Hold | null {
    return this.#holds("id = ?", id)[0] ?? null;
  }

  operations(checkout: string): Operation[] {
    return this.#all("SELECT * FROM coordination_operation WHERE checkout = ? ORDER BY id", checkout).map((r) => ({
      id: Number(r.id), checkout: str(r.checkout), reason: str(r.reason), state: str(r.state) as Operation["state"], headBefore: strOrNull(r.head_before), headAfter: strOrNull(r.head_after),
      error: strOrNull(r.error), startedAt: str(r.started_at), endedAt: strOrNull(r.ended_at),
    }));
  }

  /** What writes did to files, oldest first. */
  effects(where: { readonly review?: ReviewId; readonly checkout?: string; readonly assignment?: number; readonly path?: string }): FileEffect[] {
    return this.#filtered("coordination_effect", { review_id: where.review, checkout: where.checkout, assignment_id: where.assignment, path: where.path }, "ORDER BY id").map((r) => ({
      id: Number(r.id), checkout: str(r.checkout), source: r.assignment_id === null ? { kind: "operation", id: Number(r.operation_id) } : { kind: "assignment", id: Number(r.assignment_id) },
      review: strOrNull(r.review_id) as ReviewId | null, attempt: numOrNull(r.attempt), commit: strOrNull(r.commit_sha), path: str(r.path), change: str(r.change) as FileEffect["change"],
      before: strOrNull(r.before_version), after: strOrNull(r.after_version), requests: json(r.requests_json), at: str(r.at),
    }));
  }

  /** Oldest first for forward readers. Work reads newest first with an exclusive cursor. */
  journal(where: { readonly review?: ReviewId; readonly checkout?: string; readonly assignment?: number; readonly after?: number; readonly limit?: number; readonly newest?: boolean; readonly before?: number } = {}): JournalEntry[] {
    const filter = { review_id: where.review, checkout: where.checkout, assignment_id: where.assignment };
    const before = where.before === undefined ? "" : " AND seq < " + Math.trunc(where.before);
    const order = where.newest ? "DESC" : "ASC";
    // Earlier journals duplicated the complete hold in each event. Only project its count for Work.
    const fields = `seq, at, kind, checkout, review_id, assignment_id, attempt, operation_id,
      CASE WHEN kind IN ('hold_opened', 'edits_accounted') AND json_array_length(detail_json, '$.files') > ${HOLD_SAMPLE}
        THEN json_set(json_remove(detail_json, '$.files'), '$.fileCount', json_array_length(detail_json, '$.files'))
        ELSE detail_json END AS detail_json`;
    return this.#filtered("coordination_event", filter, `AND seq > ${Math.trunc(where.after ?? 0)}${before} ORDER BY seq ${order} LIMIT ${Math.trunc(where.limit ?? 500)}`, fields).map((r) => ({
      seq: Number(r.seq), at: str(r.at), kind: str(r.kind), checkout: strOrNull(r.checkout), review: strOrNull(r.review_id) as ReviewId | null, assignment: numOrNull(r.assignment_id),
      attempt: numOrNull(r.attempt), operation: numOrNull(r.operation_id), detail: json(r.detail_json),
    }));
  }

  /** Who made a commit and why, as far as the journal knows. */
  explain(review: ReviewId, checkout: string, commit: Pick<Commit, "sha" | "author">): { readonly who: string; readonly why: string | null } {
    const row = this.#get("SELECT * FROM coordination_effect WHERE review_id = ? AND checkout = ? AND commit_sha = ? ORDER BY requests_json DESC LIMIT 1", review, checkout, commit.sha);
    if (row === undefined) return { who: commit.author, why: null };
    if (row.operation_id !== null) return { who: "the app", why: strOrNull(this.#get("SELECT reason FROM coordination_operation WHERE id = ?", Number(row.operation_id))?.reason) };
    const refs = new Set(json<RequestRef[]>(row.requests_json).map(requestKey));
    const asked = this.requestsIn(Number(row.assignment_id)).filter((r) => refs.has(requestKey(r)));
    // Nothing ties a commit with no trailer to the writer, though it was made while that writer had the checkout.
    if (asked.length === 0) return { who: commit.author, why: null };
    const thread = this.attempts(Number(row.assignment_id)).find((attempt) => attempt.n === Number(row.attempt))?.thread;
    return { who: `thread ${thread ?? "unknown"} of review ${str(row.review_id)}`, why: asked.map((r) => `chain ${r.chain}: ${r.text}`).join("; ") };
  }

  /** Keep unfinished work visible even when Git would group it in an untracked directory. */
  unfinishedPaths(checkout: string): string[] {
    return this.#all("SELECT DISTINCT path FROM coordination_effect WHERE checkout = ? AND commit_sha IS NULL AND assignment_id IS NOT NULL", checkout).map(row => str(row.path));
  }

  protectedWork(id: number): Ending["protectedWork"] {
    const row = this.#get("SELECT protected_json FROM coordination_attempt WHERE assignment_id = ? ORDER BY n DESC LIMIT 1", id);
    const saved = row ? json<Dispatch["protectedWork"] | string[]>(row.protected_json) : [];
    if (Array.isArray(saved)) return { paths: new Set(saved), edits: {} };
    return { paths: new Set([...saved.untracked, ...Object.keys(saved.edits)]), edits: saved.edits };
  }

  /** The uncommitted files that keep an assignment from starting. What its own last attempt left is its to finish. */
  blocking(id: number, dirty: Versions, scope: ReadonlySet<string>): DirtyFile[] {
    const found = this.assignment(id);
    if (found === null) return [];
    const own = this.attempts(id).at(-1)?.leftovers ?? {};
    return Object.entries(dirty).flatMap(([path, version]): DirtyFile[] => {
      if (Object.hasOwn(own, path) && own[path] === version) return [];
      const touches = scope.has(path);
      const leftBy = this.#leftBy(found.checkout, path, version);
      if (!touches && !leftBy) return [];
      const reason = this.#accountOf(found.checkout, path, version);
      return !touches && reason !== null ? [] : [{ path, version, touches, reason: reason ?? leftBy }];
    });
  }

  /** Only explain known edits. The rest stay in the local baseline, outside the prompt. */
  accounted(id: number, dirty: Versions): { readonly path: string; readonly reason: string; readonly own: boolean }[] {
    const checkout = this.assignment(id)?.checkout ?? "";
    const own = this.attempts(id).at(-1)?.leftovers ?? {};
    return Object.entries(dirty).flatMap(([path, version]): { path: string; reason: string; own: boolean }[] => {
      if (Object.hasOwn(own, path) && own[path] === version) return [{ path, reason: "left by your assignment's last attempt", own: true }];
      const reason = this.#accountOf(checkout, path, version);
      return reason === null ? [] : [{ path, reason, own: false }];
    });
  }

  #leftBy(checkout: string, path: string, version: string | null): string | null {
    const row = this.#get("SELECT assignment_id FROM coordination_effect WHERE checkout = ? AND path = ? AND commit_sha IS NULL AND after_version IS ? AND assignment_id IS NOT NULL ORDER BY id DESC", checkout, path, version);
    return row === undefined ? null : `found uncommitted when assignment ${Number(row.assignment_id)} stopped`;
  }

  #accountOf(checkout: string, path: string, version: string | null): string | null {
    return strOrNull(this.#get("SELECT reason FROM coordination_account WHERE checkout = ? AND path = ? AND version IS ?", checkout, path, version)?.reason);
  }

  #account(checkout: string, path: string, version: string | null, reason: string, at: string): void {
    this.#run("INSERT INTO coordination_account VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET version = excluded.version, reason = excluded.reason, at = excluded.at", checkout, path, version, reason, at);
  }

  // ---- rows ----

  #move(id: number, state: AssignmentState, problem: string | null = null, detail: Readonly<Record<string, unknown>> = {}): void {
    const ended = state === "done" || state === "cancelled" ? this.#at() : null;
    // A baseline only guards a live attempt and checks on its outcome. It isn't review history.
    if (ended || state === "unsent" || state === "queued") {
      this.#run("UPDATE coordination_attempt SET protected_json = '[]' WHERE assignment_id = ? AND protected_json <> '[]'", id);
    }
    this.#run("UPDATE coordination_assignment SET state = ?, problem = ?, ended_at = ? WHERE id = ?", state, problem, ended, id);
    const found = this.assignment(id);
    if (found !== null) this.#event(state, { checkout: found.checkout, review: found.review, assignment: id, attempt: this.attempts(id).at(-1)?.n ?? null }, problem === null ? detail : { ...detail, problem });
  }

  #release(id: number): void {
    this.#run("DELETE FROM coordination_lease WHERE assignment_id = ?", id);
    if (this.#get("SELECT 1 FROM coordination_assignment WHERE id = ? AND purge = 1", id) !== undefined) this.#forget(id);
  }

  /** A recovered reply can settle a request but cannot clear a warning about the checkout. */
  #remainingProblem(id: number, requests: readonly CoordinatedRequest[]): string | null {
    const last = this.#get("SELECT checkout_problem, leftovers_json FROM coordination_attempt WHERE assignment_id = ? ORDER BY n DESC LIMIT 1", id);
    return problemOf(requests, last ? Object.keys(json<Versions>(last.leftovers_json)) : [], strOrNull(last?.checkout_problem));
  }

  #endAttempt(id: number, result: string, leftovers: Versions, warning: string | null = null): void {
    this.#run(`UPDATE coordination_attempt SET result = ?, leftovers_json = ?, checkout_problem = ?, ended_at = COALESCE(ended_at, ?) WHERE assignment_id = ? AND n = ${LAST_ATTEMPT}`, result, JSON.stringify(leftovers), warning, this.#at(), id, id);
  }

  #hold(assignment: number, kind: HoldKind, message: string, detail: HoldDetail): void {
    this.#run("INSERT INTO coordination_hold(assignment_id, kind, message, detail_json, created_at) VALUES (?, ?, ?, ?, ?)", assignment, kind, message, JSON.stringify(detail), this.#at());
    const found = this.assignment(assignment);
    this.#event("hold_opened", { checkout: found?.checkout ?? null, review: found?.review ?? null, assignment }, { kind, message, ...holdSummary(detail) });
  }

  #settleHold(assignment: number, resolution: string): void {
    this.#run("UPDATE coordination_hold SET resolved_at = ?, resolution = ? WHERE assignment_id = ? AND resolved_at IS NULL", this.#at(), resolution, assignment);
  }

  #effect(e: Omit<FileEffect, "id" | "source"> & { readonly assignment: number | null; readonly operation: number | null }): void {
    this.#run(
      `INSERT INTO coordination_effect(checkout, assignment_id, attempt, operation_id, review_id, commit_sha, path, change, before_version, after_version, requests_json, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      e.checkout, e.assignment, e.attempt, e.operation, e.review, e.commit, e.path, e.change, e.before, e.after, JSON.stringify(e.requests), e.at,
    );
  }

  #event(kind: string, at: { readonly checkout?: string | null; readonly review?: ReviewId | null; readonly assignment?: number; readonly attempt?: number | null; readonly operation?: number }, detail: Readonly<Record<string, unknown>>): void {
    this.#run(
      "INSERT INTO coordination_event(at, kind, checkout, review_id, assignment_id, attempt, operation_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      this.#at(), kind, at.checkout ?? null, at.review ?? null, at.assignment ?? null, at.attempt ?? null, at.operation ?? null, JSON.stringify(detail),
    );
  }

  #assignments(where: string, ...args: Value[]): Assignment[] {
    const assigned = "(SELECT e.detail_json FROM coordination_event e WHERE e.assignment_id = coordination_assignment.id AND e.kind = 'assigned' ORDER BY e.seq DESC LIMIT 1)";
    const details = `json_extract(COALESCE(${assigned}, '{}'), '$.plan', '$.writerModel')`;
    return this.#all(`SELECT *, ${details} AS details FROM coordination_assignment WHERE ${where}`, ...args).map((r) => {
      const [plan, writerModel] = json<[string | null, Assignment["writerModel"] | null]>(r.details);
      return {
        id: Number(r.id), review: str(r.review_id) as ReviewId, round: Number(r.round_n) as RoundN, checkout: str(r.checkout), branch: str(r.branch), state: str(r.state) as AssignmentState,
        grouping: str(r.grouping), head: str(r.head), versions: json<Assignment["versions"]>(r.versions_json), sentHead: strOrNull(r.sent_head), problem: strOrNull(r.problem), guidance: strOrNull(r.guidance),
        plan, ...(writerModel && { writerModel }),
        fresh: Number(r.fresh) === 1, createdAt: str(r.created_at), endedAt: strOrNull(r.ended_at),
      };
    });
  }

  #requests(where: string, ...args: Value[]): CoordinatedRequest[] {
    return this.#all(`SELECT * FROM coordination_request WHERE ${where} ORDER BY requested_at, chain_n, seq`, ...args).map((r) => ({
      review: str(r.review_id) as ReviewId, chain: Number(r.chain_n) as ChainN, seq: Number(r.seq), round: numOrNull(r.round_n) as RoundN | null, anchor: json(r.anchor_json),
      files: r.files_json === null ? null : json(r.files_json), text: str(r.text), requestedAt: str(r.requested_at),
      basis: r.head === null ? null : { head: str(r.head), versions: json(r.versions_json), exact: Number(r.exact) === 1 }, assignment: numOrNull(r.assignment_id),
      duplicateOf: r.duplicate_json === null ? null : json(r.duplicate_json), outcome: strOrNull(r.outcome) as Outcome | null, replySeq: numOrNull(r.reply_seq), claim: strOrNull(r.claim) as Claim | null,
      commits: json(r.commits_json), recovered: Number(r.recovered) === 1,
    }));
  }

  #holds(where: string, ...args: Value[]): Hold[] {
    return this.#all(`SELECT * FROM coordination_hold WHERE ${where}`, ...args).flatMap((r) => {
      const found = this.assignment(Number(r.assignment_id));
      return found === null ? [] : [{
        id: Number(r.id), assignment: found.id, review: found.review, checkout: found.checkout, kind: str(r.kind) as HoldKind, message: str(r.message), detail: this.#detail(json(r.detail_json)),
        createdAt: str(r.created_at), resolvedAt: strOrNull(r.resolved_at), resolution: strOrNull(r.resolution),
      }];
    });
  }

  /** A conflict's requests with their words, read now, since the words go when their review is deleted. */
  #detail(detail: HoldDetail): HoldDetail {
    if (detail.requests === undefined) return detail;
    return {
      ...detail,
      requests: detail.requests.map((ref) => {
        const row = this.#get("SELECT text, assignment_id FROM coordination_request WHERE review_id = ? AND chain_n = ? AND seq = ?", ref.review, ref.chain, ref.seq);
        return row === undefined ? ref : { ...ref, text: str(row.text), assignment: numOrNull(row.assignment_id) };
      }),
    };
  }

  #leases(where: string, ...args: Value[]): Lease[] {
    return this.#all(
      `SELECT l.*, o.pid, o.token, o.session_state, o.review_id AS session_review, a.state AS assignment_state FROM coordination_lease l
       LEFT JOIN coordination_operation o ON o.id = l.operation_id LEFT JOIN coordination_assignment a ON a.id = l.assignment_id WHERE ${where} ORDER BY l.since`, ...args,
    ).map((r) => ({
      checkout: str(r.checkout), reason: str(r.reason), since: str(r.since),
      holder: r.assignment_id === null ? { kind: "operation", id: Number(r.operation_id) } : { kind: "assignment", id: Number(r.assignment_id) },
      state: r.assignment_id !== null || r.session_state !== null ? ((r.assignment_state ?? r.session_state) === "unknown" ? "unknown" : "active") : alive(Number(r.pid), str(r.token)) ? "active" : "interrupted",
      ...(r.session_state === null ? {} : { session: str(r.session_review) as ReviewId }),
    }));
  }

  #filtered(table: string, filter: Readonly<Record<string, Value | undefined>>, tail: string, fields = "*"): Row[] {
    const set = Object.entries(filter).filter((entry): entry is [string, Value] => entry[1] !== undefined);
    return this.#all(`SELECT ${fields} FROM ${table} WHERE 1 = 1 ${set.map(([column]) => `AND ${column} = ?`).join(" ")} ${tail}`, ...set.map(([, value]) => value));
  }

  #at(): string {
    return this.#now().toISOString();
  }
  #lastId(): number {
    return Number(this.#get("SELECT last_insert_rowid() AS id")?.id);
  }
  #all(sql: string, ...args: Value[]): Row[] {
    return this.#db.prepare(sql).all(...args) as Row[];
  }
  #get(sql: string, ...args: Value[]): Row | undefined {
    return this.#db.prepare(sql).get(...args) as Row | undefined;
  }
  #run(sql: string, ...args: Value[]): void {
    this.#db.prepare(sql).run(...args);
  }
  /** Runs `fn` in the store's transaction when one is open on the shared connection, and in its own otherwise. */
  #tx<T>(fn: () => T): T {
    if (this.#db.isTransaction) return fn();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
}

/** The states in which a writer has an assignment, or may have it. */
const WRITING: ReadonlySet<AssignmentState> = new Set(["dispatching", "working", "unknown"]);
const LAST_ATTEMPT = "(SELECT max(x.n) FROM coordination_attempt x WHERE x.assignment_id = ?)";

/** Why a writer that ended without a finished run keeps its checkout. */
const NO_ENDING: Readonly<Partial<Record<Ending["result"], string>>> = {
  lost: "T3 no longer has the writer's session, so the app can't tell whether it stopped.",
  "never ran": "T3 took the message and never started on it.",
  unconfirmed: "The writer's session is idle, and T3 doesn't show that this assignment's run ended.",
  unreachable: "T3 doesn't answer for the writer's session, so the app can't tell whether it stopped.",
};

const conflictRefs = (conflicts: readonly Conflict[]): RequestRef[] => [...new Map(conflicts.flatMap(({ a, b }) => [a, b]).map((r) => [requestKey(r), refOf(r)])).values()];
const conflictDetail = (conflicts: readonly Conflict[]): HoldDetail => ({ requests: conflictRefs(conflicts), pairs: conflicts.map(({ a, b, why }) => ({ a: refOf(a), b: refOf(b), why })) });
const conflictMessage = (conflicts: readonly Conflict[]): string =>
  conflicts
    .map(({ a, b, why }) => {
      if (a.review === b.review && a.chain === b.chain) return `Chain ${a.chain}, entries ${Math.min(a.seq, b.seq)} and ${Math.max(a.seq, b.seq)}: ${why}`;
      return `Chains ${a.chain} and ${b.chain}${a.review === b.review ? "" : ` (of review ${b.review})`}: ${why}`;
    })
    .join(" ");

/** What a stopped assignment still needs, or null when it needs nothing. */
function problemOf(requests: readonly CoordinatedRequest[], leftovers: readonly string[], branch: string | null): string | null {
  const of = (outcome: Outcome): string => [...new Set(requests.filter((r) => r.outcome === outcome).map((r) => r.chain))].join(", ");
  const [unanswered, committed, unverified] = [of("unanswered"), of("committed"), of("unverified")];
  const said = [
    unanswered === "" ? null : `No commit or reply for chain ${unanswered}.`,
    committed === "" ? null : `Committed with no reply for chain ${committed}.`,
    unverified === "" ? null : `The reply on chain ${unverified} says it changed the code, and no commit names that chain.`,
    leftovers.length === 0 ? null : `Left uncommitted: ${leftovers.slice(0, 10).join(", ")}${leftovers.length > 10 ? ` and ${leftovers.length - 10} more` : ""}.`,
    branch,
  ].filter((line) => line !== null);
  return said.length === 0 ? null : said.join(" ");
}
