import { existsSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { coordinationMigrations } from "../coordination/schema";
import { numberRuns, VERIFICATION_SCHEMA } from "../verification/schema";
import { REQUEST_SCHEMA } from "../requests/schema";
import { CLIENT_SCHEMA } from "../sync/clientSchema";
import { EVENT_SCHEMA } from "../sync/eventSchema";
import { OPERATION_SCHEMA } from "../sync/operationSchema";
import { RECORD_SCHEMA } from "../sync/recordSchema";
import { DEVICE_SCHEMA } from "../devices/schema";
import { reviewMigrations } from "./reviewSchema";
import type { Migration } from "./step";

// All features share user_version from 18 onward. Keep published steps in their original order.
const updates: readonly Migration[] = [
  // 18. Withdrawal events preserve the original request. Older builds would
  // dispatch it again, so they must refuse to open this database.
  "-- Withdrawal events in review_private",
  REQUEST_SCHEMA,
  // 20 to 22. What a second client needs: each step lives beside the code that owns it.
  EVENT_SCHEMA,
  OPERATION_SCHEMA,
  RECORD_SCHEMA,
  // 23. What was wrong with two clients: receipts and sends by client, the order of a client's moves, and a test run's number.
  CLIENT_SCHEMA,
  // 24. The paired phones, and whether the host listens for them (docs/v2/devices.md).
  DEVICE_SCHEMA,
];
const latest = reviewMigrations.length + updates.length;

/**
 * Saves the database as it is beside itself, before a migration that can't be undone: `review.v<version>.db`, or the
 * first `review.v<version>-<n>.db` that no file has. It is written under another name first, so a copy is whole or absent.
 */
function saveCopy(path: string, version: number): void {
  const ext = extname(path);
  const stem = join(dirname(path), `${basename(path, ext)}.v${version}`);
  const unfinished = `${stem}${ext}.tmp`;
  try {
    // VACUUM INTO refuses a file that exists, and one left under this name was never finished.
    rmSync(unfinished, { force: true });
    // VACUUM cannot run inside the migration transaction. A separate reader sees the
    // committed rows while BEGIN IMMEDIATE keeps other writers out until the upgrade ends.
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      reader.prepare("VACUUM INTO ?").run(unfinished);
    } finally {
      reader.close();
    }
    let copy = `${stem}${ext}`;
    for (let n = 1; existsSync(copy); n += 1) copy = `${stem}-${n}${ext}`;
    renameSync(unfinished, copy);
  } catch (e) {
    throw new Error(`revdoc couldn't save a copy of ${path} before bringing it up to date, so it left it as it was: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// Verification used to create these independently on first use, without a version counter. A build from while version 23
// was being written made the run table at that version without its number, so the column is looked for as well.
function hasVerification(db: DatabaseSync): boolean {
  return db.prepare(`SELECT count(*) AS n FROM sqlite_schema WHERE
    (type = 'table' AND name IN ('verification_run', 'verification_choice')) OR
    (type = 'index' AND name = 'verification_run_by_review' AND tbl_name = 'verification_run')`).get()?.n === 3
    && db.prepare("SELECT 1 FROM pragma_table_info('verification_run') WHERE name = 'n'").get() !== undefined;
}

function apply(db: DatabaseSync, steps: readonly Migration[]): void {
  for (const step of steps) {
    if (typeof step === "string") db.exec(step);
    else step(db);
  }
}

function pendingUpgrade(db: DatabaseSync, path: string) {
  const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  if (version > latest) {
    throw new Error(
      `${path} was written by a newer revdoc. Its data is at version ${version}, and this build reads up to version ${latest}. Update revdoc to open it.`,
    );
  }
  const hasJournal = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'coordination_version'").get();
  const journal = hasJournal ? Number(db.prepare("SELECT version FROM coordination_version").get()?.version ?? 0) : 0;
  if (journal > coordinationMigrations.length) {
    throw new Error(`The coordination journal is at version ${journal}, and this build reads up to version ${coordinationMigrations.length}. Update revdoc to open it.`);
  }
  if (version < 0 || !Number.isInteger(journal) || journal < 0) throw new Error("Invalid revdoc database version.");

  const needsVerification = !hasVerification(db);
  if (version === latest && journal === coordinationMigrations.length && !needsVerification) return null;
  return { version, journal, needsVerification };
}

/** Check every published version before writing. One backup and one transaction cover the whole file. */
export function migrate(db: DatabaseSync, path: string, verifyDispositions?: () => void): void {
  const pending = pendingUpgrade(db, path);
  db.exec("PRAGMA foreign_keys = ON;");
  if (pending) upgrade(db, path, verifyDispositions);
  db.exec("PRAGMA journal_mode = WAL;");
}

function upgrade(db: DatabaseSync, path: string, verifyDispositions?: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another opener may have finished the upgrade since preflight. Plan the actual work under the lock.
    const pending = pendingUpgrade(db, path);
    if (!pending) {
      db.exec("COMMIT");
      return;
    }
    const { version, journal, needsVerification } = pending;
    if (path !== ":memory:" && (version > 0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())) {
      saveCopy(path, version);
    }
    apply(db, reviewMigrations.slice(version));
    if (journal < coordinationMigrations.length) {
      db.exec("CREATE TABLE IF NOT EXISTS coordination_version(only_row INTEGER PRIMARY KEY CHECK(only_row = 1), version INTEGER NOT NULL)");
      apply(db, coordinationMigrations.slice(journal));
      db.prepare("INSERT INTO coordination_version VALUES (1, ?) ON CONFLICT DO UPDATE SET version = excluded.version").run(coordinationMigrations.length);
    }
    if (needsVerification) {
      db.exec(VERIFICATION_SCHEMA);
      // A database at version 23 or later gets no step that numbers the runs of these tables.
      numberRuns(db);
      if (!hasVerification(db)) throw new Error("Could not create the verification tables and index.");
    }
    apply(db, updates.slice(Math.max(0, version - reviewMigrations.length)));
    if (version < 19) verifyDispositions?.();
    db.exec(`PRAGMA user_version = ${latest}`);
    db.exec("COMMIT");
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
}
