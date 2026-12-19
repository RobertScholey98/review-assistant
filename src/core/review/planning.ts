import { guidance, advicePrompt, type Advice, type AdviceResult } from "../reading";
import { randomBytes } from "node:crypto";
import type { ReviewSessions } from "../bridge/registry";
import { emptyFolder } from "../adaptation/runs";
import type { SourceCache } from "../learning/source";
import { pendingToken, PLAN_LIMIT, sendAloneRefusal } from "../coordination/delivery";
import { parseRouting, routingPrompt, type PlanningInput, type SendBatch } from "../coordination/orchestrator";
import { textAgent } from "../verification/drafts";
import type { Rounds } from "../rounds";
import type { ProjectRow } from "../store";
import {
  fail,
  reason,
  ok,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type ReviewView,
  type PlanningState,
  type ThreadId,
} from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import type { ReviewSettings } from "./settings";

type PendingPlan = {
  action: SendBatch;
  input: PlanningInput;
  agent: PlanningState["agent"];
  writer: string;
  started: number;
  thread?: ThreadId;
  reading?: boolean;
};

type Host = {
  readonly settings: Pick<ReviewSettings, "agent" | "current" | "orchestrator" | "providerModel" | "textAgent">;
  readonly source: Pick<SourceCache, "prepare">;
  readonly rounds: Pick<Rounds, "act" | "planningInput">;
  readonly sessions: Pick<ReviewSessions, "poll" | "result" | "start">;
  readonly view: (id: ReviewId) => Promise<Result<ReviewView>>;
};

/** Plans batches of change requests and owns the temporary folder for advice. */
export class ChangePlanning {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;
  readonly #planning = new Map<ReviewId, PendingPlan>();
  #feedbackFolder?: ReturnType<typeof emptyFolder>;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  planningState(id: ReviewId): PlanningState | null {
    const state = this.#ctx.store.local<PlanningState>(id, "orchestration", "batch");
    if (state?.state === "planning" && !this.#planning.has(id))
      return { ...state, state: "failed", problem: "Planning was interrupted. Check the pending requests and send again." };
    return state;
  }

  // Keep requests pending while the model runs. Only re-enter the review queue
  // to commit a validated plan against the exact work the user sent.
  async planBatch(review: ReviewSummary, project: ProjectRow, action: SendBatch): Promise<Result<null>> {
    const { id } = review;
    if (this.#planning.has(id)) return fail("invalid_action", "The review orchestrator is already planning these requests.");
    if ((action.plan?.trim().length ?? 0) > PLAN_LIMIT) return fail("invalid_action", "Shorten the plan before sending.");
    const live = await this.#reads.liveOf(review, project, true);
    if (this.#ctx.closed) return fail("unavailable", "Review Assistant is closing.");
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    if (!live.tipCheckout) return fail("invalid_action", "Check out the reviewed branch before sending changes.");
    const chains = this.#ctx.store.reviewChains(id);
    const batchToken = pendingToken(id, live, chains);
    if (action.batchToken !== undefined && action.batchToken !== batchToken)
      return fail("invalid_action", "The pending requests changed. Review the batch before sending.");
    const refusal = action.only && sendAloneRefusal(chains, action.only);
    if (refusal) return fail("invalid_action", refusal);
    const input = this.#host.rounds.planningInput(id, action.only);
    if (!input?.requests.length) return fail("invalid_action", "There are no pending requests to plan.");
    const writer = this.#host.settings.agent(id);
    if (!writer.ok) return writer;
    const agent = this.#host.settings.orchestrator(id);
    if (!agent.ok) return agent;
    const message = routingPrompt(review.title, input, action.plan);
    if (message.length > 160000) return fail("invalid_action", "Too much open work for one plan. Reduce the pending requests and try again.");
    const job: PendingPlan = { action: { ...action, batchToken }, input, agent: agent.data, writer: JSON.stringify(writer.data), started: Date.now() };
    this.#ctx.store.setLocal(id, "orchestration", "batch", { state: "planning", agent: job.agent, batch: job.action });
    this.#planning.set(id, job);
    this.#ctx.changed(id);
    this.#ctx.track(this.#startPlan(id, job, message).catch(e => this.#endPlan(id, job, reason(e))));
    return ok(null);
  }

  async #startPlan(id: ReviewId, job: PendingPlan, message: string): Promise<void> {
    const folder = await (this.#feedbackFolder ??= emptyFolder());
    if (this.#ctx.closed || this.#planning.get(id) !== job) return;
    if (this.#ctx.store.review(id)?.settledAt !== null)
      return this.#endPlan(id, job, "This review is no longer open for changes.");
    const result = await this.#host.sessions.start(id, {
      agent: job.agent, source: { role: "planner" }, title: "Plan change requests",
      cwd: folder.path, message, worktree: null,
    });
    if (result.kind === "failed") return this.#endPlan(id, job, result.error);
    job.thread = result.thread;
    await this.#host.sessions.poll();
    await this.#readPlan(id, job);
  }

  #endPlan(id: ReviewId, job: PendingPlan, problem?: string): void {
    if (this.#ctx.closed || this.#planning.get(id) !== job) return;
    this.#planning.delete(id);
    if (!this.#ctx.store.review(id)) return;
    const state: PlanningState | null = problem === undefined ? null :
      { state: "failed", agent: job.agent, batch: job.action, problem: problem.slice(0, 600) || "No plan was returned." };
    this.#ctx.store.setLocal(id, "orchestration", "batch", state);
    this.#ctx.changed(id);
  }

  async #readPlan(id: ReviewId, job: PendingPlan): Promise<void> {
    if (this.#ctx.closed || this.#planning.get(id) !== job) return;
    if (Date.now() - job.started > 300000 && !job.reading)
      return this.#endPlan(id, job, "Planning timed out. Your requests are still pending.");
    if (!job.thread || job.reading) return;
    job.reading = true;
    try {
      const result = await this.#host.sessions.result(id, job.thread);
      if (!result) return;
      if (result.kind === "failed") return this.#endPlan(id, job, result.error);
      const routing = parseRouting(result.text, job.input, id);
      if (!routing) return this.#endPlan(id, job, job.input.writers.length > 1
        ? "The plan needs one allowed writer per group and each request exactly once. Check the batch and retry."
        : "The plan did not account for the exact requests. Check the batch and retry.");
      await this.#ctx.inTurn(id, async () => {
        if (this.#ctx.closed || this.#planning.get(id) !== job) return;
        const found = this.#ctx.found(id);
        if (!found || found.review.settledAt || this.#ctx.store.local(id, "settings", "ownership") === "peer")
          return this.#endPlan(id, job, "This review is no longer open for changes.");
        const writer = this.#host.settings.agent(id);
        if (!writer.ok || JSON.stringify(writer.data) !== job.writer)
          return this.#endPlan(id, job, "The writer changed. Check the requests and send again.");
        const sent = await this.#host.rounds.act(found.review, found.project, job.action, routing);
        this.#endPlan(id, job, sent.ok ? undefined : sent.error.message);
      });
    } catch (e) {
      this.#endPlan(id, job, reason(e));
    } finally {
      job.reading = false;
    }
  }

  async advice(id: ReviewId, job: Advice | { key: string }): Promise<Result<AdviceResult>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    if (found.review.settledAt) return fail("invalid_action", "This review is not active in the private runtime.");
    if ("key" in job) {
      const row = this.#ctx.store.local<{thread:ThreadId; model:string}>(id, "advice", job.key);
      if (!row) return fail("not_found", "No such suggestion in this review.");
      const answer = await this.#host.sessions.result(id, row.thread);
      if (answer?.kind === "failed") return fail("unavailable", answer.error);
      return ok({key:job.key, model:row.model, text:answer?.text.slice(0, 6000)});
    }
    const {review, project} = found;
    const live = await this.#reads.liveOf(review, project, true);
    if (live.git.kind !== "ok") return fail("git_unavailable", "Check the current comparison before asking.");
    let context: unknown;
    let wanted: string[] = [];
    let agent = this.#host.settings.textAgent(id);
    let title = "Suggest writing preferences";
    if (job.kind === "plan") {
      const v = await this.#host.view(id);
      if (!v.ok) return v;
      if (v.data.ownership === "peer" || !v.data.rounds.open.length || job.batch !== v.data.batchToken)
        return fail("invalid_action", "The pending changes have moved. Check the batch again.");
      const requests = [...v.data.chains,...v.data.itemChains].flatMap(c => c.entries.flatMap(e => e.kind === "request" && e.round === null
        ? [{chain:c.n, anchor:c.anchor, text:e.text}] : []));
      if (JSON.stringify(requests).length > 48000) return fail("invalid_action", "Too much text for one plan. Send a smaller batch.");
      for (const r of v.data.rounds.open) if (r.item) wanted.push(...(this.#reads.itemContent(id,r.item.id)?.files ?? []));
      context = {review: review.title, requests, files:[...new Set(wanted)].slice(0,100)};
      title = "Plan requested changes";
      const configured = this.#host.settings.orchestrator(id);
      if (!configured.ok) return configured;
      agent = configured.data;
    } else if (job.kind === "feedback") {
      const item = this.#reads.itemContent(id, job.item);
      if (!item) return fail("not_found", "This item was removed.");
      context = {title:item.title, summary:item.summary, passage:job.text};
    } else {
      const current = this.#host.settings.agent(id);
      const provider = job.provider ?? (current.ok && current.data.provider === "codex" ? "claudeAgent" : "codex");
      agent = textAgent(this.#host.settings.providerModel(this.#host.settings.current().settings, provider, job.model, job.effort));
      title = "Independent second opinion";
      context = {question:job.text, file:job.file};
      if (job.file) wanted = [job.file];
    }
    let cwd: string;
    if (job.kind === "feedback") {
      // The small model only needs the selected words and their immediate context.
      const folder = await (this.#feedbackFolder ??= emptyFolder()).catch(() => null);
      if (!folder) return fail("unavailable", "Couldn’t prepare a private folder for the suggestion.");
      cwd = folder.path;
    } else {
      const snapshot = await this.#host.source.prepare({ repo: project.repoPath, base: live.git.mergeBase, tip: live.git.tipSha, wanted, earlier: [] });
      if (!snapshot.ok) return snapshot;
      cwd = snapshot.data.cwd;
    }
    if (this.#ctx.closed || this.#ctx.store.review(id)?.settledAt !== null) return fail("invalid_action","This review is no longer open.");
    const started = await this.#host.sessions.start(id, {
      agent, source: { role: "suggest" }, cwd, worktree: null, title,
      message:advicePrompt(job, context, job.kind === "plan" ? guidance(this.#host.settings.current().settings, project.id) : ""),
    });
    if (started.kind === "failed") return fail("unavailable", started.error);
    const key = randomBytes(16).toString("hex");
    this.#ctx.store.setLocal(id, "advice", key, {thread:started.thread,model:agent.model});
    return ok({key,model:agent.model});
  }

  async poll(): Promise<void> {
    await Promise.all(Array.from(this.#planning, ([id, job]) => this.#readPlan(id, job)));
  }

  close() {
    return this.#feedbackFolder?.then(folder => folder.remove()).catch(() => {});
  }
}
