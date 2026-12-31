import type { WriterSessions } from "../src/core/bridge/registry";
import type { AgentRuntime } from "../src/core/agentRuntime";
import { providerChoice, type ModelCatalog } from "../src/core/bridge/models";
import { readAnswer, RUNTIME_MODE, type ControlAck, type RunAnswer, type SessionControl, type SessionRun } from "../src/core/bridge/session";
import { fail, ok, type AgentChoice, type Result, type SessionActivity } from "../src/core/types";
import type { SendResult, Shown, StartInput, StartResult, StatusResult, ThreadId, ThreadStatus } from "../src/core/types";

/**
 * An in-memory T3 for service tests. `startMode` picks what the next starts do: deliver, fail without delivering,
 * deliver and still report failure (the CLI lost the reply), or hang until `release()`. `onStart` runs for each start
 * that delivers, which a test uses to make the worktree's branch as T3 would. `sendMode` picks whether a message to a
 * thread that exists is delivered, fails, or hangs until `release()` and then does what the mode says by then.
 *
 * A thread's run moves the way the real T3 was measured to move it, and never by itself: a start leaves run 1
 * preparing, a delivered send starts the next run on an idle thread and queues one on a busy thread, and a test ends a
 * run with `finish`.
 */
export class FakeRuntime implements AgentRuntime {
  readonly scripted = true;
  grant(thread: ThreadId) {
    const status = this.statuses.get(thread);
    const run = status?.kind === "ok" && status.status.activeRunId;
    return run ? { thread, run } : undefined;
  }

  writerGrant(token: string) {
    for (const { thread, agent } of this.started) {
      const grant = this.grant(thread);
      if (agent?.access !== "read-only" && grant && token === "fake-" + grant.run) return grant;
    }
    return null;
  }

  /** Every thread a writer is at work in, by the credential it has, whatever the start that made it reported. */
  writerThreads(): ThreadId[] {
    return this.started.flatMap(({ thread, agent }) => (agent?.access !== "read-only" && this.grant(thread) ? [thread] : []));
  }

  readonly writers: WriterSessions = {
    start: (_review, input) => this.start(input),
    send: (_review, thread, message) => this.send(thread, message),
    writerSettings: () => ({}),
  };

  /** Simulate transports that accept a turn without returning its run ID. */
  namesRuns = true;
  readonly #history = new Map<ThreadId, SessionRun[]>();

  defaultAgent(): AgentChoice {
    return this.providerChoice("codex");
  }

  providerChoice(provider: AgentChoice["provider"], model?: string, effort?: string): AgentChoice {
    return providerChoice(provider, undefined, model, effort);
  }

  async models(_options?: { readonly start?: boolean }): Promise<ModelCatalog> {
    return { providers: [], problem: null };
  }

  async activity(thread: ThreadId): Promise<Result<SessionActivity>> {
    const reading = this.statuses.get(thread);
    if (reading?.kind === "unreachable") return fail("unavailable", reading.error);
    if (reading?.kind !== "ok") return fail("unavailable", "The session is no longer available.");
    const { status, pending } = reading.status;
    const agent = this.started.find(s => s.thread === thread)?.agent ?? this.defaultAgent();
    const access = agent.access ?? "ask";
    return ok({
      session: {
        agent: { ...agent, access, runtimeMode: RUNTIME_MODE[access] },
        activeRun: reading.status.activeRunId, runs: (this.#history.get(thread) ?? []).slice(0, 10),
        requests: [], events: [],
      },
      thread: { status, model: agent.model, providerInstanceId: agent.provider, pendingRequestCount: pending },
      messages: [], error: null,
    });
  }

  async answer(thread: ThreadId, run: string): Promise<Result<RunAnswer | null>> {
    const read = await this.activity(thread);
    return read.ok ? readAnswer(read.data, run) : read;
  }

  async control(thread: ThreadId, input: SessionControl): Promise<Result<ControlAck>> {
    const reading = this.statuses.get(thread);
    if (reading?.kind !== "ok") return fail("unavailable", "The session could not be reached.");
    if (input.action !== "interrupt" || reading.status.activeRunId !== input.run)
      return fail("invalid_action", "No matching active run.");
    this.end(thread, "interrupted");
    this.request(thread, 0);
    return ok({ action: "interrupt", run: input.run, status: "stopped" });
  }

  startMode: "deliver" | "fail" | "deliver_then_fail" | "hang" = "deliver";
  onStart: ((input: StartInput) => void) | null = null;
  /** The folders T3 knows as projects. Null means it knows every folder; otherwise a start from outside them is refused as T3 refuses it. */
  projects: string[] | null = null;
  /**
   * Whether T3 gives every thread a worktree, as a project whose default makes one does. Otherwise only a start that asks
   * for one gets one.
   */
  everyThreadWorktree = false;
  /** Whether T3 says where a thread's page is. False is a `thread show` that failed. */
  linkAnswers = true;
  /** Whether an asking for a thread's page hangs until `release()`, as a slow `thread show` would. */
  linkHangs = false;
  /** Every folder a start was tried from, refused ones included. */
  readonly tried: string[] = [];
  readonly started: (StartInput & { readonly thread: ThreadId })[] = [];
  /** Every thread whose page was asked for, in order. */
  readonly linked: ThreadId[] = [];
  sendMode: "deliver" | "fail" | "hang" = "deliver";
  /** False makes a delivered send leave the thread as it was, for the one test that needs an idle reading right after a send. */
  sendStartsRun = true;
  /** Every message a thread got after its first, in order. One that failed is not here. */
  readonly sent: { readonly thread: ThreadId; readonly message: string }[] = [];
  /**
   * What `status` answers for each thread. A start that delivers sets preparing with run 1 active, and the link and the
   * worktree `show()` gives for the thread. A thread with no entry reads gone.
   */
  readonly statuses = new Map<ThreadId, StatusResult>();
  /** Every thread whose status was asked, in order. */
  readonly asked: ThreadId[] = [];
  /** A status call made while this is true takes its answer at once and gives it at `release()`, as a slow `thread show` would. */
  statusHangs = false;
  /** The worktree each thread runs in, or null for the project folder. */
  readonly #worktrees = new Map<ThreadId, string | null>();
  /** How many runs each thread has had, a queued one included. */
  readonly #runs = new Map<ThreadId, number>();
  #held: (() => void)[] = [];

  /** How many calls are waiting for `release()`. */
  get held(): number {
    return this.#held.length;
  }

  release(): void {
    for (const resolve of this.#held.splice(0)) resolve();
  }

  protected runId(thread: ThreadId, ordinal: number): string {
    return `run:${thread}:ordinal:${ordinal}`;
  }

  /** Changes what a thread's status reads. A thread that reads gone or unreachable has no status to change. */
  #change(thread: ThreadId, edit: (status: ThreadStatus) => ThreadStatus): void {
    const now = this.statuses.get(thread);
    if (now?.kind === "ok") this.statuses.set(thread, { kind: "ok", status: edit(now.status) });
  }

  async start(input: StartInput): Promise<StartResult> {
    if (this.startMode === "hang") await new Promise<void>((resolve) => this.#held.push(resolve));
    if (this.startMode === "fail") return { kind: "failed", error: "t3 did not answer within 15 s" };
    this.tried.push(input.cwd);
    if (this.projects !== null && !this.projects.some((root) => input.cwd.toLowerCase().startsWith(root.toLowerCase()))) {
      return { kind: "failed", error: "No T3 Code project matches '.'. Pass a project id or a path inside a project." };
    }
    this.onStart?.(input);
    const thread = `f0000000-0000-4000-8000-${String(this.started.length + 1).padStart(12, "0")}` as ThreadId;
    this.started.push({ ...input, thread });
    this.#runs.set(thread, 1);
    const run = this.runId(thread, 1);
    this.#history.set(thread, [{ id: run, status: "preparing", answer: null, reroutedTo: null, restartOf: null }]);
    const worktreePath = input.worktree !== null || this.everyThreadWorktree ? `/fake/worktrees/${thread}` : null;
    this.#worktrees.set(thread, worktreePath);
    this.statuses.set(thread, { kind: "ok", status: { status: "preparing", activeRunId: run, latestRunId: run, pending: 0, link: `https://app.t3.codes/threads/fake/${thread}`, worktreePath } });
    return this.startMode === "deliver_then_fail" ? { kind: "failed", error: "t3 did not answer within 15 s" } : { kind: "started", thread, ...(this.namesRuns && { run }) };
  }

  async show(thread: ThreadId): Promise<Shown | null> {
    this.linked.push(thread);
    if (this.linkHangs) await new Promise<void>((resolve) => this.#held.push(resolve));
    return this.linkAnswers ? { link: `https://app.t3.codes/threads/fake/${thread}`, worktreePath: this.#worktrees.get(thread) ?? null } : null;
  }

  async send(thread: ThreadId, message: string): Promise<SendResult> {
    if (this.sendMode === "hang") await new Promise<void>((resolve) => this.#held.push(resolve));
    if (this.sendMode === "fail") return { kind: "failed", error: "t3 did not answer within 15 s" };
    if (this.statuses.get(thread)?.kind === "gone") return { kind: "gone", error: `Thread ${thread} was not found.` };
    this.sent.push({ thread, message });
    if (this.sendStartsRun) {
      const ordinal = (this.#runs.get(thread) ?? 0) + 1;
      this.#runs.set(thread, ordinal);
      const run = this.runId(thread, ordinal);
      const history = this.#history.get(thread);
      const busy = this.statuses.get(thread);
      const queued = busy?.kind === "ok" && busy.status.activeRunId !== null;
      history?.unshift({ id: run, status: queued ? "queued" : "running", answer: null, reroutedTo: null, restartOf: null });
      // T3 has made the run by the time send returns: active at once on an idle thread, queued behind the run on a busy one.
      this.#change(thread, (status) => (status.activeRunId === null ? { ...status, status: "running", activeRunId: run, latestRunId: run } : { ...status, latestRunId: run }));
    }
    const reading = this.statuses.get(thread);
    const run = reading?.kind === "ok" && reading.status.latestRunId;
    return { kind: "sent", ...(this.namesRuns && this.sendStartsRun && run && { run }) };
  }

  async status(thread: ThreadId): Promise<StatusResult> {
    this.asked.push(thread);
    const answer = this.statuses.get(thread) ?? { kind: "gone" };
    if (this.statusHangs) await new Promise<void>((resolve) => this.#held.push(resolve));
    return answer;
  }

  /** Start another run, including the continuation of a cancelled turn. */
  begin(thread: ThreadId, id: string, restartOf: string | null = null): void {
    const history = this.#history.get(thread) ?? [];
    this.#history.set(thread, [
      { id, status: "running", answer: null, reroutedTo: null, restartOf },
      ...history.map(r => r.id === restartOf ? { ...r, restartPending: false } : r),
    ]);
    const before = this.statuses.get(thread);
    const location = before?.kind === "ok" ? before.status : { link: null, worktreePath: this.#worktrees.get(thread) ?? null };
    this.statuses.set(thread, { kind: "ok", status: { ...location, status: "running", activeRunId: id, latestRunId: id, pending: 0 } });
  }

  run(thread: ThreadId): void {
    this.#change(thread, status => {
      this.#history.set(thread, (this.#history.get(thread) ?? []).map(r => r.id === status.activeRunId ? { ...r, status: "running" } : r));
      return { ...status, status: "running" };
    });
  }

  finish(thread: ThreadId, failed = false, text = "Done"): void {
    this.end(thread, failed ? "failed" : "completed", text);
  }

  /** Complete only the active run, then start the oldest waiting turn. */
  end(thread: ThreadId, word = "completed", answer: string | null = "Done", restartPending = false): void {
    this.#change(thread, status => {
      if (!status.activeRunId) return status;
      const history = this.#history.get(thread) ?? [];
      const next = history.findLast(r => r.status === "queued");
      this.#history.set(thread, history.map(r => {
        if (r.id === status.activeRunId) return { ...r, status: word, restartPending, answer: word === "completed" ? answer : null };
        return r === next ? { ...r, status: "running" } : r;
      }));
      return { ...status, status: next ? "running" : word, activeRunId: next?.id ?? null };
    });
  }

  /** The runtime decides against carrying a thread's stopped run on. */
  abandon(thread: ThreadId): void {
    this.#history.set(thread, (this.#history.get(thread) ?? []).map(r => ({ ...r, restartPending: false })));
  }

  /** How many requests of the agent's own wait on the user in T3. */
  request(thread: ThreadId, count: number): void {
    this.#change(thread, (status) => ({ ...status, pending: count }));
  }

  /** T3 no longer has the thread: its status answers gone, and a send to it reads gone with T3's words. */
  gone(thread: ThreadId): void {
    this.statuses.set(thread, { kind: "gone" });
  }

  /** T3 doesn't answer for the thread's status. A send to it still goes through. */
  unreachable(thread: ThreadId): void {
    this.statuses.set(thread, { kind: "unreachable", error: "t3 did not answer within 5 s" });
  }
}
