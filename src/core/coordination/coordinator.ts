/**
 * The durable half of the coordinator: who may write in each checkout, what each writer was asked, and what it did. It
 * keeps its rows in the store's database and writes them in the caller's transaction when there is one. It talks to no
 * agent: `delivery.ts` sends the work and reports back here.
 *
 * A checkout has one lease, whoever holds it: an agent's assignment across every review, a private session that may
 * write outside one, or a write the app makes through `withCheckout`. An assignment's and a session's lease outlive the
 * app, and go only once the writer is known to have stopped, or the user says so.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChainN, ReviewId, RoundN, ThreadId, ThreadN } from "../types";
import { checkoutOf, commitsBetween, readCheckout, type CheckoutState, type Commit } from "./checkout";
import { plan, type Conflict } from "./plan";
import { createTables } from "./schema";
import {
  accountedFor,
  CheckoutBusyError,
  requestKey,
  type Assignment,
  type AssignmentState,
  type AssignmentView,
  type Attempt,
  type Claim,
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

/** What a reply says it did. The writer is told to open with "Not changed" when it made no commit for the chain. */
export function claimOf(reply: string): Claim {
  if (/^\W*(not|nothing) changed\b/i.test(reply)) return "none";
  return reply.includes("?") ? "question" : "change";
}

function outcomeOf(request: CoordinatedRequest, commits: readonly string[], approved: boolean): Outcome {
  if (request.replySeq !== null) return commits.length > 0 ? "changed" : request.claim === "none" ? "unchanged" : request.claim === "question" ? "asked" : "unverified";
  if (commits.length > 0) return "committed";
  return approved ? "resolved" : "unanswered";
}

/** The commits that name a chain in a trailer. */
const namedBy = (commits: readonly Commit[], { review, chain }: Pick<RequestRef, "review" | "chain">): string[] =>
  commits.filter((commit) => commit.trailers.includes(`${review}/${chain}`)).map((commit) => commit.sha);

const refOf = ({ review, chain, seq }: RequestRef): RequestRef => ({ review, chain, seq });

export type Enrolment = {
  readonly review: ReviewId;
  readonly round: RoundN;
  readonly checkout: string;
  readonly branch: string;
  readonly head: string;
  /** Every file the requests cover, at `head`. */
  readonly versions: Versions;
  readonly requests: readonly (PlannedRequest & { readonly requestedAt: string; readonly basis: RequestBasis })[];
};

export type Dispatch = Pick<Attempt, "thread" | "threadId" | "head" | "versions" | "sinceRequest" | "sinceAssignment" | "prompt" | "knownRun">;

/** What was read once a writer stopped. `commits` is everything on the branch since the assignment was first sent. */
export type Ending = {
  readonly result: "stopped" | "failed" | "lost" | "never ran" | "unconfirmed" | "unreachable" | "confirmed stopped";
  /** Whether the writer's own run is known to have ended, so that the checkout can go to another. No reply, commit or clean checkout says so. */
  readonly stopped: boolean;
  readonly state: CheckoutState;
  readonly commits: readonly Commit[];
  readonly approved: ReadonlySet<ChainN>;
};

export class Coordinator {
  readonly #db: DatabaseSync;
  readonly #now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
    createTables(db);
  }

  // ---- what the app writes ----

  /**
   * Runs `fn` as the only writer in the checkout `folder` is in, for the app's own edits and reverts. It throws
   * `CheckoutBusyError` and runs nothing while an agent or another write has the checkout, or may have. A write inside
   * another one for the same checkout is refused too. What `fn` left on disk is recorded with `reason`, and a throw from
   * it still releases the checkout.
   */
  async withCheckout<T>(folder: string, reason: string, fn: () => Promise<T>): Promise<T> {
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
      await this.#recordOperation(id, checkout, reason, before, threw === null ? null : String(threw.error));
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
  async #recordOperation(id: number, checkout: string, reason: string, before: CheckoutState, error: string | null): Promise<void> {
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
      const source = { checkout, operation: id, assignment: null, attempt: null, review: null, at };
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
      else if (state === "sending") this.moveSession(id, { state: "unknown" }, "Review Assistant closed while sending this. A session may have it.");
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

  /** Groups a round's requests and queues each group for the checkout. A request already in a group stays there. */
  enrol(input: Enrolment): void {
    this.#tx(() => {
      for (const request of input.requests) this.noteRequest(request, request.basis);
      const fresh = input.requests.filter((r) => this.#get("SELECT 1 FROM coordination_request WHERE review_id = ? AND chain_n = ? AND seq = ? AND assignment_id IS NULL", r.review, r.chain, r.seq) !== undefined);
      const open = this.#requests(`assignment_id IN (SELECT id FROM coordination_assignment WHERE checkout = ? AND state IN ${OPEN})`, input.checkout).filter((r) => !accountedFor(r.outcome));
      const { groups, duplicates } = plan(fresh, open);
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
          const duplicate = duplicates.get(requestKey(r));
          this.#run(
            "UPDATE coordination_request SET assignment_id = ?, round_n = ?, duplicate_json = ? WHERE review_id = ? AND chain_n = ? AND seq = ?",
            id, input.round, duplicate === undefined ? null : JSON.stringify(duplicate), r.review, r.chain, r.seq,
          );
        }
        const requests = group.requests.map(refOf);
        this.#event("assigned", { checkout: input.checkout, review: input.review, assignment: id }, {
          requests, grouping: group.grouping, head: input.head, versions, duplicates: group.requests.flatMap((r) => duplicates.get(requestKey(r)) ?? []),
        });
        if (held) this.#hold(id, "conflict", conflictMessage(group.conflicts), { requests: conflictRefs(group.conflicts) });
      }
    });
  }

  // ---- an assignment's way through ----

  /** Gives the checkout to its oldest queued assignment, or null when it has none or something holds it. */
  take(checkout: string): Assignment | null {
    return this.#tx(() => {
      if (this.lease(checkout) !== null) return null;
      const next = this.#assignments("checkout = ? AND state = 'queued' ORDER BY id LIMIT 1", checkout)[0];
      if (next === undefined) return null;
      this.#run("INSERT INTO coordination_lease(checkout, assignment_id, reason, since) VALUES (?, ?, ?, ?)", checkout, next.id, `round ${next.round} of review ${next.review}`, this.#at());
      this.#move(next.id, "preparing");
      return this.assignment(next.id);
    });
  }

  /** Puts an assignment nothing was sent for back, with why. The checkout goes to the next one. */
  hold(id: number, kind: HoldKind, message: string, detail: HoldDetail = {}): void {
    this.#tx(() => {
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
        `INSERT INTO coordination_attempt(assignment_id, n, thread_n, thread_id, head, versions_json, since_request_json, since_assignment_json, prompt, run_known, known_run, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, n, dispatch.thread, dispatch.threadId, dispatch.head, JSON.stringify(dispatch.versions), JSON.stringify(dispatch.sinceRequest), JSON.stringify(dispatch.sinceAssignment),
        dispatch.prompt, known === undefined ? 0 : 1, known ?? null, this.#at(),
      );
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

  /** T3 says it took nothing, so no writer runs and the checkout is free. */
  undelivered(id: number, error: string): void {
    this.#tx(() => {
      this.#endAttempt(id, "not sent", {});
      this.#move(id, "unsent", error);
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
   * chain this writer was given, and no later ones. False for a thread that was given no such request.
   */
  reply(review: ReviewId, thread: ThreadN, chain: ChainN, seq: number, text: string): boolean {
    const mine = this.requestsOf(review, thread).filter((r) => r.chain === chain);
    for (const r of mine) {
      // A retry's second reply is checked afresh.
      this.#run("UPDATE coordination_request SET reply_seq = ?, claim = ?, recovered = 0, outcome = CASE WHEN outcome IN ('committed','unverified','unanswered') THEN NULL ELSE outcome END WHERE review_id = ? AND chain_n = ? AND seq = ?", seq, claimOf(text), review, chain, r.seq);
    }
    const [first] = mine;
    if (first?.assignment != null) this.#event("replied", { review, assignment: first.assignment }, { chain, seq, thread });
    return mine.length > 0;
  }

  /**
   * Checks an assignment against what git and its replies show. The checkout is released only when its writer is known to
   * have stopped. Until then it stays taken and the assignment reads unknown, though every request may be accounted for.
   */
  finish(id: number, { result, stopped, state, commits, approved }: Ending): void {
    this.#tx(() => {
      const found = this.assignment(id);
      if (found === null) return;
      const at = this.#at();
      const attempt = this.attempts(id).at(-1) ?? null;
      const requests = this.requestsIn(id);
      for (const commit of commits) {
        const named = requests.filter((r) => commit.trailers.includes(`${r.review}/${r.chain}`)).map(refOf);
        for (const file of commit.files) this.#effect({ ...file, checkout: found.checkout, operation: null, assignment: id, attempt: attempt?.n ?? null, review: found.review, commit: commit.sha, requests: named, at });
      }
      this.#tally(id, commits, approved);
      // One that stopped before can only lose what it left. A file changed since is someone else's.
      const before = found.state === "attention" ? (attempt?.leftovers ?? {}) : null;
      const leftovers: Versions = Object.fromEntries(
        Object.entries(state.dirty).filter(([path, version]) => (before === null || (path in before && before[path] === version)) && this.#accountOf(found.checkout, path, version) === null),
      );
      const problem = problemOf(this.requestsIn(id), Object.keys(leftovers), state.branch === found.branch ? null : `The writer left ${state.branch ?? "a detached commit"} checked out, not ${found.branch}.`);
      if (!stopped) return this.uncertain(id, `${NO_ENDING[result] ?? "The writer may still be running."} ${problem ?? "Every request is accounted for, which doesn't show that the writer stopped."}`);
      if (before === null) {
        for (const [path, version] of Object.entries(leftovers)) {
          this.#effect({ checkout: found.checkout, operation: null, assignment: id, attempt: attempt?.n ?? null, review: found.review, commit: null, path, change: version === null ? "deleted" : "modified", before: null, after: version, requests: [], at });
        }
      }
      this.#endAttempt(id, result, leftovers);
      this.#move(id, problem === null ? "done" : "attention", problem, { result, run: attempt?.run ?? null, commits: commits.map((c) => c.sha), leftovers: Object.keys(leftovers) });
      this.#release(id);
    });
  }

  /** Stores what became of each request, from the branch's commits. One already accounted for only gains the commits made since. */
  #tally(id: number, commits: readonly Commit[], approved: ReadonlySet<ChainN>): void {
    for (const r of this.requestsIn(id)) {
      const mine = namedBy(commits, r);
      if (accountedFor(r.outcome) && (r.replySeq === null || r.recovered || mine.length <= r.commits.length)) continue;
      this.#run("UPDATE coordination_request SET outcome = ?, commits_json = ? WHERE review_id = ? AND chain_n = ? AND seq = ?", outcomeOf(r, mine, approved.has(r.chain)), JSON.stringify(mine), r.review, r.chain, r.seq);
    }
  }

  /**
   * Brings a stopped assignment's requests up to date with the branch's history, which needs no checkout. `answer` writes
   * the missing reply of a chain whose commit is there and gives its entry, so a writer is never sent for it. Answers what
   * is still to be done.
   */
  reconcile(id: number, commits: readonly Commit[], approved: ReadonlySet<ChainN>, answer: ((chain: ChainN, commits: readonly Commit[]) => number) | null): readonly CoordinatedRequest[] {
    return this.#tx(() => {
      const found = this.assignment(id);
      if (found === null) return [];
      this.#tally(id, commits, approved);
      if (answer !== null) {
        const committed = this.requestsIn(id).filter((r) => r.outcome === "committed");
        for (const chain of new Set(committed.map((r) => r.chain))) {
          const mine = new Set(namedBy(commits, { review: found.review, chain }));
          const seq = answer(chain, commits.filter((commit) => mine.has(commit.sha)));
          for (const r of committed.filter((request) => request.chain === chain)) {
            this.#run("UPDATE coordination_request SET outcome = 'changed', reply_seq = ?, claim = 'change', recovered = 1 WHERE review_id = ? AND chain_n = ? AND seq = ?", seq, r.review, r.chain, r.seq);
          }
          this.#event("reply_recovered", { checkout: found.checkout, review: found.review, assignment: id, attempt: this.attempts(id).at(-1)?.n ?? null }, { chain, seq, commits: [...mine] });
        }
      }
      if (found.state === "attention") {
        const problem = problemOf(this.requestsIn(id), Object.keys(this.attempts(id).at(-1)?.leftovers ?? {}), null);
        if (problem !== found.problem) this.#move(id, problem === null ? "done" : "attention", problem);
      } else this.#run("UPDATE coordination_request SET outcome = NULL WHERE assignment_id = ? AND outcome = 'unanswered'", id);
      return this.requestsIn(id).filter((r) => !accountedFor(r.outcome));
    });
  }

  /** Drops an assignment whose review was deleted before anything was sent. */
  cancelTaken(id: number): void {
    this.#tx(() => {
      this.#move(id, "cancelled");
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
  requeue(id: number, fresh: boolean): void {
    this.#tx(() => {
      this.#settleHold(id, "checked again");
      this.#run("UPDATE coordination_assignment SET fresh = ? WHERE id = ?", fresh ? 1 : 0, id);
      // What nobody answered waits for a writer again.
      this.#run("UPDATE coordination_request SET outcome = NULL WHERE assignment_id = ? AND outcome = 'unanswered'", id);
      this.#move(id, "queued", null, { fresh });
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
        } else this.uncertain(id, "Review Assistant closed while sending this. A writer may have it.");
      }
    });
  }

  // ---- what the user settles ----

  /** Settles a conflict. Null when the hold is not an open conflict, or `keep` names no request of it. */
  resolveConflict(holdId: number, resolution: ConflictResolution): Assignment | null {
    return this.#tx(() => {
      const hold = this.#holds("id = ? AND resolved_at IS NULL", holdId)[0];
      if (hold === undefined || hold.kind !== "conflict") return null;
      const refs = hold.detail.requests ?? [];
      if (resolution.kind === "keep") {
        const { request: kept } = resolution;
        if (!refs.some((r) => requestKey(r) === requestKey(kept))) return null;
        const dropped = new Set(refs.filter((r) => !(r.review === kept.review && r.chain === kept.chain)).map(requestKey));
        // The other side may wait in another assignment. One a writer has goes on, and the kept one follows it.
        const waiting = this.#requests("assignment_id = ? OR assignment_id IN (SELECT id FROM coordination_assignment WHERE checkout = ? AND state IN ('queued','held','unsent'))", hold.assignment, hold.checkout);
        const elsewhere = new Set<number>();
        for (const r of waiting) {
          if (!dropped.has(requestKey(r)) || accountedFor(r.outcome)) continue;
          this.#run("UPDATE coordination_request SET outcome = 'superseded' WHERE review_id = ? AND chain_n = ? AND seq = ?", r.review, r.chain, r.seq);
          if (r.assignment !== null && r.assignment !== hold.assignment) elsewhere.add(r.assignment);
        }
        for (const id of elsewhere) {
          if (!this.requestsIn(id).every((r) => accountedFor(r.outcome))) continue;
          this.#settleHold(id, JSON.stringify(resolution));
          this.#move(id, "done", null, { resolution });
        }
      }
      const guidance = resolution.kind === "both" ? resolution.guidance : `The user chose chain ${resolution.request.chain}${resolution.request.review === hold.review ? "" : ` of review ${resolution.request.review}`} where these requests conflict. Follow it, and leave out what contradicts it.`;
      this.#run("UPDATE coordination_assignment SET guidance = ? WHERE id = ?", guidance, hold.assignment);
      this.#settleHold(hold.assignment, JSON.stringify(resolution));
      this.#move(hold.assignment, this.requestsIn(hold.assignment).every((r) => accountedFor(r.outcome)) ? "done" : "queued", null, { resolution });
      return this.assignment(hold.assignment);
    });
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
      this.#event("edits_accounted", { checkout: hold.checkout, review: hold.review, assignment: hold.assignment }, { files: files.map((f) => f.path), note });
      this.requeue(hold.assignment, this.assignment(hold.assignment)?.fresh ?? false);
      return [];
    });
  }

  /** The user takes what a stopped writer left as it is. Its requests are closed, and nothing is sent. */
  acknowledge(id: number, note: string): boolean {
    return this.#closeRequests(id, ["attention"], "acknowledged", "done", note);
  }

  /** Takes an assignment no writer has out of the queue. */
  cancel(id: number): boolean {
    return this.#closeRequests(id, ["queued", "held", "unsent", "attention"], "cancelled", "cancelled", null);
  }

  #closeRequests(id: number, from: readonly AssignmentState[], outcome: Outcome, state: AssignmentState, note: string | null): boolean {
    return this.#tx(() => {
      const found = this.assignment(id);
      if (found === null || !from.includes(found.state)) return false;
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
    return found.map((a) => ({ ...a, requests: this.requestsIn(a.id), attempts: this.attempts(a.id), hold: this.#holds("assignment_id = ? AND resolved_at IS NULL", a.id)[0] ?? null }));
  }

  assignment(id: number): Assignment | null {
    return this.#assignments("id = ?", id)[0] ?? null;
  }

  attempts(assignment: number): Attempt[] {
    return this.#all("SELECT * FROM coordination_attempt WHERE assignment_id = ? ORDER BY n", assignment).map((r) => ({
      assignment, n: Number(r.n), thread: numOrNull(r.thread_n) as ThreadN | null, threadId: strOrNull(r.thread_id) as ThreadId | null, head: str(r.head), versions: json(r.versions_json),
      sinceRequest: json(r.since_request_json), sinceAssignment: json(r.since_assignment_json), prompt: str(r.prompt), knownRun: Number(r.run_known) === 1 ? strOrNull(r.known_run) : undefined,
      ran: Number(r.ran) === 1, run: strOrNull(r.run_id), result: strOrNull(r.result), leftovers: json(r.leftovers_json), startedAt: str(r.started_at), endedAt: strOrNull(r.ended_at),
    }));
  }

  requestsIn(assignment: number): CoordinatedRequest[] {
    return this.#requests("assignment_id = ?", assignment);
  }

  /** The requests the thread's latest assignment gave it, while that work is in hand or still needs the user. */
  requestsOf(review: ReviewId, thread: ThreadN): CoordinatedRequest[] {
    const mine = this.#assignments("review_id = ? AND state IN ('dispatching','working','unknown','attention') ORDER BY id DESC", review).find((a) => this.attempts(a.id).at(-1)?.thread === thread);
    return mine === undefined ? [] : this.requestsIn(mine.id);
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

  /** What happened, oldest first. `after` is the last `seq` already read. */
  journal(where: { readonly review?: ReviewId; readonly checkout?: string; readonly assignment?: number; readonly after?: number; readonly limit?: number } = {}): JournalEntry[] {
    const filter = { review_id: where.review, checkout: where.checkout, assignment_id: where.assignment };
    return this.#filtered("coordination_event", filter, `AND seq > ${Math.trunc(where.after ?? 0)} ORDER BY seq LIMIT ${Math.trunc(where.limit ?? 500)}`).map((r) => ({
      seq: Number(r.seq), at: str(r.at), kind: str(r.kind), checkout: strOrNull(r.checkout), review: strOrNull(r.review_id) as ReviewId | null, assignment: numOrNull(r.assignment_id),
      attempt: numOrNull(r.attempt), operation: numOrNull(r.operation_id), detail: json(r.detail_json),
    }));
  }

  /** Who made a commit and why, as far as the journal knows. */
  explain(checkout: string, commit: Pick<Commit, "sha" | "author">): { readonly who: string; readonly why: string | null } {
    const row = this.#get("SELECT * FROM coordination_effect WHERE checkout = ? AND commit_sha = ? ORDER BY requests_json DESC LIMIT 1", checkout, commit.sha);
    if (row === undefined) return { who: commit.author, why: null };
    if (row.operation_id !== null) return { who: "the app", why: strOrNull(this.#get("SELECT reason FROM coordination_operation WHERE id = ?", Number(row.operation_id))?.reason) };
    const refs = new Set(json<RequestRef[]>(row.requests_json).map(requestKey));
    const asked = this.requestsIn(Number(row.assignment_id)).filter((r) => refs.has(requestKey(r)));
    // Nothing ties a commit with no trailer to the writer, though it was made while that writer had the checkout.
    if (asked.length === 0) return { who: commit.author, why: null };
    const thread = this.attempts(Number(row.assignment_id)).find((attempt) => attempt.n === Number(row.attempt))?.thread;
    return { who: `thread ${thread ?? "unknown"} of review ${str(row.review_id)}`, why: asked.map((r) => `chain ${r.chain}: ${r.text}`).join("; ") };
  }

  /** The uncommitted files that keep an assignment from starting. What its own last attempt left is its to finish. */
  blocking(id: number, dirty: Versions): DirtyFile[] {
    const found = this.assignment(id);
    if (found === null) return [];
    const own = this.attempts(id).at(-1)?.leftovers ?? {};
    const scope = new Set(this.requestsIn(id).filter((r) => !accountedFor(r.outcome)).flatMap((r) => r.files ?? []));
    return Object.entries(dirty).flatMap(([path, version]): DirtyFile[] => {
      if (path in own && own[path] === version) return [];
      const reason = this.#accountOf(found.checkout, path, version);
      const touches = scope.has(path);
      return reason !== null && !touches ? [] : [{ path, version, touches, reason: reason ?? this.#leftBy(found.checkout, path, version) }];
    });
  }

  /** Why each uncommitted file that blocks nothing is there, for the writer to leave alone or finish. */
  accounted(id: number, dirty: Versions): { readonly path: string; readonly reason: string; readonly own: boolean }[] {
    const checkout = this.assignment(id)?.checkout ?? "";
    const own = this.attempts(id).at(-1)?.leftovers ?? {};
    return Object.entries(dirty).flatMap(([path, version]): { path: string; reason: string; own: boolean }[] => {
      if (path in own && own[path] === version) return [{ path, reason: "left by your assignment's last attempt", own: true }];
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
    this.#run("UPDATE coordination_assignment SET state = ?, problem = ?, ended_at = ? WHERE id = ?", state, problem, ended, id);
    const found = this.assignment(id);
    if (found !== null) this.#event(state, { checkout: found.checkout, review: found.review, assignment: id, attempt: this.attempts(id).at(-1)?.n ?? null }, problem === null ? detail : { ...detail, problem });
  }

  #release(id: number): void {
    this.#run("DELETE FROM coordination_lease WHERE assignment_id = ?", id);
    if (this.#get("SELECT 1 FROM coordination_assignment WHERE id = ? AND purge = 1", id) !== undefined) this.#forget(id);
  }

  #endAttempt(id: number, result: string, leftovers: Versions): void {
    this.#run(`UPDATE coordination_attempt SET result = ?, leftovers_json = ?, ended_at = COALESCE(ended_at, ?) WHERE assignment_id = ? AND n = ${LAST_ATTEMPT}`, result, JSON.stringify(leftovers), this.#at(), id, id);
  }

  #hold(assignment: number, kind: HoldKind, message: string, detail: HoldDetail): void {
    this.#run("INSERT INTO coordination_hold(assignment_id, kind, message, detail_json, created_at) VALUES (?, ?, ?, ?, ?)", assignment, kind, message, JSON.stringify(detail), this.#at());
    const found = this.assignment(assignment);
    this.#event("hold_opened", { checkout: found?.checkout ?? null, review: found?.review ?? null, assignment }, { kind, message, ...detail });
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
    return this.#all(`SELECT * FROM coordination_assignment WHERE ${where}`, ...args).map((r) => ({
      id: Number(r.id), review: str(r.review_id) as ReviewId, round: Number(r.round_n) as RoundN, checkout: str(r.checkout), branch: str(r.branch), state: str(r.state) as AssignmentState,
      grouping: str(r.grouping), head: str(r.head), versions: json(r.versions_json), sentHead: strOrNull(r.sent_head), problem: strOrNull(r.problem), guidance: strOrNull(r.guidance),
      fresh: Number(r.fresh) === 1, createdAt: str(r.created_at), endedAt: strOrNull(r.ended_at),
    }));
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

  #filtered(table: string, filter: Readonly<Record<string, Value | undefined>>, tail: string): Row[] {
    const set = Object.entries(filter).filter((entry): entry is [string, Value] => entry[1] !== undefined);
    return this.#all(`SELECT * FROM ${table} WHERE 1 = 1 ${set.map(([column]) => `AND ${column} = ?`).join(" ")} ${tail}`, ...set.map(([, value]) => value));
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

const LAST_ATTEMPT = "(SELECT max(x.n) FROM coordination_attempt x WHERE x.assignment_id = ?)";

/** Why a writer that ended without a finished run keeps its checkout. */
const NO_ENDING: Readonly<Partial<Record<Ending["result"], string>>> = {
  lost: "T3 no longer has the writer's session, so the app can't tell whether it stopped.",
  "never ran": "T3 took the message and never started on it.",
  unconfirmed: "The writer's session is idle, and T3 doesn't show that this assignment's run ended.",
  unreachable: "T3 doesn't answer for the writer's session, so the app can't tell whether it stopped.",
};

const conflictRefs = (conflicts: readonly Conflict[]): RequestRef[] => [...new Map(conflicts.flatMap(({ a, b }) => [a, b]).map((r) => [requestKey(r), refOf(r)])).values()];
const conflictMessage = (conflicts: readonly Conflict[]): string =>
  conflicts.map(({ a, b, why }) => `Chains ${a.chain} and ${b.chain}${a.review === b.review ? "" : ` (of review ${b.review})`}: ${why}`).join(" ");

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
