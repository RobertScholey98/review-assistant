import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { health } from "../src/core/http/agent";
import { local } from "../src/core/http/local";
import type { Failure } from "../src/core/types";
import type { ApiInfo } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { connectHost, connectWith, hostClosing, hostHealth, stopHost, type ConnectWaits, type StartedHost } from "../src/server/hostClient";
import { disposeTemps, tempDir, until } from "./helpers";

/**
 * The host client and the verification scripts' launcher against the real host while it closes, which neither side's
 * own tests could reach: the client's ran against a stand-in, and the host's against no client.
 *
 * The host here is src/server/host.ts, bundled the way scripts/build.mjs bundles it, with one thing replaced. Its
 * runtime is the fake one, whose close takes as long as `HOST_TEST_CLOSE_MS` says. A close waits for the runtime, so
 * that is what makes one slow. The stop, the refusals, the port, the lock and the exit are the host's own.
 */

const root = join(import.meta.dirname, "..");

/** scripts/lib/launch.mjs has no types, so it is loaded by its path. Only what is called here is described. */
let scripts: {
  findHost(home: string): Promise<{ readonly api: { readonly pid: number } } | null>;
  stopHost(home: string): Promise<"none" | "stopped" | "killed">;
};
const START_MS = 20_000;

/** Stands in for src/core/bridge/private.ts inside the bundle. */
const SLOW_RUNTIME = `
import { FakeRuntime } from "./test/fakeRuntime";

export function createPrivateRuntime() {
  const ms = Number(process.env.HOST_TEST_CLOSE_MS ?? 0);
  return { bridge: new FakeRuntime(), close: () => new Promise((done) => setTimeout(done, ms)) };
}
`;

let folder = "";
let script = "";
beforeAll(async () => {
  scripts = (await import(pathToFileURL(join(root, "scripts", "lib", "launch.mjs")).href)) as typeof scripts;
  // Under node_modules, so the bundle finds the packages it leaves out and the checkout's package.json above it, as
  // dist/server/host.js does. Nothing is written to dist.
  mkdirSync(join(root, "node_modules", ".cache"), { recursive: true });
  folder = mkdtempSync(join(root, "node_modules", ".cache", "review-host-closing-"));
  script = join(folder, "host.mjs");
  await build({
    entryPoints: [join(root, "src", "server", "host.ts")],
    outfile: script,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    external: ["../server/advisory.mjs"],
    logLevel: "error",
    plugins: [
      {
        name: "slow-runtime",
        setup(b) {
          b.onResolve({ filter: /\/bridge\/private$/ }, () => ({ path: "slow-runtime", namespace: "test" }));
          b.onLoad({ filter: /^slow-runtime$/, namespace: "test" }, () => ({ contents: SLOW_RUNTIME, resolveDir: root, loader: "ts" }));
        },
      },
    ],
  });
});

type Host = { readonly child: ChildProcess; stderr: string; exit?: number | string };

const hosts: Host[] = [];
afterEach(async () => {
  const started = hosts.splice(0);
  // Each one is killed before any is waited for, so one that won't go can't leave the others running.
  for (const host of started) if (host.exit === undefined) host.child.kill("SIGKILL");
  for (const host of started) await until(() => host.exit !== undefined, "a host to end");
});
afterAll(() => {
  if (folder !== "") rmSync(folder, { recursive: true, force: true });
  disposeTemps();
});

/** An environment that leads to `home` and to no other, with nothing of the session that runs the tests. */
function envFor(home: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(REVIEW_|T3CODE_|ELECTRON_)/.test(name)));
  return { ...env, REVIEW_HOME: home, REVIEW_HOST_IDLE_MS: "0" };
}

/** Starts the host on `home`. Its close takes `closeMs`, or for ever with "never", which the host's own limit then ends. */
function start(home: string, closeMs: number | "never" = 0): Host {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", script], {
    env: { ...envFor(home), HOST_TEST_CLOSE_MS: String(closeMs === "never" ? 600_000 : closeMs) },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  const host: Host = { child, stderr: "" };
  hosts.push(host);
  child.stderr!.setEncoding("utf8").on("data", (text: string) => (host.stderr += text));
  child.once("error", (error) => (host.exit = `no process: ${error.message}`));
  // `close` comes after the last of its output, which `exit` doesn't wait for.
  child.once("close", (code, signal) => (host.exit = code ?? signal ?? "unknown"));
  return host;
}

const isFailure = (found: ApiInfo | Failure): found is Failure => "code" in found;

/** What the client finds on `home` once the host that was started there answers. It never starts one. */
async function found(home: string, host: Host): Promise<ApiInfo> {
  let api: ApiInfo | null = null;
  await until(async () => {
    if (host.exit !== undefined) throw new Error(`the host ended with ${host.exit}: ${host.stderr}`);
    const now = await connectHost({ home, env: envFor(home), start: false });
    if (!isFailure(now) && now.pid === host.child.pid) api = now;
    return api !== null;
  }, "the host to answer", START_MS);
  return api!;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the process has ended. A host this test started stays in the process table, where a signal still reaches
 * it, until Node has collected it. The verification scripts count such a process as gone, and so does this.
 */
function ended(pid: number): boolean {
  if (!alive(pid)) return true;
  if (process.platform === "win32") return false;
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return state.status !== 0 || state.stdout.trim().startsWith("Z");
}

/** Asks the host to stop as the client does, and answers what it said, without waiting for the process. */
async function askToStop(home: string, api: ApiInfo): Promise<unknown> {
  const { method, path, body } = local.shutdown({ pid: api.pid, startedAt: api.startedAt });
  const res = await fetch(`http://127.0.0.1:${api.port}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-review-grant": localSignature(home, path, body) },
    body: JSON.stringify(body),
  });
  return res.json();
}

/**
 * One GET on a connection of its own. `fetch` keeps connections, and the host drops every one it has as its close
 * begins, so a request sent on a kept one in that moment is reset before it is answered.
 */
const onNewConnection = (port: number, path: string) =>
  new Promise<{ status: number | undefined; connection: string | undefined; body: unknown }>((done, reject) => {
    request({ host: "127.0.0.1", port, path, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      res.on("end", () => done({ status: res.statusCode, connection: res.headers.connection, body: JSON.parse(text) }));
    })
      .on("error", reject)
      .end();
  });

/** What another program gets when it asks for the port: null, or why it can't have it. */
const askForPort = (port: number) =>
  new Promise<string | null>((done) => {
    const other = createServer();
    other.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
    other.listen(port, "127.0.0.1", () => other.close(() => done(null)));
  });

/**
 * The step that starts a host, as `connectHost` has it, with the test's host in place of the built one. It notes,
 * each time it is called, whether the process `old` was still there.
 */
function starter(old: number): { readonly start: (home: string) => StartedHost; readonly started: Host[]; readonly stillThere: boolean[] } {
  const started: Host[] = [];
  const stillThere: boolean[] = [];
  return {
    started,
    stillThere,
    start: (home) => {
      stillThere.push(alive(old));
      const host = start(home);
      started.push(host);
      return { exited: () => host.exit !== undefined };
    },
  };
}

const connect = (home: string, begin: (home: string) => StartedHost, waits: Partial<ConnectWaits> = {}) => connectWith(begin, { home, env: envFor(home) }, waits);

it("refuses with 503 and unavailable while it closes, and keeps its port and its process until the close is over", async () => {
  const home = tempDir("review-host-closing-");
  const first = start(home, 1500);
  const api = await found(home, first);

  expect(await askToStop(home, api)).toEqual({ ok: true, data: { stopping: true } });
  // The refusal names no pid, so nothing in it says which home's host is closing.
  expect(await onNewConnection(api.port, health().path)).toEqual({
    status: 503,
    connection: "close",
    body: { ok: false, error: { code: "unavailable", message: "revdoc is closing." } },
  });
  // A closing host is no server to use, so the client's look at its health answers null, and a caller that only looks
  // is told at once that no host runs. The client tells it from a host that has gone by the process, which is there.
  expect(await hostHealth(api)).toBeNull();
  expect(await hostClosing(api)).toBe(true);
  expect(await connectHost({ home, env: envFor(home), start: false })).toEqual({ code: "not_found", message: "revdoc's host isn't running." });
  expect(alive(api.pid)).toBe(true);
  expect(await askForPort(api.port)).toBe("EADDRINUSE");

  await until(() => first.exit !== undefined, "the host to end", START_MS);
  expect(first.exit).toBe(0);
  expect(await askForPort(api.port)).toBeNull();
}, 60_000);

it("gives a caller that arrives during a close the host that replaces it, within the caller's own start limit", async () => {
  const home = tempDir("review-host-closing-");
  const closeMs = 5000;
  const first = start(home, closeMs);
  const api = await found(home, first);
  expect(await askToStop(home, api)).toEqual({ ok: true, data: { stopping: true } });
  const asked = Date.now();

  // The start limit is shorter than what is left of the close, and long enough for a host to start on a free home. A
  // host started at once would still be waiting for the home's lock when the caller gave up. So the caller gets a host
  // only if it waits for the old process before it starts one, and counts its limit from then.
  const next = starter(api.pid);
  const startMs = 4000;
  const result = await connect(home, next.start, { startMs });
  expect(Date.now() - asked).toBeGreaterThan(closeMs - 1500);
  expect(next.started).toHaveLength(1);
  expect({ result: isFailure(result) ? result.message : "a host", startedBesideTheOld: next.stillThere }).toEqual({ result: "a host", startedBesideTheOld: [false] });
}, 60_000);

it("counts a host that takes the whole of its close limit as stopped, with the wait a stop has by default", async () => {
  const home = tempDir("review-host-closing-");
  // A close that never ends, which the host's own limit ends with exit code 1.
  const first = start(home, "never");
  const api = await found(home, first);

  // A wait shorter than the limit would answer that the host didn't stop, some seconds before it goes.
  const result = await stopHost(home, api);
  expect(result.ok ? "stopped" : result.error.message).toBe("stopped");
  await until(() => first.exit !== undefined, "the host to end");
  expect(first.exit).toBe(1);
}, 90_000);

it("counts a host as stopped for both of two stops made at once, and for neither before its process has gone", async () => {
  const home = tempDir("review-host-closing-");
  const first = start(home, 1500);
  const api = await found(home, first);
  const stop = async () => {
    const result = await stopHost(home, api);
    return { result: result.ok ? "stopped" : result.error.message, gone: !alive(api.pid) };
  };

  // One stop is accepted. The other finds the host closing, or is refused with `revdoc is closing.`, or loses its
  // connection as the close begins, and which of the three it is depends on timing that this test does not set.
  // test/hostClient.test.ts sets each against the stand-in. Whichever it is here, the host is doing what was asked.
  const began = Date.now();
  expect(await Promise.all([stop(), stop()])).toEqual([
    { result: "stopped", gone: true },
    { result: "stopped", gone: true },
  ]);
  expect(Date.now() - began).toBeGreaterThan(1000);

  // A stop made once the close is over finds no process, and that is a stop too.
  expect((await stopHost(home, api)).ok).toBe(true);
  await until(() => first.exit !== undefined, "the host to end");
  expect(first.exit).toBe(0);
}, 60_000);

it("is waited for by the verification scripts' stop, which answers stopped once its process has gone", async () => {
  const home = tempDir("review-host-closing-");
  const host = start(home, 1500);
  const api = await found(home, host);
  expect(await askToStop(home, api)).toEqual({ ok: true, data: { stopping: true } });

  // The host is closing, so no healthy server is found, and its process still holds the home.
  expect(await scripts.findHost(home)).toBeNull();
  expect(await scripts.stopHost(home)).toBe("stopped");
  // The script goes by the process, which has ended before this one has been told so.
  await until(() => host.exit !== undefined, "the host to end");
  expect(host.exit).toBe(0);
  expect(await scripts.stopHost(home)).toBe("none");
}, 60_000);

it("has gone by the time the verification scripts' stop answers, though its close is quick and its port goes first", async () => {
  // A host with nothing to close lets go of its port some milliseconds before its process ends. A script that took
  // the silent port for no host would remove the home's folder, or start a host there, under that process.
  for (let round = 0; round < 5; round++) {
    const home = tempDir("review-host-closing-");
    const host = start(home);
    const api = await found(home, host);
    expect(await askToStop(home, api)).toEqual({ ok: true, data: { stopping: true } });

    const answer = await scripts.stopHost(home);
    expect({ answer, ended: ended(api.pid) }).toEqual({ answer: expect.stringMatching(/^(stopped|none)$/), ended: true });
  }
}, 60_000);

it("is stopped by the verification scripts' stop within the wait it has, though its close takes the whole limit", async () => {
  const home = tempDir("review-host-closing-");
  const host = start(home, "never");
  await found(home, host);

  const began = Date.now();
  // "killed" would mean the wait was shorter than a close may take.
  expect(await scripts.stopHost(home)).toBe("stopped");
  expect(Date.now() - began).toBeGreaterThan(10_000);
  await until(() => host.exit !== undefined, "the host to end");
  expect(host.exit).toBe(1);
}, 90_000);
