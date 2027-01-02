import { DatabaseSync } from "node:sqlite";

/**
 * Takes back what version 23 did, with the rows kept: the receipts and the accepted sends lose their client and are
 * keyed by review and ID alone, a reading position loses the order its client gave it, and a test run loses its number.
 * Foreign keys are off while it runs, so dropping the table of sends takes no selected entry with it.
 */
const UNDO_23 = `
CREATE TABLE request_operation_22(
  review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, operation TEXT NOT NULL, digest TEXT NOT NULL,
  receipt_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(review_id,operation)
);
INSERT INTO request_operation_22 SELECT review_id, operation, digest, receipt_json, created_at FROM request_operation;
DROP TABLE request_operation;
ALTER TABLE request_operation_22 RENAME TO request_operation;
CREATE TABLE accepted_send_22(
  id INTEGER PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, operation TEXT NOT NULL,
  state TEXT NOT NULL, selection_json TEXT NOT NULL, policy_json TEXT NOT NULL,
  plan TEXT, job INTEGER, round_n INTEGER, problem TEXT, created_at TEXT NOT NULL, UNIQUE(review_id,operation)
);
INSERT INTO accepted_send_22 SELECT id, review_id, operation, state, selection_json, policy_json, plan, job, round_n, problem, created_at FROM accepted_send;
DROP TABLE accepted_send;
ALTER TABLE accepted_send_22 RENAME TO accepted_send;
CREATE INDEX send_queue ON accepted_send(review_id,state,id);
ALTER TABLE reading_position DROP COLUMN client_order;
ALTER TABLE verification_run DROP COLUMN n;
PRAGMA user_version = 22;
`;

/** Puts a database that this build made back as the build before version 23 left it. */
export function backToVersion22(path: string): void {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  try {
    db.exec(UNDO_23);
  } finally {
    db.close();
  }
}
