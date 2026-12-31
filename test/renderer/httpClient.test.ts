import { afterEach, expect, it, vi } from "vitest";
import { ui } from "../../src/core/http/ui";
import type { LearnN } from "../../src/core/learning/types";
import type { BlobHash, ReviewId } from "../../src/core/types";
import { answered, createApi, followAddress, type Asked } from "../../src/renderer/api";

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
