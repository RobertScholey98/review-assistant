import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostAttach } from "../src/core/http/local";
import { DEFAULT_SETTINGS, NO_PREFS, type AppSettings } from "../src/core/prefs";
import { fail, ok } from "../src/core/types";
import { followSettings, readSettings } from "../src/electron/hostSettings";

const EVENTS = "/v1/ui/events";
const PREFS = "/v1/ui/prefs";
type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const servers: Server[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
});

function defer<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** A server on this machine, and every request it was sent. */
async function listen(handle: Handler) {
  const asked: { url: string; authorization: string | undefined }[] = [];
  const server = createServer((req, res) => {
    asked.push({ url: req.url ?? "", authorization: req.headers.authorization });
    handle(req, res);
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const address: HostAttach = { url: `http://127.0.0.1:${port}/#ui=secret`, uiToken: "secret", port, build: "new" };
  return { address, asked, server };
}

const there = () => true;
const settings = (over: Partial<AppSettings>): AppSettings => ({ ...DEFAULT_SETTINGS, ...over });
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
const saved = (value: AppSettings): Handler => (_req, res) => json(res, 200, ok({ ...NO_PREFS, settings: value }));
const refused: Handler = (_req, res) => json(res, 401, fail("unauthorized", "Missing or wrong token."));
const written = (res: ServerResponse, chunk: string | Buffer) => new Promise<void>(done => res.write(chunk, () => done()));

/** A host that opens its event stream as the real one does and hands it to the test. `prefs` answers the saved settings. */
async function host(prefs: Handler) {
  const stream = defer<ServerResponse>();
  const made = await listen((req, res) => {
    if (req.url === PREFS) return prefs(req, res);
    if (req.url !== EVENTS) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": connected\n\n");
    stream.resolve(res);
  });
  return { ...made, stream: stream.promise };
}

/** What a listener was told, and a way to wait for it without sleeping. */
function listener() {
  const got: AppSettings[] = [];
  let wake = () => {};
  return {
    got,
    hear: (value: AppSettings) => {
      got.push(value);
      wake();
    },
    async until(count: number) {
      while (got.length < count) await new Promise<void>(done => { wake = done; });
    },
  };
}

describe("the saved settings, read from the host", () => {
  it("come from the prefs route, with the UI token", async () => {
    const dark = settings({ theme: "dark", textSize: "large" });
    const { address, asked } = await listen(saved(dark));
    expect(await readSettings(address)).toEqual(dark);
    expect(asked).toEqual([{ url: PREFS, authorization: "Bearer secret" }]);
  });

  it("are null when the host refuses, or answers something else", async () => {
    const answers: Handler[] = [
      refused,
      (_req, res) => json(res, 200, fail("internal", "The database is locked.")),
      (_req, res) => json(res, 200, ok({ ...NO_PREFS, settings: undefined })),
      (_req, res) => json(res, 200, null),
      (_req, res) => json(res, 500, ok({ ...NO_PREFS, settings: DEFAULT_SETTINGS })),
      (_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>"),
      (_req, res) => res.writeHead(302, { location: "/elsewhere" }).end(),
      (req) => req.socket.destroy(),
    ];
    for (const [n, answer] of answers.entries()) {
      const { address, asked } = await listen((req, res) => (req.url === PREFS ? answer(req, res) : saved(DEFAULT_SETTINGS)(req, res)));
      expect(await readSettings(address), `answer ${n}`).toBeNull();
      expect(asked.map(a => a.url), `answer ${n}`).toEqual([PREFS]);
    }
  });

  it("are null when nothing is listening", async () => {
    const { address, server } = await listen(saved(DEFAULT_SETTINGS));
    await new Promise(done => server.close(done));
    expect(await readSettings(address)).toBeNull();
  });

  it("are null when no answer comes within 5 seconds", async () => {
    const arrived = defer<void>();
    const { address } = await listen(() => arrived.resolve());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const reading = readSettings(address).finally(() => { settled = true; });
    await arrived.promise;
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await reading).toBeNull();
  });

  it("are null when the answer's body stops half way for 5 seconds", async () => {
    const arrived = defer<void>();
    const { address } = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"ok":true,', () => arrived.resolve());
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const reading = readSettings(address);
    await arrived.promise;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await reading).toBeNull();
  });
});

describe("following the host's settings", () => {
  it("tells the saved settings once the stream is open, then is true when the stream ends", async () => {
    const dark = settings({ theme: "dark" });
    const { address, asked, stream } = await host(saved(dark));
    const { got, hear, until } = listener();
    const following = followSettings(address, hear, there);
    await until(1);
    expect(got).toEqual([dark]);
    // The stream is asked for first, so a change saved after the prefs answer has an event to arrive by.
    expect(asked).toEqual([{ url: EVENTS, authorization: "Bearer secret" }, { url: PREFS, authorization: "Bearer secret" }]);

    (await stream).end();
    expect(await following).toBe(true);
    expect(got).toEqual([dark]);
  });

  it("tells each saved change as its event arrives", async () => {
    const { address, stream } = await host(saved(settings({ theme: "dark" })));
    const { got, hear, until } = listener();
    const following = followSettings(address, hear, there);
    await until(1);
    const res = await stream;
    res.write(frame("settings", settings({ theme: "light" })));
    await until(2);
    res.write(frame("settings", settings({ theme: "system", textSize: "medium" })));
    await until(3);
    expect(got.map(s => [s.theme, s.textSize])).toEqual([["dark", undefined], ["light", undefined], ["system", "medium"]]);
    res.end();
    expect(await following).toBe(true);
  });

  it("drops a prefs answer that comes after an event, because the event is newer", async () => {
    const held = defer<ServerResponse>();
    let asks = 0;
    const old = settings({ theme: "dark" });
    const { address, stream } = await host((req, res) => (asks++ === 0 ? held.resolve(res) : saved(old)(req, res)));
    const { got, hear, until } = listener();
    const following = followSettings(address, hear, there);
    const [res, prefs] = await Promise.all([stream, held.promise]);
    res.write(frame("settings", settings({ theme: "light" })));
    await until(1);

    await new Promise<void>(done => json(prefs, 200, ok({ ...NO_PREFS, settings: old })).once("finish", done));
    // A second answer from the same host, to be sure the first has been read before the stream says more.
    expect(await readSettings(address)).toEqual(old);
    res.write(frame("settings", settings({ theme: "system" })));
    await until(2);
    expect(got.map(s => s.theme)).toEqual(["light", "system"]);
    res.end();
    expect(await following).toBe(true);
  });

  it("reads frames split anywhere, even inside a character", async () => {
    const { address, stream } = await host(refused);
    const { got, hear, until } = listener();
    const following = followSettings(address, hear, there);
    const first = settings({ theme: "dark", modelGuidance: "Søren's naïve model — 日本語 ☃ 🎉" });
    const second = settings({ theme: "light", modelGuidance: "übergröße\n\n€" });
    const res = await stream;
    // Each write is its own chunk on the wire, so every character of more than one byte is cut at each of its bytes.
    for (const byte of Buffer.from(frame("settings", first) + ": heartbeat\n\n" + frame("settings", second))) await written(res, Buffer.from([byte]));
    await until(2);
    expect(got).toEqual([first, second]);

    const third = Buffer.from(frame("settings", settings({ theme: "system", modelGuidance: "🎉" })));
    const cut = third.indexOf(Buffer.from("🎉")) + 2;
    await written(res, third.subarray(0, cut));
    await written(res, third.subarray(cut));
    await until(3);
    expect(got[2]?.modelGuidance).toBe("🎉");
    res.end();
    expect(await following).toBe(true);
  });

  it("skips other events, comments and frames that do not read", async () => {
    const { address, stream } = await host(refused);
    const { got, hear, until } = listener();
    const following = followSettings(address, hear, there);
    const good = settings({ theme: "dark", notifications: "off" });
    const res = await stream;
    res.write([
      frame("review", { review: "r1" }),
      frame("reviews", {}),
      frame("update", { theme: "dark" }),
      ": heartbeat\n\n",
      'event: settings\ndata: {"theme":\n\n',
      "event: settings\n\n",
      "event: settings\ndata: \n\n",
      frame("settings", null),
      frame("settings", ["dark"]),
      frame("settings", "dark"),
      frame("settings", { palette: "review" }),
      'data: {"theme":"light"}\n\n',
      "\n\n",
      frame("settings", good),
    ].join(""));
    await until(1);
    res.end();
    expect(await following).toBe(true);
    expect(got).toEqual([good]);
  });

  it("goes on when the prefs answer is refused", async () => {
    const refusal = defer<void>();
    const { address, asked, stream } = await host((req, res) => refused(req, res.once("finish", () => refusal.resolve())));
    const { got, hear, until } = listener();
    const following = followSettings(address, hear, there);
    const res = await stream;
    await refusal.promise;
    res.write(frame("settings", settings({ theme: "light" })));
    await until(1);
    res.end();
    expect(await following).toBe(true);
    expect(got).toEqual([settings({ theme: "light" })]);
    expect(asked.map(a => a.url)).toEqual([EVENTS, PREFS]);
  });

  it("goes on when the listener throws", async () => {
    const { address, stream } = await host(refused);
    const { got, hear, until } = listener();
    const following = followSettings(address, value => {
      hear(value);
      if (value.theme === "dark") throw new Error("the theme could not be applied");
    }, there);
    const res = await stream;
    res.write(frame("settings", settings({ theme: "dark" })) + frame("settings", settings({ theme: "light" })));
    await until(2);
    res.end();
    expect(await following).toBe(true);
    expect(got.map(s => s.theme)).toEqual(["dark", "light"]);
  });

  it("is true when an open stream breaks", async () => {
    const { address, stream } = await host(saved(DEFAULT_SETTINGS));
    const { hear, until } = listener();
    const following = followSettings(address, hear, there);
    await until(1);
    (await stream).destroy();
    expect(await following).toBe(true);
  });

  it("is not opened by a refusal, a redirect, or an answer that is not an event stream", async () => {
    const events = (res: ServerResponse, status: number, type: string, more: Record<string, string> = {}) =>
      res.writeHead(status, { "content-type": type, ...more }).end(frame("settings", settings({ theme: "dark" })));
    const answers: Handler[] = [
      refused,
      (_req, res) => events(res, 302, "text/event-stream", { location: "/stream" }),
      (_req, res) => events(res, 307, "text/event-stream", { location: "/stream" }),
      (_req, res) => events(res, 200, "application/json"),
      (_req, res) => events(res, 200, "text/plain; charset=utf-8"),
      (_req, res) => events(res, 200, "text/event-stream-ish"),
      (_req, res) => events(res, 503, "text/event-stream"),
      (_req, res) => res.writeHead(200).end(frame("settings", settings({ theme: "dark" }))),
      (req) => req.socket.destroy(),
    ];
    for (const [n, answer] of answers.entries()) {
      const { address, asked } = await listen((req, res) => {
        if (req.url === EVENTS) return answer(req, res);
        if (req.url === PREFS) return saved(settings({ theme: "dark" }))(req, res);
        events(res, 200, "text/event-stream");
      });
      const { got, hear } = listener();
      expect(await followSettings(address, hear, there), `answer ${n}`).toBe(false);
      // Neither the redirect nor the prefs route was followed, so the token went nowhere else.
      expect(asked, `answer ${n}`).toEqual([{ url: EVENTS, authorization: "Bearer secret" }]);
      expect(got, `answer ${n}`).toEqual([]);
    }
  });

  it("takes an event stream whatever the case or parameters of its type", async () => {
    for (const type of ["text/event-stream", "Text/Event-Stream;charset=UTF-8", "text/event-stream ; charset=utf-8"]) {
      const { address } = await listen((req, res) => (req.url === PREFS ? refused(req, res) : res.writeHead(200, { "content-type": type }).end(frame("settings", settings({ theme: "dark" })))));
      const { got, hear } = listener();
      expect(await followSettings(address, hear, there), type).toBe(true);
      expect(got.map(s => s.theme), type).toEqual(["dark"]);
    }
  });

  it("is not opened when nothing is listening", async () => {
    const { address, server } = await listen(refused);
    await new Promise(done => server.close(done));
    const { got, hear } = listener();
    expect(await followSettings(address, hear, there)).toBe(false);
    expect(got).toEqual([]);
  });

  it("is not opened when the headers have not come after 5 seconds", async () => {
    const arrived = defer<void>();
    const { address, asked } = await listen(() => arrived.resolve());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const following = followSettings(address, () => {}, there).finally(() => { settled = true; });
    await arrived.promise;
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await following).toBe(false);
    expect(asked.map(a => a.url)).toEqual([EVENTS]);
  });

  it("keeps an open stream that says nothing for much longer than the headers may take", async () => {
    const opened = defer<void>();
    const { address, stream } = await host((req, res) => refused(req, res.once("finish", () => opened.resolve())));
    const { got, hear, until } = listener();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const following = followSettings(address, hear, there).finally(() => { settled = true; });
    const res = await stream;
    // The prefs route is asked only once the headers have been read, which is when their limit stops counting.
    await opened.promise;
    // Not for ever: Node's own fetch gives up a body after five silent minutes, which the host's heartbeat prevents.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    res.write(frame("settings", settings({ theme: "light" })));
    await until(1);
    expect(got.map(s => s.theme)).toEqual(["light"]);
    res.end();
    expect(await following).toBe(true);
  });

  it("asks for nothing more once the process has died, though the stream opened", async () => {
    const { address, asked, stream } = await host(saved(DEFAULT_SETTINGS));
    const { got, hear } = listener();
    const following = followSettings(address, hear, () => false);
    (await stream).end();
    expect(await following).toBe(true);
    expect(asked.map(({ url }) => url)).toEqual([EVENTS]);
    expect(got).toEqual([]);
  });

  it("drops a prefs answer that comes after the stream has ended", async () => {
    const held = defer<ServerResponse>();
    let asks = 0;
    const { address, stream } = await host((req, res) => (asks++ === 0 ? held.resolve(res) : saved(DEFAULT_SETTINGS)(req, res)));
    const { got, hear } = listener();
    const following = followSettings(address, hear, there);
    const [res, prefs] = await Promise.all([stream, held.promise]);
    res.end();
    expect(await following).toBe(true);
    await new Promise<void>(done => json(prefs, 200, ok({ ...NO_PREFS, settings: DEFAULT_SETTINGS })).once("finish", done));
    // A second answer from the same host, to be sure the first has been read.
    expect(await readSettings(address)).toEqual(DEFAULT_SETTINGS);
    expect(got).toEqual([]);
  });
});
