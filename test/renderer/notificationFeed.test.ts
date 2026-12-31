import { expect, it } from "vitest";
import type { ReviewId, ReviewListing, ReviewView, Result } from "../../src/core/types";
import { activityFacts, statusFacts } from "../../src/renderer/navigation/notifications";
import { ReviewMemory } from "../../src/renderer/navigation/storage";
import { activitySections, notificationFeed, readRow } from "../../src/renderer/navigation/useNotifications";

const first = "2026-12-18T18:01:00Z";
const next = "2026-12-18T18:02:00Z";
const question = { kind: "reply", by: { kind: "ask" }, seq: 2, at: first, text: "Include **older** payments?" };
const chain = {
  anchor: { kind: "item", item: "billing" }, n: 7, state: "waiting", entries: [question],
  ask: { clarification: { reply: 2 } },
};
const review = {
  review: { id: "a", settledAt: null }, items: [{ id: "billing", title: "Payments", approval: { state: "none" } }],
  threads: [], chains: [], itemChains: [chain],
  attention: [{ id: "clarify/7/2", at: first, kind: "question", chain: 7, title: "Needs your reply", detail: question.text }],
} as unknown as ReviewView;

it("lists a clarification once, with the actual question, and falls back to the right conversation after removal", () => {
  const facts = activityFacts(review);
  expect(facts).toMatchObject([{ kind: "question", title: "Include older payments?", at: first, origin: "Payments",
    target: { page: { kind: "item", item: "billing" }, chain: 7, seq: 2 } }]);
  expect(facts[0]!.key).not.toContain("payments");
  expect(facts[0]!.previousKey).toBe(statusFacts(review)[0]!.key);
  expect(activityFacts({ ...review, items: [] })).toMatchObject([{ key: facts[0]!.key,
    target: { page: { kind: "comments", filter: "waiting", at: 7 } } }]);
  expect(activityFacts({ ...review, review: { ...review.review, settledAt: next } })).toEqual([]);
});

it("orders individual events across reviews by time alone and scopes read state even for identical event IDs", () => {
  const a = { id: "a" as ReviewId, settledAt: null } as ReviewListing;
  const b = { ...a, id: "b" as ReviewId };
  const older = activityFacts(review)[0]!;
  const newer = { ...older, key: "new", at: next, kind: "reply" as const };
  const rows = new Map([
    [a.id, { facts: [older], memory: new ReviewMemory({}, a.id, { notificationReads: [older.key] }, () => {}) }],
    [b.id, { facts: [older, newer], memory: new ReviewMemory({}, b.id, {}, () => {}) }],
  ]);
  const feed = notificationFeed([a, b], rows);
  expect(activitySections(feed, null).map(([kind, entries]) => [kind, entries.map(e => e.review.id)])).toEqual([
    ["reply", ["b"]], ["question", ["a", "b"]],
  ]);
  expect(activitySections(feed, a.id).map(([kind, entries]) => [kind, entries.length])).toEqual([["question", 1]]);
  expect(feed.map(e => [e.review.id, e.fact.kind, e.unread])).toEqual([
    ["b", "reply", true], ["a", "question", false], ["b", "question", true],
  ]);
  expect(notificationFeed([a, { ...b, settledAt: next }], rows)).toHaveLength(1);
  expect(activityFacts(review)[0]?.target.seq).toBe(2);
});

it("keeps service handles out of the preview and targets the exact session", () => {
  const key = "session/" + "a".repeat(64);
  const source = { ...review, itemChains: [], sessions: [{ key, title: "**Writer** · " + key, pending: 1 }],
    attention: [{ id: "session", at: next, kind: "request", target: { kind: "session", key }, title: "Respond", detail: key }] } as unknown as ReviewView;
  const [row] = activityFacts(source);
  expect(row).toMatchObject({ detail: "Writer · this session", target: { work: { kind: "session", key } } });
});

it("reads what a review has to notify of, and nothing of one that went before all of it was read", async () => {
  const id = "a" as ReviewId;
  const memory = new ReviewMemory({}, id, {}, () => {});
  const ok = (view: ReviewView): Result<ReviewView> => ({ ok: true, data: view });
  const no = (code: "not_found" | "unavailable"): Result<ReviewView> => ({ ok: false, error: { code, message: "No." } });
  const settled = { ...review, review: { ...review.review, settledAt: next } };
  /** The view's answers in turn, and whether what the page keeps of the review could be read. */
  const read = (views: Result<ReviewView>[], kept = true) =>
    readRow({ view: async () => views.shift()! }, { load: async () => { if (!kept) throw new Error("This review isn't here."); return memory; } }, id);
  expect(await read([ok(review)])).toEqual({ memory, facts: activityFacts(review) });
  expect(await read([no("not_found")])).toBeNull();
  // Its view was answered, and it was archived and deleted before the rest was.
  expect(await read([ok(settled)], false)).toBeNull();
  expect(await read([ok(review), no("not_found")], false)).toBeNull();
  await expect(read([ok(review), ok(review)], false)).rejects.toThrow();
  await expect(read([no("unavailable"), no("unavailable")], false)).rejects.toThrow();
  await expect(read([no("unavailable")])).rejects.toThrow();
});
