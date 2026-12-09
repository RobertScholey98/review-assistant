import { describe, expect, it } from "vitest";
import type { ChapterN, ItemId, ItemListing, ReadingPath, ReviewView } from "../../src/core/types";
import { contentsGroups } from "../../src/renderer/contents";

const listing = (id: string, chapter: number): ItemListing => ({
  id: id as ItemId,
  chapter: chapter as ChapterN,
  title: `The ${id} item`,
  visible: false,
  ruling: "not-ruled",
  partly: false,
  approval: { state: "none" },
  freshness: "current",
  status: "none",
  threads: [],
  files: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  commented: false,
  dive: null,
});

const review = (path: ReadingPath | null): Pick<ReviewView, "chapters" | "items" | "path"> => ({
  chapters: [
    { n: 1 as ChapterN, title: "Search", blurb: "", ready: true, files: 2 },
    { n: 2 as ChapterN, title: "Saving", blurb: "", ready: true, files: 2 },
    { n: 3 as ChapterN, title: "Still to come", blurb: "", ready: false, files: 0 },
  ],
  items: [listing("back", 1), listing("scroll", 1), listing("banner", 2), listing("retry", 2)],
  path,
});

const PATH: ReadingPath = {
  groups: [
    { why: "Failed saves", items: ["banner", "retry"] as ItemId[] },
    { why: "`Back` keeps your place", items: ["scroll", "back"] as ItemId[] },
  ],
  unplaced: [],
};

const rows = (path: ReadingPath | null, inOrder: boolean) => contentsGroups(review(path), inOrder).map((group) => [group.key, group.kind, group.n, group.title, group.items.map((i) => i.id)]);

describe("contentsGroups", () => {
  const chapters = [
    ["chapter-1", "chapter", 1, "Search", ["back", "scroll"]],
    ["chapter-2", "chapter", 2, "Saving", ["banner", "retry"]],
    ["chapter-3", "chapter", 3, "Still to come", []],
  ];

  it("lists the chapters, an empty one too, while In order is off or the review has no reading order", () => {
    expect(rows(PATH, false)).toEqual(chapters);
    expect(rows(null, true)).toEqual(chapters);
    expect(rows(null, false)).toEqual(chapters);
  });

  it("lists the reading order's groups with In order on, each by its place and its why, with the why's backticks off", () => {
    expect(rows(PATH, true)).toEqual([
      ["path-banner", "path", 1, "Failed saves", ["banner", "retry"]],
      ["path-scroll", "path", 2, "Back keeps your place", ["scroll", "back"]],
    ]);
  });

  it("knows a group by its first item, so a group keeps its key when the groups change places", () => {
    const swapped: ReadingPath = { groups: [...PATH.groups].reverse(), unplaced: [] };
    expect(rows(swapped, true).map(([key, , n]) => [key, n])).toEqual([
      ["path-scroll", 1],
      ["path-banner", 2],
    ]);
  });

  it("ends with the items no group names, and has no such group when every item is placed", () => {
    const partial: ReadingPath = { groups: [{ why: "Failed saves", items: ["retry"] as ItemId[] }], unplaced: ["back", "scroll", "banner"] as ItemId[] };
    expect(rows(partial, true)).toEqual([
      ["path-retry", "path", 1, "Failed saves", ["retry"]],
      ["unplaced", "unplaced", null, "Not placed yet", ["back", "scroll", "banner"]],
    ]);
    expect(rows(PATH, true).map(([key]) => key)).toEqual(["path-banner", "path-scroll"]);
  });
});
