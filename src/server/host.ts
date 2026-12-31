import { writeSync } from "node:fs";
import { updatesOff } from "../core/appUpdate";
import { configureLaunch } from "./appData";
import { hostIdleMs } from "./hostIdle";
import { HOST_CLOSE_MS } from "./hostTimes";
import { startServer, type RunningServer } from "./index";

/**
 * The host: the review server as its own background process, which outlives the window and the command that started
 * it. docs/v2/architecture.md says how the desktop and the CLI find it, and when it stops.
 */

// The desktop and an installed CLI start the host with the app's own executable run as Node. An Electron app the host
// starts must not inherit that, or it would come up as plain Node too.
delete process.env.ELECTRON_RUN_AS_NODE;

/**
 * Ends the process with one plain line. The line is written straight to the descriptor, because a write through
 * `process.stderr` to a pipe can still be queued when the process exits.
 */
function fail(error: unknown): never {
  try {
    writeSync(2, `${error instanceof Error ? error.message : String(error)}\n`);
  } catch {
    // Nobody is reading. The exit code still says it failed.
  }
  process.exit(1);
}

/** Aborted by the first stop, which a start that is still under way then ends on. */
const stopped = new AbortController();

/** A signal, the shutdown route and idle exit all end here, and the first one closes the server. */
function stop(): void {
  if (stopped.signal.aborted) return;
  stopped.abort();
  // A close that hangs would keep the home from the next host for ever. This timer also keeps the process alive, so
  // a close that never settles can't end it quietly with a 0.
  setTimeout(() => fail("revdoc didn't close in time, so it was stopped."), HOST_CLOSE_MS);
  // A signal can come while the server is still starting. The start then gives up where it can, which is settled
  // below, and a server that came up all the same is closed here. A start that fails is reported below.
  void started.then(
    (server) => server.close().then(() => process.exit(0), fail),
    () => {},
  );
}

async function start(): Promise<RunningServer> {
  const candidate = configureLaunch() === "rc";
  return startServer({
    sharedCase: candidate && !!process.env.REVDOC_RC_CASE,
    advisory: candidate ? (await import("../server/advisory.mjs")).createAdvisory : undefined,
    // Settings shows the host's answer now, so it is the one the desktop used to give.
    updates: updatesOff("Automatic updates are off for revdoc v2."),
    host: { idleMs: hostIdleMs(), stop, signal: stopped.signal },
  });
}

const started = start();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);

try {
  const server = await started;
  // For a developer who runs the host by hand. The address carries the UI token, which must never reach disk, and what
  // isn't a terminal may be a log. A host that is already stopping isn't running at any address.
  if (process.stdout.isTTY && !stopped.signal.aborted) process.stdout.write(`revdoc is running at ${server.url}\n`);
} catch (error) {
  // The start gave up because it was asked to stop, which is what the stop wanted.
  if (stopped.signal.aborted && error === stopped.signal.reason) process.exit(0);
  fail(error);
}
