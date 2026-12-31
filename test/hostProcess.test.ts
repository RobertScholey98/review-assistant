import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished } from "vitest";
import { HOST_LOCK_FILE } from "../src/core/hostLockFile";
import { health } from "../src/core/http/agent";
import { local, type HostIdentity } from "../src/core/http/local";
import type { RequestFor } from "../src/core/http/route";
import type { Result } from "../src/core/types";
import { apiFile, checkReviewHome, logFile, readApi, writeApi, type ApiInfo } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { disposeTemps, makeReviewedRepo, tempDir, until } from "./helpers";

/**
 * The host as it really runs: the built entry, started as its own process on a home of its own. No agent session is
 * started, so the private runtime is never needed.
 */

const root = join(import.meta.dirname, "..");
const START_MS = 20_000;

/** Builds the host with the build script's own target and answers the build ID it wrote. */
function build(): string {
  execFileSync(process.execPath, [join(root, "scripts", "build.mjs"), "server"], { cwd: root, stdio: "pipe" });
  return readFileSync(join(root, "dist", "build-id"), "utf8");
}

// Twice in a row, because the ID rightly changes when the sources do.
const builds: string[] = [];
beforeAll(() => {
  builds.push(build(), build());
}, 120_000);

type Host = {
  readonly home: string;
  readonly child: ChildProcess;
  stdout: string;
  stderr: string;
  /** The exit code, or the name of the signal that ended it. Undefined while it runs. */
  exit?: number | string;
};

const hosts: Host[] = [];
afterEach(async () => {
  const started = hosts.splice(0);
  // Each one is killed before any is waited for, so one that won't go can't leave the others running.
  for (const host of started) if (host.exit === undefined) host.child.kill("SIGKILL");
  for (const host of started) await until(() => host.exit !== undefined, "a host to end");
});
afterAll(disposeTemps);

/**
 * Starts a host on `home`. `launched` starts it as `launch()` in the CLI does: detached, stdout sent nowhere and
 * stderr appended to the home's `server.log`.
 */
function start(home: string, options: { readonly env?: Record<string, string>; readonly launched?: boolean } = {}): Host {
  // A host outlives the thread that started it, and here it must run as plain Node whatever started the tests.
  const { ELECTRON_RUN_AS_NODE: _, T3CODE_THREAD_ID: __, ...env } = process.env;
  const log = options.launched ? openSync(logFile(home), "a") : null;
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "dist", "server", "host.js")], {
    env: { ...env, REVIEW_HOME: home, ...options.env },
    stdio: log === null ? ["ignore", "pipe", "pipe"] : ["ignore", "ignore", log],
    detached: log !== null,
    windowsHide: true,
  });
  if (log !== null) closeSync(log);
  const host: Host = { home, child, stdout: "", stderr: "" };
  hosts.push(host);
  child.stdout?.setEncoding("utf8").on("data", (text: string) => (host.stdout += text));
  child.stderr?.setEncoding("utf8").on("data", (text: string) => (host.stderr += text));
  child.once("error", (error) => (host.exit = `no process: ${error.message}`));
  // `close` comes after the last of its output, which `exit` doesn't wait for.
  child.once("close", (code, signal) => (host.exit = code ?? signal ?? "unknown"));
  return host;
}

async function ended(host: Host): Promise<number | string | undefined> {
  await until(() => host.exit !== undefined, "the host to end", START_MS);
  return host.exit;
}

const stillRunning = (host: Host): true => {
  if (host.exit !== undefined) throw new Error(`the host ended with ${host.exit}: ${host.stderr}`);
  return true;
};

/** The address a host prints once it is up. */
async function printed(host: Host): Promise<{ readonly port: number; readonly uiToken: string }> {
  await until(() => stillRunning(host) && host.stdout.includes("\n"), "the host to print its address", START_MS);
  const line = /^revdoc is running at http:\/\/127\.0\.0\.1:(\d+)\/#ui=(\S+)\n$/.exec(host.stdout);
  if (line === null) throw new Error(`the host printed ${JSON.stringify(host.stdout)}`);
  return { port: Number(line[1]), uiToken: line[2]! };
}

async function healthOf(port: number): Promise<Result<{ pid: number; build?: string }>> {
  const res = await fetch(`http://127.0.0.1:${port}${health.template}`, { method: health.method, signal: AbortSignal.timeout(5000) });
  return (await res.json()) as Result<{ pid: number; build?: string }>;
}

/** What a client finds: the home's `api.json`, once it names this host and the host answers with the same pid. */
async function found(host: Host): Promise<ApiInfo> {
  const deadline = Date.now() + START_MS;
  for (;;) {
    stillRunning(host);
    const api = readApi(host.home);
    if (api !== null && api.pid === host.child.pid) {
      const answer = await healthOf(api.port).catch(() => null);
      if (answer?.ok === true && answer.data.pid === api.pid) return api;
    }
    if (Date.now() > deadline) throw new Error("timed out waiting for the host to answer");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A local route, called as the CLI and the desktop call it: signed with the home's key, with no token. */
async function signed<T>(home: string, port: number, request: RequestFor<"local", T>): Promise<Result<T>> {
  const res = await fetch(`http://127.0.0.1:${port}${request.path}`, {
    method: request.method,
    headers: { "content-type": "application/json", "x-review-grant": localSignature(home, request.path, request.body) },
    body: JSON.stringify(request.body),
  });
  return (await res.json()) as Result<T>;
}

/** How a signed call says which host it means: by the process ID and start time in the `api.json` it read. */
const named = ({ pid, startedAt }: ApiInfo): HostIdentity => ({ pid, startedAt });

/** The files under the home that hold `text` anywhere in their bytes. */
function filesHolding(home: string, text: string): string[] {
  return readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      try {
        return readFileSync(file).includes(text);
      } catch (error) {
        // A temp file or a journal can go between the listing and the read, and a file that is gone holds nothing.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    });
}

it("writes the same build ID for a second build of the same sources", () => {
  expect(builds[0]).toMatch(/^[0-9a-f]{16}\n$/);
  expect(builds[1]).toBe(builds[0]);
});

it("says where it is in api.json, on /health and on stdout", async () => {
  const home = tempDir("review-host-");
  const host = start(home);
  const { port, uiToken } = await printed(host);

  const api = readApi(home);
  expect(api).toMatchObject({ host: true, pid: host.child.pid, port, build: expect.stringMatching(/^[0-9a-f]{16}$/) });
  expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: host.child.pid, build: api?.build } });
  expect(filesHolding(home, uiToken)).toEqual([]);
});

it("refuses a second host on the same home and leaves the first as it was", async () => {
  const home = tempDir("review-host-");
  const first = start(home);
  const { port } = await printed(first);
  const api = readApi(home);

  const second = start(home);
  expect(await ended(second)).toBe(1);
  expect(second.stderr).toBe(`revdoc is already running for this home (process ${first.child.pid}, port ${port}).\n`);
  expect(second.stdout).toBe("");

  expect(readApi(home)).toEqual(api);
  expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: first.child.pid } });
});

it("leaves one host running when two start at the same moment on a new home, and the other names it", async () => {
  const home = tempDir("review-host-");
  const pair = [start(home), start(home)];
  await until(() => pair.some((host) => host.exit !== undefined), "one of the two to give up", START_MS);
  const loser = pair.find((host) => host.exit !== undefined)!;
  const winner = pair.find((host) => host !== loser)!;
  const { port } = await printed(winner);

  expect(loser.exit).toBe(1);
  expect(loser.stderr).toBe(`revdoc is already running for this home (process ${winner.child.pid}, port ${port}).\n`);
  expect(loser.stdout).toBe("");
  expect(readApi(home)).toMatchObject({ host: true, pid: winner.child.pid, port });
  expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: winner.child.pid } });
  expect(stillRunning(winner)).toBe(true);
}, 60_000);

// This is the stop that also works on Windows, where a signal ends a process at once.
it("stops when a signed request asks it to, and the next host takes the same port", async () => {
  const home = tempDir("review-host-");
  const first = start(home);
  const { port } = await printed(first);

  expect(await signed(home, port, local.shutdown(named(await found(first))))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(first)).toBe(0);

  const second = start(home);
  expect((await printed(second)).port).toBe(port);
  expect(readApi(home)).toMatchObject({ host: true, pid: second.child.pid, port });
}, 60_000);

// A caller reads `api.json`, asks `/health` and then sends its stop. The host it read about can end in between and the
// next one take its port, and the home's key signs a call to either.
it("refuses a forced stop meant for the host that had its port before, and goes on running", async () => {
  const home = tempDir("review-host-");
  const first = start(home);
  const earlier = await found(first);
  expect(await signed(home, earlier.port, local.shutdown(named(earlier)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(first)).toBe(0);

  const second = start(home);
  const later = await found(second);
  expect(later.port).toBe(earlier.port);
  expect(named(later)).not.toEqual(named(earlier));

  expect(await signed(home, later.port, local.shutdown({ ...named(earlier), force: true }))).toEqual({
    ok: false,
    error: { code: "not_found", message: "That host is no longer running here." },
  });
  // A host that had taken the stop would answer from then on that it is closing.
  expect(await healthOf(later.port)).toMatchObject({ ok: true, data: { pid: second.child.pid } });
  expect(readApi(home)).toEqual(later);
  expect(stillRunning(second)).toBe(true);

  expect(await signed(home, later.port, local.shutdown(named(later)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(second)).toBe(0);
}, 60_000);

it.skipIf(process.platform === "win32")("closes and exits 0 on SIGTERM", async () => {
  const host = start(tempDir("review-host-"));
  await printed(host);
  host.child.kill("SIGTERM");
  expect(await ended(host)).toBe(0);
});

it.skipIf(process.platform === "win32")("gives up without a word on SIGTERM while it waits for the home, and exits 0", async () => {
  const home = tempDir("review-host-");
  // The home has been used, and its lock is held here for as long as the host lives, as a server that is closing holds it.
  checkReviewHome(home, true);
  const holder = new DatabaseSync(join(home, HOST_LOCK_FILE), { timeout: 0 });
  onTestFinished(() => {
    if (holder.isOpen) holder.close();
  });
  holder.exec("BEGIN EXCLUSIVE");
  // A host that finds the home taken asks the server the file names whether it still runs. Being asked tells the test
  // that the host is waiting, and a host listens for signals before it can ask. The answer is some other process's,
  // so the host goes on waiting.
  let asked = 0;
  const named = createServer((_req, res) => {
    asked += 1;
    res.end(JSON.stringify({ ok: true, data: { pid: 0 } }));
  });
  onTestFinished(() => {
    named.close();
    named.closeAllConnections();
  });
  await new Promise<void>((done) => named.listen(0, "127.0.0.1", () => done()));
  const api: ApiInfo = { port: (named.address() as AddressInfo).port, agentToken: "agent", pid: process.pid, version: "0.0.0", startedAt: new Date().toISOString(), host: true };
  writeApi(home, api);

  const host = start(home);
  await until(() => stillRunning(host) && asked > 0, "the host to wait for the home", START_MS);
  host.child.kill("SIGTERM");
  // A host that went on waiting would give up with an error many seconds later.
  expect(await ended(host)).toBe(0);
  expect(host.stdout).toBe("");
  expect(host.stderr).toBe("");
  // It wrote no file of its own, so the one that was there still stands.
  expect(readApi(home)).toEqual(api);

  holder.exec("ROLLBACK");
  holder.close();
  const next = new DatabaseSync(join(home, HOST_LOCK_FILE), { timeout: 0 });
  try {
    next.exec("BEGIN EXCLUSIVE");
  } finally {
    next.close();
  }
});

// The app's own executable runs the host as Node by this variable. An Electron program that inherited it, such as VS Code
// or an app under review, would come up as plain Node too.
it.skipIf(process.platform === "win32")("hands nothing it starts the variable that made it run as Node", async () => {
  const home = tempDir("review-host-");
  const bin = tempDir("review-host-bin-");
  const seen = join(bin, "seen");
  mkdirSync(join(bin, "path"));
  // A git that first writes down whether it was given the variable, and then is the real one.
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "path", "git"), `#!/bin/sh\necho "\${ELECTRON_RUN_AS_NODE-none}" >> "${seen}"\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, "path", "git"), 0o755);
  const host = start(home, { env: { ELECTRON_RUN_AS_NODE: "1", PATH: `${join(bin, "path")}${delimiter}${process.env.PATH}` } });
  const { port, agentToken } = await found(host);
  const { root: repo } = makeReviewedRepo();
  const listed = await fetch(`http://127.0.0.1:${port}/v1/agent/reviews?path=${encodeURIComponent(repo)}`, { headers: { authorization: `Bearer ${agentToken}` } });
  expect(await listed.json()).toMatchObject({ ok: true });
  expect(new Set(readFileSync(seen, "utf8").trim().split("\n"))).toEqual(new Set(["none"]));
});

it("starts on a home whose last host was killed", async () => {
  const home = tempDir("review-host-");
  const killed = start(home);
  await printed(killed);
  killed.child.kill("SIGKILL");
  await ended(killed);
  // Nothing closed, so the file still names the host that is gone.
  expect(readApi(home)).toMatchObject({ pid: killed.child.pid });

  const next = start(home);
  const { port } = await printed(next);
  expect(readApi(home)).toMatchObject({ host: true, pid: next.child.pid, port });
  expect(await healthOf(port)).toMatchObject({ ok: true, data: { pid: next.child.pid } });
}, 60_000);

it("exits 0 by itself once it has been idle for REVIEW_HOST_IDLE_MS", async () => {
  const host = start(tempDir("review-host-"), { env: { REVIEW_HOST_IDLE_MS: "300" } });
  await printed(host);
  expect(await ended(host)).toBe(0);
});

it("keeps the UI token off disk when it is started as the CLI starts it", async () => {
  const home = tempDir("review-host-");
  const host = start(home, { launched: true });
  const api = await found(host);

  const attached = await signed(home, api.port, local.attach(named(api)));
  if (!attached.ok) throw new Error(`attach: ${attached.error.message}`);
  const { uiToken } = attached.data;
  expect(attached.data.url).toBe(`http://127.0.0.1:${api.port}/#ui=${uiToken}`);

  // The agent token is meant to be on disk, so finding it shows that the search reads what the host wrote.
  expect(filesHolding(home, api.agentToken)).toEqual([apiFile(home)]);
  expect(filesHolding(home, uiToken)).toEqual([]);

  // A close writes too, to the log and the database.
  expect(await signed(home, api.port, local.shutdown(named(api)))).toEqual({ ok: true, data: { stopping: true } });
  expect(await ended(host)).toBe(0);
  expect(filesHolding(home, uiToken)).toEqual([]);
}, 60_000);
