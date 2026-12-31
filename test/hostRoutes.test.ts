import { connect, createServer } from "node:net";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { health } from "../src/core/http/agent";
import { local, type HostAttach, type HostShutdown } from "../src/core/http/local";
import type { UiPrefs } from "../src/core/prefs";
import type { Result } from "../src/core/types";
import { buildId, packageVersion, readApi } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { startServer, type ServerOptions } from "../src/server/index";
import { FakeRuntime } from "./fakeRuntime";
import { git, makeReviewedRepo, tempDir, until, type TestRepo } from "./helpers";
import { bad, call, gate, good, ui, writerReview, type Ctx } from "./httpHarness";

const IDLE_MS = 200;
const STILL_WORKING = "An agent or a test run is still working. Wait for it to finish, or force the stop.";

/** What each test opened, closed after it whether it passed or not. */
const opened: (() => unknown)[] = [];
afterEach(async () => {
  let failed: { readonly error: unknown } | null = null;
  for (const close of opened.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      failed ??= { error };
    }
  }
  if (failed !== null) throw failed.error;
});

/** A server and what a test needs to call it. `stops` counts the calls of a host's `stop`. */
type Started = Ctx & { readonly stops: () => number };

/** Starts a server on `home`. With `asHost` it starts as the host process does, and never idles out unless `idleMs` says so. */
async function start(options: Partial<ServerOptions> & { readonly asHost?: boolean; readonly idleMs?: number; readonly onStop?: () => void } = {}, home = tempDir("review-home-")): Promise<Started> {
  const { asHost = false, idleMs = 0, onStop, ...rest } = options;
  const bridge = new FakeRuntime();
  // T3 makes a worktree's branch when it starts the thread; the fake does the same so git has something to read.
  bridge.onStart = (input) => {
    if (input.worktree !== null) git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
  };
  let stops = 0;
  const stop = (): void => {
    stops += 1;
    onStop?.();
  };
  const logged: string[] = [];
  const server = await startServer({ home, bridge, trackerMs: 0, log: (line) => logged.push(line), ...(asHost && { host: { idleMs, stop } }), ...rest });
  opened.push(() => server.close());
  const api = readApi(home);
  if (api === null) throw new Error("the server wrote no api.json");
  let repo: TestRepo | null = null;
  return {
    // Only a test that starts a writer needs a repository, and making one takes a while.
    get repo() {
      return (repo ??= makeReviewedRepo());
    },
    home, bridge, logged, server, agentToken: api.agentToken, url: `http://127.0.0.1:${server.port}`, stops: () => stops,
  };
}

const host = (options: Parameters<typeof start>[0] = {}, home?: string) => start({ ...options, asHost: true }, home);

/** A local route called as the CLI calls it: a signature over the path and the body, and no bearer token. */
async function signed<T>(at: Started, request: { readonly path: string; readonly body?: unknown }, proof = localSignature(at.home, request.path, request.body)): Promise<{ status: number; result: Result<T> }> {
  const res = await fetch(`${at.url}${request.path}`, {
    method: "POST",
    headers: { "x-review-grant": proof, "content-type": "application/json" },
    body: JSON.stringify(request.body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}

const attach = (at: Started) => good(signed<HostAttach>(at, local.attach({})));
const shutdown = (at: Started, force?: boolean) => signed<HostShutdown>(at, local.shutdown(force === undefined ? {} : { force }));
const healthOf = (at: Started) => good(call<{ pid: number; version: string; build?: string; clients?: number }>(at, "", "GET", health().path));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** An open event stream. `heard` is everything it has sent so far. */
async function listen(at: Started): Promise<{ heard(): string; close(): Promise<void> }> {
  const abort = new AbortController();
  opened.push(() => abort.abort());
  const res = await fetch(`${at.url}/v1/ui/events`, { headers: { authorization: `Bearer ${at.server.uiToken}` }, signal: abort.signal });
  const reader = res.body!.getReader();
  let heard = "";
  const ended = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) return;
      heard += decoder.decode(value, { stream: true });
    }
  })();
  await until(() => heard.includes(": connected"), "the stream to open");
  return {
    heard: () => heard,
    async close() {
      abort.abort();
      await ended;
    },
  };
}

/** A folder dialog that stays open until `letGo`, so the request that opened it stays unfinished. */
function dialog() {
  const { asked, letGo, wait } = gate();
  opened.push(letGo);
  return {
    asked,
    letGo,
    pickFolder: async (): Promise<string | null> => {
      await wait();
      return null;
    },
  };
}

/** Asks for the folder dialog. The answer comes when the dialog closes, or never if the server closes first. */
function pickFolder(at: Started): Promise<{ status: number; result: Result<{ path: string | null }> } | null> {
  return ui<{ path: string | null }>(at, "POST", "/v1/ui/pick-folder").catch(() => null);
}

describe("attaching to a host", () => {
  it("answers the window's address to a signed call, with the same token each time", async () => {
    const at = await start();
    const first = await attach(at);
    expect(first).toEqual({ url: at.server.url, uiToken: at.server.uiToken, port: at.server.port, build: readApi(at.home)?.build });
    expect(first.url).toBe(`http://127.0.0.1:${first.port}/#ui=${first.uiToken}`);
    expect((await attach(at)).uiToken).toBe(first.uiToken);
    expect((await call<UiPrefs>(at, first.uiToken, "GET", "/v1/ui/prefs")).status).toBe(200);
  });

  it("refuses a call that isn't signed for this path and this body", async () => {
    const at = await start();
    const { path, body } = local.attach({});
    const refused = { status: 401, code: "unauthorized" };

    const bare = await fetch(`${at.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(bare.status).toBe(401);
    expect(await bare.json()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await bad(signed(at, { path, body }, localSignature(at.home, local.shutdown({}).path, body)))).toMatchObject(refused);
    expect(await bad(signed(at, { path, body }, localSignature(at.home, path, { force: true })))).toMatchObject(refused);
    // A signature is for a body, so a call that sends none has nothing it could cover.
    expect(await bad(call(at, "", "POST", path, undefined, localSignature(at.home, path, body)))).toMatchObject(refused);

    const once = localSignature(at.home, path, body);
    expect((await signed(at, { path, body }, once)).status).toBe(200);
    expect(await bad(signed(at, { path, body }, once))).toMatchObject(refused);

    for (const token of [at.server.uiToken, at.agentToken]) expect(await bad(call(at, token, "POST", path, body))).toMatchObject(refused);
  });

  it("takes nothing but an empty object, and no more than a few kilobytes", async () => {
    const at = await start();
    const { path } = local.attach({});
    expect(await bad(signed(at, { path, body: { window: 2 } }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(signed(at, { path, body: { padding: "x".repeat(8 * 1024) } }))).toEqual({ status: 400, code: "usage", message: "the request body is over 4 KB" });
  });
});

describe("stopping a host", () => {
  it("is unavailable from a server that no host process runs", async () => {
    const at = await start();
    expect(await bad(shutdown(at, true))).toMatchObject({ status: 503, code: "unavailable" });
    expect((await healthOf(at)).pid).toBe(process.pid);
  });

  it("refuses while a writer works, unless it is forced", async () => {
    const at = await host();
    await writerReview(at, true);
    expect(await bad(shutdown(at))).toEqual({ status: 409, code: "invalid_action", message: STILL_WORKING });
    expect(await bad(shutdown(at, false))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(at.stops()).toBe(0);
    expect((await healthOf(at)).pid).toBe(process.pid);

    expect(await good(shutdown(at, true))).toEqual({ stopping: true });
    await until(() => at.stops() === 1, "the stop");
  });

  it("refuses while another request's handler hasn't settled, unless it is forced", async () => {
    const held = dialog();
    const at = await host({ pickFolder: held.pickFolder });
    await at.server.service.idle();
    const picking = pickFolder(at);
    await held.asked;
    expect(await bad(shutdown(at))).toEqual({ status: 409, code: "invalid_action", message: STILL_WORKING });
    expect(at.stops()).toBe(0);

    held.letGo();
    expect(await picking).toEqual({ status: 200, result: { ok: true, data: { path: null } } });
    expect(await good(shutdown(at))).toEqual({ stopping: true });
    await until(() => at.stops() === 1, "the stop");

    const forced = dialog();
    const other = await host({ pickFolder: forced.pickFolder });
    await other.server.service.idle();
    void pickFolder(other);
    await forced.asked;
    expect(await good(shutdown(other, true))).toEqual({ stopping: true });
    await until(() => other.stops() === 1, "the forced stop");
  });

  it("stops once, and answers every later request that it is closing", async () => {
    const at = await host();
    await at.server.service.idle();
    expect(await good(shutdown(at))).toEqual({ stopping: true });
    await until(() => at.stops() === 1, "the stop");

    const closing = { status: 503, code: "unavailable", message: "revdoc is closing." };
    expect(await bad(call(at, "", "GET", health().path))).toEqual(closing);
    expect(await bad(ui(at, "GET", "/v1/ui/prefs"))).toEqual(closing);
    expect(await bad(shutdown(at, true))).toEqual(closing);
    expect((await fetch(`${at.url}/v1/ui/events`, { headers: { authorization: `Bearer ${at.server.uiToken}` } })).status).toBe(503);
    await pause(50);
    expect(at.stops()).toBe(1);
  });

  it("turns away a request whose body was still arriving when the stop was accepted", async () => {
    let asked = false;
    const at = await host({
      pickFolder: async () => {
        asked = true;
        return null;
      },
    });
    await at.server.service.idle();
    const socket = connect(at.server.port, "127.0.0.1");
    opened.push(() => socket.destroy());
    socket.on("error", () => {});
    let answer = "";
    socket.on("data", (chunk) => (answer += chunk.toString()));
    // The server says to go on once it has taken the request, so the stop below finds it waiting for its body.
    socket.write(
      `POST /v1/ui/pick-folder HTTP/1.1\r\nHost: 127.0.0.1:${at.server.port}\r\nAuthorization: Bearer ${at.server.uiToken}\r\n` +
        "Content-Type: application/json\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n",
    );
    await until(() => answer.includes("100 Continue"), "the server to take the request");
    expect(await good(shutdown(at))).toEqual({ stopping: true });
    socket.write("{}");
    await until(() => answer.includes("revdoc is closing."), "the request to be turned away");
    expect(answer).toContain("HTTP/1.1 503");
    expect(asked).toBe(false);
  });

  it("asks for the stop only after its answer has reached the caller", async () => {
    // The caller is on a thread of its own, since on this one it couldn't read its answer while the stop runs.
    const arrived = new Int32Array(new SharedArrayBuffer(4));
    let seen: number | null = null;
    const at = await host({
      onStop: () => {
        // Nothing leaves this thread while it waits here, so an answer that comes had been sent before the stop.
        Atomics.wait(arrived, 0, 0, 3000);
        seen = Atomics.load(arrived, 0);
      },
    });
    await at.server.service.idle();
    const { path, body } = local.shutdown({});
    const caller = new Worker(
      `const { workerData } = require("node:worker_threads");
      const arrived = new Int32Array(workerData.arrived);
      const tell = (value) => (Atomics.store(arrived, 0, value), Atomics.notify(arrived, 0));
      fetch(workerData.url, { method: "POST", headers: workerData.headers, body: workerData.body })
        .then((res) => res.json())
        .then((answer) => tell(answer.ok === true && answer.data.stopping === true ? 1 : 2), () => tell(2));`,
      {
        eval: true,
        workerData: {
          arrived: arrived.buffer,
          url: `${at.url}${path}`,
          headers: { "x-review-grant": localSignature(at.home, path, body), "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      },
    );
    opened.push(() => caller.terminate());
    await until(() => at.stops() === 1, "the stop");
    expect(seen).toBe(1);
    await at.server.close();
    expect(at.stops()).toBe(1);
  });

  it("stops within a second or so when its answer is queued behind a stream on the same connection", async () => {
    const at = await host();
    await at.server.service.idle();
    const { path, body } = local.shutdown({});
    const text = JSON.stringify(body);
    const address = `Host: 127.0.0.1:${at.server.port}\r\n`;
    const socket = connect(at.server.port, "127.0.0.1");
    opened.push(() => socket.destroy());
    socket.on("error", () => {});
    const from = performance.now();
    socket.write(
      `GET /v1/ui/events HTTP/1.1\r\n${address}Authorization: Bearer ${at.server.uiToken}\r\n\r\n` +
        `POST ${path} HTTP/1.1\r\n${address}x-review-grant: ${localSignature(at.home, path, body)}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
    await until(() => at.stops() === 1, "the stop", 5000);
    expect(performance.now() - from).toBeGreaterThanOrEqual(900);
    // Closing ends the stream, which lets the queued answer out. That must not ask for a second stop.
    await at.server.close();
    expect(at.stops()).toBe(1);
  });
});

describe("what a server says about itself", () => {
  it("answers its build on /health, and how many windows are listening", async () => {
    const at = await start();
    expect(await healthOf(at)).toEqual({ pid: process.pid, version: packageVersion(), build: buildId(), clients: 0 });
    const stream = await listen(at);
    expect((await healthOf(at)).clients).toBe(1);
    await stream.close();
    await until(async () => (await healthOf(at)).clients === 0, "the stream to be counted out");
  });

  it("writes its build to api.json, and marks the file only when a host process runs it", async () => {
    const plain = await start();
    const api = readApi(plain.home);
    expect(api).toMatchObject({ port: plain.server.port, pid: process.pid, build: buildId() });
    expect(api).not.toHaveProperty("host");

    const hosted = await host();
    expect(readApi(hosted.home)).toMatchObject({ port: hosted.server.port, build: buildId(), host: true });
  });

  it("sends the whole saved settings down the stream when a save changes any, and not otherwise", async () => {
    const at = await start();
    const stream = await listen(at);
    const dark = await good(ui<UiPrefs>(at, "POST", "/v1/ui/prefs", { settings: { theme: "dark" } }));
    expect(dark.settings).toMatchObject({ theme: "dark", notifications: "sound", autoUpdate: true });
    // A save with no settings, one the service refuses and one that isn't a save at all send nothing.
    await good(ui<UiPrefs>(at, "POST", "/v1/ui/prefs", { inOrder: true }));
    expect(await bad(ui(at, "POST", "/v1/ui/prefs", { settings: { insights: [] } }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(await bad(ui(at, "POST", "/v1/ui/prefs", { settings: { theme: "sepia" } }))).toMatchObject({ status: 400, code: "usage" });
    const light = await good(ui<UiPrefs>(at, "POST", "/v1/ui/prefs", { settings: { theme: "light" } }));

    const sent = (settings: UiPrefs["settings"]) => `event: settings\ndata: ${JSON.stringify(settings)}\n\n`;
    await until(() => stream.heard().includes(sent(light.settings)), "the second settings event");
    expect(stream.heard().split("event: settings\n").length - 1).toBe(2);
    expect(stream.heard().indexOf(sent(dark.settings))).toBeGreaterThan(-1);
    expect(stream.heard().indexOf(sent(dark.settings))).toBeLessThan(stream.heard().indexOf(sent(light.settings)));
  });
});

describe("the port", () => {
  it("is the one a host last used on its home, or a free one when that is taken", async () => {
    const home = tempDir("review-home-");
    const first = await host({}, home);
    const port = first.server.port;
    await first.server.close();

    const second = await host({}, home);
    expect(second.server.port).toBe(port);
    expect((await attach(second)).port).toBe(port);
    await second.server.close();

    const blocker = createServer();
    opened.push(() => new Promise((done) => blocker.close(done)));
    await new Promise<void>((done, reject) => {
      blocker.once("error", reject);
      blocker.listen(port, "127.0.0.1", done);
    });
    const third = await host({}, home);
    expect(third.server.port).not.toBe(port);
    expect(readApi(home)?.port).toBe(third.server.port);
    expect((await attach(third)).port).toBe(third.server.port);
  });

  it("stays whatever the system gives when no host process runs the server", async () => {
    const home = tempDir("review-home-");
    const ports: number[] = [];
    // A server that kept its port would use one port three times. The system could hand the same one out twice by
    // chance, which is why this asks three times.
    for (let n = 0; n < 3; n += 1) {
      const at = await start({}, home);
      ports.push(at.server.port);
      await at.server.close();
    }
    expect(new Set(ports).size).toBeGreaterThan(1);
  });
});

describe("one server for a home", () => {
  it("refuses a second server and names the first, which goes on working", async () => {
    const first = await start();
    const api = readApi(first.home);
    await expect(startServer({ home: first.home, bridge: new FakeRuntime(), trackerMs: 0 })).rejects.toThrow(
      `revdoc is already running for this home (process ${process.pid}, port ${first.server.port}).`,
    );
    // The second start gave up before it wrote anything, so the first server's file and signing key still stand.
    expect(readApi(first.home)).toEqual(api);
    expect((await attach(first)).port).toBe(first.server.port);
    expect((await ui<UiPrefs>(first, "GET", "/v1/ui/prefs")).status).toBe(200);

    await first.server.close();
    const next = await start({}, first.home);
    expect((await healthOf(next)).pid).toBe(process.pid);
  });

  it("gives the home back when a start fails after taking it", async () => {
    const home = tempDir("review-home-");
    const failing = startServer({
      home,
      bridge: new FakeRuntime(),
      trackerMs: 0,
      onSettings: () => {
        throw new Error("The window couldn't take the settings.");
      },
    });
    await expect(failing).rejects.toThrow("The window couldn't take the settings.");
    const next = await start({}, home);
    expect((await healthOf(next)).pid).toBe(process.pid);
  });

  it("closes once however often it is asked", async () => {
    const at = await host();
    const closing = at.server.close();
    expect(at.server.close()).toBe(closing);
    await closing;
    await at.server.close();
    const next = await start({}, at.home);
    expect((await healthOf(next)).pid).toBe(process.pid);
  });
});

describe("a host with nothing to do", () => {
  /**
   * A host that idles out after `IDLE_MS`, already kept from it by `keep`. A slow machine can let the host idle out
   * before `keep` has taken hold. That start shows nothing, so another one is tried.
   */
  async function kept<T>(options: Parameters<typeof start>[0], keep: (at: Started) => Promise<T>): Promise<{ at: Started; held: T }> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const at = await host({ ...options, idleMs: IDLE_MS });
      const held = await keep(at);
      if (at.stops() === 0) return { at, held };
      await at.server.close();
    }
    throw new Error("the host idled out before anything could use it, five times over");
  }

  /** Long enough for a host that had nothing keeping it to have stopped more than once. */
  const outlast = () => pause(IDLE_MS * 3);

  it("stops once, and not before it has been idle for the whole time", async () => {
    const from = performance.now();
    const at = await host({ idleMs: IDLE_MS });
    await until(() => at.stops() === 1, "the idle stop");
    expect(performance.now() - from).toBeGreaterThanOrEqual(IDLE_MS);
    await outlast();
    expect(at.stops()).toBe(1);
  });

  it("stays while a window's stream is open", async () => {
    const { at, held: stream } = await kept({}, listen);
    await outlast();
    expect(at.stops()).toBe(0);
    await stream.close();
    await until(() => at.stops() === 1, "the idle stop");
  });

  it("stays while a request is unfinished", async () => {
    const held = dialog();
    // The answer is wrapped, because a promise handed back bare would be waited for here.
    const { at, held: picking } = await kept({ pickFolder: held.pickFolder }, async (at) => {
      const answer = pickFolder(at);
      await held.asked;
      return { answer };
    });
    await outlast();
    expect(at.stops()).toBe(0);
    held.letGo();
    expect((await picking.answer)?.status).toBe(200);
    await until(() => at.stops() === 1, "the idle stop");
  });

  it("starts its wait again when a client looks for it, and not for a caller with a stale token", async () => {
    // Asked for more often than the host waits, so a gap long enough to stop it can only mean the calls don't count.
    const ask = async (at: Started, once: () => Promise<unknown>) => {
      const from = performance.now();
      while (at.stops() === 0 && performance.now() - from < IDLE_MS * 4) {
        await once().catch(() => {});
        await pause(20);
      }
    };
    const { at } = await kept({}, healthOf);
    await ask(at, () => healthOf(at));
    expect(at.stops()).toBe(0);
    await until(() => at.stops() === 1, "the idle stop");

    const stale = await host({ idleMs: IDLE_MS });
    await ask(stale, () => call(stale, "an-older-host-gave-this", "GET", "/v1/ui/prefs"));
    expect(stale.stops()).toBe(1);
  });

  it("stays while a writer works", async () => {
    // The stream keeps the host until the writer has started, since starting one takes longer than the host waits.
    const { at, held } = await kept({}, async (at) => ({ stream: await listen(at), writer: await writerReview(at, true) }));
    await held.stream.close();
    await outlast();
    expect(at.stops()).toBe(0);

    at.bridge.finish(held.writer.thread);
    await at.server.service.pollAsks();
    await at.server.service.idle();
    await until(() => at.stops() === 1, "the idle stop");
  });
});
