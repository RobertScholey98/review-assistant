import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Failure } from "../src/core/types";
import { logFile, writeApi, type ApiInfo } from "../src/server/appData";
import { attachHost, connectHost, connectWith, hostHealth, STOP_TIMEOUT_MS, stopHost, type ConnectOptions, type ConnectWaits, type StartedHost } from "../src/server/hostClient";
import { CLOSE_LIMIT_MS } from "../src/server/index";
import { BUSY_MESSAGE, closeFakes, fakeHome, GONE_MESSAGE, startFakeHost, type FakeHost, type FakeHostOptions, type FakeRequest } from "./hostClientFake";

/**
 * The host client against a fake host. No test here may start a real host or open the real desktop app, so the start
 * path is reached only through `connectWith` with a starter of the test's own, and `openDesktop` is never called.
 */

/** Long enough that a host which does come up is found on a slow machine. A test that waits a limit out passes a shorter one. */
const WAITS: ConnectWaits = { startMs: 5000, exitGraceMs: 200, pollMs: 10 };

const NOT_RUNNING: Failure = { code: "not_found", message: "revdoc's host isn't running." };
const OLDER_APP: Failure = { code: "unavailable", message: "An older revdoc app is serving this home from its own window. Quit that app, then try again." };

const lockOf = (home: string): string => join(home, "start.lock");

/**
 * What a start lock held by a starter that is still running says. The test's own pid stands for that starter's: all
 * the client can tell about a lock's owner is whether its process is alive, and this one is.
 */
const LIVE_OWNER = String(process.pid);

/** The pid of a process that ran and has gone, as a starter that died leaves in its lock. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  await new Promise<void>((resolve, reject) => {
    child.once("exit", () => resolve());
    child.once("error", reject);
  });
  if (child.pid === undefined) throw new Error("the short process had no pid");
  return child.pid;
}

/** The host a local request names: the pid and start time of the api it was made for. */
const meant = (api: ApiInfo): { pid: number; startedAt: string } => ({ pid: api.pid, startedAt: api.startedAt });

/**
 * The moment a client's checks cannot see. Host A answered health and went, host B has since taken its port, and
 * api.json still names A. `b` answers health with A's pid, which is a live one so that nothing can pass for A going.
 */
async function overtaken(): Promise<{ readonly a: ApiInfo; readonly b: FakeHost }> {
  const b = await startFakeHost({ healthPid: process.pid });
  const a: ApiInfo = { ...b.api, pid: process.pid, startedAt: new Date(Date.parse(b.api.startedAt) - 60_000).toISOString() };
  writeApi(b.home, a);
  return { a, b };
}

/** An environment that leads to `home` and to no other, so a client that ignored the home it was given still could not reach the real one. */
const envFor = (home: string): NodeJS.ProcessEnv => ({ REVIEW_HOME: home });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const timers = new Set<NodeJS.Timeout>();
/** Runs `run` after `ms`, unless the test has ended by then. A host that came up after its test would outlive it. */
function later(ms: number, run: () => void): void {
  const timer = setTimeout(() => {
    timers.delete(timer);
    run();
  }, ms);
  timers.add(timer);
}

const plain: Server[] = [];
/** A server that is no revdoc server at all, on a free port. */
async function plainServer(listener: RequestListener): Promise<number> {
  const server = createServer(listener);
  plain.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  for (const server of plain.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  await closeFakes();
});

type Starter = {
  readonly start: (home: string, env: NodeJS.ProcessEnv) => StartedHost;
  /** What `start` was called with, in order. */
  readonly calls: { readonly home: string; readonly env: NodeJS.ProcessEnv }[];
  /** The hosts it brought up. */
  readonly up: FakeHost[];
};

/**
 * Stands in for the step that spawns the host. It brings a fake host up on the home after `afterMs`, as a real host
 * takes a moment to answer. `silent` brings none up, and `exits` reports the started process as already gone.
 */
function starter(how: { readonly afterMs?: number; readonly silent?: boolean; readonly exits?: boolean; readonly host?: FakeHostOptions } = {}): Starter {
  const calls: Starter["calls"] = [];
  const up: FakeHost[] = [];
  const start = (home: string, env: NodeJS.ProcessEnv): StartedHost => {
    calls.push({ home, env });
    if (how.silent !== true) later(how.afterMs ?? 0, () => void startFakeHost({ ...how.host, home }).then((host) => up.push(host)));
    return { exited: () => how.exits === true };
  };
  return { start, calls, up };
}

const connect = (home: string, start: Starter["start"], options: Pick<ConnectOptions, "start"> = {}, waits: Partial<ConnectWaits> = {}): Promise<ApiInfo | Failure> =>
  connectWith(start, { home, env: envFor(home), ...options }, { ...WAITS, ...waits });

/** A home whose api.json names a server that has gone: nothing listens on its port, and its process is dead. */
async function staleHome(): Promise<{ readonly home: string; readonly gone: ApiInfo }> {
  const host = await startFakeHost();
  await host.close();
  return { home: host.home, gone: host.api };
}

/** A home whose api.json names a port that another program answers on, as happens when a dead host's port is reused. */
async function mismatchedHome(): Promise<{ readonly home: string; readonly other: FakeHost }> {
  const other = await startFakeHost();
  writeApi(other.home, { ...other.api, pid: process.pid });
  return { home: other.home, other };
}

/** Every request the fake received, as "METHOD path", in order. */
const asked = (host: FakeHost): string[] => host.requests.map((r) => `${r.method} ${r.path}`);

const last = (host: FakeHost): FakeRequest => {
  const request = host.requests.at(-1);
  if (request === undefined) throw new Error("the fake host received no request");
  return request;
};

describe("finding the home's host", () => {
  it("answers the running server and starts nothing", async () => {
    const host = await startFakeHost();
    const { start, calls } = starter();

    expect(await connect(host.home, start)).toEqual(host.api);
    expect(calls).toEqual([]);
    expect(existsSync(lockOf(host.home))).toBe(false);
    expect([...new Set(host.requests.map((r) => `${r.method} ${r.path}`))]).toEqual(["GET /health"]);
  });

  it("answers the running server through connectHost when told not to start one", async () => {
    const host = await startFakeHost();
    expect(await connectHost({ home: host.home, env: envFor(host.home), start: false })).toEqual(host.api);
  });

  it("takes the home from REVIEW_HOME when none is named", async () => {
    const host = await startFakeHost();
    const { start, calls } = starter();

    expect(await connectWith(start, { env: envFor(host.home) }, WAITS)).toEqual(host.api);
    expect(calls).toEqual([]);
  });

  it("says the host isn't running for a home nothing has served, when told not to start one", async () => {
    const home = fakeHome();
    const { start, calls } = starter();

    expect(await connect(home, start, { start: false })).toEqual(NOT_RUNNING);
    expect(calls).toEqual([]);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("says the host isn't running when api.json names a server that has gone, when told not to start one", async () => {
    const { home } = await staleHome();
    const { start, calls } = starter();

    expect(await connect(home, start, { start: false })).toEqual(NOT_RUNNING);
    expect(calls).toEqual([]);
  });

  it("counts a server that answers with another pid than api.json names as no server", async () => {
    const { home, other } = await mismatchedHome();
    const { start, calls } = starter();

    expect(await connect(home, start, { start: false })).toEqual(NOT_RUNNING);
    expect(calls).toEqual([]);
    // It was asked, and its answer was not taken for the home's server.
    expect(other.requests.map((r) => r.path)).toContain("/health");
  });

  it("looks afresh on every call, so a host that was lost and then replaced is never answered from memory", async () => {
    const first = await startFakeHost();
    const home = first.home;
    const { start, calls } = starter();
    expect(await connect(home, start)).toEqual(first.api);

    await first.close();
    expect(await connect(home, start, { start: false })).toEqual(NOT_RUNNING);

    const second = await startFakeHost({ home });
    expect(second.api).not.toEqual(first.api);
    expect(await connect(home, start)).toEqual(second.api);
    expect(calls).toEqual([]);
  });

  it("uses an older app's healthy server as it is, and starts no host beside it", async () => {
    const host = await startFakeHost({ older: true });
    const { start, calls } = starter();

    const api = await connect(host.home, start);
    expect(api).toEqual(host.api);
    expect(api).not.toHaveProperty("host");
    expect(calls).toEqual([]);
    expect(existsSync(lockOf(host.home))).toBe(false);
  });

  it("refuses a home that belongs to another runtime before it asks the server there anything", async () => {
    const host = await startFakeHost();
    writeFileSync(join(host.home, "runtime-mode"), "external");
    const { start, calls } = starter();

    expect(await connect(host.home, start)).toEqual({ code: "unavailable", message: "This revdoc home belongs to a different runtime. Use a separate REVIEW_HOME." });
    expect(calls).toEqual([]);
    expect(host.requests).toEqual([]);
    expect(existsSync(lockOf(host.home))).toBe(false);
  });

  it("refuses an environment that names another runtime", async () => {
    const home = fakeHome();
    const { start, calls } = starter();

    const result = await connectWith(start, { home, env: { ...envFor(home), REVIEW_RUNTIME: "t3" } }, WAITS);
    expect(result).toEqual({ code: "unavailable", message: "revdoc uses its own runtime. Unset REVIEW_RUNTIME and try again." });
    expect(calls).toEqual([]);
  });
});

describe("starting the home's host", () => {
  it("starts a host once for a home nothing serves, with the home and the environment it was given", async () => {
    const home = fakeHome();
    const { start, calls, up } = starter();

    const api = await connect(home, start);
    expect(calls).toEqual([{ home, env: envFor(home) }]);
    expect(api).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("replaces an api.json whose server has gone with the host it starts", async () => {
    const { home, gone } = await staleHome();
    const { start, calls, up } = starter();

    const api = await connect(home, start);
    expect(calls).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(api).not.toEqual(gone);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("replaces an api.json whose port another program answers on with the host it starts", async () => {
    const { home, other } = await mismatchedHome();
    const { start, calls, up } = starter();

    const api = await connect(home, start);
    expect(calls).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(api).not.toMatchObject({ port: other.port });
  });

  it("starts one host for two callers that race, and gives both the same server", async () => {
    const home = fakeHome();
    // The host takes a moment to come up, so the caller that lost the lock really waits for the other's host.
    const { start, calls, up } = starter({ afterMs: 100 });

    const [first, second] = await Promise.all([connect(home, start), connect(home, start)]);
    expect(calls).toHaveLength(1);
    expect(up).toHaveLength(1);
    expect(first).toEqual(up[0]?.api);
    expect(second).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("waits for another starter's host while that starter's lock is fresh, and leaves the lock to it", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), LIVE_OWNER);
    // Younger than the start limit, so its owner may still be starting.
    const aWhileAgo = new Date(Date.now() - 2000);
    utimesSync(lockOf(home), aWhileAgo, aWhileAgo);
    const { start, calls } = starter();
    const theirs: FakeHost[] = [];
    later(80, () => void startFakeHost({ home }).then((host) => theirs.push(host)));

    const api = await connect(home, start);
    expect(calls).toEqual([]);
    expect(theirs).toHaveLength(1);
    expect(api).toEqual(theirs[0]?.api);
    // A caller that took the lock would have removed it as it finished.
    expect(readFileSync(lockOf(home), "utf8")).toBe(LIVE_OWNER);
  });

  it("gives up at the start limit when a fresh lock's owner never brings a host up, without starting one", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), LIVE_OWNER);
    // The limit is also what a lock is aged against, and a lock made before the caller arrived passes it a moment
    // before the caller's own wait ends, when the caller would take it over. This one is dated ahead, so it stays
    // fresh for the whole wait.
    const ahead = new Date(Date.now() + 5000);
    utimesSync(lockOf(home), ahead, ahead);
    const { start, calls } = starter();

    expect(await connect(home, start, {}, { startMs: 500 })).toEqual({ code: "unavailable", message: `revdoc didn't start within 0.5 s; see ${logFile(home)}` });
    expect(calls).toEqual([]);
    expect(readFileSync(lockOf(home), "utf8")).toBe(LIVE_OWNER);
  });

  it("takes over a lock older than the start limit, whose owner is still running, and starts the host", async () => {
    const home = fakeHome();
    // The owner is alive, so it is the lock's age alone that gives it up.
    writeFileSync(lockOf(home), LIVE_OWNER);
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lockOf(home), longAgo, longAgo);
    const { start, calls, up } = starter();

    const api = await connect(home, start);
    expect(calls).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("takes over a fresh lock whose owner's process has gone, at once, and starts the host", async () => {
    const home = fakeHome();
    // A starter that died between making its lock and starting its host. The lock is new, so only its owner tells.
    writeFileSync(lockOf(home), String(await deadPid()));
    const { start, calls, up } = starter();

    const began = Date.now();
    const api = await connect(home, start);
    const took = Date.now() - began;
    expect(calls).toHaveLength(1);
    expect(up).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    // It did not wait the start limit out behind a starter that could never bring a host up.
    expect(took).toBeLessThan(WAITS.startMs / 2);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("takes a fresh lock whose text is no pid only once it is older than the start limit", async () => {
    const home = fakeHome();
    // Nothing can be told about this owner, so the lock is left to it while it is fresh.
    writeFileSync(lockOf(home), "not a pid");
    const ahead = new Date(Date.now() + 5000);
    utimesSync(lockOf(home), ahead, ahead);
    const { start, calls, up } = starter();

    expect(await connect(home, start, {}, { startMs: 300 })).toEqual({ code: "unavailable", message: `revdoc didn't start within 0.3 s; see ${logFile(home)}` });
    expect(calls).toEqual([]);
    expect(readFileSync(lockOf(home), "utf8")).toBe("not a pid");

    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lockOf(home), longAgo, longAgo);
    const api = await connect(home, start);
    expect(calls).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("takes the lock and starts a host when the lock goes while it waits and no server has come up", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), LIVE_OWNER);
    const { start, calls, up } = starter();
    // Its owner gave up without bringing a host up, as one does whose host failed to start.
    later(100, () => rmSync(lockOf(home)));

    const began = Date.now();
    const api = await connect(home, start);
    const took = Date.now() - began;
    expect(calls).toHaveLength(1);
    expect(up).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    // The lock was still held when the wait began, so the host was started in the loop and not at the first look.
    expect(took).toBeGreaterThanOrEqual(90);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("takes over a lock that passes the start limit while it waits, and answers the host it then starts", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), LIVE_OWNER);
    // Fresh for the first 300 ms of the wait, and past the limit for the rest of it.
    const madeAt = new Date(Date.now() - 700);
    utimesSync(lockOf(home), madeAt, madeAt);
    const { start, calls, up } = starter();

    const api = await connect(home, start, {}, { startMs: 1000 });
    expect(calls).toHaveLength(1);
    expect(up).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("gives a host it starts after taking the lock over the whole start limit, counted from then", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), LIVE_OWNER);
    const madeAt = new Date(Date.now() - 1000);
    utimesSync(lockOf(home), madeAt, madeAt);
    // The lock passes the 2 s limit about 1 s in, and the host answers some 1.2 s after that. That is later than the
    // 2 s the caller began with, and well inside the 2 s its own host is due.
    const { start, calls, up } = starter({ afterMs: 1200 });

    const began = Date.now();
    const api = await connect(home, start, {}, { startMs: 2000 });
    const took = Date.now() - began;
    expect(calls).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(took).toBeGreaterThanOrEqual(2000);
  });

  it("starts nothing, and leaves no lock, when a server has come up by the time it takes the lock while waiting", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), LIVE_OWNER);
    let removed = false;
    // The other starter's server, which starts to answer in the moment between this caller's look for a server and
    // its taking the lock: it is healthy only once the first lock has gone and the caller has made its own.
    const port = await plainServer((_req, res) => {
      const up = removed && existsSync(lockOf(home));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(up ? { ok: true, data: { pid: process.pid, version: "0.0.0" } } : { ok: false, error: { code: "unavailable", message: "not up yet" } }));
    });
    const theirs: ApiInfo = { port, agentToken: "none", pid: process.pid, version: "0.0.0", startedAt: new Date().toISOString() };
    writeApi(home, theirs);
    later(100, () => {
      removed = true;
      rmSync(lockOf(home));
    });
    const { start, calls } = starter();

    expect(await connect(home, start)).toEqual(theirs);
    expect(calls).toEqual([]);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("starts one host for two callers behind a lock whose owner's process has gone, and gives both the same server", async () => {
    const home = fakeHome();
    writeFileSync(lockOf(home), String(await deadPid()));
    const { start, calls, up } = starter({ afterMs: 100 });

    const [first, second] = await Promise.all([connect(home, start), connect(home, start)]);
    expect(calls).toHaveLength(1);
    expect(up).toHaveLength(1);
    expect(first).toEqual(up[0]?.api);
    expect(second).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("says the host stopped, well before the start limit, when the host it started exits and none answers", async () => {
    const home = fakeHome();
    const { start, calls } = starter({ silent: true, exits: true });

    const began = Date.now();
    const result = await connect(home, start, {}, { startMs: 20_000, exitGraceMs: 200 });
    const took = Date.now() - began;
    expect(result).toEqual({ code: "unavailable", message: `revdoc's host stopped while it was starting; see ${logFile(home)}` });
    expect(calls).toHaveLength(1);
    // It gave another starter's host the grace to answer, and did not sit out the start limit.
    expect(took).toBeGreaterThanOrEqual(150);
    expect(took).toBeLessThan(5000);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("answers a server that comes up within the grace after the host it started exits", async () => {
    const home = fakeHome();
    // Its own host lost to another, which is the one that ends up serving the home.
    const { start, up } = starter({ afterMs: 60, exits: true });

    const api = await connect(home, start, {}, { exitGraceMs: 4000 });
    expect(up).toHaveLength(1);
    expect(api).toEqual(up[0]?.api);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("says revdoc didn't start when the host it started never answers", async () => {
    const home = fakeHome();
    const { start, calls } = starter({ silent: true });

    expect(await connect(home, start, {}, { startMs: 250 })).toEqual({ code: "unavailable", message: `revdoc didn't start within 0.25 s; see ${logFile(home)}` });
    expect(calls).toHaveLength(1);
    expect(existsSync(lockOf(home))).toBe(false);
  });

  it("says why the host couldn't be started when starting it throws, and gives the lock up", async () => {
    const home = fakeHome();
    let calls = 0;
    const start = (): StartedHost => {
      calls += 1;
      throw new Error("the host is missing; run npm run build");
    };

    expect(await connect(home, start)).toEqual({ code: "unavailable", message: "couldn't start revdoc's host: the host is missing; run npm run build" });
    expect(calls).toBe(1);
    expect(existsSync(lockOf(home))).toBe(false);
  });
});

describe("what a server answers on /health", () => {
  it("reports a host's build and its open windows", async () => {
    const host = await startFakeHost({ clients: 2 });

    expect(await hostHealth(host.api)).toEqual({ pid: host.pid, version: host.api.version, build: host.build, clients: 2 });
    host.clients = 0;
    expect(await hostHealth(host.api)).toMatchObject({ clients: 0 });
  });

  it("reports neither a build nor windows for an older app", async () => {
    const host = await startFakeHost({ older: true });

    const health = await hostHealth(host.api);
    expect(health).toEqual({ pid: host.pid, version: host.api.version });
    expect(health?.build).toBeUndefined();
    expect(health?.clients).toBeUndefined();
  });

  it("is null for a port nothing listens on", async () => {
    const { gone } = await staleHome();
    expect(await hostHealth(gone)).toBeNull();
  });

  it("is null when the server answers with another pid", async () => {
    const host = await startFakeHost();
    expect(await hostHealth({ ...host.api, pid: process.pid })).toBeNull();
  });

  it("is null when what answers is no revdoc server", async () => {
    const port = await plainServer((_req, res) => res.end("<html>not revdoc</html>"));
    expect(await hostHealth({ port, agentToken: "none", pid: process.pid, version: "0.0.0", startedAt: new Date().toISOString() })).toBeNull();
  });

  it("is null after a second and a half when the port takes the request and never answers", async () => {
    const port = await plainServer(() => {});

    const began = Date.now();
    const health = await hostHealth({ port, agentToken: "none", pid: process.pid, version: "0.0.0", startedAt: new Date().toISOString() });
    const took = Date.now() - began;
    expect(health).toBeNull();
    expect(took).toBeGreaterThanOrEqual(1400);
    expect(took).toBeLessThan(4000);
  });
});

describe("attaching to a host", () => {
  it("answers the window's address, token, port and build", async () => {
    const host = await startFakeHost();

    expect(await attachHost(host.home, host.api)).toEqual({
      ok: true,
      data: { url: `http://127.0.0.1:${host.port}/#ui=${host.uiToken}`, uiToken: host.uiToken, port: host.port, build: host.build },
    });
  });

  it("names the host it means and nothing else, signs that with the home's key and sends no bearer token", async () => {
    const host = await startFakeHost();

    await attachHost(host.home, host.api);
    const request = last(host);
    expect({ method: request.method, path: request.path, body: request.body, signed: request.signed }).toEqual({
      method: "POST",
      path: "/v1/local/attach",
      body: { pid: host.api.pid, startedAt: host.api.startedAt },
      signed: true,
    });
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers["content-type"]).toBe("application/json");
  });

  it("gets the same token from a second attach", async () => {
    const host = await startFakeHost();

    const first = await attachHost(host.home, host.api);
    const second = await attachHost(host.home, host.api);
    expect(first.ok && second.ok && second.data.uiToken === first.data.uiToken).toBe(true);
    expect(second).toEqual(first);
  });

  it("says an older app is serving the home when the server has no attach route", async () => {
    const host = await startFakeHost({ older: true });
    expect(await attachHost(host.home, host.api)).toEqual({ ok: false, error: OLDER_APP });
  });

  it("hands back the refusal of a host that has taken the port since the one it means answered, and gets no token", async () => {
    const { a, b } = await overtaken();

    const result = await attachHost(b.home, a);
    expect(result).toEqual({ ok: false, error: { code: "not_found", message: GONE_MESSAGE } });
    expect(JSON.stringify(result)).not.toContain(b.uiToken);
    // It was asked, in the name of the host that has gone.
    const request = last(b);
    expect({ path: request.path, body: request.body, signed: request.signed }).toEqual({ path: "/v1/local/attach", body: meant(a), signed: true });
  });

  it("hands back the host's own refusal of a signature made with another home's key", async () => {
    const host = await startFakeHost();
    const stranger = await startFakeHost();

    const result = await attachHost(stranger.home, host.api);
    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(last(host).signed).toBe(false);
  });

  it("is unavailable for a home that has no authoring key", async () => {
    const host = await startFakeHost();
    rmSync(join(host.home, "authoring.key"));

    expect(await attachHost(host.home, host.api)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("is unavailable when nothing listens on the port", async () => {
    const { home, gone } = await staleHome();
    expect(await attachHost(home, gone)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("says the answer couldn't be read when what answers is no revdoc server, and blames no older app", async () => {
    const host = await startFakeHost();
    const port = await plainServer((_req, res) => res.end("<html>not revdoc</html>"));

    expect(await attachHost(host.home, { ...host.api, port })).toEqual({ ok: false, error: { code: "unavailable", message: "revdoc gave an answer that couldn't be read." } });
  });
});

describe("stopping a host", () => {
  it("hands back a busy host's refusal in the host's own words, and leaves it running", async () => {
    const host = await startFakeHost({ busy: true });

    expect(await stopHost(host.home, host.api)).toEqual({ ok: false, error: { code: "invalid_action", message: BUSY_MESSAGE } });
    const request = last(host);
    expect({ method: request.method, path: request.path, body: request.body, signed: request.signed }).toEqual({ method: "POST", path: "/v1/local/shutdown", body: meant(host.api), signed: true });
    expect(host.stopped).toBe(false);
    expect(alive(host.pid)).toBe(true);
    expect(await hostHealth(host.api)).not.toBeNull();
  });

  it("stops a busy host when forced, and answers only once its process has gone", async () => {
    // The host stops listening as soon as it answers, and its process lives on for a while. The call has to wait for the process.
    const host = await startFakeHost({ busy: true, stopDelayMs: 300 });

    const began = Date.now();
    const result = await stopHost(host.home, host.api, { force: true });
    const took = Date.now() - began;
    expect(result).toEqual({ ok: true, data: null });
    expect(alive(host.pid)).toBe(false);
    expect(took).toBeGreaterThanOrEqual(250);
    const request = last(host);
    expect({ path: request.path, body: request.body, signed: request.signed }).toEqual({ path: "/v1/local/shutdown", body: { ...meant(host.api), force: true }, signed: true });
    expect(request.headers.authorization).toBeUndefined();
    expect(host.stopped).toBe(true);
  });

  it("stops an idle host without force", async () => {
    const host = await startFakeHost();

    expect(await stopHost(host.home, host.api)).toEqual({ ok: true, data: null });
    // The host it means and nothing else: no `force` at all, not one that is false.
    expect(last(host).body).toEqual(meant(host.api));
    expect(Object.keys(last(host).body as object).sort()).toEqual(["pid", "startedAt"]);
    expect(host.stopped).toBe(true);
    expect(alive(host.pid)).toBe(false);
  });

  it("says an older app is serving the home when the server has no shutdown route, and leaves it running", async () => {
    const host = await startFakeHost({ older: true });

    expect(await stopHost(host.home, host.api, { force: true })).toEqual({ ok: false, error: OLDER_APP });
    expect(alive(host.pid)).toBe(true);
    expect(await hostHealth(host.api)).not.toBeNull();
  });

  it("says the host didn't stop when its process is still there at the time limit", async () => {
    const host = await startFakeHost({ lingers: true });

    expect(await stopHost(host.home, host.api, { timeoutMs: 300 })).toEqual({
      ok: false,
      error: { code: "unavailable", message: `revdoc's host (pid ${host.pid}) didn't stop within 0.3 s.` },
    });
    expect(host.stopped).toBe(true);
    expect(alive(host.pid)).toBe(true);
  });

  it("counts a host that has already gone as stopped", async () => {
    const { home, gone } = await staleHome();
    expect(await stopHost(home, gone)).toEqual({ ok: true, data: null });
  });

  it("counts a host that dropped the connection as it closed as stopped, once its process has gone", async () => {
    // No answer came, so the client cannot know the host heard. The process going is what shows it did.
    const host = await startFakeHost({ dropsReply: true, stopDelayMs: 300 });

    const began = Date.now();
    const result = await stopHost(host.home, host.api);
    const took = Date.now() - began;
    expect(result).toEqual({ ok: true, data: null });
    expect(alive(host.pid)).toBe(false);
    expect(took).toBeGreaterThanOrEqual(250);
  });

  it("says it couldn't reach the host when no answer came and its process is still there at the time limit", async () => {
    const host = await startFakeHost({ dropsReply: true, lingers: true });

    const result = await stopHost(host.home, host.api, { timeoutMs: 300 });
    expect(result).toEqual({ ok: false, error: { code: "unavailable", message: expect.stringMatching(/^couldn't reach revdoc: /) } });
    expect(alive(host.pid)).toBe(true);
  });

  it("sends nothing, and leaves the running host alone, when api.json names a host started since", async () => {
    const host = await startFakeHost();
    // The pid and the port of the host that runs now, as a host that died earlier would have had them if the system
    // gave its pid out again. Only the time it started tells the two apart.
    const earlier: ApiInfo = { ...host.api, startedAt: new Date(Date.parse(host.api.startedAt) - 60_000).toISOString() };

    expect(await stopHost(host.home, earlier, { force: true })).toEqual({ ok: true, data: null });
    // Not even /health was asked, so no shutdown was.
    expect(asked(host)).toEqual([]);
    expect(host.stopped).toBe(false);
    expect(alive(host.pid)).toBe(true);
  });

  it("sends nothing, and leaves the running host alone, when api.json names a host with another pid", async () => {
    const host = await startFakeHost();
    // A pid that is alive, so the answer cannot come from the given process having gone.
    const earlier: ApiInfo = { ...host.api, pid: process.pid };

    expect(await stopHost(host.home, earlier, { force: true, timeoutMs: 300 })).toEqual({ ok: true, data: null });
    expect(asked(host)).toEqual([]);
    expect(host.stopped).toBe(false);
    expect(alive(host.pid)).toBe(true);
  });

  it("sends no shutdown to a port that answers as another process", async () => {
    // api.json and the caller agree on a host, and what answers on its port says it is another process.
    const { home, other } = await mismatchedHome();
    const given: ApiInfo = { ...other.api, pid: process.pid };

    expect(await stopHost(home, given, { force: true, timeoutMs: 300 })).toEqual({
      ok: false,
      error: { code: "unavailable", message: `revdoc's host (pid ${process.pid}) isn't answering.` },
    });
    expect(asked(other)).not.toContain("POST /v1/local/shutdown");
    expect(other.stopped).toBe(false);
    expect(alive(other.pid)).toBe(true);
    expect(await hostHealth(other.api)).not.toBeNull();
  });

  it("leaves running a host that took the port after the one it was given answered health, and counts the given one as stopped", async () => {
    // Every check the client can make passes: api.json names A, and health answers with A's pid. Only B knows it is not A.
    const { a, b } = await overtaken();

    const began = Date.now();
    const result = await stopHost(b.home, a, { force: true });
    const took = Date.now() - began;
    expect(result).toEqual({ ok: true, data: null });
    // B was asked, in A's name, and refused.
    const request = last(b);
    expect({ path: request.path, body: request.body, signed: request.signed }).toEqual({ path: "/v1/local/shutdown", body: { ...meant(a), force: true }, signed: true });
    expect(b.stopped).toBe(false);
    expect(alive(b.pid)).toBe(true);
    // B still serves the home.
    expect(await attachHost(b.home, b.api)).toMatchObject({ ok: true, data: { uiToken: b.uiToken } });
    // A's pid is alive, so a wait for its process would have run to the time limit.
    expect(took).toBeLessThan(3000);
  });

  it("waits longer by default than a host is allowed to take to close and exit", () => {
    // 1000 is STOP_ANSWER_MS in src/server/http.ts, which is not exported: how long a host lets its answer to the
    // shutdown leave before it begins the close that CLOSE_LIMIT_MS bounds.
    expect(STOP_TIMEOUT_MS).toBeGreaterThan(CLOSE_LIMIT_MS + 1000);
  });

  it("stops waiting once another host takes the home", async () => {
    // The process stays, as it would if the system had given the old host's pid to something else.
    const host = await startFakeHost({ lingers: true });
    later(150, () => writeApi(host.home, { ...host.api, pid: process.pid, startedAt: new Date(Date.parse(host.api.startedAt) + 60_000).toISOString() }));

    const began = Date.now();
    const result = await stopHost(host.home, host.api, { timeoutMs: 20_000 });
    const took = Date.now() - began;
    expect(result).toEqual({ ok: true, data: null });
    expect(took).toBeLessThan(5000);
    // It was the other host in api.json that ended the wait, not the process going.
    expect(alive(host.pid)).toBe(true);
  });
});
