import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { HostAttach } from "../src/core/http/local";
import { fail, ok } from "../src/core/types";
import { attachDesktop, keepHost, olderApp, stillThere, type AskRestart, type HostClient, type Outcome } from "../src/electron/hostLink";
import type { ApiInfo } from "../src/server/appData";

const home = "/nowhere/revdoc-home";
const OLDER = "An older version of revdoc is running, and its server closes with its window, so this version can't use it. Quit the older one, then open revdoc again.";
const KEEPS_STARTING = "Another copy of revdoc keeps starting its own server. Quit it, then try again.";

type Running = { pid: number; port: number; build?: string; host?: boolean; busy: boolean; startedAt?: string };

const addressOf = (h: Running): HostAttach => ({ url: `http://127.0.0.1:${h.port}/#ui=token-${h.pid}`, uiToken: `token-${h.pid}`, port: h.port, build: h.build ?? "" });

const infoOf = ({ pid, port, build, host = true, startedAt = "2026-12-31T09:00:00.000Z" }: Running): ApiInfo =>
  ({ port, agentToken: "agent", pid, version: "2.1.0", startedAt, host, ...(build === undefined ? {} : { build }) });

/** One home as a host client sees it: at most one server, which refuses to stop while it is busy unless forced. */
function world(first: Partial<Running> | null) {
  const sent: string[] = [];
  const state = { running: null as Running | null, starts: "new" };
  let pids = 100;
  const start = (over: Partial<Running> = {}): Running => {
    pids += 1;
    return (state.running = { pid: pids, port: 4000 + pids, build: state.starts, host: true, busy: false, ...over });
  };
  if (first !== null) start(first);
  /** Only a host says that it is one. */
  const info = (h: Running): ApiInfo => ({ ...infoOf(h), host: h.host });
  const client: { [K in keyof HostClient]: Mock<HostClient[K]> } = {
    connectHost: vi.fn(async (options = {}) => {
      sent.push(options.start === false ? "look" : "connect");
      if (state.running === null && options.start !== false) start();
      return state.running === null ? { code: "unavailable", message: "No server is running." } : info(state.running);
    }),
    attachHost: vi.fn(async (_home, api) => {
      sent.push(`attach:${api.pid}`);
      return state.running?.pid === api.pid ? ok(addressOf(state.running)) : fail("unavailable", "The server didn't answer.");
    }),
    stopHost: vi.fn(async (_home, api, options = {}) => {
      sent.push(`${options.force ? "force" : "stop"}:${api.pid}`);
      if (state.running?.pid !== api.pid) return fail("unavailable", "The server didn't answer.");
      if (state.running.busy && !options.force) return fail("invalid_action", "A writer is still working.");
      state.running = null;
      return ok(null);
    }),
  };
  return { client, sent, state, start };
}

/** The question as Electron shows it: closed by its signal, it answers as if the user had cancelled. */
function question() {
  let resolve: (said: "restart" | "quit") => void = () => {};
  let signal: AbortSignal | undefined;
  const ask = vi.fn<AskRestart>(given => new Promise(done => {
    signal = given;
    resolve = done;
    given.addEventListener("abort", () => done("quit"));
  }));
  return { ask, answer: (said: "restart" | "quit") => resolve(said), closed: () => signal?.aborted === true };
}

const attached = (h: Running): Outcome => ({ kind: "attached", host: { api: infoOf(h), address: addressOf(h) } });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Long enough for every pause between rounds, and too short for a standing question to look again. */
const rounds = async <T>(result: Promise<T>): Promise<T> => {
  await pass(3 * 250);
  return result;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("attaching the desktop to the home's host", () => {
  const run = (w: ReturnType<typeof world>, q = question(), build: () => string = () => "new") =>
    attachDesktop({ home, build, client: w.client, ask: q.ask });

  it("takes the address of a healthy host of its own build", async () => {
    const w = world({});
    const q = question();
    expect(await run(w, q)).toEqual({
      kind: "attached",
      host: { api: infoOf(w.state.running!), address: { url: "http://127.0.0.1:4101/#ui=token-101", uiToken: "token-101", port: 4101, build: "new" } },
    });
    expect(w.sent).toEqual(["connect", "attach:101"]);
    expect(w.client.connectHost).toHaveBeenCalledWith({ home });
    expect(q.ask).not.toHaveBeenCalled();
  });

  it("starts a host when none is running", async () => {
    const w = world(null);
    expect(await run(w)).toEqual(attached(w.state.running!));
    expect(w.sent).toEqual(["connect", "attach:101"]);
  });

  it("ends with the client's words when no host can be reached", async () => {
    const w = world(null);
    w.client.connectHost.mockResolvedValueOnce({ code: "unavailable", message: "revdoc's server didn't start. Look in server.log." });
    expect(await run(w)).toEqual({ kind: "failed", message: "revdoc's server didn't start. Look in server.log." });
    expect(w.client.connectHost).toHaveBeenCalledTimes(1);
    expect(w.client.attachHost).not.toHaveBeenCalled();
  });

  it("neither attaches to an older app's server nor stops it", async () => {
    for (const older of [{ host: undefined, build: undefined }, { host: false, build: "old" }, { host: undefined, build: "new" }]) {
      const w = world(older);
      expect(await run(w), JSON.stringify(older)).toEqual({ kind: "failed", message: OLDER });
      expect(w.sent).toEqual(["connect"]);
      expect(w.state.running?.pid).toBe(101);
    }
  });

  it("replaces a host of another build that stops at once, without asking", async () => {
    const w = world({ build: "old" });
    const q = question();
    expect(await rounds(run(w, q))).toEqual(attached(w.state.running!));
    expect(w.sent).toEqual(["connect", "stop:101", "connect", "attach:102"]);
    expect(w.client.stopHost).toHaveBeenCalledWith(home, expect.objectContaining({ pid: 101, build: "old" }));
    expect(q.ask).not.toHaveBeenCalled();
  });

  it("asks once while the other build is working, and closes the question itself when the work ends", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(2 * 2000);
    expect(w.sent).toEqual(["connect", "stop:101", "look", "stop:101", "look", "stop:101"]);
    expect(q.closed()).toBe(false);

    w.state.running!.busy = false;
    await pass(2000);
    expect(q.closed()).toBe(true);
    // The closed question answers like Quit, and that answer is nobody's.
    expect(await rounds(result)).toEqual(attached(w.state.running!));
    expect(w.state.running!.pid).toBe(102);
    expect(q.ask).toHaveBeenCalledTimes(1);
    expect(w.sent.some(call => call.startsWith("force"))).toBe(false);
  });

  it("forces the stop exactly once, and only after the user says restart", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(3 * 2000);
    expect(w.sent.some(call => call.startsWith("force"))).toBe(false);

    const before = w.sent.length;
    q.answer("restart");
    expect(await rounds(result)).toEqual(attached(w.state.running!));
    // It looks again first, so the force goes to the host that was asked about.
    expect(w.sent.slice(before)).toEqual(["look", "force:101", "connect", "attach:102"]);
    expect(w.client.stopHost).toHaveBeenLastCalledWith(home, expect.objectContaining({ pid: 101 }), { force: true });
  });

  it("leaves the working host alone when the user quits", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(2000);
    q.answer("quit");
    expect(await result).toEqual({ kind: "quit" });
    expect(w.sent.some(call => call.startsWith("force"))).toBe(false);
    expect(w.state.running).toMatchObject({ pid: 101, busy: true });
  });

  it("closes the question and sends nothing to a host that took the other's place while it stood", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(0);
    expect(q.ask).toHaveBeenCalledTimes(1);

    const next = w.start({ build: "new", busy: true });
    await pass(2000);
    expect(q.closed()).toBe(true);
    expect(await rounds(result)).toEqual(attached(next));
    expect(w.sent).toEqual(["connect", "stop:101", "look", "connect", "attach:102"]);
  });

  it("does not force a host that took the other's place before the user said restart", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(0);
    const next = w.start({ build: "new", busy: true });
    q.answer("restart");
    expect(await rounds(result)).toEqual(attached(next));
    expect(w.sent).toEqual(["connect", "stop:101", "look", "connect", "attach:102"]);
  });

  it("does not force a new host that was given the other's process id and port", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(0);
    const next = w.start({ pid: 101, port: w.state.running!.port, build: "new", busy: true, startedAt: "2026-12-31T10:00:00.000Z" });
    q.answer("restart");
    expect(await rounds(result)).toEqual(attached(next));
    expect(w.sent).toEqual(["connect", "stop:101", "look", "connect", "attach:101"]);
  });

  it("does not force a host that has gone by the time the user says restart", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const result = run(w, q);
    await pass(0);
    w.state.running = null;
    q.answer("restart");
    expect(await rounds(result)).toEqual(attached(w.state.running!));
    expect(w.sent).toEqual(["connect", "stop:101", "look", "connect", "attach:102"]);
  });

  it("stops nothing when the user quits while the host is being looked at", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const connect = w.client.connectHost.getMockImplementation()!;
    let look: () => void = () => {};
    w.client.connectHost.mockImplementation(async options => {
      if (options?.start === false) await new Promise<void>(done => { look = done; });
      return connect(options);
    });
    const result = run(w, q);
    await pass(2000);
    w.state.running!.busy = false;
    q.answer("quit");
    await pass(0);
    look();
    expect(await result).toEqual({ kind: "quit" });
    expect(w.sent).toEqual(["connect", "stop:101", "look"]);
  });

  it("never has two stops under way, and waits for one to end before forcing", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const stop = w.client.stopHost.getMockImplementation()!;
    let under = 0;
    let most = 0;
    let release: (() => void) | null = null;
    let hold = false;
    w.client.stopHost.mockImplementation(async (...args) => {
      most = Math.max(most, ++under);
      if (hold) await new Promise<void>(done => { release = done; });
      const result = await stop(...args);
      under -= 1;
      return result;
    });
    const result = run(w, q);
    await pass(0);
    hold = true;
    await pass(2000);
    expect(release).not.toBeNull();

    q.answer("restart");
    await pass(2000);
    expect(w.sent).toEqual(["connect", "stop:101", "look"]);
    hold = false;
    release!();
    expect(await rounds(result)).toEqual(attached(w.state.running!));
    expect(w.sent).toEqual(["connect", "stop:101", "look", "stop:101", "look", "force:101", "connect", "attach:102"]);
    expect(most).toBe(1);
  });

  it("goes on when a forced stop fails, and ends with why", async () => {
    const w = world({ build: "old", busy: true });
    const q = question();
    const stop = w.client.stopHost.getMockImplementation()!;
    w.client.stopHost.mockImplementation(async (h, api, options) => {
      await stop(h, api, {});
      return fail(options?.force ? "unavailable" : "invalid_action", options?.force ? "The server took too long to stop." : "A writer is still working.");
    });
    const result = run(w, q);
    for (let round = 0; round < 4; round++) {
      await pass(250);
      q.answer("restart");
    }
    expect(await rounds(result)).toEqual({ kind: "failed", message: "The server took too long to stop." });
    expect(w.client.connectHost.mock.calls.filter(([options]) => options?.start !== false)).toHaveLength(4);
  });

  it("reads its own build each round, since a rebuild under an open app changes it", async () => {
    const w = world({ build: "two" });
    w.state.starts = "two";
    const build = vi.fn<() => string>().mockReturnValueOnce("one").mockReturnValue("two");
    expect(await rounds(run(w, question(), build))).toEqual(attached(w.state.running!));
    expect(w.sent).toEqual(["connect", "stop:101", "connect", "attach:102"]);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("gives up after four rounds when each new host has another build", async () => {
    const w = world({ build: "old" });
    w.state.starts = "other";
    expect(await rounds(run(w))).toEqual({ kind: "failed", message: KEEPS_STARTING });
    expect(w.sent).toEqual(["connect", "stop:101", "connect", "stop:102", "connect", "stop:103", "connect", "stop:104"]);
  });

  it("remembers why a host of another build could not be stopped", async () => {
    const w = world({ build: "old" });
    const q = question();
    w.client.stopHost.mockResolvedValue(fail("unavailable", "The server took too long to stop."));
    expect(await rounds(run(w, q))).toEqual({ kind: "failed", message: "The server took too long to stop." });
    expect(w.client.stopHost).toHaveBeenCalledTimes(4);
    expect(q.ask).not.toHaveBeenCalled();
  });

  it("tries again when the answer to attach comes from another port or build", async () => {
    const w = world({});
    const real = addressOf(w.state.running!);
    w.client.attachHost.mockResolvedValueOnce(ok({ ...real, port: real.port + 1 })).mockResolvedValueOnce(ok({ ...real, build: "other" }));
    expect(await rounds(run(w))).toEqual(attached(w.state.running!));
    expect(w.client.attachHost).toHaveBeenCalledTimes(3);
    expect(w.client.stopHost).not.toHaveBeenCalled();
  });

  it("takes no address on another origin than the port it checked", async () => {
    const w = world({});
    const real = addressOf(w.state.running!);
    for (const url of ["http://127.0.0.1:9999/#ui=t", "http://localhost:" + real.port + "/#ui=t", "https://127.0.0.1:" + real.port + "/#ui=t"]) w.client.attachHost.mockResolvedValueOnce(ok({ ...real, url }));
    expect(await rounds(run(w))).toEqual(attached(w.state.running!));
    expect(w.client.attachHost).toHaveBeenCalledTimes(4);

    w.client.attachHost.mockResolvedValueOnce(ok({ ...real, url: "no address" }));
    expect(await run(w)).toEqual({ kind: "failed", message: "Invalid URL" });
  });

  it("tries again a quarter of a second after attach fails", async () => {
    const w = world({});
    w.client.attachHost.mockResolvedValueOnce(fail("unavailable", "The server didn't answer."));
    const result = run(w);
    await pass(249);
    expect(w.client.connectHost).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(await result).toEqual(attached(w.state.running!));
    expect(w.client.attachHost).toHaveBeenCalledTimes(2);
    expect(w.client.connectHost).toHaveBeenCalledTimes(2);
  });

  it("ends with the last reason when attach keeps failing", async () => {
    const w = world({});
    w.client.attachHost.mockResolvedValue(fail("unavailable", "This server has no host routes."));
    expect(await rounds(run(w))).toEqual({ kind: "failed", message: "This server has no host routes." });
    expect(w.client.attachHost).toHaveBeenCalledTimes(4);
  });

  it("turns anything the client throws into a failure", async () => {
    const connect = world({});
    connect.client.connectHost.mockRejectedValueOnce(new Error("spawn ENOENT"));
    expect(await run(connect)).toEqual({ kind: "failed", message: "spawn ENOENT" });

    const attach = world({});
    attach.client.attachHost.mockRejectedValueOnce("the socket closed");
    expect(await run(attach)).toEqual({ kind: "failed", message: "the socket closed" });

    const stop = world({ build: "old", busy: true });
    const q = question();
    const result = run(stop, q);
    await pass(0);
    stop.client.stopHost.mockRejectedValueOnce(new Error("authoring.key is missing"));
    await pass(2000);
    expect(await result).toEqual({ kind: "failed", message: "authoring.key is missing" });
    expect(q.closed()).toBe(true);

    const unasked = world({ build: "old", busy: true });
    expect(await attachDesktop({ home, build: () => "new", client: unasked.client, ask: () => Promise.reject(new Error("There is no window to ask in.")) }))
      .toEqual({ kind: "failed", message: "There is no window to ask in." });
    expect(unasked.sent).toEqual(["connect", "stop:101"]);
  });
});

describe("whether the same host is there", () => {
  it("is told by its process and its start, and by nothing that throws or starts one", async () => {
    const w = world({});
    const api = infoOf(w.state.running!);
    expect(await stillThere(home, api, w.client)).toBe(true);
    expect(w.client.connectHost.mock.calls).toEqual([[{ home, start: false }]]);
    w.start({ pid: api.pid, port: api.port, startedAt: "2026-12-31T10:00:00.000Z" });
    expect(await stillThere(home, api, w.client)).toBe(false);
    w.start();
    expect(await stillThere(home, api, w.client)).toBe(false);
    w.state.running = null;
    expect(await stillThere(home, api, w.client)).toBe(false);
    w.client.connectHost.mockRejectedValue(new Error("api.json can't be read"));
    expect(await stillThere(home, api, w.client)).toBe(false);
  });
});

describe("a launch that finds the app already running", () => {
  it("names an older app whose server holds the home", async () => {
    const w = world({ host: undefined, build: undefined });
    expect(await olderApp(home, w.client)).toBe(OLDER);
    expect(w.client.connectHost.mock.calls).toEqual([[{ home, start: false }]]);
  });

  it("says nothing about a host, an empty home or a client that throws, and starts nothing", async () => {
    expect(await olderApp(home, world({}).client)).toBeNull();
    const empty = world(null);
    expect(await olderApp(home, empty.client)).toBeNull();
    expect(empty.state.running).toBeNull();
    const broken = world(null);
    broken.client.connectHost.mockRejectedValue(new Error("api.json can't be read"));
    expect(await olderApp(home, broken.client)).toBeNull();
  });
});

describe("keeping the windows on a host", () => {
  const forever = new Promise<never>(() => {});
  const on = (pid: number): Outcome => attached({ pid, port: 4000 + pid, build: "new", busy: false });

  /** The app's side, written down in the order it is called. Attaching hangs once `outcomes` run out, as a test's end. */
  function desk(outcomes: Outcome[]) {
    const log: string[] = [];
    const o = {
      attach: vi.fn(() => {
        log.push("attach");
        const next = outcomes.shift();
        return next === undefined ? forever : Promise.resolve(next);
      }),
      show: vi.fn(async (address: HostAttach) => void log.push(`show:${address.port}`)),
      read: vi.fn(async (_address: HostAttach, _running: () => boolean): Promise<boolean> => forever),
      lost: vi.fn(() => void log.push("lost")),
      there: vi.fn(async (): Promise<boolean> => true),
      retry: vi.fn(async (message: string) => {
        log.push(`retry:${message}`);
        return true;
      }),
      quit: vi.fn<() => Promise<void>>(async () => void log.push("quit")),
      running: vi.fn((_pid: number) => true),
    };
    /** What it did, without the pauses. */
    const steps = () => log.filter(line => line !== "lost");
    return { o, log, steps };
  }

  it("reads again after a second when the stream drops, on the same host", async () => {
    const { o, log } = desk([on(1)]);
    o.read.mockResolvedValueOnce(true);
    void keepHost(o);
    await pass(999);
    expect(o.read).toHaveBeenCalledTimes(1);
    await pass(1);
    const address = addressOf({ pid: 1, port: 4001, build: "new", busy: false });
    expect(o.read.mock.calls).toEqual([[address, expect.any(Function)], [address, expect.any(Function)]]);
    await pass(60_000);
    expect(log).toEqual(["attach", "show:4001", "lost", "show:4001"]);
    expect(o.running).toHaveBeenCalledWith(1);
  });

  it("attaches again when the host's process has died, and shows the new address", async () => {
    const { o, log } = desk([on(1), on(2)]);
    o.read.mockResolvedValueOnce(true);
    o.running.mockReturnValueOnce(true).mockImplementation(pid => pid !== 1);
    void keepHost(o);
    await pass(0);
    expect(log).toEqual(["attach", "show:4001", "lost", "attach", "show:4002"]);
    expect(o.read.mock.calls.map(([address]) => [address.port, address.uiToken])).toEqual([[4001, "token-1"], [4002, "token-2"]]);
    expect(o.there).not.toHaveBeenCalled();
  });

  it("follows the events again as soon as it has seen the host, so the page is never let to send with nobody watching", async () => {
    const { o, log } = desk([on(1)]);
    let end: () => void = () => {};
    o.read.mockImplementation(() => new Promise(done => { end = () => done(true); }));
    void keepHost(o);
    await pass(5000);
    // One that has lasted is looked for at once. One that ends as soon as it opens is not asked again within the second.
    end();
    await pass(0);
    expect(log).toEqual(["attach", "show:4001", "lost", "show:4001"]);
    expect(o.read).toHaveBeenCalledTimes(2);
    end();
    await pass(999);
    expect(log.slice(4)).toEqual(["lost"]);
    expect([o.there.mock.calls.length, o.read.mock.calls.length]).toEqual([1, 2]);
    await pass(1);
    expect(log.slice(4)).toEqual(["lost", "show:4001"]);
    expect(o.read).toHaveBeenCalledTimes(3);
  });

  it("sends nothing from the moment the events end until the same host answers, its token least of all", async () => {
    const { o, log } = desk([on(1), on(2)]);
    // As a host that is closing: it refuses every request, and its process is still there.
    o.read.mockResolvedValueOnce(true);
    o.there.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    void keepHost(o);
    await pass(0);
    expect(log).toEqual(["attach", "show:4001", "lost"]);
    await pass(2999);
    expect(o.read).toHaveBeenCalledTimes(1);
    expect(log.slice(2).every(line => line === "lost")).toBe(true);
    await pass(1);
    expect(log.at(-1)).toBe("show:4001");
    expect(o.there).toHaveBeenLastCalledWith((on(1) as { host: unknown }).host);
    expect(o.read).toHaveBeenCalledTimes(2);
    expect(o.attach).toHaveBeenCalledTimes(1);
  });

  it("offers nothing to the address of a host that died while its window was being shown", async () => {
    const { o, log } = desk([on(1), on(2)]);
    o.running.mockImplementation(pid => pid !== 1);
    void keepHost(o);
    await pass(0);
    expect(log).toEqual(["attach", "show:4001", "lost", "attach", "show:4002"]);
    expect(o.read.mock.calls.map(([address]) => address.port)).toEqual([4002]);
  });

  it("is lost at once when the stream never opened and the process has died", async () => {
    const { o, log } = desk([on(1), on(2)]);
    o.read.mockResolvedValueOnce(false);
    o.running.mockReturnValueOnce(true).mockImplementation(pid => pid !== 1);
    void keepHost(o);
    await pass(0);
    expect(log).toEqual(["attach", "show:4001", "lost", "attach", "show:4002"]);
    expect(o.read.mock.calls.map(([address]) => address.port)).toEqual([4001, 4002]);
  });

  it.each([["does not answer", false], ["answers but gives no events", true]])("waits for a live host that %s, and gives it up after 30 seconds", async (_what, there) => {
    const { o, steps } = desk([on(1), on(2)]);
    o.read.mockImplementation(async address => (address.port === 4001 ? false : forever));
    o.there.mockResolvedValue(there);
    void keepHost(o);
    await pass(29_999);
    expect(o.attach).toHaveBeenCalledTimes(1);
    expect(o.read).toHaveBeenCalledTimes(there ? 30 : 1);
    await pass(1);
    expect(o.attach).toHaveBeenCalledTimes(2);
    expect(steps().at(-1)).toBe("show:4002");
  });

  it("starts the 30 seconds again once the stream has opened", async () => {
    const { o, log } = desk([on(1), on(2)]);
    const began = Date.now();
    o.read.mockImplementation(async address => (address.port === 4001 ? Date.now() - began === 20_000 : forever));
    void keepHost(o);
    await pass(50_999);
    expect(o.attach).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(o.attach).toHaveBeenCalledTimes(2);
    expect(log.at(-1)).toBe("show:4002");
  });

  it("asks before starting a host that keeps stopping, and counts again after one that lasted", async () => {
    const { o, log } = desk([on(1), on(2), on(3), on(4), on(5), on(6)]);
    // Each is there until its stream ends. The fourth lasts a minute, so the two after it are a new count.
    const dead = new Set<number>();
    o.running.mockImplementation(pid => !dead.has(pid));
    o.read.mockImplementation(async ({ port }) => {
      if (port === 4006) return forever;
      if (port === 4004) await new Promise(done => { setTimeout(done, 60_000); });
      dead.add(port - 4000);
      return true;
    });
    void keepHost(o);
    await pass(0);
    expect(log.filter(line => line !== "lost")).toEqual(["attach", "show:4001", "attach", "show:4002", "attach", "show:4003",
      "retry:It keeps stopping soon after it starts.", "attach", "show:4004"]);
    await pass(60_000);
    expect(log.slice(-5)).toEqual(["attach", "show:4005", "lost", "attach", "show:4006"]);
    expect(o.retry).toHaveBeenCalledTimes(1);
  });

  it("attaches again when the user asks to after a failure", async () => {
    const { o, log } = desk([{ kind: "failed", message: "revdoc's server didn't start." }, on(1)]);
    void keepHost(o);
    await pass(0);
    expect(log).toEqual(["attach", "retry:revdoc's server didn't start.", "attach", "show:4001"]);
    expect(o.quit).not.toHaveBeenCalled();
  });

  it("quits when the user gives up, and attaches again only if they decide to stay", async () => {
    const { o, log } = desk([{ kind: "failed", message: "revdoc's server didn't start." }, on(1)]);
    o.retry.mockResolvedValueOnce(false);
    let stay: () => void = () => {};
    o.quit.mockImplementationOnce(() => new Promise<void>(done => { stay = done; }));
    void keepHost(o);
    await pass(60_000);
    expect(o.quit).toHaveBeenCalledTimes(1);
    expect(o.attach).toHaveBeenCalledTimes(1);

    stay();
    await pass(0);
    expect(log).toEqual(["attach", "attach", "show:4001"]);
  });

  it("quits without asking to retry when the user chose Quit over a restart", async () => {
    const { o, log } = desk([{ kind: "quit" }, on(1)]);
    void keepHost(o);
    await pass(0);
    expect(log).toEqual(["attach", "quit", "attach", "show:4001"]);
    expect(o.retry).not.toHaveBeenCalled();
  });

  it("asks the system whether the process is running, and counts one it may not signal", async () => {
    const errno = (code: string) => Object.assign(new Error(code), { code });
    const kill = vi.spyOn(process, "kill");
    const answers: [() => true, boolean][] = [[() => true, false], [() => { throw errno("EPERM"); }, false], [() => { throw errno("ESRCH"); }, true]];
    for (const [answer, gone] of answers) {
      kill.mockReset().mockImplementation(answer);
      const { o } = desk([on(4242)]);
      o.read.mockResolvedValueOnce(true);
      void keepHost({ ...o, running: undefined });
      await pass(0);
      expect(new Set(kill.mock.calls.map(call => call.join()))).toEqual(new Set(["4242,0"]));
      expect(o.attach).toHaveBeenCalledTimes(gone ? 2 : 1);
    }
  });
});
