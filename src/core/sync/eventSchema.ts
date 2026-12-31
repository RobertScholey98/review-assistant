import type { Migration } from "../storage/step";

/**
 * Version 20: the record of events a client can resume from, and where each client was reading. An event names its
 * review without a foreign key, since the event that says a review was deleted outlives the review.
 */
export const EVENT_SCHEMA: Migration = `
CREATE TABLE IF NOT EXISTS host_event(seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, review_id TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reading_position(
  review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE, client TEXT NOT NULL, place_json TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY(review_id, client)
);
`;
