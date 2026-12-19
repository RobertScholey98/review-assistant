import { DECISION_SCHEMA } from "../decisions/history";

// Published user_version steps 1–17. New changes go in the shared sequence in migrate.ts.
export const reviewMigrations: readonly string[] = [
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
