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
   *
   * `order` is the number the client gave this move, which it raises with every move. The host keeps the highest it
   * has taken from that client in that review. A write whose number is not higher was made before one the host already
   * has, or is that one again: it changes nothing, nobody is told, and the answer is the positions as they stand, which
   * tell the client the number the host holds. A write with no number is taken as the client's newest, as every write
   * was before there were numbers.
   */
  savePosition(id: ReviewId, client: ClientId, place: ReadingPlace, order: number | null = null): Result<ReadingPosition[]> {
    if (this.#ctx.found(id) === null) return this.#ctx.missing(id);
    const { store } = this.#ctx;
    const wrote = store.transaction((): boolean | "gone" => {
      const rows = store.positions.of(id);
      const held = rows.find((row) => row.client === client)?.order ?? null;
      // A late move is answered as one, also when its item has gone since it was made.
      if (order !== null && held !== null && order <= held) return false;
      if (place.item !== null && store.item(id, place.item) === null) return "gone";
      const newest = rows[0];
      if (newest !== undefined && newest.client === client && samePlace(newest.place, place)) {
        if (order !== null) store.positions.numbered(id, client, order);
        return false;
      }
      const now = this.#ctx.now().getTime();
      const at = newest === undefined ? now : Math.max(now, Date.parse(newest.at) + 1);
      store.positions.save(id, client, place, new Date(at).toISOString(), order);
      return true;
    });
    if (wrote === "gone") return fail("not_found", "This item is no longer in the review.");
    if (wrote) this.#ctx.emit({ kind: "position", review: id });
    return ok(this.#answer(id, client));
  }

  #answer(id: ReviewId, asking: ClientId): ReadingPosition[] {
    const { store } = this.#ctx;
    return store.positions.of(id).map(({ client, place, at, order }) => ({
      client,
      name: clientName(client, process.platform, store.devices.name(client)),
      mine: client === asking,
      // A place whose item has gone can't be opened. Its time still says which position is the newest.
      place: place === null || (place.item !== null && store.item(id, place.item) === null) ? null : place,
      at,
      // A client is told its own number, which it needs to go on from. It has no use for another's.
      ...(client === asking && order !== null && { order }),
    }));
  }
}
