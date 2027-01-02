import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { Reviews } from "../src/core/reviews";
import { reviewMigrations } from "../src/core/storage/reviewSchema";
import { Store } from "../src/core/store";
import { CLIENT_SCHEMA } from "../src/core/sync/clientSchema";
import { DEVICE_SCHEMA } from "../src/core/devices/schema";
import { RECORD_SCHEMA } from "../src/core/sync/recordSchema";
import type { ItemId, ReviewId, ThreadN } from "../src/core/types";
import { checkReviewHome, dbFile, reviewHome } from "../src/server/appData";
import { readV1Archive } from "../src/server/v1";
import { startServer } from "../src/server/index";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, makeReviewedRepo, tempDir } from "./helpers";
import { backToVersion22 } from "./olderData";

afterAll(disposeTemps);

/** The tables as v0.1 made them, when the app still kept what T3 said of each thread. */
const V1 = `
  CREATE TABLE project(id TEXT PRIMARY KEY, repo_git TEXT NOT NULL UNIQUE, repo_path TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE review(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project, title TEXT NOT NULL, base TEXT NOT NULL,
    tip TEXT NOT NULL, created_at TEXT NOT NULL, archived_at TEXT);
  CREATE TABLE chapter(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, title TEXT NOT NULL, blurb TEXT NOT NULL,
    PRIMARY KEY(review_id, n));
  CREATE TABLE item(review_id TEXT NOT NULL REFERENCES review, id TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(review_id, id));
  CREATE TABLE item_revision(review_id TEXT NOT NULL, item_id TEXT NOT NULL, n INTEGER NOT NULL, hash TEXT NOT NULL,
    content_json TEXT NOT NULL, described_rev TEXT, thread_n INTEGER, note TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, item_id, n));
  CREATE TABLE verdict(review_id TEXT NOT NULL, item_id TEXT NOT NULL, rev TEXT, at TEXT NOT NULL, PRIMARY KEY(review_id, item_id));
  CREATE TABLE draft(review_id TEXT NOT NULL, item_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(review_id, item_id));
  CREATE TABLE thread(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, item_id TEXT, purpose TEXT, thread_id TEXT,
    title TEXT NOT NULL, message TEXT, mode TEXT NOT NULL, branch TEXT, start_sha TEXT,
    state TEXT NOT NULL CHECK(state IN ('starting','started','start_failed','closed')), error TEXT,
    snapshot_json TEXT, lost_at TEXT, check_error TEXT, checked_at TEXT,
    created_at TEXT NOT NULL, closed_at TEXT, active_at TEXT NOT NULL, PRIMARY KEY(review_id, n));
  CREATE INDEX thread_by_t3 ON thread(thread_id);
  CREATE TABLE note(review_id TEXT NOT NULL, thread_n INTEGER NOT NULL, seq INTEGER NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY(review_id, thread_n, seq));
  CREATE TABLE blob(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE ui_pref(key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
  PRAGMA user_version = 1;
`;

/**
 * The tables as the build before settling left them, at version 2: v0.1's without what T3 said of each thread, and with
 * the thread's link.
 */
const V2 = `
  CREATE TABLE project(id TEXT PRIMARY KEY, repo_git TEXT NOT NULL UNIQUE, repo_path TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE review(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project, title TEXT NOT NULL, base TEXT NOT NULL,
    tip TEXT NOT NULL, created_at TEXT NOT NULL, archived_at TEXT);
  CREATE TABLE chapter(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, title TEXT NOT NULL, blurb TEXT NOT NULL,
    PRIMARY KEY(review_id, n));
  CREATE TABLE item(review_id TEXT NOT NULL REFERENCES review, id TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(review_id, id));
  CREATE TABLE item_revision(review_id TEXT NOT NULL, item_id TEXT NOT NULL, n INTEGER NOT NULL, hash TEXT NOT NULL,
    content_json TEXT NOT NULL, described_rev TEXT, thread_n INTEGER, note TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, item_id, n));
  CREATE TABLE verdict(review_id TEXT NOT NULL, item_id TEXT NOT NULL, rev TEXT, at TEXT NOT NULL, PRIMARY KEY(review_id, item_id));
  CREATE TABLE draft(review_id TEXT NOT NULL, item_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(review_id, item_id));
  CREATE TABLE thread(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, item_id TEXT, purpose TEXT, thread_id TEXT,
    title TEXT NOT NULL, message TEXT, mode TEXT NOT NULL, branch TEXT, start_sha TEXT,
    state TEXT NOT NULL CHECK(state IN ('starting','started','start_failed','closed')), error TEXT,
    created_at TEXT NOT NULL, closed_at TEXT, active_at TEXT NOT NULL, link TEXT, PRIMARY KEY(review_id, n));
  CREATE INDEX thread_by_t3 ON thread(thread_id);
  CREATE TABLE blob(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE ui_pref(key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
  PRAGMA user_version = 2;
`;

/** The tables as the build before reading orders left them, at version 3: version 2's, with a review's `settled_at`. */
const V3 = `
  CREATE TABLE project(id TEXT PRIMARY KEY, repo_git TEXT NOT NULL UNIQUE, repo_path TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE review(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project, title TEXT NOT NULL, base TEXT NOT NULL,
    tip TEXT NOT NULL, created_at TEXT NOT NULL, settled_at TEXT);
  CREATE TABLE chapter(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, title TEXT NOT NULL, blurb TEXT NOT NULL,
    PRIMARY KEY(review_id, n));
  CREATE TABLE item(review_id TEXT NOT NULL REFERENCES review, id TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(review_id, id));
  CREATE TABLE item_revision(review_id TEXT NOT NULL, item_id TEXT NOT NULL, n INTEGER NOT NULL, hash TEXT NOT NULL,
    content_json TEXT NOT NULL, described_rev TEXT, thread_n INTEGER, note TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, item_id, n));
  CREATE TABLE verdict(review_id TEXT NOT NULL, item_id TEXT NOT NULL, rev TEXT, at TEXT NOT NULL, PRIMARY KEY(review_id, item_id));
  CREATE TABLE draft(review_id TEXT NOT NULL, item_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(review_id, item_id));
  CREATE TABLE thread(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, item_id TEXT, purpose TEXT, thread_id TEXT,
    title TEXT NOT NULL, message TEXT, mode TEXT NOT NULL, branch TEXT, start_sha TEXT,
    state TEXT NOT NULL CHECK(state IN ('starting','started','start_failed','closed')), error TEXT,
    created_at TEXT NOT NULL, closed_at TEXT, active_at TEXT NOT NULL, link TEXT, PRIMARY KEY(review_id, n));
  CREATE INDEX thread_by_t3 ON thread(thread_id);
  CREATE TABLE blob(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE ui_pref(key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
  PRAGMA user_version = 3;
`;

const REVIEW = "r_8f2k3a" as ReviewId;
/** A second review, which the user put away on `LATER` in the build before this one. */
const SHELVED = "r_3m9x1c" as ReviewId;
const AT = "2026-01-01T00:00:00.000Z";
const T3 = (n: number) => `5a000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LINK = `https://app.t3.codes/threads/p/${T3(1)}`;
const SNAPSHOT = JSON.stringify({ thread: { threadId: T3(1), projectId: "p", title: "Seen in T3", link: LINK, status: "completed" }, messages: [{ role: "assistant", runId: "run:1", text: "Done." }] });

/** What v0.1 held besides threads: an item with its words, the user's verdict on it and what they had typed, and a worktree thread of the item that they closed. */
const ITEM = "app-constants";
const LATER = "2026-01-02T00:00:00.000Z";
/** Between `AT` and `LATER`, when the user closed a thread of the review they then put away. */
const NOON = "2026-01-01T12:00:00.000Z";
const START_ERROR = "t3 did not answer within 15 s";
/** What a start reads once the app has closed before T3 answered it. */
const UNANSWERED = "revdoc closed before it could confirm the session started. Check Work before retrying.";
const CONTENT = JSON.stringify({
  chapter: 1,
  title: "Constants grow a fourth",
  visible: true,
  ruling: "not-ruled",
  partly: false,
  summary: "What changed.",
  history: null,
  quotes: [],
  notRuled: [],
  pros: [],
  cons: [],
  open: [],
  excerpts: [],
  tests: [],
  arch: null,
  shots: [],
  noShots: null,
  files: ["src/app.ts", "src/added.ts"],
});
/** How CONTENT reads back now: an item written before items said why reads with that field and the evidence fields empty. */
const READ_BACK = { ...JSON.parse(CONTENT), why: null, steps: null, evidenceLead: null, noEvidence: null, fileNotes: {}, sections: [] };
/** The hash a build from before items said why gave CONTENT, as `contentHash` at commit f8fd3de computes it. */
const HASH_BEFORE_WHY = "74a7631e7fca7f857c394be23b40109a2e99286f0382da04b0d70f070cc4e852";
const REVISION = { review_id: REVIEW, item_id: ITEM, n: 1, hash: "c0ffee", content_json: CONTENT, described_rev: "0123456789abcdef0123", thread_n: 8, note: "b is 42", created_at: LATER };
const VERDICT = { review_id: REVIEW, item_id: ITEM, rev: "0123456789abcdef0123", at: LATER };
const DRAFT = { review_id: REVIEW, item_id: ITEM, text: "Why is b 20?" };
/** The draft once version 12 made it a chain about its whole item, with its words as the user's one plain comment. */
const DRAFT_AS_CHAIN = [
  [{ n: 1, item_id: ITEM, section: null, quote: null, diff_json: null, approved_at: null }],
  [{ chain_n: 1, seq: 1, who: "user", kind: "comment", text: "Why is b 20?", round_n: null }],
];
const ITEM_THREAD = {
  review_id: REVIEW,
  n: 8,
  item_id: ITEM,
  purpose: null,
  thread_id: T3(8),
  title: "Constants grow a fourth",
  message: "Make b 42.",
  mode: "worktree",
  branch: `review/${REVIEW}/${ITEM}-8`,
  start_sha: "1111111111111111111111111111111111111111",
  state: "closed",
  error: null,
  created_at: AT,
  closed_at: LATER,
  active_at: LATER,
};

/**
 * A v0.1 database in a new home: one review of a real repo, a thread for each thing a snapshot could hold, one note, and
 * an item with all that hangs on it. A second review was put away on `LATER`, with one thread started and one still
 * starting when the app closed.
 */
function v1Home(): { home: string; dbPath: string } {
  const repo = makeReviewedRepo();
  const home = tempDir("review-migrate-");
  const dbPath = dbFile(home);
  const old = new DatabaseSync(dbPath);
  old.exec(V1);
  old.prepare("INSERT INTO project(id, repo_git, repo_path, name, created_at) VALUES (?, ?, ?, ?, ?)").run("p_0123456789ab", join(repo.root, ".git"), repo.root, "shop", AT);
  const review = old.prepare("INSERT INTO review(id, project_id, title, base, tip, created_at, archived_at) VALUES (?, 'p_0123456789ab', ?, 'main', 'feature', ?, ?)");
  review.run(REVIEW, "Feature work", AT, null);
  review.run(SHELVED, "Put away in January", AT, LATER);
  const thread = old.prepare(
    `INSERT INTO thread(review_id, n, purpose, thread_id, title, message, mode, state, snapshot_json, lost_at, check_error, checked_at, created_at, active_at)
     VALUES (?, ?, 'general', ?, ?, ?, 'tip', ?, ?, ?, ?, ?, ?, ?)`,
  );
  thread.run(REVIEW, 1, T3(1), "Checked by the old tracker", "One.", "started", SNAPSHOT, null, null, AT, AT, AT);
  thread.run(REVIEW, 2, T3(2), "Never checked", "Two.", "started", null, null, null, null, AT, AT);
  thread.run(REVIEW, 3, T3(3), "Lost, with a snapshot that isn't JSON", "Three.", "closed", "{broken", AT, "t3 did not answer within 15 s", AT, AT, AT);
  thread.run(REVIEW, 4, null, "Still starting when the app closed", "Four.", "starting", null, null, null, null, AT, AT);
  thread.run(REVIEW, 5, T3(5), "A snapshot with no link", "Five.", "started", JSON.stringify({ thread: { threadId: T3(5), title: "Seen in T3" }, messages: [] }), null, null, AT, AT, AT);
  thread.run(REVIEW, 6, T3(6), "A snapshot with an empty link", "Six.", "started", JSON.stringify({ thread: { link: "" } }), null, null, AT, AT, AT);
  thread.run(REVIEW, 7, T3(7), "A snapshot whose link isn't words", "Seven.", "started", JSON.stringify({ thread: { link: 7 } }), null, null, AT, AT, AT);
  thread.run(SHELVED, 1, T3(9), "Left open when it was put away", "Nine.", "started", null, null, null, null, AT, AT);
  thread.run(SHELVED, 2, null, "Still starting when it was put away", "Ten.", "starting", null, null, null, null, AT, AT);
  // Its snapshot's link is one no browser opens.
  old
    .prepare(
      `INSERT INTO thread(review_id, n, item_id, purpose, thread_id, title, message, mode, branch, start_sha, state, error, snapshot_json, created_at, closed_at, active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ITEM_THREAD.review_id,
      ITEM_THREAD.n,
      ITEM_THREAD.item_id,
      ITEM_THREAD.purpose,
      ITEM_THREAD.thread_id,
      ITEM_THREAD.title,
      ITEM_THREAD.message,
      ITEM_THREAD.mode,
      ITEM_THREAD.branch,
      ITEM_THREAD.start_sha,
      ITEM_THREAD.state,
      ITEM_THREAD.error,
      JSON.stringify({ thread: { link: "t3code://threads/8" } }),
      ITEM_THREAD.created_at,
      ITEM_THREAD.closed_at,
      ITEM_THREAD.active_at,
    );
  old.prepare("INSERT INTO chapter(review_id, n, title, blurb) VALUES (?, 1, 'Core', 'The app''s own code.')").run(REVIEW);
  old.prepare("INSERT INTO item(review_id, id, position, revision) VALUES (?, ?, 0, 1)").run(REVIEW, ITEM);
  old
    .prepare("INSERT INTO item_revision(review_id, item_id, n, hash, content_json, described_rev, thread_n, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(REVISION.review_id, REVISION.item_id, REVISION.n, REVISION.hash, REVISION.content_json, REVISION.described_rev, REVISION.thread_n, REVISION.note, REVISION.created_at);
  old.prepare("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, ?, ?)").run(VERDICT.review_id, VERDICT.item_id, VERDICT.rev, VERDICT.at);
  old.prepare("INSERT INTO draft(review_id, item_id, text) VALUES (?, ?, ?)").run(DRAFT.review_id, DRAFT.item_id, DRAFT.text);
  old.prepare("INSERT INTO note(review_id, thread_n, seq, text, at) VALUES (?, 1, 1, 'Running the unit tests', ?)").run(REVIEW, AT);
  old.close();
  return { home, dbPath };
}

/**
 * A version 2 database in a new home: the review, the item and the closed thread `v1Home` makes, two started threads
 * of that review, one with its link and one without, and a review put away then. That review has three threads: one
 * started with no link, one the user closed at `NOON`, and one whose start failed.
 */
function v2Home(): { home: string; dbPath: string } {
  const repo = makeReviewedRepo();
  const home = tempDir("review-migrate-");
  const dbPath = dbFile(home);
  const old = new DatabaseSync(dbPath);
  old.exec(V2);
  old.prepare("INSERT INTO project(id, repo_git, repo_path, name, created_at) VALUES (?, ?, ?, ?, ?)").run("p_0123456789ab", join(repo.root, ".git"), repo.root, "shop", AT);
  const review = old.prepare("INSERT INTO review(id, project_id, title, base, tip, created_at, archived_at) VALUES (?, 'p_0123456789ab', ?, 'main', 'feature', ?, ?)");
  review.run(REVIEW, "Feature work", AT, null);
  review.run(SHELVED, "Put away in January", AT, LATER);
  const thread = old.prepare(
    `INSERT INTO thread(review_id, n, item_id, purpose, thread_id, title, message, mode, branch, start_sha, state, error, created_at, closed_at, active_at, link)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  thread.run(REVIEW, 1, null, "general", T3(1), "With its link", "One.", "tip", null, null, "started", null, AT, null, AT, LINK);
  thread.run(REVIEW, 2, null, "general", T3(2), "Without one", "Two.", "tip", null, null, "started", null, AT, null, AT, null);
  thread.run(
    ITEM_THREAD.review_id,
    ITEM_THREAD.n,
    ITEM_THREAD.item_id,
    ITEM_THREAD.purpose,
    ITEM_THREAD.thread_id,
    ITEM_THREAD.title,
    ITEM_THREAD.message,
    ITEM_THREAD.mode,
    ITEM_THREAD.branch,
    ITEM_THREAD.start_sha,
    ITEM_THREAD.state,
    ITEM_THREAD.error,
    ITEM_THREAD.created_at,
    ITEM_THREAD.closed_at,
    ITEM_THREAD.active_at,
    null,
  );
  thread.run(SHELVED, 1, null, "general", T3(9), "Left open when it was put away", "Nine.", "tip", null, null, "started", null, AT, null, AT, null);
  thread.run(SHELVED, 2, null, "general", T3(10), "Closed before it was put away", "Ten.", "tip", null, null, "closed", null, AT, NOON, NOON, null);
  thread.run(SHELVED, 3, null, "general", null, "Never started", "Eleven.", "tip", null, null, "start_failed", START_ERROR, AT, null, AT, null);
  old.prepare("INSERT INTO chapter(review_id, n, title, blurb) VALUES (?, 1, 'Core', 'The app''s own code.')").run(REVIEW);
  old.prepare("INSERT INTO item(review_id, id, position, revision) VALUES (?, ?, 0, 1)").run(REVIEW, ITEM);
  old
    .prepare("INSERT INTO item_revision(review_id, item_id, n, hash, content_json, described_rev, thread_n, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(REVISION.review_id, REVISION.item_id, REVISION.n, REVISION.hash, REVISION.content_json, REVISION.described_rev, REVISION.thread_n, REVISION.note, REVISION.created_at);
  old.prepare("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, ?, ?)").run(VERDICT.review_id, VERDICT.item_id, VERDICT.rev, VERDICT.at);
  old.prepare("INSERT INTO draft(review_id, item_id, text) VALUES (?, ?, ?)").run(DRAFT.review_id, DRAFT.item_id, DRAFT.text);
  old.close();
  return { home, dbPath };
}

/**
 * A version 3 database in a new home: the review, the item and the closed thread `v1Home` makes, and a review settled
 * at `LATER`.
 */
function v3Home(): { home: string; dbPath: string } {
  const repo = makeReviewedRepo();
  const home = tempDir("review-migrate-");
  const dbPath = dbFile(home);
  const old = new DatabaseSync(dbPath);
  old.exec(V3);
  old.prepare("INSERT INTO project(id, repo_git, repo_path, name, created_at) VALUES (?, ?, ?, ?, ?)").run("p_0123456789ab", join(repo.root, ".git"), repo.root, "shop", AT);
  const review = old.prepare("INSERT INTO review(id, project_id, title, base, tip, created_at, settled_at) VALUES (?, 'p_0123456789ab', ?, 'main', 'feature', ?, ?)");
  review.run(REVIEW, "Feature work", AT, null);
  review.run(SHELVED, "Settled in January", AT, LATER);
  old
    .prepare(
      `INSERT INTO thread(review_id, n, item_id, purpose, thread_id, title, message, mode, branch, start_sha, state, error, created_at, closed_at, active_at, link)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ITEM_THREAD.review_id,
      ITEM_THREAD.n,
      ITEM_THREAD.item_id,
      ITEM_THREAD.purpose,
      ITEM_THREAD.thread_id,
      ITEM_THREAD.title,
      ITEM_THREAD.message,
      ITEM_THREAD.mode,
      ITEM_THREAD.branch,
      ITEM_THREAD.start_sha,
      ITEM_THREAD.state,
      ITEM_THREAD.error,
      ITEM_THREAD.created_at,
      ITEM_THREAD.closed_at,
      ITEM_THREAD.active_at,
      null,
    );
  old.prepare("INSERT INTO chapter(review_id, n, title, blurb) VALUES (?, 1, 'Core', 'The app''s own code.')").run(REVIEW);
  old.prepare("INSERT INTO item(review_id, id, position, revision) VALUES (?, ?, 0, 1)").run(REVIEW, ITEM);
  old
    .prepare("INSERT INTO item_revision(review_id, item_id, n, hash, content_json, described_rev, thread_n, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(REVISION.review_id, REVISION.item_id, REVISION.n, REVISION.hash, REVISION.content_json, REVISION.described_rev, REVISION.thread_n, REVISION.note, REVISION.created_at);
  old.prepare("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, ?, ?)").run(VERDICT.review_id, VERDICT.item_id, VERDICT.rev, VERDICT.at);
  old.prepare("INSERT INTO draft(review_id, item_id, text) VALUES (?, ?, ?)").run(DRAFT.review_id, DRAFT.item_id, DRAFT.text);
  old.close();
  return { home, dbPath };
}

/**
 * A version 4 database in a new home: what `v3Home` makes, as the build before dives left it, with a reading order on
 * the review and no draft, so it comes up with no chain and the tests that start from it number their own.
 */
function v4Home(): { home: string; dbPath: string } {
  const made = v3Home();
  const old = new DatabaseSync(made.dbPath);
  old.exec("ALTER TABLE review ADD COLUMN path_json TEXT; DELETE FROM draft; PRAGMA user_version = 4;");
  old.prepare("UPDATE review SET path_json = ? WHERE id = ?").run(JSON.stringify([{ why: "Constants grow", items: [ITEM] }]), REVIEW);
  old.close();
  return made;
}

const REVIEW_COLUMNS = "SELECT name FROM pragma_table_info('review') ORDER BY cid";

/** A T3 that gives no thread's page until a test lets it, so a link read here is one the migration kept. */
function quietT3(): FakeRuntime {
  const bridge = new FakeRuntime();
  bridge.linkAnswers = false;
  return bridge;
}

const open = (home: string, bridge: FakeRuntime = quietT3()) => Reviews.open({ dbPath: dbFile(home), blobsDir: join(home, "blobs"), bridge });

describe("v1 summaries on the v2 home screen", () => {
  function profiles() {
    const root = tempDir("upgrade-");
    const env = { HOME: root, XDG_CONFIG_HOME: root, APPDATA: root };
    const home = reviewHome(env);
    const legacy = join(dirname(home), "review-assistant");
    mkdirSync(legacy, { recursive: true });
    return { home, legacy, env };
  }

  it("reads the old archived flag and committed WAL entries without changing the source or exposing drafts", () => {
    const { home, legacy, env } = profiles();
    const db = new DatabaseSync(dbFile(legacy));
    try {
      db.exec(V1);
      db.exec("PRAGMA journal_mode=WAL");
      db.prepare("INSERT INTO project VALUES ('p', 'git', 'gone', 'Shop', ?)").run(AT);
      db.prepare("INSERT INTO review VALUES (?, 'p', 'Feature', 'main', 'feature', ?, ?)").run(REVIEW, AT, LATER);
      db.prepare("INSERT INTO draft VALUES (?, 'item', 'private draft')").run(REVIEW);
      const contents = () => readdirSync(legacy).map(file => [file, readFileSync(join(legacy, file))]);
      const before = contents();
      expect(readV1Archive(home, env)).toEqual({ reviews: [{
        id: REVIEW, title: "Feature", path: "gone", projectName: "Shop", base: "main", tip: "feature", activeAt: AT, settledAt: LATER,
      }] });
      expect(contents()).toEqual(before);
      expect(readV1Archive(home + "-preview", env)).toBeUndefined();
      expect(readV1Archive(home, { ...env, REVIEW_HOME: home })).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it.each([14, 15, 16])("lists only summaries after an external build marked the old profile at schema %i", version => {
    const { home, legacy, env } = profiles();
    const db = new DatabaseSync(dbFile(legacy));
    try {
      for (const step of reviewMigrations.slice(0, version)) db.exec(step);
      db.exec(`PRAGMA user_version = ${version}`);
      db.prepare("INSERT INTO project VALUES ('p', 'git', 'gone', 'Shop', ?)").run(AT);
      db.prepare("INSERT INTO review(id, project_id, title, base, tip, created_at) VALUES (?, 'p', 'Feature', 'main', 'feature', ?)").run(REVIEW, AT);
      if (version === 16) db.prepare("INSERT INTO review_private VALUES (?, 'test', 'name', 'private')").run(REVIEW);
    } finally {
      db.close();
    }
    const marker = join(legacy, "runtime-mode");
    const before = readFileSync(dbFile(legacy));
    if (version > 14) expect(readV1Archive(home, env)?.problem).toBeTruthy();
    writeFileSync(marker, "external");
    expect(readV1Archive(home, env)).toEqual({ reviews: [{
      id: REVIEW, title: "Feature", path: "gone", projectName: "Shop", base: "main", tip: "feature", activeAt: AT, settledAt: null,
    }] });
    expect(readFileSync(dbFile(legacy))).toEqual(before);
    expect(readFileSync(marker, "utf8")).toBe("external");
    for (const other of ["private", "fixture", "unknown"]) {
      writeFileSync(marker, other);
      expect(readV1Archive(home, env)).toBeUndefined();
    }
  });

  it("does not inventory a v2 database even with an external marker", async () => {
    const { home, legacy, env } = profiles();
    await open(legacy).close();
    writeFileSync(join(legacy, "runtime-mode"), "external");
    expect(readV1Archive(home, env)).toMatchObject({ problem: expect.any(String), reviews: [] });
  });

  it("ignores private profiles and reports an unreadable or unrelated database without blocking startup", () => {
    const { home, legacy, env } = profiles();
    expect(readV1Archive(home, env)).toBeUndefined();
    writeFileSync(dbFile(legacy), "damaged");
    expect(readV1Archive(home, env)).toMatchObject({ problem: expect.any(String), reviews: [] });
    writeFileSync(join(legacy, "runtime-mode"), "external");
    expect(readV1Archive(home, env)).toMatchObject({ problem: expect.any(String), reviews: [] });
    writeFileSync(join(legacy, "runtime-mode"), "private");
    expect(readV1Archive(home, env)).toBeUndefined();
  });

  it("backs up an existing v2 profile before adding the v1 decisions table", () => {
    const { home, dbPath } = v1Home();
    open(home).close();
    const prior = new DatabaseSync(dbPath);
    prior.exec("DROP TABLE v1_resolution; PRAGMA user_version=16");
    prior.close();
    open(home).close();
    const backup = new DatabaseSync(join(home, "review.v16.db"), { readOnly: true });
    const current = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = "SELECT * FROM review ORDER BY id";
      expect(current.prepare(rows).all()).toEqual(backup.prepare(rows).all());
      expect(current.prepare("SELECT * FROM v1_resolution").all()).toEqual([]);
      expect(backup.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
    } finally {
      backup.close();
      current.close();
    }
  });
});

describe("a database from v0.1", () => {
  it("keeps each thread's link, drops what T3 said of it, and works as before", async () => {
    const { home, dbPath } = v1Home();
    const bridge = quietT3();
    let service = open(home, bridge);
    const before = await service.view(REVIEW);
    expect(before.ok && before.data.threads.map((t) => [t.n, t.title, t.thread, t.link, t.phase])).toEqual([
      [8, "Constants grow a fourth", T3(8), null, { kind: "closed" }],
      [7, "A snapshot whose link isn't words", T3(7), null, { kind: "started" }],
      [6, "A snapshot with an empty link", T3(6), null, { kind: "started" }],
      [5, "A snapshot with no link", T3(5), null, { kind: "started" }],
      [4, "Still starting when the app closed", null, null, { kind: "start_failed", error: "revdoc closed before it could confirm the session started. Check Work before retrying." }],
      [3, "Lost, with a snapshot that isn't JSON", T3(3), null, { kind: "closed" }],
      [2, "Never checked", T3(2), null, { kind: "started" }],
      [1, "Checked by the old tracker", T3(1), LINK, { kind: "started" }],
    ]);

    // The item reads as it did: its words, the verdict on code that has since moved, and what the user had typed.
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && [item.data.content, item.data.revision, item.data.approval, item.data.threads.map((t) => [t.n, t.mode, t.branch])]).toEqual([
      READ_BACK,
      { n: 1, at: LATER, thread: 8, note: "b is 42" },
      { state: "stale", at: LATER },
      [[8, "worktree", ITEM_THREAD.branch]],
    ]);

    // Historical threads can be closed but cannot start an external session.
    bridge.linkAnswers = true;
    const started = await service.act(REVIEW, { kind: "retry_start", thread: 4 as ThreadN });
    expect(started.ok).toBe(false);
    await service.idle();
    const closed = await service.act(REVIEW, { kind: "close_thread", thread: 1 as ThreadN });
    const NEW_LINK = null;
    expect(closed.ok && closed.data.threads.map((t) => [t.n, t.phase.kind, t.link]).filter(([n]) => n === 4 || n === 1)).toEqual([
      [4, "start_failed", NEW_LINK],
      [1, "closed", LINK],
    ]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare("SELECT name FROM pragma_table_info('thread') ORDER BY cid").all().map((c) => c.name)).toEqual([
      "review_id",
      "n",
      "item_id",
      "purpose",
      "thread_id",
      "title",
      "message",
      "mode",
      "branch",
      "start_sha",
      "state",
      "error",
      "created_at",
      "closed_at",
      "active_at",
      "link",
      "settles",
    ]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name)).toEqual([
      "accepted_send",
      "assignment_dependency",
      "assignment_part",
      "blob",
      "chain",
      "chain_entry",
      "chapter",
      "client_operation",
      "coordination_account",
      "coordination_assignment",
      "coordination_attempt",
      "coordination_effect",
      "coordination_event",
      "coordination_hold",
      "coordination_lease",
      "coordination_operation",
      "coordination_request",
      "coordination_version",
      "device",
      "device_access",
      "disposable",
      "dive",
      "dive_turn",
      "entry_source",
      "heading_task",
      "host_event",
      "item",
      "item_revision",
      "part_attempt",
      "part_event",
      "part_item",
      "part_result",
      "project",
      "reader_attempt",
      "reader_job",
      "reading_position",
      "request_operation",
      "request_part",
      "review",
      "review_decision",
      "review_navigation",
      "review_pin",
      "review_pin_release",
      "review_private",
      "round",
      "selected_entry",
      "sqlite_sequence",
      "thread",
      "topic_heading",
      "ui_pref",
      "v1_resolution",
      "verdict",
      "verification_choice",
      "verification_run",
      "writer_report",
    ]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'thread' AND sql IS NOT NULL").all()).toEqual([{ name: "thread_by_t3" }]);
    // A link that wasn't the address of a web page is no link at all, not an empty one.
    expect(db.prepare("SELECT n, link FROM thread WHERE review_id = ? ORDER BY n").all(REVIEW).map((t) => [t.n, t.link])).toEqual([
      [1, LINK],
      [2, null],
      [3, null],
      [4, NEW_LINK],
      [5, null],
      [6, null],
      [7, null],
      [8, null],
    ]);
    // What the migration had no business with is as it was, column for column.
    expect(db.prepare("SELECT * FROM thread WHERE n = 8").get()).toEqual({ ...ITEM_THREAD, link: null, settles: 0 });
    expect(db.prepare("SELECT * FROM item").all()).toEqual([{ review_id: REVIEW, id: ITEM, position: 0, revision: 1 }]);
    expect(db.prepare("SELECT * FROM item_revision").all()).toEqual([REVISION]);
    expect(db.prepare("SELECT * FROM verdict").all()).toEqual([VERDICT]);
    expect([db.prepare("SELECT n, item_id, section, quote, diff_json, approved_at FROM chain").all(), db.prepare("SELECT chain_n, seq, who, kind, text, round_n FROM chain_entry").all()]).toEqual(DRAFT_AS_CHAIN);
    // The table kept its key and its check through the columns it lost.
    const insert = db.prepare("INSERT INTO thread(review_id, n, title, mode, state, created_at, active_at) VALUES (?, ?, 'Another', 'tip', ?, ?, ?)");
    expect(() => insert.run(REVIEW, 1, "started", AT, AT)).toThrow("UNIQUE constraint failed: thread.review_id, thread.n");
    expect(() => insert.run(REVIEW, 99, "working", AT, AT)).toThrow("CHECK constraint failed");
    db.close();

    // A second open has nothing left to migrate.
    service = open(home);
    const again = await service.view(REVIEW);
    expect(again.ok && again.data.threads.map((t) => [t.n, t.link]).filter(([, link]) => link !== null)).toEqual([
      [1, LINK],
    ]);
    service.close();
  });

  it("reads an item written before items said why with those fields empty, and a pull and a commit of it write nothing", async () => {
    const { home, dbPath } = v1Home();
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE item_revision SET hash = ?").run(HASH_BEFORE_WHY);
    db.close();
    const service = open(home);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && [item.data.content.why, item.data.content.steps, item.data.content.evidenceLead, item.data.content.noEvidence, item.data.content.fileNotes, item.data.content.sections]).toEqual([null, null, null, null, {}, []]);
    const pulled = await service.pull(REVIEW, [ITEM as ItemId]);
    if (!pulled.ok) throw new Error(pulled.error.message);
    expect(JSON.parse((pulled.data.files[`items/${ITEM}/item.json`] as { text: string }).text)).toEqual(READ_BACK);
    const committed = await service.commit(REVIEW, { thread: null, basis: pulled.data.basis, files: pulled.data.files, note: null }, { thread: null });
    expect(committed.ok && [committed.data.created, committed.data.changed, committed.data.unchanged]).toEqual([[], [], 1]);
    const after = await service.item(REVIEW, ITEM as ItemId);
    expect(after.ok && after.data.revision.n).toBe(1);
    service.close();
  });

  it("keeps a copy of the database as it was, which a v0.1 build can still open", () => {
    const { home } = v1Home();
    open(home).close();
    const copy = new DatabaseSync(join(home, "review.v1.db"));
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(copy.prepare("SELECT text FROM note").all()).toEqual([{ text: "Running the unit tests" }]);
    expect(copy.prepare("SELECT snapshot_json FROM thread WHERE review_id = ? AND n = 1").get(REVIEW)).toEqual({ snapshot_json: SNAPSHOT });
    expect(copy.prepare("SELECT count(*) AS threads FROM thread").get()).toEqual({ threads: 10 });
    expect(copy.prepare("SELECT id, archived_at FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, archived_at: LATER },
      { id: REVIEW, archived_at: null },
    ]);
    copy.close();
  });

  it("takes its copy under the next free name when earlier copies are there, and leaves those alone", () => {
    const { home, dbPath } = v1Home();
    writeFileSync(join(home, "review.v1.db"), "an earlier copy");
    writeFileSync(join(home, "review.v1-1.db"), "another");
    open(home).close();
    expect(readFileSync(join(home, "review.v1.db"), "utf8")).toBe("an earlier copy");
    expect(readFileSync(join(home, "review.v1-1.db"), "utf8")).toBe("another");
    const copy = new DatabaseSync(join(home, "review.v1-2.db"));
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(copy.prepare("SELECT text FROM note").all()).toEqual([{ text: "Running the unit tests" }]);
    copy.close();
    expect(readdirSync(home).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    db.close();
  });

  it("is not migrated when the copy can't be written, and the open says why", () => {
    const { home, dbPath } = v1Home();
    // A folder where the copy is first written is in its way.
    mkdirSync(join(home, "review.v1.db.tmp"));
    expect(() => open(home)).toThrow(/^revdoc couldn't save a copy of .+review\.db before bringing it up to date, so it left it as it was: /);
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(db.prepare("SELECT text FROM note").all()).toEqual([{ text: "Running the unit tests" }]);
    expect(db.prepare("SELECT name FROM pragma_table_info('thread') WHERE name IN ('snapshot_json', 'link')").all()).toEqual([{ name: "snapshot_json" }]);
    db.close();
    expect(existsSync(join(home, "review.v1.db"))).toBe(false);
  });

  it("has one copy beside it, and no second once it is opened again", () => {
    const { home } = v1Home();
    open(home).close();
    expect(readdirSync(home).sort()).toEqual(["blobs", "review.db", "review.v1.db"]);
    open(home).close();
    expect(readdirSync(home).sort()).toEqual(["blobs", "review.db", "review.v1.db"]);
  });

  it("is left as it was when its migration fails part-way", () => {
    const { home, dbPath } = v1Home();
    // With no note table, the migration's last statement fails once the others have run.
    const old = new DatabaseSync(dbPath);
    old.exec("DROP TABLE note");
    old.close();
    expect(() => open(home)).toThrow("no such table: note");
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(db.prepare("SELECT name FROM pragma_table_info('thread') ORDER BY cid").all().map((c) => c.name)).toEqual([
      "review_id",
      "n",
      "item_id",
      "purpose",
      "thread_id",
      "title",
      "message",
      "mode",
      "branch",
      "start_sha",
      "state",
      "error",
      "snapshot_json",
      "lost_at",
      "check_error",
      "checked_at",
      "created_at",
      "closed_at",
      "active_at",
    ]);
    expect(db.prepare("SELECT snapshot_json FROM thread WHERE review_id = ? AND n = 1").get(REVIEW)).toEqual({ snapshot_json: SNAPSHOT });
    db.close();
  });

  it("closes each thread of a review put away then, as of when it was put away, and notes the start T3 never answered", async () => {
    const { home, dbPath } = v1Home();
    let service = open(home);
    await service.idle();
    const shelved = await service.view(SHELVED);
    expect(shelved.ok && [shelved.data.review.settledAt, shelved.data.git, shelved.data.threads.map((t) => [t.n, t.thread, t.phase])]).toEqual([
      LATER,
      { kind: "unavailable", reason: "settled" },
      [
        [2, null, { kind: "closed" }],
        [1, T3(9), { kind: "closed" }],
      ],
    ]);
    service.close();

    // Both came over closed as of when the review was put away. The one T3 never answered has the note, which the open
    // gave it after the migration closed it.
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("SELECT n, thread_id, state, error, closed_at FROM thread WHERE review_id = ? ORDER BY n").all(SHELVED)).toEqual([
      { n: 1, thread_id: T3(9), state: "closed", error: null, closed_at: LATER },
      { n: 2, thread_id: null, state: "closed", error: UNANSWERED, closed_at: LATER },
    ]);
    db.close();

    // Brought back and reopened, that thread reads as a failed start with the note, and the other as started.
    service = open(home);
    await service.act(SHELVED, { kind: "settle", settled: false });
    await service.act(SHELVED, { kind: "reopen_thread", thread: 1 as ThreadN });
    const reopened = await service.act(SHELVED, { kind: "reopen_thread", thread: 2 as ThreadN });
    expect(reopened.ok && reopened.data.threads.map((t) => [t.n, t.thread, t.phase])).toEqual([
      [2, null, { kind: "start_failed", error: UNANSWERED }],
      [1, T3(9), { kind: "started" }],
    ]);
    await service.idle();
    service.close();
  });
});

describe("a database from before reviews were settled", () => {
  it("keeps what it held, reads a review put away then as settled with every thread closed, and tells T3 nothing about them", async () => {
    const { home, dbPath } = v2Home();
    const bridge = quietT3();
    let service = open(home, bridge);
    await service.idle();
    const list = await service.list();
    expect(list.ok && list.data.map((r) => [r.id, r.title, r.settledAt]).sort()).toEqual([
      [SHELVED, "Put away in January", LATER],
      [REVIEW, "Feature work", null],
    ]);
    // The settled review is frozen, and no thread of it is open. The one left started and the one whose start failed
    // came over closed.
    const shelved = await service.view(SHELVED);
    expect(shelved.ok && [shelved.data.git, shelved.data.threads.map((t) => [t.n, t.thread, t.link, t.phase.kind])]).toEqual([
      { kind: "unavailable", reason: "settled" },
      [
        [3, null, null, "closed"],
        [2, T3(10), null, "closed"],
        [1, T3(9), null, "closed"],
      ],
    ]);
    // The other review reads as it did: its threads, the item's words, the verdict on code that has since moved, and the draft, now a comment about its item.
    const before = await service.view(REVIEW);
    expect(before.ok && before.data.threads.map((t) => [t.n, t.thread, t.link, t.phase.kind])).toEqual([
      [8, T3(8), null, "closed"],
      [2, T3(2), null, "started"],
      [1, T3(1), LINK, "started"],
    ]);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && [item.data.content, item.data.revision, item.data.approval]).toEqual([
      READ_BACK,
      { n: 1, at: LATER, thread: 8, note: "b is 42" },
      { state: "stale", at: LATER },
    ]);
    // Of the threads with a T3 id and no link, only the one whose review isn't settled was asked about. No thread the
    // migration closed was sent a message.
    expect(bridge.linked).toEqual([]);
    expect(bridge.sent).toEqual([]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare(REVIEW_COLUMNS).all().map((c) => c.name)).toEqual(["id", "project_id", "title", "base", "tip", "created_at", "settled_at", "path_json", "author_n", "pr_json"]);
    expect(db.prepare("SELECT id, title, settled_at FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, title: "Put away in January", settled_at: LATER },
      { id: REVIEW, title: "Feature work", settled_at: null },
    ]);
    // The settled review's open threads are closed as of when it was put away, and the one the user closed keeps its own
    // time. The other review's threads are as they were.
    expect(db.prepare("SELECT review_id, n, state, error, closed_at, link FROM thread ORDER BY review_id, n").all()).toEqual([
      { review_id: SHELVED, n: 1, state: "closed", error: null, closed_at: LATER, link: null },
      { review_id: SHELVED, n: 2, state: "closed", error: null, closed_at: NOON, link: null },
      { review_id: SHELVED, n: 3, state: "closed", error: START_ERROR, closed_at: LATER, link: null },
      { review_id: REVIEW, n: 1, state: "started", error: null, closed_at: null, link: LINK },
      { review_id: REVIEW, n: 2, state: "started", error: null, closed_at: null, link: null },
      { review_id: REVIEW, n: 8, state: "closed", error: null, closed_at: LATER, link: null },
    ]);
    expect(db.prepare("SELECT * FROM thread WHERE n = 8").get()).toEqual({ ...ITEM_THREAD, link: null, settles: 0 });
    expect(db.prepare("SELECT * FROM item").all()).toEqual([{ review_id: REVIEW, id: ITEM, position: 0, revision: 1 }]);
    expect(db.prepare("SELECT * FROM item_revision").all()).toEqual([REVISION]);
    expect(db.prepare("SELECT * FROM verdict").all()).toEqual([VERDICT]);
    expect([db.prepare("SELECT n, item_id, section, quote, diff_json, approved_at FROM chain").all(), db.prepare("SELECT chain_n, seq, who, kind, text, round_n FROM chain_entry").all()]).toEqual(DRAFT_AS_CHAIN);
    db.close();

    // The store takes the user's settle and bring back on the rows it migrated.
    service = open(home);
    const back = await service.act(SHELVED, { kind: "settle", settled: false });
    expect(back.ok && [back.data.review.settledAt, back.data.git.kind, back.data.threads.map((t) => [t.n, t.phase.kind])]).toEqual([
      null,
      "ok",
      [
        [3, "closed"],
        [2, "closed"],
        [1, "closed"],
      ],
    ]);
    const settled = await service.act(REVIEW, { kind: "settle", settled: true });
    expect(settled.ok && [settled.data.review.settledAt !== null, settled.data.threads.map((t) => [t.n, t.phase.kind])]).toEqual([
      true,
      [
        [8, "closed"],
        [2, "closed"],
        [1, "closed"],
      ],
    ]);
    await service.idle();
    service.close();
  });

  it("keeps a copy of the database as it was at version 2, with the column's old name", () => {
    const { home } = v2Home();
    open(home).close();
    const copy = new DatabaseSync(join(home, "review.v2.db"));
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    expect(copy.prepare(REVIEW_COLUMNS).all().map((c) => c.name)).toEqual(["id", "project_id", "title", "base", "tip", "created_at", "archived_at"]);
    expect(copy.prepare("SELECT id, archived_at FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, archived_at: LATER },
      { id: REVIEW, archived_at: null },
    ]);
    copy.close();
    expect(existsSync(join(home, "review.v1.db"))).toBe(false);
  });

  it("is left at version 2 when the copy can't be written first", () => {
    const { home, dbPath } = v2Home();
    // A folder where the copy is first written is in its way.
    mkdirSync(join(home, "review.v2.db.tmp"));
    expect(() => open(home)).toThrow(/^revdoc couldn't save a copy of .+review\.db before bringing it up to date, so it left it as it was: /);
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    expect(db.prepare(REVIEW_COLUMNS).all().map((c) => c.name)).toEqual(["id", "project_id", "title", "base", "tip", "created_at", "archived_at"]);
    expect(db.prepare("SELECT id, archived_at FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, archived_at: LATER },
      { id: REVIEW, archived_at: null },
    ]);
    db.close();
    expect(existsSync(join(home, "review.v2.db"))).toBe(false);
  });
});

describe("a database from before reviews had a reading order", () => {
  const V3_COLUMNS = ["id", "project_id", "title", "base", "tip", "created_at", "settled_at"];
  const PATH = [{ why: "Constants grow", items: [ITEM] }];

  it("keeps what it held, reads each review as having no reading order, and takes one", async () => {
    const { home, dbPath } = v3Home();
    let service = open(home);
    const before = await service.view(REVIEW);
    expect(before.ok && [before.data.path, before.data.items.map((i) => i.id), before.data.threads.map((t) => [t.n, t.thread, t.phase.kind])]).toEqual([null, [ITEM], [[8, T3(8), "closed"]]]);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && [item.data.content, item.data.revision, item.data.approval]).toEqual([
      READ_BACK,
      { n: 1, at: LATER, thread: 8, note: "b is 42" },
      { state: "stale", at: LATER },
    ]);
    const shelved = await service.view(SHELVED);
    expect(shelved.ok && [shelved.data.review.settledAt, shelved.data.path]).toEqual([LATER, null]);
    // The store takes a reading order on a row it migrated.
    const manifest = { format: 1, review: REVIEW, chapters: [{ n: 1, title: "Core", blurb: "The app's own code." }], items: [], path: PATH };
    const pull = await service.pull(REVIEW, []);
    if (!pull.ok) throw new Error(pull.error.message);
    const committed = await service.commit(REVIEW, { thread: null, basis: pull.data.basis, note: null, files: { "review.json": { text: JSON.stringify(manifest) } } }, { thread: null });
    // It has an item and, from before PR descriptions, none, which is the one thing a commit warns about.
    expect(committed.ok && [committed.data.path, committed.data.chapters, committed.data.warnings.map((w) => w.code)]).toEqual([true, false, ["no_pr_description"]]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare(REVIEW_COLUMNS).all().map((c) => c.name)).toEqual([...V3_COLUMNS, "path_json", "author_n", "pr_json"]);
    expect(db.prepare("SELECT id, title, settled_at, path_json FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, title: "Settled in January", settled_at: LATER, path_json: null },
      { id: REVIEW, title: "Feature work", settled_at: null, path_json: JSON.stringify(PATH) },
    ]);
    // What the migration had no business with is as it was, column for column.
    expect(db.prepare("SELECT * FROM thread").all()).toEqual([{ ...ITEM_THREAD, link: null, settles: 0 }]);
    expect(db.prepare("SELECT * FROM item").all()).toEqual([{ review_id: REVIEW, id: ITEM, position: 0, revision: 1 }]);
    expect(db.prepare("SELECT * FROM item_revision").all()).toEqual([REVISION]);
    expect(db.prepare("SELECT * FROM verdict").all()).toEqual([VERDICT]);
    expect([db.prepare("SELECT n, item_id, section, quote, diff_json, approved_at FROM chain").all(), db.prepare("SELECT chain_n, seq, who, kind, text, round_n FROM chain_entry").all()]).toEqual(DRAFT_AS_CHAIN);
    db.close();

    // A second open has nothing left to migrate, and reads the order back.
    service = open(home);
    const again = await service.view(REVIEW);
    expect(again.ok && again.data.path).toEqual({ groups: PATH, unplaced: [] });
    service.close();
    expect(readdirSync(home).sort()).toEqual(["blobs", "review.db", "review.v3.db"]);
  });

  it("keeps a copy of the database as it was at version 3, taken before the column is added", () => {
    const { home } = v3Home();
    open(home).close();
    const copy = new DatabaseSync(join(home, "review.v3.db"));
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
    expect(copy.prepare(REVIEW_COLUMNS).all().map((c) => c.name)).toEqual(V3_COLUMNS);
    expect(copy.prepare("SELECT id, settled_at FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, settled_at: LATER },
      { id: REVIEW, settled_at: null },
    ]);
    expect(copy.prepare("SELECT * FROM item_revision").all()).toEqual([REVISION]);
    copy.close();
  });

  it("is left at version 3 when the copy can't be written first", () => {
    const { home, dbPath } = v3Home();
    // A folder where the copy is first written is in its way.
    mkdirSync(join(home, "review.v3.db.tmp"));
    expect(() => open(home)).toThrow(/^revdoc couldn't save a copy of .+review\.db before bringing it up to date, so it left it as it was: /);
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
    expect(db.prepare(REVIEW_COLUMNS).all().map((c) => c.name)).toEqual(V3_COLUMNS);
    db.close();
    expect(existsSync(join(home, "review.v3.db"))).toBe(false);
  });
});

describe("a database from before dives", () => {
  const PATH = [{ why: "Constants grow", items: [ITEM] }];
  const columns = (db: DatabaseSync, table: string) => db.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all().map((c) => c.name);
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  /** A dive that breaks no rule: asked under the item's Risk, with its start in flight. */
  const DIVE: Fields = {
    review_id: REVIEW,
    n: 1,
    item_id: ITEM,
    section: "risk",
    parent_n: null,
    quote: "b is 42",
    again_of: null,
    thread_id: null,
    link: null,
    start_error: null,
    content_json: null,
    landed_files_json: null,
    landed_rev: null,
    landed_at: null,
    dropped_at: null,
    removed_at: null,
    item_gone_at: null,
    restarted_at: null,
    created_at: AT,
  };
  /** What a landing writes on a dive. */
  const LANDED: Fields = { thread_id: T3(20), content_json: "{}", landed_files_json: "[]", landed_rev: "0123456789abcdef0123", landed_at: LATER };
  /** Words of the user's that break no rule, waiting to be sent. */
  const WORDS: Fields = { review_id: REVIEW, dive_n: 1, seq: 2, kind: "words", text: "Only the first.", options_json: null, reply_to: null, client_key: "k2", sent_at: null, send_error: null, created_at: AT };
  const QUESTION: Fields = { ...WORDS, seq: 1, kind: "question", text: "Which part?", options_json: "[]", client_key: null };

  /** The migrated database, with the dive and its first question in it. */
  function migrated(): DatabaseSync {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    insert(db, "dive", DIVE);
    insert(db, "dive_turn", QUESTION);
    return db;
  }

  it("keeps what it held, and gains the two tables a dive is stored in", async () => {
    const { home, dbPath } = v4Home();
    const service = open(home);
    const view = await service.view(REVIEW);
    expect(view.ok && [view.data.path, view.data.items.map((i) => [i.id, i.dive]), view.data.threads.map((t) => [t.n, t.thread, t.phase.kind])]).toEqual([
      { groups: PATH, unplaced: [] },
      [[ITEM, null]],
      [[8, T3(8), "closed"]],
    ]);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && [item.data.content, item.data.approval, item.data.dives]).toEqual([READ_BACK, { state: "stale", at: LATER }, []]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(columns(db, "dive")).toEqual([
      "review_id",
      "n",
      "item_id",
      "section",
      "parent_n",
      "quote",
      "again_of",
      "thread_id",
      "link",
      "start_error",
      "content_json",
      "landed_files_json",
      "landed_rev",
      "landed_at",
      "dropped_at",
      "removed_at",
      "item_gone_at",
      "restarted_at",
      "created_at",
      "diff_json",
    ]);
    // No column holds a run id: a dive's phase is derived from these facts and a reading of T3.
    expect(columns(db, "dive_turn")).toEqual(["review_id", "dive_n", "seq", "kind", "text", "options_json", "reply_to", "client_key", "sent_at", "send_error", "created_at"]);
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('dive', 'dive_turn') AND sql IS NOT NULL ORDER BY name")
        .all()
        .map((i) => i.name),
    ).toEqual(["dive_by_item", "dive_by_t3", "dive_turn_one_reply"]);
    expect(db.prepare("SELECT count(*) AS n FROM dive").get()).toEqual({ n: 0 });
    // What the migration had no business with is as it was, column for column.
    expect(db.prepare("SELECT id, title, settled_at, path_json FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, title: "Settled in January", settled_at: LATER, path_json: null },
      { id: REVIEW, title: "Feature work", settled_at: null, path_json: JSON.stringify(PATH) },
    ]);
    expect(db.prepare("SELECT * FROM thread").all()).toEqual([{ ...ITEM_THREAD, link: null, settles: 0 }]);
    expect(db.prepare("SELECT * FROM item").all()).toEqual([{ review_id: REVIEW, id: ITEM, position: 0, revision: 1 }]);
    expect(db.prepare("SELECT * FROM item_revision").all()).toEqual([REVISION]);
    expect(db.prepare("SELECT * FROM verdict").all()).toEqual([VERDICT]);
    db.close();
    expect(readdirSync(home).sort()).toEqual(["blobs", "review.db", "review.v4.db"]);
  });

  it("keeps a copy of the database as it was at version 4, taken before the tables are made", () => {
    const { home } = v4Home();
    open(home).close();
    const copy = new DatabaseSync(join(home, "review.v4.db"));
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
    expect(copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'dive%'").all()).toEqual([]);
    expect(copy.prepare("SELECT id, path_json FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, path_json: null },
      { id: REVIEW, path_json: JSON.stringify(PATH) },
    ]);
    expect(copy.prepare("SELECT * FROM item_revision").all()).toEqual([REVISION]);
    copy.close();
  });

  it("is left at version 4 when the copy can't be written first", () => {
    const { home, dbPath } = v4Home();
    // A folder where the copy is first written is in its way.
    mkdirSync(join(home, "review.v4.db.tmp"));
    expect(() => open(home)).toThrow(/^revdoc couldn't save a copy of .+review\.db before bringing it up to date, so it left it as it was: /);
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'dive%'").all()).toEqual([]);
    db.close();
    expect(existsSync(join(home, "review.v4.db"))).toBe(false);
  });

  it("refuses each dive row its rules forbid, and takes each shape a dive is stored in", () => {
    const db = migrated();
    const refused: [string, Fields][] = [
      ["a dive nested in itself", { n: 2, parent_n: 2 }],
      ["a dive nested in a later dive", { n: 2, parent_n: 3 }],
      ["a thread and a start error", { n: 2, thread_id: T3(21), start_error: START_ERROR }],
      ["a link with no thread", { n: 2, link: LINK }],
      ["landed with no content", { n: 2, ...LANDED, content_json: null }],
      ["content with no landing", { n: 2, thread_id: T3(21), content_json: "{}" }],
      ["landed with no files", { n: 2, ...LANDED, landed_files_json: null }],
      ["landed with no fingerprint", { n: 2, ...LANDED, landed_rev: null }],
      ["landed with no thread", { n: 2, ...LANDED, thread_id: null }],
      ["landed and dropped", { n: 2, ...LANDED, dropped_at: LATER }],
      ["removed before it landed", { n: 2, thread_id: T3(21), removed_at: LATER }],
      ["gone with its item before it landed", { n: 2, thread_id: T3(21), item_gone_at: LATER }],
    ];
    for (const [name, fields] of refused) expect(() => insert(db, "dive", { ...DIVE, ...fields }), name).toThrow(/^CHECK constraint failed/);

    // Every stored shape goes in: started, failed to start, landed and then binned, and dropped with and without a thread.
    insert(db, "dive", { ...DIVE, n: 2, thread_id: T3(21), link: LINK });
    insert(db, "dive", { ...DIVE, n: 3, start_error: START_ERROR });
    insert(db, "dive", { ...DIVE, n: 4, ...LANDED, removed_at: LATER });
    insert(db, "dive", { ...DIVE, n: 5, dropped_at: LATER });
    insert(db, "dive", { ...DIVE, n: 6, thread_id: T3(22), dropped_at: LATER });
    // A dive nests in one of its own item and section, and asks again one of its review.
    insert(db, "dive", { ...DIVE, n: 7, parent_n: 4, again_of: 2 });
    expect(db.prepare("SELECT n FROM dive ORDER BY n").all().map((d) => d.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const strangers: [string, Fields][] = [
      ["nested in a dive of another item", { n: 8, parent_n: 4, item_id: "another-item" }],
      ["nested in a dive of another section", { n: 8, parent_n: 4, section: "summary" }],
      ["nested in a dive the review lacks", { n: 8, parent_n: 6, review_id: SHELVED }],
      ["asking again a dive the review lacks", { n: 8, again_of: 99 }],
    ];
    for (const [name, fields] of strangers) expect(() => insert(db, "dive", { ...DIVE, ...fields }), name).toThrow(/^FOREIGN KEY constraint failed/);
    expect(() => insert(db, "dive", { ...DIVE, n: 7 }), "a number the review has used").toThrow(/^UNIQUE constraint failed: dive\.review_id, dive\.n/);
    expect(db.prepare("SELECT count(*) AS n FROM dive").get()).toEqual({ n: 7 });
    db.close();
  });

  it("refuses each turn its rules forbid, and gives a question one reply", () => {
    const db = migrated();
    const refused: [string, Fields][] = [
      ["a kind that is none of the three", { kind: "note" }],
      ["a question with no options", { ...QUESTION, seq: 2, options_json: null }],
      ["words with options", { options_json: "[]" }],
      ["a question with a key", { ...QUESTION, seq: 2, client_key: "k9" }],
      ["words with no key", { client_key: null }],
      ["a question marked sent", { ...QUESTION, seq: 2, sent_at: LATER }],
      ["a question marked failed", { ...QUESTION, seq: 2, send_error: START_ERROR }],
      ["a retry that replies", { kind: "retry", text: "", reply_to: 1 }],
      ["a reply to itself", { reply_to: 2 }],
      ["a reply to a later turn", { reply_to: 3 }],
      ["sent and failed", { sent_at: LATER, send_error: START_ERROR }],
    ];
    for (const [name, fields] of refused) expect(() => insert(db, "dive_turn", { ...WORDS, ...fields }), name).toThrow(/^CHECK constraint failed/);

    // Words that answer the question, then words that answer nothing, twice: only a question's reply is one of a kind.
    insert(db, "dive_turn", { ...WORDS, reply_to: 1 });
    insert(db, "dive_turn", { ...WORDS, seq: 3, client_key: "k3" });
    insert(db, "dive_turn", { ...WORDS, seq: 4, client_key: "k4", sent_at: LATER });
    insert(db, "dive_turn", { ...WORDS, seq: 5, kind: "retry", text: "", client_key: "k5", send_error: START_ERROR });
    expect(() => insert(db, "dive_turn", { ...WORDS, seq: 6, client_key: "k6", reply_to: 1 }), "a second reply to question 1").toThrow(
      /^UNIQUE constraint failed: dive_turn\.review_id, dive_turn\.dive_n, dive_turn\.reply_to/,
    );
    expect(() => insert(db, "dive_turn", { ...WORDS, seq: 6, client_key: "k3" }), "a key the dive has").toThrow(/^UNIQUE constraint failed: dive_turn\.review_id, dive_turn\.dive_n, dive_turn\.client_key/);
    expect(() => insert(db, "dive_turn", { ...WORDS, seq: 2, client_key: "k6" }), "a seq the dive has").toThrow(/^UNIQUE constraint failed: dive_turn\.review_id, dive_turn\.dive_n, dive_turn\.seq/);
    expect(() => insert(db, "dive_turn", { ...WORDS, dive_n: 9, client_key: "k6" }), "a dive the review lacks").toThrow(/^FOREIGN KEY constraint failed/);
    expect(db.prepare("SELECT seq, kind, reply_to FROM dive_turn ORDER BY seq").all()).toEqual([
      { seq: 1, kind: "question", reply_to: null },
      { seq: 2, kind: "words", reply_to: 1 },
      { seq: 3, kind: "words", reply_to: null },
      { seq: 4, kind: "words", reply_to: null },
      { seq: 5, kind: "retry", reply_to: null },
    ]);
    db.close();
  });

  it("comes up from version 5 with its dives kept, none of them from a diff, and a copy taken first", async () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 5, as the build before a diff could start a dive left it, with a dive whose start failed.
    const old = new DatabaseSync(dbPath);
    old.exec(
      `${UNDO_DRAFTS} DROP TABLE round; ALTER TABLE review DROP COLUMN author_n; DROP TABLE disposable; DROP TABLE chain_entry; DROP TABLE chain; ALTER TABLE dive DROP COLUMN diff_json; ALTER TABLE thread DROP COLUMN settles; PRAGMA user_version = 5;`,
    );
    insert(old, "dive", { ...DIVE, start_error: START_ERROR });
    old.close();

    const service = open(home);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && item.data.dives).toEqual([]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(columns(db, "dive").at(-1)).toBe("diff_json");
    expect(db.prepare("SELECT n, diff_json FROM dive").all()).toEqual([{ n: 1, diff_json: null }]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v5.db"));
    expect([copy.prepare("PRAGMA user_version").get(), columns(copy, "dive").includes("diff_json")]).toEqual([{ user_version: 5 }, false]);
    copy.close();
  });
});

describe("a database from before Update all", () => {
  const columns = (db: DatabaseSync, table: string) => db.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all().map((c) => c.name);

  it("comes up from version 6 with every thread one the user reads, and a copy taken first", async () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 6, as the build before Update all left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_DRAFTS} DROP TABLE round; ALTER TABLE review DROP COLUMN author_n; DROP TABLE disposable; DROP TABLE chain_entry; DROP TABLE chain; ALTER TABLE thread DROP COLUMN settles; PRAGMA user_version = 6;`);
    old.close();

    const service = open(home);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && item.data.threads.map((t) => [t.n, t.settles])).toEqual([[8, false]]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(columns(db, "thread").at(-1)).toBe("settles");
    expect(db.prepare("SELECT * FROM thread").all()).toEqual([{ ...ITEM_THREAD, link: null, settles: 0 }]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v6.db"));
    expect([copy.prepare("PRAGMA user_version").get(), columns(copy, "thread").includes("settles")]).toEqual([{ user_version: 6 }, false]);
    copy.close();
  });
});

describe("a database from before comment chains", () => {
  const columns = (db: DatabaseSync, table: string) => db.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all().map((c) => c.name);
  const tables = (db: DatabaseSync) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'chain%' ORDER BY name").all().map((t) => t.name);
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));

  it("comes up from version 7 with what it held, no chain on any item, and a copy taken first", async () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 7, as the build before comment chains left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_DRAFTS} DROP TABLE round; ALTER TABLE review DROP COLUMN author_n; DROP TABLE disposable; DROP TABLE chain_entry; DROP TABLE chain; PRAGMA user_version = 7;`);
    old.close();

    const service = open(home);
    const item = await service.item(REVIEW, ITEM as ItemId);
    expect(item.ok && [item.data.content, item.data.approval, item.data.threads.map((t) => t.n), item.data.chains]).toEqual([
      READ_BACK,
      { state: "stale", at: LATER },
      [8],
      [],
    ]);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect([db.prepare("SELECT * FROM item_revision").all(), db.prepare("SELECT * FROM verdict").all(), db.prepare("SELECT * FROM thread WHERE review_id = ?").all(REVIEW)]).toEqual([
      [REVISION],
      [VERDICT],
      [{ ...ITEM_THREAD, link: null, settles: 0 }],
    ]);
    expect([columns(db, "chain"), columns(db, "chain_entry")]).toEqual([
      ["review_id", "n", "item_id", "section", "quote", "diff_json", "approved_at", "item_gone_at", "created_at", "ask_thread_id", "ask_link", "ask_start_error"],
      ["review_id", "chain_n", "seq", "who", "kind", "text", "round_n", "thread_n", "created_at", "sent_at", "send_error"],
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM chain").get()).toEqual({ n: 0 });
    db.close();
    const copy = new DatabaseSync(join(home, "review.v7.db"));
    expect([copy.prepare("PRAGMA user_version").get(), tables(copy)]).toEqual([{ user_version: 7 }, []]);
    copy.close();
  });

  it("refuses each chain and entry its rules forbid", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    const CHAIN: Fields = { review_id: REVIEW, n: 1, item_id: ITEM, section: "risk", quote: "b is 42", diff_json: null, created_at: AT };
    const refusedChains: [string, Fields][] = [
      ["a quote with no section", { section: null }],
      ["a section with no quote", { quote: null }],
      ["a place in the diff with no quote", { section: null, quote: null, diff_json: "{}" }],
      ["a quote about the whole review", { item_id: null }],
    ];
    for (const [name, fields] of refusedChains) expect(() => insert(db, "chain", { ...CHAIN, ...fields }), name).toThrow(/^CHECK constraint failed/);
    insert(db, "chain", CHAIN);
    insert(db, "chain", { ...CHAIN, n: 2, section: "files", diff_json: '{"file":"src/app.ts","lines":null}' });
    insert(db, "chain", { ...CHAIN, n: 3, section: null, quote: null });
    insert(db, "chain", { ...CHAIN, n: 4, item_id: null, section: null, quote: null });

    const REQUEST: Fields = { review_id: REVIEW, chain_n: 1, seq: 1, who: "user", kind: "request", text: "Make b 20.", round_n: null, thread_n: null, created_at: AT };
    const refusedEntries: [string, Fields][] = [
      ["a writer that is neither", { who: "bot" }],
      ["a kind that is none of the four", { kind: "note" }],
      ["a reply from the user", { kind: "reply" }],
      ["a request from an agent", { who: "agent" }],
      ["a comment in a round", { kind: "comment", round_n: 1 }],
    ];
    for (const [name, fields] of refusedEntries) expect(() => insert(db, "chain_entry", { ...REQUEST, ...fields }), name).toThrow(/^CHECK constraint failed/);
    insert(db, "chain_entry", REQUEST);
    insert(db, "chain_entry", { ...REQUEST, seq: 2, who: "agent", kind: "reply", text: "Done.", thread_n: 8 });
    insert(db, "chain_entry", { ...REQUEST, seq: 3, round_n: 1 });
    expect(() => insert(db, "chain_entry", { ...REQUEST, chain_n: 9 }), "a chain the review lacks").toThrow(/^FOREIGN KEY constraint failed/);
    expect(db.prepare("SELECT n, item_id, section, quote IS NOT NULL AS quoted FROM chain ORDER BY n").all()).toEqual([
      { n: 1, item_id: ITEM, section: "risk", quoted: 1 },
      { n: 2, item_id: ITEM, section: "files", quoted: 1 },
      { n: 3, item_id: ITEM, section: null, quoted: 0 },
      { n: 4, item_id: null, section: null, quoted: 0 },
    ]);
    expect(db.prepare("SELECT seq, who, kind, round_n FROM chain_entry ORDER BY seq").all()).toEqual([
      { seq: 1, who: "user", kind: "request", round_n: null },
      { seq: 2, who: "agent", kind: "reply", round_n: null },
      { seq: 3, who: "user", kind: "request", round_n: 1 },
    ]);
    db.close();
  });
});

/** Takes a database back from version 14 to 13. */
const UNDO_PR = "ALTER TABLE review DROP COLUMN pr_json;";

/** Takes a database back from version 14 to 12. SQLite drops no column another's CHECK names, so each column goes before the one its CHECK names. */
const UNDO_ROUND_KINDS =
  UNDO_PR +
  " ALTER TABLE round DROP COLUMN ran_at; ALTER TABLE round DROP COLUMN prior_run; ALTER TABLE round DROP COLUMN prior_known; ALTER TABLE round DROP COLUMN over_at; ALTER TABLE round DROP COLUMN kind;";

/** Takes a database back from version 14 to 11. */
const UNDO_DRAFTS = UNDO_ROUND_KINDS + " CREATE TABLE draft(review_id TEXT NOT NULL, item_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(review_id, item_id));";

/** Takes a database back from version 14 to 10. */
const UNDO_DISCUSS = `${UNDO_DRAFTS} DROP TABLE disposable;`;

/** Takes a database back from version 14 to 9. SQLite drops no column another's CHECK or an index names, so the order matters. */
const UNDO_ASKS =
  UNDO_DISCUSS +
  " DROP INDEX chain_by_ask; ALTER TABLE chain DROP COLUMN ask_link; ALTER TABLE chain DROP COLUMN ask_start_error; ALTER TABLE chain DROP COLUMN ask_thread_id; ALTER TABLE chain_entry DROP COLUMN send_error; ALTER TABLE chain_entry DROP COLUMN sent_at;";

describe("a database from before rounds", () => {
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  const GENERATE: Fields = {
    review_id: REVIEW,
    n: 1,
    item_id: null,
    purpose: "generate",
    thread_id: T3(1),
    title: "Write the review: Feature work",
    message: null,
    mode: "tip",
    branch: null,
    start_sha: null,
    state: "closed",
    error: null,
    created_at: AT,
    active_at: AT,
  };

  it("comes up from version 8 with the newest started thread that writes each review as its author, and a copy taken first", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 8, as the build before rounds left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_ASKS} DROP TABLE round; ALTER TABLE review DROP COLUMN author_n; PRAGMA user_version = 8;`);
    insert(old, "thread", GENERATE);
    insert(old, "thread", { ...GENERATE, n: 2, thread_id: T3(2), state: "started" });
    // Newer still, but T3 never started it, so it writes nothing yet.
    insert(old, "thread", { ...GENERATE, n: 3, thread_id: null, state: "start_failed", error: START_ERROR });
    insert(old, "chain", { review_id: REVIEW, n: 1, item_id: ITEM, created_at: AT });
    insert(old, "chain_entry", { review_id: REVIEW, chain_n: 1, seq: 1, who: "user", kind: "request", text: "Make b 20.", created_at: AT });
    old.close();

    open(home).close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare("SELECT id, author_n FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, author_n: null },
      { id: REVIEW, author_n: 2 },
    ]);
    expect([
      db.prepare("SELECT n, purpose, thread_id, state FROM thread WHERE review_id = ? ORDER BY n").all(REVIEW),
      db.prepare("SELECT chain_n, seq, kind, text, round_n FROM chain_entry").all(),
      db.prepare("SELECT count(*) AS n FROM round").get(),
    ]).toEqual([
      [
        { n: 1, purpose: "generate", thread_id: T3(1), state: "closed" },
        { n: 2, purpose: "generate", thread_id: T3(2), state: "started" },
        { n: 3, purpose: "generate", thread_id: null, state: "start_failed" },
        { n: 8, purpose: null, thread_id: T3(8), state: "closed" },
      ],
      [{ chain_n: 1, seq: 1, kind: "request", text: "Make b 20.", round_n: null }],
      { n: 0 },
    ]);
    expect(db.prepare("SELECT name FROM pragma_table_info('round') ORDER BY cid").all().map((c) => c.name)).toEqual(["review_id", "n", "author_n", "sent_at", "send_error", "created_at", "kind", "over_at", "prior_known", "prior_run", "ran_at"]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v8.db"));
    expect([
      copy.prepare("PRAGMA user_version").get(),
      copy.prepare("SELECT name FROM sqlite_master WHERE name = 'round'").all(),
      copy.prepare(REVIEW_COLUMNS).all().map((c) => c.name),
      copy.prepare("SELECT count(*) AS n FROM thread WHERE purpose = 'generate'").get(),
    ]).toEqual([{ user_version: 8 }, [], ["id", "project_id", "title", "base", "tip", "created_at", "settled_at", "path_json"], { n: 3 }]);
    copy.close();
  });

  it("refuses a round both sent and not sent", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    const ROUND: Fields = { review_id: REVIEW, n: 1, author_n: 8, sent_at: AT, send_error: null, created_at: AT };
    expect(() => insert(db, "round", { ...ROUND, send_error: "t3 did not answer" })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "round", { ...ROUND, review_id: "r_nothere" })).toThrow(/^FOREIGN KEY constraint failed/);
    insert(db, "round", ROUND);
    insert(db, "round", { ...ROUND, n: 2, author_n: null, sent_at: null });
    expect(db.prepare("SELECT n, author_n, sent_at FROM round ORDER BY n").all()).toEqual([
      { n: 1, author_n: 8, sent_at: AT },
      { n: 2, author_n: null, sent_at: null },
    ]);
    db.close();
  });
});

describe("a database from before Asks", () => {
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  const ENTRY: Fields = { review_id: REVIEW, chain_n: 1, seq: 1, who: "user", kind: "request", text: "Make b 20.", created_at: AT };

  it("comes up from version 9 with every chain and entry kept, no chain with a thread, and a copy taken first", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 9, as the build before Asks left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_ASKS} PRAGMA user_version = 9;`);
    insert(old, "chain", { review_id: REVIEW, n: 1, item_id: ITEM, created_at: AT });
    insert(old, "chain_entry", ENTRY);
    old.close();

    open(home).close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect([
      db.prepare("SELECT n, item_id, ask_thread_id, ask_link, ask_start_error FROM chain").all(),
      db.prepare("SELECT seq, kind, text, sent_at, send_error FROM chain_entry ORDER BY seq").all(),
    ]).toEqual([
      [{ n: 1, item_id: ITEM, ask_thread_id: null, ask_link: null, ask_start_error: null }],
      [{ seq: 1, kind: "request", text: "Make b 20.", sent_at: null, send_error: null }],
    ]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v9.db"));
    expect([
      copy.prepare("PRAGMA user_version").get(),
      copy.prepare("SELECT name FROM pragma_table_info('chain') ORDER BY cid").all().map((c) => c.name),
      copy.prepare("SELECT name FROM pragma_table_info('chain_entry') ORDER BY cid").all().map((c) => c.name).includes("sent_at"),
      copy.prepare("SELECT seq, kind FROM chain_entry ORDER BY seq").all(),
    ]).toEqual([
      { user_version: 9 },
      ["review_id", "n", "item_id", "section", "quote", "diff_json", "approved_at", "item_gone_at", "created_at"],
      false,
      [{ seq: 1, kind: "request" }],
    ]);
    copy.close();
  });

  it("refuses a chain with both a thread and a start error, a link with no thread, and an entry both sent and refused or sent that is no Ask", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    insert(db, "chain", { review_id: REVIEW, n: 1, item_id: ITEM, created_at: AT });
    const ask = (fields: Fields) => db.prepare(`UPDATE chain SET ${Object.keys(fields).map((k) => `${k} = ?`).join(", ")} WHERE n = 1`).run(...Object.values(fields));
    expect(() => ask({ ask_thread_id: T3(1), ask_start_error: "t3 did not answer" })).toThrow(/^CHECK constraint failed/);
    expect(() => ask({ ask_link: "https://t3.example/t/1" })).toThrow(/^CHECK constraint failed/);
    ask({ ask_start_error: "t3 did not answer" });
    ask({ ask_start_error: null, ask_thread_id: T3(1), ask_link: "https://t3.example/t/1" });
    const ASK: Fields = { ...ENTRY, kind: "ask", text: "Why 20?" };
    expect(() => insert(db, "chain_entry", { ...ASK, sent_at: AT, send_error: "t3 did not answer" })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "chain_entry", { ...ENTRY, sent_at: AT })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "chain_entry", { ...ENTRY, send_error: "t3 did not answer" })).toThrow(/^CHECK constraint failed/);
    insert(db, "chain_entry", { ...ASK, sent_at: AT });
    insert(db, "chain_entry", { ...ASK, seq: 2, send_error: "t3 did not answer" });
    expect([
      db.prepare("SELECT ask_thread_id, ask_link, ask_start_error FROM chain").get(),
      db.prepare("SELECT seq, sent_at, send_error FROM chain_entry ORDER BY seq").all(),
    ]).toEqual([
      { ask_thread_id: T3(1), ask_link: "https://t3.example/t/1", ask_start_error: null },
      [
        { seq: 1, sent_at: AT, send_error: null },
        { seq: 2, sent_at: null, send_error: "t3 did not answer" },
      ],
    ]);
    db.close();
  });
});

describe("a database from before disposable threads", () => {
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  const CHAIN: Fields = { review_id: REVIEW, n: 1, item_id: ITEM, created_at: AT };
  const ENTRY: Fields = { review_id: REVIEW, chain_n: 1, seq: 1, who: "user", kind: "ask", text: "Why 20?", created_at: AT };

  it("comes up from version 10 with every chain, Ask thread and entry kept, no disposable thread, and a copy taken first", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 10, as the build before disposable threads left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_DISCUSS} PRAGMA user_version = 10;`);
    insert(old, "chain", { ...CHAIN, ask_thread_id: T3(1), ask_link: "https://t3.example/t/1" });
    insert(old, "chain", { ...CHAIN, n: 2, approved_at: AT });
    insert(old, "chain_entry", { ...ENTRY, sent_at: AT });
    insert(old, "chain_entry", { ...ENTRY, seq: 2, who: "agent", kind: "reply", text: "Because 20 is the limit." });
    insert(old, "chain_entry", { ...ENTRY, chain_n: 2, kind: "comment", text: "Fine as it is." });
    old.close();

    open(home).close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect([
      db.prepare("SELECT n, ask_thread_id, ask_link, approved_at FROM chain ORDER BY n").all(),
      db.prepare("SELECT chain_n, seq, who, kind, text, sent_at FROM chain_entry ORDER BY chain_n, seq").all(),
      db.prepare("SELECT name FROM pragma_table_info('disposable') ORDER BY cid").all().map((c) => c.name),
      db.prepare("SELECT count(*) AS n FROM disposable").get(),
    ]).toEqual([
      [
        { n: 1, ask_thread_id: T3(1), ask_link: "https://t3.example/t/1", approved_at: null },
        { n: 2, ask_thread_id: null, ask_link: null, approved_at: AT },
      ],
      [
        { chain_n: 1, seq: 1, who: "user", kind: "ask", text: "Why 20?", sent_at: AT },
        { chain_n: 1, seq: 2, who: "agent", kind: "reply", text: "Because 20 is the limit.", sent_at: null },
        { chain_n: 2, seq: 1, who: "user", kind: "comment", text: "Fine as it is.", sent_at: null },
      ],
      ["review_id", "chain_n", "n", "thread_id", "link", "error", "created_at"],
      { n: 0 },
    ]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v10.db"));
    expect([
      copy.prepare("PRAGMA user_version").get(),
      copy.prepare("SELECT name FROM pragma_table_info('chain') ORDER BY cid").all().map((c) => c.name),
      copy.prepare("SELECT count(*) AS n FROM chain_entry").get(),
    ]).toEqual([
      { user_version: 10 },
      ["review_id", "n", "item_id", "section", "quote", "diff_json", "approved_at", "item_gone_at", "created_at", "ask_thread_id", "ask_link", "ask_start_error"],
      { n: 3 },
    ]);
    copy.close();
  });

  it("refuses an error beside a thread, a link with no thread, a thread kept twice and a chain the review lacks", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = ON");
    insert(db, "chain", CHAIN);
    const START: Fields = { review_id: REVIEW, chain_n: 1, created_at: AT };
    expect(() => insert(db, "disposable", { ...START, n: 1, thread_id: T3(1), error: "t3 did not answer" }), "an error beside a thread").toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "disposable", { ...START, n: 1, link: "https://t3.example/t/1" }), "a link with no thread").toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "disposable", { ...START, chain_n: 2, n: 1 }), "a chain the review lacks").toThrow(/FOREIGN KEY constraint failed/);
    insert(db, "disposable", { ...START, n: 1, thread_id: T3(1), link: "https://t3.example/t/1" });
    expect(() => insert(db, "disposable", { ...START, n: 2, thread_id: T3(1) }), "a thread kept twice").toThrow(/UNIQUE constraint failed/);
    insert(db, "disposable", { ...START, n: 2, error: "t3 did not answer" });
    insert(db, "disposable", { ...START, n: 3 });
    expect(db.prepare("SELECT n, thread_id, link, error FROM disposable ORDER BY n").all()).toEqual([
      { n: 1, thread_id: T3(1), link: "https://t3.example/t/1", error: null },
      { n: 2, thread_id: null, link: null, error: "t3 did not answer" },
      { n: 3, thread_id: null, link: null, error: null },
    ]);
    db.close();
  });
});

describe("a database a newer build wrote", () => {
  it("is refused at startup in plain words, and left as it was", async () => {
    const home = tempDir("review-newer-");
    checkReviewHome(home, true);
    const dbPath = dbFile(home);
    const newer = new DatabaseSync(dbPath);
    newer.exec("CREATE TABLE thread(n INTEGER PRIMARY KEY, shape TEXT); PRAGMA user_version = 99;");
    newer.close();

    const refused = await startServer({ home, trackerMs: 0 }).then(
      () => "started",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(refused).toMatch(/review\.db was written by a newer revdoc\. Its data is at version 99, and this build reads up to version \d+\. Update revdoc to open it\.$/);

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
    expect(db.prepare("SELECT name FROM pragma_table_info('thread') ORDER BY cid").all().map((c) => c.name)).toEqual(["n", "shape"]);
    db.close();
    expect(existsSync(join(home, "review.v99.db"))).toBe(false);
  });
});

/** What version 22 added to a decision's row, in the order it added them. */
const READ = ["client", "operation", "token", "item_revision", "content_hash", "base_sha", "merge_base", "tip_sha", "restores"];

describe("a new database", () => {
  it("is made with no copy beside it", () => {
    const home = tempDir("review-fresh-");
    open(home).close();
    expect(existsSync(join(home, "review.v0.db"))).toBe(false);
    expect(existsSync(join(home, "review.v1.db"))).toBe(false);
    expect(existsSync(join(home, "review.v2.db"))).toBe(false);
    expect(existsSync(join(home, "review.v3.db"))).toBe(false);
    expect(existsSync(join(home, "review.v4.db"))).toBe(false);
  });

  it("has the columns that say what a decision was made on and the two tables of pins, with no row in them", () => {
    const home = tempDir("review-fresh-");
    open(home).close();
    const db = new DatabaseSync(dbFile(home));
    const columns = (table: string) => db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(table).map((c) => c.name);
    expect(columns("review_decision")).toEqual(["seq", "review_id", "scope", "subject", "record_json", ...READ]);
    expect(columns("review_pin")).toEqual(["review_id", "sha", "state"]);
    expect(columns("review_pin_release")).toEqual(["review_id", "sha", "repo_git"]);
    expect(["review_decision", "review_pin", "review_pin_release"].map((table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n)).toEqual([0, 0, 0]);
    db.close();
  });
});

describe("a database from before drafts became comments", () => {
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  /** An item named so it sorts first, placed last, so the new chains are numbered by the review's order and not by name. */
  const LAST = "aaa-placed-last";
  const BLANK = "blank-words";
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  it("comes up from version 11 with each draft that holds words a comment about its item, numbered after the review's chains, the table gone and a copy taken first", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 11, as the build before drafts became comments left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_DRAFTS} PRAGMA user_version = 11;`);
    insert(old, "item", { review_id: REVIEW, id: BLANK, position: 1, revision: 1 });
    insert(old, "item", { review_id: REVIEW, id: LAST, position: 2, revision: 1 });
    insert(old, "chain", { review_id: REVIEW, n: 1, item_id: ITEM, created_at: AT });
    insert(old, "chain", { review_id: REVIEW, n: 2, item_id: ITEM, created_at: AT, approved_at: AT });
    insert(old, "chain_entry", { review_id: REVIEW, chain_n: 1, seq: 1, who: "user", kind: "request", text: "Make b 20.", created_at: AT });
    // Every character JavaScript's trim strips, and nothing else, so this draft is blank.
    insert(old, "draft", { review_id: REVIEW, item_id: BLANK, text: " \t\n\r\v\f\u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff" });
    insert(old, "draft", { review_id: REVIEW, item_id: ITEM, text: "\n  Why is b 20?\u00a0\n" });
    insert(old, "draft", { review_id: REVIEW, item_id: LAST, text: `Name the limit.\n\n${"So it reads. ".repeat(400)}` });
    old.close();

    open(home).close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'draft'").all()).toEqual([]);
    const chains = db.prepare("SELECT n, item_id, section, quote, diff_json, approved_at, created_at FROM chain WHERE review_id = ? ORDER BY n").all(REVIEW);
    expect(chains.map(({ created_at, ...chain }) => chain)).toEqual([
      { n: 1, item_id: ITEM, section: null, quote: null, diff_json: null, approved_at: null },
      { n: 2, item_id: ITEM, section: null, quote: null, diff_json: null, approved_at: AT },
      { n: 3, item_id: ITEM, section: null, quote: null, diff_json: null, approved_at: null },
      { n: 4, item_id: LAST, section: null, quote: null, diff_json: null, approved_at: null },
    ]);
    expect(chains.slice(2).map((c) => ISO.test(String(c.created_at)))).toEqual([true, true]);
    expect(db.prepare("SELECT chain_n, seq, who, kind, text, round_n, thread_n FROM chain_entry WHERE review_id = ? ORDER BY chain_n, seq").all(REVIEW)).toEqual([
      { chain_n: 1, seq: 1, who: "user", kind: "request", text: "Make b 20.", round_n: null, thread_n: null },
      { chain_n: 3, seq: 1, who: "user", kind: "comment", text: "Why is b 20?", round_n: null, thread_n: null },
      // The whole text, past what a new comment may hold, since cutting it would lose words.
      { chain_n: 4, seq: 1, who: "user", kind: "comment", text: `Name the limit.\n\n${"So it reads. ".repeat(400).trimEnd()}`, round_n: null, thread_n: null },
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM chain WHERE review_id = ?").get(SHELVED)).toEqual({ n: 0 });
    db.close();
    const copy = new DatabaseSync(join(home, "review.v11.db"));
    expect([copy.prepare("PRAGMA user_version").get(), copy.prepare("SELECT item_id FROM draft ORDER BY item_id").all().map((d) => d.item_id)]).toEqual([
      { user_version: 11 },
      [LAST, ITEM, BLANK],
    ]);
    copy.close();
  });
});

describe("a database from before sync and tighten rounds", () => {
  type Fields = Record<string, string | number | null>;
  const insert = (db: DatabaseSync, table: string, row: Fields) =>
    db
      .prepare(`INSERT INTO ${table}(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  const ROUND: Fields = { review_id: REVIEW, n: 1, author_n: 8, sent_at: AT, send_error: null, created_at: AT };

  it("comes up from version 12 with every round a changes round that is not over, and a copy taken first", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 12, as the build before sync and tighten rounds left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_ROUND_KINDS} PRAGMA user_version = 12;`);
    insert(old, "round", ROUND);
    insert(old, "round", { ...ROUND, n: 2, sent_at: null, send_error: "t3 did not answer" });
    insert(old, "chain", { review_id: REVIEW, n: 1, item_id: ITEM, created_at: AT });
    insert(old, "chain_entry", { review_id: REVIEW, chain_n: 1, seq: 1, who: "user", kind: "request", text: "Make b 20.", round_n: 1, created_at: AT });
    old.close();

    open(home).close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    // No round knew the author's latest run, so each is read as the app reads a round sent before a restart it saw nothing of.
    expect(db.prepare("SELECT n, author_n, sent_at, send_error, kind, over_at, prior_known, prior_run, ran_at FROM round WHERE review_id = ? ORDER BY n").all(REVIEW)).toEqual([
      { n: 1, author_n: 8, sent_at: AT, send_error: null, kind: "changes", over_at: null, prior_known: 0, prior_run: null, ran_at: null },
      { n: 2, author_n: 8, sent_at: null, send_error: "t3 did not answer", kind: "changes", over_at: null, prior_known: 0, prior_run: null, ran_at: null },
    ]);
    expect(db.prepare("SELECT chain_n, seq, round_n FROM chain_entry WHERE review_id = ?").all(REVIEW)).toEqual([{ chain_n: 1, seq: 1, round_n: 1 }]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v12.db"));
    expect([copy.prepare("PRAGMA user_version").get(), copy.prepare("SELECT name FROM pragma_table_info('round') ORDER BY cid").all().map((c) => c.name)]).toEqual([
      { user_version: 12 },
      ["review_id", "n", "author_n", "sent_at", "send_error", "created_at"],
    ]);
    copy.close();
  });

  it("refuses a round of no known kind, and a changes round or an unsent round marked over", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    expect(() => insert(db, "round", { ...ROUND, kind: "cover" })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "round", { ...ROUND, over_at: AT })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "round", { ...ROUND, kind: "sync", sent_at: null, over_at: AT })).toThrow(/^CHECK constraint failed/);
    insert(db, "round", { ...ROUND, kind: "sync", over_at: AT });
    insert(db, "round", { ...ROUND, n: 2, kind: "tighten" });
    insert(db, "round", { ...ROUND, n: 3 });
    expect(db.prepare("SELECT n, kind, over_at FROM round WHERE review_id = ? ORDER BY n").all(REVIEW)).toEqual([
      { n: 1, kind: "sync", over_at: AT },
      { n: 2, kind: "tighten", over_at: null },
      { n: 3, kind: "changes", over_at: null },
    ]);
    db.close();
  });

  it("refuses a run the author had before a round that was never sent, a run without saying one was known, and a run since an unsent round", () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    const db = new DatabaseSync(dbPath);
    expect(() => insert(db, "round", { ...ROUND, prior_known: 2 })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "round", { ...ROUND, sent_at: null, send_error: "t3 did not answer", prior_known: 1 })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "round", { ...ROUND, prior_run: "run-1" })).toThrow(/^CHECK constraint failed/);
    expect(() => insert(db, "round", { ...ROUND, sent_at: null, send_error: "t3 did not answer", ran_at: AT })).toThrow(/^CHECK constraint failed/);
    insert(db, "round", { ...ROUND, prior_known: 1, prior_run: "run-1", ran_at: AT });
    // A send that started the author knew it had no run before the round.
    insert(db, "round", { ...ROUND, n: 2, kind: "sync", prior_known: 1 });
    insert(db, "round", { ...ROUND, n: 3 });
    expect(db.prepare("SELECT n, prior_known, prior_run, ran_at FROM round WHERE review_id = ? ORDER BY n").all(REVIEW)).toEqual([
      { n: 1, prior_known: 1, prior_run: "run-1", ran_at: AT },
      { n: 2, prior_known: 1, prior_run: null, ran_at: null },
      { n: 3, prior_known: 0, prior_run: null, ran_at: null },
    ]);
    db.close();
  });
});

describe("a database from before PR descriptions", () => {
  const PR = { title: "Grow the constants", body: "The app gains a fourth constant.\n\nChecked with `npm test`." };

  it("comes up from version 13 with every review as it was and none with a PR description, takes one, and a copy taken first", async () => {
    const { home, dbPath } = v4Home();
    open(home).close();
    // Back to version 13, as the build before PR descriptions left it.
    const old = new DatabaseSync(dbPath);
    old.exec(`${UNDO_PR} PRAGMA user_version = 13;`);
    old.close();

    const service = open(home);
    const before = await service.view(REVIEW);
    expect(before.ok && [before.data.review.title, before.data.items.map((i) => i.id), before.data.path, before.data.pr]).toEqual(["Feature work", [ITEM], { groups: [{ why: "Constants grow", items: [ITEM] }], unplaced: [] }, null]);
    const shelved = await service.view(SHELVED);
    expect(shelved.ok && [shelved.data.review.settledAt, shelved.data.pr]).toEqual([LATER, null]);
    const manifest = { format: 1, review: REVIEW, chapters: [{ n: 1, title: "Core", blurb: "The app's own code." }], items: [], pr: PR };
    const pull = await service.pull(REVIEW, []);
    if (!pull.ok) throw new Error(pull.error.message);
    const committed = await service.commit(REVIEW, { thread: null, basis: pull.data.basis, note: null, files: { "review.json": { text: JSON.stringify(manifest) } } }, { thread: null });
    expect(committed.ok && [committed.data.pr, committed.data.warnings]).toEqual([true, []]);
    const after = await service.view(REVIEW);
    expect(after.ok && after.data.pr).toEqual(PR);
    service.close();

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare("SELECT id, pr_json FROM review ORDER BY id").all()).toEqual([
      { id: SHELVED, pr_json: null },
      { id: REVIEW, pr_json: JSON.stringify(PR) },
    ]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v13.db"));
    expect([copy.prepare("PRAGMA user_version").get(), copy.prepare(REVIEW_COLUMNS).all().map((c) => c.name)]).toEqual([
      { user_version: 13 },
      ["id", "project_id", "title", "base", "tip", "created_at", "settled_at", "path_json", "author_n"],
    ]);
    copy.close();
  });
});

describe("a database from before decisions said what was read", () => {
  const UNDO_RECORDS = `DROP TABLE review_pin; DROP TABLE review_pin_release; ${READ.map((column) => `ALTER TABLE review_decision DROP COLUMN ${column};`).join(" ")}`;
  const DECISIONS = "SELECT seq, review_id, scope, subject, record_json FROM review_decision ORDER BY seq";
  const PINS = "SELECT review_id, sha, state FROM review_pin ORDER BY review_id, sha";
  const sha = (digit: string, length = 40) => digit.repeat(length);
  const [BASE, TIP, LATER_BASE, LATER_TIP, WHOLE] = [sha("a"), sha("b"), sha("c"), sha("d"), sha("e")];
  /** Commits of a repository that names them by SHA-256. */
  const [LONG_BASE, LONG_TIP] = [sha("1", 64), sha("2", 64)];
  const on = (baseSha: unknown, mergeBase: unknown, tipSha: unknown) => ({ kind: "ok", baseSha, mergeBase, tipSha });
  const approval = (comparison?: object) => JSON.stringify({ kind: "item", item: ITEM, revision: 1, bindings: [], approved: true, at: AT, ...(comparison && { comparison }) });
  const mark = (comparison: object) => JSON.stringify({ kind: "file", path: "src/app.ts", fingerprint: "f", value: "all", anchors: [], via: "file", count: 1, at: AT, comparison });
  /** Each decision as the build before wrote it: on an open and a settled review, of an item and of a file. */
  const STORED = [
    { review_id: REVIEW, scope: "item", subject: ITEM, record_json: approval(on(BASE, BASE, TIP)) },
    // The file was marked on the comparison the item was approved on, so the two share every commit.
    { review_id: REVIEW, scope: "file", subject: "src/app.ts", record_json: mark(on(BASE, BASE, TIP)) },
    // The base moved and the branch was merged with it: only the first base is shared.
    { review_id: REVIEW, scope: "item", subject: ITEM, record_json: approval(on(BASE, LATER_BASE, LATER_TIP)) },
    { review_id: SHELVED, scope: "item", subject: ITEM, record_json: approval(on(LONG_BASE, LONG_BASE, LONG_TIP)) },
    // The settled review read the same tip as the open one, and each lists it.
    { review_id: SHELVED, scope: "file", subject: "src/app.ts", record_json: mark(on(BASE, BASE, TIP)) },
    { review_id: REVIEW, scope: "item", subject: "no-comparison", record_json: approval() },
    // A branch's name, a number, an ID in capitals, one a digit short and one followed by a line break name no commit. The whole ID beside them does.
    { review_id: REVIEW, scope: "file", subject: "docs/notes.md", record_json: mark(on("feature", 7, sha("A"))) },
    { review_id: REVIEW, scope: "file", subject: "docs/notes.md", record_json: mark(on(sha("f", 39), `${sha("f")}\n`, WHOLE)) },
    // SQLite's text functions stop at a NUL, so this one must not pass for the six characters before it.
    { review_id: REVIEW, scope: "file", subject: "docs/notes.md", record_json: mark(on(`abcdef\0${"x".repeat(33)}`, WHOLE, WHOLE)) },
    { review_id: REVIEW, scope: "item", subject: "cut-short", record_json: '{"kind":"item","comparison":{"baseSha":"' + sha("9") },
  ].map((row, i) => ({ seq: i + 1, ...row }));
  const LISTED = [
    ...[SHELVED, REVIEW].flatMap((review_id) => [BASE, TIP].map((sha) => ({ review_id, sha }))),
    { review_id: SHELVED, sha: LONG_BASE },
    { review_id: SHELVED, sha: LONG_TIP },
    ...[LATER_BASE, LATER_TIP, WHOLE].map((sha) => ({ review_id: REVIEW, sha })),
  ].map((pin) => ({ ...pin, state: "wanted" })).sort((a, b) => (a.review_id + a.sha < b.review_id + b.sha ? -1 : 1));

  /** A home at version 21 that holds `STORED`. */
  function before(): { home: string; dbPath: string } {
    const made = v4Home();
    open(made.home).close();
    // Back to version 21, as the build before decisions said what was read left it.
    const old = new DatabaseSync(made.dbPath);
    old.exec(`${UNDO_RECORDS} PRAGMA user_version = 21;`);
    const store = old.prepare("INSERT INTO review_decision(review_id, scope, subject, record_json) VALUES (?, ?, ?, ?)");
    for (const row of STORED) store.run(row.review_id, row.scope, row.subject, row.record_json);
    old.close();
    return made;
  }
  // The store alone brings the data up to date. The service also pins at its start, which changes the states read here.
  const upgrade = (dbPath: string) => new Store(dbPath).close();

  it("comes up from version 21 with every decision as it was, nothing said of what was read, each commit listed once, and a copy taken first", () => {
    const { home, dbPath } = before();
    upgrade(dbPath);

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare("SELECT id, settled_at FROM review ORDER BY id").all()).toEqual([{ id: SHELVED, settled_at: LATER }, { id: REVIEW, settled_at: null }]);
    expect(db.prepare(DECISIONS).all()).toEqual(STORED);
    const empty = Object.fromEntries(READ.map((column) => [column, null]));
    expect(db.prepare(`SELECT ${READ.join(", ")} FROM review_decision ORDER BY seq`).all()).toEqual(STORED.map(() => empty));
    expect(db.prepare(PINS).all()).toEqual(LISTED);
    expect(db.prepare("SELECT count(*) AS n FROM review_pin_release").get()).toEqual({ n: 0 });
    db.close();
    const copy = new DatabaseSync(join(home, "review.v21.db"));
    expect([copy.prepare("PRAGMA user_version").get(), copy.prepare(DECISIONS).all(), copy.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'review_pin%'").all()]).toEqual([{ user_version: 21 }, STORED, []]);
    copy.close();
  });

  it("is as it was when the step runs on it again, with a pin git has written since still marked so", () => {
    const { dbPath } = before();
    upgrade(dbPath);
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE review_pin SET state = 'held' WHERE review_id = ? AND sha = ?").run(REVIEW, TIP);
    db.prepare("UPDATE review_pin SET state = 'gone' WHERE review_id = ? AND sha = ?").run(SHELVED, LONG_TIP);
    const all = () => [
      db.prepare("SELECT * FROM review_decision ORDER BY seq").all(),
      db.prepare(PINS).all(),
      db.prepare("SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('review_decision', 'review_pin', 'review_pin_release') ORDER BY name").all(),
    ];
    const once = all();
    expect(once[1]).toEqual(LISTED.map((pin) => (pin.sha === TIP && pin.review_id === REVIEW ? { ...pin, state: "held" } : pin.sha === LONG_TIP ? { ...pin, state: "gone" } : pin)));
    RECORD_SCHEMA(db);
    expect(all()).toEqual(once);
    db.close();
  });
});

describe("a database from before receipts named their client", () => {
  const RECEIPTS = "SELECT review_id, operation, digest, receipt_json, created_at FROM request_operation ORDER BY review_id, operation";
  const SENDS = "SELECT id, review_id, operation, state, selection_json, policy_json, plan, job, round_n, problem, created_at FROM accepted_send ORDER BY id";
  const CHOSEN = "SELECT review_id, chain_n, seq, batch FROM selected_entry ORDER BY review_id, chain_n, seq";
  const PLACES = "SELECT review_id, client, place_json, at FROM reading_position ORDER BY review_id, client";
  const RUNS = "SELECT seq, id, review_id, plan, outcome, started_at, finished_at FROM verification_run ORDER BY seq";
  const SHAPES = "SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('request_operation', 'accepted_send', 'selected_entry', 'reading_position', 'verification_run') ORDER BY name";
  const columns = (db: DatabaseSync, table: string) => db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(table).map((c) => c.name);
  const all = (db: DatabaseSync) => [RECEIPTS, SENDS, CHOSEN, PLACES, RUNS].map((sql) => db.prepare(sql).all());

  /**
   * A home at version 22 with rows in each table the step changes: receipts of two reviews under one ID, a report's
   * receipt, a send that is being planned with the two entries chosen for it, a send that is over, and a position. And
   * runs of two test commands in one review and of one of them in the other, as they are once older runs were deleted.
   */
  function before(): { home: string; dbPath: string } {
    const made = v4Home();
    open(made.home).close();
    backToVersion22(made.dbPath);
    const old = new DatabaseSync(made.dbPath);
    old.exec(`
      INSERT INTO chain(review_id, n, created_at) VALUES ('${REVIEW}', 1, '${AT}'), ('${SHELVED}', 1, '${AT}');
      INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, created_at) VALUES
        ('${REVIEW}', 1, 1, 'user', 'request', 'Round the corners', '${AT}'),
        ('${REVIEW}', 1, 2, 'user', 'request', 'Darken the background', '${AT}'),
        ('${SHELVED}', 1, 1, 'user', 'request', 'Name the helper', '${AT}');
      INSERT INTO request_operation(review_id, operation, digest, receipt_json, created_at) VALUES
        ('${REVIEW}', 'operation-1', 'digest-1', '{"operation":"operation-1","entries":[{"chain":1,"seq":1}]}', '${AT}'),
        ('${SHELVED}', 'operation-1', 'digest-2', '{"operation":"operation-1","entries":[{"chain":1,"seq":1}]}', '${LATER}'),
        ('${REVIEW}', 'report/3/1', 'digest-3', '{"chain":1,"warnings":[],"left":{"kind":"finished"}}', '${LATER}');
      INSERT INTO accepted_send(id, review_id, operation, state, selection_json, policy_json, plan, job, round_n, problem, created_at) VALUES
        (3, '${REVIEW}', 'operation-1', 'planning', '[{"chain":1,"seq":1,"version":"v"},{"chain":1,"seq":2,"version":"w"}]', '{"scope":"s"}', '{"kind":"send_round"}', NULL, NULL, NULL, '${AT}'),
        (7, '${SHELVED}', 'operation-1', 'failed', '[]', '{}', '{"kind":"send_round"}', NULL, NULL, 'A selected request was withdrawn.', '${LATER}');
      INSERT INTO selected_entry(review_id, chain_n, seq, batch) VALUES ('${REVIEW}', 1, 1, 3), ('${REVIEW}', 1, 2, 3);
      INSERT INTO reading_position(review_id, client, place_json, at) VALUES ('${REVIEW}', 'desktop', '{"kind":"item","item":"${ITEM}"}', '${AT}');
      INSERT INTO verification_run(seq, id, review_id, plan, command, steps_json, folder, branch, head, inputs, uncommitted, outcome, started_at, finished_at) VALUES
        (4, 'run-4', '${REVIEW}', 'test', 'c', '[]', '', '', '', '', 0, 'failed', '${AT}', '${AT}'),
        (5, 'run-5', '${SHELVED}', 'test', 'c', '[]', '', '', '', '', 0, 'passed', '${AT}', '${AT}'),
        (9, 'run-9', '${REVIEW}', 'lint', 'c', '[]', '', '', '', '', 0, 'passed', '${AT}', '${AT}'),
        (12, 'run-12', '${REVIEW}', 'test', 'c', '[]', '', '', '', '', 0, 'passed', '${LATER}', '${LATER}');
    `);
    old.close();
    return made;
  }
  const upgrade = (dbPath: string) => new Store(dbPath).close();

  it("comes up from version 22 with every receipt, send, chosen entry, position and test run as it was, each receipt and send the desktop's, each run numbered among its command's, and a copy taken first", () => {
    const { home, dbPath } = before();
    const old = new DatabaseSync(dbPath, { readOnly: true });
    const stored = all(old);
    expect(stored.map((rows) => rows.length)).toEqual([3, 2, 2, 1, 4]);
    expect([columns(old, "request_operation"), columns(old, "accepted_send"), columns(old, "reading_position")].flat()).not.toEqual(expect.arrayContaining(["client_order"]));
    old.close();

    upgrade(dbPath);

    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(all(db)).toEqual(stored);
    expect(db.prepare("SELECT DISTINCT client FROM request_operation").all()).toEqual([{ client: "desktop" }]);
    expect(db.prepare("SELECT DISTINCT client FROM accepted_send").all()).toEqual([{ client: "desktop" }]);
    expect(db.prepare("SELECT client_order FROM reading_position").all()).toEqual([{ client_order: null }]);
    expect(db.prepare("SELECT id, n FROM verification_run ORDER BY seq").all()).toEqual([{ id: "run-4", n: 1 }, { id: "run-5", n: 1 }, { id: "run-9", n: 1 }, { id: "run-12", n: 2 }]);
    expect(columns(db, "request_operation")).toEqual(["review_id", "client", "operation", "digest", "receipt_json", "created_at"]);
    expect(columns(db, "accepted_send")).toEqual(["id", "review_id", "client", "operation", "state", "selection_json", "policy_json", "plan", "job", "round_n", "problem", "created_at"]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'send_queue'").all()).toHaveLength(1);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // Another client can now hold the same ID in the same review, and one client still cannot hold it twice.
    const receipt = db.prepare("INSERT INTO request_operation(review_id, client, operation, digest, receipt_json, created_at) VALUES (?, ?, 'operation-1', 'd', '{}', ?)");
    const send = db.prepare("INSERT INTO accepted_send(review_id, client, operation, state, selection_json, policy_json, created_at) VALUES (?, ?, 'operation-1', 'queued', '[]', '{}', ?)");
    receipt.run(REVIEW, "device-1", LATER);
    expect(() => receipt.run(REVIEW, "desktop", LATER)).toThrow(/UNIQUE|PRIMARY/i);
    // A new send is numbered after the ones that were there.
    expect(send.run(REVIEW, "device-1", LATER).lastInsertRowid).toBe(8);
    expect(() => send.run(REVIEW, "desktop", LATER)).toThrow(/UNIQUE/i);
    // The entries chosen for a send still go with it, and a send that isn't there can still be chosen for nothing.
    expect(() => db.prepare("INSERT INTO selected_entry(review_id, chain_n, seq, batch) VALUES (?, 1, 1, 99)").run(SHELVED)).toThrow(/FOREIGN KEY/i);
    db.prepare("DELETE FROM accepted_send WHERE id = 3").run();
    expect(db.prepare(CHOSEN).all()).toEqual([]);
    db.close();

    const copy = new DatabaseSync(join(home, "review.v22.db"), { readOnly: true });
    expect([copy.prepare("PRAGMA user_version").get(), ...all(copy)]).toEqual([{ user_version: 22 }, ...stored]);
    expect(columns(copy, "request_operation")).toEqual(["review_id", "operation", "digest", "receipt_json", "created_at"]);
    copy.close();
  });

  it("is as it was when the step runs on it again", () => {
    const { dbPath } = before();
    upgrade(dbPath);
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE reading_position SET client_order = 12").run();
    db.prepare("UPDATE verification_run SET n = 40 WHERE id = 'run-12'").run();
    db.prepare("INSERT INTO request_operation(review_id, client, operation, digest, receipt_json, created_at) VALUES (?, 'device-1', 'operation-1', 'd', '{}', ?)").run(REVIEW, LATER);
    const state = () => [db.prepare("SELECT * FROM request_operation ORDER BY review_id, client, operation").all(), db.prepare("SELECT * FROM accepted_send ORDER BY id").all(),
      db.prepare(CHOSEN).all(), db.prepare("SELECT * FROM reading_position").all(), db.prepare("SELECT * FROM verification_run ORDER BY seq").all(), db.prepare(SHAPES).all()];
    const once = state();
    expect(once[0]).toHaveLength(4);
    db.exec("BEGIN");
    CLIENT_SCHEMA(db);
    db.exec("COMMIT");
    expect(state()).toEqual(once);
    db.close();
  });

  it("numbers the test runs of a database whose verification tables are made again after the step", () => {
    const { dbPath } = before();
    upgrade(dbPath);
    const db = new DatabaseSync(dbPath);
    db.exec("DROP TABLE verification_run");
    upgrade(dbPath);
    expect(columns(db, "verification_run")).toContain("n");
    db.close();
  });

  it("is left at version 22, as it was, when the step fails part-way", () => {
    const { dbPath } = before();
    const old = new DatabaseSync(dbPath);
    const stored = all(old);
    const shapes = old.prepare(SHAPES).all();
    // The step makes a table of this name, so one that is there already stops it after the receipts were moved.
    old.exec("CREATE TABLE accepted_send_by_client(id INTEGER PRIMARY KEY)");
    old.close();
    expect(() => new Store(dbPath)).toThrow(/accepted_send_by_client/);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 22 });
    expect(all(db)).toEqual(stored);
    expect(db.prepare(SHAPES).all()).toEqual(shapes);
    db.close();
  });
});

describe("a database from before phones could be paired", () => {
  const DEVICES = ["id", "name", "platform", "public_key", "login", "capabilities", "push_token", "paired_at", "last_seen_at", "revoked_at"];
  const columns = (db: DatabaseSync, table: string) => db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(table).map((c) => c.name);

  /** A home at version 23, which has neither of the two tables. */
  function before(): { home: string; dbPath: string } {
    const made = v4Home();
    open(made.home).close();
    const old = new DatabaseSync(made.dbPath);
    old.exec("DROP TABLE device; DROP TABLE device_access; PRAGMA user_version = 23;");
    old.close();
    return made;
  }

  it("comes up from version 23 with phone access off, no phone paired and a copy taken first", () => {
    const { home, dbPath } = before();
    const store = new Store(dbPath);
    expect(store.devices.access()).toEqual({ enabled: false, host: null });
    expect(store.devices.all()).toEqual([]);
    store.close();

    const db = new DatabaseSync(dbPath, { readOnly: true });
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(columns(db, "device")).toEqual(DEVICES);
    expect(db.prepare("SELECT id FROM review ORDER BY id").all()).toEqual([{ id: SHELVED }, { id: REVIEW }]);
    db.close();
    const copy = new DatabaseSync(join(home, "review.v23.db"), { readOnly: true });
    expect([copy.prepare("PRAGMA user_version").get(), columns(copy, "device")]).toEqual([{ user_version: 23 }, []]);
    copy.close();
  });

  it("has its test runs numbered when a build made it before version 23 gave each run a number", () => {
    const { dbPath } = before();
    const old = new DatabaseSync(dbPath);
    const run = old.prepare(`INSERT INTO verification_run(id, review_id, plan, command, steps_json, folder, branch, head, inputs, uncommitted, outcome, started_at, finished_at)
      VALUES (?, ?, ?, 'npm test', '[]', '/home/project', 'feature', 'a', 'b', 0, 'passed', ?, ?)`);
    for (const [id, plan] of [["v_1", "unit"], ["v_2", "unit"], ["v_3", "lint"]] as const) run.run(id, REVIEW, plan, AT, AT);
    old.exec("ALTER TABLE verification_run DROP COLUMN n");
    old.close();
    new Store(dbPath).close();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
    expect(db.prepare("SELECT plan, n FROM verification_run ORDER BY seq").all()).toEqual([{ plan: "unit", n: 1 }, { plan: "unit", n: 2 }, { plan: "lint", n: 1 }]);
    db.close();
  });

  it("is as it was when the step runs on it again, with the phones that were paired since still paired", () => {
    const { dbPath } = before();
    new Store(dbPath).close();
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO device(id, name, platform, public_key, login, capabilities, paired_at) VALUES ('d_1', 'Phone', 'ios', 'k', 'owner@example.com', '[\"read\"]', ?)").run(AT);
    db.exec("INSERT INTO device_access(only_row, enabled, host) VALUES (1, 1, 'host.example.ts.net:7443')");
    const all = () => [db.prepare("SELECT * FROM device").all(), db.prepare("SELECT * FROM device_access").all()];
    const once = all();
    db.exec(DEVICE_SCHEMA as string);
    expect(all()).toEqual(once);
    // One key is one phone: a key that was revoked can't be paired again under another ID.
    expect(() => db.prepare("INSERT INTO device(id, name, platform, public_key, login, capabilities, paired_at) VALUES ('d_2', 'Phone', 'ios', 'k', 'owner@example.com', '[]', ?)").run(AT)).toThrow(/UNIQUE/i);
    db.close();
  });
});
