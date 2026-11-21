import type { AgentBridge, SendResult, StartInput, StartResult, ThreadId } from "../src/core/types";

/**
 * An in-memory T3 for service tests. `startMode` picks what the next starts do: deliver, fail without delivering,
 * deliver and still report failure (the CLI lost the reply), or hang until `release()`. `onStart` runs for each start
 * that delivers, which a test uses to make the worktree's branch as T3 would. `sendMode` picks whether a message to a
 * thread that exists is delivered, fails, or hangs until `release()` and then does what the mode says by then.
 */
export class FakeBridge implements AgentBridge {
  startMode: "deliver" | "fail" | "deliver_then_fail" | "hang" = "deliver";
  onStart: ((input: StartInput) => void) | null = null;
  /** The folders T3 knows as projects. Null means it knows every folder; otherwise a start from outside them is refused as T3 refuses it. */
  projects: string[] | null = null;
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
  /** Every message a thread got after its first, in order. One that failed is not here. */
  readonly sent: { readonly thread: ThreadId; readonly message: string }[] = [];
  #held: (() => void)[] = [];

  /** How many calls are waiting for `release()`. */
  get held(): number {
    return this.#held.length;
  }

  release(): void {
    for (const resolve of this.#held.splice(0)) resolve();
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
    return this.startMode === "deliver_then_fail" ? { kind: "failed", error: "t3 did not answer within 15 s" } : { kind: "started", thread };
  }

  async link(thread: ThreadId): Promise<string | null> {
    this.linked.push(thread);
    if (this.linkHangs) await new Promise<void>((resolve) => this.#held.push(resolve));
    return this.linkAnswers ? `https://app.t3.codes/threads/fake/${thread}` : null;
  }

  async send(thread: ThreadId, message: string): Promise<SendResult> {
    if (this.sendMode === "hang") await new Promise<void>((resolve) => this.#held.push(resolve));
    if (this.sendMode === "fail") return { kind: "failed", error: "t3 did not answer within 15 s" };
    this.sent.push({ thread, message });
    return { kind: "sent" };
  }
}
