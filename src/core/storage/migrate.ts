import { existsSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { coordinationMigrations } from "../coordination/schema";
import { VERIFICATION_SCHEMA } from "../verification/schema";
import { reviewMigrations } from "./reviewSchema";

type Migration = string | ((db: DatabaseSync) => void);

// All features share user_version from 18 onward. Keep published steps in their original order.
const updates: readonly Migration[] = [];
const latest = reviewMigrations.length + updates.length;

/**
 * Saves the database as it is beside itself, before a migration that can't be undone: `review.v<version>.db`, or the
 * first `review.v<version>-<n>.db` that no file has. It is written under another name first, so a copy is whole or absent.
 */
function saveCopy(db: DatabaseSync, path: string, version: number): void {
  const ext = extname(path);
  const stem = join(dirname(path), `${basename(path, ext)}.v${version}`);
  const unfinished = `${stem}${ext}.tmp`;
  try {
    // VACUUM INTO refuses a file that exists, and one left under this name was never finished.
    rmSync(unfinished, { force: true });
    db.prepare("VACUUM INTO ?").run(unfinished);
    let copy = `${stem}${ext}`;
    for (let n = 1; existsSync(copy); n += 1) copy = `${stem}-${n}${ext}`;
    renameSync(unfinished, copy);
  } catch (e) {
    throw new Error(`Review Assistant couldn't save a copy of ${path} before bringing it up to date, so it left it as it was: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// Verification used to create these independently on first use, without a version counter.
function hasVerification(db: DatabaseSync): boolean {
  return db.prepare(`SELECT count(*) AS n FROM sqlite_schema WHERE
    (type = 'table' AND name IN ('verification_run', 'verification_choice')) OR
    (type = 'index' AND name = 'verification_run_by_review' AND tbl_name = 'verification_run')`).get()?.n === 3;
}

function apply(db: DatabaseSync, steps: readonly Migration[]): void {
  for (const step of steps) {
    if (typeof step === "string") db.exec(step);
    else step(db);
  }
}

function versions(db: DatabaseSync, path: string) {
  const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  if (version > latest) {
    throw new Error(
      `${path} was written by a newer Review Assistant. Its data is at version ${version}, and this build reads up to version ${latest}. Update Review Assistant to open it.`,
    );
  }
  const hasJournal = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'coordination_version'").get();
  const journal = hasJournal ? Number(db.prepare("SELECT version FROM coordination_version").get()?.version ?? 0) : 0;
  if (journal > coordinationMigrations.length) {
    throw new Error(`The coordination journal is at version ${journal}, and this build reads up to version ${coordinationMigrations.length}. Update Review Assistant to open it.`);
  }
  if (version < 0 || !Number.isInteger(journal) || journal < 0) throw new Error("Invalid Review Assistant database version.");

  return { version, journal };
}

/** Check every published version before writing. One backup and one transaction cover the whole file. */
export function migrate(db: DatabaseSync, path: string): void {
  const { version, journal } = versions(db, path);
  const needsVerification = version <= reviewMigrations.length && !hasVerification(db);
  const pending = version < latest || journal < coordinationMigrations.length || needsVerification;
  if (pending && path !== ":memory:" && (version > 0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())) {
    saveCopy(db, path, version);
  }
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  if (!pending) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have migrated the file while VACUUM INTO was copying it.
    const locked = versions(db, path);
    if (locked.version !== version || locked.journal !== journal) throw new Error("Database versions changed during startup. Reopen Review Assistant.");
    apply(db, reviewMigrations.slice(version));
    if (journal < coordinationMigrations.length) {
      db.exec("CREATE TABLE IF NOT EXISTS coordination_version(only_row INTEGER PRIMARY KEY CHECK(only_row = 1), version INTEGER NOT NULL)");
      apply(db, coordinationMigrations.slice(journal));
      db.prepare("INSERT INTO coordination_version VALUES (1, ?) ON CONFLICT DO UPDATE SET version = excluded.version").run(coordinationMigrations.length);
    }
    if (needsVerification) {
      db.exec(VERIFICATION_SCHEMA);
      if (!hasVerification(db)) throw new Error("Could not create the verification tables and index.");
    }
    apply(db, updates.slice(Math.max(0, version - reviewMigrations.length)));
    db.exec(`PRAGMA user_version = ${latest}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
