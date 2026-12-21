import { advanceDocument } from "./basis";
import {
  fail,
  ok,
  REF_PATTERN,
  type BlobHash,
  type ItemContent,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type ReviewView,
  type UserAction,
  type StoredImage,
} from "../types";
import type { ReviewSessions } from "../bridge/registry";
import type { Asks } from "../asks";
import type { Adaptations } from "../adaptation/adaptations";
import type { Chains } from "../chains";
import type { ApprovalUndo } from "../decisions/undo";
import type { FixAccepted } from "../decisions/fixes";
import { sessionBusy } from "../bridge/choices";
import type { Verification } from "../verification";
import { SETTLED_REFUSAL } from "../conversation";
import { ALLOWED_WHEN_SETTLED } from "../machines";
import type { Rounds } from "../rounds";
import type { ProjectRow } from "../store";
import { imagesOf } from "../workingCopy";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import { TITLE_MAX } from "./projects";
import type { ReviewBlobs } from "./blobs";
import type { ReviewWriters } from "./writers";
import type { ChangePlanning } from "./planning";
import type { ReviewFixes } from "./fixes";
import type { ReviewViews } from "./views";
import type { ReviewApprovals } from "./approvals";

type ByKind = { [A in UserAction as A["kind"]]: A };
type Kind = keyof ByKind;
type Outcome = Result<null | ApprovalUndo | FixAccepted>;
type Handlers = {
  [K in Kind]: (review: ReviewSummary, project: ProjectRow, action: ByKind[K]) => Outcome | Promise<Outcome>;
};

type Host = {
  readonly asks: Pick<Asks, "act">;
  readonly rounds: Pick<Rounds, "act" | "coordination" | "noteRequests">;
  readonly sessions: Pick<ReviewSessions, "list">;
  readonly chains: Pick<Chains, "act">;
  readonly verification: Pick<Verification, "stopFor">;
  readonly adapt: Pick<Adaptations, "forget">;
  readonly planning: Pick<ChangePlanning, "planBatch">;
  readonly writers: Pick<ReviewWriters, "retryStart" | "closeThread" | "reopenThread">;
  readonly fixes: Pick<ReviewFixes, "acceptFix">;
  readonly blobs: Pick<ReviewBlobs, "removeFile">;
  readonly approvals: Pick<ReviewApprovals, "approve" | "forget" | "unapprove">;
  readonly views: Pick<ReviewViews, "view">;
};

/** Serializes writes and applies common review policies before dispatching each typed action. */
export class ReviewActions {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  /**
   * The user's actions on one review run one at a time, in the order they arrive. Some wait on git before they write, and one
   * that overtook another there would write over what the other was about to decide. A `check` writes nothing, so it
   * runs at once and waits in no queue, and a slow git never keeps a write waiting behind it.
   */
  async act(id: ReviewId, action: UserAction): Promise<Result<ReviewView>> {
    const run = async () => {
      const found = this.#ctx.found(id);
      return found === null ? this.#ctx.missing(id) : this.#dispatch(found.review, found.project, action);
    };
    const done = await (action.kind === "check" ? run() : this.#ctx.inTurn(id, run));
    if (!done.ok) return done;
    const view = await this.#host.views.view(id);
    if (!view.ok || !done.data) return view;
    if ("restored" in done.data) return ok({ ...view.data, fixAccepted: done.data });
    const { item, expected } = done.data;
    return view.data.items.some(i => i.id === item && i.decisionToken === expected && i.approval.state === "approved")
      ? ok({ ...view.data, justApproved: { item, expected } }) : view;
  }

  async #dispatch<K extends Kind>(review: ReviewSummary, project: ProjectRow, action: ByKind[K] & { kind: K }): Promise<Outcome> {
    const { id } = review;
    if (!Object.hasOwn(this.#handlers, action.kind)) return fail("invalid_action", "Unknown review action.");
    if (review.settledAt !== null && !ALLOWED_WHEN_SETTLED[action.kind]) return fail("invalid_action", SETTLED_REFUSAL);
    if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") {
      if (action.kind === "request_chain") return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      if (action.kind === "send_round" || action.kind === "retry_round")
        return fail("invalid_action", "This review is read-only. Copy your proposed feedback for the author.");
    }
    return this.#handlers[action.kind](review, project, action);
  }

  readonly #handlers: Handlers = {
    approve: (review, project, action) => this.#host.approvals.approve(review, project, action),
    unapprove: (review, project, action) => this.#host.approvals.unapprove(review, project, action),

    retry_start: (review, project, action) => this.#host.writers.retryStart(review, project, action.thread),
    close_thread: ({ id }, _, action) => this.#host.writers.closeThread(id, action.thread),
    reopen_thread: ({ id }, _, action) => this.#host.writers.reopenThread(id, action.thread),

    check: async (review, project) => {
      if (review.settledAt === null) await this.#reads.liveOf(review, project, true);
      return ok(null);
    },

    set_refs: async ({ id, base, tip }, project, action) => {
      for (const ref of [action.base, action.tip]) {
        if (!REF_PATTERN.test(ref)) return fail("usage", `"${ref}" is not a branch, tag or commit name the app can use`);
      }
      const state = await this.#ctx.git.state(project.repoPath, action.base, action.tip);
      if (state.kind !== "ok") return fail("git_unavailable", state.reason);
      this.#ctx.store.transaction(() => {
        this.#ctx.store.updateReview(id, { base: action.base, tip: action.tip });
        if (base !== action.base || tip !== action.tip) advanceDocument(this.#ctx.store, id);
      });
      this.#reads.invalidate(id);
      this.#ctx.changed(id);
      return ok(null);
    },

    rename: ({ id }, _, action) => {
      const title = action.title.trim();
      if (title === "" || title.length > TITLE_MAX) return fail("usage", `a review's title is 1 to ${TITLE_MAX} characters`);
      this.#ctx.store.updateReview(id, { title });
      this.#ctx.changed(id);
      return ok(null);
    },

    settle: async (review, _, action) => {
      const { id } = review;
      // Settling a settled review, or bringing back one that isn't, changes nothing and tells no thread anything.
      if (action.settled === (review.settledAt !== null)) return ok(null);
      if (!action.settled) {
        this.#ctx.store.updateReview(id, { settledAt: null });
        // Git is read for it again, and the tracker's first look at it says so. No thread reopens.
        this.#reads.invalidate(id);
        this.#reads.resetWatch(id);
        this.#ctx.changed(id);
        return ok(null);
      }
      const at = this.#ctx.at();
      const busy = this.#host.rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state));
      if (busy) return fail("invalid_action", "Stop active assignments before archiving this review.");
      if ((this.#ctx.store.coordination.sessions().some((s) => s.review === id)
        || this.#host.sessions.list(id).some(sessionBusy) || this.#ctx.store.threads(id).some((t) => t.state === "starting")))
        return fail("invalid_action", "A session is still active. Open Activity to finish or stop it before archiving.");
      await this.#host.verification.stopFor(id);
      this.#ctx.store.transaction(() => {
        this.#ctx.store.records.set(id, "settings", "authorityEpoch", (this.#ctx.store.records.get(id, "settings", "authorityEpoch") ?? 0) + 1);
        this.#ctx.store.updateReview(id, { settledAt: at });
        // A thread that reads merged is stored as started, so it closes too.
        const open = this.#ctx.store.threads(id).filter((t) => t.state !== "closed");
        for (const t of open) this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
      });
      this.#ctx.changed(id);
      return ok(null);
    },

    request_chain: async (review, project, action) => {
      const result = await this.#host.chains.act(review, action);
      if (result.ok) await this.#host.rounds.noteRequests(review, project);
      return result;
    },

    approve_chain: (review, project, action) => {
      // An explicit fix token accepts the shown commits and may restore the item's approval. Without one it only resolves.
      const fix = action.fix;
      if (fix === undefined) return this.#host.chains.act(review, action);
      if (typeof fix !== "string" || fix === "") return fail("usage", "a fix is accepted with the token its preview gave");
      return this.#host.fixes.acceptFix(review, project, action.chain, fix);
    },

    withdraw_chain: (review, _, action) => this.#host.chains.act(review, action),
    ask_chain: (review, _, action) => this.#host.asks.act(review, action),
    retry_ask: (review, _, action) => this.#host.asks.act(review, action),
    send_round: (review, project, action) => this.#host.planning.planBatch(review, project, action),
    retry_round: (review, project, action) => this.#host.rounds.act(review, project, action),
    send_sync: (review, project, action) => this.#host.rounds.act(review, project, action),
    send_tighten: (review, project, action) => this.#host.rounds.act(review, project, action),
  };

  /**
   * Deletes a settled review for good: every row it has, then each image its words named that no other review's words
   * name, as a row and as a file. It waits its turn behind the user's actions on the review, so a settle sent just before it
   * counts. Git and T3 are never touched, and the review's project stays.
   */
  deleteReview(id: ReviewId): Promise<Result<{ readonly deleted: ReviewId }>> {
    return this.#ctx.inTurn(id, async () => {
      const review = this.#ctx.store.review(id);
      if (review === null) return this.#ctx.missing(id);
      if (review.settledAt === null) return fail("invalid_action", "Only a settled review can be deleted. Settle it first.");
      const named = (contents: readonly ItemContent<StoredImage>[]): Set<BlobHash> => new Set(contents.flatMap(imagesOf).map((image) => image.blob));
      const unused = this.#ctx.store.transaction(() => {
        const mine = named(this.#ctx.store.revisionContents(id));
        this.#ctx.store.deleteReview(id);
        this.#host.approvals.forget(id);
        this.#host.adapt.forget(id);
        const kept = named(this.#ctx.store.revisionContents(null));
        const gone = [...mine].filter((hash) => !kept.has(hash));
        for (const hash of gone) this.#ctx.store.deleteBlob(hash);
        return gone;
      });
      for (const hash of unused) this.#host.blobs.removeFile(hash, id);
      this.#reads.forget(id);
      this.#ctx.invalidateRead(id);
      this.#ctx.emit({ kind: "reviews" });
      return ok({ deleted: id });
    });
  }
}
