import { describe, expect, it } from "vitest";
import type { ItemId, ItemListing } from "../../src/core/types";
import { automaticLayout, choiceOf, neighbours } from "../../src/renderer/chapter/reading";
import { previous, readRoute, visit } from "../../src/renderer/navigation/state";

const short = { readingLength: 520, files: 1 };
const page = { kind: "item", item: "settings" as ItemId } as const;
const checkpoint = { ...page, checkpoint: true } as const;

describe("chapter reading", () => {
  it("flows a small group of concise items, with single pages for heavier or unknown material", () => {
    expect(automaticLayout([short, short])).toBe("flow");
    expect(automaticLayout([short])).toBe("single");
    expect(automaticLayout([short, { ...short, readingLength: 1800 }])).toBe("single");
    expect(automaticLayout([short, { ...short, files: 4 }])).toBe("single");
    expect(automaticLayout([short, { files: 1 }])).toBe("single");
    expect(automaticLayout(Array(300).fill(short))).toBe("single");
  });

  it("uses automatic layout for missing or unrecognised settings", () => {
    expect([null, true, {}, "flow", "single", "auto"].map(choiceOf)).toEqual(["auto", "auto", "auto", "flow", "single", "auto"]);
  });

  it("loads a bounded neighbourhood even for a manually expanded migration", () => {
    const items = Array.from({ length: 300 }, (_, index) => ({ id: ("screen-" + index) as ItemId } as ItemListing));
    const group = { kind: "chapter", n: 1, key: "chapter-1", title: "Screens", items } as const;
    expect(neighbours(group, items[0]!.id)).toEqual(items.slice(0, 3));
    expect(neighbours(group, items[150]!.id)).toEqual(items.slice(148, 153));
    expect(neighbours(group, items[299]!.id)).toEqual(items.slice(-3));
    expect(neighbours(group, page.item)).toEqual([]);
  });

  it("keeps the checkpoint as a distinct Back destination after restart", () => {
    const at = visit(readRoute({ page }), checkpoint, false, 620);
    const next = visit(at, { kind: "item", item: "alerts" as ItemId });
    const back = previous(readRoute(JSON.parse(JSON.stringify(next))));
    expect(back.page).toEqual(checkpoint);
    expect(previous(back)).toMatchObject({ page, restored: { top: 620 } });
    expect(readRoute({ page: { ...page, checkpoint: "true" } }).page).toEqual(page);
  });

  it("keeps Back history short when the active item changes by scrolling", () => {
    const at = visit(readRoute({}), page);
    const moved = visit(at, { kind: "item", item: "form" as ItemId }, true);
    expect(previous(moved).page).toEqual({ kind: "overview" });
  });
});
