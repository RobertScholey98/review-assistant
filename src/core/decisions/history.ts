import type { DatabaseSync } from "node:sqlite";
import { commitsOf, PinRows } from "../storage/pinRows";
import type { ClientId, Origin } from "../sync/client";
import type { GitState, ItemId, ReviewId, WorkspaceMark } from "../types";

export type FileMark = Extract<WorkspaceMark, { kind: "file" }>;
export type ReviewedRevision = Extract<GitState, { kind: "ok" }>;

export type Binding = {
  path: string;
  fingerprint: string;
  /** Keep mode transitions separate from line anchors so text survives an executable-bit edit. */
  tree?: string;
  /** Empty when no entire change could be verified. Fall back to requiring the exact file. */
  anchors: string[];
};

export type ItemDecision = {
  scope?:import("./scope").ApprovalScope;
  kind: "item";
  item: ItemId;
  revision: number;
  bindings: Binding[];
  approved: boolean;
  /** The reviewer considered the writer’s open questions or checked a change to older evidence. */
  confirmed?: string;
};

export type FileDecision = {
  kind: "file";
  path: string;
  fingerprint: string;
  value: FileMark["value"];
  anchors: string[];
  via: "file" | "block" | ItemId;
  count: number;
};

export type Recorded<T extends ItemDecision | FileDecision> = T & {
  at: string;
  comparison: ReviewedRevision;
};

/** The version the user had on screen when they decided. */
export type Read = {
  readonly comparison: ReviewedRevision;
  /** The item's revision, or null when the user marked the file itself. */
  readonly revision: number | null;
  /** The hash of the item's revision, or the file's fingerprint. */
  readonly hash: string;
  /** What the client sent to show which version it had. */
  readonly token: string;
};

/** Which version a decision was made on, and where it came from. See docs/v2/sync.md. */
export type Provenance = {
  /** Null in a decision from before this was stored, and in an undo that puts such a decision back. */
  readonly read: Read | null;
  /** Null when the caller sent none. */
  readonly origin: Origin | null;
  /** For an undo, the `seq` of the decision it puts back. */
  readonly restores: number | null;
};

export const DECISION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS review_decision (
    seq INTEGER PRIMARY KEY,
    review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK(scope IN ('item','file')),
    subject TEXT NOT NULL,
    record_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS decisions_by_subject ON review_decision(review_id, scope, subject, seq DESC);
  CREATE TABLE IF NOT EXISTS review_navigation (
    review_id TEXT NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    field TEXT NOT NULL,
    saved_at REAL NOT NULL,
    value_json TEXT NOT NULL,
    PRIMARY KEY(review_id, field)
  );
`;

/** The columns that say what a decision was made on. */
const MADE = "client, operation, token, item_revision, content_hash, base_sha, merge_base, tip_sha, restores";

function madeOf(row: Record<string, unknown>): Provenance {
  return {
    read: row.tip_sha === null ? null : {
      comparison: { kind: "ok", baseSha: String(row.base_sha), tipSha: String(row.tip_sha), mergeBase: String(row.merge_base) },
      revision: row.item_revision === null ? null : Number(row.item_revision),
      hash: String(row.content_hash),
      token: String(row.token),
    },
    origin: row.client === null ? null : { client: String(row.client) as ClientId, operation: row.operation === null ? null : String(row.operation) },
    restores: row.restores === null ? null : Number(row.restores),
  };
}

export class DecisionHistory {
  readonly #db: DatabaseSync;
  readonly #pins: PinRows;
  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#pins = new PinRows(db);
  }

  /**
   * `comparison` is what the decision is bound to, and `made` what the user had on screen and who sent it. `read` is null
   * only where an undo puts back a decision from before this was stored.
   * Also lists the commits to pin. The caller writes the refs with `ReviewPins.hold` once its transaction is over.
   */
  record(id: ReviewId, comparison: ReviewedRevision, at: string, decision: FileDecision | ItemDecision,
    made: { readonly read: Read | null; readonly origin: Origin | undefined; readonly restores?: number }): void {
    const { read, origin } = made;
    this.#db.prepare(`INSERT INTO review_decision(review_id, scope, subject, record_json,
      client, operation, token, item_revision, content_hash, base_sha, merge_base, tip_sha, restores)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, decision.kind, decision.kind === "file" ? decision.path : decision.item, JSON.stringify({ ...decision, at, comparison }),
      origin?.client ?? null, origin?.operation ?? null, read?.token ?? null, read?.revision ?? null, read?.hash ?? null,
      read?.comparison.baseSha ?? null, read?.comparison.mergeBase ?? null, read?.comparison.tipSha ?? null, made.restores ?? null);
    this.#pins.want(id, [...commitsOf(comparison), ...(read ? commitsOf(read.comparison) : [])]);
  }

  /** What the newest decision on a subject was made on. Undefined when it has none. */
  provenance(id: ReviewId, kind: "item" | "file", subject: string): Provenance | undefined {
    const row = this.#db.prepare(`SELECT ${MADE} FROM review_decision WHERE review_id = ? AND scope = ? AND subject = ? ORDER BY seq DESC LIMIT 1`).get(id, kind, subject);
    return row && madeOf(row);
  }

  /**
   * The newest decisions on a subject, newest first, each with what it was made on and who sent it. A request sent
   * again is told by them: the newest says whether the request made it, and the one before it how the subject stood
   * when it did.
   */
  newest<K extends "file" | "item">(id: ReviewId, kind: K, subject: string, count: number): (Recorded<K extends "file" ? FileDecision : ItemDecision> & { readonly made: Provenance })[] {
    return this.#db.prepare(`SELECT record_json, ${MADE} FROM review_decision WHERE review_id = ? AND scope = ? AND subject = ? ORDER BY seq DESC LIMIT ?`)
      .all(id, kind, subject, count).map((row) => ({ ...JSON.parse(String(row.record_json)), made: madeOf(row) }));
  }

  file(id: ReviewId, path: string): Recorded<FileDecision> | undefined {
    const row = this.#db.prepare(`SELECT record_json FROM review_decision
      WHERE review_id = ? AND scope = 'file' AND subject = ? ORDER BY seq DESC LIMIT 1`).get(id, path);
    return row && JSON.parse(String(row.record_json));
  }

  item(id: ReviewId, item: ItemId): Recorded<ItemDecision> | undefined {
    const row = this.#db.prepare(`SELECT record_json FROM review_decision
      WHERE review_id = ? AND scope = 'item' AND subject = ? ORDER BY seq DESC LIMIT 1`).get(id, item);
    return row && JSON.parse(String(row.record_json));
  }

  version(id: ReviewId): number {
    return Number(this.#db.prepare("SELECT MAX(seq) AS seq FROM review_decision WHERE review_id = ?").get(id)?.seq ?? 0);
  }

  /** The row order also disambiguates a revoke followed by another approval of identical code. */
  sequence(id: ReviewId, kind: "item" | "file", subject: string): number {
    const row = this.#db.prepare("SELECT MAX(seq) AS seq FROM review_decision WHERE review_id = ? AND scope = ? AND subject = ?")
      .get(id, kind, subject);
    return Number(row?.seq ?? 0);
  }

  /** One current projection per subject. Undo is another entry, so earlier reviews remain inspectable. */
  latest<K extends "file" | "item">(id: ReviewId, kind: K): Map<string, Recorded<K extends "file" ? FileDecision : ItemDecision> & { seq: number }> {
    const rows = this.#db.prepare(`
      SELECT seq, subject, record_json FROM review_decision WHERE seq IN (
        SELECT MAX(seq) FROM review_decision WHERE review_id = ? AND scope = ? GROUP BY subject
      )`).all(id, kind);
    return new Map(rows.map((row) => [String(row.subject), { ...JSON.parse(String(row.record_json)), seq: Number(row.seq) }]));
  }

  /** Include item approvals even when the writer supplied no mappable ranges for this file. */
  forPath(id: ReviewId, path: string): Recorded<FileDecision | ItemDecision>[] {
    const records = this.#db.prepare(`
      SELECT record_json FROM review_decision
      WHERE review_id = ? AND (
        (scope = 'file' AND subject = ?) OR
        (scope = 'item' AND json_extract(record_json, '$.approved') = 1 AND EXISTS (
          SELECT 1 FROM json_each(record_json, '$.bindings') b WHERE json_extract(b.value, '$.path') = ?
        ))
      ) ORDER BY seq DESC LIMIT 500`).all(id, path, path);
    return records.map((row) => JSON.parse(String(row.record_json)));
  }

  /** Every decision on a subject, newest first. The oldest says what an approval from before decisions can have been given for, so none is left out. */
  history(id: ReviewId, scope: "file" | "item", subject: string): Recorded<FileDecision | ItemDecision>[] {
    return this.#db.prepare("SELECT record_json FROM review_decision WHERE review_id = ? AND scope = ? AND subject = ? ORDER BY seq DESC")
      .all(id, scope, subject).map((row) => JSON.parse(String(row.record_json)));
  }
}
