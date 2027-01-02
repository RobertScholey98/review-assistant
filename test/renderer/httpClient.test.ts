import { afterEach, expect, it, vi } from "vitest";
import { ui } from "../../src/core/http/ui";
import type { LearnN } from "../../src/core/learning/types";
import { PREPARE_CLOSE, type BlobHash, type ChainN, type ItemId, type ReviewId, type RoundN } from "../../src/core/types";
import { answered, createApi, followAddress, writeKey, type Asked } from "../../src/renderer/api";

const id = "r_example1" as ReviewId;
const base = "/v1/ui/reviews/" + id;

const listeners = () => ({ onReview: vi.fn(), onPosition: vi.fn(), onReviews: vi.fn(), onUpdate: vi.fn(), onWorktree: vi.fn(), onDevices: vi.fn(), onOpen: vi.fn(), onReset: vi.fn() });
const sent = (calls: [string, RequestInit][]) => calls.map(([path, init]) => [path, (init.headers as Record<string, string>).authorization]);

/** The window's address as the page sees it. `go` is the window changing the hash, which is how a token is handed over. */
function page(hash: string) {
  const location = { hash, pathname: "/" };
  const heard: (() => void)[] = [];
  return {
    location,
    history: { replaceState: (_data: null, _unused: string, url: string) => void (location.hash = new URL(url, "http://127.0.0.1").hash) },
    addEventListener: (_type: "hashchange", listener: () => void) => void heard.push(listener),
    go(next: string) {
      location.hash = next;
      for (const listener of heard) listener();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("exposes the UI routes through the window facade, including Learn and model variants", async () => {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: true, data: null }));
  vi.stubGlobal("fetch", send);
  const api = createApi(() => "window");
  // The older reviews-only listing is still served. The window uses Home, which includes the archive.
  const { list, startModels, learnAction, blob, ...direct } = ui;
  expect(Object.keys(api).sort()).toEqual([...Object.keys(direct), "blobUrl", "events"].sort());

  await api.models();
  await api.models(true);
  await api.learn(id, 2 as LearnN);
  await api.learn(id, 2 as LearnN, { kind: "undo" });
  await api.verify(id);
  await api.saveNavigation(id, { active: "overview" });
  await api.deleteReview(id);
  expect(send.mock.calls.map(([path, init]) => [init.method, path, init.body, init.keepalive])).toEqual([
    ["GET", "/v1/ui/models", undefined, false],
    ["POST", "/v1/ui/models", '{"start":true}', false],
    ["GET", base + "/learn/2", undefined, false],
    ["POST", base + "/learn/2", '{"kind":"undo"}', false],
    ["POST", base + "/verify", '{"kind":"check"}', false],
    ["POST", base + "/navigation", '{"active":"overview"}', true],
    ["DELETE", base, undefined, false],
  ]);
  for (const [, init] of send.mock.calls) expect(init.headers).toMatchObject({ authorization: "Bearer window" });
});

it("reads phone access, and sends what the user asks of it with an operation ID of its own", async () => {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: true, data: null }));
  vi.stubGlobal("fetch", send);
  const api = createApi(() => "window");
  await api.devices();
  await api.deviceCommand({ kind: "pair", capabilities: ["read", "review"] });
  await api.deviceCommand({ kind: "answer", allow: true, code: "042917" });
  expect(send.mock.calls.map(([path, init]) => [init.method, path, init.body])).toEqual([
    ["GET", "/v1/ui/devices", undefined],
    ["POST", "/v1/ui/devices", '{"kind":"pair","capabilities":["read","review"]}'],
    ["POST", "/v1/ui/devices", '{"kind":"answer","allow":true,"code":"042917"}'],
  ]);
  const ids = send.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["x-review-operation"]);
  expect(ids[0]).toBeUndefined();
  expect(new Set(ids.slice(1)).size).toBe(2);
  for (const [, init] of send.mock.calls) expect(init.headers).toMatchObject({ authorization: "Bearer window" });
});

it("sends the UI token for raw bytes and event streams", async () => {
  const hash = "b".repeat(64) as BlobHash;
  const controller = new AbortController();
  const send = vi.fn(async (_path: string, _options: RequestInit) => {
    controller.abort();
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", send);
  const api = createApi(() => "window");
  // Abort the reconnect loop from fetch after recording the first stream request.
  await api.events(listeners(), controller.signal);
  expect(await api.blobUrl(hash)).toBeNull();
  expect(send.mock.calls.map(([path]) => path)).toEqual(["/v1/ui/events", "/v1/ui/blobs/" + hash]);
  for (const [, init] of send.mock.calls) expect(init.headers).toMatchObject({ authorization: "Bearer window" });
});

it("ignores callback arguments for endpoints with no body or query", async () => {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: true, data: null }));
  vi.stubGlobal("fetch", send);
  const api = createApi(() => "window");
  const click = { type: "click" };
  const invoke = (callback: (event: typeof click) => Promise<unknown>) => callback(click);
  await invoke(api.checkUpdate);
  await invoke(api.home);
  expect(send.mock.calls.map(([path, init]) => [path, init.body])).toEqual([
    ["/v1/ui/update/check", undefined],
    ["/v1/ui/home", undefined],
  ]);
});

it("uses a token that changed for the next request, blob and event stream attempt", async () => {
  vi.useFakeTimers();
  const hash = "b".repeat(64) as BlobHash;
  const blob = "/v1/ui/blobs/" + hash;
  const controller = new AbortController();
  // Every answer is a refusal, so the blob is not kept and the stream tries again.
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: false, error: { code: "unauthorized", message: "" } }, { status: 401 }));
  vi.stubGlobal("fetch", send);
  let token = "first";
  const api = createApi(() => token);
  const stream = api.events(listeners(), controller.signal);
  await api.home();
  await api.blobUrl(hash);
  token = "second";
  await api.home();
  await api.blobUrl(hash);
  await vi.advanceTimersByTimeAsync(1000);
  controller.abort();
  await vi.advanceTimersByTimeAsync(1000);
  await stream;
  expect(sent(send.mock.calls)).toEqual([
    ["/v1/ui/events", "Bearer first"],
    ["/v1/ui/home", "Bearer first"],
    [blob, "Bearer first"],
    ["/v1/ui/home", "Bearer second"],
    [blob, "Bearer second"],
    ["/v1/ui/events", "Bearer second"],
  ]);
});

const failure = (code: string) => ({ ok: false, error: { code, message: "" } });
/** For a request that is taken and never answered. */
const NEVER = Symbol("never");

/**
 * A page on a server whose event stream the test writes by hand. `streams` holds each connection in turn, with the id it
 * offered. `end` closes one, and by itself waits for the next. Every other request is answered by `answer`, fails when
 * that throws, and hangs when it gives `NEVER`. `stop` ends the page.
 */
function streaming(answer: (path: string) => unknown = () => ({ ok: true, data: null })) {
  vi.useFakeTimers();
  const streams: { offered: string | null; send(text: string): Promise<unknown>; end(ms?: number): Promise<unknown> }[] = [];
  const encoder = new TextEncoder();
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path !== "/v1/ui/events") {
      const said = answer(path);
      return said !== NEVER ? Response.json(said) : new Promise<Response>((_answered, fail) => {
        init.signal?.addEventListener("abort", () => fail(new DOMException("The request took too long.", "AbortError")));
      });
    }
    let writer!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (writer = controller) });
    init.signal?.addEventListener("abort", () => writer.error(new DOMException("The page went away.", "AbortError")));
    streams.push({
      offered: (init.headers as Record<string, string>)["last-event-id"] ?? null,
      send: (text) => (writer.enqueue(encoder.encode(text)), vi.advanceTimersByTimeAsync(0)),
      end: (ms = 1000) => (writer.close(), vi.advanceTimersByTimeAsync(ms)),
    });
    return new Response(body);
  });
  const api = createApi(() => "window");
  const heard = listeners();
  const controller = new AbortController();
  const reading = api.events(heard, controller.signal);
  const stop = async () => {
    controller.abort();
    await reading;
  };
  return { api, heard, streams, stop };
}

const review = (seq: number, only?: string) => `id: run.${seq}\nevent: review\ndata: ${JSON.stringify({ review: id, only })}\n\n`;

it("offers the id of the last event it heard when the stream comes back, and none before it has one", async () => {
  const { heard, streams, stop } = streaming();
  await vi.advanceTimersByTimeAsync(0);
  expect(streams.map((stream) => stream.offered)).toEqual([null]);
  expect(heard.onOpen.mock.calls).toEqual([[false]]);
  // A greeting carries where the stream stands and tells of nothing.
  await streams[0]!.send(": connected\nid: run.4\n\n");
  await streams[0]!.end();
  expect(streams.map((stream) => stream.offered)).toEqual([null, "run.4"]);
  expect(heard.onOpen.mock.calls).toEqual([[false], [true]]);

  await streams[1]!.send(": connected\n\n" + review(5));
  // An update is told to whoever listens and is never sent again, so it has no id.
  await streams[1]!.send('event: update\ndata: {"kind":"idle"}\n\n');
  await streams[1]!.end();
  expect(streams[2]!.offered).toBe("run.5");
  expect(heard.onReview.mock.calls).toEqual([[id, null]]);
  expect(heard.onUpdate.mock.calls).toEqual([[{ kind: "idle" }]]);
  expect(Object.values(heard).filter((listener) => listener !== heard.onOpen).flatMap((listener) => listener.mock.calls)).toHaveLength(2);
  await stop();
});

it("hears a frame that came in pieces once it is whole, and asks again for one that was cut off", async () => {
  const { heard, streams, stop } = streaming();
  await vi.advanceTimersByTimeAsync(0);
  const frame = review(6, "marks");
  await streams[0]!.send(review(5) + frame.slice(0, 20));
  await streams[0]!.send(frame.slice(20, -1));
  expect(heard.onReview.mock.calls).toEqual([[id, null]]);
  await streams[0]!.send(frame.slice(-1));
  expect(heard.onReview.mock.calls).toEqual([[id, null], [id, "marks"]]);

  // All of the frame but its last line end, and then the connection is gone.
  await streams[0]!.send(review(7).slice(0, -1));
  await streams[0]!.end();
  expect(streams[1]!.offered).toBe("run.6");
  expect(heard.onReview).toHaveBeenCalledTimes(2);
  await stop();
});

it("asks again for an event whose listener failed", async () => {
  const { heard, streams, stop } = streaming();
  heard.onReview.mockImplementationOnce(() => { throw new Error("The page couldn't take it."); });
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n" + review(5) + review(6));
  await vi.advanceTimersByTimeAsync(1000);
  expect(streams[1]!.offered).toBe("run.4");
  await streams[1]!.send(": connected\n\n" + review(5) + review(6));
  expect(heard.onReview).toHaveBeenCalledTimes(3);
  await stop();
});

it("tells apart what an event is about, and takes a part of a review it doesn't know for the whole of it", async () => {
  const { heard, streams, stop } = streaming();
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(review(5, "marks") + review(6, "layout") + `id: run.7\nevent: position\ndata: {"review":"${id}"}\n\n` + "id: run.8\nevent: reviews\ndata: {}\n\n");
  expect(heard.onReview.mock.calls).toEqual([[id, "marks"], [id, null]]);
  expect(heard.onPosition.mock.calls).toEqual([[id]]);
  expect(heard.onReviews).toHaveBeenCalledTimes(1);
  expect(heard.onReset).not.toHaveBeenCalled();

  // The server can't say what was missed, and says where the stream stands instead.
  await streams[0]!.send("id: next.2\nevent: reset\ndata: {}\n\n");
  expect(heard.onReset).toHaveBeenCalledTimes(1);
  await streams[0]!.end();
  expect(streams[1]!.offered).toBe("next.2");
  await stop();
});

it("hears that phone access may have changed, which says nothing more and is never sent again", async () => {
  const { heard, streams, stop } = streaming();
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n" + "event: devices\ndata: {}\n\n");
  expect(heard.onDevices.mock.calls).toEqual([[]]);
  expect(Object.values(heard).filter((listener) => listener !== heard.onOpen && listener !== heard.onDevices).flatMap((listener) => listener.mock.calls)).toEqual([]);
  // It has no id, so the stream stands where it stood.
  await streams[0]!.end();
  expect(streams[1]!.offered).toBe("run.4");
  await stop();
});

it("has everything read again when phone access couldn't be read, as for any read an event asks for", async () => {
  const { api, heard, stop } = streaming((path) => (path === "/v1/ui/devices" ? failure("internal") : { ok: true, data: null }));
  await vi.advanceTimersByTimeAsync(0);
  expect((await api.devices()).ok).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(heard.onReset).toHaveBeenCalledTimes(1);
  await stop();
});

it("has everything read again after a read that an event asks for failed, later each time while such reads go on failing", async () => {
  let home: unknown = failure("internal");
  const { api, heard, streams, stop } = streaming((path) => (path === "/v1/ui/home" ? home : failure("unavailable")));
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n");

  // Neither a write nor a read that no event asks for says anything about what the page shows.
  await api.act(id, { kind: "check" });
  await api.journal(id);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(heard.onReset).not.toHaveBeenCalled();

  const waits: number[] = [];
  for (let n = 0; n < 7; n++) {
    await api.home();
    const from = Date.now();
    while (heard.onReset.mock.calls.length === n) await vi.advanceTimersByTimeAsync(1000);
    waits.push(Date.now() - from);
  }
  expect(waits).toEqual([2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);

  // A refusal of what was asked is an answer.
  home = failure("not_found");
  await api.home();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(heard.onReset).toHaveBeenCalledTimes(7);
  // Over a minute without such a failure, and the next one is a new trouble.
  home = failure("internal");
  await api.home();
  await vi.advanceTimersByTimeAsync(2000);
  expect(heard.onReset).toHaveBeenCalledTimes(8);
  await stop();
});

it("reads everything once a minute at most for a read that fails every time", async () => {
  const { api, heard, streams, stop } = streaming((path) => (path === "/v1/ui/home" ? { ok: true, data: null } : failure("internal")));
  const at: number[] = [];
  // The page reads again, and the same read fails a moment later.
  heard.onReset.mockImplementation(() => {
    at.push(Date.now());
    void api.home();
    setTimeout(() => void api.view(id), 50);
  });
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n");
  const from = Date.now();
  await api.view(id);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  const waits = at.map((time, n) => time - (at[n - 1] ?? from));
  expect(waits.slice(0, 5)).toEqual([2000, 4050, 8050, 16_050, 32_050]);
  expect(waits).toHaveLength(13);
  expect(waits.slice(5).every((wait) => wait === 60_050)).toBe(true);
  await stop();
});

it("gives up on a read that is never answered, and has everything read again", async () => {
  const { api, heard, streams, stop } = streaming((path) => (path.endsWith("/workspace") ? NEVER : { ok: true, data: null }));
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n");
  let answer: unknown;
  void api.workspace(id).then((result) => (answer = result));
  // A slow read is left to finish.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(answer).toBeUndefined();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(answer).toMatchObject({ ok: false, error: { code: "unavailable" } });
  await vi.advanceTimersByTimeAsync(2000);
  expect(heard.onReset).toHaveBeenCalledTimes(1);
  await stop();
});

it("gives a route that was given up on twice as long the next time, so a slow answer comes in the end", async () => {
  let now = 0;
  const { api, stop } = streaming((path) => (path.endsWith("/workspace") || path.endsWith("/home") ? NEVER : { ok: true, data: null }));
  const took = async (request: Promise<unknown>) => {
    now = Date.now();
    let over = 0;
    void request.then(() => (over = Date.now() - now));
    while (over === 0) await vi.advanceTimersByTimeAsync(60_000);
    return over / 60_000;
  };
  const waits: number[] = [];
  for (let n = 0; n < 7; n++) waits.push(await took(api.home()));
  expect(waits).toEqual([2, 4, 8, 16, 32, 60, 60]);
  // Two at once count as one, and one route says nothing of another. A mark is given up on too, since others wait behind it.
  void api.workspace(id);
  expect(await took(api.workspace(id))).toBe(2);
  expect(await took(api.workspace(id))).toBe(4);
  expect(await took(api.mark(id, { kind: "read", item: "alpha" as ItemId, value: true }))).toBe(2);
  await stop();
});

it("has everything read again when what the page keeps of a review couldn't be read", async () => {
  const { api, heard, streams, stop } = streaming(() => failure("unavailable"));
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n");
  await api.navigation(id);
  await vi.advanceTimersByTimeAsync(2000);
  expect(heard.onReset).toHaveBeenCalledTimes(1);
  await stop();
});

it("starts over at two seconds on a new connection, and reads everything at the next one when a read failed with no stream open", async () => {
  let up = true;
  const { api, heard, streams, stop } = streaming(() => {
    if (!up) throw new TypeError("fetch failed");
    return failure("unavailable");
  });
  await vi.advanceTimersByTimeAsync(0);
  await streams[0]!.send(": connected\nid: run.4\n\n");
  await api.positions!(id);
  await vi.advanceTimersByTimeAsync(2000);
  await api.workspace(id);
  // The stream drops while the page still waits to read everything again, so the next connection does it.
  await streams[0]!.end();
  expect(heard.onReset).toHaveBeenCalledTimes(1);
  expect(streams[1]!.offered).toBe("run.4");
  expect(heard.onOpen.mock.calls).toEqual([[false], [false]]);

  await api.item(id, item);
  await vi.advanceTimersByTimeAsync(2000);
  expect(heard.onReset).toHaveBeenCalledTimes(2);
  // The wait that the dropped stream left behind never ends.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(heard.onReset).toHaveBeenCalledTimes(2);

  // Nothing wrong since, so the id is enough for the next connection.
  await streams[1]!.end();
  expect(heard.onOpen.mock.calls.at(-1)).toEqual([true]);
  // No answer at all, while the stream is away.
  up = false;
  await streams[2]!.end(0);
  await api.view(id);
  up = true;
  await vi.advanceTimersByTimeAsync(1000);
  expect(streams.at(-1)!.offered).toBe("run.4");
  expect(heard.onOpen.mock.calls.at(-1)).toEqual([false]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(heard.onReset).toHaveBeenCalledTimes(2);
  await stop();
});

it("leaves no timer behind when the page goes away", async () => {
  const { api, heard, streams, stop } = streaming(() => failure("internal"));
  await vi.advanceTimersByTimeAsync(0);
  await api.home();
  await stop();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(heard.onReset).not.toHaveBeenCalled();
  expect(streams).toHaveLength(1);

  // Nor when it goes while it waits to connect again.
  const waiting = streaming();
  await vi.advanceTimersByTimeAsync(0);
  await waiting.streams[0]!.end(0);
  expect(vi.getTimerCount()).toBe(1);
  await waiting.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("carries on with a token handed over by a later change of hash, and wipes it from the address", async () => {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: true, data: null }));
  vi.stubGlobal("fetch", send);
  const window = page("#ui=first");
  const started: Asked[] = [];
  expect(followAddress(window, (asked) => void started.push(asked))).toBe(true);
  expect(window.location.hash).toBe("");
  const [asked] = started;
  if (asked?.kind !== "token") throw new Error("The page did not start with its token.");
  const api = createApi(asked.token);
  await api.home();

  // Neither is a token, so neither is the window's to wipe.
  for (const other of ["#section", "#ui=", "#fixture=reading"]) {
    window.go(other);
    expect(window.location.hash).toBe(other);
  }
  await api.home();

  window.go("#ui=second");
  expect(window.location.hash).toBe("");
  await api.home();
  // The page that is open carries on: it is not started a second time.
  expect(started).toHaveLength(1);
  expect(sent(send.mock.calls)).toEqual([
    ["/v1/ui/home", "Bearer first"],
    ["/v1/ui/home", "Bearer first"],
    ["/v1/ui/home", "Bearer second"],
  ]);
});

it("starts a page that loaded without a token once the token arrives", () => {
  const window = page("");
  const started: Asked[] = [];
  expect(followAddress(window, (asked) => void started.push(asked))).toBe(false);
  window.go("#section");
  expect(started).toEqual([]);
  expect(window.location.hash).toBe("#section");

  window.go("#ui=late");
  expect(window.location.hash).toBe("");
  expect(started.map((asked) => asked.kind === "token" && asked.token())).toEqual(["late"]);
});

it("leaves a page that asked for the fixture on it, whatever the hash becomes", () => {
  const window = page("#fixture=reading");
  const started: Asked[] = [];
  expect(followAddress(window, (asked) => void started.push(asked))).toBe(true);
  expect(window.location.hash).toBe("#fixture=reading");
  window.go("#ui=token");
  expect(started).toEqual([{ kind: "fixture", variant: "reading" }]);
});

it("asks a first read again until a server that went away answers, and says once that it failed", async () => {
  vi.useFakeTimers();
  try {
    const gone = { ok: false, error: { code: "unavailable", message: "No answer." } } as const;
    const read = vi.fn<() => Promise<{ ok: true; data: string } | typeof gone>>().mockResolvedValue({ ok: true, data: "saved" }).mockResolvedValueOnce(gone).mockResolvedValueOnce(gone);
    const failed = vi.fn();
    let live = true;
    const first = answered(read, () => live, failed);
    await vi.advanceTimersByTimeAsync(1999);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBe("saved");
    expect(failed.mock.calls).toEqual([["No answer."]]);

    read.mockReset().mockResolvedValue(gone);
    const left = answered(read, () => live, failed);
    await vi.advanceTimersByTimeAsync(0);
    live = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await left).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

const item = "pencil" as ItemId;

it("gives the same key to a write made again, and its own to each thing written", () => {
  const same = (a: Parameters<typeof writeKey>[0], b: Parameters<typeof writeKey>[0]) => expect(writeKey(a)).toBe(writeKey(b));
  const apart = (a: Parameters<typeof writeKey>[0], b: Parameters<typeof writeKey>[0]) => expect(writeKey(a)).not.toBe(writeKey(b));
  same(ui.act(id, { kind: "approve", item, expected: "a" }), ui.act(id, { kind: "approve", item, expected: "b" }));
  // The key asks for the next page as well, and the button doesn't. Both approve the item.
  same(ui.act(id, { kind: "approve", item, expected: "a", advance: true }), ui.act(id, { kind: "approve", item, expected: "a" }));
  apart(ui.act(id, { kind: "approve", item, expected: "a" }), ui.act(id, { kind: "unapprove", item, expected: "a" }));
  apart(ui.act(id, { kind: "approve", item }), ui.act("r_example2" as ReviewId, { kind: "approve", item }));
  // A batch is named by what waited to be sent, and an attempt at it isn't.
  same(ui.act(id, { kind: "send_round", plan: "Tests first.", batchToken: "a", operation: "one" }), ui.act(id, { kind: "send_round", plan: "Tests first.", batchToken: "a", operation: "two" }));
  apart(ui.act(id, { kind: "send_round", batchToken: "a", operation: "one" }), ui.act(id, { kind: "send_round", batchToken: "b", operation: "two" }));
  same(ui.finish(id, { token: "a" }), ui.finish(id, { token: "b" }));
  // The last round or run its user saw is what they were looking at, so the click made again after a read is the same write.
  same(ui.act(id, { kind: "send_sync", previous: null }), ui.act(id, { kind: "send_sync", previous: 2 as RoundN }));
  apart(ui.act(id, { kind: "send_sync", previous: null }), ui.act(id, { kind: "send_tighten", previous: null }));
  same(ui.verify(id, { kind: "run_tests", plan: "unit", token: "a", previous: null }), ui.verify(id, { kind: "run_tests", plan: "unit", token: "b", previous: "r1" }));
  apart(ui.verify(id, { kind: "run_tests", plan: "unit", token: "a", previous: null }), ui.verify(id, { kind: "run_tests", plan: "lint", token: "a", previous: null }));

  // A part's key names the part, and what the user was comparing is only what they saw.
  const part = (key: string, comparison: string) => ui.act(id, { kind: "part", action: "resolve", key, comparison, operation: comparison, expected: comparison });
  same(part("p1", "a"), part("p1", "b"));
  apart(part("p1", "a"), part("p2", "a"));
  // A chat send's key is random, and so is new each time.
  const say = (key: string, text: string) => ui.chat(id, { kind: "send", item, key, parts: [{ text }] });
  same(say("one", "Why?"), say("two", "Why?"));
  apart(say("one", "Why?"), say("one", "How?"));
  // A session's number is what is released.
  apart(ui.coordinate(id, { kind: "release_session", operation: 1, confirmedStopped: true }), ui.coordinate(id, { kind: "release_session", operation: 2, confirmedStopped: true }));

  const words = (revision: number, tip: string) => ui.converse(id, { chain: 3 as ChainN, text: "Rename it.", access: "ask" as never, revision, seen: { tip, base: null }, operation: tip });
  same(words(1, "a"), words(2, "b"));
  const source = (revision: string, text: string) => ui.saveSource(id, { path: "src/a.ts", revision, text });
  same(source("a".repeat(64), "one"), source("b".repeat(64), "one"));
  apart(source("a".repeat(64), "one"), source("a".repeat(64), "two"));
  // The one revision that names what is written: the version a Learn document is put back to.
  apart(ui.learnAction(id, 2 as LearnN, { kind: "restore", revision: 1 }), ui.learnAction(id, 2 as LearnN, { kind: "restore", revision: 2 }));
  // Only the body's own fields are left out.
  apart(ui.newReview({ token: "a", details: { token: "a" } } as never), ui.newReview({ token: "a", details: { token: "b" } } as never));
  expect(writeKey(ui.deleteReview(id))).toBe("DELETE " + base + " {}");
});

/** A page whose server answers with `answer`, or not at all when that throws. `close` asks it as the main process does. */
async function open(answer: (path: string, body: Record<string, unknown>) => unknown) {
  vi.resetModules();
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  const send = vi.fn(async (path: string, init: RequestInit) => Response.json(await answer(path, init.body ? JSON.parse(String(init.body)) : {})));
  vi.stubGlobal("fetch", send);
  const { createApi } = await import("../../src/renderer/api");
  const { NO_ANSWER } = await import("../../src/renderer/closing");
  const close = async () => {
    // Whatever just ended has been counted once the page has had a turn.
    await new Promise((turn) => setTimeout(turn, 0));
    const answers: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent(PREPARE_CLOSE, { detail: answers }));
    return (await Promise.all(answers)).every((result) => result !== false);
  };
  return { api: createApi(() => "window"), send, close, NO_ANSWER };
}
const offline = () => { throw new TypeError("fetch failed"); };

it("has a close ask about a write the server never answered, until the same write is made again and succeeds", async () => {
  let up = false;
  const { api, close, NO_ANSWER } = await open(() => (up ? { ok: true, data: null } : offline()));
  // The one object, so that it can be told from the server saying unavailable.
  expect(await api.act(id, { kind: "approve", item, expected: "a" })).toBe(NO_ANSWER);
  expect(await api.home()).toBe(NO_ANSWER);
  expect(await close()).toBe(false);
  up = true;
  expect((await api.act(id, { kind: "close_thread", thread: 1 as never })).ok).toBe(true);
  expect(await close()).toBe(false);
  expect((await api.act(id, { kind: "approve", item, expected: "b" })).ok).toBe(true);
  expect(await close()).toBe(true);
});

it("has a close go on asking about a batch the server never answered when a different one is sent after it", async () => {
  // The token is a digest of the requests that wait, and it is all in the message that tells one batch from another.
  const batch = (...waiting: string[]) => ({ kind: "send_round", operation: crypto.randomUUID(), batchToken: waiting.join() }) as const;
  let up = false;
  const { api, close } = await open(() => (up ? { ok: true, data: null } : offline()));
  await api.act(id, batch("Fix the lock."));
  expect(await close()).toBe(false);
  up = true;
  await api.act(id, batch("Add a test."));
  expect(await close()).toBe(false);
  await api.act(id, batch("Fix the lock."));
  expect(await close()).toBe(true);
});

/** As much of a review as says which rounds it has had, and as much of its checks as says which run of a command was the last. */
const rounds = (sync: number | null, tighten: number | null = null) => ({ ok: true, data: { lastRound: { sync, tighten } } });
const runs = (last: Record<string, string | null>) => ({ ok: true, data: { verification: { tests: Object.entries(last).map(([plan, run]) => ({ plan, last: run })) } } });

it.each([
  ["Sync", "send_sync", rounds(1), rounds(2), rounds(1, 2)],
  ["Tighten", "send_tighten", rounds(null, 1), rounds(null, 2), rounds(2, 1)],
] as const)("stops a close asking about a %s the server never answered once the review it reads shows a round of that kind after the one it named", async (_name, kind, same, later, other) => {
  let shows: unknown = same;
  const { api, close, NO_ANSWER } = await open((_path, body) => (body.kind === undefined ? shows : offline()));
  expect(await api.act(id, { kind, previous: 1 as RoundN })).toBe(NO_ANSWER);
  expect(await close()).toBe(false);
  // The review as it was says nothing of the click, and neither does a round of the other kind.
  await api.view(id);
  expect(await close()).toBe(false);
  shows = other;
  await api.view(id);
  expect(await close()).toBe(false);
  // The round after the one the click named is the one it sent, or one sent in its place. The page shows it either way.
  shows = later;
  await api.view(id);
  expect(await close()).toBe(true);
});

it("stops a close asking about a run of the tests the server never answered once the checks it reads show a run of that command after the one it named", async () => {
  let shows: unknown = runs({ unit: "r1", lint: "r0" });
  const { api, close, NO_ANSWER } = await open((_path, body) => (body.kind === "check" ? shows : offline()));
  expect(await api.verify(id, { kind: "run_tests", plan: "unit", token: "t", previous: "r1" })).toBe(NO_ANSWER);
  expect(await close()).toBe(false);
  await api.verify(id);
  expect(await close()).toBe(false);
  // Another command's run is not this one's.
  shows = runs({ unit: "r1", lint: "r2" });
  await api.verify(id);
  expect(await close()).toBe(false);
  shows = runs({ unit: "r2", lint: "r2" });
  await api.verify(id);
  expect(await close()).toBe(true);
});

it("asks nothing about a Sync whose round the page read while its answer was still awaited", async () => {
  let drop!: () => void;
  const lost = new Promise<never>((_resolve, reject) => { drop = () => reject(new TypeError("fetch failed")); });
  const { api, close, NO_ANSWER } = await open((_path, body) => (body.kind === undefined ? rounds(1) : lost));
  const write = api.act(id, { kind: "send_sync", previous: null });
  await api.view(id);
  drop();
  expect(await write).toBe(NO_ANSWER);
  expect(await close()).toBe(true);
});

it.each([
  ["Sync", { kind: "send_sync", previous: 2 as RoundN }, rounds(1), rounds(3)],
  // A round after the one the click named, read before the click was made, is not the click's.
  ["Sync that names an older round", { kind: "send_sync", previous: 1 as RoundN }, rounds(2), rounds(3)],
  ["Tighten", { kind: "send_tighten", previous: 2 as RoundN }, rounds(null, null), rounds(null, 3)],
] as const)("goes on asking about a %s when a review that was asked for before the click arrives after it", async (_name, action, older, later) => {
  let arrives!: (answer: unknown) => void;
  const late = new Promise((resolve) => { arrives = resolve; });
  let reads = 0;
  const { api, close, NO_ANSWER } = await open((_path, body) => (body.kind !== undefined ? offline() : reads++ === 0 ? late : later));
  const read = api.view(id);
  expect(await api.act(id, action)).toBe(NO_ANSWER);
  arrives(older);
  await read;
  expect(await close()).toBe(false);
  await api.view(id);
  expect(await close()).toBe(true);
});

it("goes on asking about a second Sync the server never answered when what was read says only what became of the first", async () => {
  const arrives: ((answer: unknown) => void)[] = [];
  const { api, close, NO_ANSWER } = await open((_path, body) => (body.kind !== undefined ? offline() : new Promise((resolve) => { arrives.push(resolve); })));
  expect(await api.act(id, { kind: "send_sync", previous: 1 as RoundN })).toBe(NO_ANSWER);
  const between = api.view(id);
  // The two clicks ask for the same thing, and the page keeps one name for both.
  expect(await api.act(id, { kind: "send_sync", previous: 2 as RoundN })).toBe(NO_ANSWER);
  arrives[0]!(rounds(2));
  await between;
  expect(await close()).toBe(false);
  const after = api.view(id);
  arrives[1]!(rounds(3));
  await after;
  expect(await close()).toBe(true);
});

it("goes on asking about a run of the tests when checks that were asked for before the click arrive after it", async () => {
  let arrives!: (answer: unknown) => void;
  const late = new Promise((resolve) => { arrives = resolve; });
  let reads = 0;
  const { api, close, NO_ANSWER } = await open((_path, body) => (body.kind !== "check" ? offline() : reads++ === 0 ? late : runs({ unit: "r3" })));
  const read = api.verify(id);
  expect(await api.verify(id, { kind: "run_tests", plan: "unit", token: "t", previous: "r2" })).toBe(NO_ANSWER);
  arrives(runs({ unit: "r1" }));
  await read;
  expect(await close()).toBe(false);
  await api.verify(id);
  expect(await close()).toBe(true);
});

it("goes on asking about a Sync that names no round it saw, whatever the review reads afterwards", async () => {
  // A caller that sends no `previous` has told nobody what it was looking at, so nothing read can say what became of its click.
  const { api, close } = await open((_path, body) => (body.kind === undefined ? rounds(1) : offline()));
  await api.act(id, { kind: "send_sync" });
  await api.view(id);
  expect(await close()).toBe(false);
});

it("holds a close for a write on its way, and asks when it is refused meanwhile", async () => {
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  const { api, close } = await open(async () => {
    await waiting;
    return { ok: false, error: { code: "invalid_action", message: "The item changed." } };
  });
  const write = api.converse(id, { chain: 3 as ChainN, text: "Rename it.", access: "ask" as never });
  const closing = close();
  expect(await Promise.race([closing, new Promise((turn) => setTimeout(turn, 40, "waiting"))])).toBe("waiting");
  answer();
  expect((await write).ok).toBe(false);
  expect(await closing).toBe(false);
  expect(await close()).toBe(true);
});

it("counts neither what the app sends by itself nor a read, on the routes that also carry the user's writes", async () => {
  const { api, send, close } = await open(offline);
  await api.act(id, { kind: "check" });
  await api.verify(id);
  await api.verify(id, { kind: "check_route", run: "r1", route: "/" });
  await api.learn(id, 2 as LearnN);
  await api.topics(id, { kind: "list" });
  await api.advisory(id, { kind: "status" });
  await api.advisory(id, { kind: "preview", model: "sonnet" });
  await api.chat(id, { kind: "attach", item, file: { id: "f1", name: "a.png", mimeType: "image/png", sizeBytes: 3, type: "image", data: "AAAA" } });
  await api.chat(id, { kind: "detach", item, id: "f1" });
  await api.mark(id, { kind: "read", item, value: true });
  await api.saveNavigation(id, { page: "overview" });
  await api.setPrefs({ inOrder: true });
  await api.suggestDraft(id, "t");
  await api.adaptWriting(id, 1, null);
  // A plan the app drafts by itself, and a look at whether an opinion is ready.
  await api.advice(id, { kind: "plan", batch: "b" });
  await api.advice(id, { key: "opinion-1" });
  expect(send).toHaveBeenCalledTimes(16);
  expect(await close()).toBe(true);
});

it("holds no close for what was asked of phone access, which the page reads from the host again", async () => {
  const { api, close } = await open(offline);
  await api.deviceCommand({ kind: "enable" });
  await api.deviceCommand({ kind: "answer", allow: true, code: "042917" });
  expect(await close()).toBe(true);
});

it("counts each of the user's writes on those routes", async () => {
  const writes: ((api: ReturnType<typeof createApi>) => Promise<unknown>)[] = [
    (api) => api.act(id, { kind: "rename", title: "Locks" }),
    (api) => api.verify(id, { kind: "require_tests", plan: "unit", required: true }),
    (api) => api.learn(id, 2 as LearnN, { kind: "undo" }),
    (api) => api.topics(id, { kind: "rename", chain: 3 as ChainN, expected: "a", title: "Locks" }),
    (api) => api.advisory(id, { kind: "disagree", run: "r1", slot: 0, value: true }),
    (api) => api.advisory(id, { kind: "stop", run: "r1" }),
    (api) => api.chat(id, { kind: "send", item, key: "k", parts: [{ text: "Why?" }] }),
    (api) => api.finish(id, "t"),
    (api) => api.reassess(id, "t", []),
    (api) => api.saveSource(id, "src/a.ts", "a".repeat(64), "one"),
    (api) => api.settleV1(id),
    (api) => api.dismissAdaptation(id, item),
    (api) => api.advice(id, { kind: "opinion", text: "Is a lock needed?", provider: "codex", model: "gpt-6.3-astra", effort: "low" }),
    (api) => api.deleteReview(id),
  ];
  for (const write of writes) {
    const { api, close } = await open(offline);
    await write(api);
    expect(await close(), String(write)).toBe(false);
  }
});
