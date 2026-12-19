import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { StoryBlock } from "../../src/core/reading";
import type { ItemId, ItemListing, ReviewId, ReviewView } from "../../src/core/types";
import { StoryBlocks } from "../../src/renderer/document/Story";
import { approvalLabel } from "../../src/renderer/document/coverage";
import { ReviewMemory } from "../../src/renderer/navigation/storage";

const blocks: StoryBlock[] = [
  { kind: "example", key: "requests", title: "Requests", cases: [
    { label: "First", input: "1", after: "Allowed" }, { label: "Second", input: "2", after: "Refused" },
  ] },
  { kind: "detail", key: "reason", title: "Reason", text: "Further details." },
  { kind: "concern", text: "This changes behaviour." },
];

function render(fields: Record<string, unknown>, revision = 2) {
  const host = {
    review: { review: { settledAt: null }, files: [] },
    item: { id: "limit", revision: { n: revision }, content: { story: { blocks }, excerpts: [] } },
  } as unknown as ComponentProps<typeof StoryBlocks>["host"];
  return renderToStaticMarkup(createElement(StoryBlocks, {
    host, memory: new ReviewMemory({}, "review" as ReviewId, fields, vi.fn()),
    links: { available: [], line: vi.fn(), open: vi.fn() },
  }));
}

describe("returning to a story", () => {
  const saved = { "story:limit:2:page:requests": 1, "story:limit:2:page:reason": true };

  it("restores the case and native disclosure before layout, even with a promoted concern", () => {
    const html = render(saved);
    expect(html).toContain("Refused");
    expect(html).toContain("<details open");
    expect(html).not.toContain("Allowed");
  });

  it("ignores choices from another revision and malformed saved values", () => {
    for (const html of [render(saved, 3), render({ "story:limit:2:page:requests": 99, "story:limit:2:page:reason": "false" })]) {
      expect(html).toContain("Allowed");
      expect(html).not.toContain("Refused");
      expect(html).not.toContain("<details open");
    }
  });
});

it("only labels a known empty decision as explanation only", () => {
  const item = { id: "limit" as ItemId, decisionToken: "current" };
  const view = { git: { kind: "ok" } as ReviewView["git"], items: [item as ItemListing], files: [] };
  expect(approvalLabel(view, item).label).toBe("Explanation only");
  expect(approvalLabel(view, { ...item, decisionToken: "old" }).label).toBe("Code scope unavailable");
});
