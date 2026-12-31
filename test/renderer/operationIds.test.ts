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
/** An answer that says which of the page's writes the host was still running when it took the request. */
const running = (names: string) => () => Response.json(done(), { headers: { "x-review-running": names } });
const sync = { kind: "send_sync" } as const;

/**
 * A page whose host answers each request with what `host.answer` gives when it is sent, or not at all when that throws.
 * An answer that is a response is given as it is, headers and all.
 */
function page() {
  const host = { answer: done as () => unknown };
  const send = vi.fn(async (_path: string, _init: RequestInit) => {
    const said = await host.answer();
    return said instanceof Response ? said : Response.json(said);
  });
  vi.stubGlobal("fetch", send);
  /** The operation ID each request went out with, in the order they were sent. */
  const ids = () => send.mock.calls.map(([, init]) => (init.headers as Record<string, string>)[HEADER]);
  return { api: createApi(() => "window"), host, send, ids };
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

it("sends the same request again with the same ID until the host answers it, and with a new one after that", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.act(id, approve());
  await api.act(id, approve());
  host.answer = done;
  await api.act(id, approve());
  await api.act(id, approve());
  const [first, second, third, fourth] = ids();
  expect(first).toMatch(FORM);
  expect([second, third]).toEqual([first, first]);
  expect(fourth).toMatch(FORM);
  expect(fourth).not.toBe(first);
});

it("makes a new ID for the same request once the host has refused it", async () => {
  const { api, host, ids } = page();
  host.answer = refused;
  await api.act(id, approve());
  await api.act(id, approve());
  const [first, second] = ids();
  expect(second).toMatch(FORM);
  expect(second).not.toBe(first);
});

it("makes a new ID for the same request once the host has said the write was made", async () => {
  const { api, host, ids } = page();
  host.answer = made;
  await api.act(id, approve());
  await api.act(id, approve());
  const [first, second] = ids();
  expect(second).toMatch(FORM);
  expect(second).not.toBe(first);
});

it("keeps the ID of a write that a stale token kept from running", async () => {
  const { api, host, ids } = page();
  host.answer = signedOut;
  await api.act(id, approve());
  host.answer = done;
  await api.act(id, approve());
  await api.act(id, approve());
  const [first, second, third] = ids();
  expect(second).toBe(first);
  expect(third).not.toBe(first);
});

it("gives each request its own ID, and tells them apart by the whole body", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.act(id, approve("a"));
  // What the user saw is part of the request, though a close counts both as the one approval.
  await api.act(id, approve("b"));
  await api.act("r_example2" as ReviewId, approve("a"));
  await api.act(id, { kind: "unapprove", item, expected: "a" });
  expect(new Set(ids()).size).toBe(4);
});

it("makes a new ID for a write made again after another to the same path was answered", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  // The host may have approved the file before it went.
  await api.mark(id, file("all"));
  host.answer = done;
  await api.mark(id, file([]));
  // The user means this approval. The first one's ID would have the host apply nothing.
  await api.mark(id, file("all"));
  const [approved, cleared, again] = ids();
  for (const made of [approved, cleared, again]) expect(made).toMatch(FORM);
  expect(new Set([approved, cleared, again]).size).toBe(3);
});

it("makes a new ID for a write made again after another to the same path got no answer either", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.mark(id, file("all"));
  await api.mark(id, file([]));
  await api.mark(id, file("all"));
  // The path keeps its last write only, so the one before it is new again as well.
  await api.mark(id, file([]));
  expect(new Set(ids()).size).toBe(4);
  await api.mark(id, file([]));
  expect(ids()[4]).toBe(ids()[3]);
});

it("makes a new ID for a write made again after one to the same path that names its own operation", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.act(id, approve());
  await api.act(id, { kind: "send_round", operation: "round-0001", batchToken: "a" });
  await api.act(id, approve());
  const [first, round, again] = ids();
  expect(round).toBeUndefined();
  expect(again).toMatch(FORM);
  expect(again).not.toBe(first);
});

it("keeps a write's ID over writes to other paths", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.act(id, approve());
  await api.act("r_example2" as ReviewId, approve());
  host.answer = done;
  await api.mark(id, file("all"));
  await api.setPrefs({ inOrder: true });
  host.answer = offline;
  await api.act(id, approve());
  await api.act("r_example2" as ReviewId, approve());
  const [first, other, , , again, otherAgain] = ids();
  expect(first).not.toBe(other);
  expect([again, otherAgain]).toEqual([first, other]);
});

it("sends the same request with one ID when it is made twice before the first is answered", async () => {
  const { api, ids } = page();
  const both = [api.act(id, approve()), api.act(id, approve())];
  await Promise.all(both);
  await api.act(id, approve());
  const [first, second, third] = ids();
  expect(second).toBe(first);
  expect(third).not.toBe(first);
});

it("keeps the ID of a path's last write when the answer to the one before it comes late", async () => {
  const { api, host, ids } = page();
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  host.answer = async () => {
    await waiting;
    return done();
  };
  const early = api.act(id, approve("a"));
  host.answer = offline;
  await api.act(id, approve("b"));
  answer();
  expect((await early).ok).toBe(true);
  await api.act(id, approve("b"));
  const [, later, again] = ids();
  expect(again).toBe(later);
});

it("gives a mark and a preference an ID by the same rule", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.mark(id, file("all"));
  await api.mark(id, file("all"));
  await api.setPrefs({ inOrder: true });
  await api.setPrefs({ inOrder: true });
  host.answer = done;
  await api.mark(id, file("all"));
  await api.setPrefs({ inOrder: true });
  await api.mark(id, file("all"));
  await api.setPrefs({ inOrder: true });
  const [approved, again, pref, prefAgain, answered, prefAnswered, next, prefNext] = ids();
  for (const made of [approved, pref, next, prefNext]) expect(made).toMatch(FORM);
  expect([again, answered]).toEqual([approved, approved]);
  expect([prefAgain, prefAnswered]).toEqual([pref, pref]);
  expect(new Set([approved, pref, next, prefNext]).size).toBe(4);
});

it("keeps the IDs of the 200 paths written to last, and forgets the ones before them", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  const write = (n: number) => api.act(("r_example" + n) as ReviewId, approve());
  for (let n = 0; n <= 200; n++) await write(n);
  const made = ids();
  expect(new Set(made).size).toBe(201);
  // Written to again, the second path is the newest, so the third is now the oldest and the next to go.
  await write(1);
  await write(200);
  await write(0);
  await write(2);
  await write(1);
  const [second, last, first, third, secondAgain] = ids().slice(201);
  expect([second, last, secondAgain]).toEqual([made[1], made[200], made[1]]);
  expect(first).toMatch(FORM);
  expect(first).not.toBe(made[0]);
  expect(third).toMatch(FORM);
  expect(third).not.toBe(made[2]);
});

/** A page whose Sync had no answer. `again` clicks it once more and says whether that carried the first one's ID. */
async function unanswered(lost: () => unknown = offline) {
  const at = page();
  at.host.answer = lost;
  await at.api.act(id, sync);
  at.host.answer = done;
  const again = async () => {
    await at.api.act(id, sync);
    const sent = at.ids().filter((one) => one !== undefined);
    expect(sent.at(-1)).toMatch(FORM);
    return sent.at(-1) === sent[0];
  };
  return { ...at, again };
}

it("makes a new ID for a request that had no answer once the page has read its review afresh", async () => {
  for (const lost of [offline, signedOut]) {
    const { api, again } = await unanswered(lost);
    expect((await api.view(id)).ok).toBe(true);
    // The page shows what the host holds now, so the same click asks for something new.
    expect(await again()).toBe(false);
  }
});

it("counts the look at git as such a read, since it answers with the review", async () => {
  const { api, again } = await unanswered();
  expect((await api.act(id, { kind: "check" })).ok).toBe(true);
  expect(await again()).toBe(false);
});

it("keeps the ID over a read that began before the write went unanswered", async () => {
  const { api, host, ids } = page();
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  host.answer = async () => {
    await waiting;
    return done();
  };
  // The host may have taken this read before the write reached it.
  const early = api.view(id);
  host.answer = offline;
  await api.act(id, sync);
  answer();
  expect((await early).ok).toBe(true);
  await api.act(id, sync);
  const [, first, second] = ids();
  expect(second).toBe(first);
  // The next read began after it.
  host.answer = done;
  await api.view(id);
  await api.act(id, sync);
  expect(ids()[4]).not.toBe(first);
});

it("keeps the ID over a read whose answer says the host is still running the write", async () => {
  const { api, host, ids, again } = await unanswered();
  const first = ids()[0]!;
  // The write may be made after this read, and the same click has to join it.
  host.answer = running(first);
  await api.view(id);
  host.answer = offline;
  expect(await again()).toBe(true);
  host.answer = running(`other-0001, ${first}`);
  await api.act(id, { kind: "check" });
  host.answer = offline;
  expect(await again()).toBe(true);
  // More than the host lists, so every write counts as running.
  host.answer = running("*");
  await api.view(id);
  host.answer = offline;
  expect(await again()).toBe(true);
  // Another write is running, and this one no longer.
  host.answer = running("other-0001");
  await api.view(id);
  expect(await again()).toBe(false);
});

it("keeps the ID over a read that failed or had no answer", async () => {
  const { api, host, again } = await unanswered();
  for (const failed of [refused, offline, signedOut, () => ({ ok: false, error: { code: "unavailable", message: "" } })]) {
    host.answer = failed;
    expect((await api.view(id)).ok).toBe(false);
    expect((await api.act(id, { kind: "check" })).ok).toBe(false);
  }
  host.answer = offline;
  expect(await again()).toBe(true);
});

it("keeps the ID over a read of another review, and over a read of less than the review", async () => {
  const { api, host, again } = await unanswered();
  await api.view("r_example2" as ReviewId);
  await api.act("r_example2" as ReviewId, { kind: "check" });
  // A review whose ID begins with this one's is another review.
  await api.view((id + "0") as ReviewId);
  await api.item(id, item);
  await api.workspace(id);
  await api.verify(id);
  await api.home();
  host.answer = offline;
  expect(await again()).toBe(true);
});

it("keeps the ID while the same request is under way again, whatever the page reads meanwhile", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.act(id, sync);
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => { answer = resolve; });
  host.answer = async () => {
    await waiting;
    throw new TypeError("fetch failed");
  };
  const retry = api.act(id, sync);
  host.answer = done;
  // The retry may not have reached the host yet, so the host's answer says nothing of it.
  await api.view(id);
  host.answer = offline;
  await api.act(id, sync);
  answer();
  await retry;
  const [first, second, , third] = ids();
  expect([second, third]).toEqual([first, first]);
});

it("makes new IDs for every unanswered write under the review that the read came after, on whatever path", async () => {
  const { api, host, ids } = page();
  const writes = [
    () => api.act(id, sync),
    () => api.startChain(id, { about: { kind: "review" }, text: "Rename it." }),
    () => api.deleteReview(id),
  ];
  host.answer = offline;
  for (const write of writes) await write();
  host.answer = done;
  await api.view(id);
  host.answer = offline;
  for (const write of writes) await write();
  const sent = ids().filter((one) => one !== undefined);
  expect(new Set(sent).size).toBe(6);
});

it("keeps a mark's ID over a read of the review", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.mark(id, file("all"));
  host.answer = done;
  await api.view(id);
  await api.workspace(id);
  await api.act(id, { kind: "check" });
  host.answer = offline;
  // A mark says what the user saw, so the same mark is the user's own words made again.
  await api.mark(id, file("all"));
  const sent = ids().filter((one) => one !== undefined);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
});

it("keeps the ID of a write to a path under no review over every read", async () => {
  const { api, host, ids } = page();
  host.answer = offline;
  await api.setPrefs({ inOrder: true });
  await api.newReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: "/repo" });
  await api.settleV1(id);
  host.answer = done;
  await api.view(id);
  await api.act(id, { kind: "check" });
  await api.home();
  await api.prefs();
  host.answer = offline;
  await api.setPrefs({ inOrder: true });
  await api.newReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: "/repo" });
  await api.settleV1(id);
  const sent = ids().filter((one) => one !== undefined);
  expect(sent).toHaveLength(6);
  expect(sent.slice(3)).toEqual(sent.slice(0, 3));
});
