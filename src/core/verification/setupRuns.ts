/**
 * The runs that suggest a project's setup. Each is one read-only run in a checkout, which belongs to no review and may
 * come before its project is saved, so nothing of it is stored: the window asks for the answer by the run's key, and an
 * answer nobody waits for is forgotten. The thread stays in the private runtime, where no review lists it.
 */
import type { AgentRuntime } from "../agentRuntime";
import { randomBytes } from "node:crypto";
import { safeText } from "../bridge/session";
import { neverSent } from "../coordination/types";
import { fail, ok, reason, type AgentChoice, type Result, type StartResult, type ThreadId } from "../types";
import { parseSetup, plainReason, suggestMessage, type SetupFacts, type SetupRun } from "./suggest";

/** How long a run may take. A runtime that stopped answering reads as a run still under way, which must end some time. */
const LIMIT_MS = 5 * 60_000;
/** How long closing the app waits for its runs to stop. The runtime would carry on with one it was cut off from. */
const CLOSE_MS = 3000;

type Job = {
  readonly key: string;
  readonly folder: string;
  readonly agent: AgentChoice;
  readonly began: number;
  state: SetupRun["state"];
  session: { readonly thread: ThreadId; readonly run: string } | null;
  reading: Promise<void> | null;
};
export type SetupRunsHost = {
  readonly bridge: AgentRuntime;
  readonly closed: () => boolean;
  /** Keeps work where the service can wait for it. It never rejects. */
  readonly track: (work: Promise<void>) => void;
  readonly now: () => number;
};

export class SetupRuns {
  readonly #host: SetupRunsHost;
  /** The last run of each checkout, by its folder. */
  readonly #jobs = new Map<string, Job>();
  /**
   * When the last run began that failed here while it may be at work in the runtime, with nothing here to stop it: its
   * start didn't say whether the runtime took it or named no run, or the runtime may start its failed run again.
   */
  #unsure: number | null = null;

  constructor(host: SetupRunsHost) {
    this.#host = host;
  }

  /** Starts a run in `folder`, or answers with the one at work there. The run itself starts after the answer. */
  start(folder: string, agent: AgentChoice, facts: () => SetupFacts): SetupRun {
    const before = this.#jobs.get(folder);
    if (before) this.#expire(before);
    if (before?.state.kind === "working") return this.#view(before);
    const job: Job = { key: randomBytes(16).toString("hex"), folder, agent: { ...agent, access: "read-only" }, began: this.#host.now(), state: { kind: "working" }, session: null, reading: null };
    this.#jobs.set(folder, job);
    this.#host.track(this.#launch(job, facts).catch((e: unknown) => this.#failed(job, reason(e))));
    return this.#view(job);
  }

  async read(key: string): Promise<Result<SetupRun>> {
    const job = this.#find(key);
    if (!job) return fail("not_found", "This suggestion is no longer there. Ask for another one.");
    if (job.state.kind === "working" && job.session) {
      job.reading ??= this.#collect(job, job.session).finally(() => { job.reading = null; });
      await job.reading;
    }
    this.#expire(job);
    return ok(this.#view(job));
  }

  /** Forgets a run and stops it. One that is over, or that nobody knows, needs nothing. */
  cancel(key: string): void {
    const job = this.#find(key);
    if (!job) return;
    this.#jobs.delete(job.folder);
    if (job.state.kind === "working" && job.session) this.#host.track(this.#stop(job.session));
  }

  /**
   * Whether a run is still at work, or may be. One that failed here while the runtime may still run it counts until its
   * limit as well: its start didn't say whether it got through or named no run, or its run failed and the runtime may
   * start that again. One past its limit is over, though nothing has asked for its answer since to say so. One the app
   * has asked to stop doesn't count, whatever the runtime said to that: nobody waits for its answer, so closing the app
   * only ends what was to end.
   */
  active(): boolean {
    const now = this.#host.now();
    if (this.#unsure !== null && now - this.#unsure <= LIMIT_MS) return true;
    return [...this.#jobs.values()].some(job => job.state.kind === "working" && now - job.began <= LIMIT_MS);
  }

  async close(): Promise<void> {
    const working = [...this.#jobs.values()].flatMap(job => job.state.kind === "working" && job.session ? [job.session] : []);
    this.#jobs.clear();
    if (!working.length) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(working.map(session => this.#stop(session))), new Promise(done => { timer = setTimeout(done, CLOSE_MS); })]);
    clearTimeout(timer);
  }

  #find(key: string): Job | undefined {
    return [...this.#jobs.values()].find(job => job.key === key);
  }

  #view({ key, agent: { provider, model, effort }, state }: Job): SetupRun {
    return { key, agent: { provider, model, effort }, state };
  }

  /** Whether the run is still the one its checkout waits for. */
  #awaited(job: Job): boolean {
    return !this.#host.closed() && job.state.kind === "working" && this.#jobs.get(job.folder) === job;
  }

  async #launch(job: Job, facts: () => SetupFacts): Promise<void> {
    const message = suggestMessage(facts());
    // A start that breaks off may have got through as well as one that answers with a failure.
    const started = await this.#host.bridge.start({ agent: job.agent, cwd: job.folder, worktree: null, title: "Suggest project setup", message })
      .catch((e: unknown): StartResult => ({ kind: "failed", error: reason(e) }));
    if (started.kind === "failed") {
      if (!neverSent(started.error)) this.#mayGoOn(job);
      return this.#failed(job, started.error);
    }
    const session = started.run ? { thread: started.thread, run: started.run } : null;
    // A run with no name can't be asked for its answer, and can't be stopped either.
    if (!session) this.#mayGoOn(job);
    if (!this.#awaited(job)) return session ? this.#stop(session) : undefined;
    if (!session) return this.#failed(job, "the runtime didn't name its run.");
    job.session = session;
  }

  /** The job fails here while its run may be at work in the runtime. Kept apart from the job, which the next run in its folder replaces. */
  #mayGoOn(job: Job): void {
    this.#unsure = Math.max(this.#unsure ?? 0, job.began);
  }

  async #collect(job: Job, { thread, run }: NonNullable<Job["session"]>): Promise<void> {
    const { bridge } = this.#host;
    const answer = await bridge.answer(thread, run).catch(() => null);
    if (!this.#awaited(job)) return;
    if (answer?.ok === false && answer.error.code !== "unavailable") return this.#failed(job, answer.error.message);
    if (answer?.ok && answer.data) {
      if (answer.data.kind === "failed") {
        if (answer.data.mayResume) this.#mayGoOn(job);
        return this.#failed(job, answer.data.error);
      }
      const parsed = parseSetup(answer.data.text);
      job.state = parsed.ok ? { kind: "ready", suggestion: parsed.data } : { kind: "failed", error: parsed.error.message };
      return;
    }
    // A question of the model's own would wait for ever, since no page shows one.
    const read = await bridge.status(thread).catch(() => null);
    if (this.#awaited(job) && read?.kind === "ok" && read.status.pending > 0) this.#give(job, "The model asked a question instead of suggesting a setup.");
  }

  #expire(job: Job): void {
    if (job.state.kind === "working" && this.#host.now() - job.began > LIMIT_MS) this.#give(job, "The model took longer than five minutes, so the suggestion was stopped.");
  }

  /** Ends a run that is still at work. */
  #give(job: Job, error: string): void {
    job.state = { kind: "failed", error };
    if (job.session) this.#host.track(this.#stop(job.session));
  }

  #failed(job: Job, error: string): void {
    if (job.state.kind === "working") job.state = { kind: "failed", error: "No setup was suggested: " + plainReason(safeText(error)) };
  }

  async #stop({ thread, run }: NonNullable<Job["session"]>): Promise<void> {
    await this.#host.bridge.control(thread, { action: "interrupt", run }).catch(() => undefined);
  }
}
