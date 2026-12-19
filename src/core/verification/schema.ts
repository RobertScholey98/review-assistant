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
