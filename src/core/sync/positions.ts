import type { DatabaseSync } from "node:sqlite";
import type { ReviewId } from "../types";
import type { ClientId } from "./client";
import { parsePlace, type ReadingPlace } from "./place";

/** One client's position as it is stored. `place` is null when the stored words no longer read as a place. */
export type PositionRow = { readonly client: ClientId; readonly place: ReadingPlace | null; readonly at: string };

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
    return this.#db.prepare("SELECT client, place_json, at FROM reading_position WHERE review_id = ? ORDER BY at DESC").all(review)
      .map((row) => ({ client: String(row.client) as ClientId, place: storedPlace(String(row.place_json)), at: String(row.at) }));
  }

  save(review: ReviewId, client: ClientId, place: ReadingPlace, at: string): void {
    this.#db.prepare(`INSERT INTO reading_position(review_id, client, place_json, at) VALUES (?, ?, ?, ?)
      ON CONFLICT(review_id, client) DO UPDATE SET place_json = excluded.place_json, at = excluded.at`).run(review, client, JSON.stringify(place), at);
  }
}
