import type { DatabaseSync } from "node:sqlite";

export const VERIFICATION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS verification_run (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    plan TEXT NOT NULL,
    command TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    folder TEXT NOT NULL,
    branch TEXT NOT NULL,
    head TEXT NOT NULL,
    inputs TEXT NOT NULL,
    uncommitted INTEGER NOT NULL,
    outcome TEXT NOT NULL CHECK(outcome IN ('running','passed','failed','empty','timed_out','stopped','interrupted')),
    exit_code INTEGER,
    detail TEXT,
    changed_during_run INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    log TEXT NOT NULL DEFAULT '',
    CHECK((outcome = 'running') = (finished_at IS NULL))
  );
  CREATE INDEX IF NOT EXISTS verification_run_by_review ON verification_run(review_id, seq DESC);
  CREATE TABLE IF NOT EXISTS verification_choice (
    review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    plan TEXT NOT NULL,
    required INTEGER NOT NULL CHECK(required IN (0, 1)),
    set_aside TEXT,
    PRIMARY KEY(review_id, plan)
  );
`;

/**
 * Part of version 23. Each run gets its number among its command's runs in that review. Old runs are deleted, so
 * counting the rows does not say how many came after one a client saw. The runs that are kept are numbered from 1.
 * Running it again changes nothing.
 */
export function numberRuns(db: DatabaseSync): void {
  if (db.prepare("SELECT 1 FROM pragma_table_info('verification_run') WHERE name = 'n'").get() !== undefined) return;
  db.exec(`
    ALTER TABLE verification_run ADD COLUMN n INTEGER;
    UPDATE verification_run SET n = (SELECT count(*) FROM verification_run AS run
      WHERE run.review_id = verification_run.review_id AND run.plan = verification_run.plan AND run.seq <= verification_run.seq);
  `);
}
