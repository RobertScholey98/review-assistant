import { reviewRequests } from "./requests";
import { decisionState, verificationTarget } from "./readiness";
import type { ReviewViews } from "./views";
import type { ReviewSessions } from "../bridge/registry";
import { digest } from "../decisions/ranges";
import { draftMessage, localDraft, parseDraft } from "../verification/drafts";
import {
  type DraftSuggestion,
  type Completion,
  type Verification,
  type VerificationAction,
  type VerificationView,
} from "../verification";
import { SETTLED_REFUSAL } from "../conversation";
import {
  fail,
  ok,
  reason,
  type FileView,
  type Result,
  type ReviewId,
  type ThreadId,
} from "../types";
import type { ReviewReadings } from "./readings";
import type { ReviewContext } from "./context";
import type { ReviewSettings } from "./settings";
import type { Origin } from "../sync/client";
import { unread } from "../sync/operations";
import { stale } from "../sync/stale";

export type ShareAttempt = { token: string; thread: ThreadId; model: string; effort?: string; result?: DraftSuggestion };

type Host = {
  readonly settings: Pick<ReviewSettings, "textAgent">;
  readonly sessions: Pick<ReviewSessions, "key" | "result" | "start">;
  readonly verification: Pick<Verification, "act" | "hasRuns" | "since" | "view">;
  readonly views: Pick<ReviewViews, "view" | "readView">;
  readonly forgetApproval: (id: ReviewId) => void;
};

/** Checks readiness, drafts the handoff and records the completion decision. */
export class ReviewCompletion {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  /**
   * With no action it reads the review's checks and writes nothing. With one it does the action first. The action is
   * the write, and it is made once the command is accepted, whatever the reading after it does.
   */
  async verify(id: ReviewId, action?: VerificationAction, origin?: Origin): Promise<Result<Completion>> {
    if (!action) return this.#completion(id);
    return this.#ctx.inTurn(id, async (): Promise<Result<Completion>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;
      // A run that was started is answered as made before anything that can have changed since is checked: whether the
      // review is settled, where the checkout stands, what the command is now. Those hold a new run only.
      const ran = this.#ranSince(id, action);
      if (ran !== null && !ran.ok) return ran;
      if (ran === null) {
        if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
        const live = await this.#reads.liveOf(review, project, true);
        if ((!(live.tipCheckout || live.pinnedCheckout) || live.git.kind !== "ok") && action.kind !== "stop_service" && action.kind !== "stop_tests")
          return fail("invalid_action", "Check out the reviewed branch or exact commit before running a command.");
        const result = await this.#host.verification.act(verificationTarget(review, live, project), action);
        if (!result.ok) return result;
      }
      // The command was accepted, so its row says so now, before any reading that can fail.
      if (origin) this.#ctx.store.operations.applied(origin);
      // A run answered as made started nothing, so nobody is told.
      if (ran === null) this.#ctx.changed(id);
      // A reading that fails must not answer as the command's failure, so the answer says it was done and how to see it.
      let answer: Result<Completion>;
      try {
        answer = await this.#completion(id);
      } catch (e) {
        answer = fail("internal", reason(e));
      }
      if (answer.ok) return answer;
      // The client is told only that it was done. Why the checks couldn't be read is for the server log.
      this.#ctx.log(`review ${id}: ${action.kind} was done, and the review's checks couldn't be read afterwards: ${answer.error.message}`);
      return unread();
    });
  }

  /**
   * The answer to a run of a test command that comes after the run it names as the last one its user saw, or null when
   * that run is still the last and this asks for a new one. Exactly one run of the command after that one is the run
   * this asks for, whoever started it, so it is answered as made and nothing runs. More than one is refused, since the
   * tests have moved further than one click. A request that names no run is not held to any, as the window's listener
   * allows.
   */
  #ranSince(id: ReviewId, action: VerificationAction): Result<null> | null {
    if (action.kind !== "run_tests" || action.previous === undefined) return null;
    const since = this.#host.verification.since(id, action.plan, action.previous);
    switch (since.kind) {
      case "next":
        return null;
      case "made":
        return ok(null);
      case "moved":
        return stale("tests_run", { revision: null, token: null, run: since.last }, "run");
      case "unknown":
        return fail("invalid_action", `This review has no such run of "${action.plan}". Read the checks again, then run the tests.`);
    }
  }

  #completion(id: ReviewId): Promise<Result<Completion>> {
    return this.#ctx.consistent(id, () => this.#readCompletion(id));
  }

  async #readCompletion(id: ReviewId): Promise<Result<Completion>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const live = await this.#reads.liveOf(review, project, true);
    const read = await this.#host.views.readView(id);
    if (!read.ok) return read;
    const view = read.data;
    const head = live.git.kind === "ok" ? live.git.tipSha : null;
    const verification: VerificationView | null = live.tipCheckout || live.pinnedCheckout || this.#host.verification.hasRuns(id)
      ? await this.#host.verification.view(verificationTarget(review, live, project)) : null;
    const { check, testHold, ownership, token } = decisionState(this.#ctx, this.#host.sessions, view, verification, live.git);
    const record = this.#ctx.store.records.get(id, "settings", "completed");
    const completedAt = record?.token === token ? record.at : null;
    // Older receipts only identify the decision by token. Don't guess their
    // owner or revision when the current checks no longer match.
    // A fresh passing run can leave us ready again with a new token.
    const history = record?.head && record.ownership === ownership && record.token !== token
      ? { earlierDecision: { at: record.at, head: record.head } } : {};
    const writtenFor = this.#ctx.store.records.get(id, "settings", "prComparison");
    const current = writtenFor === digest(view.git) && view.items.every(i => i.freshness === "current");
    const tested = verification?.tests.filter(t => t.required).map(t => t.plan) ?? [];
    const draft = token && head ? localDraft(view, head, tested, current) : null;
    const extras = token ? {
      textAgent: this.#host.settings.textAgent(id),
      suggestion: await this.#suggestion(id, token, ownership),
      outdatedDescription: ownership === "mine" && !!view.pr && !current,
    } : {};
    if (check.ready && (view.git.kind !== "ok" || live.git.kind !== "ok" || view.git.tipSha !== live.git.tipSha ||
        view.git.baseSha !== live.git.baseSha || !await this.#reads.stillCurrent(review, project, live))) {
      return fail("invalid_action", "The comparison moved while checking readiness. Check the latest version.");
    }
    // A writer for another review can start while we await Git or a draft.
    // It doesn't invalidate this review's own publication counter.
    if (token && verification?.checkout.kind === "ok" && this.#ctx.store.coordination.lease(verification.checkout.revision.folder))
      return fail("invalid_action", "The checkout became busy. Refresh checks to see the current work.");
    return ok({ readiness: check, verification, testHold, head, ownership, token, completedAt, draft, ...history, ...extras });
  }

  async #suggestion(id: ReviewId, token: string, owner: Completion["ownership"]): Promise<DraftSuggestion | undefined> {
    const row = this.#ctx.store.records.get(id, "settings", "share");
    if (!row || row.token !== token) return;
    if (row.result) return row.result;
    const answer = await this.#host.sessions.result(id, row.thread).catch(() => null);
    if (!answer) return { kind: "writing", model: row.model, effort: row.effort ?? "low" };
    const text = answer.kind === "text" && parseDraft(answer.text, owner);
    const result: DraftSuggestion = text ? { kind: "ready", model: row.model, text }
      : { kind: "failed", error: answer.kind === "failed" ? answer.error : "The writer didn’t return usable text. Your draft is unchanged." };
    if (!this.#ctx.closed && this.#ctx.store.records.get(id, "settings", "share")?.thread === row.thread)
      this.#ctx.store.records.set(id, "settings", "share", { ...row, result });
    return result;
  }

  /** Starts a suggestion only on request. No user draft, discussion or private reminder goes to the model. */
  suggestDraft(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<Completion>> => {
      const current = await this.#completion(id);
      if (!current.ok) return current;
      const { head, ownership, textAgent: agent, verification, suggestion } = current.data;
      if (!head || !agent || token !== current.data.token)
        return fail("invalid_action", "Check the current review before asking for a draft.");
      if (suggestion?.kind === "writing") return current;
      const read = await this.#host.views.view(id);
      if (!read.ok) return read;
      const v = read.data;
      const found = this.#ctx.found(id);
      if (!found || v.git.kind !== "ok" || v.git.tipSha !== head || !verification)
        return fail("invalid_action", "The review moved. Check the current version.");
      const { mergeBase } = v.git;
      const older = new Set(v.items.filter(i => i.freshness !== "current").map(i => i.id));
      const evidence: string[] = [];
      if (ownership === "mine") {
        // Prefer the edits that superseded review prose. Ask for committed changes, never the working copy.
        const priority = (f: FileView) => !f.items.length || f.items.some(item => older.has(item)) ? 0 : 1;
        const files = v.files.filter(f => !f.binary).sort((a, b) => priority(a) - priority(b)).slice(0, 8);
        for (const f of files) {
          const patch = await this.#ctx.git.diff(found.project.repoPath, mergeBase, head, f.path, f.from).catch(() => null);
          if (patch) evidence.push(patch.slice(0, 1200));
        }
      }
      const tests = verification.tests.filter(t => t.required).map(t => t.plan);
      const latest = await this.#completion(id);
      if (!latest.ok) return latest;
      if (latest.data.token !== token) return fail("invalid_action", "The review changed while preparing your draft.");
      const started = await this.#host.sessions.start(id, {
        source: { role: "summary" }, agent, worktree: null, cwd: verification.target.folder,
        title: ownership === "peer" ? "Suggest a reply" : "Suggest a pull request description",
        message: draftMessage(v, head, tests, evidence),
      });
      if (started.kind === "failed") return fail("unavailable", started.error);
      this.#ctx.store.records.set(id, "settings", "share", { thread: started.thread, token, model: agent.model, effort: agent.effort } satisfies ShareAttempt);
      this.#ctx.changed(id);
      return ok({ ...latest.data, suggestion: { kind: "writing", model: agent.model, effort: agent.effort } });
    });
  }

  async finish(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<Completion>> => {
      const before = reviewRequests(this.#ctx.store, id);
      const result = await this.#completion(id);
      if (!result.ok) return result;
      const state = result.data;
      if (!state.readiness.ready || !state.token || state.token !== token)
        return fail("invalid_action", state.readiness.blockers[0]?.message ?? "The review changed. Check the latest results before finishing.");
      const completedAt = state.completedAt ?? this.#ctx.at();
      const written = this.#ctx.store.transaction(() => {
        const current = reviewRequests(this.#ctx.store, id);
        const checkout = state.verification?.checkout;
        if (current.outstanding.length || current.version !== before.version ||
            (checkout?.kind === "ok" && this.#ctx.store.coordination.lease(checkout.revision.folder))) return false;
        this.#ctx.store.records.set(id, "settings", "completed", { token, at: completedAt, head: state.head, ownership: state.ownership });
        return true;
      });
      if (!written) return fail("invalid_action", "The review changed. Check outstanding work before finishing.");
      // Finishing records a new decision, even when the reviewer gets here
      // before the last approval's shortcut has disappeared in another window.
      this.#host.forgetApproval(id);
      this.#ctx.changed(id);
      const { earlierDecision: _previous, ...current } = state;
      return ok({ ...current, completedAt });
    });
  }
}
