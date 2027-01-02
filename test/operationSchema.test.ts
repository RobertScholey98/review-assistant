import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { coordinationMigrations } from "../src/core/coordination/schema";
import { REQUEST_SCHEMA } from "../src/core/requests/schema";
import { reviewMigrations } from "../src/core/storage/reviewSchema";
import type { Migration } from "../src/core/storage/step";
import { Store } from "../src/core/store";
import { DESKTOP, type ClientId } from "../src/core/sync/client";
import { EVENT_SCHEMA } from "../src/core/sync/eventSchema";
import { VERIFICATION_SCHEMA } from "../src/core/verification/schema";
import type { ProjectId, ReviewId } from "../src/core/types";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);

const id = "r_example1" as ReviewId;
const COLUMNS = ["client", "operation", "digest", "method", "path", "kind", "state", "outcome_json", "started_at", "ended_at"];

const columns = (db: DatabaseSync) => db.prepare("SELECT name FROM pragma_table_info('client_operation') ORDER BY cid").all().map((c) => c.name);
const indexes = (db: DatabaseSync) => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'client_operation' AND name NOT LIKE 'sqlite_%'").all().map((i) => i.name);
const version = (db: DatabaseSync) => db.prepare("PRAGMA user_version").get()?.user_version;
const copies = (path: string) => readdirSync(dirname(path)).filter((file) => file.startsWith("review.v"));

function read<T>(path: string, look: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return look(db);
  } finally {
    db.close();
  }
}

/**
 * A database as the build before step 21 left it, with a review in it. The steps run in the order the upgrade runs
 * them: the review's 17, the coordination journal, the verification tables, then 18 to 20.
 */
function beforeOperations(): string {
  const path = join(tempDir("review-v20-"), "review.db");
  const db = new DatabaseSync(path);
  try {
    const apply = (steps: readonly Migration[]) => {
      for (const step of steps) {
        if (typeof step === "string") db.exec(step);
        else step(db);
      }
    };
    apply(reviewMigrations);
    db.exec("CREATE TABLE coordination_version(only_row INTEGER PRIMARY KEY CHECK(only_row = 1), version INTEGER NOT NULL)");
    apply(coordinationMigrations);
    db.prepare("INSERT INTO coordination_version VALUES (1, ?)").run(coordinationMigrations.length);
    db.exec(VERIFICATION_SCHEMA);
    apply([REQUEST_SCHEMA, EVENT_SCHEMA]);
    db.exec(`PRAGMA user_version = 20;
      INSERT INTO project VALUES ('project','/example/repo/.git','/example/repo','Demo','then');
      INSERT INTO review(id,project_id,title,base,tip,created_at) VALUES ('r_example1','project','Review','main','feature','then');
      INSERT INTO request_operation VALUES ('r_example1','operation-1','digest','{"operation":"operation-1","entries":[]}','then');
      INSERT INTO ui_pref VALUES ('kept', 'true');`);
  } finally {
    db.close();
  }
  return path;
}

describe("the table of client operations", () => {
  it("is in a new database, with its index", () => {
    const path = join(tempDir("review-new-"), "review.db");
    new Store(path).close();
    expect(read(path, (db) => [version(db), columns(db), indexes(db)])).toEqual([24, COLUMNS, ["client_operation_started"]]);
    expect(copies(path)).toEqual([]);
  });

  it("is added to a database from before it, which keeps its data and a copy of itself", () => {
    const path = beforeOperations();
    expect(read(path, (db) => [version(db), columns(db)])).toEqual([20, []]);
    const store = new Store(path);
    try {
      expect(store.review(id)).toMatchObject({ id, title: "Review", base: "main", tip: "feature" });
      expect(store.project("project" as ProjectId)).toMatchObject({ name: "Demo" });
      // The receipt from before receipts named their client is the desktop's.
      expect(store.operations.receipted(id, DESKTOP, "operation-1")).toBe(true);
      expect(store.operations.receipted(id, "device-1" as ClientId, "operation-1")).toBe(false);
      expect(store.prefRows()).toEqual([{ key: "kept", json: "true" }]);
      // The new table takes a row at once.
      store.operations.begin({ client: DESKTOP, operation: "operation-2", digest: "d", method: "POST", path: "/v1/ui/prefs", kind: null }, "now");
      expect(store.operations.find(DESKTOP, "operation-2")).toMatchObject({ state: "running", outcome: null, startedAt: "now", endedAt: null });
    } finally {
      store.close();
    }
    expect(read(path, (db) => [version(db), columns(db), indexes(db)])).toEqual([24, COLUMNS, ["client_operation_started"]]);
    // The copy is the database as it was, and opening again makes no other.
    new Store(path).close();
    expect(copies(path)).toEqual(["review.v20.db"]);
    expect(read(join(dirname(path), "review.v20.db"), (db) => [version(db), columns(db), db.prepare("SELECT title FROM review").all().map((r) => r.title)])).toEqual([20, [], ["Review"]]);
    expect(read(path, (db) => db.prepare("SELECT operation, state FROM client_operation").all().map((r) => ({ ...r })))).toEqual([{ operation: "operation-2", state: "running" }]);
  });

  it("holds one row for each client and ID, in one of the four states", () => {
    const path = join(tempDir("review-rows-"), "review.db");
    new Store(path).close();
    const db = new DatabaseSync(path);
    try {
      const insert = db.prepare("INSERT INTO client_operation(client,operation,digest,method,path,state,started_at) VALUES (?,?,'d','POST','/p',?,'now')");
      for (const state of ["running", "applied", "done", "interrupted"]) insert.run("desktop", `operation-${state}`, state);
      insert.run("device-1", "operation-done", "done");
      expect(() => insert.run("desktop", "operation-done", "running")).toThrow(/UNIQUE|PRIMARY/i);
      expect(() => insert.run("desktop", "operation-other", "finished")).toThrow(/CHECK/i);
      expect(db.prepare("SELECT count(*) AS n FROM client_operation").get()?.n).toBe(5);
    } finally {
      db.close();
    }
  });
});
