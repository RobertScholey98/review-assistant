import type { ReviewId, ReviewView } from "../../core/types";

/** One response order per keyed workspace. A failed action owns its notice, but has no view to apply. */
export class ReviewResponses {
  readonly #review: ReviewId;
  #issued = 0;
  #applied = 0;
  #notice = 0;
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

  notice(ticket: number) {
    if (!this.active || ticket < this.#notice) return false;
    this.#notice = ticket;
    return true;
  }

  current(ticket: number) {
    return this.active && ticket >= this.#applied;
  }
}
