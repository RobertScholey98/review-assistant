import type { ReviewViews } from "./views";
import type { ReviewSessions } from "../bridge/registry";
import { digest } from "../decisions/ranges";
import { draftMessage, localDraft, parseDraft } from "../verification/drafts";
import { checkoutHold, outstandingWork } from "../verification/work";
import {
  readiness,
  type DraftSuggestion,
  type Completion,
  type Verification,
  type VerificationAction,
  type VerificationTarget,
  type VerificationView,
} from "../verification";
import { SETTLED_REFUSAL } from "../conversation";
import type { ProjectRow } from "../store";
import {
  fail,
  ok,
  type FileView,
  type GitState,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type ReviewView,
  type ThreadId,
} from "../types";
import type { Live, ReviewReadings } from "./readings";
import type { ReviewContext } from "./context";
import type { ReviewSettings } from "./settings";

type ShareAttempt = { token: string; thread: ThreadId; model: string; effort?: string; result?: DraftSuggestion };
export type SavedDecision = { at: string; token: string; head?: string; ownership?: Completion["ownership"] };

export function verificationTarget(review: ReviewSummary, live: Live, project: ProjectRow): VerificationTarget {
  // A missing tip checkout cannot start a command. Its saved process may still need stopping.
  return {
    id: review.id,
    folder: live.tipCheckout ?? live.pinnedCheckout?.path ?? project.repoPath,
    branch: live.pinnedCheckout?.branch ?? review.tip,
    head: live.git.kind === "ok" ? live.git.tipSha : "",
  };
}

export function decisionState(ctx: ReviewContext, sessions: Pick<ReviewSessions, "key">, view: ReviewView, verification: VerificationView | null, git: GitState) {
  const id = view.review.id;
  const work = outstandingWork(view);
  const testHold = checkoutHold(verification, work, ctx.store.coordination, (owner, thread) => sessions.key(owner, thread));
  if (testHold && !work.some(w => w.id === testHold.id)) work.push(testHold);
  const check = readiness({ review: view, marks: ctx.store.workspace(id), verification, work });
  const ownership = view.ownership ?? "mine";
  const token = check.ready ? digest([id, git, ownership, view.items.map((item) => [item.id, item.decisionToken, item.approval]),
    view.files.map((f) => f.fingerprint), verification?.tests.filter((t) => t.required).map((t) => t.run?.id), view.pr]) : null;
  return { check, testHold, ownership, token };
}

type Host = {
  readonly settings: Pick<ReviewSettings, "textAgent">;
  readonly sessions: Pick<ReviewSessions, "key" | "result" | "start">;
  readonly verification: Pick<Verification, "act" | "hasRuns" | "view">;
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

  async verify(id: ReviewId, action?: VerificationAction): Promise<Result<Completion>> {
    if (!action) return this.#completion(id);
    return this.#ctx.inTurn(id, async (): Promise<Result<Completion>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#reads.liveOf(review, project, true);
      if ((!(live.tipCheckout || live.pinnedCheckout) || live.git.kind !== "ok") && action.kind !== "stop_service" && action.kind !== "stop_tests")
        return fail("invalid_action", "Check out the reviewed branch or exact commit before running a command.");
      const result = await this.#host.verification.act(verificationTarget(review, live, project), action);
      if (!result.ok) return result;
      this.#ctx.changed(id);
      return this.#completion(id);
    });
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
    if (check.ready && (view.git.kind !== "ok" || live.git.kind !== "ok" || view.git.tipSha !== live.git.tipSha ||
        view.git.baseSha !== live.git.baseSha || !await this.#reads.stillCurrent(review, project, live))) {
      return fail("invalid_action", "The comparison moved while checking readiness. Check the latest version.");
    }
    const record = this.#ctx.store.local<SavedDecision>(id, "settings", "completed");
    const completedAt = record?.token === token ? record.at : null;
    // Older receipts only identify the decision by token. Don't guess their
    // owner or revision when the current checks no longer match.
    // A fresh passing run can leave us ready again with a new token.
    const history = record?.head && record.ownership === ownership && record.token !== token
      ? { earlierDecision: { at: record.at, head: record.head } } : {};
    const writtenFor = this.#ctx.store.local<string>(id, "settings", "prComparison");
    const current = writtenFor === digest(view.git) && view.items.every(i => i.freshness === "current");
    const tested = verification?.tests.filter(t => t.required).map(t => t.plan) ?? [];
    const draft = token && head ? localDraft(view, head, tested, current) : null;
    const extras = token ? {
      textAgent: this.#host.settings.textAgent(id),
      suggestion: await this.#suggestion(id, token, ownership),
      outdatedDescription: ownership === "mine" && !!view.pr && !current,
    } : {};
    // A writer for another review can start while we await Git or a draft.
    // It doesn't invalidate this review's own publication counter.
    if (token && verification?.checkout.kind === "ok" && this.#ctx.store.coordination.lease(verification.checkout.revision.folder))
      return fail("invalid_action", "The checkout became busy. Refresh checks to see the current work.");
    return ok({ readiness: check, verification, testHold, head, ownership, token, completedAt, draft, ...history, ...extras });
  }

  async #suggestion(id: ReviewId, token: string, owner: Completion["ownership"]): Promise<DraftSuggestion | undefined> {
    const row = this.#ctx.store.local<ShareAttempt>(id, "settings", "share");
    if (!row || row.token !== token) return;
    if (row.result) return row.result;
    const answer = await this.#host.sessions.result(id, row.thread).catch(() => null);
    if (!answer) return { kind: "writing", model: row.model, effort: row.effort ?? "low" };
    const text = answer.kind === "text" && parseDraft(answer.text, owner);
    const result: DraftSuggestion = text ? { kind: "ready", model: row.model, text }
      : { kind: "failed", error: answer.kind === "failed" ? answer.error : "The writer didn’t return usable text. Your draft is unchanged." };
    if (!this.#ctx.closed && this.#ctx.store.local<ShareAttempt>(id, "settings", "share")?.thread === row.thread)
      this.#ctx.store.setLocal(id, "settings", "share", { ...row, result });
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
      this.#ctx.store.setLocal(id, "settings", "share", { thread: started.thread, token, model: agent.model, effort: agent.effort } satisfies ShareAttempt);
      this.#ctx.changed(id);
      return ok({ ...latest.data, suggestion: { kind: "writing", model: agent.model, effort: agent.effort } });
    });
  }

  async finish(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<Completion>> => {
      const result = await this.#completion(id);
      if (!result.ok) return result;
      const state = result.data;
      if (!state.readiness.ready || !state.token || state.token !== token)
        return fail("invalid_action", state.readiness.blockers[0]?.message ?? "The review changed. Check the latest results before finishing.");
      const completedAt = state.completedAt ?? this.#ctx.at();
      this.#ctx.store.setLocal(id, "settings", "completed", { token, at: completedAt, head: state.head, ownership: state.ownership });
      // Finishing records a new decision, even when the reviewer gets here
      // before the last approval's shortcut has disappeared in another window.
      this.#host.forgetApproval(id);
      this.#ctx.changed(id);
      const { earlierDecision: _previous, ...current } = state;
      return ok({ ...current, completedAt });
    });
  }
}
