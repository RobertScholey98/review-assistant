import { afterEach, expect, it, vi } from "vitest";
import { ui } from "../../src/core/http/ui";
import type { LearnN } from "../../src/core/learning/types";
import type { BlobHash, ReviewId } from "../../src/core/types";
import { createApi } from "../../src/renderer/api";

const id = "r_example1" as ReviewId;
const base = "/v1/ui/reviews/" + id;

afterEach(() => vi.unstubAllGlobals());

it("exposes the UI routes through the window facade, including Learn and model variants", async () => {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: true, data: null }));
  vi.stubGlobal("fetch", send);
  const api = createApi("window");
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
  const api = createApi("window");
  // Abort the reconnect loop from fetch after recording the first stream request.
  await api.events({ onReview: vi.fn(), onReviews: vi.fn(), onUpdate: vi.fn(), onWorktree: vi.fn(), onOpen: vi.fn() }, controller.signal);
  expect(await api.blobUrl(hash)).toBeNull();
  expect(send.mock.calls.map(([path]) => path)).toEqual(["/v1/ui/events", "/v1/ui/blobs/" + hash]);
  for (const [, init] of send.mock.calls) expect(init.headers).toMatchObject({ authorization: "Bearer window" });
});

it("ignores callback arguments for endpoints with no body or query", async () => {
  const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: true, data: null }));
  vi.stubGlobal("fetch", send);
  const api = createApi("window");
  const click = { type: "click" };
  const invoke = (callback: (event: typeof click) => Promise<unknown>) => callback(click);
  await invoke(api.checkUpdate);
  await invoke(api.home);
  expect(send.mock.calls.map(([path, init]) => [path, init.body])).toEqual([
    ["/v1/ui/update/check", undefined],
    ["/v1/ui/home", undefined],
  ]);
});
