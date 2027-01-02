import { execFileSync } from "node:child_process";
import { readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { local } from "../src/core/http/local";
import { apiFile, dbFile } from "../src/server/appData";
import { takeHostLock } from "../src/server/hostLock";
import { disposeTemps, tempDir } from "./helpers";
import { buildHost, ended, endHosts, found, healthOf, named, printed, root, signed, startHost, type Host } from "./hostHarness";

/**
 * An app from before the host split, on a home that the host of this checkout serves or has served. Such an app takes
 * no lock and asks no server. It opens the database, runs its start-up recovery, and replaces `api.json` and the
 * signing key. Its code can't be changed any more, so it is run here as it was: the server of that commit, built from
 * the repository's history and started as a real process, beside the real host.
 */

/** The last commit whose server runs inside the app's window. */
const OLDER = "7f95e062abbe315ffea7bf914fbb05c3915dd053";

/**
 * Null when the clone holds the older commit, and otherwise why these tests can't run. A clone made with a depth has
 * only its newest commits. Anything else that goes wrong here fails the file, so that nothing but a missing commit can
 * skip these tests.
 */
function olderMissing(): string | null {
  // A checkout that isn't a clone, or a git that can't be run, is a failure and not a reason to skip.
  execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "pipe" });
  try {
    execFileSync("git", ["cat-file", "-e", `${OLDER}^{commit}`], { cwd: root, stdio: "pipe" });
    return null;
  } catch (error) {
    // Git ran and said no. A git that didn't run to its end has no exit code.
    if (typeof (error as { status?: unknown }).status !== "number") throw error;
    return `Skipped: the tests of an app from before the host split need commit ${OLDER.slice(0, 8)}, which this clone doesn't have. Fetch the whole history (git fetch --unshallow) to run them.`;
  }
}

const missing = olderMissing();
// A skipped test is listed without a reason, and a run of many files doesn't list it at all.
if (missing !== null) console.warn(missing);

/** What the older app says of a home whose marker doesn't read exactly `private`. */
const REFUSAL = "This revdoc home belongs to a different runtime. Use a separate REVIEW_HOME.";
const NOT_ANSWERING = "Another revdoc process has this home and isn't answering. Quit it, then try again.";
/** What the older app says of a database that a later build has brought up to date. */
const NEWER_DATA = /review\.db was written by a newer revdoc\. Its data is at version \d+, and this build reads up to version 19\./;

const marker = (home: string): string => readFileSync(join(home, "runtime-mode"), "utf8");

afterEach(endHosts);
afterAll(disposeTemps);

describe.skipIf(missing !== null)("an app from before the host split", () => {
  /** Where the older server is built, once for the file. */
  let olderApp = "";
  beforeAll(() => {
    buildHost();
    olderApp = tempDir("review-older-app-");
    // Only what the server's build reads, which is a few megabytes. The archive has binary files in it.
    const archive = execFileSync("git", ["archive", "--format=tar", OLDER, "package.json", "src", "scripts/build.mjs", "bin"], { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    // Without a file named, the tar that Windows ships reads from a tape drive.
    execFileSync("tar", ["-x", "-f", "-", "-C", olderApp], { input: archive, stdio: ["pipe", "pipe", "pipe"] });
    // The build and the built server load their dependencies from beside them. Windows takes a link to a folder from
    // any account only as a junction.
    symlinkSync(join(root, "node_modules"), join(olderApp, "node_modules"), "junction");
    execFileSync(process.execPath, [join(olderApp, "scripts", "build.mjs"), "server"], { cwd: olderApp, stdio: "pipe" });
  }, 120_000);
  afterAll(() => {
    // The link goes first and by itself, so that removing the folder can't reach into this checkout's dependencies.
    if (olderApp !== "") unlinkSync(join(olderApp, "node_modules"));
  });

  /** Starts the older server on `home`. It prints the same line as a host once it is up. */
  const startOlder = (home: string): Host => startHost(home, { entry: join(olderApp, "dist", "server", "headless.js") });

  /** The older server, up and answering as its own process. */
  async function olderUp(home: string): Promise<{ readonly older: Host; readonly port: number }> {
    const older = startOlder(home);
    const { port } = await printed(older);
    expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: older.child.pid } });
    return { older, port };
  }

  /** The older server tried the home and gave up with its own message. */
  async function olderRefused(home: string): Promise<void> {
    const older = startOlder(home);
    expect(await ended(older)).toBe(1);
    expect(older.stderr).toContain(REFUSAL);
    expect(older.stdout).toBe("");
  }

  /**
   * The home is free, and the older server still gives up: the host brought the database up to date, and the older
   * server reads none of what was added. It says so and writes nothing over the host's files.
   */
  async function olderOutdated(home: string): Promise<void> {
    const files = [apiFile(home), join(home, "authoring.key"), join(home, "runtime-mode")];
    const before = files.map((file) => readFileSync(file));
    // What the host left is at this build's version, with the client that version 23 gave each receipt and send.
    const data = new DatabaseSync(dbFile(home), { readOnly: true });
    try {
      expect(data.prepare("PRAGMA user_version").get()).toEqual({ user_version: 24 });
      const named = (table: string) => data.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((column) => column.name);
      expect([named("request_operation"), named("accepted_send"), named("reading_position")]).toEqual([
        expect.arrayContaining(["client"]), expect.arrayContaining(["client"]), expect.arrayContaining(["client_order"]),
      ]);
    } finally {
      data.close();
    }
    const older = startOlder(home);
    expect(await ended(older)).toBe(1);
    expect(older.stderr).toMatch(NEWER_DATA);
    expect(older.stdout).toBe("");
    expect(files.map((file) => readFileSync(file))).toEqual(before);
  }

  /** Stops a host through the signed route, which is the clean stop that Windows has too. */
  async function stop(host: Host): Promise<void> {
    const api = await found(host);
    expect(await signed(host.home, api.port, local.shutdown(named(api)))).toEqual({ ok: true, data: { stopping: true } });
    expect(await ended(host)).toBe(0);
  }

  it("is refused a home that a host serves, and changes nothing there", async () => {
    const home = tempDir("review-host-");
    const host = startHost(home);
    const api = await found(host);
    const files = [apiFile(home), join(home, "authoring.key")];
    const before = files.map((file) => readFileSync(file));

    await olderRefused(home);

    // An older server that got in would have written its own address and a new signing key over the host's.
    expect(files.map((file) => readFileSync(file))).toEqual(before);
    expect(await healthOf(api.port)).toMatchObject({ ok: true, data: { pid: host.child.pid } });
  }, 60_000);

  it("can't read a home whose host has stopped cleanly, because the host brought its data up to date", async () => {
    const home = tempDir("review-host-");
    await stop(startHost(home));
    expect(marker(home)).toBe("private");
    await olderOutdated(home);
  }, 60_000);

  it("is refused a home whose host was killed, and once a host has stopped cleanly there it is refused only for the newer data", async () => {
    const home = tempDir("review-host-");
    const killed = startHost(home);
    await found(killed);
    killed.child.kill("SIGKILL");
    await ended(killed);
    // Whatever the killed host had started may still be at work in the home.
    await olderRefused(home);

    await stop(startHost(home));
    await olderOutdated(home);
  }, 60_000);

  it("keeps its home when a host starts beside it, which gives up and names it", async () => {
    const home = tempDir("review-host-");
    const { older, port } = await olderUp(home);

    const host = startHost(home);
    expect(await ended(host)).toBe(1);
    expect(host.stderr).toBe(`revdoc is already running for this home (process ${older.child.pid}, port ${port}).\n`);
    expect(host.stdout).toBe("");

    // The host wrote nothing: the marker is the older app's own, and its server goes on.
    expect(marker(home)).toBe("private");
    expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: older.child.pid } });
  }, 60_000);

  // Windows has no signal that suspends a process. A host waits many seconds for a server that says nothing, so the
  // start is asked for here as the host asks for it, with no time to wait.
  it.skipIf(process.platform === "win32")("keeps its home while it is suspended and can't answer", async () => {
    const home = tempDir("review-host-");
    const { older, port } = await olderUp(home);
    older.child.kill("SIGSTOP");
    onTestFinished(() => void older.child.kill("SIGCONT"));

    await expect(takeHostLock(home, 0)).rejects.toThrow(NOT_ANSWERING);
    expect(marker(home)).toBe("private");

    older.child.kill("SIGCONT");
    expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: older.child.pid } });

    // Once the older app has gone the home is free. No wait is allowed, so a lock that the refused start had kept
    // would fail this.
    older.child.kill();
    await ended(older);
    (await takeHostLock(home, 0)).release();
  }, 60_000);
});
