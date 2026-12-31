import { afterEach, expect, it, vi } from "vitest";
import { ui } from "../../src/core/http/ui";
import type { LearnN } from "../../src/core/learning/types";
import { PREPARE_CLOSE, type BlobHash, type ChainN, type ItemId, type ReviewId } from "../../src/core/types";
import { answered, createApi, followAddress, writeKey, type Asked } from "../../src/renderer/api";

const id = "r_example1" as ReviewId;
const base = "/v1/ui/reviews/" + id;

const listeners = () => ({ onReview: vi.fn(), onReviews: vi.fn(), onUpdate: vi.fn(), onWorktree: vi.fn(), onOpen: vi.fn() });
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
