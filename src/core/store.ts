/** SQL only. The `Reviews` service is the one caller; nothing here knows a rule. */
import { projectEnvironment } from "./verification/projects";
import { existsSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DECISION_SCHEMA, DecisionHistory } from "./decisions/history";
import { Coordinator } from "./coordination/coordinator";
import { Verification } from "./verification/verification";
import type {
  WorkspaceMark,
  AskThread,
  BlobHash,
  ChainAnchor,
  ChainEntry,
  ChainFacts,
  ChainN,
  Chapter,
  ChapterN,
  Delivery,
  DiscussFacts,
  DiveContent,
  DiveFacts,
  DiveN,
  DiveSpot,
  DiveTurn,
  ItemContent,
  ItemChainStand,
  ItemId,
  PathGroup,
  PrDescription,
  ProjectId,
  ReplyBy,
  ReviewId,
  ReviewSummary,
  RoundKind,
  RoundN,
  SectionId,
  StoredImage,
  ThreadId,
  ThreadMode,
  ThreadN,
  ThreadPurpose,
  ThreadState,
} from "./types";
import { NOT_WRITTEN } from "./types";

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
  // A dive's T3 thread lives on the dive's own row, so no dive has a row in thread. No column holds a run id: the app
  // derives a dive's phase from these facts and its last reading of T3.
  `
  CREATE TABLE dive(
    review_id TEXT NOT NULL REFERENCES review,
    n INTEGER NOT NULL,
    item_id TEXT NOT NULL,
    section TEXT NOT NULL,
    parent_n INTEGER,
    quote TEXT NOT NULL,
    again_of INTEGER,
    thread_id TEXT,
    link TEXT,
    start_error TEXT,
    content_json TEXT,
    landed_files_json TEXT,
    landed_rev TEXT,
    landed_at TEXT,
    dropped_at TEXT,
    removed_at TEXT,
    item_gone_at TEXT,
    restarted_at TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, n),
    UNIQUE(review_id, n, item_id, section),
    FOREIGN KEY(review_id, parent_n, item_id, section) REFERENCES dive(review_id, n, item_id, section),
    FOREIGN KEY(review_id, again_of) REFERENCES dive(review_id, n),
    CHECK(parent_n IS NULL OR parent_n < n),
    CHECK(thread_id IS NULL OR start_error IS NULL),
    CHECK(link IS NULL OR thread_id IS NOT NULL),
    CHECK((landed_at IS NULL) = (content_json IS NULL)),
    CHECK((landed_at IS NULL) = (landed_files_json IS NULL)),
    CHECK((landed_at IS NULL) = (landed_rev IS NULL)),
    CHECK(landed_at IS NULL OR thread_id IS NOT NULL),
    CHECK(landed_at IS NULL OR dropped_at IS NULL),
    CHECK(removed_at IS NULL OR landed_at IS NOT NULL),
    CHECK(item_gone_at IS NULL OR landed_at IS NOT NULL)
  );
  CREATE INDEX dive_by_t3 ON dive(thread_id);
  CREATE INDEX dive_by_item ON dive(review_id, item_id);
  CREATE TABLE dive_turn(
    review_id TEXT NOT NULL,
    dive_n INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('question','words','retry')),
    text TEXT NOT NULL,
    options_json TEXT,
    reply_to INTEGER,
    client_key TEXT,
    sent_at TEXT,
    send_error TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, dive_n, seq),
    FOREIGN KEY(review_id, dive_n) REFERENCES dive(review_id, n),
    UNIQUE(review_id, dive_n, client_key),
    CHECK((kind = 'question') = (options_json IS NOT NULL)),
    CHECK((kind = 'question') = (client_key IS NULL)),
    CHECK(kind <> 'question' OR (sent_at IS NULL AND send_error IS NULL)),
    CHECK(reply_to IS NULL OR kind = 'words'),
    CHECK(reply_to IS NULL OR reply_to < seq),
    CHECK(sent_at IS NULL OR send_error IS NULL)
  );
  CREATE UNIQUE INDEX dive_turn_one_reply ON dive_turn(review_id, dive_n, reply_to) WHERE reply_to IS NOT NULL;
  `,
  // Where in the review's diff a dive's words were selected: a DiveSpot, for a dive started from a diff.
  `
  ALTER TABLE dive ADD COLUMN diff_json TEXT;
  `,
  // A thread an earlier version's Update all started: its agent settles its own T3 thread once its commit lands, and that commit closes it.
  `
  ALTER TABLE thread ADD COLUMN settles INTEGER NOT NULL DEFAULT 0;
  `,
  // A comment chain: what it is about, and a log of the user's words and the agents' replies. Only its approval is
  // stored, and its state is derived.
  `
  CREATE TABLE chain(
    review_id TEXT NOT NULL REFERENCES review,
    n INTEGER NOT NULL,
    item_id TEXT,
    section TEXT,
    quote TEXT,
    diff_json TEXT,
    approved_at TEXT,
    item_gone_at TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, n),
    CHECK((section IS NULL) = (quote IS NULL)),
    CHECK(diff_json IS NULL OR quote IS NOT NULL),
    CHECK(item_id IS NOT NULL OR quote IS NULL)
  );
  CREATE TABLE chain_entry(
    review_id TEXT NOT NULL,
    chain_n INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    who TEXT NOT NULL CHECK(who IN ('user','agent')),
    kind TEXT NOT NULL CHECK(kind IN ('comment','ask','request','reply')),
    text TEXT NOT NULL,
    round_n INTEGER,
    thread_n INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, chain_n, seq),
    FOREIGN KEY(review_id, chain_n) REFERENCES chain(review_id, n),
    CHECK((who = 'agent') = (kind = 'reply')),
    CHECK(round_n IS NULL OR kind = 'request')
  );
  `,
  // A round: the requests one send took to the review's author. The open round has no row. The author is the thread a
  // round goes to, and a review's first is the newest thread that writes it and that T3 started.
  `
  CREATE TABLE round(
    review_id TEXT NOT NULL REFERENCES review,
    n INTEGER NOT NULL,
    author_n INTEGER,
    sent_at TEXT,
    send_error TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, n),
    CHECK(sent_at IS NULL OR send_error IS NULL)
  );
  ALTER TABLE review ADD COLUMN author_n INTEGER;
  UPDATE review SET author_n = (SELECT max(t.n) FROM thread t
    WHERE t.review_id = review.id AND t.purpose = 'generate' AND t.thread_id IS NOT NULL);
  `,
  // An Ask: the T3 thread that answers a chain's Asks, and the delivery of each. ADD COLUMN takes a CHECK that names
  // another column, and tests it against the rows already there, so no table is rebuilt.
  `
  ALTER TABLE chain ADD COLUMN ask_thread_id TEXT;
  ALTER TABLE chain ADD COLUMN ask_link TEXT CHECK(ask_link IS NULL OR ask_thread_id IS NOT NULL);
  ALTER TABLE chain ADD COLUMN ask_start_error TEXT CHECK(ask_start_error IS NULL OR ask_thread_id IS NULL);
  CREATE INDEX chain_by_ask ON chain(ask_thread_id);
  ALTER TABLE chain_entry ADD COLUMN sent_at TEXT CHECK(sent_at IS NULL OR kind = 'ask');
  ALTER TABLE chain_entry ADD COLUMN send_error TEXT CHECK(send_error IS NULL OR (kind = 'ask' AND sent_at IS NULL));
  `,
  // A disposable thread: one row for each press of Discuss in T3 on a chain, kept after a later press, so every thread
  // the app ever started for talk is known as one. A row with neither an id nor an error is a start on its way, which the
  // next open fails if the app closed first.
  `
  CREATE TABLE disposable(
    review_id TEXT NOT NULL,
    chain_n INTEGER NOT NULL,
    n INTEGER NOT NULL,
    thread_id TEXT UNIQUE,
    link TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(review_id, chain_n, n),
    FOREIGN KEY(review_id, chain_n) REFERENCES chain(review_id, n),
    CHECK(thread_id IS NULL OR error IS NULL),
    CHECK(link IS NULL OR thread_id IS NOT NULL)
  );
  `,
  // No window writes a draft any more. Each one that holds words becomes a chain about its whole item, with the words
  // whole as one plain comment of the user's, numbered after the review's highest chain. The blank test is JavaScript's
  // trim, every character it strips listed, since SQLite's plain trim strips spaces only.
  `
  CREATE TEMP TABLE draft_chain AS
    SELECT d.review_id, d.item_id, trim(d.text, char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)) AS text,
      coalesce((SELECT max(c.n) FROM chain c WHERE c.review_id = d.review_id), 0)
        + row_number() OVER (PARTITION BY d.review_id ORDER BY i.position, d.item_id) AS n,
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS at
    FROM draft d JOIN item i ON i.review_id = d.review_id AND i.id = d.item_id
    WHERE trim(d.text, char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)) <> '';
  INSERT INTO chain(review_id, n, item_id, created_at) SELECT review_id, n, item_id, at FROM draft_chain;
  INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, created_at) SELECT review_id, n, 1, 'user', 'comment', text, at FROM draft_chain;
  DROP TABLE draft_chain;
  DROP TABLE draft;
  `,
  // A round's kind: a changes round takes the open round's requests, and a sync or tighten round asks the author for
  // work with no request and no reply. Such a round is over once the app saw a run of the author's that began after the
  // round reached it come to rest. T3 says nothing of when a run began, so the app stores what it knew: the author's
  // latest run when the round reached it (prior_run, with prior_known, since an author the send started had none), and
  // when it first saw a run since (ran_at). A restart then still tells a run that ended while the app was closed from
  // one before the round. Every round before this was a changes round.
  `
  ALTER TABLE round ADD COLUMN kind TEXT NOT NULL DEFAULT 'changes' CHECK(kind IN ('changes', 'sync', 'tighten'));
  ALTER TABLE round ADD COLUMN over_at TEXT CHECK(over_at IS NULL OR (kind <> 'changes' AND sent_at IS NOT NULL));
  ALTER TABLE round ADD COLUMN prior_known INTEGER NOT NULL DEFAULT 0 CHECK(prior_known IN (0, 1) AND (prior_known = 0 OR sent_at IS NOT NULL));
  ALTER TABLE round ADD COLUMN prior_run TEXT CHECK(prior_run IS NULL OR prior_known = 1);
  ALTER TABLE round ADD COLUMN ran_at TEXT CHECK(ran_at IS NULL OR sent_at IS NOT NULL);
  `,
  // The PR description the review's author writes last. A review from before has none.
  `
  ALTER TABLE review ADD COLUMN pr_json TEXT;
  `,
  DECISION_SCHEMA,
  // Application-owned review records. Never copied into agent context, preferences or exports.
  `
  CREATE TABLE IF NOT EXISTS review_private (
    review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    name TEXT NOT NULL,
    value_json TEXT NOT NULL,
    PRIMARY KEY(review_id, namespace, name)
  );
  `,
  // A settled source remains available in Archived, including after its replacement is deleted.
  `
  CREATE TABLE IF NOT EXISTS v1_resolution (
    source_id TEXT PRIMARY KEY,
    settled_at TEXT NOT NULL,
    replacement TEXT REFERENCES review(id) ON DELETE SET NULL
  );
  `,
];

type Row = Record<string, unknown>;
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
/** A revision's stored words. A revision written before an item had a why reads with those fields empty. */
const itemContentOf = (json: string): ItemContent<StoredImage> => ({ ...NOT_WRITTEN, ...(JSON.parse(json) as Partial<ItemContent<StoredImage>>) }) as ItemContent<StoredImage>;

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
  /** Started by an earlier version's Update all: nobody reads it, so the commit that rewrites its item closes it and its agent settles its T3 thread. */
  readonly settles: boolean;
  readonly createdAt: string;
  readonly closedAt: string | null;
  readonly activeAt: string;
};

export type NewThread = Pick<ThreadRow, "review" | "n" | "item" | "purpose" | "threadId" | "title" | "message" | "mode" | "branch" | "startSha" | "state" | "settles" | "createdAt">;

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
  settles: num(r.settles) === 1,
  createdAt: str(r.created_at),
  closedAt: strOrNull(r.closed_at),
  activeAt: str(r.active_at),
});

/** A dive's anchor, its link and what its rows store. `facts` is the one reading of the columns that hold its state. */
export type DiveRow = {
  readonly review: ReviewId;
  readonly n: DiveN;
  readonly item: ItemId;
  readonly section: SectionId;
  /** The landed dive this one is nested in. */
  readonly parent: DiveN | null;
  readonly quote: string;
  /** Where in the review's diff the quote was selected, for a dive started from a diff. */
  readonly diff: DiveSpot | null;
  /** The stale dive this one asks again. */
  readonly againOf: DiveN | null;
  /** The thread's page in T3, as a status reading gave it. */
  readonly link: string | null;
  readonly createdAt: string;
  /** When the user's Retry last started the dive's thread again, or null if it never did. */
  readonly restartedAt: string | null;
  readonly facts: DiveFacts;
};

export type NewDive = Pick<DiveRow, "review" | "n" | "item" | "section" | "parent" | "quote" | "diff" | "againOf" | "createdAt">;

/** A turn to add to a dive's log. A question carries its options, and words or a retry the window's key for the click. */
export type NewDiveTurn =
  | { readonly kind: "question"; readonly text: string; readonly options: readonly string[] }
  | { readonly kind: "words"; readonly text: string; readonly replyTo: number | null; readonly key: string }
  | { readonly kind: "retry"; readonly key: string };

/** A dive's log from its rows, in `seq` order. A question's number is its place among the dive's questions. */
const turnsOf = (rows: readonly Row[]): DiveTurn[] => {
  let questions = 0;
  return rows.map((r): DiveTurn => {
    const seq = num(r.seq);
    const kind = str(r.kind);
    if (kind === "question") return { kind: "question", seq, number: (questions += 1), text: str(r.text), options: JSON.parse(str(r.options_json)) as string[] };
    const sentAt = strOrNull(r.sent_at);
    const error = strOrNull(r.send_error);
    const delivery: Delivery = sentAt !== null ? { state: "sent", at: sentAt } : error !== null ? { state: "failed", error } : { state: "waiting" };
    return kind === "retry" ? { kind: "retry", seq, delivery } : { kind: "words", seq, text: str(r.text), replyTo: numOrNull(r.reply_to), delivery };
  });
};

/** What a dive's row stores, as one of its four shapes. `turns` reads the dive's log, and is asked only for a dive that can have one. */
const factsOf = (r: Row, turns: () => DiveTurn[]): DiveFacts => {
  const thread = strOrNull(r.thread_id) as ThreadId | null;
  const droppedAt = strOrNull(r.dropped_at);
  if (droppedAt !== null) return { kind: "dropped", at: droppedAt, thread };
  const landedAt = strOrNull(r.landed_at);
  if (landedAt !== null && thread !== null) {
    return {
      kind: "landed",
      thread,
      content: JSON.parse(str(r.content_json)) as DiveContent,
      files: JSON.parse(str(r.landed_files_json)) as string[],
      rev: str(r.landed_rev),
      at: landedAt,
      removedAt: strOrNull(r.removed_at),
      goneAt: strOrNull(r.item_gone_at),
    };
  }
  return thread === null ? { kind: "unstarted", error: strOrNull(r.start_error), turns: turns() } : { kind: "talking", thread, turns: turns() };
};

/** A guard on a write to a turn: its dive's thread is still the one named. */
const SAME_THREAD = "EXISTS (SELECT 1 FROM dive d WHERE d.review_id = dive_turn.review_id AND d.n = dive_turn.dive_n AND d.thread_id = ?)";

/** A chain's anchor, the stamp its item's removal leaves, and what its rows store. `facts` is the one reading of the columns that hold its state. */
export type ChainRow = {
  readonly review: ReviewId;
  readonly n: ChainN;
  readonly anchor: ChainAnchor;
  /** When its item was removed from the review. Nothing clears it, so a later item of the same id starts with no chain. */
  readonly goneAt: string | null;
  readonly createdAt: string;
  readonly facts: ChainFacts;
  /** The T3 thread that answers the chain's Asks. */
  readonly ask: AskThread;
  /** The chain's latest disposable thread, as its row stores it. */
  readonly discuss: DiscussFacts;
};


/**
 * A round a send took. `author` is the thread it went to, null until a send reached one. `overAt` is when the app saw the
 * author's run come to rest after a sync or tighten round reached it, and is null for a changes round. `seen` is what
 * the app knew of the author's runs since the round reached it: the latest run then, undefined until a reading said,
 * and whether it saw a run since.
 */
export type RoundRow = {
  readonly review: ReviewId;
  readonly n: RoundN;
  readonly kind: RoundKind;
  readonly author: ThreadN | null;
  readonly delivery: Delivery;
  readonly overAt: string | null;
  readonly seen: { readonly known: string | null | undefined; readonly ran: boolean };
  readonly createdAt: string;
};

const roundOf = (r: Row): RoundRow => ({
  review: str(r.review_id) as ReviewId,
  n: num(r.n) as RoundN,
  kind: str(r.kind) as RoundKind,
  author: numOrNull(r.author_n) as ThreadN | null,
  delivery: deliveryOf(r),
  overAt: strOrNull(r.over_at),
  seen: { known: num(r.prior_known) === 1 ? strOrNull(r.prior_run) : undefined, ran: r.ran_at !== null && r.ran_at !== undefined },
  createdAt: str(r.created_at),
});

/** A guard on a write to a round: no send has answered for it since it was last sent. */
const SENDING = "sent_at IS NULL AND send_error IS NULL";

/** An entry to add to the end of a chain's log. Each of the user's requests starts in the open round, and an agent's reply names its thread. */
export type NewChainEntry = { readonly kind: "comment" | "request" | "ask"; readonly text: string } | { readonly kind: "reply"; readonly text: string; readonly by: ReplyBy };

/** A guard on a write to an Ask's delivery: its chain's Ask thread is still the one named. */
const SAME_ASK_THREAD = "EXISTS (SELECT 1 FROM chain c WHERE c.review_id = chain_entry.review_id AND c.n = chain_entry.chain_n AND c.ask_thread_id = ?)";

/** The columns that say what a chain is about. A selection in the diff sits under the item's Files. */
function anchorColumns(anchor: ChainAnchor): { item: ItemId | null; section: SectionId | null; quote: string | null; diff: string | null } {
  switch (anchor.kind) {
    case "review":
      return { item: null, section: null, quote: null, diff: null };
    case "item":
      return { item: anchor.item, section: null, quote: null, diff: null };
    case "section":
      return { item: anchor.item, section: anchor.section, quote: anchor.quote, diff: null };
    case "diff":
      return { item: anchor.item, section: "files", quote: anchor.quote, diff: JSON.stringify(anchor.diff) };
  }
}

const anchorOf = (r: Row): ChainAnchor => {
  const item = strOrNull(r.item_id) as ItemId | null;
  const quote = strOrNull(r.quote);
  const diff = strOrNull(r.diff_json);
  if (item === null) return { kind: "review" };
  if (quote === null) return { kind: "item", item };
  return diff === null ? { kind: "section", item, section: str(r.section) as SectionId, quote } : { kind: "diff", item, diff: JSON.parse(diff) as DiveSpot, quote };
};

const entryOf = (r: Row): ChainEntry => {
  const common = { seq: num(r.seq), text: str(r.text), at: str(r.created_at) };
  const kind = str(r.kind) as ChainEntry["kind"];
  if (kind === "request") return { ...common, kind, round: numOrNull(r.round_n) as RoundN | null };
  if (kind === "reply") {
    // An author's reply names its thread, and an Ask thread is no thread of the review, so its reply names none.
    const thread = numOrNull(r.thread_n) as ThreadN | null;
    return { ...common, kind, by: thread === null ? { kind: "ask" } : { kind: "author", thread } };
  }
  if (kind === "ask") return { ...common, kind, delivery: deliveryOf(r) };
  return { ...common, kind: "comment" };
};

/** A send's columns as a delivery: when T3 took it, why it didn't, or neither while it waits. */
const deliveryOf = (r: Row): Delivery => {
  const sentAt = strOrNull(r.sent_at);
  const error = strOrNull(r.send_error);
  return sentAt !== null ? { state: "sent", at: sentAt } : error !== null ? { state: "failed", error } : { state: "waiting" };
};

const askThreadOf = (r: Row): AskThread => {
  const thread = strOrNull(r.ask_thread_id) as ThreadId | null;
  return thread === null ? { kind: "none", error: strOrNull(r.ask_start_error) } : { kind: "started", thread, link: strOrNull(r.ask_link) };
};

/** A chain's latest disposable thread, or none before Discuss in T3 is pressed. */
const discussOf = (d: Row | undefined): DiscussFacts =>
  d === undefined
    ? { at: null, thread: null, link: null, error: null }
    : { at: str(d.created_at), thread: strOrNull(d.thread_id) as ThreadId | null, link: strOrNull(d.link), error: strOrNull(d.error) };

/** Picks each chain's latest disposable thread from the table named `d`. */
const LATEST_DISPOSABLE = "d.n = (SELECT MAX(x.n) FROM disposable x WHERE x.review_id = d.review_id AND x.chain_n = d.chain_n)";

/** A guard on a write to a disposable thread: T3 has not answered its start. */
const UNANSWERED = "thread_id IS NULL AND error IS NULL";

/** A chain from its row, its log's rows in `seq` order, and its latest disposable thread's row. */
const chainOf = (r: Row, entries: readonly Row[], disposable: Row | undefined): ChainRow => ({
  review: str(r.review_id) as ReviewId,
  n: num(r.n) as ChainN,
  anchor: anchorOf(r),
  goneAt: strOrNull(r.item_gone_at),
  createdAt: str(r.created_at),
  facts: { approvedAt: strOrNull(r.approved_at), entries: entries.map(entryOf) },
  ask: askThreadOf(r),
  discuss: discussOf(disposable),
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
  readonly decisions: DecisionHistory;
  readonly coordination: Coordinator;

  /**
   * Opens the database and brings it to this build's schema. A database that already holds data is copied beside itself
   * first, as it was, since a migration can't be undone, and is not migrated when the copy can't be made. One written by
   * a newer build is refused.
   */
  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.decisions = new DecisionHistory(this.#db);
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
      this.coordination = new Coordinator(this.#db);
    } catch (e) {
      this.#db.close();
      throw e;
    }
  }

  openVerification(changed: (id: ReviewId) => void): Verification {
    return new Verification(this.#db, changed, {
      claim: (folder) => this.coordination.claimTests(folder),
      project: id => {
        const review = this.review(id);
        return review ? this.environment(review.projectId) ?? undefined : undefined;
      },
    });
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
  /** Runs a write and says whether it changed a row, for a write that is guarded by what the row holds. */
  #wrote(sql: string, ...args: (string | number | null)[]): boolean {
    return Number(this.#db.prepare(sql).run(...args).changes) > 0;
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
  projects(): ProjectRow[] {
    return this.#all("SELECT * FROM project ORDER BY name COLLATE NOCASE, repo_path").map(projectOf);
  }

  environment(id: ProjectId) {
    const row = this.#get("SELECT value_json FROM ui_pref WHERE key = ?", "environment:" + id);
    if (!row) return null;
    const parsed = projectEnvironment.safeParse(JSON.parse(str(row.value_json)));
    return parsed.success ? parsed.data : null;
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
  /** The thread the review's rounds go to, or null before one started. A closed author is still the author. */
  author(id: ReviewId): ThreadN | null {
    return numOrNull(this.#get("SELECT author_n FROM review WHERE id = ?", id)?.author_n) as ThreadN | null;
  }
  setAuthor(id: ReviewId, n: ThreadN): void {
    this.#run("UPDATE review SET author_n = ? WHERE id = ?", n, id);
  }
  /** The reading order an agent last committed, whole, or null when the review has none. */
  path(id: ReviewId): PathGroup[] | null {
    const json = strOrNull(this.#get("SELECT path_json FROM review WHERE id = ?", id)?.path_json);
    return json === null ? null : (JSON.parse(json) as PathGroup[]);
  }
  setPath(id: ReviewId, path: readonly PathGroup[] | null): void {
    this.#run("UPDATE review SET path_json = ? WHERE id = ?", path === null ? null : JSON.stringify(path), id);
  }
  /** The PR description an agent last committed, or null when the review has none. */
  pr(id: ReviewId): PrDescription | null {
    const json = strOrNull(this.#get("SELECT pr_json FROM review WHERE id = ?", id)?.pr_json);
    return json === null ? null : (JSON.parse(json) as PrDescription);
  }
  setPr(id: ReviewId, pr: PrDescription): void {
    this.#run("UPDATE review SET pr_json = ? WHERE id = ?", JSON.stringify(pr), id);
  }
  /** Every row the review has, in each table that holds any. Its project stays, and so do the images. */
  deleteReview(id: ReviewId): void {
    this.coordination.forgetReview(id);
    // A log's rows go before what they belong to, and those before the review, as their foreign keys ask.
    for (const table of ["round", "chain_entry", "disposable", "chain", "dive_turn", "dive", "thread", "verdict", "item_revision", "item", "chapter"]) this.#run(`DELETE FROM ${table} WHERE review_id = ?`, id);
    this.#run("DELETE FROM ui_pref WHERE instr(key, ?) = 1", `workspace:${id}:`);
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
    return r === undefined ? null : itemContentOf(str(r.content_json));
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
    for (const kind of ["read", "park", "note"]) this.#run("DELETE FROM ui_pref WHERE key = ?", `workspace:${review}:${kind}:${item}`);
    this.#run("DELETE FROM item WHERE review_id = ? AND id = ?", review, item);
    this.#run("DELETE FROM verdict WHERE review_id = ? AND item_id = ?", review, item);
  }
  /** What every revision says, a removed item's included: one review's, or with null every review's. */
  revisionContents(review: ReviewId | null): ItemContent<StoredImage>[] {
    const rows = review === null ? this.#all("SELECT content_json FROM item_revision") : this.#all("SELECT content_json FROM item_revision WHERE review_id = ?", review);
    return rows.map((r) => itemContentOf(str(r.content_json)));
  }
  latestRevisionAt(review: ReviewId): string | null {
    return strOrNull(this.#get("SELECT MAX(created_at) AS at FROM item_revision WHERE review_id = ?", review)?.at);
  }

  // ---- verdicts ----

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

  // ---- threads ----

  nextThreadN(review: ReviewId): ThreadN {
    return ((numOrNull(this.#get("SELECT MAX(n) AS n FROM thread WHERE review_id = ?", review)?.n) ?? 0) + 1) as ThreadN;
  }
  insertThread(t: NewThread): void {
    this.#run(
      `INSERT INTO thread(review_id, n, item_id, purpose, thread_id, title, message, mode, branch, start_sha, state, settles, created_at, active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      t.settles ? 1 : 0,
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

  // ---- dives ----

  #diveOf = (r: Row): DiveRow => {
    const review = str(r.review_id) as ReviewId;
    const n = num(r.n) as DiveN;
    return {
      review,
      n,
      item: str(r.item_id) as ItemId,
      section: str(r.section) as SectionId,
      parent: numOrNull(r.parent_n) as DiveN | null,
      quote: str(r.quote),
      diff: r.diff_json === null || r.diff_json === undefined ? null : (JSON.parse(str(r.diff_json)) as DiveSpot),
      againOf: numOrNull(r.again_of) as DiveN | null,
      link: strOrNull(r.link),
      createdAt: str(r.created_at),
      restartedAt: strOrNull(r.restarted_at),
      facts: factsOf(r, () => turnsOf(this.#all("SELECT * FROM dive_turn WHERE review_id = ? AND dive_n = ? ORDER BY seq", review, n))),
    };
  };

  /** The highest number a dive of the review has, or null before its first. */
  lastDiveN(review: ReviewId): DiveN | null {
    return numOrNull(this.#get("SELECT MAX(n) AS n FROM dive WHERE review_id = ?", review)?.n) as DiveN | null;
  }
  nextDiveN(review: ReviewId): DiveN {
    return ((this.lastDiveN(review) ?? 0) + 1) as DiveN;
  }
  insertDive(d: NewDive): void {
    this.#run(
      "INSERT INTO dive(review_id, n, item_id, section, parent_n, quote, diff_json, again_of, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      d.review,
      d.n,
      d.item,
      d.section,
      d.parent,
      d.quote,
      d.diff === null ? null : JSON.stringify(d.diff),
      d.againOf,
      d.createdAt,
    );
  }
  dive(review: ReviewId, n: DiveN): DiveRow | null {
    const r = this.#get("SELECT * FROM dive WHERE review_id = ? AND n = ?", review, n);
    return r === undefined ? null : this.#diveOf(r);
  }
  /** Every dive of a review, by number, dropped and removed ones included. */
  dives(review: ReviewId): DiveRow[] {
    return this.#all("SELECT * FROM dive WHERE review_id = ? ORDER BY n", review).map(this.#diveOf);
  }
  /** Retired read-only conversations must never inherit the permissions of a standalone CLI caller. */
  retiredConversation(review: ReviewId, thread: ThreadId): boolean {
    return this.#get(
      `SELECT 1 FROM dive WHERE review_id = ? AND thread_id = ?
       UNION ALL SELECT 1 FROM disposable WHERE review_id = ? AND thread_id = ? LIMIT 1`,
      review, thread, review, thread,
    ) != null;
  }

  /** The review's dive whose thread this is. */
  diveByT3(review: ReviewId, thread: ThreadId): DiveRow | null {
    const r = this.#get("SELECT * FROM dive WHERE review_id = ? AND thread_id = ? ORDER BY n DESC LIMIT 1", review, thread);
    return r === undefined ? null : this.#diveOf(r);
  }
  /** A dive's place among its item's dives, counted from 1, with dropped and removed ones counted too. */
  diveOrdinal(review: ReviewId, item: ItemId, n: DiveN): number {
    return num(this.#get("SELECT COUNT(*) AS c FROM dive WHERE review_id = ? AND item_id = ? AND n <= ?", review, item, n)?.c);
  }
  /** Every dive in progress that has a thread, in a review that is not settled. */
  divesToPoll(): DiveRow[] {
    return this.#all(
      `SELECT d.* FROM dive d JOIN review r ON r.id = d.review_id
       WHERE d.thread_id IS NOT NULL AND d.landed_at IS NULL AND d.dropped_at IS NULL AND r.settled_at IS NULL ORDER BY d.review_id, d.n`,
    ).map(this.#diveOf);
  }
  /** Every dive that has a thread and no link, is not dropped, and is in a review that is not settled. */
  divesWithoutLink(): DiveRow[] {
    return this.#all(
      `SELECT d.* FROM dive d JOIN review r ON r.id = d.review_id
       WHERE d.thread_id IS NOT NULL AND d.link IS NULL AND d.dropped_at IS NULL AND r.settled_at IS NULL ORDER BY d.review_id, d.n`,
    ).map(this.#diveOf);
  }
  /** Every dive in progress with a dive above it, at any depth, that was removed before `before`. */
  divesUnderRemoved(before: string): DiveRow[] {
    return this.#all(
      `WITH RECURSIVE up(review_id, n, above) AS (
         SELECT review_id, n, parent_n FROM dive WHERE landed_at IS NULL AND dropped_at IS NULL AND parent_n IS NOT NULL
         UNION ALL
         SELECT up.review_id, up.n, d.parent_n FROM up JOIN dive d ON d.review_id = up.review_id AND d.n = up.above WHERE d.parent_n IS NOT NULL
       )
       SELECT * FROM dive WHERE (review_id, n) IN (
         SELECT up.review_id, up.n FROM up JOIN dive a ON a.review_id = up.review_id AND a.n = up.above WHERE a.removed_at IS NOT NULL AND a.removed_at < ?
       ) ORDER BY review_id, n`,
      before,
    ).map(this.#diveOf);
  }
  /** T3 answered a dive's start with a thread. A dive that already has one keeps it. */
  setDiveThread(review: ReviewId, n: DiveN, thread: ThreadId): void {
    this.#run("UPDATE dive SET thread_id = ?, start_error = NULL WHERE review_id = ? AND n = ? AND thread_id IS NULL", thread, review, n);
  }
  /** Why a dive's start failed. */
  setDiveStartError(review: ReviewId, n: DiveN, error: string): void {
    this.#run("UPDATE dive SET start_error = ? WHERE review_id = ? AND n = ? AND thread_id IS NULL", error, review, n);
  }
  /** The user's Retry starts a dive's thread again after a start that failed. */
  restartDive(review: ReviewId, n: DiveN, at: string): void {
    this.#run("UPDATE dive SET start_error = NULL, restarted_at = ? WHERE review_id = ? AND n = ? AND thread_id IS NULL", at, review, n);
  }
  /** Gives every dive in progress whose start was never answered this error. */
  failUnansweredDiveStarts(error: string): void {
    this.#run("UPDATE dive SET start_error = ? WHERE thread_id IS NULL AND start_error IS NULL AND dropped_at IS NULL", error);
  }
  /**
   * Takes a dive back to before its thread started, for a thread T3 lost. The user's words stay, each waiting to be sent
   * again as plain words, and the agent's questions and the retries go, since the new thread never saw them.
   */
  resetDiveThread(review: ReviewId, n: DiveN, at: string): void {
    this.#run("UPDATE dive SET thread_id = NULL, link = NULL, restarted_at = ? WHERE review_id = ? AND n = ?", at, review, n);
    this.#run("UPDATE dive_turn SET sent_at = NULL, send_error = NULL, reply_to = NULL WHERE review_id = ? AND dive_n = ? AND kind = 'words'", review, n);
    this.#run("DELETE FROM dive_turn WHERE review_id = ? AND dive_n = ? AND kind <> 'words'", review, n);
  }
  /** Stores a link for a dive that has none, while its thread is still the one the link is for. */
  setDiveLink(review: ReviewId, n: DiveN, thread: ThreadId, link: string): boolean {
    return this.#wrote("UPDATE dive SET link = ? WHERE review_id = ? AND n = ? AND thread_id = ? AND link IS NULL", link, review, n, thread);
  }
  /** Lands a dive, or lands it again with new words. Its questions and answers are not kept. */
  landDive(review: ReviewId, n: DiveN, landed: { readonly content: DiveContent; readonly files: readonly string[]; readonly rev: string; readonly at: string }): void {
    this.#run(
      "UPDATE dive SET content_json = ?, landed_files_json = ?, landed_rev = ?, landed_at = ? WHERE review_id = ? AND n = ?",
      JSON.stringify(landed.content),
      JSON.stringify(landed.files),
      landed.rev,
      landed.at,
      review,
      n,
    );
    this.#run("DELETE FROM dive_turn WHERE review_id = ? AND dive_n = ?", review, n);
  }
  /** Drops a dive in progress. Its questions and answers are not kept. */
  dropDive(review: ReviewId, n: DiveN, at: string): void {
    this.#run("UPDATE dive SET dropped_at = ? WHERE review_id = ? AND n = ? AND landed_at IS NULL AND dropped_at IS NULL", at, review, n);
    this.#run("DELETE FROM dive_turn WHERE review_id = ? AND dive_n = ?", review, n);
  }
  /** When the user binned a landed dive, or null to put it back. */
  setDiveRemoved(review: ReviewId, n: DiveN, at: string | null): void {
    this.#run("UPDATE dive SET removed_at = ? WHERE review_id = ? AND n = ? AND landed_at IS NOT NULL", at, review, n);
  }
  /** A landed dive's item was removed from the review. Nothing takes the stamp off, so the dive never shows again. */
  setDiveItemGone(review: ReviewId, n: DiveN, at: string): void {
    this.#run("UPDATE dive SET item_gone_at = ? WHERE review_id = ? AND n = ? AND landed_at IS NOT NULL AND item_gone_at IS NULL", at, review, n);
  }

  /** Adds a turn to the end of a dive's log and answers its seq. */
  insertDiveTurn(review: ReviewId, n: DiveN, turn: NewDiveTurn, at: string): number {
    const seq = (numOrNull(this.#get("SELECT MAX(seq) AS seq FROM dive_turn WHERE review_id = ? AND dive_n = ?", review, n)?.seq) ?? 0) + 1;
    this.#run(
      "INSERT INTO dive_turn(review_id, dive_n, seq, kind, text, options_json, reply_to, client_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      review,
      n,
      seq,
      turn.kind,
      turn.kind === "retry" ? "" : turn.text,
      turn.kind === "question" ? JSON.stringify(turn.options) : null,
      turn.kind === "words" ? turn.replyTo : null,
      turn.kind === "question" ? null : turn.key,
      at,
    );
    return seq;
  }
  /** Whether a click with this key already made a turn of the dive. */
  hasDiveTurnKey(review: ReviewId, n: DiveN, key: string): boolean {
    return this.#get("SELECT 1 AS found FROM dive_turn WHERE review_id = ? AND dive_n = ? AND client_key = ?", review, n, key) !== undefined;
  }
  /**
   * T3 took a turn, or refused it. Either is written only while the turn is still there and the dive's thread is still
   * the one it was sent to, since a landing or a drop deletes the log and a retry on a lost thread starts another.
   */
  markDiveTurnSent(review: ReviewId, n: DiveN, seq: number, thread: ThreadId, at: string): boolean {
    return this.#wrote(`UPDATE dive_turn SET sent_at = ?, send_error = NULL WHERE review_id = ? AND dive_n = ? AND seq = ? AND ${SAME_THREAD}`, at, review, n, seq, thread);
  }
  markDiveTurnFailed(review: ReviewId, n: DiveN, seq: number, thread: ThreadId, error: string): boolean {
    return this.#wrote(`UPDATE dive_turn SET send_error = ? WHERE review_id = ? AND dive_n = ? AND seq = ? AND sent_at IS NULL AND ${SAME_THREAD}`, error, review, n, seq, thread);
  }
  /** Makes every failed turn of a dive wait to be sent again. */
  clearDiveTurnErrors(review: ReviewId, n: DiveN): void {
    this.#run("UPDATE dive_turn SET send_error = NULL WHERE review_id = ? AND dive_n = ?", review, n);
  }
  /** Gives every turn that waits to be sent, in a dive that has a thread, this error. */
  failWaitingDiveTurns(error: string): void {
    this.#run(
      `UPDATE dive_turn SET send_error = ? WHERE kind <> 'question' AND sent_at IS NULL AND send_error IS NULL
       AND EXISTS (SELECT 1 FROM dive d WHERE d.review_id = dive_turn.review_id AND d.n = dive_turn.dive_n AND d.thread_id IS NOT NULL)`,
      error,
    );
  }

  // ---- comment chains ----

  /** Writes a chain with its first entry, numbered after the review's highest, and answers its number. The caller holds the transaction. */
  insertChain(review: ReviewId, anchor: ChainAnchor, first: NewChainEntry, at: string): ChainN {
    const n = ((numOrNull(this.#get("SELECT MAX(n) AS n FROM chain WHERE review_id = ?", review)?.n) ?? 0) + 1) as ChainN;
    const { item, section, quote, diff } = anchorColumns(anchor);
    this.#run("INSERT INTO chain(review_id, n, item_id, section, quote, diff_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", review, n, item, section, quote, diff, at);
    this.insertChainEntry(review, n, first, at);
    return n;
  }
  chain(review: ReviewId, n: ChainN): ChainRow | null {
    const r = this.#get("SELECT * FROM chain WHERE review_id = ? AND n = ?", review, n);
    if (r === undefined) return null;
    const entries = this.#all("SELECT * FROM chain_entry WHERE review_id = ? AND chain_n = ? ORDER BY seq", review, n);
    return chainOf(r, entries, this.#get(`SELECT d.* FROM disposable d WHERE d.review_id = ? AND d.chain_n = ? AND ${LATEST_DISPOSABLE}`, review, n));
  }
  /** Every chain of a review, by number, those about the whole review and those whose item was removed included. */
  reviewChains(review: ReviewId): ChainRow[] {
    return this.#chains("c.review_id = ?", review);
  }
  /** Each chain about an item, without its log: all a review's listing needs to know which items were commented on. */
  itemChainStands(review: ReviewId): ItemChainStand[] {
    return this.#all("SELECT item_id, item_gone_at IS NOT NULL AS gone, approved_at IS NOT NULL AS approved FROM chain WHERE review_id = ? AND item_id IS NOT NULL", review).map((r) => ({
      item: str(r.item_id) as ItemId,
      gone: num(r.gone) === 1,
      approved: num(r.approved) === 1,
    }));
  }
  /** The chains `where` picks, by number, each with its log. `where` names the chain table `c`. */
  #chains(where: string, ...args: string[]): ChainRow[] {
    const entries = new Map<number, Row[]>();
    for (const r of this.#all(`SELECT e.* FROM chain_entry e JOIN chain c ON c.review_id = e.review_id AND c.n = e.chain_n WHERE ${where} ORDER BY e.chain_n, e.seq`, ...args)) {
      const log = entries.get(num(r.chain_n)) ?? [];
      log.push(r);
      entries.set(num(r.chain_n), log);
    }
    const latest = new Map<number, Row>();
    for (const d of this.#all(`SELECT d.* FROM disposable d JOIN chain c ON c.review_id = d.review_id AND c.n = d.chain_n WHERE (${where}) AND ${LATEST_DISPOSABLE}`, ...args)) {
      latest.set(num(d.chain_n), d);
    }
    return this.#all(`SELECT c.* FROM chain c WHERE ${where} ORDER BY c.n`, ...args).map((r) => chainOf(r, entries.get(num(r.n)) ?? [], latest.get(num(r.n))));
  }
  /** Adds an entry to the end of a chain's log. */
  insertChainEntry(review: ReviewId, n: ChainN, entry: NewChainEntry, at: string): void {
    const seq = (numOrNull(this.#get("SELECT MAX(seq) AS seq FROM chain_entry WHERE review_id = ? AND chain_n = ?", review, n)?.seq) ?? 0) + 1;
    const [who, thread] = entry.kind === "reply" ? ["agent", entry.by.kind === "author" ? entry.by.thread : null] : ["user", null];
    this.#run("INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, thread_n, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", review, n, seq, who, entry.kind, entry.text, thread, at);
  }
  /** When the user approved a chain, or null to clear it. */
  setChainApproved(review: ReviewId, n: ChainN, at: string | null): void {
    this.#run("UPDATE chain SET approved_at = ? WHERE review_id = ? AND n = ?", at, review, n);
  }
  /** Makes a chain's requests in the open round plain comments. Answers how many it changed. */
  withdrawChain(review: ReviewId, n: ChainN): number {
    return Number(
      this.#db.prepare("UPDATE chain_entry SET kind = 'comment' WHERE review_id = ? AND chain_n = ? AND kind = 'request' AND round_n IS NULL").run(review, n).changes,
    );
  }
  /** An item was removed from the review. Nothing takes the stamp off its chains. */
  setChainsItemGone(review: ReviewId, item: ItemId, at: string): void {
    this.#run("UPDATE chain SET item_gone_at = ? WHERE review_id = ? AND item_id = ? AND item_gone_at IS NULL", at, review, item);
  }

  // ---- Asks ----

  /** The review's chain whose Ask thread this is. */
  chainByAsk(review: ReviewId, thread: ThreadId): ChainRow | null {
    const r = this.#get("SELECT n FROM chain WHERE review_id = ? AND ask_thread_id = ?", review, thread);
    return r === undefined ? null : this.chain(review, num(r.n) as ChainN);
  }
  /** Every chain with an Ask thread, in a review that is not settled. */
  /**
   * The chains whose Ask thread owes an answer, in reviews not settled: T3 took every Ask, the item is still in the review,
   * and an Ask has no reply from the Ask thread after it.
   */
  chainsOwingAnswers(): ChainRow[] {
    return this.#chains(
      `c.ask_thread_id IS NOT NULL AND c.item_gone_at IS NULL AND c.review_id IN (SELECT id FROM review WHERE settled_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM chain_entry a WHERE a.review_id = c.review_id AND a.chain_n = c.n AND a.kind = 'ask' AND a.sent_at IS NULL)
       AND EXISTS (SELECT 1 FROM chain_entry a WHERE a.review_id = c.review_id AND a.chain_n = c.n AND a.kind = 'ask'
         AND NOT EXISTS (SELECT 1 FROM chain_entry x WHERE x.review_id = a.review_id AND x.chain_n = a.chain_n AND x.kind = 'reply' AND x.thread_n IS NULL AND x.seq > a.seq))`,
    );
  }
  /** T3 answered the start of a chain's Ask thread, and took the Ask it started with. A chain that already has a thread keeps it. */
  setAskThread(review: ReviewId, n: ChainN, thread: ThreadId, seq: number, at: string): boolean {
    return this.transaction(() => {
      if (!this.#wrote("UPDATE chain SET ask_thread_id = ?, ask_start_error = NULL WHERE review_id = ? AND n = ? AND ask_thread_id IS NULL", thread, review, n)) return false;
      this.#run("UPDATE chain_entry SET sent_at = ?, send_error = NULL WHERE review_id = ? AND chain_n = ? AND seq = ? AND kind = 'ask'", at, review, n, seq);
      return true;
    });
  }
  setAskStartError(review: ReviewId, n: ChainN, error: string): void {
    this.#run("UPDATE chain SET ask_start_error = ? WHERE review_id = ? AND n = ? AND ask_thread_id IS NULL", error, review, n);
  }
  /** Stores a link for a chain's Ask thread that has none, while the thread is still the one the link is for. */
  setAskLink(review: ReviewId, n: ChainN, thread: ThreadId, link: string): boolean {
    return this.#wrote("UPDATE chain SET ask_link = ? WHERE review_id = ? AND n = ? AND ask_thread_id = ? AND ask_link IS NULL", link, review, n, thread);
  }
  /** Takes a chain back to no Ask thread, for one T3 no longer has. A later send starts another. */
  dropAskThread(review: ReviewId, n: ChainN, thread: ThreadId): boolean {
    return this.#wrote("UPDATE chain SET ask_thread_id = NULL, ask_link = NULL WHERE review_id = ? AND n = ? AND ask_thread_id = ?", review, n, thread);
  }
  /** T3 took an Ask, or refused it, while the chain's thread is still the one it was sent to. */
  markAskSent(review: ReviewId, n: ChainN, seq: number, thread: ThreadId, at: string): boolean {
    return this.#wrote(`UPDATE chain_entry SET sent_at = ?, send_error = NULL WHERE review_id = ? AND chain_n = ? AND seq = ? AND kind = 'ask' AND ${SAME_ASK_THREAD}`, at, review, n, seq, thread);
  }
  markAskFailed(review: ReviewId, n: ChainN, seq: number, thread: ThreadId, error: string): boolean {
    return this.#wrote(`UPDATE chain_entry SET send_error = ? WHERE review_id = ? AND chain_n = ? AND seq = ? AND kind = 'ask' AND sent_at IS NULL AND ${SAME_ASK_THREAD}`, error, review, n, seq, thread);
  }
  /** Gives an Ask that waits to be sent, and that no thread is on its way for, this error, as a send refused it. */
  failAsk(review: ReviewId, n: ChainN, seq: number, error: string): void {
    this.#run("UPDATE chain_entry SET send_error = ? WHERE review_id = ? AND chain_n = ? AND seq = ? AND kind = 'ask' AND sent_at IS NULL", error, review, n, seq);
  }
  /** Makes each of a chain's Asks that was refused, and the start of its thread, wait to be sent again. */
  clearAskErrors(review: ReviewId, n: ChainN): void {
    this.#run("UPDATE chain SET ask_start_error = NULL WHERE review_id = ? AND n = ?", review, n);
    this.#run("UPDATE chain_entry SET send_error = NULL WHERE review_id = ? AND chain_n = ? AND kind = 'ask'", review, n);
  }
  /** Puts an Ask T3 took back to waiting, so it is sent again. */
  resendAsk(review: ReviewId, n: ChainN, seq: number): void {
    this.#run("UPDATE chain_entry SET sent_at = NULL, send_error = NULL WHERE review_id = ? AND chain_n = ? AND seq = ? AND kind = 'ask'", review, n, seq);
  }
  /**
   * Writes what a start or a send that never answered left behind, in one chain or, for null, in every chain: a chain
   * with no thread whose Ask waits gets `unstarted` as its start's error, and each waiting Ask of a chain with a thread
   * gets `unsent` as its send's.
   */
  failUnansweredAsks(chain: { readonly review: ReviewId; readonly n: ChainN } | null, unstarted: string, unsent: string): void {
    const [inChain, inEntryChain, args] =
      chain === null ? ["", "", []] : [" AND review_id = ? AND n = ?", " AND review_id = ? AND chain_n = ?", [chain.review, chain.n]];
    this.#run(
      `UPDATE chain SET ask_start_error = ? WHERE ask_thread_id IS NULL AND ask_start_error IS NULL${inChain}
       AND EXISTS (SELECT 1 FROM chain_entry e WHERE e.review_id = chain.review_id AND e.chain_n = chain.n AND e.kind = 'ask' AND e.sent_at IS NULL AND e.send_error IS NULL)`,
      unstarted,
      ...args,
    );
    this.#run(
      `UPDATE chain_entry SET send_error = ? WHERE kind = 'ask' AND sent_at IS NULL AND send_error IS NULL${inEntryChain}
       AND EXISTS (SELECT 1 FROM chain c WHERE c.review_id = chain_entry.review_id AND c.n = chain_entry.chain_n AND c.ask_thread_id IS NOT NULL)`,
      unsent,
      ...args,
    );
  }

  // ---- disposable threads ----

  /** The review's chain this disposable thread discusses, whichever press of Discuss in T3 started it. */
  chainByDisposable(review: ReviewId, thread: ThreadId): ChainRow | null {
    const r = this.#get("SELECT chain_n FROM disposable WHERE review_id = ? AND thread_id = ?", review, thread);
    return r === undefined ? null : this.chain(review, num(r.chain_n) as ChainN);
  }
  /** The user pressed Discuss in T3: the chain's next disposable thread, with its start on the way. Answers its number. */
  insertDisposable(review: ReviewId, chain: ChainN, at: string): number {
    const n = (numOrNull(this.#get("SELECT MAX(n) AS n FROM disposable WHERE review_id = ? AND chain_n = ?", review, chain)?.n) ?? 0) + 1;
    this.#run("INSERT INTO disposable(review_id, chain_n, n, created_at) VALUES (?, ?, ?, ?)", review, chain, n, at);
    return n;
  }
  /** What T3 answered a disposable thread's start, while nothing has answered it. */
  setDisposableThread(review: ReviewId, chain: ChainN, n: number, thread: ThreadId): boolean {
    return this.#wrote(`UPDATE disposable SET thread_id = ? WHERE review_id = ? AND chain_n = ? AND n = ? AND ${UNANSWERED}`, thread, review, chain, n);
  }
  setDisposableError(review: ReviewId, chain: ChainN, n: number, error: string): boolean {
    return this.#wrote(`UPDATE disposable SET error = ? WHERE review_id = ? AND chain_n = ? AND n = ? AND ${UNANSWERED}`, error, review, chain, n);
  }
  /** Stores a disposable thread's link, when it has none. */
  setDisposableLink(review: ReviewId, thread: ThreadId, link: string): boolean {
    return this.#wrote("UPDATE disposable SET link = ? WHERE review_id = ? AND thread_id = ? AND link IS NULL", link, review, thread);
  }
  /** Each chain's latest disposable thread that has an id and no link, in reviews not settled. The window shows no other. */
  disposablesWithoutLink(): { readonly review: ReviewId; readonly thread: ThreadId }[] {
    return this.#all(
      `SELECT d.review_id, d.thread_id FROM disposable d WHERE d.thread_id IS NOT NULL AND d.link IS NULL AND ${LATEST_DISPOSABLE}
       AND d.review_id IN (SELECT id FROM review WHERE settled_at IS NULL) ORDER BY d.review_id, d.chain_n`,
    ).map((r) => ({ review: str(r.review_id) as ReviewId, thread: str(r.thread_id) as ThreadId }));
  }
  /** Gives every start on its way the note `error`, for an app that closed before T3 answered. */
  failUnansweredDisposables(error: string): void {
    this.#run(`UPDATE disposable SET error = ? WHERE ${UNANSWERED}`, error);
  }

  // ---- rounds ----

  rounds(review: ReviewId): RoundRow[] {
    return this.#all("SELECT * FROM round WHERE review_id = ? ORDER BY n", review).map(roundOf);
  }

  /** How many requests wait in the review's open round. */
  openRequests(review: ReviewId): number {
    return num(this.#get("SELECT count(*) AS n FROM chain_entry WHERE review_id = ? AND kind = 'request' AND round_n IS NULL", review)?.n);
  }
  /** How many chains have a request in a round. */
  roundChains(review: ReviewId, n: RoundN): number {
    return num(this.#get("SELECT count(DISTINCT chain_n) AS n FROM chain_entry WHERE review_id = ? AND kind = 'request' AND round_n = ?", review, n)?.n);
  }
  /** Writes the next round of a kind, waiting to be sent. Answers its number. */
  addRound(review: ReviewId, kind: RoundKind, at: string): RoundN {
    const n = ((numOrNull(this.#get("SELECT MAX(n) AS n FROM round WHERE review_id = ?", review)?.n) ?? 0) + 1) as RoundN;
    this.#run("INSERT INTO round(review_id, n, kind, created_at) VALUES (?, ?, ?, ?)", review, n, kind, at);
    return n;
  }
  /**
   * Writes the next changes round, waiting to be sent, and stamps every request in the open round with it, or only the
   * one `only` names, which the caller has checked may go alone. Answers its number.
   */
  takeOpenRound(review: ReviewId, at: string, only?: { readonly chain: ChainN; readonly seq: number }): RoundN {
    const n = this.addRound(review, "changes", at);
    if (only === undefined) this.#run("UPDATE chain_entry SET round_n = ? WHERE review_id = ? AND kind = 'request' AND round_n IS NULL", n, review);
    else this.#run("UPDATE chain_entry SET round_n = ? WHERE review_id = ? AND chain_n = ? AND seq = ? AND kind = 'request' AND round_n IS NULL", n, review, only.chain, only.seq);
    return n;
  }
  /** The rounds waiting to be sent, oldest first. */
  roundsToSend(review: ReviewId): RoundRow[] {
    return this.#all(`SELECT * FROM round WHERE review_id = ? AND ${SENDING} ORDER BY n`, review).map(roundOf);
  }
  /**
   * Each author a sent round of a review that is not settled still owes work, with its T3 thread: a changes round with a
   * request owed a reply, or a sync or tighten round that is not over. A request is owed one while its chain is not
   * approved and no reply follows it, as `unanswered` in `machines.ts` counts.
   */
  authorsOwed(): { readonly review: ReviewId; readonly author: ThreadN; readonly thread: ThreadId }[] {
    return this.#all(
      `SELECT DISTINCT r.review_id, r.author_n, t.thread_id FROM round r
       JOIN review v ON v.id = r.review_id
       JOIN thread t ON t.review_id = r.review_id AND t.n = r.author_n
       WHERE v.settled_at IS NULL AND r.sent_at IS NOT NULL AND t.thread_id IS NOT NULL
       AND ((r.kind <> 'changes' AND r.over_at IS NULL
           -- choreOwed in machines.ts: only the latest round of its kind is owed.
           AND r.n = (SELECT max(o.n) FROM round o WHERE o.review_id = r.review_id AND o.kind = r.kind))
         OR EXISTS (SELECT 1 FROM chain_entry e JOIN chain c ON c.review_id = e.review_id AND c.n = e.chain_n
           WHERE e.review_id = r.review_id AND e.round_n = r.n AND e.kind = 'request' AND c.approved_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM chain_entry x WHERE x.review_id = e.review_id AND x.chain_n = e.chain_n AND x.kind = 'reply' AND x.seq > e.seq)))
       ORDER BY r.review_id, r.author_n`,
    ).map((r) => ({ review: str(r.review_id) as ReviewId, author: num(r.author_n) as ThreadN, thread: str(r.thread_id) as ThreadId }));
  }
  /** Stores a sent sync or tighten round as over. Answers whether it wrote it. */
  markRoundOver(review: ReviewId, n: RoundN, at: string): boolean {
    return this.#wrote("UPDATE round SET over_at = ? WHERE review_id = ? AND n = ? AND kind <> 'changes' AND sent_at IS NOT NULL AND over_at IS NULL", at, review, n);
  }
  markRoundSent(review: ReviewId, n: RoundN, author: ThreadN, at: string): boolean {
    return this.#wrote(`UPDATE round SET sent_at = ?, author_n = ? WHERE review_id = ? AND n = ? AND ${SENDING}`, at, author, review, n);
  }
  markRoundFailed(review: ReviewId, n: RoundN, error: string): boolean {
    return this.#wrote(`UPDATE round SET send_error = ? WHERE review_id = ? AND n = ? AND ${SENDING}`, error, review, n);
  }
  /**
   * Stores what the app knows of the author's runs since a sent round reached it: the latest run then, once known, and
   * the first time it saw a run since. Neither is taken back.
   */
  markRoundSeen(review: ReviewId, n: RoundN, seen: { readonly known: string | null | undefined; readonly ran: boolean }, at: string): void {
    if (seen.known !== undefined) this.#run("UPDATE round SET prior_known = 1, prior_run = ? WHERE review_id = ? AND n = ? AND sent_at IS NOT NULL AND prior_known = 0", seen.known, review, n);
    if (seen.ran) this.#run("UPDATE round SET ran_at = ? WHERE review_id = ? AND n = ? AND sent_at IS NOT NULL AND ran_at IS NULL", at, review, n);
  }
  /** Puts a round back to waiting, for Retry. The thread it last went to stays until a send reaches another. */
  resendRound(review: ReviewId, n: RoundN): void {
    this.#run("UPDATE round SET sent_at = NULL, send_error = NULL, prior_known = 0, prior_run = NULL, ran_at = NULL WHERE review_id = ? AND n = ?", review, n);
  }
  /** A round still waiting when the app last closed. */
  failSendingRounds(error: string): void {
    this.#run(`UPDATE round SET send_error = ? WHERE ${SENDING}`, error);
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

  v1Resolutions() {
    return new Map(this.#all("SELECT * FROM v1_resolution").map(row => [
      str(row.source_id) as ReviewId,
      { settledAt: str(row.settled_at), replacement: strOrNull(row.replacement) as ReviewId | null },
    ]));
  }

  resolveV1(source: ReviewId, at: string, replacement: ReviewId | null): void {
    this.#run(`INSERT INTO v1_resolution(source_id, settled_at, replacement) VALUES (?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET replacement = excluded.replacement
      WHERE v1_resolution.replacement IS NULL`, source, at, replacement);
  }

  // ---- preferences ----

  /** Per-review server data. There is deliberately no generic HTTP interface for these records. */
  local<T>(id: ReviewId, namespace: string, name: string): T | null {
    const row = this.#get("SELECT value_json FROM review_private WHERE review_id = ? AND namespace = ? AND name = ?", id, namespace, name);
    return row ? JSON.parse(str(row.value_json)) as T : null;
  }
  locals<T>(id: ReviewId, namespace: string): Map<string, T> {
    return new Map(this.#all("SELECT name, value_json FROM review_private WHERE review_id = ? AND namespace = ?", id, namespace)
      .map((row) => [str(row.name), JSON.parse(str(row.value_json)) as T]));
  }
  setLocal(id: ReviewId, namespace: string, name: string, value: unknown): void {
    if (value === null) this.#run("DELETE FROM review_private WHERE review_id = ? AND namespace = ? AND name = ?", id, namespace, name);
    else this.#run(`INSERT INTO review_private(review_id, namespace, name, value_json) VALUES (?, ?, ?, ?)
      ON CONFLICT(review_id, namespace, name) DO UPDATE SET value_json = excluded.value_json`, id, namespace, name, JSON.stringify(value));
  }

  /** Browser origin changes when the loopback server restarts. Documents and drafts need stable private storage.
   * A late keepalive from a previous window may only supersede older values of the same fields. */
  navigation(id: ReviewId): Record<string, unknown> {
    return Object.fromEntries(this.#all("SELECT field, value_json FROM review_navigation WHERE review_id = ?", id)
      .map((row) => [str(row.field), JSON.parse(str(row.value_json))]));
  }
  saveNavigation(id: ReviewId, patch: Record<string, unknown>, at: number): void {
    this.transaction(() => {
      const save = this.#db.prepare(`INSERT INTO review_navigation(review_id, field, saved_at, value_json) VALUES (?, ?, ?, ?)
        ON CONFLICT(review_id, field) DO UPDATE SET saved_at = excluded.saved_at, value_json = excluded.value_json
        WHERE excluded.saved_at >= review_navigation.saved_at`);
      for (const [field, value] of Object.entries(patch)) {
        if (field !== "_writtenAt") save.run(id, field, at, JSON.stringify(value));
      }
    });
  }

  // Keep private marks out of general preferences and every agent-facing review representation.
  workspace(id: ReviewId): WorkspaceMark[] {
    return this.#all("SELECT value_json FROM ui_pref WHERE instr(key, ?) = 1", `workspace:${id}:`).map((row) => JSON.parse(str(row.value_json)) as WorkspaceMark);
  }
  mark(id: ReviewId, mark: WorkspaceMark): void {
    const key = `workspace:${id}:${mark.kind}:${mark.kind === "file" ? mark.path : mark.item}`;
    if (!mark.value || (Array.isArray(mark.value) && !mark.value.length)) this.#run("DELETE FROM ui_pref WHERE key = ?", key);
    else this.setPref(key, mark);
  }

  prefRows(): { key: string; json: string }[] {
    return this.#all("SELECT key, value_json FROM ui_pref WHERE key NOT GLOB 'workspace:*' AND key NOT GLOB 'environment:*'").map((r) => ({ key: str(r.key), json: str(r.value_json) }));
  }
  setPref(key: string, value: unknown): void {
    this.#run("INSERT INTO ui_pref(key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json", key, JSON.stringify(value));
  }
}
