import { describe, expect, it } from "vitest";
import type { ItemId, ItemListing } from "../../src/core/types";
import { guideCautions, guideProgress, progressBands } from "../../src/renderer/navigation/progress";

function listing(index: number, patch: Partial<ItemListing> = {}): ItemListing {
  return {
    id: ("fixture-" + index) as ItemId,
    title: "Uncertain exception", approval: { state: "none" }, freshness: "current", ...patch,
  } as ItemListing;
}

describe("Review guide", () => {
  it("keeps every item in reading order inside its own chapter at migration scale", () => {
    const items = Array.from({ length: 303 }, (_, index) => listing(index));
    const first = listing(0, { approval: { state: "approved", at: "today" } });
    items[0] = first;
    const third = items[2]!;
    const seen = new Set(items.slice(0, 3).map(item => item.id));
    const progress = guideProgress(items, seen, new Set([third.id]), third.id);
    const groups = [{ items: items.slice(0, 3) }, ...Array.from({ length: 10 }, (_, n) =>
      ({ items: items.slice(3 + n * 30, 33 + n * 30) }))];
    const bands = progressBands(progress, groups);
    expect(bands).toHaveLength(11);
    expect(bands.flatMap(band => band.steps.map(step => step.id))).toEqual(items.map(item => item.id));
    expect(bands[0]?.steps).toEqual([
      { id: first.id, state: "done" }, { id: items[1]!.id, state: "read" }, { id: third.id, state: "held" },
    ]);
    expect(bands[1]?.steps.every(step => step.state === "todo")).toBe(true);
    expect(progress).toMatchObject({ seen: 3, parked: 1, position: 3, total: 303 });
    const columns = bands.reduce((sum, band) => sum + band.columns, 0);
    expect((172 - 2 * bands.length) / columns).toBeGreaterThanOrEqual(2);
  });

  it("gives up separators before squeezing marks, and keeps short reviews in one row", () => {
    const items = Array.from({ length: 100 }, (_, n) => listing(n));
    const groups = items.map(item => ({ items: [item] }));
    const progress = guideProgress(items, new Set(), new Set(), null);
    expect(progressBands(progress, groups)).toMatchObject([{ steps: progress.steps }]);
    expect(progressBands(guideProgress(items.slice(0, 10), new Set(), new Set(), null), groups.slice(0, 10))).toEqual([]);
  });

  it("flags only real links and outstanding checks, including on reviews without a guide", () => {
    const check = { token: "current", tip: "tip", questions: [], files: [], changed: false, outdated: true };
    const linked = listing(1);
    const question = listing(2, { reviewCheck: { ...check, questions: ["Save a draft?"] } });
    const prior = listing(3, { freshness: "behind" });
    const pending = listing(4, { freshness: "pending", reviewCheck: check });
    const stale = listing(5, { approval: { state: "stale", at: "today" } });
    const items = [listing(0), linked, question, prior, pending, stale];
    expect(guideCautions(items).has(linked.id)).toBe(false);
    const labels = guideCautions(items, [linked.id, linked.id, question.id, listing(6).id]);
    expect([...labels]).toEqual([
      [linked.id, "Worth checking"], [question.id, "Open question"], [prior.id, "Earlier revision"],
      [pending.id, "Pending revision"], [stale.id, "Changed since approval"],
    ]);
  });
});
