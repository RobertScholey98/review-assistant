import { randomUUID } from "node:crypto";
import type { AgentRuntime } from "../agentRuntime";
import type { AppSettings } from "../prefs";
import { writerKey, type WriterModel } from "./models";
import { ControlHistory } from "./controls";
import { checkoutOf, checkoutWith } from "../coordination/checkout";
import { neverSent, type SessionLease } from "../coordination/types";
import { digest } from "../decisions/ranges";
import type { FinalAnswer } from "../learning/types";
import { QUIET_POLLS, runState } from "../machines";
import type { Store } from "../store";
import {
  fail, ok, reason, type AgentChoice, type Result, type ReviewId, type ReviewSession, type RoundKind,
  type SendResult, type SessionActivity, type StartInput, type StartResult, type StatusResult, type ThreadId, type ThreadStatus,
  type WriterApprovals, type WriterApprovalChange,
} from "../types";
import { accepted, ended, fromActivity, fromStatus, gone, readStored, same, type SessionLast, type SessionRecord } from "./record";
import { carriedOn, runEnded, safeText, type ControlAck, type SessionControl } from "./session";

// Keep provider identifiers separate from handles used by the window. In particular a provider
// session from one review must never be addressable from a different one, even on the same repo.
export const sessionKey = (id: ReviewId, thread: ThreadId) => digest(["session", id, thread]);
const space = "sessions";
/** Kept apart from the rows, so a reading of what a session did never writes over what the app sent it. */
const records = "session_records";
/**
 * `checkout` is the folder a session that may write was started in. It is null while a session with a worktree of its
 * own has not shown where that is, and left out by a version that stored none.
 * `unnamed` is set while the last message or answer may have gone to a run the app wasn't told of. `run` may then be an
 * earlier one, so nothing takes its result until a reading names the right one. `known` is the newest run from before a
 * message, whose end says nothing of it. It is null for an answer, which may well have gone to that run.
 * `unsure` is set once a message may have arrived without the app knowing, so a run that shows up can't be put down to the next one.
 */
type AuthorTurn = { generation?: boolean; roundKind?: RoundKind };
type QueuedAuthor = AuthorTurn & { operation: number; run: string };
export type Saved = AuthorTurn & { epoch?: number; threadEpoch?: number; earlier?: QueuedAuthor[]; thread: ThreadId; run: string | null; view: ReviewSession; watching: boolean; checkout?: string | null; unnamed?: { known: string | null; answered?: boolean }; unsure?: true };
/** The assignment a fix is sent for, whose lease covers it. */
type Covered = { readonly checkout: string; readonly writerModel?: WriterModel };
type Host = {
  bridge: AgentRuntime;
  store: Store;
  agent(id: ReviewId): Result<AgentChoice>;
  writerAccess?(id:ReviewId):boolean;
  writerSettings?(): Pick<AppSettings, "allowedWriters" | "modelGuidance">;
  closed(): boolean;
  changed(id: ReviewId): void;
  at(): string;
};

const CLOSING = "revdoc is closing.";
/** How many readings an unknown session gets before it waits for the user. The runtime may carry on a cancelled run three minutes later. */
const UNKNOWN_POLLS = 80;
const WORKING = new Set(["starting", "preparing", "running"]);
/** A record that says the same again is written this often, so its time is at most this old when the app opens again. */
const CONFIRM_MS = 15_000;
/** What the runtime says of a run whose session has stopped: it came out, it is still under way, or nothing can be told. */
type Outcome = "over" | "open" | "lost";
/**
 * How long a start or a message whose reply was lost counts as a session at work while there is nothing to ask the
 * runtime about yet: a start until its writer has a credential, a message until its run shows. A start gives up after
 * two minutes, so ten leave room for a slow worktree. Past that most of them never began, and nothing could ever say so.
 * A session the runtime can be asked about is asked about, and counts for as long as it runs.
 */
const DOUBT_MS = 10 * 60_000;
/**
 * A session that may be at work with no watched row and no lease to say so, and the run to ask after when it is known.
 * `sent` is there while a message may still be on its way to it: the row it was sent from, and until when on
 * `performance.now()` its run may yet show.
 */
type Unaccounted = { readonly run: string | null; readonly sent?: { readonly before: Saved; readonly until: number } };
const LOST = "The session stopped, but the runtime can't say how its last run ended.";
const CHECK = "Check that nothing is still writing in its checkout, then release it in Work.";

/**
 * A review's private sessions. One that may write holds its checkout's lease from before its message leaves the app
 * until the run that took it has ended, so it never works beside a fix, an edit, a revert, the tests or another such
 * session. A read-only session needs none, and a fix writes under its assignment's.
 */
export class ReviewSessions {
  readonly #host: Host;
  readonly #controls = new ControlHistory();
  /** The leases whose start, send or release is under way in this process, which no reading may end. */
  readonly #busy = new Set<number>();
  readonly #unknownPolls = new Map<number, number>();
  readonly #watching = new Map<string, ReviewId>();
  /** The stopped sessions whose run has not come out, with how many readings in a row said so. */
  readonly #unsure = new Map<ThreadId, { readonly run: string | null; readonly polls: number }>();
  /** The sessions an answer is on its way to, whose run no reading may name yet. */
  readonly #answering = new Set<string>();
  /** How this process last fared with the runtime when it asked about a session. */
  readonly #connection = new Map<ThreadId, "connected" | "offline">();
  /** How many starts and sends are on their way to the runtime. Each may begin a run before any row here says so. */
  #inFlight = 0;
  /** The sessions that may be at work and that nothing else here stands for, by thread. Each poll asks the runtime after them. */
  readonly #unaccounted = new Map<ThreadId, Unaccounted>();
  /** Until when, on `performance.now()`, a start whose reply was lost may yet show as a writer. Zero once a poll has looked after that, and when no start is in doubt. */
  #startDoubtUntil = 0;
  #polling = false;

  constructor(host: Host) {
    this.#host = host;
    this.#book.recoverSessions();
    for (const review of host.store.reviews()) {
      for (const [key, row] of host.store.records.all(review.id, space)) {
        if (row.watching) this.#watching.set(key, review.id);
      }
    }
  }

  get #book() {
    return this.#host.store.coordination;
  }

  /** Only `read-only` is enforced by the runtime. `ask` writes once the user allows it, and no choice means full access. */
  #writes(agent: AgentChoice | undefined) {
    return agent?.access !== "read-only";
  }

  #read(id: ReviewId, key: string) {
    return this.#host.closed() ? null : this.#host.store.records.get(id, space, key);
  }

  #save(id: ReviewId, saved: Saved) {
    const host = this.#host;
    if (host.closed() || !host.store.review(id)) return;
    const key = saved.view.key;
    host.store.records.set(id, space, key, saved);
    if (saved.watching) this.#watching.set(key, id);
    else this.#watching.delete(key);
    host.changed(id);
  }

  /** A stopped session whose lease waits for the user says so until the checkout is released. */
  list(id: ReviewId): (ReviewSession & { readonly last?: SessionLast })[] {
    const unknown = new Map(this.#book.sessions().flatMap((s) => (s.state === "unknown" && s.thread !== null ? [[s.thread, s] as const] : [])));
    const numbers = new Map(this.#host.store.threads(id).flatMap(r => r.threadId ? [[r.threadId, r.n] as const] : []));
    const kept = this.#host.store.records.all(id, records);
    const controls = this.#controls.list(this.#host.store, id);
    return Array.from(this.#host.store.records.all(id, space).values(), saved => {
      const { thread, view, run } = saved;
      const record = this.#recorded(kept.get(view.key), run);
      const last: SessionLast | null = record && { ...record, connection: this.#connection.get(thread) ?? "unread" };
      // A request from before the app opened may be gone, so it asks for nothing until a reading finds it.
      const approvals = this.#approvals(id, saved);
      const stale = (view.pending > 0) && !this.#connection.has(thread);
      return {
        ...view, ...(approvals && { approvals }), ...(stale ? { pending: 0 } : {}), ...this.#unconfirmed(view, unknown.get(thread)),
        ...(controls.has(view.key) ? { controls: controls.get(view.key) } : {}),
        ...(last ? { last } : {}), ...(numbers.has(thread) ? { thread: numbers.get(thread)! } : {}),
      };
    }).sort((a, b) => b.at.localeCompare(a.at));
  }

  #recorded(value: unknown, run: string | null): SessionRecord | null {
    const stored = readStored(value);
    return stored?.for === run ? stored.record : null;
  }

  /** Keeps what a reading that began at `at` says of `row`, unless a newer reading or another message came first. */
  #note(id: ReviewId, row: Saved, at: string, say: (previous: SessionRecord) => SessionRecord) {
    const latest = this.#read(id, row.view.key);
    if (!latest || latest.run !== row.run || latest.unnamed) return;
    const stored = this.#recorded(this.#host.store.records.get(id, records, row.view.key), row.run);
    if (stored && stored.at > at) return;
    const record = say(stored ?? { ...accepted(row.run, at, "unread"), state: "unconfirmed" });
    const repeats = stored !== null && same(stored, record);
    if (repeats && Date.parse(record.at) - Date.parse(stored.at) < CONFIRM_MS) return;
    this.#host.store.records.set(id, records, row.view.key, { for: row.run, record });
    if (!repeats) this.#host.changed(id);
  }

  /** Saves a session that has just been given a message, whose run is `saved.run`. */
  #begin(id: ReviewId, saved: Saved) {
    const { store } = this.#host;
    if (this.#host.closed() || !store.review(id)) return;
    const before = readStored(store.records.get(id, records, saved.view.key))?.record.activity;
    store.records.set(id, records, saved.view.key, { for: saved.run, record: accepted(saved.run, saved.view.at, before ?? "unread") });
    this.#save(id, saved);
  }

  #unconfirmed(view: ReviewSession, lease: SessionLease | undefined): Partial<ReviewSession> {
    if (lease === undefined || view.pending > 0 || WORKING.has(view.status)) return {};
    return { status: "unreachable", error: `${view.error ?? (lease.run === null ? "The app can't tell whether this session took its last message." : LOST)} ${CHECK}` };
  }

  dispatchReason(id:ReviewId,fix:Covered,previous:AgentChoice|undefined) {
    const chosen=this.#writer(id,fix);
    if(!chosen.ok) return chosen.error.message;
    if(chosen.data.access==="read-only" || previous &&
      ((previous.access??"ask")!==(chosen.data.access??"ask") || (!fix.writerModel && writerKey(previous)!==writerKey(chosen.data))))
      return "The writer or its permissions changed after Send. Check the assignment before continuing.";
    return null;
  }

  writerSettings() {
    return this.#host.writerSettings?.() ?? {};
  }

  // Recheck when the checkout becomes available, even after a restart. The
  // assigned model can never grant itself different access or switch providers.
  #writer(id: ReviewId, fix?: Covered): Result<AgentChoice> {
    const review = this.#host.agent(id);
    if (!review.ok) return review;
    if (review.data.access === "write" && this.#host.writerAccess?.(id) === false)
      return fail("invalid_action","This agent cannot be started. Check project write access or choose Ask first for this review.");
    if (!fix) return review;
    const allowed = this.writerSettings().allowedWriters ?? [];
    const model = fix.writerModel ?? review.data;
    const choices = allowed.length ? allowed : [review.data];
    if (!choices.some(choice => writerKey(choice) === writerKey(model)))
      return fail("invalid_action", "This agent cannot be started. The assigned model or reasoning level is no longer allowed. Restore it in Settings → Agents or cancel this assignment.");
    return ok({ provider: model.provider, model: model.model, effort: model.effort, access: review.data.access ?? "ask" });
  }

  /** `fix` is the assignment this is sent for. Any other session that may write is refused while its checkout has a writer. */
  async start(id: ReviewId, input: StartInput & { threadEpoch?: number; roundKind?: RoundKind; autoApprove?: boolean }, fix?: Covered): Promise<StartResult> {
    // Closing stops the runtime. A session started now would be cut off before anything here had written that it began.
    if (this.#host.closed()) return { kind: "failed", error: CLOSING };
    if (input.agent?.access === "write" && this.#host.writerAccess?.(id) === false)
      return { kind: "failed", error: "This agent cannot be started. Check project write access or choose Ask first." };
    const chosen = !fix && input.agent ? { ok: true as const, data: input.agent } : this.#writer(id, fix);
    if (!chosen.ok) return { kind: "failed", error: chosen.error.message };
    const { source, threadEpoch, roundKind, autoApprove, ...command } = input;
    const epoch = this.#host.store.records.get(id, "settings", "authorityEpoch") ?? 0;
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
        // With no lease to say so, and no thread to ask after, the time counts for it until a poll finds its writer.
        else if (!neverSent(result.error)) this.#startDoubtUntil = performance.now() + DOUBT_MS;
        return result;
      }
      const run = result.run ?? null;
      if (lease !== null) this.#book.moveSession(lease.id, { state: "working", thread: result.thread, run });
      const key = sessionKey(id, result.thread);
      if (autoApprove && run && source?.role === "writer" && agent.access === "ask" && this.#host.store.review(id))
        this.#setApprovals(id, key, run, true);
      this.#begin(id, {
        epoch, threadEpoch, roundKind,
        generation: !roundKind && source?.role === "writer" && !this.#host.store.items(id).length,
        thread: result.thread, run, watching: true, checkout, ...(run === null ? { unnamed: { known: null } } : {}),
        view: { key, title: safeText(input.title, 200), role: "other", ...source, agent, at: this.#host.at(), status: "starting", pending: 0 },
      });
      return result;
    });
  }

  /** `fix` is the assignment this is sent for. A session may be sent more while it still works, since it takes its messages in turn. */
  async send(id: ReviewId, thread: ThreadId, message: string, fix?: Covered, roundKind?: RoundKind): Promise<SendResult> {
    // As for a start. It is asked first, since a closed service reads no row, which would read as a session that is gone.
    if (this.#host.closed()) return { kind: "failed", error: CLOSING };
    const before = this.#read(id, sessionKey(id, thread));
    // A thread attached by an earlier version or a handoff has no proven owner, model or access.
    // The caller starts a fresh session with the same contextual request in this case.
    if (!before) return { kind: "gone", error: "Start a session owned by this review." };
    // A read-only session keeps the agent it was asked with. Its owner decides when to start another.
    if (fix || this.#writes(before.view.agent)) {
      const chosen = this.#writer(id, fix);
      if (!chosen.ok && (fix || before.view.agent?.access === "write")) return { kind: "failed", error: chosen.error.message };
      const prior = before.view.agent;
      if (chosen.ok && (!prior || writerKey(prior) !== writerKey(chosen.data) || prior.access !== (chosen.data.access ?? "ask"))) {
        return { kind: "gone", error: "The review's provider, model, effort or access changed since this session started. Start a new session to use them." };
      }
    }
    const store = this.#host.store;
    const row = store.threadByT3(id, thread);
    const threadEpoch = row ? store.threadEpoch(id, row.n) : 0;
    const epoch = store.records.get(id, "settings", "authorityEpoch") ?? 0;
    const sent = (run: string | null, earlier?: QueuedAuthor[]) => this.#begin(id, {
      ...before, generation: false, roundKind, epoch, threadEpoch, earlier, run, watching: true, unnamed: run === null ? { known: before.unnamed?.known ?? before.run } : undefined, unsure: undefined,
      view: { ...before.view, status: "starting", pending: 0, at: this.#host.at(), error: undefined },
    });
    if (fix !== undefined || !this.#writes(before.view.agent)) {
      const result = await this.#during(null, () => this.#host.bridge.send(thread, message));
      if (this.#host.closed()) return result;
      if (result.kind === "sent") {
        sent(result.run ?? null);
        // A message that answered a question joined a run, and the reply names none.
        if (result.run === undefined) {
          await this.#name(id, before.view.key, null);
          const named = this.#read(id, before.view.key)?.run;
          if (fix && named) return { kind: "sent", run: named };
        }
        return result;
      }
      if (result.kind === "gone" || fix !== undefined || neverSent(result.error)) return result;
      const run = await this.#landed(before);
      if (this.#host.closed()) return result;
      if (run !== null) {
        sent(run);
        return { kind: "sent", run };
      }
      const latest = this.#read(id, before.view.key);
      if (latest) this.#save(id, { ...latest, unsure: true });
      // The run that took the message, if one did, has no name to watch it by, and this session holds no lease.
      this.#unaccounted.set(thread, { run: this.#unaccounted.get(thread)?.run ?? null, sent: { before, until: performance.now() + DOUBT_MS } });
      return { kind: "failed", error: `${safeText(result.error)}. The session may still have the message, so check it before you send it again.` };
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
      // The lease follows the last queued turn for recovery. Keep the
      // already-authorised turns on that same lease until the queue drains.
      // Only the runtime's active turn can actually use its credential.
      const earlier = read.status.activeRunId && lease.state === "working" && lease.run && lease.run === before.run &&
        (before.threadEpoch ?? 0) === threadEpoch && (before.epoch ?? 0) === epoch
        ? [...(before.earlier ?? []), { operation: lease.id, run: lease.run, generation: before.generation, roundKind: before.roundKind }]
        : undefined;
      this.#book.moveSession(lease.id, { state: "working", run });
      sent(run, earlier);
      return { kind: "sent", ...(run === null ? {} : { run }) };
    });
  }

  /** The run that took a message whose reply was lost, or null when none can be told for certain. */
  async #landed({ thread, run, unsure, unnamed }: Saved): Promise<string | null> {
    if (run === null || unsure || unnamed) return null;
    const read = await this.#host.bridge.activity(thread).catch(() => null);
    const runs = read?.ok ? read.data.session?.runs ?? [] : [];
    const newest = runs[0];
    const last = carriedOn(runs, run);
    // The runtime starts a run by itself only to carry on from a cancelled one, and that one is `last`.
    return newest && last && last.status !== "cancelled" && newest.id !== last.id ? newest.id : null;
  }

  /** Reads which run has the last message or answer of a session that was given none. `was` is the run its row had then. */
  async #name(id: ReviewId, key: string, was: string | null): Promise<void> {
    const row = this.#read(id, key);
    if (!row || row.run !== was) return;
    const read = await this.#status(row.thread);
    if (read.kind === "ok") this.#adopt(id, row, read.status);
  }

  /** Gives the row the run that has its last message, if `status` shows one. False when another message came first. */
  #adopt(id: ReviewId, row: Saved, { latestRunId: run, activeRunId }: ThreadStatus): boolean {
    const latest = this.#read(id, row.view.key);
    if (!latest || latest.run !== row.run) return false;
    const lease = this.#book.sessions().find((s) => s.thread === row.thread);
    if (lease && this.#busy.has(lease.id)) return false;
    const known = latest.unnamed?.known ?? null;
    // No run began since the message, and the one before it isn't at work either, so none has taken it yet.
    if (run === null || (run === known && activeRunId !== known)) return true;
    if (run === latest.run) {
      if (latest.unnamed) this.#save(id, { ...latest, unnamed: undefined });
      return true;
    }
    if (lease) this.#book.moveSession(lease.id, { state: "working", run });
    else if (latest.unnamed && !latest.unsure && run === activeRunId && run !== known &&
      (row.run === null || latest.unnamed.answered) &&
      !this.#host.store.records.get(id, "revoked", row.view.key + "/" + row.run)) {
      this.#book.bindActiveRun(id, row.thread, row.run, run);
    }
    this.#begin(id, { ...latest, run, unnamed: undefined, watching: true, view: { ...latest.view, status: "starting", pending: 0, at: this.#host.at(), error: undefined } });
    return true;
  }

  #claim(id: ReviewId, checkout: string, thread: ThreadId | null, role: ReviewSession["role"] = "other") {
    return this.#book.claimSession({ review: id, checkout, thread, reason: `${role === "other" ? "private" : role} session of review ${id}` });
  }

  async #during<T>(lease: SessionLease | null, work: () => Promise<T>): Promise<T> {
    this.#inFlight += 1;
    if (lease !== null) this.#busy.add(lease.id);
    try {
      return await work();
    } finally {
      if (lease !== null) this.#busy.delete(lease.id);
      this.#inFlight -= 1;
    }
  }

  /**
   * Whether closing the app would cut off a session, or may: one a start or a send is on its way to, or one whose run
   * has not been read to its end, so it may be at work, waiting on the user or out of reach. A read-only session holds
   * no checkout, so nothing else knows that it runs. A session that may be at work with nothing to show it counts as
   * well, when no lease stands for it: a stopped one the readings gave up on, one a message may have reached, and a
   * writer the runtime has that a start whose reply was lost may have made. Each poll asks the runtime after these, and
   * one counts until the runtime says that nothing runs in it and nothing will. Only what can't be asked about yet
   * counts by the time, for ten minutes: such a start until its writer shows, and such a message until its run does.
   * It is the poll after the ten minutes that ends either, once it has looked a last time.
   */
  active(): boolean {
    return this.#inFlight > 0 || this.#watching.size > 0 || this.#unaccounted.size > 0 || this.#startDoubtUntil !== 0;
  }

  async #status(thread: ThreadId): Promise<StatusResult> {
    const read = await this.#host.bridge.status(thread).catch((e: unknown) => ({ kind: "unreachable" as const, error: reason(e) }));
    this.#connection.set(thread, read.kind === "unreachable" ? "offline" : "connected");
    return read;
  }

  /** The lease as it was read, or null once a send, a release or another reading changed it. */
  #unchanged(lease: SessionLease): boolean {
    return !this.#host.closed() && !this.#busy.has(lease.id) && JSON.stringify(this.#book.sessions().find((s) => s.id === lease.id)) === JSON.stringify(lease);
  }

  /** How `run` came out in a session that reads as stopped. A run no one can name can't be told. */
  async #outcome(thread: ThreadId, run: string | null): Promise<Outcome> {
    const { bridge } = this.#host;
    if (run === null) return "lost";
    const said = await bridge.answer(thread, run).catch(() => null);
    if (!said?.ok) return "lost";
    if (said.data === null) return "open";
    return runEnded(said.data) ? "over" : "lost";
  }

  /** Whether `QUIET_POLLS` readings in a row have found the session stopped and its run not come out. */
  #givenUp(thread: ThreadId, run: string | null, outcome: Outcome): boolean {
    if (outcome === "over") {
      this.#unsure.delete(thread);
      return false;
    }
    const before = this.#unsure.get(thread);
    const polls = (before?.run === run ? before.polls : 0) + 1;
    this.#unsure.set(thread, { run, polls });
    return polls >= QUIET_POLLS;
  }

  /**
   * What a reading of a session says of the lease it holds. Only the end of the very run that took the message gives the
   * checkout back. A session that stopped without one keeps it, and after `QUIET_POLLS` readings waits for the user.
   */
  async #settle(lease: SessionLease, read: StatusResult): Promise<void> {
    const { thread } = lease;
    if (thread === null || read.kind === "unreachable" || !this.#unchanged(lease)) return;
    if (read.kind === "gone") {
      if (lease.state !== "unknown") this.#book.moveSession(lease.id, { state: "unknown" }, "The provider no longer has this session, so the app can't tell whether it stopped.");
      return;
    }
    const { status } = read;
    const run = lease.run ?? (status.latestRunId === lease.known ? null : status.latestRunId);
    const key = sessionKey(lease.review, thread);
    if (!ended(status)) {
      this.#unsure.delete(thread);
      if (run === null || (lease.run === run && lease.state === "working")) return;
      this.#book.moveSession(lease.id, { state: "working", run });
    } else {
      const outcome = await this.#outcome(thread, run);
      if (!this.#unchanged(lease)) return;
      const givenUp = this.#givenUp(thread, run, outcome);
      if (outcome === "over") this.#book.endSession(lease.id);
      else if (givenUp && lease.state !== "unknown") this.#book.moveSession(lease.id, { state: "unknown", run }, LOST);
      else return;
    }
    // The session's row was given up with its lease, and is read again now that the runtime knows more.
    if (lease.state === "unknown") this.#watching.set(key, lease.review);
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
   * `Lease.holder` names. It is refused for any other lease, and while the runtime shows the session at work, whatever
   * the user saw.
   */
  async release(lease: number): Promise<Result<null>> {
    const held = this.#host.closed() ? undefined : this.#book.sessions().find((s) => s.id === lease);
    if (held === undefined) return fail("not_found", "No private session holds that checkout.");
    const read = held.thread === null ? null : await this.#status(held.thread);
    if (!this.#unchanged(held)) return fail("invalid_action", "This session changed while it was checked. Look at it again.");
    if (held.state !== "unknown" || (read?.kind === "ok" && !ended(read.status))) return fail("invalid_action", "This session may still be at work. Stop it first.");
    this.#book.endSession(held.id, "The user confirmed that it stopped.");
    this.#host.changed(held.review);
    return ok(null);
  }

  async final(id: ReviewId, thread: ThreadId): Promise<FinalAnswer | null> {
    const { bridge } = this.#host;
    const row = this.#read(id, sessionKey(id, thread));
    // The run the row names may be an earlier one until a reading says which has the last message.
    if (row?.unnamed && row.watching) return null;
    if (!row?.run) return { kind: "failed", error: "No run was recorded for this answer. Ask again to start a new run." };
    // latestRunId can already refer to a different question. Read precisely the run acknowledged by start/send.
    const response = await bridge.answer(thread, row.run);
    if (response.ok) {
      if (response.data !== null) this.#found(id, row, true);
      return response.data;
    }
    if (response.error.code === "unavailable") return null;
    if (response.error.code === "not_found") {
      this.#found(id, row, false);
      return { kind: "failed", error: "The session stopped, and the runtime no longer has its answer. Ask again." };
    }
    return { kind: "failed", error: safeText(response.error.message) };
  }

  /** Shows on a session that holds no checkout whether the runtime still had its last result. */
  #found(id: ReviewId, row: Saved, found: boolean) {
    const latest = this.#read(id, row.view.key);
    if (!latest || latest.run !== row.run || found !== (latest.view.status === "unknown") || this.#book.sessions().some((s) => s.thread === row.thread)) return;
    this.#save(id, { ...latest, watching: false, view: { ...latest.view, at: this.#host.at(), ...(found ? { status: "idle", error: undefined } : { status: "unknown", error: LOST }) } });
  }

  /** A short, single-turn writing task. Never use a later run's answer after a restart. */
  recordedRun(id:ReviewId, thread:ThreadId) { return this.#read(id,sessionKey(id,thread))?.run; }

  async result(id: ReviewId, thread: ThreadId, expected?:string): Promise<FinalAnswer | null> {
    const saved = this.#read(id, sessionKey(id, thread));
    if (!saved) return { kind: "failed", error: "The writing session is unavailable." };
    if (saved.watching) return null;
    if (saved.view.status !== "idle" && saved.view.status !== "unknown") return { kind: "failed", error: saved.view.error ?? "The writing session ended without a draft." };
    const status = await this.#status(thread);
    if (status.kind === "unreachable") return null;
    if (status.kind === "gone") return { kind: "failed", error: "The writing session is no longer available." };
    if (status.status.pending) return null;
    if(expected && this.recordedRun(id,thread)!==expected) return {kind:"failed",error:"This answer belongs to another run."};
    return this.final(id, thread);
  }

  async activity(id: ReviewId, key: string): Promise<Result<SessionActivity>> {
    const saved = this.#read(id, key);
    if (!saved) return fail("not_found", "No such session in this review.");
    const { bridge } = this.#host;
    const at = this.#host.at();
    const read = await bridge.activity(saved.thread);
    if (read.ok) {
      this.#connection.set(saved.thread, "connected");
      if (read.data.session) {
        this.#controls.observe(key, read.data.session.requests);
        // The Work panel can see a new question before the next poll.
        const { activeRun, runs } = read.data.session;
        if (saved.run && (activeRun ?? runs[0]?.id) === saved.run)
          this.#pendingCount(id, saved, read.data.thread.pendingRequestCount);
      }
      this.#note(id, saved, at, (previous) => fromActivity(previous, read.data, saved.run, at));
    } else if (neverSent(read.error.message)) this.#connection.set(saved.thread, "offline");
    // A runtime that answers for the session and not for its activity has none to give. One that answers for neither is offline.
    else if ((await this.#status(saved.thread)).kind === "ok") this.#note(id, saved, at, (previous) => ({ ...previous, activity: "unsupported" }));
    return read;
  }

  /** A receipt retires just its request. A crossed reading must not subtract
   * it again or bring an old prompt back. Only the poll can finish the run. */
  #pendingCount(id: ReviewId, before: Saved, pending: number) {
    if (before.view.pending === pending || before.unnamed) return;
    const row = this.#read(id, before.view.key);
    if (!row || row.run !== before.run || row.unnamed || row.view.at !== before.view.at ||
        row.view.pending !== before.view.pending) return;
    const status = pending > 0 ? "blocked" : row.view.status === "blocked" ? "running" : row.view.status;
    this.#save(id, { ...row, watching: true, view: { ...row.view, status, pending, at: this.#host.at() } });
  }

  // Changing the provider's sandbox mid-turn isn't portable. Keep the original
  // session in Ask first, and answer individual tool requests through the same
  // journal as a manual click. The grant belongs to one acknowledged writer run.
  #approvals(id: ReviewId, row: Saved | null): WriterApprovals | undefined {
    if (!row?.generation || !row.watching || row.unnamed || row.unsure || !row.run ||
        row.view.role !== "writer" || row.view.agent?.access !== "ask" || this.#host.closed()) return;
    const { store } = this.#host;
    const { key } = row.view;
    const { run } = row;
    const thread = store.threadByT3(id, row.thread);
    if (thread?.state !== "started" || thread.purpose !== "generate" || store.review(id)?.settledAt !== null ||
        store.records.get(id, "settings", "ownership") !== "mine" ||
        store.records.get(id, "revoked", key + "/" + run) ||
        (store.records.get(id, "settings", "authorityEpoch") ?? 0) !== row.epoch ||
        store.threadEpoch(id, thread.n) !== row.threadEpoch) return;
    const grant = store.records.get(id, "writer_approvals", key);
    const enabled = grant?.run === run && grant.enabled === true;
    return {
      key, run, enabled, token: digest([id, key, run, row.epoch, row.threadEpoch, grant?.version, enabled]),
      ...(grant?.run === run && grant.paused && { paused: true }),
    };
  }

  #setApprovals(id: ReviewId, key: string, run: string, enabled: boolean, paused = false) {
    this.#host.store.records.set(id, "writer_approvals", key, { run, version: randomUUID(), enabled, paused });
  }

  async writerApprovals(id: ReviewId, change: WriterApprovalChange): Promise<Result<null>> {
    const { key, token, enabled } = change;
    const current = this.#approvals(id, this.#read(id, key));
    const stale = () => fail("invalid_action", "The writer or its permissions changed. Check Writer details and try again.");
    if (!current || current.token !== token || current.enabled === enabled) return stale();
    // Turning off must also work during an outage or an in-flight activity read.
    if (!enabled) {
      this.#setApprovals(id, key, current.run, false);
      this.#host.changed(id);
      return ok(null);
    }
    return this.#approvePending(id, key, token);
  }

  async #approvePending(id: ReviewId, key: string, enable?: string): Promise<Result<null>> {
    const before = this.#approvals(id, this.#read(id, key));
    const stale = () => fail("invalid_action", "Couldn’t verify the active writer. Refresh Writer details.");
    if (!before || (enable ? before.token !== enable : !before.enabled)) return stale();
    const read = await this.activity(id, key);
    if (!read.ok) return read;
    const current = this.#approvals(id, this.#read(id, key));
    const session = read.data.session;
    if (!current || current.token !== before.token || session?.activeRun !== current.run ||
        session.agent.access !== "ask" || session.agent.runtimeMode !== "approval-required") return stale();
    if (enable) {
      this.#setApprovals(id, key, current.run, true);
      this.#host.changed(id);
    }
    // Answer one request per fresh runtime snapshot. A question, general
    // permission grant or unrecognised request always waits for the reviewer.
    const request = session.requests.find(r => r.answerable && r.run === current.run &&
      !r.questions.length && ["command", "file_change", "file_read"].includes(r.kind));
    if (!request || this.#controls.busy(key)) return ok(null);
    const prior = this.#controls.attempted(this.#host.store, id, key, request.id);
    if (prior === "recorded") return ok(null);
    const grant = this.#approvals(id, this.#read(id, key));
    if (!grant?.enabled || grant.run !== current.run) return stale();
    const result = prior ? null : await this.control(id, key, { action: "approve_once", request: request.id }, true).catch(() => null);
    if (result?.ok) return ok(null);
    // No retry on lost delivery, even after relaunch. Leave manual controls available.
    if (this.#approvals(id, this.#read(id, key))?.token === grant.token) {
      this.#setApprovals(id, key, current.run, false, true);
      this.#host.changed(id);
    }
    return fail("unavailable", "Auto approval paused. Check the last response before continuing.");
  }

  async control(id: ReviewId, key: string, action: SessionControl, automatic = false): Promise<Result<ControlAck>> {
    const saved = this.#read(id, key);
    if (!saved) return fail("not_found", "No such session in this review.");
    const { bridge } = this.#host;
    const send = () => bridge.control(saved.thread, action);
    return this.#controls.send(this.#host, id, key, action, () => this.#deliver(id, key, saved, action, send), automatic);
  }

  async #deliver(id: ReviewId, key: string, saved: Saved, action: SessionControl, send: () => Promise<Result<ControlAck>>) {
    if (action.action === "interrupt" && (saved.run === action.run || saved.earlier?.some(t => t.run === action.run)))
      this.#host.store.records.set(id, "revoked", key + "/" + action.run, true);
    if (action.action !== "answer") return this.#controlled(id, key, saved, action, await send());
    // An answer to a question its run ended on starts another run, which the session then owes its result to. That is
    // written down first, so neither a lost reply nor a restart takes the result of the run that asked for it.
    this.#save(id, { ...saved, unnamed: { known: null }, watching: true });
    this.#answering.add(key);
    try {
      const result = await send();
      if (!this.#host.closed() && (result.ok || result.error.code === "unavailable")) {
        // The first status read can miss the continuation. Only a confirmed
        // answer may carry the same assignment forward on a later poll.
        const row = this.#read(id, key);
        if (result.ok && result.data.status === "recorded" && row?.run === saved.run && row.unnamed)
          this.#save(id, { ...row, unnamed: { ...row.unnamed, answered: true } });
        await this.#name(id, key, saved.run);
      }
      return await this.#controlled(id, key, saved, action, result);
    } finally {
      this.#answering.delete(key);
    }
  }

  async #controlled(id: ReviewId, key: string, row: Saved, action: SessionControl, result: Result<ControlAck>): Promise<Result<ControlAck>> {
    if (this.#host.closed()) return result;
    // A refusal says that the session has moved on from what the person saw, so it is read again too.
    this.#watching.set(key, id);
    if (result.ok) {
      if (result.data.status === "recorded" && row.view.pending > 0) this.#pendingCount(id, row, row.view.pending - 1);
      this.#host.changed(id);
    } else if (result.error.code === "unavailable" && !neverSent(result.error.message)) return this.#checked(row.thread, action, result);
    return result;
  }

  /** What became of a control whose reply was lost. It is read from the session and never sent again. */
  async #checked(thread: ThreadId, action: SessionControl, result: Result<ControlAck>): Promise<Result<ControlAck>> {
    const read = await this.#host.bridge.activity(thread).catch(() => null);
    const session = read?.ok ? read.data.session : undefined;
    if (session === undefined) return result;
    if (action.action === "interrupt") {
      const run = session.runs.find((r) => r.id === action.run);
      if (run?.status === "interrupted") return ok({ action: "interrupt", run: run.id, status: "stopped" });
      return run && ["completed", "failed"].includes(run.status) ? fail("invalid_action", "That run has already ended.") : result;
    }
    return session.requests.some((r) => r.id === action.request && r.answerable)
      ? fail("unavailable", "The connection was lost and the request still waits, so nothing was recorded. Try again.")
      : fail("unavailable", "The connection was lost, and the request no longer waits. The decision may have been recorded. Check what the session did next.");
  }

  key(id: ReviewId, thread: ThreadId) { return sessionKey(id, thread); }

  questionSession(id: ReviewId, thread: ThreadId) {
    const key = sessionKey(id, thread);
    const reader = this.#read(id, key)?.view;
    const agent = reader?.agent;
    if (reader?.role !== "question" || agent?.access !== "read-only") return null;
    const choice = this.#host.agent(id);
    // Writer access can change without affecting a reader, which is always read-only.
    return { key, current: choice.ok && (["provider", "model", "effort"] as const).every(k => agent[k] === choice.data[k]) };
  }

  async stop(id: ReviewId, thread: ThreadId) {
    const key = sessionKey(id, thread);
    const row = this.#read(id, key);
    if (!row?.run || !row.watching) return;
    const { bridge } = this.#host;
    const find = async (run: string) => {
      const read = await bridge.activity(row.thread).catch(() => null);
      return carriedOn(read?.ok ? read.data.session?.runs ?? [] : [], run);
    };
    let found = await find(row.run);
    if (found?.status === "cancelled") {
      // After a restart the runtime takes a moment to carry on, and `answer` waits that out. Stopping the cancelled run would stop nothing.
      await bridge.answer(row.thread, row.run).catch(() => null);
      found = await find(row.run);
    }
    if (this.#read(id, key)?.run !== row.run) return;
    await this.control(id, key, { action: "interrupt", run: found?.id ?? row.run });
  }

  // A bounded queue covers sessions without a thread row as well as writers. A late
  // status from an old run cannot overwrite a newer send.
  async poll() {
    if (this.#polling || this.#host.closed()) return;
    this.#polling = true;
    try {
      await Promise.all(Array.from(this.#watching).slice(0, 4).map(async ([key, id]) => {
        this.#watching.delete(key);
        let row = this.#read(id, key);
        if (!row) return;
        this.#watching.set(key, id);
        const at = this.#host.at();
        const { thread } = row;
        const leased = () => this.#book.sessions().find((s) => s.thread === thread);
        let lease = leased();
        const result = await this.#status(thread);
        if (row.unnamed) {
          if (this.#answering.has(key)) return;
          if (result.kind === "ok") {
            // Naming the run changes the lease, which this reading may still settle if nothing else did.
            const current = lease === undefined || this.#unchanged(lease);
            if (!this.#adopt(id, row, result.status)) return;
            if (current) lease = leased();
            row = this.#read(id, key);
            if (!row) return;
          }
        }
        if (lease) await this.#settle(lease, result);
        else if (row.checkout == null && result.kind === "ok" && this.#writes(row.view.agent)) await this.#locate(id, key, row, result.status);
        // One that holds no checkout and completed is over for the poll. Whoever wants its answer reads it, and `final` notes one that is lost.
        const asks = !lease && row.run && result.kind === "ok" && ended(result.status) && result.status.status !== "completed";
        const outcome = asks ? await this.#outcome(row.thread, row.run) : "over";
        const latest = this.#read(id, key);
        if (!latest || latest.run !== row.run || latest.view.at !== row.view.at || latest.view.pending !== row.view.pending) return;
        row.checkout = latest.checkout;
        const held = leased();
        const lost = held ? held.state === "unknown" : !lease && this.#givenUp(row.thread, row.run, outcome);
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
            if (lost) {
              watching = false;
              status = "unknown";
              // The lease speaks for a session that holds a checkout, until the user releases it.
              if (!held) {
                error = LOST;
                // The runtime may still carry the run on by itself minutes from now, and no reading of the row will see it.
                this.#unaccounted.set(thread, { ...this.#unaccounted.get(thread), run: row.run });
              }
            } else if (row.run && !result.status.latestRunId) status = "starting";
            else if (held || outcome !== "over") status = "running";
            else {
              watching = false;
              if (["failed", "error", "interrupted", "stopped", "cancelled"].includes(result.status.status)) status = result.status.status;
            }
          }
        }
        if (status !== row.view.status || pending !== row.view.pending || error !== row.view.error || watching !== row.watching) {
          this.#save(id, { ...row, watching, view: { ...row.view, status, pending, error, at: this.#host.at() } });
        } else if (!watching) this.#watching.delete(key);
        if (result.kind === "gone") this.#note(id, row, at, gone);
        if (result.kind !== "ok") return;
        const { run } = row;
        const state = pending ? "waiting" : status === "unknown" ? "unconfirmed" : watching ? "working" : "finished";
        this.#note(id, row, at, (previous) => fromStatus(previous, result.status, state, run, at));
        // A permission may arrive while Writer details is closed or the window is hidden.
        if (pending && watching && result.status.activeRunId === row.run && this.#approvals(id, row)?.enabled)
          await this.#approvePending(id, key);
        // What the run left is read once, while the runtime is there to ask.
        if (!watching) await this.activity(id, key).catch(() => undefined);
      }));
      await this.#pollLeases();
      await this.#pollUnaccounted();
    } finally {
      this.#polling = false;
    }
  }

  /** Reads the sessions that still hold a checkout and that no row is watched for, as after their review was deleted. */
  async #pollLeases() {
    if (this.#host.closed()) return;
    const held = this.#book.sessions().filter((s) => s.thread !== null && !this.#busy.has(s.id) && !this.#watching.has(sessionKey(s.review, s.thread)));
    await Promise.all(held.map(async (lease) => {
      if (lease.state === "unknown") {
        const polls = (this.#unknownPolls.get(lease.id) ?? 0) + 1;
        this.#unknownPolls.set(lease.id, polls);
        if (polls > UNKNOWN_POLLS) return;
      } else this.#unknownPolls.delete(lease.id);
      await this.#settle(lease, await this.#status(lease.thread!));
    }));
  }

  /** Asks after the sessions nothing else stands for, a few at a time, and lets go of each one that is over for good. */
  async #pollUnaccounted() {
    if (this.#host.closed()) return;
    this.#findWriters();
    await Promise.all(Array.from(this.#unaccounted).slice(0, 4).map(async ([thread, session]) => {
      // The ones asked after go to the back, so each gets its turn.
      this.#unaccounted.delete(thread);
      this.#unaccounted.set(thread, session);
      const left = await this.#askAfter(thread, session);
      // A message or a reading that came meanwhile knows more of it.
      if (this.#unaccounted.get(thread) !== session) return;
      if (left === null) this.#unaccounted.delete(thread);
      else this.#unaccounted.set(thread, left);
    }));
  }

  /**
   * While a start may have begun a session the app wasn't told of, takes in every writer the runtime has given a
   * credential that no session's row and no lease names. Whichever of them the start made, each may be at work.
   */
  #findWriters() {
    if (this.#startDoubtUntil === 0) return;
    // The poll that finds the time over still looks this once, so no start is given up on without a look.
    if (performance.now() >= this.#startDoubtUntil) this.#startDoubtUntil = 0;
    const writers = (this.#host.bridge.writerThreads?.() ?? []).filter((thread) => !this.#unaccounted.has(thread));
    if (writers.length === 0) return;
    const { store } = this.#host;
    const named = new Set(this.#book.sessions().map((s) => s.thread));
    for (const review of store.reviews()) for (const row of store.records.all(review.id, space).values()) named.add(row.thread);
    for (const thread of writers) if (!named.has(thread)) this.#unaccounted.set(thread, { run: null });
  }

  /**
   * What is left to ask of a session nothing else stands for, or null once nothing runs in it and nothing will: its
   * thread is gone, or it has stopped and the runtime shows no restart to come. One that is out of reach, at work or
   * waiting on the user stays as it is.
   */
  async #askAfter(thread: ThreadId, session: Unaccounted): Promise<Unaccounted | null> {
    const read = await this.#status(thread);
    if (read.kind === "gone") return null;
    if (read.kind === "unreachable" || !ended(read.status)) return session;
    let { run } = session;
    if (session.sent) {
      // A message that is still on its way starts its run later, so a session that reads stopped says nothing yet.
      const landed = await this.#landed(session.sent.before);
      if (landed === null && performance.now() < session.sent.until) return session;
      run = landed ?? run;
    }
    // The runtime lists a session's newest ten runs. One it no longer lists is behind newer ones, so the newest is
    // asked after in its place, as it is for a session whose run was never known.
    for (const asked of new Set([run, read.status.latestRunId])) {
      if (asked === null) continue;
      const said = await this.#host.bridge.answer(thread, asked).catch(() => null);
      if (said?.ok) return runEnded(said.data) ? null : { run };
      if (said?.error.code !== "not_found") return { run };
    }
    // The runtime has no run of it to carry on, so that the session has stopped is all there is to go by.
    return null;
  }
}

/** Rounds and assignments always start and send through the session registry. */
export type WriterSessions = Pick<ReviewSessions, "start" | "send" | "writerSettings"> & Partial<Pick<ReviewSessions,"dispatchReason">>;
