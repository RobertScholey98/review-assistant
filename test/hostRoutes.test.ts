import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request } from "node:http";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { health } from "../src/core/http/agent";
import { local, type HostAttach, type HostIdentity, type HostShutdown } from "../src/core/http/local";
import type { UiPrefs } from "../src/core/prefs";
import { ok, type Result } from "../src/core/types";
import { apiFile, buildId, checkReviewHome, markHomeServed, packageVersion, readApi, writeApi } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { takeHostLock } from "../src/server/hostLock";
import { startServer, type ServerOptions } from "../src/server/index";
import { FakeRuntime } from "./fakeRuntime";
import { git, makeReviewedRepo, tempDir, until, type TestRepo } from "./helpers";
import { agent, bad, call, gate, good, seeded, ui, writerReview, type Ctx } from "./httpHarness";

const IDLE_MS = 200;
const STILL_WORKING = "An agent or a test run is still working. Wait for it to finish, or force the stop.";
const CLOSING = { status: 503, code: "unavailable", message: "revdoc is closing." };
const GONE = { status: 404, code: "not_found", message: "That host is no longer running here." };

/** What a build that finished since this code was loaded would have left in `dist/build-id`. Null leaves the file as it is. */
const built = vi.hoisted(() => ({ since: null as string | null }));
vi.mock("../src/server/appData", async (original) => {
  const real = await original<typeof import("../src/server/appData")>();
  return { ...real, buildId: () => built.since ?? real.buildId() };
});
afterEach(() => {
  built.since = null;
  vi.unstubAllEnvs();
});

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
async function start(options: Partial<Omit<ServerOptions, "bridge">> & { readonly asHost?: boolean; readonly idleMs?: number; readonly onStop?: () => void; readonly bridge?: FakeRuntime } = {}, home = tempDir("review-home-")): Promise<Started> {
  const { asHost = false, idleMs = 0, onStop, bridge = new FakeRuntime(), ...rest } = options;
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
  const server = await startServer({ home, bridge, trackerMs: 0, log: (line) => logged.push(line), ...(asHost && { host: { idleMs, stop, signal: new AbortController().signal } }), ...rest });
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

/** The host a home's `api.json` names now, which is how a caller says which host it means. */
function named(home: string): HostIdentity {
  const api = readApi(home);
  if (api === null) throw new Error("the home has no api.json");
  return { pid: api.pid, startedAt: api.startedAt };
}

/** Two hosts a caller could have read about before this one started: one with another pid, one with another start time. */
function others(home: string): readonly [string, HostIdentity][] {
  const here = named(home);
  return [
    ["another pid", { ...here, pid: here.pid + 1 }],
    ["another start time", { ...here, startedAt: new Date(Date.parse(here.startedAt) - 60_000).toISOString() }],
  ];
}

/** Bodies that leave out part of the host, give it as the wrong type, or add to it. */
function malformed(home: string): readonly Record<string, unknown>[] {
  const { pid, startedAt } = named(home);
  return [{}, { pid }, { startedAt }, { pid: String(pid), startedAt }, { pid, startedAt: Date.parse(startedAt) }, { pid: null, startedAt }, { pid, startedAt, window: 2 }];
}

const attach = (at: Started) => good(signed<HostAttach>(at, local.attach(named(at.home))));
const shutdown = (at: Started, force?: boolean) => signed<HostShutdown>(at, local.shutdown({ ...named(at.home), ...(force !== undefined && { force }) }));
const healthOf = (at: Started) => good(call<{ pid: number; version: string; build?: string; clients?: number }>(at, "", "GET", health().path));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A connection a test writes to by hand, for what `fetch` won't send. `answer` is everything that has come back. */
function wire(at: Started): { readonly socket: Socket; answer(): string } {
  const socket = connect(at.server.port, "127.0.0.1");
  opened.push(() => socket.destroy());
  socket.on("error", () => {});
  let answer = "";
  socket.on("data", (chunk) => (answer += chunk.toString()));
  return { socket, answer: () => answer };
}

const hostLine = (at: Started) => `Host: 127.0.0.1:${at.server.port}\r\n`;
/** The request that opens an event stream, as it goes over the wire. */
const streamRequest = (at: Started) => `GET /v1/ui/events HTTP/1.1\r\n${hostLine(at)}Authorization: Bearer ${at.server.uiToken}\r\n\r\n`;
/** The head of a signed call to a local route, as it goes over the wire. The caller ends it and sends the body. */
const signedHead = (at: Started, { path, body }: { readonly path: string; readonly body?: unknown }) =>
  `POST ${path} HTTP/1.1\r\n${hostLine(at)}x-review-grant: ${localSignature(at.home, path, body)}\r\nContent-Type: application/json\r\n`;

type Held = Pick<ReturnType<typeof gate>, "asked" | "letGo">;

/** A runtime that a test makes slow to say what a run answered, or whether a thread still runs. */
class SlowRuntime extends FakeRuntime {
  #answers: ReturnType<typeof gate> | null = null;
  #statuses: ReturnType<typeof gate> | null = null;

  /** Holds every answer asked for from now on until `letGo`. `asked` resolves once one has been asked for. */
  holdAnswers(): Held {
    return (this.#answers = gate());
  }

  /** Holds every status asked for from now on until `letGo`, and then can't reach the thread, as when its run was cut off meanwhile. */
  loseStatuses(): Held {
    return (this.#statuses = gate());
  }

  override async answer(...args: Parameters<FakeRuntime["answer"]>): ReturnType<FakeRuntime["answer"]> {
    await this.#answers?.wait();
    return super.answer(...args);
  }

  override async status(...args: Parameters<FakeRuntime["status"]>): ReturnType<FakeRuntime["status"]> {
    if (this.#statuses === null) return super.status(...args);
    await this.#statuses.wait();
    return { kind: "unreachable", error: "t3 did not answer within 5 s" };
  }
}

/** An open event stream. `heard` is everything it has sent so far. */
async function listen(at: Started): Promise<{ heard(): string; ended(): boolean; close(): Promise<void> }> {
  const abort = new AbortController();
  opened.push(() => abort.abort());
  const res = await fetch(`${at.url}/v1/ui/events`, { headers: { authorization: `Bearer ${at.server.uiToken}` }, signal: abort.signal });
  const reader = res.body!.getReader();
  let heard = "";
  let over = false;
  const ended = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) return;
      heard += decoder.decode(value, { stream: true });
    }
  })().finally(() => (over = true));
  await until(() => heard.includes(": connected"), "the stream to open");
  return {
    heard: () => heard,
    ended: () => over,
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
    const api = readApi(at.home);
    expect((await attach(at)).uiToken).toBe(first.uiToken);
    // A client tells one host from the next by its start time as well as its pid, so the file stays as it was written.
    expect(readApi(at.home)).toEqual(api);
    expect((await call<UiPrefs>(at, first.uiToken, "GET", "/v1/ui/prefs")).status).toBe(200);
  });

  it("refuses a call that isn't signed for this path and this body", async () => {
    const at = await start();
    const me = named(at.home);
    const { path, body } = local.attach(me);
    const refused = { status: 401, code: "unauthorized" };

    const bare = await fetch(`${at.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(bare.status).toBe(401);
    expect(await bare.json()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await bad(signed(at, { path, body }, localSignature(at.home, local.shutdown(me).path, body)))).toMatchObject(refused);
    expect(await bad(signed(at, { path, body }, localSignature(at.home, path, { ...me, pid: me.pid + 1 })))).toMatchObject(refused);
    // A signature is for a body, so a call that sends none has nothing it could cover.
    expect(await bad(call(at, "", "POST", path, undefined, localSignature(at.home, path, body)))).toMatchObject(refused);

    const once = localSignature(at.home, path, body);
    expect((await signed(at, { path, body }, once)).status).toBe(200);
    expect(await bad(signed(at, { path, body }, once))).toMatchObject(refused);

    for (const token of [at.server.uiToken, at.agentToken]) expect(await bad(call(at, token, "POST", path, body))).toMatchObject(refused);
  });

  it("refuses a signed call sent to another address or from another site's page", async () => {
    const at = await start();
    const { path, body } = local.attach(named(at.home));
    // `fetch` sets these two headers itself, so the call is made without it. A signature is good once, so each call has its own.
    const send = (headers: Record<string, string>) =>
      new Promise<{ status: number; result: Result<HostAttach> }>((done, reject) => {
        const req = request(
          { host: "127.0.0.1", port: at.server.port, path, method: "POST", headers: { "content-type": "application/json", "x-review-grant": localSignature(at.home, path, body), ...headers } },
          (res) => {
            let text = "";
            res.setEncoding("utf8").on("data", (chunk: string) => (text += chunk)).on("end", () => done({ status: res.statusCode ?? 0, result: JSON.parse(text) as Result<HostAttach> }));
          },
        );
        req.on("error", reject).end(JSON.stringify(body));
      });
    const here = `127.0.0.1:${at.server.port}`;

    expect(await bad(send({ host: "revdoc.example" }))).toEqual({ status: 401, code: "unauthorized", message: "unexpected Host header" });
    expect(await bad(send({ host: `127.0.0.1:${at.server.port + 1}` }))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(await bad(send({ host: here, origin: "https://revdoc.example" }))).toEqual({ status: 401, code: "unauthorized", message: "cross-origin requests are refused" });
    expect(await bad(send({ host: here, origin: `https://${here}` }))).toMatchObject({ status: 401, code: "unauthorized" });
    // The same call from the server's own page is taken, so it was the headers that were refused.
    expect((await good(send({ host: here, origin: `http://${here}` }))).uiToken).toBe(at.server.uiToken);
  });

  it("takes nothing but the host it means, and no more than a few kilobytes", async () => {
    const at = await start();
    const { path } = local.attach(named(at.home));
    for (const body of malformed(at.home)) expect(await bad(signed(at, { path, body })), JSON.stringify(body)).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(signed(at, { path, body: { padding: "x".repeat(8 * 1024) } }))).toEqual({ status: 400, code: "usage", message: "the request body is over 4 KB" });
  });

  it("tells a caller that means another host that it is gone, and gives it no address or token", async () => {
    const at = await start();
    const { path } = local.attach(named(at.home));
    // The whole answer is compared, so that nothing of this host comes with the refusal.
    for (const [which, body] of others(at.home))
      expect(await signed(at, { path, body }), which).toEqual({ status: 404, result: { ok: false, error: { code: "not_found", message: GONE.message } } });
    // The same host still answers a caller that means it.
    expect((await attach(at)).uiToken).toBe(at.server.uiToken);
  });
});

describe("stopping a host", () => {
  it("is unavailable from a server that no host process runs", async () => {
    const at = await start();
    expect(await bad(shutdown(at, true))).toEqual({ status: 503, code: "unavailable", message: "This server stops with the app that runs it." });
    // A caller that means another host isn't told what this one is.
    for (const [which, other] of others(at.home)) expect(await bad(signed(at, local.shutdown({ ...other, force: true }))), which).toEqual(GONE);
    expect((await healthOf(at)).pid).toBe(process.pid);
  });

  it("takes nothing but the host it means and a force that is true or false, and stops nothing for anything else", async () => {
    const at = await host();
    await at.server.service.idle();
    const me = named(at.home);
    const { path } = local.shutdown(me);
    const [, other] = others(at.home)[0]!;
    const bodies = [
      ...malformed(at.home),
      ...[{ force: true, now: true }, { when: "now" }, { force: "true" }, { force: 1 }, { force: null }].map((rest) => ({ ...me, ...rest })),
      // A body that is wrong is called wrong, whichever host it names.
      { ...other, force: true, now: true },
      // What a caller sent before it had to say which host it meant.
      { force: true },
    ];
    for (const body of bodies) expect(await bad(signed(at, { path, body })), JSON.stringify(body)).toMatchObject({ status: 400, code: "usage" });
    // A stop that had been accepted would turn this away, and it is the accepting that asks for the stop.
    expect((await healthOf(at)).pid).toBe(process.pid);
    expect(at.stops()).toBe(0);
  });

  it("stops nothing for a caller that means another host, forced or not, and then stops for one that means it", async () => {
    const at = await host();
    await at.server.service.idle();
    for (const [which, other] of others(at.home))
      for (const force of [undefined, false, true])
        expect(await bad(signed(at, local.shutdown({ ...other, ...(force !== undefined && { force }) }))), `${which}, force ${force}`).toEqual(GONE);
    // A stop that had been accepted would turn this away, and it is the accepting that asks for the stop.
    expect((await healthOf(at)).pid).toBe(process.pid);
    expect(at.stops()).toBe(0);

    expect(await good(shutdown(at))).toEqual({ stopping: true });
    await until(() => at.stops() === 1, "the stop");
  });

  it("says nothing about the work in hand to a caller that means another host", async () => {
    const at = await host();
    await writerReview(at, true);
    for (const [which, other] of others(at.home)) {
      // Whether this host is busy is for a caller that means it. One that forces the stop mustn't cut the writer off either.
      expect(await bad(signed(at, local.shutdown(other))), which).toEqual(GONE);
      expect(await bad(signed(at, local.shutdown({ ...other, force: true }))), which).toEqual(GONE);
    }
    expect(at.server.service.active()).toBe(true);
    expect(at.stops()).toBe(0);
    // The caller that means this host is the one told about the writer.
    expect(await bad(shutdown(at))).toEqual({ status: 409, code: "invalid_action", message: STILL_WORKING });

    expect(await good(shutdown(at, true))).toEqual({ stopping: true });
    await until(() => at.stops() === 1, "the stop");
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

    expect(await bad(call(at, "", "GET", health().path))).toEqual(CLOSING);
    expect(await bad(ui(at, "GET", "/v1/ui/prefs"))).toEqual(CLOSING);
    expect(await bad(shutdown(at, true))).toEqual(CLOSING);
    // Closing is said before a body is read, so a caller that means another host hears it too.
    expect(await bad(signed(at, local.shutdown({ ...others(at.home)[0]![1], force: true })))).toEqual(CLOSING);
    expect((await fetch(`${at.url}/v1/ui/events`, { headers: { authorization: `Bearer ${at.server.uiToken}` } })).status).toBe(503);
    // A stop that doesn't hear its answer leave goes ahead a second after it was accepted. That one must not come as well.
    await pause(1500);
    expect(at.stops()).toBe(1);
  });

  it("starts no writer once a stop is accepted, though the answer that would start one is read just after", async () => {
    const bridge = new SlowRuntime();
    const at = await host({ bridge });
    const { service } = at.server;
    const id = await seeded(at);
    const done = <T>(result: Result<T>): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    };
    // A request for a change, sent as the window sends it. A planner reads it first, and its answer starts the writer.
    done(await service.startChain(id, { about: { kind: "review" }, text: "Rename the constant" }, "request"));
    done(await service.act(id, { kind: "send_round", operation: randomUUID(), batchToken: done(await service.view(id)).batchToken }));
    await service.idle();
    const planner = bridge.started.at(-1)!;
    expect(planner.title).toBe("Plan change requests");

    const answer = bridge.holdAnswers();
    bridge.finish(planner.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
    // The tracker reads sessions this way. It finds the planner's run ended, and what the run said is still on its way.
    const reading = service.pollAsks();
    await answer.asked;
    const started = bridge.started.length;

    // The stop's answer waits behind the stream, so the stop itself comes a second later. That is the gap a writer could start in.
    const { path, body } = local.shutdown(named(at.home));
    const text = JSON.stringify(body);
    wire(at).socket.write(`${streamRequest(at)}${signedHead(at, { path, body })}Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
    // Its own answer can't be read, so that it was accepted shows in what everyone else is told.
    await until(async () => (await call(at, "", "GET", health().path)).status === 503, "the stop to be accepted");

    answer.letGo();
    await reading;
    await service.idle();
    await until(() => at.stops() === 1, "the stop");
    expect(bridge.started.length).toBe(started);
  });

  it("starts nothing more from the tick in which it is asked to close, before anything else has closed", async () => {
    // A signal and an idle exit both end in this call.
    const at = await host();
    const { service } = at.server;
    await writerReview(at, true);
    expect(service.active()).toBe(true);
    const closing = at.server.close();
    // A closed service says that nothing is active. Nothing else can have run yet.
    expect(service.active()).toBe(false);
    await closing;
  });

  it("tells a call whose body the stop cut short that it is closing, and not that the call was wrong", async () => {
    const at = await host();
    await at.server.service.idle();
    const fromWindow = `POST /v1/ui/pick-folder HTTP/1.1\r\n${hostLine(at)}Authorization: Bearer ${at.server.uiToken}\r\nContent-Type: application/json\r\n`;
    // A signed call that has sent half its body, one that has sent none of it, and a window's call that has sent
    // half. Each ends its body there once the stop is accepted.
    const callers = ([[signedHead(at, local.attach(named(at.home))), "{"], [signedHead(at, local.attach(named(at.home))), ""], [fromWindow, "{"]] as const).map(([head, sent]) => {
      const caller = wire(at);
      // The server says to go on once it has taken the request, so the stop below finds it waiting for its body.
      caller.socket.write(`${head}Transfer-Encoding: chunked\r\nExpect: 100-continue\r\n\r\n${sent === "" ? "" : `${sent.length}\r\n${sent}\r\n`}`);
      return caller;
    });
    for (const caller of callers) await until(() => caller.answer().includes("100 Continue"), "the server to take the request");
    expect(await good(shutdown(at))).toEqual({ stopping: true });
    for (const caller of callers) {
      caller.socket.write("0\r\n\r\n");
      await until(() => /HTTP\/1\.1 [2-5]/.test(caller.answer()) && caller.answer().includes('"ok"'), "the call to be answered");
      expect(caller.answer()).toContain("HTTP/1.1 503");
      expect(caller.answer()).toContain("revdoc is closing.");
    }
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

  it("tells a writer whose run was being checked when the stop was accepted that it is closing", async () => {
    const bridge = new SlowRuntime();
    const at = await host({ bridge });
    const { id, thread } = await writerReview(at, true);
    const checking = bridge.loseStatuses();
    const replying = agent(at, "POST", `/v1/agent/reviews/${id}/reply`, { thread, chain: 1, text: "Done." });
    await checking.asked;
    expect(await good(shutdown(at, true))).toEqual({ stopping: true });
    // The run can't be read any more. That would be a writer with no run, were the stop not the reason.
    checking.letGo();
    expect(await bad(replying)).toEqual(CLOSING);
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
    const { path, body } = local.shutdown(named(at.home));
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
    const { path, body } = local.shutdown(named(at.home));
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

  it("counts out a stream that waited behind another when their connection drops", async () => {
    const at = await start();
    const { socket } = wire(at);
    socket.write(streamRequest(at) + streamRequest(at));
    await until(async () => (await healthOf(at)).clients === 2, "both streams to open");
    socket.destroy();
    await until(async () => (await healthOf(at)).clients === 0, "both streams to be counted out");
  });

  it("names the build its code was loaded from, though another is built while it waits for the home", async () => {
    const home = tempDir("review-home-");
    const loaded = buildId();
    const held = await takeHostLock(home);
    opened.push(() => held.release());
    const starting = start({}, home);
    built.since = "built-during-the-wait";
    held.release();
    const at = await starting;
    expect(readApi(home)?.build).toBe(loaded);
    expect((await healthOf(at)).build).toBe(loaded);
  });

  it.skipIf(process.platform === "win32")("lets nobody but its owner read api.json, which holds the agent token", async () => {
    const home = tempDir("review-home-");
    const first = await start({}, home);
    expect(statSync(apiFile(home)).mode & 0o777).toBe(0o600);
    await first.server.close();

    // An earlier version left the file open to every account, and a process that died with this pid could have left
    // its temp file so too. `chmod` sets the mode whatever this process's umask is.
    const temp = `${apiFile(home)}.${process.pid}.tmp`;
    writeFileSync(temp, "{}");
    for (const file of [apiFile(home), temp]) chmodSync(file, 0o644);
    const second = await start({}, home);
    expect(readApi(home)?.agentToken).toBe(second.agentToken);
    expect(statSync(apiFile(home)).mode & 0o777).toBe(0o600);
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

  it("writes no api.json and gives the home back when the stop comes during its start", async () => {
    const home = tempDir("review-home-");
    const stop = new AbortController();
    const reason = new Error("the start was stopped");
    const starting = startServer({
      home,
      bridge: new FakeRuntime(),
      trackerMs: 0,
      host: { idleMs: 0, stop: () => {}, signal: stop.signal },
      // The settings are handed over once the home is taken and before the server listens.
      onSettings: () => stop.abort(reason),
    });
    await expect(starting).rejects.toBe(reason);
    expect(readApi(home)).toBeNull();
    const next = await start({}, home);
    expect((await healthOf(next)).pid).toBe(process.pid);
  });

  it("keeps its port until everything else has closed, and says there that it is closing", async () => {
    const bridge = new FakeRuntime();
    const at = await host({ bridge });
    const { port } = at.server;
    // A close stops a setup suggestion that is at work, and here the runtime is slow to do it.
    const slow = gate();
    opened.push(slow.letGo);
    const control = bridge.control.bind(bridge);
    bridge.control = async (...args: Parameters<typeof control>) => {
      await slow.wait();
      return control(...args);
    };
    expect((await at.server.service.suggestSetup(at.repo.root)).ok).toBe(true);
    await at.server.service.idle();
    const stream = await listen(at);

    let over = false;
    const closing = at.server.close().then(() => (over = true));
    await slow.asked;
    expect(await bad(call(at, "", "GET", health().path))).toEqual(CLOSING);
    expect(await bad(ui(at, "POST", "/v1/ui/prefs", { inOrder: true }))).toEqual(CLOSING);
    await until(() => stream.ended(), "the stream to end");
    /** What another program gets when it asks for the port: null, or why it can't have it. */
    const ask = () =>
      new Promise<string | null>((done) => {
        const other = createServer();
        other.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
        other.listen(port, "127.0.0.1", () => other.close(() => done(null)));
      });
    expect(await ask()).toBe("EADDRINUSE");
    expect(over).toBe(false);

    slow.letGo();
    await closing;
    expect(await ask()).toBeNull();
    const next = await host({}, at.home);
    expect(next.server.port).toBe(port);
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

describe("the marker of a home that a server has", () => {
  const MARKED = `private-host ${process.pid}`;
  const marker = (home: string): string => readFileSync(join(home, "runtime-mode"), "utf8");
  const plain = (home: string) => startServer({ home, bridge: new FakeRuntime(), trackerMs: 0, log: () => {} });
  /** What a home holds beside the lock's file and the journal SQLite keeps with it while the lock is held. */
  const beside = (home: string): string[] => readdirSync(home).filter((name) => !name.startsWith("host-lock.db")).sort();
  /** Some process that is alive and isn't this one. */
  const another = process.ppid;

  /** A home that a server has had before, and that no server has now. */
  async function usedHome(): Promise<string> {
    const home = tempDir("review-home-");
    await (await plain(home)).close();
    return home;
  }

  /** A server that answers every question with `pid`, and with nothing at all for null. `onAsked` runs before each answer. */
  async function answering(pid: number | null, onAsked = () => {}): Promise<{ readonly port: number; asked(): number }> {
    let asked = 0;
    const server = createHttpServer((_req, res) => {
      asked += 1;
      onAsked();
      if (pid !== null) res.end(JSON.stringify({ ok: true, data: { pid } }));
    });
    opened.push(() => {
      server.close();
      server.closeAllConnections();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    return { port: (server.address() as AddressInfo).port, asked: () => asked };
  }

  /**
   * A home whose `api.json` is stale, and an older app that comes up on it while a start asks after the server the file
   * names: by the time that question is answered, the file names the older app. It answers with `pid`.
   */
  async function comesUpLate(home: string, pid: number | null) {
    const name = (port: number) => writeApi(home, { port, agentToken: "agent", pid: another, version: "0.0.0", startedAt: new Date().toISOString() });
    checkReviewHome(home, true);
    const older = await answering(pid);
    // Another program has the port of the server that is gone.
    const stale = await answering(0, () => name(older.port));
    name(stale.port);
    return { older, stale };
  }

  it("names the server's process for as long as it has the home, and frees the home when it closes", async () => {
    // Not even the folder is there yet.
    const home = join(tempDir("review-home-"), "new");
    for (const begin of [start, host]) {
      const at = await begin({}, home);
      // This is all that keeps out an app older than the host split: it takes a home whose marker reads exactly
      // "private", and it looks at nothing else.
      expect(marker(home)).not.toBe("private");
      expect(marker(home)).toBe(MARKED);
      await at.server.close();
      expect(marker(home)).toBe("private");
    }
  });

  it("frees the home when a start fails after it marked the home", async () => {
    const home = tempDir("review-home-");
    let seen = "";
    const failing = startServer({
      home,
      bridge: new FakeRuntime(),
      trackerMs: 0,
      onSettings: () => {
        seen = marker(home);
        throw new Error("The window couldn't take the settings.");
      },
    });
    await expect(failing).rejects.toThrow("The window couldn't take the settings.");
    // The database was open by then, so the home was marked first.
    expect(seen).toBe(MARKED);
    expect(marker(home)).toBe("private");
  });

  it("frees the home when the stop comes during a start that had marked it", async () => {
    const home = tempDir("review-home-");
    const stop = new AbortController();
    const reason = new Error("the start was stopped");
    let seen = "";
    const starting = startServer({
      home,
      bridge: new FakeRuntime(),
      trackerMs: 0,
      host: { idleMs: 0, stop: () => {}, signal: stop.signal },
      onSettings: () => {
        seen = marker(home);
        stop.abort(reason);
      },
    });
    await expect(starting).rejects.toBe(reason);
    expect(seen).toBe(MARKED);
    expect(marker(home)).toBe("private");
  });

  it("stays marked when a part of the close failed, and lets the next server have the home all the same", async () => {
    const home = tempDir("review-home-");
    const server = await startServer({
      home,
      bridge: new FakeRuntime(),
      trackerMs: 0,
      log: () => {},
      advisory: () => ({
        handle: async () => ok({}),
        close: () => {
          throw new Error("the advisory service broke");
        },
      }),
    });
    await expect(server.close()).rejects.toThrow("the advisory service broke");
    // Something of that server may still be at work in the home, as after a crash, so an older app is kept out.
    expect(marker(home)).toBe(MARKED);

    const next = await start({}, home);
    await next.server.close();
    expect(marker(home)).toBe("private");
  });

  it("takes a home that a server left marked when it died, and frees it on closing", async () => {
    const home = await usedHome();
    writeFileSync(join(home, "runtime-mode"), `private-host ${another}`);
    const at = await start({}, home);
    expect(marker(home)).toBe(MARKED);
    await at.server.close();
    expect(marker(home)).toBe("private");
  });

  it("writes nothing to a home that isn't this runtime's, not even the lock's file", async () => {
    const foreign: readonly (readonly [string, string])[] = [
      // From before private profiles: a database or a running server, and no marker.
      ["review.db", "legacy"],
      ["api.json", "legacy"],
      // Another runtime's marker, and markers that only look like this one's.
      ["runtime-mode", "external"],
      ["runtime-mode", ""],
      ["runtime-mode", "private\n"],
      ["runtime-mode", "private-host"],
      ["runtime-mode", "private-host "],
      ["runtime-mode", `private-host ${process.pid}\n`],
      ["runtime-mode", `private-host ${process.pid} 2`],
      ["runtime-mode", "private-host -1"],
      ["runtime-mode", "private-host 1e3"],
    ];
    for (const [name, text] of foreign) {
      const home = tempDir("review-home-");
      writeFileSync(join(home, name), text);
      await expect(plain(home), JSON.stringify(text)).rejects.toThrow("This revdoc home belongs to a different runtime. Use a separate REVIEW_HOME.");
      expect(readdirSync(home)).toEqual([name]);
      expect(readFileSync(join(home, name), "utf8")).toBe(text);
    }
  });

  it("writes nothing when a retired runtime is asked for, to a new home or to a used one", async () => {
    const fresh = join(tempDir("review-home-"), "new");
    const used = await usedHome();
    const before = readdirSync(used).sort();
    vi.stubEnv("REVIEW_RUNTIME", "external");
    for (const home of [fresh, used]) await expect(plain(home)).rejects.toThrow("revdoc uses its own runtime. Unset REVIEW_RUNTIME and try again.");
    expect(existsSync(fresh)).toBe(false);
    expect(readdirSync(used).sort()).toEqual(before);
    expect(marker(used)).toBe("private");
  });

  it("names the one server that runs when two start at once on a new home", async () => {
    const home = join(tempDir("review-home-"), "new");
    const both = await Promise.allSettled([plain(home), plain(home)]);
    const running = both.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
    for (const server of running) opened.push(() => server.close());
    expect(both.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((one) => one.status === "rejected")?.reason).toMatchObject({ message: `revdoc is already running for this home (process ${process.pid}, port ${running[0]!.port}).` });
    // The start that was refused has cleaned up by now, and it must not have freed the home under the other.
    expect(marker(home)).toBe(MARKED);
    await running[0]!.close();
    expect(marker(home)).toBe("private");
  });

  it("writes nothing to a new home while another server holds its lock", async () => {
    const home = tempDir("review-home-");
    const held = await takeHostLock(home);
    opened.push(() => held.release());
    const stop = new AbortController();
    const reason = new Error("the start was stopped");
    const starting = startServer({ home, bridge: new FakeRuntime(), trackerMs: 0, host: { idleMs: 0, stop: () => {}, signal: stop.signal } });
    starting.catch(() => {});
    // Long enough for the start to have asked for the lock more than once.
    await pause(500);
    // A marker written here would be written over the one of the server that holds the lock.
    expect(beside(home)).toEqual([]);
    stop.abort(reason);
    await expect(starting).rejects.toBe(reason);
    expect(beside(home)).toEqual([]);
  });

  it("refuses a home that became another runtime's while the start waited for its lock", async () => {
    const home = await usedHome();
    const held = await takeHostLock(home);
    opened.push(() => held.release());
    const starting = plain(home);
    starting.catch(() => {});
    await pause(300);
    // The folder was swapped for another runtime's while the server that had it was closing.
    writeFileSync(join(home, "runtime-mode"), "external");
    const before = beside(home);
    held.release();
    await expect(starting).rejects.toThrow("This revdoc home belongs to a different runtime. Use a separate REVIEW_HOME.");
    expect(marker(home)).toBe("external");
    expect(beside(home)).toEqual(before);
  });

  it("leaves a marker alone on closing when another server has marked the home since", async () => {
    const at = await start();
    // The home was moved away and a new one made at its path, which another host then took.
    const theirs = `private-host ${another}`;
    writeFileSync(join(at.home, "runtime-mode"), theirs);
    await at.server.close();
    expect(marker(at.home)).toBe(theirs);
  });

  // Windows doesn't let go of a folder whose files are open.
  it.skipIf(process.platform === "win32")("closes without a failure when its home was deleted, and doesn't make the home again", async () => {
    const at = await start();
    rmSync(at.home, { recursive: true });
    await at.server.close();
    expect(existsSync(at.home)).toBe(false);
  });

  // Windows refuses to replace a file that a reader has open. Here the folder refuses it instead, for a moment.
  it.skipIf(process.platform === "win32")("tries again when the marker can't be put in place at first", async () => {
    const home = await usedHome();
    // Left by a start that was cut off. It is written over, which a folder that takes no new files still allows.
    writeFileSync(join(home, "runtime-mode.tmp"), "");
    chmodSync(home, 0o555);
    opened.push(() => chmodSync(home, 0o755));
    const marking = markHomeServed(home);
    await pause(120);
    expect(marker(home)).toBe("private");
    chmodSync(home, 0o755);
    const free = await marking;
    expect(marker(home)).toBe(MARKED);
    await free();
    expect(marker(home)).toBe("private");
  });

  it.skipIf(process.platform === "win32")("fails the start when the marker can't be put in place at all, and leaves the one that was there", async () => {
    const home = await usedHome();
    writeFileSync(join(home, "runtime-mode.tmp"), "");
    chmodSync(home, 0o555);
    opened.push(() => chmodSync(home, 0o755));
    const started = performance.now();
    await expect(markHomeServed(home)).rejects.toMatchObject({ code: "EACCES" });
    // It gave the reader time to finish, and it didn't wait for ever.
    expect(performance.now() - started).toBeGreaterThan(500);
    expect(marker(home)).toBe("private");
  });

  it("finds a server that came up after the start first asked, and frees the home it had just marked", async () => {
    const home = tempDir("review-home-");
    const { older, stale } = await comesUpLate(home, another);

    await expect(plain(home)).rejects.toThrow(`revdoc is already running for this home (process ${another}, port ${older.port}).`);
    expect([stale.asked(), older.asked()]).toEqual([1, 1]);
    expect(marker(home)).toBe("private");
    // Nothing of the home was opened, and the older server's file still stands.
    expect(readdirSync(home).sort()).toEqual(["api.json", "host-lock.db", "runtime-mode"]);
    expect(readApi(home)?.port).toBe(older.port);
  });

  it("refuses a home whose server came up after the start first asked and is too busy to answer", async () => {
    const home = tempDir("review-home-");
    const { older, stale } = await comesUpLate(home, null);

    await expect(plain(home)).rejects.toThrow("Another revdoc process has this home and isn't answering. Quit it, then try again.");
    expect([stale.asked(), older.asked()]).toEqual([1, 1]);
    expect(marker(home)).toBe("private");
    expect(readdirSync(home).sort()).toEqual(["api.json", "host-lock.db", "runtime-mode"]);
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

  it("stops though a request was left waiting behind a stream on a connection that dropped", async () => {
    const { at, held: socket } = await kept({}, async (at) => {
      const { socket } = wire(at);
      socket.write(`${streamRequest(at)}GET ${health().path} HTTP/1.1\r\n${hostLine(at)}\r\n`);
      await until(async () => (await healthOf(at)).clients === 1, "the stream to open");
      return socket;
    });
    socket.destroy();
    await until(() => at.stops() === 1, "the idle stop");
  });

  it("stays while a request is unfinished, though an earlier one was cut off in the middle of its body", async () => {
    /** A window's call that has sent half its body, which the server has taken. */
    const half = async (at: Started): Promise<Socket> => {
      const caller = wire(at);
      caller.socket.write(`POST /v1/ui/prefs HTTP/1.1\r\n${hostLine(at)}Authorization: Bearer ${at.server.uiToken}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n{`);
      await until(() => caller.answer().includes("100 Continue"), "the server to take the request");
      return caller.socket;
    };
    // The stream keeps the host while the first call comes and goes, and the second is what keeps it after that.
    const { at, held } = await kept({}, async (at) => {
      const stream = await listen(at);
      const first = await half(at);
      first.destroy();
      await pause(50);
      return { stream, second: await half(at) };
    });
    await held.stream.close();
    await outlast();
    expect(at.stops()).toBe(0);
    held.second.destroy();
    await until(() => at.stops() === 1, "the idle stop");
  });

  it("stays while the body of a signed call is still arriving, and then answers the call", async () => {
    const { at, held } = await kept({}, async (at) => {
      // Each start is another host, so the body is made for the one that was started.
      const attaching = local.attach(named(at.home));
      const text = JSON.stringify(attaching.body);
      const caller = wire(at);
      // The server says to go on once it has taken the request, and here it gets half the body with that.
      caller.socket.write(`${signedHead(at, attaching)}Content-Length: ${Buffer.byteLength(text)}\r\nExpect: 100-continue\r\n\r\n${text.slice(0, 1)}`);
      await until(() => caller.answer().includes("100 Continue"), "the server to take the request");
      return { caller, rest: text.slice(1) };
    });
    const { caller } = held;
    await outlast();
    expect(at.stops()).toBe(0);
    caller.socket.write(held.rest);
    await until(() => caller.answer().includes(`"uiToken":"${at.server.uiToken}"`), "the answer");
    expect(caller.answer()).toContain("HTTP/1.1 200");
    await until(() => at.stops() === 1, "the idle stop");
  });

  it("starts its wait again when a client looks for it, and not for a caller with a stale token", async () => {
    /** Calls over and over for longer than the host waits, or until it stops. Answers the longest time between two calls. */
    const ask = async (at: Started, once: () => Promise<unknown>): Promise<number> => {
      const from = performance.now();
      let last = from;
      let longest = 0;
      while (at.stops() === 0 && last - from < IDLE_MS * 4) {
        await once().catch(() => {});
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
        await pause(20);
      }
      return longest;
    };
    let stayed: Started | null = null;
    for (let attempt = 0; attempt < 5 && stayed === null; attempt += 1) {
      const { at } = await kept({}, healthOf);
      const longest = await ask(at, () => healthOf(at));
      if (at.stops() === 0) stayed = at;
      // A slow machine can leave a gap that the host is right to stop in. Without one, it stopped under a client.
      else expect(longest).toBeGreaterThan(IDLE_MS / 2);
    }
    if (stayed === null) throw new Error("the calls came too far apart to show anything, five times over");
    await until(() => stayed.stops() === 1, "the idle stop");

    const stale = await host({ idleMs: IDLE_MS });
    await until(async () => {
      await call(stale, "an-older-host-gave-this", "GET", "/v1/ui/prefs").catch(() => {});
      return stale.stops() === 1;
    }, "the idle stop");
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
