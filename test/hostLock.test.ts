import { spawn, type ChildProcess } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { writeApi, type ApiInfo } from "../src/server/appData";
import { takeHostLock, type HostLock } from "../src/server/hostLock";
import { disposeTemps, tempDir } from "./helpers";

const NOT_ANSWERING = "Another revdoc process has this home and isn't answering. Quit it, then try again.";
const runningAt = (pid: number, port: number) => `revdoc is already running for this home (process ${pid}, port ${port}).`;

/**
 * What another process does to a home: `lock` takes it and says so, and `serve` answers `/health` with its own pid, as
 * a server does. Both end when the test process goes, however it goes, since that closes their stdin.
 */
const OTHER_PROCESS = `
import { createServer } from "node:http";
import { takeHostLock } from "./src/server/hostLock";

process.stdin.on("end", () => process.exit(0)).resume();
const [mode, home] = process.argv.slice(2);
if (mode === "lock") {
  await takeHostLock(home, 0);
  console.log("locked");
} else {
  const server = createServer((_req, res) => res.end(JSON.stringify({ ok: true, data: { pid: process.pid } })));
  server.listen(0, "127.0.0.1", () => console.log("port " + server.address().port));
}
`;

let script = "";
beforeAll(async () => {
  script = join(tempDir("review-host-lock-"), "other.mjs");
  await build({
    stdin: { contents: OTHER_PROCESS, resolveDir: join(import.meta.dirname, ".."), sourcefile: "other.ts", loader: "ts" },
    outfile: script,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    logLevel: "error",
  });
});

const locks: HostLock[] = [];
const servers: Server[] = [];
const children: ChildProcess[] = [];

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  await gone;
}

afterEach(async () => {
  for (const lock of locks.splice(0)) lock.release();
  await Promise.all(children.splice(0).map(end));
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});
afterAll(disposeTemps);

/** Starts the other process and answers with the first line it prints. */
function other(...args: string[]): Promise<{ child: ChildProcess; line: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (d) => {
      stdout += String(d);
      const at = stdout.indexOf("\n");
      if (at >= 0) done({ child, line: stdout.slice(0, at).trim() });
    });
    child.stderr!.on("data", (d) => (stderr += String(d)));
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`the other process ended with ${code} before it printed a line: ${stderr}`)));
  });
}

/** A server that answers `/health` as the process `pid`, and nothing else. */
async function healthServer(pid: number): Promise<number> {
  const server = createServer((req, res) => {
    res.statusCode = req.url === "/health" ? 200 : 404;
    res.end(JSON.stringify(req.url === "/health" ? { ok: true, data: { pid } } : { ok: false }));
  });
  servers.push(server);
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => done());
  });
  return (server.address() as AddressInfo).port;
}

/** A port where nothing listens. */
async function deadPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

const api = (port: number, pid: number, host?: true): ApiInfo =>
  ({ port, agentToken: "agent", pid, version: "0.0.0", startedAt: new Date().toISOString(), ...(host ? { host } : {}) });

async function take(home: string, waitMs?: number, stopped?: AbortSignal): Promise<HostLock> {
  const lock = await takeHostLock(home, waitMs, stopped);
  locks.push(lock);
  return lock;
}

/** The message a start is refused with. A start that goes through is kept, so that it is released. */
async function refused(home: string, waitMs?: number): Promise<string> {
  try {
    await take(home, waitMs);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the lock was taken");
}

describe("the lock on a review home", () => {
  it("refuses a second start and names the server that is running", async () => {
    const home = tempDir("review-home-");
    await take(home);
    const port = await healthServer(process.pid);
    writeApi(home, api(port, process.pid, true));
    expect(await refused(home)).toBe(runningAt(process.pid, port));
    // A refused start closes its own connection to the file, which must not loosen the lock that is held.
    expect(await refused(home)).toBe(runningAt(process.pid, port));
  });

  it("is free after a release, and a second release does nothing", async () => {
    const home = tempDir("review-home-");
    const first = await take(home);
    first.release();
    first.release();
    await take(home, 0);
    // The first lock is long gone, so releasing it again must leave the second alone.
    first.release();
    expect(await refused(home, 0)).toBe(NOT_ANSWERING);
  });

  it("is free once the process that held it is killed", async () => {
    const home = tempDir("review-home-");
    const { child, line } = await other("lock", home);
    expect(line).toBe("locked");
    expect(await refused(home, 0)).toBe(NOT_ANSWERING);
    await end(child);
    // Windows may take a moment to drop a dead process's locks.
    await take(home, 5000);
  });

  it("waits for a holder that doesn't answer, and takes the home when it lets go", async () => {
    const home = tempDir("review-home-");
    const first = await take(home);
    writeApi(home, api(await deadPort(), process.pid, true));
    let settled = false;
    const second = take(home);
    void second.then(() => (settled = true), () => (settled = true));
    await new Promise((r) => setTimeout(r, 600));
    expect(settled).toBe(false);
    first.release();
    await second;
    expect(await refused(home, 0)).toBe(NOT_ANSWERING);
  });

  it("gives up on a holder that doesn't answer after the wait it was given", async () => {
    const home = tempDir("review-home-");
    await take(home);
    // The file is left from a host that died, and another process answers on its port now. It must not be named.
    writeApi(home, api(await healthServer(process.pid), process.pid + 1, true));
    const started = performance.now();
    expect(await refused(home, 400)).toBe(NOT_ANSWERING);
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThanOrEqual(400);
    expect(waited).toBeLessThan(5000);
  });

  it("refuses a home where an older app's server is running, and leaves the lock free", async () => {
    const home = tempDir("review-home-");
    const { child, line } = await other("serve");
    const port = Number(line.replace("port ", ""));
    // No `host` field, as an app older than the host split writes it. Such an app takes no lock.
    writeApi(home, api(port, child.pid!));
    expect(await refused(home)).toBe(runningAt(child.pid!, port));
    await end(child);
    // No wait is allowed here, so a lock the refused start had kept would fail this.
    await take(home, 0);
  });

  it("refuses a home where a host that lost its lock is still answering, and leaves the lock free", async () => {
    const home = tempDir("review-home-");
    const { child, line } = await other("serve");
    const port = Number(line.replace("port ", ""));
    // Marked as a host's, and the lock is free all the same. The server answers, so it is still at work on the home.
    writeApi(home, api(port, child.pid!, true));
    expect(await refused(home)).toBe(runningAt(child.pid!, port));
    await end(child);
    // No wait is allowed here, so a lock the refused start had kept would fail this.
    await take(home, 0);
  });

  it("stops waiting for a holder when the start is stopped, with the reason it was stopped for", async () => {
    const home = tempDir("review-home-");
    await take(home);
    const stop = new AbortController();
    const second = take(home, undefined, stop.signal);
    const reason = new Error("the start was stopped");
    stop.abort(reason);
    await expect(second).rejects.toBe(reason);
    // A start that was stopped before it began doesn't try at all.
    await expect(take(tempDir("review-home-"), undefined, stop.signal)).rejects.toBe(reason);
  });

  it("says that the start was stopped, though the time to wait ran out while the holder was being asked", async () => {
    const home = tempDir("review-home-");
    await take(home);
    const stop = new AbortController();
    const reason = new Error("the start was stopped");
    // The holder's server never answers, and by the time the stop comes no time is left to wait.
    const server = createServer(() => setTimeout(() => stop.abort(reason), 60));
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    writeApi(home, api((server.address() as AddressInfo).port, process.pid, true));
    await expect(take(home, 1, stop.signal)).rejects.toBe(reason);
  });

  it("keeps no lock it took while the start was being stopped", async () => {
    const home = tempDir("review-home-");
    const stop = new AbortController();
    const reason = new Error("the start was stopped");
    // The lock is free, and the server the file names is asked whether it still runs. The stop comes while it is
    // asked, and it never answers.
    const server = createServer(() => stop.abort(reason));
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    writeApi(home, api((server.address() as AddressInfo).port, process.pid + 1, true));
    await expect(take(home, undefined, stop.signal)).rejects.toBe(reason);
    await take(home, 0);
  });

  it("passes on an error that isn't a held lock", async () => {
    const home = tempDir("review-home-");
    const file = join(home, "host-lock.db");
    writeFileSync(file, "not a database");
    await expect(take(home)).rejects.toMatchObject({ code: "ERR_SQLITE_ERROR", errcode: 26, message: "file is not a database" });
    // Windows won't remove a file that a connection still has open.
    rmSync(file);
    await take(home, 0);
  });
});
