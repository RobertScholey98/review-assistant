import { requestState } from "./requests";
import { fail, ok, type ChainN, type Failure, type GitState, type ItemId, type Result, type ReviewId, type ReviewSummary, type StaleReason, type UserAction } from "../types";
import type { Asks } from "../asks";
import { type Coverage, decisionToken } from "../coverage";
import { beforeApproval, type ApprovalUndo } from "../decisions/undo";
import { fingerprint } from "../git";
import type { ItemRow, ProjectRow } from "../store";
import type { ReviewContext } from "./context";
import type { Live, ReviewReadings } from "./readings";
import type { Origin } from "../sync/client";
import { gitUnread, stale, whatMoved } from "../sync/stale";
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

  /**
   * Whether the review's one quick undo is the one for this approval, and could be done now. A later approval in the
   * review takes its place, and a later decision on anything the undo would put back makes it one the host refuses.
   * It changes nothing.
   */
  holdsUndo(id: ReviewId, item: ItemId, expected: string): boolean {
    const undo = this.#recentApprovals.get(id);
    return undo !== undefined && undo.item === item && undo.expected === expected && undo.holds();
  }

  async approve(review: ReviewSummary, project: ProjectRow, action: Extract<UserAction, { kind: "approve" }>, origin?: Origin): Promise<Result<ApprovalUndo | null>> {
    const id = review.id;
    const row = this.#ctx.store.item(id, action.item);
    if (row === null) return fail("not_found", `review ${id} has no item ${action.item}`);
    const live = await this.#reads.liveOf(review, project, true);
    if (live.git.kind !== "ok" || !live.tipBlobs) return fail("git_unavailable", "Reopen the comparison before approving this change.");
    const comparison = live.git;
    const sequence = this.#ctx.store.decisions.sequence(id, "item", row.id);
    const token = decisionToken(live, row, sequence,this.#ctx.store.parts.decisionBasis(id,row.id)) ?? null;
    if (action.expected === undefined || action.expected !== token) {
      const reason = action.expected === undefined ? null : whatMoved(action.expected, token, { git: live.git, item: row, sequence, feedback: this.#ctx.store.parts.decisionBasis(id,row.id) });
      // The words and the code are as the request read them, and a decision was made since. When that decision is the
      // approval this same request made, the request is answered as made. Nothing is stored and nobody is told.
      const again = reason === "decided_elsewhere" ? this.#approvedAlready(id, row, action, comparison, origin) : undefined;
      if (again !== undefined) return ok(again);
      this.#ctx.changed(id);
      if (reason === null) return fail("invalid_action", "The item or its code changed. Review the current version before approving.");
      return stale(reason, { revision: row.revision, token, check: await this.#check(id, project, live, row) });
    }
    const content = this.#reads.content(id, row);
    const rev = fingerprint(content.files, live.tipBlobs);
    let standsChecked = false;
    {
      const threads = await this.#reads.threads(id, project.repoPath, live, true);
      const [listing] = await this.#reads.listings(id, project.repoPath, live, [{ row, content }], threads, new Set());
      if (action.confirmed !== listing?.reviewCheck?.token)
        return stale("check_needed", { revision: row.revision, token, check: listing?.reviewCheck?.token });
      standsChecked = listing?.approval.state === "approved" && !listing.reviewCheck;
    }
    const evidence = await this.#host.coverage.approve(project.repoPath, id, live, { row, content }, this.#ctx.store.workspace(id)).catch(() => null);
    if (!evidence) return fail("git_unavailable", "Couldn't verify the code for this item. Refresh the comparison and try again.");
    const moved = await this.#movedSince(review, project, live, row, sequence, action.expected);
    if (moved) return moved;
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
    // An item that stands approved and asks for no check was checked when that approval was given. Approving it again
    // keeps that check. Without it the new decision would say nobody considered the writer's questions, and the item
    // would ask for them again and read stale. The second look found no decision since the listing, so this is the
    // approval the listing read.
    const standing = standsChecked ? this.#ctx.store.decisions.item(id, row.id) : undefined;
    const confirmed = action.confirmed ?? (standing?.approved ? standing.confirmed : undefined);
    const restore = action.advance
      ? beforeApproval(this.#ctx.store, id, read, evidence, questions, at) : null;
    this.#ctx.store.effect(origin, () => {
      this.#ctx.store.setVerdict(id, action.item, rev, at);
      this.#ctx.store.decisions.record(id, comparison, at, { ...evidence.decision, ...(confirmed && { confirmed }) }, { read, origin });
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
    const token = row && decisionToken(live, row, sequence,this.#ctx.store.parts.decisionBasis(id,row.id));
    if (!row || live.git.kind !== "ok" || !action.expected || action.expected !== token) {
      const reason = row && action.expected ? whatMoved(action.expected, token, { git: live.git, item: row, sequence, feedback: this.#ctx.store.parts.decisionBasis(id,row.id) }) : null;
      // A reopening that meets its own decision is answered as made, as an approval is: the newest decision is the
      // withdrawal this request stored, and the item has no approval. A quick undo is not taken this way. What it put
      // back is stored as the earlier decision, which says nothing of the click that restored it.
      if (row && live.git.kind === "ok" && reason === "decided_elsewhere" && !action.restore
        && this.#ownDecision(id, row, action.expected, live.git, origin)?.approved === false && !this.#ctx.store.verdicts(id).has(row.id)) return ok(null);
      this.#ctx.changed(id);
      if (row && reason && token) return stale(reason, { revision: row.revision, token }, "changed");
      return fail("invalid_action", "This decision or the code has changed. Check the current item before reopening it.");
    }
    // A commit that lands while the comparison is read is not in it, so both the undo and the reopening look again.
    const moved = await this.#movedSince(review, project, live, row, sequence, action.expected, "changed");
    if (moved) return moved;
    if (action.restore) {
      const undo = this.#recentApprovals.get(id);
      if (!undo || undo.item !== action.item || undo.expected !== action.expected || !this.#ctx.store.effect(origin, () => undo.restore(this.#ctx.at(), origin)))
        return fail("invalid_action", "The quick undo is no longer available. Open the item to check the latest decisions. Nothing was changed.");
      this.#recentApprovals.delete(id);
      this.#ctx.changed(id);
      await this.#ctx.pins.hold(id);
      return ok(null);
    }
    const read: Read = { comparison: live.git, revision: row.revision, hash: row.hash, token: action.expected };
    // An approval that came with an imported guide has no decision, and one that an undo put back has only the withdrawal
    // of a later approval. Reopening either stores a decision bound to what is on screen.
    const latest = this.#ctx.store.decisions.item(id, action.item);
    const withdrawn = !latest?.approved && this.#ctx.store.verdicts(id).has(action.item)
      ? { comparison: live.git, revision: row.revision, bindings: [] } : latest;
    this.#ctx.store.effect(origin, () => {
      this.#ctx.store.clearVerdict(id, action.item);
      if (withdrawn) this.#ctx.store.decisions.record(id, withdrawn.comparison, this.#ctx.at(), {
        kind: "item", item: action.item, revision: withdrawn.revision, bindings: withdrawn.bindings, approved: false,
      }, { read, origin });
    });
    this.#ctx.changed(id);
    await this.#ctx.pins.hold(id);
    return ok(null);
  }

  /**
   * The newest decision on an item, when the request that meets it is the one that made it, sent again. An approval or
   * a reopening can be stored although its answer is lost on the way back, and the user then makes the same click with
   * the token they read before the first one. It is the same request when the newest decision is one this client sent
   * with this token, made on the words and the commits that stand now, and no undo put it there. Anything else is a
   * decision the request did not make: another client's, a later one, or an earlier one that an undo put back.
   * Undefined when it is not the same request. It changes nothing.
   */
  #ownDecision(id: ReviewId, row: ItemRow, expected: string | undefined, comparison: Extract<GitState, { kind: "ok" }>, origin: Origin | undefined) {
    if (!origin || expected === undefined) return undefined;
    const [newest] = this.#ctx.store.decisions.newest(id, "item", row.id, 1);
    if (!newest || newest.made.restores !== null || newest.made.origin?.client !== origin.client) return undefined;
    const read = newest.made.read;
    if (read === null || read.token !== expected || read.revision !== row.revision || read.hash !== row.hash) return undefined;
    if (read.comparison.baseSha !== comparison.baseSha || read.comparison.mergeBase !== comparison.mergeBase || read.comparison.tipSha !== comparison.tipSha) return undefined;
    return newest;
  }

  /**
   * Whether an approval that meets a later decision made that decision itself: the newest decision is its own, it is an
   * approval, and the item still has it. Undefined when not. Otherwise the review's quick undo when it is this
   * approval's and was asked for, or null. Whoever answers still offers it only while `holdsUndo` says it is live.
   */
  #approvedAlready(id: ReviewId, row: ItemRow, action: Extract<UserAction, { kind: "approve" }>, comparison: Extract<GitState, { kind: "ok" }>, origin: Origin | undefined): ApprovalUndo | null | undefined {
    const own = this.#ownDecision(id, row, action.expected, comparison, origin);
    if (!own?.approved || !this.#ctx.store.verdicts(id).has(row.id)) return undefined;
    // A request that confirms another check than the approval stored is not the one that made it.
    if (action.confirmed !== undefined && action.confirmed !== own.confirmed) return undefined;
    const undo = this.#recentApprovals.get(id);
    return action.advance && undo?.item === row.id && undo.holds() ? undo : null;
  }

  /** What `confirmed` has to be now, when the item has something to check. Left out when it cannot be read. */
  async #check(id: ReviewId, project: ProjectRow, live: Live, row: ItemRow): Promise<string | undefined> {
    try {
      const threads = await this.#reads.threads(id, project.repoPath, live, true);
      const [listing] = await this.#reads.listings(id, project.repoPath, live, [{ row, content: this.#reads.content(id, row) }], threads, new Set());
      return listing?.reviewCheck?.token;
    } catch {
      return undefined;
    }
  }

  /**
   * The second look at a decision on an item, just before it is stored: an approval after its evidence was read, a
   * reopening or a quick undo after the comparison was. Null when nothing moved meanwhile, and then nothing is awaited
   * after the look. Otherwise the refusal says what moved, with the item's revision and token as they are now, read
   * again after the comparison is: that reading can reopen a request on the item, and the token covers it. `nothing` is
   * what the caller asked for. Only an approval's refusal says what there is to check. When git can't be read at the
   * look, the refusal is `git_unavailable` and claims nothing moved.
   */
  async #movedSince(review: ReviewSummary, project: ProjectRow, live: Live, row: ItemRow, sequence: number, expected: string, nothing: "approved" | "changed" = "approved"): Promise<{ readonly ok: false; readonly error: Failure } | null> {
    const id = review.id;
    const look = await this.#reads.lookAgain(review, project, live);
    const current = look === "same";
    const decided = () => this.#ctx.store.decisions.sequence(id, "item", row.id);
    const basis = () => this.#ctx.store.parts.decisionBasis(id, row.id);
    const rewritten = this.#ctx.store.item(id, row.id)?.revision !== row.revision;
    // A git that can't be read says nothing of the code, so the refusal doesn't either. New words are known to be new
    // whatever became of the code, and are named first as in every stale refusal.
    if (look === "unread" && !rewritten) return gitUnread(nothing);
    // In the order every stale refusal names what moved: the item's words before the code, the code before a decision.
    const reason: StaleReason | null = rewritten ? "item_rewritten" : !current ? "code_changed"
      : decided() !== sequence ? "decided_elsewhere" : whatMoved(expected, decisionToken(live, row, sequence, basis()));
    if (reason === null) return null;
    const now = current ? live : await this.#reads.liveOf(review, project, true);
    const item = this.#ctx.store.item(id, row.id);
    if (item === null) return stale(reason, { revision: null, token: null }, nothing);
    const check = nothing === "approved" ? await this.#check(id, project, now, item) : undefined;
    return stale(reason, { revision: item.revision, token: decisionToken(now, item, decided(), basis()) ?? null, check }, nothing);
  }
}
