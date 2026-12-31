import type { Migration } from "../storage/step";

/** What a decision's row says beside its JSON. Each is empty in a row from before this step. */
const COLUMNS = {
  client: "TEXT",
  operation: "TEXT",
  token: "TEXT",
  item_revision: "INTEGER",
  content_hash: "TEXT",
  base_sha: "TEXT",
  merge_base: "TEXT",
  tip_sha: "TEXT",
  restores: "INTEGER",
};

const PINS = `
  CREATE TABLE IF NOT EXISTS review_pin (
    review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    sha TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('wanted','held','failed','gone')),
    PRIMARY KEY(review_id, sha)
  ) WITHOUT ROWID;

  -- The pins of deleted reviews that git has yet to remove. They outlive the review, so nothing ties them to it.
  CREATE TABLE IF NOT EXISTS review_pin_release (
    review_id TEXT NOT NULL,
    sha TEXT NOT NULL,
    repo_git TEXT NOT NULL,
    PRIMARY KEY(review_id, sha)
  ) WITHOUT ROWID;

  INSERT OR IGNORE INTO review_pin(review_id, sha, state)
  SELECT review_id, sha, 'wanted' FROM (
    SELECT d.review_id AS review_id, c.value AS sha
    FROM review_decision d, json_each(CASE WHEN json_valid(d.record_json) THEN json_array(
      json_extract(d.record_json, '$.comparison.baseSha'),
      json_extract(d.record_json, '$.comparison.mergeBase'),
      json_extract(d.record_json, '$.comparison.tipSha')) ELSE '[]' END) c
  ) WHERE length(sha) IN (40, 64) AND length(CAST(sha AS BLOB)) = length(sha) AND sha NOT GLOB '*[^0-9a-f]*';
`;

/**
 * Version 22: what the user had read when they decided, and the commits pinned for a review. See docs/v2/sync-records.md.
 * Every decision stored before this step gets its commits listed, and the next start pins those that are still there.
 * Running it again changes nothing.
 */
export const RECORD_SCHEMA = ((db) => {
  const has = db.prepare("SELECT 1 FROM pragma_table_info('review_decision') WHERE name = ?");
  for (const [column, type] of Object.entries(COLUMNS)) {
    if (!has.get(column)) db.exec(`ALTER TABLE review_decision ADD COLUMN ${column} ${type}`);
  }
  db.exec(PINS);
}) satisfies Migration;
