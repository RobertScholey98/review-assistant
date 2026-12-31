import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOST_LOCK_FILE } from "../core/hostLockFile";
import { health } from "../core/http/agent";
import { readApi, type ApiInfo } from "./appData";
import { HOST_CLOSE_MS } from "./hostTimes";

export type HostLock = { release(): void };

const RETRY_MS = 200;
const HEALTH_TIMEOUT_MS = 1500;
/**
 * How long a start waits for the server that has the home. A host that was asked to stop holds it for up to a second
 * until its answer has left and then for as long as its close may take, and the start must outwait both.
 */
const LOCK_WAIT_MS = HOST_CLOSE_MS + 2000;
/**
 * How long an app older than the host split may take to quit once its port is closed. It gives its test runs five
 * seconds to end, and then its runtime five more.
 */
const OLDER_QUIT_MS = 12_000;

/** Whether a process with this ID exists, whoever owns it. */
function alive(pid: number): boolean {
  // Zero and below name groups of processes, this one's among them, and not a server.
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another account's process can't be signalled, and it exists all the same.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * What the server that `api.json` names is doing.
 *
 * `answers`: it said on `/health` that it is that process.
 *
 * `gone`: its process no longer exists, or a host wrote the file and nothing listens on its port, or what listens there
 * is another process or says nothing a server says. A host that is closing counts as gone too, since it refuses `/health` before it lets go of the home.
 *
 * `silent`: its process lives and no answer came in time. An app that is busy or suspended looks like this, and it
 * still has its database open. Only a stale file whose process ID and port have both gone to programs that never answer
 * reads the same.
 *
 * `quitting`: nothing takes a call on its port, its process lives, and no host wrote the file. An app older than the
 * host split closes its port before its database, and has no lock to show that it isn't done. A stale file whose
 * process ID another program has since been given reads the same, so this can only be waited for and never refused.
 */
type ServerState = "answers" | "gone" | "silent" | "quitting";

/**
 * The CLI has a check of its own for whether a host answers. It is being moved, so this file keeps its copy. A start
 * that is stopped doesn't wait for the answer.
 */
async function ask(api: ApiInfo, stopped?: AbortSignal): Promise<ServerState> {
  const limit = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}${health.template}`, { method: health.method, signal: stopped ? AbortSignal.any([stopped, limit]) : limit });
    const body = (await res.json()) as { ok?: boolean; data?: { pid?: number } } | null;
    return body?.ok === true && body.data?.pid === api.pid ? "answers" : "gone";
  } catch (error) {
    if (!alive(api.pid)) return "gone";
    // A port that nothing listens on refuses at once, so running out of time means that something took the call.
    if (limit.aborted) return "silent";
    // `fetch` fails with a TypeError when there is no connection or it is cut. An answer that isn't JSON fails otherwise.
    return error instanceof TypeError && api.host !== true ? "quitting" : "gone";
  }
}

const running = (api: ApiInfo): Error => new Error(`revdoc is already running for this home (process ${api.pid}, port ${api.port}).`);
const notAnswering = (): Error => new Error("Another revdoc process has this home and isn't answering. Quit it, then try again.");

/**
 * Throws when the server that `api.json` names still runs, with the error `takeHostLock` gives for that server. It
 * asks once and doesn't wait. A start asks this once more after it has marked the home, with the lock held: an app
 * older than the host split may have read the marker before that and come up since.
 */
export async function refuseRunningServer(home: string, stopped?: AbortSignal): Promise<void> {
  const api = readApi(home);
  // A file that names this process was left by a server that has closed here, or by a process that had this ID before.
  if (api === null || api.pid === process.pid) return;
  const state = await ask(api, stopped);
  if (state === "answers") throw running(api);
  // Stopping ends the question as well, and that must not read as a server that doesn't answer.
  stopped?.throwIfAborted();
  if (state === "silent") throw notAnswering();
}

/**
 * Null when another connection has the lock. The lock is an open transaction and not a pid file, because the operating
 * system ends it when the process dies, however it dies.
 *
 * On macOS and Linux a process loses its locks on a file when it closes any other descriptor of that file. So nothing
 * in the server may open the lock file with `fs`, which is why the file stays empty and the holder is named from
 * `api.json`.
 */
function tryLock(home: string): HostLock | null {
  // SQLite waits for a busy file inside the call, which would hold up the event loop. `takeHostLock` waits instead.
  const db = new DatabaseSync(join(home, HOST_LOCK_FILE), { timeout: 0 });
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

/**
 * Takes the home for this process, or throws an Error naming the server that has it. A holder of the lock that doesn't
 * answer, and a server that is silent while its process lives, are waited for, and the Error then says that a process
 * has the home and isn't answering. An older app that is quitting is waited for as well, for a shorter time, and then
 * the home is taken. When `stopped` aborts, the wait ends and the signal's reason is thrown, with the
 * home left free.
 */
export async function takeHostLock(home: string, waitMs = LOCK_WAIT_MS, stopped?: AbortSignal): Promise<HostLock> {
  const deadline = performance.now() + waitMs;
  /** When an older app that is quitting has had its time. Null until one is seen. */
  let quitBy: number | null = null;
  for (;;) {
    stopped?.throwIfAborted();
    const lock = tryLock(home);
    const api = readApi(home);
    // A file that names this process, in a home whose lock is free, was left by a server that has closed here or by a
    // process that had this ID before.
    const named = api !== null && (lock === null || api.pid !== process.pid) ? api : null;
    try {
      // A free lock doesn't show that the home is free. An app older than the host split takes no lock, and a host
      // loses its lock if anything in its process opens and closes the file. A host that is closing refuses
      // `/health` before it lets go, so a server that answers here is still at work on the home, whatever its file
      // says. One that is still starting can't be seen.
      const state = named === null ? "gone" : await ask(named, stopped);
      if (named !== null && state === "answers") throw running(named);
      // The stop may have come while that server was asked. A start that was stopped keeps nothing, and the end of the
      // question must not read as a server that doesn't answer.
      stopped?.throwIfAborted();
      // It gets this long from when it was first seen, whatever is left of the wait. One that was silent for most of the
      // wait and then quits is still at work when the wait ends, and the start gives up.
      if (state === "quitting") quitBy ??= performance.now() + OLDER_QUIT_MS;
      const quit = state === "quitting" && quitBy !== null && performance.now() >= quitBy;
      if (lock !== null && (state === "gone" || quit)) return lock;
    } catch (error) {
      lock?.release();
      throw error;
    }
    // A server that is silent while its process lives may be an older app that is busy, with its database open. It is
    // waited for like a holder of the lock, and the lock isn't kept meanwhile, since this process doesn't have the home.
    lock?.release();
    // A holder that doesn't answer is starting or closing. A closing host refuses `/health` before it lets go, and a
    // client that finds no healthy server launches a new host into that gap, so the new host waits for the old one.
    const left = deadline - performance.now();
    if (left <= 0) throw notAnswering();
    await new Promise((r) => setTimeout(r, Math.min(RETRY_MS, left)));
  }
}
