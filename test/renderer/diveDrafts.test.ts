import { describe, expect, it } from "vitest";
import type { DiveN, DiveView, ItemId, ReviewId } from "../../src/core/types";
import { draftsOf, stranded, takeDrafts, type Draft } from "../../src/renderer/diveDrafts";

const T0 = "2026-01-01T00:00:00.000Z";
const HERE = "colour-tokens" as ItemId;
const THERE = "retry-with-backoff" as ItemId;
const common = (n: number) => ({ n: n as DiveN, section: "risk" as const, parent: null, quote: "No end-to-end test fails a save.", diff: null, againOf: null, link: null, createdAt: T0 });
const talking = (n: number): DiveView => ({ ...common(n), state: "open", phase: { kind: "working", step: "running" }, turns: [], since: T0 });
const landed = (n: number): DiveView => ({ ...common(n), state: "landed", topic: "No-reason failures", answer: "A failure with no reason shows the fallback line.", detail: null, snippets: [], stale: false, landedAt: T0 });
const drafts = (...all: [number, ItemId, string][]): Map<DiveN, Draft> => new Map(all.map(([n, item, text]) => [n as DiveN, { item, text }]));
const last = (n: number | null): DiveN | null => n as DiveN | null;

describe("stranded", () => {
  const page = { item: HERE, items: [HERE, THERE], settled: false };

  it("keeps a draft whose dive on this item still takes words", () => {
    expect(stranded(drafts([1, HERE, "Mostly the second paragraph."]), { ...page, dives: [talking(1)], last: last(1) })).toEqual([]);
  });

  it("strands a draft whose dive landed or went from the page while the user was away", () => {
    const left = drafts([1, HERE, "Mostly the second paragraph."], [2, HERE, "And the dark theme?"]);
    expect(stranded(left, { ...page, dives: [landed(1)], last: last(2) })).toEqual([1, 2]);
  });

  it("strands a draft whose dive the page was read after, though no page ever showed it", () => {
    // The user binned the dive it is nested in before the page was read again, so the page hides it.
    expect(stranded(drafts([3, HERE, "Only the light theme."]), { ...page, dives: [landed(1)], last: last(3) })).toEqual([3]);
  });

  it("keeps a draft for a dive on this item the page was read before, since it may still be starting", () => {
    expect(stranded(drafts([3, HERE, "Only the light theme."]), { ...page, dives: [landed(1)], last: last(2) })).toEqual([]);
    expect(stranded(drafts([1, HERE, "Only the light theme."]), { ...page, dives: [], last: last(null) })).toEqual([]);
  });

  it("leaves another item's drafts to that item's page", () => {
    expect(stranded(drafts([4, THERE, "Why three tries?"]), { ...page, dives: [], last: last(4) })).toEqual([]);
  });

  it("strands a draft whose item the review no longer has", () => {
    expect(stranded(drafts([4, THERE, "Why three tries?"]), { ...page, items: [HERE], dives: [], last: last(null) })).toEqual([4]);
  });

  it("strands every draft of a settled review, on any item", () => {
    const left = drafts([1, HERE, "Mostly the second paragraph."], [4, THERE, "Why three tries?"]);
    expect(stranded(left, { ...page, settled: true, dives: [talking(1)], last: last(null) })).toEqual([1, 4]);
  });
});

describe("takeDrafts", () => {
  it("answers a review's drafts and keeps none of them, and leaves another review's alone", () => {
    const review = "r_drafts_taken" as ReviewId;
    const other = "r_drafts_kept" as ReviewId;
    draftsOf(review).set(1 as DiveN, { item: HERE, text: "Mostly the second paragraph." });
    draftsOf(review).set(4 as DiveN, { item: THERE, text: "Why three tries?" });
    draftsOf(other).set(1 as DiveN, { item: HERE, text: "And the dark theme?" });
    expect(takeDrafts(review)).toEqual(["Mostly the second paragraph.", "Why three tries?"]);
    expect(takeDrafts(review)).toEqual([]);
    expect([...draftsOf(other).values()].map((draft) => draft.text)).toEqual(["And the dark theme?"]);
  });

  it("keeps one map for a review, so words a page the user left writes after a settle are there for the next take", () => {
    const review = "r_drafts_late" as ReviewId;
    const held = draftsOf(review);
    held.set(1 as DiveN, { item: HERE, text: "Mostly the second paragraph." });
    expect(takeDrafts(review)).toEqual(["Mostly the second paragraph."]);
    held.set(2 as DiveN, { item: HERE, text: "Only the light theme." });
    expect(takeDrafts(review)).toEqual(["Only the light theme."]);
  });
});
