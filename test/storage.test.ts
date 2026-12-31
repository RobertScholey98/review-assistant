import { mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { reviewMigrations } from "../src/core/storage/reviewSchema";
import { requestState } from "../src/core/review/requests";
import { Reviews } from "../src/core/reviews";
import { migrate } from "../src/core/storage/migrate";
import { Store } from "../src/core/store";
import type { ChainN, ProjectId, ReviewId } from "../src/core/types";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);
const id = "r_example1" as ReviewId;

function prepare(sql: string): string {
  const path = join(tempDir("review-storage-"), "review.db");
  new Store(path).close();
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  return path;
}

function state(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      review: db.prepare("PRAGMA user_version").get()?.user_version,
      journal: db.prepare("SELECT version FROM coordination_version").get()?.version,
      resolutions: !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'v1_resolution'").get(),
      passedOver: !!db.prepare("SELECT 1 FROM pragma_table_info('coordination_request') WHERE name = 'passed_over'").get(),
      verification: !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'verification_run_by_review'").get(),
    };
  } finally {
    db.close();
  }
}

const oldReview = "DROP TABLE v1_resolution; PRAGMA user_version = 16;";
const oldJournal = "ALTER TABLE coordination_request DROP COLUMN passed_over; UPDATE coordination_version SET version = 3;";
const noIndex = "DROP INDEX verification_run_by_review;";
const copies = (path: string) => readdirSync(dirname(path)).filter(file => file.startsWith("review.v"));
const current = { review: 22, journal: 5, resolutions: true, passedOver: true, verification: true };

// Commit from a second connection at the exact boundary between preflight and BEGIN.
function writeBeforeLock(path: string, change: string): void {
  class LateWrite extends DatabaseSync {
    override exec(sql: string): void {
      if (sql === "BEGIN IMMEDIATE") {
        const writer = new DatabaseSync(path);
        try {
          writer.exec(change);
        } finally {
          writer.close();
        }
      }
      super.exec(sql);
    }
  }
  const db = new LateWrite(path);
  try {
    migrate(db, path);
  } finally {
    db.close();
  }
}

it("W4 · rechecks v18 dispositions against their exact delivery records on upgrade", () => {
  const historical = (disposition?: string) => {
    const path = join(tempDir("review-v18-"), "review.db");
    const db = new DatabaseSync(path);
    try {
      for (const migration of reviewMigrations) db.exec(migration);
      db.exec(`PRAGMA user_version=18;
        INSERT INTO project VALUES ('project','/example/repo/.git','/example/repo','Demo','then');
        INSERT INTO review(id,project_id,title,base,tip,created_at) VALUES ('r_example1','project','Review','main','feature','then');
        INSERT INTO round(review_id,n,created_at,sent_at) VALUES ('r_example1',1,'then','now');
        INSERT INTO chain(review_id,n,created_at,approved_at) VALUES ('r_example1',1,'then','now');
        INSERT INTO chain_entry(review_id,chain_n,seq,who,kind,text,round_n,created_at)
          VALUES ('r_example1',1,1,'user','request','Inspect the change',1,'then')`);
      if (disposition) db.prepare("INSERT INTO review_private VALUES(?,'disposition','1',?)").run(id,JSON.stringify(disposition));
    } finally { db.close(); }
    return path;
  };
  const reference = new Store(historical());
  const exact = requestState(reference,reference.chain(id,1 as ChainN)!).disposition;
  reference.close();
  for (const disposition of [exact, "superseded"]) {
    const path = historical(disposition);
    for (let i=0;i<2;i++) {
      const upgraded = new Store(path);
      try {
        const facts = requestState(upgraded,upgraded.chain(id,1 as ChainN)!);
        expect(facts.parts.map(p=>p.state)).toEqual([disposition === exact ? "resolved" : "open"]);
        expect(!!facts.outstanding).toBe(disposition !== exact);
      } finally { upgraded.close(); }
    }
  }
});

describe("one migration transaction for the review database", () => {
  it.each([
    ["writer protection", "ALTER TABLE coordination_attempt DROP COLUMN protected_json; ALTER TABLE coordination_attempt DROP COLUMN checkout_problem; UPDATE coordination_version SET version = 4;"],
    ["independent requests", "PRAGMA user_version = 18;"],
    ["withdrawal events", "PRAGMA user_version = 17;"],
    ["coordination only", oldJournal],
    ["incomplete verification", noIndex],
    ["all three", oldReview + oldJournal + noIndex],
  ])("saves one original copy and reopens without another upgrade (%s)", (_, sql) => {
    const path = prepare(sql);
    const before = state(path);
    new Store(path).close();
    expect(state(path)).toEqual(current);
    const upgraded = new DatabaseSync(path, { readOnly: true });
    expect(upgraded.prepare("SELECT 1 FROM pragma_table_info('coordination_attempt') WHERE name = 'protected_json'").get()).toBeDefined();
    upgraded.close();
    new Store(path).close();
    const copy = `review.v${before.review}.db`;
    expect(copies(path)).toEqual([copy]);
    expect(state(join(dirname(path), copy))).toEqual(before);
  });

  it("refuses a newer journal before updating an older review schema", () => {
    const path = prepare(oldReview + "UPDATE coordination_version SET version = 99;");
    const before = state(path);
    expect(() => new Store(path)).toThrow(/coordination journal is at version 99/);
    expect(state(path)).toEqual(before);
    expect(copies(path)).toEqual([]);
  });

  it("rolls back both earlier schemas if the verification step fails", () => {
    const path = prepare(oldReview + oldJournal + noIndex + "CREATE TABLE verification_run_by_review(id INTEGER);");
    const before = state(path);
    expect(() => new Store(path)).toThrow(/verification_run_by_review/);
    expect(state(path)).toEqual(before);
    expect(state(join(dirname(path), "review.v16.db"))).toEqual(before);
  });

  it("takes a fresh backup on retry and preserves the reason SQLite rolled back", () => {
    const path = prepare(oldJournal + `
      CREATE TRIGGER refuse_upgrade BEFORE UPDATE ON coordination_version
      BEGIN SELECT RAISE(ROLLBACK, 'journal refuses update'); END;
    `);
    const before = state(path);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(() => new Store(path)).toThrow("journal refuses update");
      expect(state(path)).toEqual(before);
    }
    expect(copies(path).sort()).toEqual(["review.v22-1.db", "review.v22.db"]);
  });

  it("backs up data written between preflight and obtaining the migration lock", () => {
    const path = prepare(noIndex);
    writeBeforeLock(path, "INSERT INTO ui_pref VALUES ('late', 'true')");
    const copy = new DatabaseSync(join(dirname(path), "review.v22.db"), { readOnly: true });
    try {
      expect(copy.prepare("SELECT value_json FROM ui_pref WHERE key = 'late'").get()?.value_json).toBe("true");
    } finally {
      copy.close();
    }
  });

  it("rechecks compatibility under the lock if another process upgraded first", () => {
    const path = prepare(noIndex);
    expect(() => writeBeforeLock(path, "PRAGMA user_version = 99")).toThrow(/newer revdoc/);
    expect(state(path).review).toBe(99);
    expect(copies(path)).toEqual([]);
  });

  it("backs up an unversioned file with existing content", () => {
    const path = join(tempDir("review-unversioned-"), "review.db");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE previous(id INTEGER PRIMARY KEY); INSERT INTO previous VALUES (42)");
    db.close();
    new Store(path).close();
    const copy = new DatabaseSync(join(dirname(path), "review.v0.db"), { readOnly: true });
    try {
      expect(copy.prepare("SELECT id FROM previous").get()?.id).toBe(42);
    } finally {
      copy.close();
    }
  });

  it("refuses a verification index that belongs to another table", () => {
    const path = prepare(oldReview + noIndex + "CREATE INDEX verification_run_by_review ON review(id);");
    expect(() => new Store(path)).toThrow("Could not create the verification tables and index.");
    expect(state(path).review).toBe(16);
  });

  it("leaves an old journal alone when its backup cannot be made", () => {
    const path = prepare(oldJournal);
    const before = state(path);
    mkdirSync(join(dirname(path), "review.v22.db.tmp"));
    expect(() => new Store(path)).toThrow(/couldn't save a copy/);
    expect(state(path)).toEqual(before);
  });
});

function seeded(path: string) {
  const projectId = "p" as ProjectId;
  const store = new Store(path);
  store.upsertProject({ id: projectId, repoGit: ".git", repoPath: ".", name: "p" }, "start");
  store.insertReview({ id, projectId, title: "Review", base: "main", tip: "topic", createdAt: "start", settledAt: null });
  return store;
}

it("recovers unfinished runs at app startup without interrupting a run when a second reader opens", async () => {
  const home = tempDir("review-recovery-");
  const dbPath = join(home, "review.db");
  const writer = seeded(dbPath);
  try {
    writer.runHistory.start("run", id, "test", "command", [], { folder: home, branch: "topic", head: "abc", inputs: "", uncommitted: 0 });
    const reader = new Store(dbPath);
    try {
      expect(reader.runHistory.runs(id)[0]?.outcome).toBe("running");
    } finally {
      reader.close();
    }
  } finally {
    writer.close();
  }
  const app = Reviews.open({ dbPath, blobsDir: join(home, "images"), bridge: new FakeRuntime(), log: () => undefined });
  await app.close();
  const reopened = new Store(dbPath);
  try {
    expect(reopened.runHistory.runs(id)[0]?.outcome).toBe("interrupted");
  } finally {
    reopened.close();
  }
  expect(copies(dbPath)).toEqual([]);
});

it("keeps private JSON keys and values across transactions, reopen and review deletion", () => {
  const path = join(tempDir("review-records-"), "review.db");
  const store = seeded(path);
  try {
    store.records.set(id, "settings", "ownership", "peer");
    store.records.set(id, "impact", "change/page", { reopen: false });
    expect(() => store.transaction(() => {
      store.records.set(id, "settings", "ownership", "mine");
      store.records.set(id, "impact", "change/page", null);
      throw new Error("undo");
    })).toThrow("undo");
  } finally {
    store.close();
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    expect(db.prepare("SELECT namespace, name, value_json FROM review_private WHERE review_id = ? ORDER BY namespace").all(id)).toEqual([
      { namespace: "impact", name: "change/page", value_json: '{"reopen":false}' },
      { namespace: "settings", name: "ownership", value_json: '"peer"' },
    ]);
  } finally {
    db.close();
  }
  const reopened = new Store(path);
  try {
    expect(reopened.records.get(id, "settings", "ownership")).toBe("peer");
    expect(reopened.records.all(id, "impact").get("change/page")).toEqual({ reopen: false });
    reopened.records.set(id, "impact", "change/page", null);
    expect(reopened.records.all(id, "impact").size).toBe(0);
    reopened.deleteReview(id);
    expect(reopened.records.get(id, "settings", "ownership")).toBeNull();
  } finally {
    reopened.close();
  }
});
