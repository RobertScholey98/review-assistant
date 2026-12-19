import type { Failure, Result, ReviewId, ReviewView } from "../../core/types";

/** One response order per keyed workspace. A failed action owns its notice, but has no view to apply. */
export class ReviewResponses {
  readonly #review: ReviewId;
  #issued = 0;
  #applied = 0;
  #issuedAtNotice = 0;
  active = true;

  constructor(review: ReviewId) {
    this.#review = review;
  }

  issue() {
    return ++this.#issued;
  }

  get loaded() {
    return this.#applied > 0;
  }

  accept(ticket: number, data: ReviewView) {
    if (!this.active || ticket < this.#applied || data.review.id !== this.#review) return false;
    this.#applied = ticket;
    return true;
  }

  // Only a step started after the notice appeared may dismiss it. A passive
  // read can supersede a write's view without superseding its outcome.
  presented() {
    this.#issuedAtNotice = this.#issued;
  }

  complete(ticket: number, result: Result<ReviewView>, handlers: {
    apply: (view: ReviewView) => void;
    refuse: (error: Failure) => void;
    clearNotice: () => void;
  }): ReviewView | null {
    if (!result.ok) {
      // The app can route a refusal back to the review even after a remount.
      this.presented();
      handlers.refuse(result.error);
      return null;
    }
    if (this.active) {
      if (this.accept(ticket, result.data)) handlers.apply(result.data);
      if (ticket > this.#issuedAtNotice) handlers.clearNotice();
    }
    // The caller still needs the write receipt even if a fresher view won.
    return result.data;
  }

  current(ticket: number) {
    return this.active && ticket >= this.#applied;
  }
}
