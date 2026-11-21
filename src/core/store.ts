/** SQL only. The `Reviews` service is the one caller; nothing here knows a rule. */
import { existsSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  BlobHash,
  Chapter,
  ChapterN,
  ItemContent,
  ItemId,
  PathGroup,
  ProjectId,
  ReviewId,
  ReviewSummary,
  StoredImage,
  ThreadId,
  ThreadMode,
  ThreadN,
  ThreadPurpose,
  ThreadState,
} from "./types";

type Migration = string;

const MIGRATIONS: readonly Migration[] = [
  `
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
  `,
  `
  ALTER TABLE thread ADD COLUMN link TEXT;
  UPDATE thread SET link = json_extract(snapshot_json, '$.thread.link')
    WHERE CASE WHEN json_valid(snapshot_json) THEN json_type(snapshot_json, '$.thread.link') = 'text'
      AND (json_extract(snapshot_json, '$.thread.link') LIKE 'http://_%' OR json_extract(snapshot_json, '$.thread.link') LIKE 'https://_%') ELSE 0 END;
  ALTER TABLE thread DROP COLUMN snapshot_json;
  ALTER TABLE thread DROP COLUMN lost_at;
  ALTER TABLE thread DROP COLUMN check_error;
  ALTER TABLE thread DROP COLUMN checked_at;
  DROP TABLE note;
  `,
  `
  ALTER TABLE review RENAME COLUMN archived_at TO settled_at;
  UPDATE thread SET state = 'closed', closed_at = COALESCE(closed_at, (SELECT settled_at FROM review WHERE review.id = thread.review_id))
    WHERE state <> 'closed' AND review_id IN (SELECT id FROM review WHERE settled_at IS NOT NULL);
  `,
  `
  ALTER TABLE review ADD COLUMN path_json TEXT;
  `,
];

type Row = Record<string, unknown>;
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export type ProjectRow = { readonly id: ProjectId; readonly repoGit: string; readonly repoPath: string; readonly name: string };

/** An item with its latest revision, without the revision's content. */
export type ItemRow = {
  readonly id: ItemId;
  readonly position: number;
  readonly revision: number;
  readonly hash: string;
  readonly describedRev: string | null;
  readonly threadN: ThreadN | null;
  readonly note: string | null;
  readonly createdAt: string;
};

export type RevisionMeta = { readonly n: number; readonly at: string; readonly threadN: ThreadN | null; readonly note: string | null; readonly describedRev: string | null };

export type VerdictRow = { readonly item: ItemId; readonly rev: string | null; readonly at: string };

export type ThreadRow = {
  readonly review: ReviewId;
  readonly n: ThreadN;
  readonly item: ItemId | null;
  readonly purpose: ThreadPurpose | null;
  readonly threadId: ThreadId | null;
  readonly title: string;
  readonly message: string | null;
  readonly mode: ThreadMode;
  readonly branch: string | null;
  readonly startSha: string | null;
  readonly state: ThreadState;
  readonly error: string | null;
  /** The thread's page in T3, as T3 gave it when the app asked. */
  readonly link: string | null;
  readonly createdAt: string;
  readonly closedAt: string | null;
  readonly activeAt: string;
};

export type NewThread = Pick<ThreadRow, "review" | "n" | "item" | "purpose" | "threadId" | "title" | "message" | "mode" | "branch" | "startSha" | "state" | "createdAt">;

const reviewOf = (r: Row): ReviewSummary => ({
  id: str(r.id) as ReviewId,
  projectId: str(r.project_id) as ProjectId,
  title: str(r.title),
  base: str(r.base),
  tip: str(r.tip),
  createdAt: str(r.created_at),
  settledAt: strOrNull(r.settled_at),
});

const projectOf = (r: Row): ProjectRow => ({ id: str(r.id) as ProjectId, repoGit: str(r.repo_git), repoPath: str(r.repo_path), name: str(r.name) });

const threadOf = (r: Row): ThreadRow => ({
  review: str(r.review_id) as ReviewId,
  n: num(r.n) as ThreadN,
  item: strOrNull(r.item_id) as ItemId | null,
  purpose: strOrNull(r.purpose) as ThreadPurpose | null,
  threadId: strOrNull(r.thread_id) as ThreadId | null,
  title: str(r.title),
  message: strOrNull(r.message),
  mode: str(r.mode) as ThreadMode,
  branch: strOrNull(r.branch),
  startSha: strOrNull(r.start_sha),
  state: str(r.state) as ThreadState,
  error: strOrNull(r.error),
  link: strOrNull(r.link),
  createdAt: str(r.created_at),
  closedAt: strOrNull(r.closed_at),
  activeAt: str(r.active_at),
});

const ITEM_COLUMNS = `i.id, i.position, i.revision, r.hash, r.described_rev, r.thread_n, r.note, r.created_at`;
const ITEM_JOIN = `FROM item i JOIN item_revision r ON r.review_id = i.review_id AND r.item_id = i.id AND r.n = i.revision`;

const itemOf = (r: Row): ItemRow => ({
  id: str(r.id) as ItemId,
  position: num(r.position),
  revision: num(r.revision),
  hash: str(r.hash),
  describedRev: strOrNull(r.described_rev),
  threadN: numOrNull(r.thread_n) as ThreadN | null,
  note: strOrNull(r.note),
  createdAt: str(r.created_at),
});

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

export class Store {
  readonly #db: DatabaseSync;

  /**
   * Opens the database and brings it to this build's schema. A database that already holds data is copied beside itself
   * first, as it was, since a migration can't be undone, and is not migrated when the copy can't be made. One written by
   * a newer build is refused.
   */
  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    try {
      const version = num((this.#db.prepare("PRAGMA user_version").get() as Row).user_version);
      if (version > MIGRATIONS.length) {
        throw new Error(
          `${path} was written by a newer Review Assistant. Its data is at version ${version}, and this build reads up to version ${MIGRATIONS.length}. Update Review Assistant to open it.`,
        );
      }
      this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
      if (version > 0 && version < MIGRATIONS.length) saveCopy(this.#db, path, version);
      for (let v = version; v < MIGRATIONS.length; v += 1) {
        this.#db.exec("BEGIN");
        try {
          this.#db.exec(MIGRATIONS[v] ?? "");
          this.#db.exec(`PRAGMA user_version = ${v + 1}`);
          this.#db.exec("COMMIT");
        } catch (e) {
          this.#db.exec("ROLLBACK");
          throw e;
        }
      }
    } catch (e) {
      this.#db.close();
      throw e;
    }
  }

  close(): void {
    this.#db.close();
  }

  /** Runs `fn` in one transaction: all of its writes land, or none. */
  transaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  #all(sql: string, ...args: (string | number | null)[]): Row[] {
    return this.#db.prepare(sql).all(...args) as Row[];
  }
  #get(sql: string, ...args: (string | number | null)[]): Row | undefined {
    return this.#db.prepare(sql).get(...args) as Row | undefined;
  }
  #run(sql: string, ...args: (string | number | null)[]): void {
    this.#db.prepare(sql).run(...args);
  }

  // ---- projects ----

  /** The repo's row, made on first sight. A repo that moved keeps its id, since the id is its `.git` path's hash. */
  upsertProject(p: ProjectRow, at: string): void {
    this.#run(
      `INSERT INTO project(id, repo_git, repo_path, name, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET repo_path = excluded.repo_path, name = excluded.name`,
      p.id,
      p.repoGit,
      p.repoPath,
      p.name,
      at,
    );
  }
  project(id: ProjectId): ProjectRow | null {
    const r = this.#get("SELECT * FROM project WHERE id = ?", id);
    return r === undefined ? null : projectOf(r);
  }

  // ---- reviews ----

  insertReview(r: ReviewSummary): void {
    this.#run("INSERT INTO review(id, project_id, title, base, tip, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?)", r.id, r.projectId, r.title, r.base, r.tip, r.createdAt, r.settledAt);
  }
  review(id: ReviewId): ReviewSummary | null {
    const r = this.#get("SELECT * FROM review WHERE id = ?", id);
    return r === undefined ? null : reviewOf(r);
  }
  reviews(): ReviewSummary[] {
    return this.#all("SELECT * FROM review ORDER BY created_at DESC").map(reviewOf);
  }
  updateReview(id: ReviewId, patch: { title?: string; base?: string; tip?: string; settledAt?: string | null }): void {
    if (patch.title !== undefined) this.#run("UPDATE review SET title = ? WHERE id = ?", patch.title, id);
    if (patch.base !== undefined) this.#run("UPDATE review SET base = ? WHERE id = ?", patch.base, id);
    if (patch.tip !== undefined) this.#run("UPDATE review SET tip = ? WHERE id = ?", patch.tip, id);
    if (patch.settledAt !== undefined) this.#run("UPDATE review SET settled_at = ? WHERE id = ?", patch.settledAt, id);
  }
  /** The reading order an agent last committed, whole, or null when the review has none. */
  path(id: ReviewId): PathGroup[] | null {
    const json = strOrNull(this.#get("SELECT path_json FROM review WHERE id = ?", id)?.path_json);
    return json === null ? null : (JSON.parse(json) as PathGroup[]);
  }
  setPath(id: ReviewId, path: readonly PathGroup[] | null): void {
    this.#run("UPDATE review SET path_json = ? WHERE id = ?", path === null ? null : JSON.stringify(path), id);
  }
  /** Every row the review has, in each table that holds any. Its project stays, and so do the images. */
  deleteReview(id: ReviewId): void {
    for (const table of ["thread", "draft", "verdict", "item_revision", "item", "chapter"]) this.#run(`DELETE FROM ${table} WHERE review_id = ?`, id);
    this.#run("DELETE FROM review WHERE id = ?", id);
  }

  // ---- chapters ----

  chapters(review: ReviewId): Chapter[] {
    return this.#all("SELECT n, title, blurb FROM chapter WHERE review_id = ? ORDER BY n", review).map((r) => ({ n: num(r.n) as ChapterN, title: str(r.title), blurb: str(r.blurb) }));
  }
  replaceChapters(review: ReviewId, chapters: readonly Chapter[]): void {
    this.#run("DELETE FROM chapter WHERE review_id = ?", review);
    for (const c of chapters) this.#run("INSERT INTO chapter(review_id, n, title, blurb) VALUES (?, ?, ?, ?)", review, c.n, c.title, c.blurb);
  }

  // ---- items and their revisions ----

  items(review: ReviewId): ItemRow[] {
    return this.#all(`SELECT ${ITEM_COLUMNS} ${ITEM_JOIN} WHERE i.review_id = ? ORDER BY i.position, i.id`, review).map(itemOf);
  }
  item(review: ReviewId, id: ItemId): ItemRow | null {
    const r = this.#get(`SELECT ${ITEM_COLUMNS} ${ITEM_JOIN} WHERE i.review_id = ? AND i.id = ?`, review, id);
    return r === undefined ? null : itemOf(r);
  }
  content(review: ReviewId, item: ItemId, n: number): ItemContent<StoredImage> | null {
    const r = this.#get("SELECT content_json FROM item_revision WHERE review_id = ? AND item_id = ? AND n = ?", review, item, n);
    return r === undefined ? null : (JSON.parse(str(r.content_json)) as ItemContent<StoredImage>);
  }
  revisions(review: ReviewId, item: ItemId): RevisionMeta[] {
    return this.#all("SELECT n, created_at, thread_n, note, described_rev FROM item_revision WHERE review_id = ? AND item_id = ? ORDER BY n DESC", review, item).map((r) => ({
      n: num(r.n),
      at: str(r.created_at),
      threadN: numOrNull(r.thread_n) as ThreadN | null,
      note: strOrNull(r.note),
      describedRev: strOrNull(r.described_rev),
    }));
  }
  /** Writes an item's next revision and points the item at it, making the item's row when it is new. */
  writeRevision(input: {
    readonly review: ReviewId;
    readonly item: ItemId;
    readonly position: number;
    readonly hash: string;
    readonly content: ItemContent<StoredImage>;
    readonly describedRev: string | null;
    readonly threadN: ThreadN | null;
    readonly note: string | null;
    readonly at: string;
  }): number {
    // A removed item's revisions stay, so a new item of the same id numbers on from them.
    const last = this.#get("SELECT MAX(n) AS n FROM item_revision WHERE review_id = ? AND item_id = ?", input.review, input.item);
    const n = (numOrNull(last?.n) ?? 0) + 1;
    this.#run(
      "INSERT INTO item_revision(review_id, item_id, n, hash, content_json, described_rev, thread_n, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      input.review,
      input.item,
      n,
      input.hash,
      JSON.stringify(input.content),
      input.describedRev,
      input.threadN,
      input.note,
      input.at,
    );
    this.#run(
      "INSERT INTO item(review_id, id, position, revision) VALUES (?, ?, ?, ?) ON CONFLICT(review_id, id) DO UPDATE SET revision = excluded.revision",
      input.review,
      input.item,
      input.position,
      n,
    );
    return n;
  }
  /** The latest revision's words were checked against newer code and still hold. */
  restamp(review: ReviewId, item: ItemId, n: number, describedRev: string | null): void {
    this.#run("UPDATE item_revision SET described_rev = ? WHERE review_id = ? AND item_id = ? AND n = ?", describedRev, review, item, n);
  }
  setPosition(review: ReviewId, item: ItemId, position: number): void {
    this.#run("UPDATE item SET position = ? WHERE review_id = ? AND id = ?", position, review, item);
  }
  /** The item goes; its revisions stay as its record. */
  deleteItem(review: ReviewId, item: ItemId): void {
    this.#run("DELETE FROM item WHERE review_id = ? AND id = ?", review, item);
    this.#run("DELETE FROM verdict WHERE review_id = ? AND item_id = ?", review, item);
    this.#run("DELETE FROM draft WHERE review_id = ? AND item_id = ?", review, item);
  }
  /** What every revision says, a removed item's included: one review's, or with null every review's. */
  revisionContents(review: ReviewId | null): ItemContent<StoredImage>[] {
    const rows = review === null ? this.#all("SELECT content_json FROM item_revision") : this.#all("SELECT content_json FROM item_revision WHERE review_id = ?", review);
    return rows.map((r) => JSON.parse(str(r.content_json)) as ItemContent<StoredImage>);
  }
  latestRevisionAt(review: ReviewId): string | null {
    return strOrNull(this.#get("SELECT MAX(created_at) AS at FROM item_revision WHERE review_id = ?", review)?.at);
  }

  // ---- verdicts and drafts ----

  verdicts(review: ReviewId): Map<ItemId, VerdictRow> {
    const rows = this.#all("SELECT item_id, rev, at FROM verdict WHERE review_id = ?", review);
    return new Map(rows.map((r) => [str(r.item_id) as ItemId, { item: str(r.item_id) as ItemId, rev: strOrNull(r.rev), at: str(r.at) }]));
  }
  setVerdict(review: ReviewId, item: ItemId, rev: string | null, at: string): void {
    this.#run("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, ?, ?) ON CONFLICT(review_id, item_id) DO UPDATE SET rev = excluded.rev, at = excluded.at", review, item, rev, at);
  }
  clearVerdict(review: ReviewId, item: ItemId): void {
    this.#run("DELETE FROM verdict WHERE review_id = ? AND item_id = ?", review, item);
  }
  draft(review: ReviewId, item: ItemId): string {
    return strOrNull(this.#get("SELECT text FROM draft WHERE review_id = ? AND item_id = ?", review, item)?.text) ?? "";
  }
  setDraft(review: ReviewId, item: ItemId, text: string): void {
    if (text === "") this.#run("DELETE FROM draft WHERE review_id = ? AND item_id = ?", review, item);
    else this.#run("INSERT INTO draft(review_id, item_id, text) VALUES (?, ?, ?) ON CONFLICT(review_id, item_id) DO UPDATE SET text = excluded.text", review, item, text);
  }

  // ---- threads ----

  nextThreadN(review: ReviewId): ThreadN {
    return ((numOrNull(this.#get("SELECT MAX(n) AS n FROM thread WHERE review_id = ?", review)?.n) ?? 0) + 1) as ThreadN;
  }
  insertThread(t: NewThread): void {
    this.#run(
      `INSERT INTO thread(review_id, n, item_id, purpose, thread_id, title, message, mode, branch, start_sha, state, created_at, active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t.review,
      t.n,
      t.item,
      t.purpose,
      t.threadId,
      t.title,
      t.message,
      t.mode,
      t.branch,
      t.startSha,
      t.state,
      t.createdAt,
      t.createdAt,
    );
  }
  thread(review: ReviewId, n: ThreadN): ThreadRow | null {
    const r = this.#get("SELECT * FROM thread WHERE review_id = ? AND n = ?", review, n);
    return r === undefined ? null : threadOf(r);
  }
  /** Newest first. */
  threads(review: ReviewId): ThreadRow[] {
    return this.#all("SELECT * FROM thread WHERE review_id = ? ORDER BY n DESC", review).map(threadOf);
  }
  /** The review's row for a T3 thread: the open one when there are several, else the newest. */
  threadByT3(review: ReviewId, thread: ThreadId): ThreadRow | null {
    const r = this.#get("SELECT * FROM thread WHERE review_id = ? AND thread_id = ? ORDER BY (state = 'closed'), n DESC LIMIT 1", review, thread);
    return r === undefined ? null : threadOf(r);
  }
  /** Settled reviews are left out. */
  reviewsWithStartedThreads(): ReviewId[] {
    return this.#all("SELECT DISTINCT t.review_id FROM thread t JOIN review r ON r.id = t.review_id WHERE t.state = 'started' AND r.settled_at IS NULL").map((r) => str(r.review_id) as ReviewId);
  }
  threadsInState(state: ThreadState): ThreadRow[] {
    return this.#all("SELECT * FROM thread WHERE state = ?", state).map(threadOf);
  }
  updateThread(
    review: ReviewId,
    n: ThreadN,
    patch: {
      threadId?: ThreadId | null;
      title?: string;
      state?: ThreadState;
      error?: string | null;
      link?: string | null;
      mode?: ThreadMode;
      branch?: string | null;
      startSha?: string | null;
      closedAt?: string | null;
      activeAt?: string;
    },
  ): void {
    const columns: [string, string | number | null][] = [];
    if (patch.threadId !== undefined) columns.push(["thread_id", patch.threadId]);
    if (patch.title !== undefined) columns.push(["title", patch.title]);
    if (patch.state !== undefined) columns.push(["state", patch.state]);
    if (patch.error !== undefined) columns.push(["error", patch.error]);
    if (patch.link !== undefined) columns.push(["link", patch.link]);
    if (patch.mode !== undefined) columns.push(["mode", patch.mode]);
    if (patch.branch !== undefined) columns.push(["branch", patch.branch]);
    if (patch.startSha !== undefined) columns.push(["start_sha", patch.startSha]);
    if (patch.closedAt !== undefined) columns.push(["closed_at", patch.closedAt]);
    if (patch.activeAt !== undefined) columns.push(["active_at", patch.activeAt]);
    if (columns.length === 0) return;
    this.#run(`UPDATE thread SET ${columns.map(([c]) => `${c} = ?`).join(", ")} WHERE review_id = ? AND n = ?`, ...columns.map(([, v]) => v), review, n);
  }

  // ---- blobs ----

  blob(hash: BlobHash): { readonly mime: string; readonly bytes: number } | null {
    const r = this.#get("SELECT mime, bytes FROM blob WHERE hash = ?", hash);
    return r === undefined ? null : { mime: str(r.mime), bytes: num(r.bytes) };
  }
  insertBlob(hash: BlobHash, mime: string, bytes: number, at: string): void {
    this.#run("INSERT OR IGNORE INTO blob(hash, mime, bytes, created_at) VALUES (?, ?, ?, ?)", hash, mime, bytes, at);
  }
  deleteBlob(hash: BlobHash): void {
    this.#run("DELETE FROM blob WHERE hash = ?", hash);
  }

  // ---- preferences ----

  prefRows(): { key: string; json: string }[] {
    return this.#all("SELECT key, value_json FROM ui_pref").map((r) => ({ key: str(r.key), json: str(r.value_json) }));
  }
  setPref(key: string, value: unknown): void {
    this.#run("INSERT INTO ui_pref(key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json", key, JSON.stringify(value));
  }
}
