import { checkoutOf, checkoutWith } from "../coordination/checkout";
import { neverSent, type SessionLease } from "../coordination/types";
import { digest } from "../decisions/ranges";
import type { FinalAnswer } from "../learning/types";
import { runState } from "../machines";
import type { Store } from "../store";
import {
  fail, ok, reason, type AgentBridge, type AgentChoice, type Result, type ReviewId, type ReviewSession,
  type SendResult, type SessionActivity, type StartInput, type StartResult, type StatusResult, type ThreadId, type ThreadStatus,
} from "../types";
import { safeText, type SessionControl, type ControlAck } from "./session";

// Keep provider identifiers separate from handles used by the window. In particular a provider
// session from one review must never be addressable from a different one, even on the same repo.
const handle = (id: ReviewId, thread: ThreadId) => digest(["session", id, thread]);
const space = "sessions";
/**
 * `checkout` is the folder a session that may write was started in. It is null while a session with a worktree of its
 * own has not shown where that is, and left out by a version that stored none.
 */
type Saved = { thread: ThreadId; run: string | null; view: ReviewSession; watching: boolean; checkout?: string | null };
/** The assignment a fix is sent for, whose lease covers it. */
type Covered = { readonly checkout: string };
type Host = {
  bridge: AgentBridge;
  store: Store;
  agent(id: ReviewId): Result<AgentChoice>;
  closed(): boolean;
  changed(id: ReviewId): void;
  at(): string;
};

/** T3's words for a thread with nothing left to run. `waiting`, for work in the background, has no active run either, and may still write. */
const ENDED = new Set(["idle", "completed", "failed", "error", "interrupted", "stopped", "cancelled", "rolled_back"]);
const ended = (status: ThreadStatus) => status.activeRunId === null && status.pending === 0 && !status.background && ENDED.has(status.status);
const CLOSING = "Review Assistant is closing.";
/** How many readings an unknown session gets before it waits for the user. */
const UNKNOWN_POLLS = 20;

/**
 * A review's private sessions. One that may write holds its checkout's lease from before its message leaves the app
 * until the run that took it has ended, so it never works beside a fix, an edit, a revert, the tests or another such
 * session. A read-only session needs none, and a fix writes under its assignment's.
 */
export class ReviewSessions {
  readonly #host: Host;
  /** The leases whose start, send or release is under way in this process, which no reading may end. */
  readonly #busy = new Set<number>();
  readonly #unknownPolls = new Map<number, number>();
  readonly #watching = new Map<string, ReviewId>();
  #polling = false;

  constructor(host: Host) {
    this.#host = host;
    if (host.bridge.registersCheckout) {
      this.#book.recoverSessions();
      for (const review of host.store.reviews()) {
        for (const [key, row] of host.store.locals<Saved>(review.id, space)) {
          if (row.watching) this.#watching.set(key, review.id);
        }
      }
    }
  }

  get #book() {
    return this.#host.store.coordination;
  }

  /** Only `read-only` is enforced by the runtime. `ask` writes once the user allows it, and no choice means full access. */
  #writes(agent: AgentChoice | undefined) {
    return this.#host.bridge.registersCheckout === true && agent?.access !== "read-only";
  }

  #read(id: ReviewId, key: string) {
    return this.#host.closed() ? null : this.#host.store.local<Saved>(id, space, key);
  }

  #save(id: ReviewId, saved: Saved) {
    const host = this.#host;
    if (host.closed() || !host.store.review(id)) return;
    const key = saved.view.key;
    host.store.setLocal(id, space, key, saved);
    if (saved.watching && host.bridge.registersCheckout) this.#watching.set(key, id);
    else this.#watching.delete(key);
    host.changed(id);
  }

  list(id: ReviewId): ReviewSession[] {
    const numbers = new Map(this.#host.store.threads(id).flatMap(r => r.threadId ? [[r.threadId, r.n] as const] : []));
    return Array.from(this.#host.store.locals<Saved>(id, space).values(), ({ thread, view }) => ({
      ...view, ...(numbers.has(thread) ? { thread: numbers.get(thread)! } : {}),
    })).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** `fix` is the assignment this is sent for. Any other session that may write is refused while its checkout has a writer. */
  async start(id: ReviewId, input: StartInput, fix?: Covered): Promise<StartResult> {
    const chosen = input.agent ? { ok: true as const, data: input.agent } : this.#host.agent(id);
    if (!chosen.ok) return { kind: "failed", error: chosen.error.message };
    const { source, ...command } = input;
    const agent: AgentChoice = { access: "ask", ...chosen.data };
    let checkout: string | null | undefined;
    let lease: SessionLease | null = null;
    if (this.#writes(agent)) {
      // A worktree the runtime makes is nobody else's yet. The poll takes its lease once the session shows where it is.
      checkout = input.worktree === null ? fix?.checkout : null;
      if (checkout === undefined) {
        try {
          checkout = await checkoutOf(input.cwd);
          if (this.#host.closed()) return { kind: "failed", error: CLOSING };
          lease = this.#claim(id, checkout, null, source?.role);
        } catch (e) {
          return { kind: "failed", error: reason(e) };
        }
      }
    }
    return this.#during(lease, async () => {
      if (lease !== null) this.#book.moveSession(lease.id, { state: "sending" });
      const result = await this.#host.bridge.start({ ...command, agent }).catch((e: unknown): StartResult => ({ kind: "failed", error: `The start broke off: ${reason(e)}` }));
      if (this.#host.closed()) return result;
      if (result.kind === "failed") {
        if (lease !== null && neverSent(result.error)) this.#book.endSession(lease.id, result.error);
        else if (lease !== null) this.#book.moveSession(lease.id, { state: "unknown" }, `${safeText(result.error)}. A session may have started that the app doesn't know of.`);
        return result;
      }
      const run = result.run ?? null;
      if (lease !== null) this.#book.moveSession(lease.id, { state: "working", thread: result.thread, run });
      const key = handle(id, result.thread);
      this.#save(id, {
        thread: result.thread, run, watching: true, checkout,
        view: { key, title: safeText(input.title, 200), role: "other", ...source, agent, at: this.#host.at(), status: "starting", pending: 0 },
      });
      return result;
    });
  }

  /** `fix` is the assignment this is sent for. A session may be sent more while it still works, since it takes its messages in turn. */
  async send(id: ReviewId, thread: ThreadId, message: string, fix?: Covered): Promise<SendResult> {
    const before = this.#read(id, handle(id, thread));
    // A thread attached by an earlier version or a handoff has no proven owner, model or access.
    // The caller starts a fresh session with the same contextual request in this case.
    if (!before) return { kind: "gone", error: "Start a session owned by this review." };
    const sent = (run: string | null) => this.#save(id, {
      ...before, run, watching: true,
      view: { ...before.view, status: "starting", pending: 0, at: this.#host.at(), error: undefined },
    });
    if (fix !== undefined || !this.#writes(before.view.agent)) {
      const result = await this.#host.bridge.send(thread, message);
      if (result.kind === "sent") sent(result.run ?? null);
      return result;
    }
    const { checkout } = before;
    if (checkout == null) {
      // Nothing says which checkout it would write in, so it can't be kept apart from another writer.
      return before.watching ? { kind: "failed", error: "This session is still at work in a checkout the app doesn't know. Wait for it to finish or stop it, then try again." }
        : { kind: "gone", error: "Start a session in a checkout the app knows." };
    }
    let lease: SessionLease;
    try {
      lease = this.#claim(id, checkout, thread, before.view.role);
    } catch (e) {
      return { kind: "failed", error: reason(e) };
    }
    if (this.#busy.has(lease.id)) return { kind: "failed", error: "Another message is on its way to this session. Try again in a moment." };
    return this.#during(lease, async () => {
      const unsent = (error: string) => {
        if (lease.state === "preparing") this.#book.endSession(lease.id, error);
        else this.#book.moveSession(lease.id, lease);
      };
      const read = await this.#status(thread);
      if (this.#host.closed()) return { kind: "failed", error: CLOSING };
      if (read.kind !== "ok") {
        const error = read.kind === "gone" ? "The provider no longer has this session." : `The session didn't answer, so nothing was sent. Try again. ${safeText(read.error)}`;
        unsent(error);
        return { kind: read.kind === "gone" ? "gone" : "failed", error };
      }
      const known = read.status.latestRunId;
      this.#book.moveSession(lease.id, { state: "sending", run: null, known });
      const result = await this.#host.bridge.send(thread, message).catch((e: unknown): SendResult => ({ kind: "failed", error: `The send broke off: ${reason(e)}` }));
      if (this.#host.closed()) return result;
      if (result.kind === "gone" || (result.kind === "failed" && neverSent(result.error))) {
        unsent(result.error);
        return result;
      }
      let run = result.kind === "sent" ? result.run ?? null : null;
      if (run === null) {
        // T3 has made the run by the time a send returns. A message that answered a question joined the one that asked.
        const after = await this.#status(thread);
        if (this.#host.closed()) return result;
        if (after.kind === "ok" && after.status.latestRunId !== known) run = after.status.latestRunId;
        else if (result.kind === "sent") run = read.status.activeRunId;
      }
      if (result.kind === "failed" && run === null) {
        this.#book.moveSession(lease.id, { state: "unknown" }, `${safeText(result.error)}. The session may still have the message.`);
        return result;
      }
      this.#book.moveSession(lease.id, { state: "working", run });
      sent(run);
      return { kind: "sent", ...(run === null ? {} : { run }) };
    });
  }

  #claim(id: ReviewId, checkout: string, thread: ThreadId | null, role: ReviewSession["role"] = "other") {
    return this.#book.claimSession({ review: id, checkout, thread, reason: `${role === "other" ? "private" : role} session of review ${id}` });
  }

  async #during<T>(lease: SessionLease | null, work: () => Promise<T>): Promise<T> {
    if (lease === null) return work();
    this.#busy.add(lease.id);
    try {
      return await work();
    } finally {
      this.#busy.delete(lease.id);
    }
  }

  #status(thread: ThreadId): Promise<StatusResult> {
    return this.#host.bridge.status(thread).catch((e: unknown) => ({ kind: "unreachable" as const, error: reason(e) }));
  }

  /** The lease as it was read, or null once a send, a release or another reading changed it. */
  #unchanged(lease: SessionLease): boolean {
    return !this.#host.closed() && !this.#busy.has(lease.id) && JSON.stringify(this.#book.sessions().find((s) => s.id === lease.id)) === JSON.stringify(lease);
  }

  /** What a reading of a session says of the lease it holds. Only the end of the very run that took the message gives the checkout back. */
  async #settle(lease: SessionLease, read: StatusResult): Promise<void> {
    const { thread } = lease;
    if (thread === null || read.kind === "unreachable" || !this.#unchanged(lease)) return;
    if (read.kind === "gone") {
      if (lease.state !== "unknown") this.#book.moveSession(lease.id, { state: "unknown" }, "The provider no longer has this session, so the app can't tell whether it stopped.");
      return;
    }
    const { status } = read;
    const run = lease.run ?? (status.latestRunId === lease.known ? null : status.latestRunId);
    if (run === null) return;
    if (!ended(status)) {
      if (lease.run !== run || lease.state !== "working") this.#book.moveSession(lease.id, { state: "working", run });
      return;
    }
    const { bridge } = this.#host;
    if (bridge.answer) {
      const said = await bridge.answer(thread, run).catch(() => null);
      if (!said?.ok || said.data === null || !this.#unchanged(lease)) return;
    } else if (status.latestRunId !== run) return;
    this.#book.endSession(lease.id);
    this.#host.changed(lease.review);
  }

  /** Finds the checkout of a session whose row names none, and takes its lease while the session is still at work. */
  async #locate(id: ReviewId, key: string, row: Saved, status: ThreadStatus): Promise<void> {
    const review = this.#host.store.review(id);
    const project = review && this.#host.store.project(review.projectId);
    // An earlier version started every session without a worktree where the tip was checked out, or in the project.
    const find = async () => status.worktreePath ? checkoutOf(status.worktreePath)
      : row.checkout === null || !review || !project ? null
      : await checkoutWith(project.repoPath, review.tip) ?? checkoutOf(project.repoPath);
    const checkout = await find().catch(() => null);
    const latest = this.#read(id, key);
    if (checkout === null || !latest || latest.run !== row.run || latest.checkout != null) return;
    if (!ended(status)) {
      try {
        const lease = this.#claim(id, checkout, row.thread, row.view.role);
        if (lease.state === "preparing") this.#book.moveSession(lease.id, { state: "working", run: row.run ?? status.latestRunId });
      } catch {
        // Another writer has it. The next reading tries again while this one works.
        return;
      }
    }
    // Where an earlier version's session ran is a guess, good enough to keep others out and not to send it more.
    if (status.worktreePath) this.#save(id, { ...latest, checkout });
  }

  /**
   * The user looked, and nothing writes in the checkout of a lease that reads unknown. `lease` is the operation
   * `Lease.holder` names. It is refused while the runtime shows the session at work, whatever the user saw.
   */
  async release(lease: number): Promise<Result<null>> {
    const held = this.#host.closed() ? undefined : this.#book.sessions().find((s) => s.id === lease);
    if (held === undefined) return fail("not_found", "No private session holds that checkout.");
    const read = held.thread === null ? null : await this.#status(held.thread);
    if (!this.#unchanged(held)) return fail("invalid_action", "This session changed while it was checked. Look at it again.");
    if (read?.kind === "ok" ? !ended(read.status) : held.state !== "unknown") return fail("invalid_action", "This session may still be at work. Stop it first.");
    this.#book.endSession(held.id, "The user confirmed that it stopped.");
    this.#host.changed(held.review);
    return ok(null);
  }

  async final(id: ReviewId, thread: ThreadId, status: ThreadStatus): Promise<FinalAnswer | null> {
    const { bridge } = this.#host;
    if (!bridge.answer && bridge.final) return bridge.final(thread, status, id);
    const row = this.#read(id, handle(id, thread));
    if (!bridge.answer || !row?.run) return { kind: "failed", error: "No run was recorded for this answer. Ask again to start a new run." };
    // latestRunId can already refer to a different question. Read precisely the run acknowledged by start/send.
    const response = await bridge.answer(thread, row.run);
    if (response.ok) return response.data;
    if (response.error.code === "unavailable") return null;
    return { kind: "failed", error: safeText(response.error.message) };
  }

  /** A short, single-turn writing task. Never use a later run's answer after a restart. */
  async result(id: ReviewId, thread: ThreadId): Promise<FinalAnswer | null> {
    const saved = this.#read(id, handle(id, thread));
    if (!saved) return { kind: "failed", error: "The writing session is unavailable." };
    if (saved.watching) return null;
    if (saved.view.status !== "idle") return { kind: "failed", error: saved.view.error ?? "The writing session ended without a draft." };
    const status = await this.#host.bridge.status(thread);
    if (status.kind === "unreachable") return null;
    if (status.kind === "gone") return { kind: "failed", error: "The writing session is no longer available." };
    if (status.status.pending) return null;
    return this.final(id, thread, status.status);
  }

  async activity(id: ReviewId, key: string): Promise<Result<SessionActivity>> {
    const saved = this.#read(id, key);
    if (!saved) return fail("not_found", "No such session in this review.");
    const { bridge } = this.#host;
    if (!bridge.activity) return fail("unavailable", "Session details are unavailable.");
    return bridge.activity(saved.thread);
  }

  async control(id: ReviewId, key: string, action: SessionControl): Promise<Result<ControlAck>> {
    const saved = this.#read(id, key);
    if (!saved) return fail("not_found", "No such session in this review.");
    const { bridge } = this.#host;
    if (!bridge.control) return fail("unavailable", "This provider cannot control a session.");
    const result = await bridge.control(saved.thread, action);
    if (result.ok && !this.#host.closed()) {
      this.#watching.set(key, id);
      this.#host.changed(id);
    }
    return result;
  }

  key(id: ReviewId, thread: ThreadId) { return handle(id, thread); }

  async stop(id: ReviewId, thread: ThreadId) {
    const key = handle(id, thread);
    const row = this.#read(id, key);
    if (row?.run && row.watching) await this.control(id, key, { action: "interrupt", run: row.run });
  }

  // A bounded queue covers sessions without a thread row as well as writers. A late
  // status from an old run cannot overwrite a newer send.
  async poll() {
    if (this.#polling || this.#host.closed()) return;
    this.#polling = true;
    try {
      await Promise.all(Array.from(this.#watching).slice(0, 4).map(async ([key, id]) => {
        this.#watching.delete(key);
        const row = this.#read(id, key);
        if (!row) return;
        this.#watching.set(key, id);
        const lease = this.#book.sessions().find((s) => s.thread === row.thread);
        const result = await this.#status(row.thread);
        if (lease) await this.#settle(lease, result);
        else if (row.checkout == null && result.kind === "ok" && this.#writes(row.view.agent)) await this.#locate(id, key, row, result.status);
        const latest = this.#read(id, key);
        if (!latest || latest.run !== row.run || latest.view.at !== row.view.at) return;
        row.checkout = latest.checkout;
        let pending = 0;
        let status: string;
        let error: string | undefined;
        let watching = true;
        if (result.kind === "gone") {
          status = "gone";
          watching = false;
          error = "The provider no longer has this session.";
        } else if (result.kind === "unreachable") {
          status = "unreachable";
          error = safeText(result.error, 300);
        } else {
          pending = result.status.pending;
          status = pending ? "blocked" : runState(result.status);
          if (status === "idle") {
            if (row.run && !result.status.latestRunId) status = "starting";
            else {
              watching = false;
              if (["failed", "error", "interrupted", "stopped", "cancelled"].includes(result.status.status)) status = result.status.status;
            }
          }
        }
        if (status !== row.view.status || pending !== row.view.pending || error !== row.view.error || watching !== row.watching) {
          this.#save(id, { ...row, watching, view: { ...row.view, status, pending, error, at: this.#host.at() } });
        } else if (!watching) this.#watching.delete(key);
      }));
      await this.#pollLeases();
    } finally {
      this.#polling = false;
    }
  }

  /** Reads the sessions that still hold a checkout and that no row is watched for, as after their review was deleted. */
  async #pollLeases() {
    if (this.#host.closed()) return;
    const held = this.#book.sessions().filter((s) => s.thread !== null && !this.#busy.has(s.id) && !this.#watching.has(handle(s.review, s.thread)));
    await Promise.all(held.map(async (lease) => {
      if (lease.state === "unknown") {
        const polls = (this.#unknownPolls.get(lease.id) ?? 0) + 1;
        this.#unknownPolls.set(lease.id, polls);
        if (polls > UNKNOWN_POLLS) return;
      } else this.#unknownPolls.delete(lease.id);
      await this.#settle(lease, await this.#status(lease.thread!));
    }));
  }
}
