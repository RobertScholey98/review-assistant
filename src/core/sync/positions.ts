import type { DatabaseSync } from "node:sqlite";
import type { ReviewId } from "../types";
import type { ClientId } from "./client";
import { parsePlace, type ReadingPlace } from "./place";

/**
 * One client's position as it is stored. `place` is null when the stored words no longer read as a place. `order` is
 * the highest number the client has given a move in the review, or null when it has given none.
 */
export type PositionRow = { readonly client: ClientId; readonly place: ReadingPlace | null; readonly at: string; readonly order: number | null };

function storedPlace(json: string): ReadingPlace | null {
  try {
    return parsePlace(JSON.parse(json));
  } catch {
    return null;
  }
}

/** SQL only: one row for each client that has read in a review. The rows go with their review. */
export class PositionRows {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** The review's positions, newest first. */
  of(review: ReviewId): PositionRow[] {
    return this.#db.prepare("SELECT client, place_json, at, client_order FROM reading_position WHERE review_id = ? ORDER BY at DESC").all(review)
      .map((row) => ({
        client: String(row.client) as ClientId, place: storedPlace(String(row.place_json)), at: String(row.at),
        order: row.client_order == null ? null : Number(row.client_order),
      }));
  }

  /** Writes the client's place. A write with no number leaves the number the row holds. */
  save(review: ReviewId, client: ClientId, place: ReadingPlace, at: string, order: number | null): void {
    this.#db.prepare(`INSERT INTO reading_position(review_id, client, place_json, at, client_order) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(review_id, client) DO UPDATE SET place_json = excluded.place_json, at = excluded.at,
        client_order = coalesce(excluded.client_order, reading_position.client_order)`).run(review, client, JSON.stringify(place), at, order);
  }

  /** Takes a move's number where the move itself changes nothing, so that an earlier move is still told as late. */
  numbered(review: ReviewId, client: ClientId, order: number): void {
    this.#db.prepare("UPDATE reading_position SET client_order = ? WHERE review_id = ? AND client = ?").run(order, review, client);
  }
}
