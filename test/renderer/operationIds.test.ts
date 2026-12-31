import { afterEach, expect, it, vi } from "vitest";
import type { LearnN } from "../../src/core/learning/types";
import type { ChainN, ItemId, ReviewId } from "../../src/core/types";
import { createApi } from "../../src/renderer/api";

const id = "r_example1" as ReviewId;
const item = "pencil" as ItemId;
const HEADER = "x-review-operation";
/** The form the host accepts. */
const FORM = /^[A-Za-z0-9._:-]{8,128}$/;

const done = () => ({ ok: true, data: null });
const refused = () => ({ ok: false, error: { code: "invalid_action", message: "The item changed." } });
const signedOut = () => ({ ok: false, error: { code: "unauthorized", message: "" } });
const made = () => ({ ok: false, error: { code: "applied", message: "The change was made. Read the review again." } });
const offline = () => { throw new TypeError("fetch failed"); };
const sync = { kind: "send_sync" } as const;

/** A page whose host answers each request with what `host.answer` gives when it is sent, or not at all when that throws. */
function page() {
  const host = { answer: done as () => unknown };
  const send = vi.fn(async (_path: string, _init: RequestInit) => Response.json(await host.answer()));
  vi.stubGlobal("fetch", send);
  /** The operation ID each request went out with, in the order they were sent. */
  const ids = () => send.mock.calls.map(([, init]) => (init.headers as Record<string, string>)[HEADER]);
  /** The same, of the requests that carried one. */
  const sent = () => ids().filter((one) => one !== undefined);
  return { api: createApi(() => "window"), host, send, ids, sent };
}

const approve = (expected = "a") => ({ kind: "approve", item, expected }) as const;
const file = (value: "all" | number[]) => ({ kind: "file", path: "src/a.ts", fingerprint: "f1", value }) as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("gives a write the user made an operation ID, in its header and nowhere else", async () => {
  const { api, send, ids } = page();
  await api.act(id, approve());
  await api.deleteReview(id);
  // A session's number names what is released. It is no ID of an attempt.
  await api.coordinate(id, { kind: "release_session", operation: 1, confirmedStopped: true });
  for (const [path, init] of send.mock.calls) {
    const headers = init.headers as Record<string, string>;
    expect(headers[HEADER]).toMatch(FORM);
    expect(headers.authorization).toBe("Bearer window");
    expect(path + String(init.body)).not.toContain(headers[HEADER]);
  }
  expect(new Set(ids()).size).toBe(3);
});

it("gives none to a read, nor to what the app sends by itself", async () => {
  const { api, ids } = page();
  await api.home();
  await api.view(id);
  await api.workspace(id);
  await api.prefs();
  await api.act(id, { kind: "check" });
  await api.verify(id);
  await api.learn(id, 2 as LearnN);
  await api.topics(id, { kind: "list" });
  await api.models(true);
  await api.saveNavigation(id, { page: "overview" });
  await api.mark(id, { kind: "read", item, value: true });
  // An attachment's data would be kept with its ID.
  await api.chat(id, { kind: "attach", item, file: { id: "f1", name: "a.png", mimeType: "image/png", sizeBytes: 3, type: "image", data: "AAAA" } });
  expect(ids()).toEqual(Array.from({ length: 12 }, () => undefined));
});

it("gives none to a request whose body names its own operation", async () => {
  const { api, ids } = page();
  await api.converse(id, { chain: 3 as ChainN, text: "Rename it.", access: "ask" as never, operation: "words-0001" });
  await api.act(id, { kind: "send_round", operation: "round-0001", batchToken: "a" });
  await api.act(id, { kind: "part", action: "resolve", key: "p1", comparison: "a", operation: "part-0001", expected: "a" });
  expect(ids()).toEqual([undefined, undefined, undefined]);
  // The same comment without one is a write like any other.
  await api.converse(id, { chain: 3 as ChainN, text: "Rename it.", access: "ask" as never });
  expect(ids()[3]).toMatch(FORM);
});

/** Every ID is one the host accepts, and no two are the same. */
function distinct(sent: readonly (string | undefined)[], count: number) {
  expect(sent).toHaveLength(count);
  for (const one of sent) expect(one).toMatch(FORM);
  expect(new Set(sent).size).toBe(count);
}

it("gives the same request a new ID each time it is made, whatever the host answered the one before", async () => {
  for (const answer of [done, refused, made, signedOut, offline]) {
    const { api, host, sent } = page();
    host.answer = answer;
    await api.act(id, approve());
    await api.act(id, approve());
    host.answer = done;
    await api.act(id, approve());
    distinct(sent(), 3);
  }
});

it("gives the same request a new ID after no answer, whatever the page read between", async () => {
  const { api, host, sent } = page();
  host.answer = offline;
  await api.act(id, sync);
  // Nothing read at all.
  await api.act(id, sync);
  host.answer = done;
  const reads = [
    () => api.view(id),
    () => api.act(id, { kind: "check" }),
    () => api.item(id, item),
    () => api.workspace(id),
    () => api.verify(id),
    () => api.home(),
    () => api.view("r_example2" as ReviewId),
  ];
  for (const read of reads) {
    expect((await read()).ok).toBe(true);
    host.answer = offline;
    await api.act(id, sync);
    host.answer = done;
  }
  // A read that failed or had no answer is no different.
  for (const failed of [refused, signedOut, offline]) {
    host.answer = failed;
    expect((await api.view(id)).ok).toBe(false);
    host.answer = offline;
    await api.act(id, sync);
  }
  distinct(sent(), 2 + reads.length + 3);
});

it("gives the same request made twice at once an ID each", async () => {
  const { api, sent } = page();
  await Promise.all([api.act(id, approve()), api.act(id, approve()), api.act(id, approve())]);
  distinct(sent(), 3);
});

it("gives the same request a new ID while the one before it is still under way, and after its answer comes late", async () => {
  const { api, host, sent } = page();
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  host.answer = async () => {
    await waiting;
    return done();
  };
  const early = api.act(id, sync);
  host.answer = offline;
  await api.act(id, sync);
  answer();
  expect((await early).ok).toBe(true);
  await api.act(id, sync);
  distinct(sent(), 3);
});

it("gives a mark and a preference a new ID each time too", async () => {
  const { api, host, sent } = page();
  host.answer = offline;
  await api.mark(id, file("all"));
  await api.mark(id, file("all"));
  await api.setPrefs({ inOrder: true });
  await api.setPrefs({ inOrder: true });
  host.answer = done;
  await api.mark(id, file("all"));
  await api.setPrefs({ inOrder: true });
  distinct(sent(), 6);
});

it("gives every kind of write a new ID when it is made again, on whatever path", async () => {
  const { api, host, sent } = page();
  const writes = [
    () => api.act(id, sync),
    () => api.act(id, { kind: "send_tighten" }),
    () => api.act(id, { kind: "settle", settled: true }),
    () => api.verify(id, { kind: "run_tests", plan: "p1", token: "a" }),
    () => api.topics(id, { kind: "rename", chain: 3 as ChainN, expected: "a", title: "Naming" }),
    () => api.startChain(id, { about: { kind: "review" }, text: "Rename it." }),
    () => api.mark(id, { kind: "note", item, value: "Check the names.", previous: "" }),
    () => api.deleteReview(id),
    () => api.newReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: "/repo" }),
    () => api.settleV1(id),
  ];
  host.answer = offline;
  for (const write of writes) await write();
  host.answer = done;
  for (const write of writes) await write();
  for (const write of writes) await write();
  distinct(sent(), 3 * writes.length);
});

it("sends a body that names its own operation with no header however often it is made, and takes no ID from it", async () => {
  const { api, host, ids } = page();
  const round = { kind: "send_round", operation: "round-0001", batchToken: "a" } as const;
  host.answer = offline;
  await api.act(id, round);
  await api.act(id, approve());
  await api.act(id, round);
  host.answer = done;
  await api.act(id, round);
  await api.act(id, approve());
  const [first, approved, second, third, again] = ids();
  expect([first, second, third]).toEqual([undefined, undefined, undefined]);
  distinct([approved, again], 2);
  expect(approved).not.toBe(round.operation);
});

it("changes nothing about IDs when the host answers that the write was made", async () => {
  const { api, host, ids, sent } = page();
  host.answer = made;
  expect((await api.act(id, sync)).ok).toBe(false);
  // The page reads the review again after such an answer, and the read carries no ID.
  host.answer = done;
  await api.view(id);
  await api.act(id, { kind: "check" });
  await api.act(id, sync);
  host.answer = made;
  await api.act(id, sync);
  expect(ids().slice(1, 3)).toEqual([undefined, undefined]);
  distinct(sent(), 3);
});
