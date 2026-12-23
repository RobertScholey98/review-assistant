import { describe, expect, it } from "vitest";
import type { ChainN, ItemId } from "../../src/core/types";
import type { ReadingUpdate } from "../../src/renderer/navigation/readingUpdates";
import { atUpdate, nextUpdate, startTour } from "../../src/renderer/navigation/readingTour";
import { previous, readRoute, visit } from "../../src/renderer/navigation/state";

const origin = readRoute({
  page: { kind: "item", item: "intro", checkpoint: true },
  tabs: { active: 0, open: [{ kind: "diff", item: null, path: "a.ts", thread: null, pinned: true }] },
});
function update(n: number, seq = 2, item = "interval" as ItemId): ReadingUpdate {
  return {
    key: n + "/" + seq, kind: "question", item, title: "Keep the old interval?",
    target: { page: { kind: "item", item }, chain: n as ChainN, seq },
  };
}

describe("reviewing updates while reading", () => {
  const a = update(1);
  const b = update(2);
  const c = update(3);
  const updates = [a, b, c];
  it("uses a single Back stop for multiple conversations on an item, including when the starting page was a checkpoint", () => {
    const tour = startTour(origin.page, a.target, updates)!;
    const out = visit(origin, tour.page, false, 117, true);
    expect(atUpdate(tour, out)).toBe(tour);
    const next = nextUpdate(tour, updates)!;
    expect(next.target).toEqual(b.target);
    const another = visit(out, next.tour.page, true, 254, true);
    expect(atUpdate(tour, another)).toBeNull();
    expect(atUpdate(next.tour, another)).toBe(next.tour);
    expect(previous(another)).toMatchObject({ ...origin, restored: { top: 117 } });
  });
  it("skips resolved and replaced replies, never appends a later arrival, and tolerates a disappearing current question", () => {
    const tour = startTour(origin.page, a.target, updates)!;
    const live = [update(2, 4), update(4), c];
    const last = nextUpdate(tour, live)!;
    expect(last.target).toBe(c.target);
    expect(nextUpdate(last.tour, live)).toBeUndefined();
    expect(nextUpdate(tour, [update(2, 4)])).toBeUndefined();
  });
  it("keeps the exact clicked notification separate from the remaining questions", () => {
    const old = update(1, 1);
    const single = startTour(origin.page, old.target, updates, true)!;
    expect(single.key).toBeUndefined();
    expect(nextUpdate(single, updates)).toBeUndefined();
    expect(nextUpdate(startTour(origin.page, a.target, updates, true)!, updates)).toBeUndefined();
    expect(startTour(origin.page, { page: { kind: "overview" }, status: true }, updates)).toBeNull();
  });
  it("never revives a tour after normal navigation, lost origin, or reopening the saved page", () => {
    const tour = startTour(origin.page, b.target, updates)!;
    const out = visit(origin, tour.page, false, 90, true);
    expect(atUpdate(tour, visit(out, { kind: "overview" }))).toBeNull();
    expect(atUpdate(tour, { ...out, back: [] })).toBeNull();
    expect(atUpdate(tour, readRoute(JSON.parse(JSON.stringify(out))))).toBeNull();
  });
});
