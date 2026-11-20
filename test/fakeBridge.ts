import type { AgentBridge, RunId, SendResult, SnapshotResult, StartInput, StartResult, ThreadId, ThreadInfo, ThreadMessage } from "../src/core/types";

type FakeThread = { info: ThreadInfo; messages: ThreadMessage[]; missing: boolean };

/**
 * An in-memory T3 for service tests. `sendMode` picks what the next sends do: deliver, fail without delivering,
 * deliver and still report failure (the CLI lost the reply), or hang until `release()`. `startMode` does the same for
 * `thread start`. `onStart` runs for each start that delivers, which a test uses to make the worktree's branch as T3
 * would.
 */
export class FakeBridge implements AgentBridge {
  readonly threads = new Map<ThreadId, FakeThread>();
  readonly sent: { thread: ThreadId; message: string }[] = [];
  sendMode: "deliver" | "fail" | "deliver_then_fail" | "hang" = "deliver";
  snapshotFails = false;
  snapshotCalls = 0;
  startMode: "deliver" | "fail" | "deliver_then_fail" | "hang" = "deliver";
  onStart: ((input: StartInput) => void) | null = null;
  /** The folders T3 knows as projects. Null means it knows every folder; otherwise a start from outside them is refused as T3 refuses it. */
  projects: string[] | null = null;
  /** Every folder a start was tried from, refused ones included. */
  readonly tried: string[] = [];
  readonly started: (StartInput & { readonly thread: ThreadId })[] = [];
  #nextThread = 1;
  #held: (() => void)[] = [];

  add(id: string, fields: Partial<ThreadInfo> = {}): ThreadId {
    const threadId = id as ThreadId;
    this.threads.set(threadId, {
      info: {
        threadId,
        projectId: "fake-project",
        title: "Thread",
        link: `https://app.t3.codes/threads/p/${id}`,
        status: "completed",
        activeRunId: null,
        latestRunId: null,
        pendingRequestCount: 0,
        worktreePath: null,
        branch: null,
        ...fields,
      },
      messages: [],
      missing: false,
    });
    return threadId;
  }

  thread(id: ThreadId): FakeThread {
    const t = this.threads.get(id);
    if (t === undefined) throw new Error(`no fake thread ${id}`);
    return t;
  }

  /** A run begins and takes every message that was waiting. */
  startRun(id: ThreadId, run: string, pendingRequestCount = 0): void {
    const t = this.thread(id);
    const runId = run as RunId;
    t.messages = t.messages.map((m) => (m.runId === null ? { ...m, runId } : m));
    t.info = { ...t.info, status: "running", activeRunId: runId, latestRunId: runId, pendingRequestCount };
  }

  ask(id: ThreadId): void {
    const t = this.thread(id);
    t.info = { ...t.info, pendingRequestCount: 1 };
  }

  reply(id: ThreadId, text: string): void {
    const t = this.thread(id);
    t.messages.push({ role: "assistant", runId: t.info.latestRunId, text });
  }

  endRun(id: ThreadId, status: "completed" | "failed" = "completed"): void {
    const t = this.thread(id);
    t.info = { ...t.info, status, activeRunId: null, pendingRequestCount: 0 };
  }

  release(): void {
    for (const resolve of this.#held.splice(0)) resolve();
  }

  async send(thread: ThreadId, message: string): Promise<SendResult> {
    const t = this.threads.get(thread);
    if (t === undefined || t.missing) return { kind: "failed", error: `Thread ${thread} is no longer available.` };
    if (this.sendMode === "hang") await new Promise<void>((resolve) => this.#held.push(resolve));
    if (this.sendMode === "fail") return { kind: "failed", error: "t3 did not answer within 15 s" };
    t.messages.push({ role: "user", runId: null, text: message });
    this.sent.push({ thread, message });
    return this.sendMode === "deliver_then_fail" ? { kind: "failed", error: "t3 did not answer within 15 s" } : { kind: "sent" };
  }

  async start(input: StartInput): Promise<StartResult> {
    if (this.startMode === "hang") await new Promise<void>((resolve) => this.#held.push(resolve));
    if (this.startMode === "fail") return { kind: "failed", error: "t3 did not answer within 15 s" };
    this.tried.push(input.cwd);
    if (this.projects !== null && !this.projects.some((root) => input.cwd.toLowerCase().startsWith(root.toLowerCase()))) {
      return { kind: "failed", error: "No T3 Code project matches '.'. Pass a project id or a path inside a project." };
    }
    this.onStart?.(input);
    const thread = this.add(`f0000000-0000-4000-8000-${String(this.#nextThread++).padStart(12, "0")}`, {
      title: input.title,
      worktreePath: input.worktree === null ? null : `${input.cwd}/.fake-worktree`,
      branch: input.worktree?.branch ?? null,
    });
    this.thread(thread).messages.push({ role: "user", runId: null, text: input.message });
    this.started.push({ ...input, thread });
    return this.startMode === "deliver_then_fail" ? { kind: "failed", error: "t3 did not answer within 15 s" } : { kind: "started", thread };
  }

  async snapshot(thread: ThreadId, { messages }: { messages: number }): Promise<SnapshotResult> {
    this.snapshotCalls += 1;
    if (this.snapshotFails) return { kind: "failed", error: "t3 did not answer within 15 s" };
    const t = this.threads.get(thread);
    if (t === undefined || t.missing) return { kind: "missing" };
    return { kind: "found", snapshot: { thread: t.info, messages: t.messages.slice(-messages) } };
  }
}
