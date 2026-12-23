import type { ProjectRow } from "../store";
import { authorGuide, guidance } from "../reading";
import { createHash, randomBytes } from "node:crypto";
import { checkChoice, confirmPlan, generationMessage, type Plan } from "../planning";
import {
  type PlannedReview,
  fail,
  reason,
  ok,
  type NewReviewInput,
  type NewReviewResult,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type StartResult,
  type ThreadId,
  type ThreadMode,
  type ThreadN,
  type ThreadScope,
} from "../types";
import type { ReviewSessions } from "../bridge/registry";
import { agentSetup, comparisonKey, retryProblem } from "../bridge/choices";
import { agentOptionsShape } from "../bridge/session";
import { SETTLED_REFUSAL } from "../conversation";
import { formatThreadMessage, threadBranch, threadTitle } from "../machines";
import type { Rounds } from "../rounds";
import type { ReviewsOptions, ReviewContext } from "./context";
import { scopeOf, type ReviewReadings } from "./readings";
import { newReviewId, type ReviewProjects } from "./projects";
import type { ReviewSettings } from "./settings";

/** How the service names one thread's start among those in flight. */
const startKey = (review: ReviewId, n: ThreadN): string => `${review}\0${n}`;

type Host = {
  readonly settings: Pick<ReviewSettings, "agent" | "agentDefaults" | "current">;
  readonly projects: Pick<ReviewProjects, "prepare" | "writerAccess">;
  readonly rounds: Pick<Rounds, "coordination">;
  readonly sessions: Pick<ReviewSessions, "list" | "start">;
  readonly command: Pick<ReviewsOptions, "cli" | "agentHome">;
};

/** Creates reviews, manages writer starts and model changes, and closes or reopens review threads. */
export class ReviewWriters {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;
  /** The thread starts in flight, each as `startKey` names it. `#launch` alone adds one, and takes it out when the start is over. */
  readonly #starting = new Set<string>();

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  changeAgent(id: ReviewId, change: import("../types").AgentChange): Promise<Result<null>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<null>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);

      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const choice = agentOptionsShape.safeParse(change.agent);
      if (!choice.success) return fail("invalid_action", "Check the provider, model and effort.");
      if (choice.data.access === "read-only" || (choice.data.access === "write" && this.#ctx.store.records.get(id, "settings", "ownership") === "peer"))
        return fail("invalid_action", "Choose Ask first for the review writer.");
      const live = await this.#reads.liveOf(review, project, true);
      const agent = this.#host.settings.agent(id);
      const setup = agentSetup(this.#ctx.store, id, live.git, agent.ok ? agent.data : null, this.#host.sessions.list(id), this.#host.rounds.coordination(id));
      if (setup.blocked) return fail("invalid_action", setup.blocked);
      if (setup.token !== change.token) return fail("invalid_action", "The comparison or writer settings changed. Reopen the settings to see what changed.");
      const retry = change.retry && setup.retry ? this.#ctx.store.thread(id, setup.retry.thread) : null;
      if (change.retry && (!retry || setup.retry?.blocked)) return fail("invalid_action", setup.retry?.blocked ?? "This writer can no longer be retried.");
      if (retry && live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
      const queued = this.#ctx.store.transaction(() => {
        this.#ctx.store.records.set(id, "settings", "agent", { access: "ask", ...choice.data });
        this.#ctx.store.records.set(id,"settings","inheritedWrite",null);
        this.#ctx.store.records.set(id, "settings", "agentVersion", randomBytes(16).toString("hex"));
        if (!retry || live.git.kind !== "ok") return null;
        this.#ctx.store.updateThread(id, retry.n, { state: "closed", closedAt: this.#ctx.at() });
        return this.#queueWriter(review, live.git.tipSha, retry.message ?? "", retry.mode);
      });
      if (queued !== null) this.#launch(id, queued);
      this.#ctx.changed(id);
      return ok(null);
    });
  }

  /** `review new`: an empty review. Use handoff for an independent writer. */
  async newReview(input: { title: string; base: string; tip: string; thread: ThreadId | null; path: string }): Promise<Result<NewReviewResult>> {
    if ((input.thread !== null)) {
      return fail("invalid_action", "Use review handoff to start an independent writer. External thread ids cannot be attached to private reviews.");
    }
    const prepared = await this.#host.projects.prepare(input, true);
    if (!prepared.ok) return prepared;
    const review: ReviewSummary = { id: newReviewId(), projectId: prepared.data.project.id, title: prepared.data.title, base: input.base, tip: input.tip, createdAt: this.#ctx.at(), settledAt: null };
    this.#ctx.store.insertReview(review);
    this.#ctx.changed(review.id);
    return ok({ review, thread: null });
  }

  async createPlan(request: PlannedReview): Promise<Result<{ readonly review: ReviewId }>> {

    if (request.agent?.access === "read-only") return fail("invalid_action", "The writer needs permission to save the review. Choose Ask first.");
    if (request.ownership === "peer" && request.agent?.access === "write")
      return fail("invalid_action", "Use Ask first when reviewing a teammate’s work.");
    if (request.regeneratedFrom && (request.ownership !== "peer" || request.input.url !== undefined || !request.input.base || !request.input.tip))
      return fail("invalid_action", "Confirm both local revisions and use private feedback for a v1 review.");
    const checked = await confirmPlan(request.input, request.token);
    if (!checked.ok) return checked;
    const plan = checked.data;
    const choice = checkChoice(plan, request.choice);
    if (!choice.ok) return choice;
    const instructions = generationMessage(plan, choice.data);
    return this.createReview({
      path: plan.project.path, title: request.title, base: plan.base.ref, tip: plan.tip.ref, instructions,
    }, { plan, ownership: request.ownership, agent: request.agent, autoApprove: request.autoApprove, regeneratedFrom: request.regeneratedFrom });
  }

  /** The New review dialog: an empty review and the session that writes it. */
  async createReview(input: NewReviewInput, settings?: Pick<PlannedReview, "agent" | "ownership" | "regeneratedFrom" | "autoApprove"> & { plan: Plan }): Promise<Result<{ readonly review: ReviewId }>> {
    const prepared = await this.#host.projects.prepare(input, true);
    if (!prepared.ok) return prepared;
    const { project, title } = prepared.data;
    const review: ReviewSummary = { id: newReviewId(), projectId: project.id, title, base: input.base, tip: input.tip, createdAt: this.#ctx.at(), settledAt: null };
    const live = await this.#reads.readLive(review, project, settings?.plan.checkout.path);
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    const plan = settings?.plan;
    if (plan && (plan.base.sha !== live.git.baseSha || plan.tip.sha !== live.git.tipSha || plan.mergeBase !== live.git.mergeBase))
      return fail("invalid_action", "The comparison changed while starting. Refresh the preview and check it again.");
    const agent = settings?.agent ? ok(settings.agent) : this.#host.settings.agentDefaults();
    if (!agent.ok) return agent;
    // Handoffs cannot supply access. Only the local project setting or the reviewer's own choice can.
    const local = !settings || (settings.ownership === "mine" && settings.plan.source.kind === "local");
    const projectAccess = local ? this.#host.projects.writerAccess(project) : "ask";
    const access = settings?.agent?.access ?? (projectAccess === "write" ? "write" : "ask");
    if (settings?.autoApprove && (!local || access !== "ask"))
      return fail("invalid_action", "Auto approval requires a local review of your own changes with a supervised writer.");
    if (settings?.autoApprove === "default" && projectAccess !== "auto")
      return fail("invalid_action", "The project’s writer permissions changed. Reopen the review to check them.");
    const checkout = live.tipCheckout ?? live.pinnedCheckout?.path;
    const mode: ThreadMode = checkout ? "tip" : "worktree";
    const tipSha = live.git.tipSha;
    const queued = this.#ctx.store.transaction(() => {
      // Claim a v1 source in the same transaction as its replacement, before dispatch.
      const source = settings?.regeneratedFrom;
      const previous = source && this.#ctx.store.v1Resolutions().get(source)?.replacement;
      if (previous) return { review: previous, thread: null };
      this.#ctx.store.insertReview(review);
      if (source) this.#ctx.store.resolveV1(source, review.createdAt, review.id);
      this.#ctx.store.records.set(review.id, "settings", "agent", { ...agent.data, access });
      if(access==="write" && !settings?.agent?.access) this.#ctx.store.records.set(review.id,"settings","inheritedWrite",true);
      this.#ctx.store.records.set(review.id, "settings", "generationComparison", comparisonKey(live.git));
      if (settings) {
        this.#ctx.store.records.set(review.id, "settings", "ownership", settings.ownership);
        this.#ctx.store.records.set(review.id, "settings", "plan", {
          ...(source && { instructionsHash: createHash("sha256").update(input.instructions).digest("hex") }),
          token: settings.plan.token, checkout: settings.plan.checkout.path, source: settings.plan.source, base: settings.plan.base, tip: settings.plan.tip, mergeBase: settings.plan.mergeBase,
        });
      }
      return { review: review.id, thread: this.#queueWriter(review, tipSha, input.instructions, mode) };
    });
    if (queued.thread !== null) {
      this.#launch(queued.review, queued.thread, !!settings?.autoApprove);
      this.#ctx.changed(queued.review);
    }
    return ok({ review: queued.review });
  }

  // ---- threads ----

  /** Save the writer in the caller's transaction so startup recovery sees even an interrupted launch. */
  #queueWriter(review: ReviewSummary, tipSha: string, message: string, mode: ThreadMode): ThreadN {
    const scope: ThreadScope = { kind: "review", purpose: "generate" };
    const next = this.#ctx.store.nextThreadN(review.id);
    this.#ctx.store.insertThread({
      review: review.id,
      n: next,
      item: null,
      purpose: scope.purpose,
      threadId: null,
      title: threadTitle(scope, null, review.title),
      message: message.trim(),
      mode,
      branch: mode === "worktree" ? threadBranch(review.id, scope, next) : null,
      startSha: tipSha,
      state: "starting",
      settles: false,
      createdAt: this.#ctx.at(),
    });
    return next;
  }

  #launch(id: ReviewId, n: ThreadN, autoApprove = false): void {
    const key = startKey(id, n);
    this.#starting.add(key);
    const run = this.#startSession(id, n, autoApprove).catch((e: unknown) => {
      // Only a start T3 never answered for has failed. A thread T3 answered for keeps its id. One the user closed, or a settle
      // did, stays closed, and keeps the reason so that reopening it shows why it has no thread.
      const thread = this.#ctx.closed ? null : this.#ctx.store.thread(id, n);
      if (thread === null || thread.threadId !== null || thread.error !== null) return;
      if (thread.state !== "starting" && thread.state !== "closed") return;
      const error = reason(e);
      this.#ctx.store.updateThread(id, n, thread.state === "starting" ? { state: "start_failed", error } : { error });
      this.#ctx.changed(id);
    });
    this.#ctx.track(run.finally(() => this.#starting.delete(key)));
  }

  async #startSession(id: ReviewId, n: ThreadN, autoApprove: boolean): Promise<void> {
    const found = this.#ctx.found(id);
    const row = this.#ctx.store.thread(id, n);
    if (found === null || row === null) return;
    const { review, project } = found;
    const threadEpoch = this.#ctx.store.threadEpoch(id, n);
    const input = {
      title: row.title,
      message: formatThreadMessage({ review: id, thread: n, scope: scopeOf(row), message: row.message ?? "", cli: this.#host.command.cli ?? null, home: this.#host.command.agentHome ?? null }),
      worktree: row.mode === "worktree" && row.branch !== null ? { base: review.tip, branch: row.branch } : null,
    };
    let result: StartResult;
    {
      // A linked checkout can have its dependencies and dev server ready. Re-check the branch at dispatch.
      const pinned = row.purpose === "generate" && row.mode === "tip" ? await this.#reads.pinnedCheckout(review, project) : undefined;
      const cwd = row.mode === "tip" ? pinned?.path ?? await this.#ctx.git.checkoutOf(project.repoPath, review.tip) : project.repoPath;
      const plan = row.purpose === "generate" ? this.#ctx.store.records.get(id, "settings", "plan") : null;
      const pinnedComparison = row.purpose === "generate" && this.#ctx.store.records.get(id, "settings", "generationComparison");
      const compared = plan || pinnedComparison ? await this.#ctx.git.state(project.repoPath, review.base, review.tip) : null;
      result = this.#ctx.closed || !this.#ctx.store.review(id) || (pinnedComparison && (!compared || comparisonKey(compared) !== pinnedComparison)) || (plan && (compared?.kind !== "ok" || compared.baseSha !== plan.base.sha || compared.tipSha !== plan.tip.sha || compared.mergeBase !== plan.mergeBase))
        ? { kind: "failed", error: "The comparison changed before the writer started. Check a fresh preview." }
        : cwd === null
        ? { kind: "failed", error: "The review branch is no longer checked out. Restore its checkout and retry." }
        : await this.#host.sessions.start(id, { ...input, cwd, autoApprove,
          message: row.purpose === "generate" ? [input.message, authorGuide, guidance(this.#host.settings.current().settings, String(project.id))].filter(Boolean).join("\n\n") : input.message,
          source: { role: row.purpose === "generate" ? "writer" : "other" }, threadEpoch });
    }
    if (this.#ctx.closed) return;
    // The user may have closed it while T3 was answering; a closed thread stays closed, and keeps what T3 said.
    const closed = (): boolean => this.#ctx.store.thread(id, n)?.state === "closed";
    if (result.kind === "failed") {
      this.#ctx.store.updateThread(id, n, { ...(closed() ? {} : { state: "start_failed" as const }), error: result.error });
      this.#ctx.changed(id);
      return;
    }
    // The id T3 gave is stored before git or T3 is asked anything more, so an app that quits while one of them answers
    // still knows the thread started, and offers no second start of it.
    this.#ctx.store.transaction(() => {
      this.#ctx.store.updateThread(id, n, { threadId: result.thread, ...(closed() ? {} : { state: "started" as const }), error: null, activeAt: this.#ctx.at() });
      // A thread that writes the review becomes its author once T3 started it, closed or not, so a review's rounds go to
      // the newest one.
      if (row.purpose === "generate" && row.item === null) this.#ctx.store.setAuthor(id, n);
    });
    // A worktree start made a branch, which the last reading of the repo doesn't have.
    this.#reads.invalidate(id);
    this.#ctx.changed(id);
    // The user may have settled the review while T3 was answering, or deleted it. Git is asked nothing about a review that
    // is frozen or gone, and the commit recorded at the asking stands.
    if (input.worktree !== null && this.#ctx.store.review(id)?.settledAt === null) {
      // The commit T3 cut the branch from. The tip may have moved since the start was asked for, and the agent may have
      // committed since the cut, and a branch measured from either would read wrong: merged with nothing in it, or empty
      // once its work is in the tip. When git doesn't have the branch yet, the commit recorded at the asking stands.
      const cut = await this.#ctx.git.branchStart(project.repoPath, input.worktree.branch);
      if (this.#ctx.closed) return;
      if (cut !== null) {
        this.#ctx.store.updateThread(id, n, { startSha: cut });
        this.#ctx.changed(id);
      }
    }
  }

  async retryStart(review: ReviewSummary, project: ProjectRow, thread: ThreadN): Promise<Result<null>> {
    const { id } = review;
    const row = this.#ctx.store.thread(id, thread);
    if (row === null) return fail("not_found", `review ${id} has no thread ${thread}`);
    if (row.purpose !== "generate" || row.item !== null) return fail("invalid_action", "Only a review writer can be restarted.");
    if (row.state !== "start_failed") return fail("invalid_action", "Only a thread that failed to start can be started again.");
    const live = await this.#reads.liveOf(review, project, true);
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    const conflict = retryProblem(this.#ctx.store, id, row, live.git);
    if (conflict) return fail("invalid_action", conflict);
    if (this.#ctx.store.items(id).length) return fail("invalid_action", "The review already has items. Continue from the overview.");
    // A legacy retry was checked against its original tip above. Pin the
    // complete comparison before launching so the new run can publish.
    const git = live.git;
    this.#ctx.store.transaction(() => {
      this.#ctx.store.records.set(id, "settings", "generationComparison", comparisonKey(git));
      this.#ctx.store.updateThread(id, row.n, { state: "starting", error: null, startSha: git.tipSha, activeAt: this.#ctx.at() });
    });
    this.#launch(id, row.n);
    this.#ctx.changed(id);
    return ok(null);
  }

  closeThread(id: ReviewId, thread: ThreadN): Result<null> {
    const row = this.#ctx.store.thread(id, thread);
    if (row === null) return fail("not_found", `review ${id} has no thread ${thread}`);
    if (row.state !== "closed") this.#ctx.store.transaction(() => {
      this.#ctx.store.updateThread(id, row.n, { state: "closed", closedAt: this.#ctx.at() });
    });
    this.#ctx.changed(id);
    return ok(null);
  }

  reopenThread(id: ReviewId, thread: ThreadN): Result<null> {
    const row = this.#ctx.store.thread(id, thread);
    if (row === null) return fail("not_found", `review ${id} has no thread ${thread}`);
    // Removing an item closes its threads for good, and only a page that is out of date still offers one for reopening.
    if (row.item !== null && this.#ctx.store.item(id, row.item) === null) return fail("invalid_action", `Thread ${row.n}'s item was removed, so it can't be reopened.`);
    // It goes back to what it was. That is started when T3 has a thread for it, starting while its start still waits
    // on T3, and otherwise a start that failed. A start in flight must not read as failed, since Retry would then
    // ask T3 for a second thread.
    const was = row.threadId !== null ? "started" : this.#starting.has(startKey(id, row.n)) ? "starting" : "start_failed";
    if (row.state === "closed") this.#ctx.store.updateThread(id, row.n, { state: was, closedAt: null });
    this.#ctx.changed(id);
    return ok(null);
  }
}
