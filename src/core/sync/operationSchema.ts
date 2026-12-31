import type { Migration } from "../storage/step";

/**
 * Version 21: the record of each client's writes, so a write sent twice is applied once.
 *
 * One row for each client and the ID it gave a write. The row says what was asked, by method, path and what the body
 * named, and never holds the body. It is also the record of who wrote what.
 *
 * `state` is `running` while the write is taken and not answered, `applied` once its effect is committed and no answer
 * is recorded yet, `done` once it is answered, and `interrupted` when the host died while it ran and nobody can say
 * whether it was applied. `outcome_json` holds what is kept of the answer: `{"ok":true,"kept":…}`, `{"ok":true}` when
 * nothing of it was kept, or `{"ok":false,"error":…}` for a refusal.
 */
export const OPERATION_SCHEMA: Migration = `-- 21. Client operations
CREATE TABLE IF NOT EXISTS client_operation(
  client TEXT NOT NULL,
  operation TEXT NOT NULL,
  digest TEXT NOT NULL,
  method TEXT NOT NULL, path TEXT NOT NULL,
  kind TEXT,
  state TEXT NOT NULL CHECK(state IN ('running','applied','done','interrupted')),
  outcome_json TEXT,
  started_at TEXT NOT NULL, ended_at TEXT,
  PRIMARY KEY(client, operation)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS client_operation_started ON client_operation(started_at);
`;
