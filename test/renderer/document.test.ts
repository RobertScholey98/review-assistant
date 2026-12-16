import { describe, expect, it, vi } from "vitest";
import type { ItemId, ReviewView } from "../../src/core/types";
import { rationale, fenceLanguages } from "../../src/renderer/document/content";
import { fileReferences, folder, itemReferences, readSearch, searchReferences } from "../../src/renderer/document/referenceIndex";

describe("document evidence", () => {
  it("only labels an explicitly attributed explanation", () => {
    const sources = ["commit", "reviewer", "handoff", "pull-request", "linked-work", "inference", "unknown"];
    expect(sources.map(source => rationale(source).source)).toEqual(sources);
    expect(new Set(sources.map(source => rationale(source).label)).size).toBe(sources.length);
    for (const source of [undefined, "The commit says", "ruling", { author: "Reviewer" }]) {
      expect(rationale(source)).toEqual({ source: undefined, label: "Why" });
    }
  });

  it("matches only supported fence syntax, ignores nested fences and keeps an unterminated block", () => {
    expect(fenceLanguages(["~~~ts", "```css", "~~~", "```", "text", "```", "~~~html><img", "~~~", "``` js"].join("\r\n")))
      .toEqual(["code.ts", "", "", "code.js"]);
  });
});

const id = (i: number) => ("row-" + i) as ItemId;
const review = {
  items: Array.from({ length: 300 }, (_, i) => ({
    id: id(i), title: "Screen " + i, chapter: i < 150 ? 1 : 2,
    approval: { state: i === 2 ? "approved" : i === 3 ? "stale" : "none" },
  })),
  chapters: [{ n: 1, title: "Fleet" }, { n: 2, title: "Reports" }],
  files: Array.from({ length: 304 }, (_, i) => ({
    path: "src/views/Settings" + i + ".tsx", items: i < 300 ? [id(i)] : [],
    coverage: { approved: i === 3, gaps: i === 3 ? [1] : [], unmapped: i >= 300 },
  })),
} as unknown as ReviewView;
const reading = { ready: true, read: new Set([id(1), id(3)]), parked: new Set([id(1)]) };

describe("document references", () => {
  it("keeps all items in order, and combines chapter, file and text search for a direct jump", () => {
    const open = vi.fn();
    const rows = itemReferences(review, review.items, reading, open);
    const all = searchReferences(rows, readSearch({}));
    expect(all.map(([group]) => group)).toEqual(["1 · Fleet", "2 · Reports"]);
    expect(all.flatMap(([, entries]) => entries.map(entry => entry.id))).toEqual(review.items.map(item => item.id));
    const results = searchReferences(rows, readSearch({ query: "  RePORTS   settings299.tsx " }));
    expect(results[0]?.[1]).toHaveLength(1);
    results[0]?.[1][0]?.open?.();
    expect(open).toHaveBeenCalledWith(id(299));
    expect(searchReferences(rows, readSearch({ query: "screen 299", group: "1 · Fleet" }))).toEqual([]);
  });

  it("keeps seen, parked, approved and changed states independent", () => {
    const rows = itemReferences(review, review.items, reading, vi.fn());
    expect(rows[1]?.filters).toEqual(["Seen", "Parked", "Not approved"]);
    expect(rows[2]?.filters).toEqual(["Unseen", "Approved"]);
    expect(rows[3]?.filters).toEqual(["Seen", "Changed since approval", "Not approved"]);
    expect(itemReferences(review, [review.items[1]!], null, vi.fn())[0]?.filters).toEqual(["Not approved"]);
    const result = searchReferences(rows, readSearch({ filter: "Not approved" }));
    expect(result.flatMap(([, entries]) => entries)).toHaveLength(299);
  });

  it("keeps every changed file and shows evidence gaps even on approved files", () => {
    const open = vi.fn();
    const rows = fileReferences(review, open);
    const result = searchReferences(rows, readSearch({ filter: "Evidence gaps" }));
    expect(result[0]?.[1]).toHaveLength(5);
    expect(result[0]?.[1][0]?.filters).toEqual(["Approved", "Evidence gaps"]);
    result[0]?.[1].at(-1)?.open?.();
    expect(open).toHaveBeenCalledWith("src/views/Settings303.tsx");
    expect(searchReferences(rows, readSearch({}))[0]?.[1]).toHaveLength(304);
    expect(folder("README.md")).toBe("Repository root");
  });

  it("restores the local query and position defensively", () => {
    const search = { query: "reports", group: "2 · Reports", filter: "Seen", top: 189 };
    expect(readSearch(search)).toEqual(search);
    expect(readSearch({ query: null, group: [], filter: {}, top: Infinity })).toEqual(readSearch(undefined));
  });
});
