import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { health } from "../core/http/agent";
import { readApi, type ApiInfo } from "./appData";

export type HostLock = { release(): void };

const RETRY_MS = 200;
const HEALTH_TIMEOUT_MS = 1500;

/** The CLI has the same check. It is being moved, so this file keeps its own copy. */
async function healthy(api: ApiInfo): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}${health.template}`, { method: health.method, signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    const body = (await res.json()) as { ok?: boolean; data?: { pid?: number } };
    return body.ok === true && body.data?.pid === api.pid;
  } catch {
    return false;
  }
}

const running = (api: ApiInfo): Error => new Error(`revdoc is already running for this home (process ${api.pid}, port ${api.port}).`);

/**
 * Null when another connection has the lock. The lock is an open transaction and not a pid file, because the operating
 * system ends it when the process dies, however it dies.
 *
 * On macOS and Linux a process loses its locks on a file when it closes any other descriptor of that file. So nothing
 * in the server may open `host-lock.db` with `fs`, which is why the file stays empty and the holder is named from
 * `api.json`.
 */
function tryLock(home: string): HostLock | null {
  // SQLite waits for a busy file inside the call, which would hold up the event loop. `takeHostLock` waits instead.
  const db = new DatabaseSync(join(home, "host-lock.db"), { timeout: 0 });
  try {
    // The file keeps SQLite's rollback journal, where this is one lock on the file itself. WAL keeps its locks elsewhere.
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    const { code, errcode } = error as { code?: unknown; errcode?: unknown };
    if (code === "ERR_SQLITE_ERROR" && errcode === 5) return null;
    throw error;
  }
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      try {
        db.exec("ROLLBACK");
      } finally {
        db.close();
      }
    },
  };
}

/** Takes the home for this process, or throws an Error naming the server that has it. */
export async function takeHostLock(home: string, waitMs = 16_000): Promise<HostLock> {
  const deadline = performance.now() + waitMs;
  for (;;) {
    const lock = tryLock(home);
    const api = readApi(home);
    if (lock !== null) {
      // An app older than the host split takes no lock, so its server can be running on a home that looks free.
      // This catches one that answers. One that is still starting can't be seen.
      if (api !== null && api.host === undefined && api.pid !== process.pid && (await healthy(api))) {
        lock.release();
        throw running(api);
      }
      return lock;
    }
    if (api !== null && (await healthy(api))) throw running(api);
    // A holder that doesn't answer is starting or closing. A closing host stops answering before it lets go, and a
    // client that finds no healthy server launches a new host into that gap, so the new host waits for the old one.
    const left = deadline - performance.now();
    if (left <= 0) throw new Error("Another revdoc process has this home and isn't answering. Quit it, then try again.");
    await new Promise((r) => setTimeout(r, Math.min(RETRY_MS, left)));
  }
}
