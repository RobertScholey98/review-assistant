import { requestState } from "./requests";
import { fail, ok, type ChainN, type Result, type ReviewId, type ReviewSummary, type UserAction } from "../types";
import type { Asks } from "../asks";
import { type Coverage, decisionToken } from "../coverage";
import { beforeApproval, type ApprovalUndo } from "../decisions/undo";
import { fingerprint } from "../git";
import type { ProjectRow } from "../store";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import type { Origin } from "../sync/client";
import type { Read } from "../decisions/history";

type Host = {
  readonly asks: Pick<Asks, "clarification" | "status">;
  readonly coverage: Pick<Coverage, "approve">;
};

/** Checks the displayed revision and applies approval or quick undo inside the caller’s turn. */
export class ReviewApprovals {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  readonly #recentApprovals = new Map<ReviewId, ApprovalUndo>();

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  forget(id: ReviewId): void {
    this.#recentApprovals.delete(id);
  }

  async approve(review: ReviewSummary, project: ProjectRow, action: Extract<UserAction, { kind: "approve" }>, origin?: Origin): Promise<Result<ApprovalUndo | null>> {
    const id = review.id;
    const row = this.#ctx.store.item(id, action.item);
    if (row === null) return fail("not_found", `review ${id} has no item ${action.item}`);
    const live = await this.#reads.liveOf(review, project, true);
    if (live.git.kind !== "ok" || !live.tipBlobs) return fail("git_unavailable", "Reopen the comparison before approving this change.");
    const comparison = live.git;
    const sequence = this.#ctx.store.decisions.sequence(id, "item", row.id);
    if (action.expected === undefined || action.expected !== decisionToken(live, row, sequence,this.#ctx.store.parts.decisionBasis(id,row.id))) {
      this.#ctx.changed(id);
      return fail("invalid_action", "The item or its code changed. Review the current version before approving.");
    }
    const content = this.#reads.content(id, row);
    const rev = fingerprint(content.files, live.tipBlobs);
    {
      const threads = await this.#reads.threads(id, project.repoPath, live, true);
      const [listing] = await this.#reads.listings(id, project.repoPath, live, [{ row, content }], threads, new Set());
      if (action.confirmed !== listing?.reviewCheck?.token)
        return fail("invalid_action", "Check the questions and current code on this item before approving.");
    }
    const evidence = await this.#host.coverage.approve(project.repoPath, id, live, { row, content }).catch(() => null);
    if (!evidence) return fail("git_unavailable", "Couldn't verify the code for this item. Refresh the comparison and try again.");
    if (!await this.#reads.stillCurrent(review, project, live) || this.#ctx.store.item(id, action.item)?.revision !== row.revision ||
      this.#ctx.store.decisions.sequence(id, "item", row.id) !== sequence ||
      action.expected !== decisionToken(live,row,sequence,this.#ctx.store.parts.decisionBasis(id,row.id)))
      return fail("invalid_action", "The review changed while you were approving it. Check the latest version.");
    const questions: ChainN[] = [];
    if (this.#ctx.store.parts.forItem(id, row.id).some(p => p.state === "open"))
      return fail("invalid_action", "Resolve the change request on this item before approving it.");
    for (const chain of this.#ctx.store.reviewChains(id)) {
      if (chain.anchor.kind === "review" || chain.anchor.item !== row.id || chain.goneAt) continue;
      const requests = this.#ctx.store.parts.forChain(id,chain.n);
      if (requests.length && !chain.facts.entries.some(e=>e.kind==="ask") && !requests.some(p=>p.state==="open" && p.targets.some(t=>t.item===row.id))) continue;
      if (chain.facts.approvedAt) {
        const { outstanding: blocked } = requestState(this.#ctx.store, chain);
        if (blocked) return fail("invalid_action", blocked);
        continue;
      }
      const entries = chain.facts.entries;
      if (this.#host.asks.clarification(chain))
        return fail("invalid_action", "Reply to the clarification on this item or resolve it before approving.");
      if (requests.some(p => p.state === "open" && p.targets.some(t => t.item === row.id)))
        return fail("invalid_action", "Resolve the change request on this item before approving it.");
      if (entries.some((entry) => entry.kind === "ask")) {
        if (this.#host.asks.status(review, chain)?.kind !== "answered")
          return fail("invalid_action", "A question on this item is still waiting for an answer.");
        // An answered Ask on the original item may share its conversation
        // with work that has moved elsewhere. Leave that work independent.
        if (!requests.some(p => p.state === "open")) questions.push(chain.n);
      }
    }
    const at = this.#ctx.at();
    const read: Read = { comparison, revision: row.revision, hash: row.hash, token: action.expected };
    const restore = action.advance
      ? beforeApproval(this.#ctx.store, id, read, evidence.decision, evidence.files, questions, at) : null;
    this.#ctx.store.transaction(() => {
      this.#ctx.store.setVerdict(id, action.item, rev, at);
      this.#ctx.store.decisions.record(id, comparison, at, { ...evidence.decision, ...(action.confirmed && { confirmed: action.confirmed }) }, { read, origin });
      for (const file of evidence.files) this.#ctx.store.decisions.record(id, comparison, at, file, { read: { ...read, hash: file.fingerprint }, origin });
      for (const n of questions) this.#ctx.store.setChainApproved(id, n, at);
      // Approving says the user is done with the item, so its threads are done with too.
      for (const t of this.#ctx.store.threads(id)) {
        if (t.item === action.item && t.state !== "closed") this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
      }
    });
    const undo = restore?.(decisionToken(live, row, this.#ctx.store.decisions.sequence(id, "item", row.id),this.#ctx.store.parts.decisionBasis(id,row.id))!) ?? null;
    for (const [reviewId, previous] of this.#recentApprovals) if (previous.expires < Date.now()) this.#recentApprovals.delete(reviewId);
    if (undo) this.#recentApprovals.set(id, undo);
    this.#ctx.changed(id);
    await this.#ctx.pins.hold(id);
    return ok(undo);
  }

  async unapprove(review: ReviewSummary, project: ProjectRow, action: Extract<UserAction, { kind: "unapprove" }>, origin?: Origin): Promise<Result<null>> {
    const id = review.id;
    const live = await this.#reads.liveOf(review, project, true);
    const row = this.#ctx.store.item(id, action.item);
    const sequence = this.#ctx.store.decisions.sequence(id, "item", action.item);
    if (!row || live.git.kind !== "ok" || !action.expected || action.expected !== decisionToken(live, row, sequence,this.#ctx.store.parts.decisionBasis(id,row.id))) {
      this.#ctx.changed(id);
      return fail("invalid_action", "This decision or the code has changed. Check the current item before reopening it.");
    }
    if (action.restore) {
      const undo = this.#recentApprovals.get(id);
      if (!undo || undo.item !== action.item || undo.expected !== action.expected || !this.#ctx.store.transaction(() => undo.restore(this.#ctx.at(), origin)))
        return fail("invalid_action", "The quick undo is no longer available. Open the item to check the latest decisions. Nothing was changed.");
      this.#recentApprovals.delete(id);
      this.#ctx.changed(id);
      await this.#ctx.pins.hold(id);
      return ok(null);
    }
    const read: Read = { comparison: live.git, revision: row.revision, hash: row.hash, token: action.expected };
    // An approval that came with an imported guide has no decision. Reopening it stores one, bound to what is on screen.
    const withdrawn = this.#ctx.store.decisions.item(id, action.item) ??
      (this.#ctx.store.verdicts(id).has(action.item) ? { comparison: live.git, revision: row.revision, bindings: [] } : null);
    this.#ctx.store.transaction(() => {
      this.#ctx.store.clearVerdict(id, action.item);
      if (withdrawn) this.#ctx.store.decisions.record(id, withdrawn.comparison, this.#ctx.at(), {
        kind: "item", item: action.item, revision: withdrawn.revision, bindings: withdrawn.bindings, approved: false,
      }, { read, origin });
    });
    this.#ctx.changed(id);
    await this.#ctx.pins.hold(id);
    return ok(null);
  }
}
