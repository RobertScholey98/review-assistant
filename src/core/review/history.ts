import { HistoryRefusal, inspectHistory, reverseChange } from "../history/inspection";
import type { ChangeHistory, HistoryQuery } from "../history/types";
import { commitSource, openSource, type Source } from "../decisions/editor";
import { SETTLED_REFUSAL } from "../conversation";
import { fail, reason, ok, type ItemId, type Result, type ReviewId, type ReviewView } from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import type { Origin } from "../sync/client";

/** Reads review history and applies source edits and reverts under the review queue. */
export class ReviewHistory {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #view: (id: ReviewId) => Promise<Result<ReviewView>>;

  constructor(ctx: ReviewContext, reads: ReviewReadings, view: (id: ReviewId) => Promise<Result<ReviewView>>) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#view = view;
  }

  /** `within` holds a caller that reads the review alone to its files, as `inspectHistory` says. */
  async history(id: ReviewId, query: HistoryQuery, within?: "review"): Promise<Result<ChangeHistory>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const live = await this.#reads.liveOf(review, project, true);
    try {
      return ok(await inspectHistory({ db: this.#ctx.store, git: this.#ctx.git, repo: project.repoPath, review, live }, query, within));
    } catch (e) {
      return fail(e instanceof HistoryRefusal ? "invalid_action" : "git_unavailable", reason(e));
    }
  }

  async revert(id: ReviewId, input: { path: string; commit: string; token: string }): Promise<Result<{ sha: string }>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<{ sha: string }>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#reads.liveOf(review, project, true);
      if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") return fail("invalid_action", "Only the author can revert a change on this branch.");
      if (!live.tipCheckout) return fail("invalid_action", "Check out the reviewed branch before reverting.");
      try {
        return ok(await this.#ctx.store.coordination.withCheckout(live.tipCheckout, "Revert " + input.commit.slice(0, 9), () =>
          reverseChange({ db: this.#ctx.store, git: this.#ctx.git, repo: project.repoPath, review, live }, input,
            () => this.#reads.stillCurrent(review, project, live)), id));
      } catch (e) {
        return fail("invalid_action", reason(e));
      } finally {
        this.#reads.invalidate(id);
        this.#ctx.changed(id);
      }
    });
  }

  async reassess(id: ReviewId, token: string, reopen: readonly ItemId[], origin?: Origin): Promise<Result<null>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<null>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#reads.liveOf(review, project, true);
      const view = await this.#view(id);
      if (!view.ok) return view;
      const impact = view.data.impacts?.find((i) => i.token === token);
      const comparison = live.git;
      if (!impact || comparison.kind !== "ok" || !await this.#reads.stillCurrent(review, project, live))
        return fail("invalid_action", "This dependency changed again. Check the latest consumers.");
      const consumers = new Set(impact.groups.flatMap((g) => g.items.map((item) => item.id)));
      if (reopen.some((item) => !consumers.has(item))) return fail("invalid_action", "Choose an item in this group.");
      const approved = this.#ctx.store.decisions.latest(id, "item");
      const at = this.#ctx.at();
      // The reopenings land with the mark on the operation's row, so a host that dies after them never makes them twice.
      this.#ctx.store.effect(origin, () => {
        this.#ctx.store.advanceDecision(id);
        if(impact.property) this.#ctx.store.records.set(id,"impact",impact.key+"/checked",{at,reopen:false});
        for (const item of consumers) {
          this.#ctx.store.records.set(id, "impact", impact.key + "/" + item, { at, reopen: reopen.includes(item) });
          const previous = approved.get(item);
          const row = this.#ctx.store.item(id, item);
          if (!previous || !row || !reopen.includes(item)) continue;
          this.#ctx.store.clearVerdict(id, item);
          this.#ctx.store.decisions.record(id, previous.comparison, at, {
            kind: "item", item, revision: previous.revision, bindings: previous.bindings, approved: false,
          }, { read: { comparison, revision: row.revision, hash: row.hash, token }, origin });
        }
      });
      this.#ctx.changed(id);
      await this.#ctx.pins.hold(id);
      return ok(null);
    });
  }

  async source(id: ReviewId, path: string, expected: string): Promise<Result<Source>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const live = await this.#reads.liveOf(review, project, true);
    if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") return fail("invalid_action", "This is someone else’s review. Leave a comment to suggest an edit.");
    if (!live.tipCheckout) return fail("invalid_action", "Check out the reviewed branch before editing here.");
    try {
      return ok(await openSource({ folder: live.tipCheckout, review: id, branch: review.tip, path, live }, expected));
    } catch (e) {
      return fail("invalid_action", reason(e));
    }
  }

  async saveSource(id: ReviewId, path: string, revision: string, text: string, subject?: string): Promise<Result<{ sha: string }>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<{ sha: string }>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#reads.liveOf(review, project, true);
      const folder = live.tipCheckout;
      if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") return fail("invalid_action", "This is someone else’s review. Leave a comment to suggest an edit.");
      if (!folder) return fail("invalid_action", "Check out the reviewed branch before saving here.");
      try {
        const result = await this.#ctx.store.coordination.withCheckout(folder, `Edit ${path} in ${id}`, () =>
          commitSource({ folder, review: id, branch: review.tip, path, live }, revision, text,
            () => this.#reads.stillCurrent(review, project, live), subject,
            (sha,parent)=>this.#ctx.store.records.set(id,"proposed",sha,{kind:"editor",paths:[path],parent})), id);
        this.#ctx.store.records.set(id, "edits", result.sha, { kind: "editor", paths: [path], parent: live.git.kind === "ok" ? live.git.tipSha : null });
        this.#ctx.store.records.set(id,"proposed",result.sha,null);
        return ok(result);
      } catch (e) {
        return fail("invalid_action", reason(e));
      } finally {
        this.#reads.invalidate(id);
        this.#ctx.changed(id);
      }
    });
  }
}
