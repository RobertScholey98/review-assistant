/**
 * The coordinator's own tables, beside the store's and versioned apart from them. None refers to the store's tables, so
 * a review can be deleted while a writer it started is still in its checkout.
 */
import type { DatabaseSync } from "node:sqlite";

const MIGRATIONS: readonly (string | ((db: DatabaseSync) => void))[] = [
  `
  CREATE TABLE coordination_operation(
    id INTEGER PRIMARY KEY AUTOINCREMENT, checkout TEXT NOT NULL, reason TEXT NOT NULL, token TEXT NOT NULL UNIQUE, pid INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','done','failed','interrupted')),
    head_before TEXT, head_after TEXT, dirty_json TEXT, error TEXT, started_at TEXT NOT NULL, ended_at TEXT);
  CREATE TABLE coordination_assignment(
    id INTEGER PRIMARY KEY AUTOINCREMENT, review_id TEXT NOT NULL, round_n INTEGER NOT NULL, checkout TEXT NOT NULL, branch TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','held','preparing','dispatching','working','unknown','unsent','attention','done','cancelled')),
    grouping TEXT NOT NULL, head TEXT NOT NULL, versions_json TEXT NOT NULL, sent_head TEXT, problem TEXT, guidance TEXT,
    fresh INTEGER NOT NULL DEFAULT 0, purge INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, ended_at TEXT);
  CREATE INDEX coordination_assignment_by_review ON coordination_assignment(review_id);
  CREATE INDEX coordination_assignment_by_checkout ON coordination_assignment(checkout, state);
  -- One writer for a checkout: the primary key is the rule.
  CREATE TABLE coordination_lease(
    checkout TEXT PRIMARY KEY, assignment_id INTEGER UNIQUE REFERENCES coordination_assignment(id), operation_id INTEGER UNIQUE REFERENCES coordination_operation(id),
    reason TEXT NOT NULL, since TEXT NOT NULL, CHECK((assignment_id IS NULL) <> (operation_id IS NULL)));
  CREATE TABLE coordination_request(
    review_id TEXT NOT NULL, chain_n INTEGER NOT NULL, seq INTEGER NOT NULL, round_n INTEGER, anchor_json TEXT NOT NULL, files_json TEXT, text TEXT NOT NULL,
    requested_at TEXT NOT NULL, head TEXT, versions_json TEXT, exact INTEGER NOT NULL DEFAULT 0,
    assignment_id INTEGER REFERENCES coordination_assignment(id), duplicate_json TEXT, outcome TEXT, reply_seq INTEGER, claim TEXT, commits_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY(review_id, chain_n, seq), CHECK((head IS NULL) = (versions_json IS NULL)));
  CREATE INDEX coordination_request_by_assignment ON coordination_request(assignment_id);
  CREATE TABLE coordination_attempt(
    assignment_id INTEGER NOT NULL REFERENCES coordination_assignment(id), n INTEGER NOT NULL, thread_n INTEGER, thread_id TEXT,
    head TEXT NOT NULL, versions_json TEXT NOT NULL, since_request_json TEXT NOT NULL, since_assignment_json TEXT NOT NULL, prompt TEXT NOT NULL,
    run_known INTEGER NOT NULL DEFAULT 0, known_run TEXT, ran INTEGER NOT NULL DEFAULT 0, result TEXT, leftovers_json TEXT NOT NULL DEFAULT '{}',
    started_at TEXT NOT NULL, ended_at TEXT, PRIMARY KEY(assignment_id, n));
  CREATE TABLE coordination_hold(
    id INTEGER PRIMARY KEY AUTOINCREMENT, assignment_id INTEGER NOT NULL REFERENCES coordination_assignment(id), kind TEXT NOT NULL, message TEXT NOT NULL,
    detail_json TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, resolution TEXT);
  CREATE UNIQUE INDEX coordination_hold_open ON coordination_hold(assignment_id) WHERE resolved_at IS NULL;
  -- Uncommitted content the app can account for. It stops counting once the file changes again.
  CREATE TABLE coordination_account(checkout TEXT NOT NULL, path TEXT NOT NULL, version TEXT, reason TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(checkout, path));
  CREATE TABLE coordination_effect(
    id INTEGER PRIMARY KEY AUTOINCREMENT, checkout TEXT NOT NULL, assignment_id INTEGER, attempt INTEGER, operation_id INTEGER, review_id TEXT,
    commit_sha TEXT, path TEXT NOT NULL, change TEXT NOT NULL, before_version TEXT, after_version TEXT, requests_json TEXT NOT NULL, at TEXT NOT NULL);
  CREATE UNIQUE INDEX coordination_effect_commit ON coordination_effect(checkout, commit_sha, path) WHERE commit_sha IS NOT NULL;
  CREATE INDEX coordination_effect_by_path ON coordination_effect(checkout, path);
  CREATE TABLE coordination_event(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, checkout TEXT, review_id TEXT, assignment_id INTEGER, attempt INTEGER,
    operation_id INTEGER, detail_json TEXT NOT NULL);
  CREATE INDEX coordination_event_by_review ON coordination_event(review_id);
  `,
  // An operation with a session state is a private session's, which goes on writing after the app closes.
  `
  ALTER TABLE coordination_operation ADD COLUMN session_state TEXT CHECK(session_state IN ('preparing','sending','working','unknown'));
  ALTER TABLE coordination_operation ADD COLUMN review_id TEXT;
  ALTER TABLE coordination_operation ADD COLUMN thread_id TEXT;
  ALTER TABLE coordination_operation ADD COLUMN run_id TEXT;
  ALTER TABLE coordination_operation ADD COLUMN known_run TEXT;
  `,
  // The run T3 named for an attempt, and the replies the app wrote from a commit.
  (db) => {
    addColumn(db, "coordination_attempt", "run_id", "TEXT");
    addColumn(db, "coordination_request", "recovered", "INTEGER NOT NULL DEFAULT 0");
  },
  // A request the user passed over while a writer had it, which nobody is to take up again once that writer stops.
  (db) => addColumn(db, "coordination_request", "passed_over", "INTEGER NOT NULL DEFAULT 0"),
];

function addColumn(db: DatabaseSync, table: string, column: string, type: string): void {
  if (db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) === undefined) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

export function createTables(db: DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS coordination_version(only_row INTEGER PRIMARY KEY CHECK(only_row = 1), version INTEGER NOT NULL)");
  const at = Number(db.prepare("SELECT version FROM coordination_version").get()?.version ?? 0);
  if (at > MIGRATIONS.length) throw new Error(`The coordination journal is at version ${at}, and this build reads up to version ${MIGRATIONS.length}. Update Review Assistant to open it.`);
  for (let v = at; v < MIGRATIONS.length; v += 1) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const step = MIGRATIONS[v] ?? "";
      if (typeof step === "string") db.exec(step);
      else step(db);
      db.prepare("INSERT INTO coordination_version VALUES (1, ?) ON CONFLICT DO UPDATE SET version = excluded.version").run(v + 1);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
