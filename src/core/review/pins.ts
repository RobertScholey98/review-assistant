import type { ReviewId } from "../types";
import type { ReviewContext } from "./context";

/** Keeps the commits a review was read at, with refs under `refs/revdoc/<review>/`. See docs/v2/sync-records.md. */
export class ReviewPins {
  readonly #ctx: Pick<ReviewContext, "store" | "closed" | "log" | "inTurn">;

  constructor(ctx: Pick<ReviewContext, "store" | "closed" | "log" | "inTurn">) {
    this.#ctx = ctx;
  }

  /**
   * Writes the refs of a review's commits that have none yet, and stores what became of each. Called in the review's
   * turn, after the transaction that listed them. It never throws: a decision stands whether or not its commits are kept.
   */
  async hold(_id: ReviewId): Promise<void> {}

  /** Removes the refs of deleted reviews that are still there. Never throws. */
  async release(): Promise<void> {}

  /** At start: finishes what the last run left, and writes again each ref that has gone since. Never throws. */
  async sweep(): Promise<void> {}
}
