import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../storage/step";
import { numberRuns } from "../verification/schema";
import { DESKTOP } from "./client";

const has = (db: DatabaseSync, table: string, column: string): boolean =>
  db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== undefined;

/**
 * A receipt says which write of which client it stands for. Until now it was found by review and ID alone, so a second
 * client that gave a write the same ID was answered with the first client's receipt. SQLite cannot change a table's
 * key, so the table is made again with the client in it. Every row there is was the desktop's.
 */
function receiptsByClient(db: DatabaseSync): void {
  if (has(db, "request_operation", "client")) return;
  db.exec(`
    CREATE TABLE request_operation_by_client(
      review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, client TEXT NOT NULL, operation TEXT NOT NULL, digest TEXT NOT NULL,
      receipt_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(review_id,client,operation)
    );
    INSERT INTO request_operation_by_client(review_id, client, operation, digest, receipt_json, created_at)
      SELECT review_id, '${DESKTOP}', operation, digest, receipt_json, created_at FROM request_operation;
    DROP TABLE request_operation;
    ALTER TABLE request_operation_by_client RENAME TO request_operation;
  `);
}

/**
 * The same for a send that was accepted: one for each review, client and ID. A send keeps its number, which the
 * entries chosen for it name. Dropping the old table deletes those entries with it, since they refer to it and foreign
 * keys cannot be turned off inside the upgrade's transaction. So they are set aside first and put back as they were.
 */
function sendsByClient(db: DatabaseSync): void {
  if (has(db, "accepted_send", "client")) return;
  db.exec(`
    CREATE TABLE accepted_send_by_client(
      id INTEGER PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, client TEXT NOT NULL, operation TEXT NOT NULL,
      state TEXT NOT NULL, selection_json TEXT NOT NULL, policy_json TEXT NOT NULL,
      plan TEXT, job INTEGER, round_n INTEGER, problem TEXT, created_at TEXT NOT NULL, UNIQUE(review_id,client,operation)
    );
    INSERT INTO accepted_send_by_client(id, review_id, client, operation, state, selection_json, policy_json, plan, job, round_n, problem, created_at)
      SELECT id, review_id, '${DESKTOP}', operation, state, selection_json, policy_json, plan, job, round_n, problem, created_at FROM accepted_send;
    CREATE TABLE selected_entry_kept AS SELECT review_id, chain_n, seq, batch FROM selected_entry;
    DROP TABLE accepted_send;
    ALTER TABLE accepted_send_by_client RENAME TO accepted_send;
    CREATE INDEX IF NOT EXISTS send_queue ON accepted_send(review_id,state,id);
    INSERT INTO selected_entry(review_id, chain_n, seq, batch) SELECT review_id, chain_n, seq, batch FROM selected_entry_kept;
    DROP TABLE selected_entry_kept;
  `);
}

/**
 * Version 23: what was right with one client and wrong with two. See docs/v2/sync.md.
 *
 * - `request_operation` and `accepted_send` gain `client` and are keyed by review, client and ID. The rows they hold
 *   become the desktop's, so a receipt the desktop was given before still answers the same ID.
 * - `reading_position` gains `client_order`: the highest number its client has given a move in that review, or NULL
 *   when it has given none. A write whose number is not higher is one that came late or twice.
 * - `verification_run` gains `n`, the run's number among its command's runs in that review. Old runs are deleted, so
 *   counting the rows does not say how many runs came after one a client saw. The runs that are kept are numbered from 1.
 *
 * Running it again changes nothing.
 */
export const CLIENT_SCHEMA = ((db) => {
  receiptsByClient(db);
  sendsByClient(db);
  if (!has(db, "reading_position", "client_order")) db.exec("ALTER TABLE reading_position ADD COLUMN client_order INTEGER");
  numberRuns(db);
}) satisfies Migration;
