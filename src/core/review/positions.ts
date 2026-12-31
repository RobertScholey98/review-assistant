import type { ClientId } from "../sync/client";
import { clientName } from "../sync/clientName";
import { samePlace, type ReadingPlace, type ReadingPosition } from "../sync/place";
import { fail, ok, type Result, type ReviewId } from "../types";
import type { ReviewContext } from "./context";

/** Where each client was last reading in a review, so another client can offer to continue from there. */
export class ReviewPositions {
  readonly #ctx: ReviewContext;

  constructor(ctx: ReviewContext) {
    this.#ctx = ctx;
  }

  /** Every client's position in the review, newest first, as `client` is to be told of them. */
  positions(id: ReviewId, client: ClientId): Result<ReadingPosition[]> {
    return this.#ctx.found(id) === null ? this.#ctx.missing(id) : ok(this.#answer(id, client));
  }

  /**
   * Writes where `client` is reading and answers every position. No two positions of a review share a time, and a
   * later write is always the newer one, whatever the clock did in between. The place the client already has, while
   * that is the newest of the review, is not written again and nobody is told.
   */
  savePosition(id: ReviewId, client: ClientId, place: ReadingPlace): Result<ReadingPosition[]> {
    if (this.#ctx.found(id) === null) return this.#ctx.missing(id);
    const { store } = this.#ctx;
    if (place.item !== null && store.item(id, place.item) === null) return fail("not_found", "This item is no longer in the review.");
    const wrote = store.transaction(() => {
      const newest = store.positions.of(id)[0];
      if (newest !== undefined && newest.client === client && samePlace(newest.place, place)) return false;
      const now = this.#ctx.now().getTime();
      const at = newest === undefined ? now : Math.max(now, Date.parse(newest.at) + 1);
      store.positions.save(id, client, place, new Date(at).toISOString());
      return true;
    });
    if (wrote) this.#ctx.emit({ kind: "position", review: id });
    return ok(this.#answer(id, client));
  }

  #answer(id: ReviewId, asking: ClientId): ReadingPosition[] {
    const { store } = this.#ctx;
    return store.positions.of(id).map(({ client, place, at }) => ({
      client,
      name: clientName(client, process.platform),
      mine: client === asking,
      // A place whose item has gone can't be opened. Its time still says which position is the newest.
      place: place === null || (place.item !== null && store.item(id, place.item) === null) ? null : place,
      at,
    }));
  }
}
