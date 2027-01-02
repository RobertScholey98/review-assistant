import type { Migration } from "../storage/step";

/**
 * The phones that were paired with this host, and whether the host listens for them.
 *
 * A device's row is never deleted. Its ID is the client in `client_operation`, `review_decision` and
 * `reading_position`, so the row is what says who made a write long after the device was revoked. Revoking sets
 * `revoked_at` and clears the push token. A public key is paired once: a key that was revoked can't come back.
 *
 * `login` is the Tailscale login the pairing request arrived with. Each later request has to arrive with the same one.
 * `capabilities` is a JSON list of `read`, `review` and `direct`.
 *
 * `device_access` holds one row: whether phone access is on, and the name and port the host is reached by from the
 * tailnet, which a request's `Host` header has to equal.
 */
export const DEVICE_SCHEMA: Migration = `-- Paired devices
CREATE TABLE IF NOT EXISTS device(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  public_key TEXT NOT NULL UNIQUE,
  login TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  push_token TEXT,
  paired_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS device_access(
  only_row INTEGER PRIMARY KEY CHECK(only_row = 1),
  enabled INTEGER NOT NULL,
  host TEXT
);
`;
