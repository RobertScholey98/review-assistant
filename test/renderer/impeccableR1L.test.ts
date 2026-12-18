import { createElement, type ContextType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { LearnView } from "../../src/core/learning/types";
import type { ItemId, ItemListing, ReviewId, ReviewView } from "../../src/core/types";
import { ChapterCheckpoint } from "../../src/renderer/chapter/Chapter";
import { LearnContext, LearnIntegration, SourceLinks } from "../../src/renderer/learning/Learning";
import { ReviewMemory } from "../../src/renderer/navigation/storage";
import { ReadingContext } from "../../src/renderer/readingState";

const item = "limit" as ItemId;
const id = "reading" as ReviewId;

function source(n: number, section = "summary", working = false) {
  return {
    n, source: { about: { kind: "section", item, section } },
    current: { n: 1, document: { title: "Explanation " + n } },
    questions: working ? [{ state: { kind: "working" } }] : [], suggestions: { kind: "ready" },
  } as unknown as LearnView;
}

function renderLinks(learning: LearnView[], fields = {}) {
  const memory = new ReviewMemory({}, id, fields, vi.fn());
  const review = { review: { id }, learning } as unknown as ReviewView;
  return renderToStaticMarkup(createElement(LearnIntegration.Provider, { value: { memory } },
    createElement(LearnContext.Provider, { value: { open: vi.fn(), review, item } },
      createElement(SourceLinks, { section: "summary" }))));
}

it("keeps short lists direct and groups explanations only at their own source", () => {
  const links = [source(1), source(2), source(3, "why")];
  const html = renderLinks(links);
  expect(html).not.toContain("data-learn-sources");
  expect(html.match(/data-learn-source="\d+"/g)).toEqual(['data-learn-source="1"', 'data-learn-source="2"']);
  const grouped = renderLinks([...links, source(4)]);
  expect(grouped).toContain("3 explanations");
  expect(grouped).toContain('aria-expanded="false"');
  expect(grouped).not.toContain('data-learn-source="');
});

it("keeps a quote-only draft directly available and counts other work without revealing private draft text", () => {
  const html = renderLinks([source(1, "summary", true), source(2), source(3)], {
    "learn-2-draft": { quotes: [{ passage: "p1", quote: "saved quote", comment: "private words" }] },
  });
  expect(html).toContain('data-learn-source="2"');
  expect(html).toContain("Draft");
  expect(html).toContain("1 pending");
  expect(html).not.toMatch(/private words|saved quote/);
  expect(renderLinks([source(1), source(2), source(3, "summary", true)])).toContain("Writing…");
});

it("offers the question before revisiting read items and keeps parked items and the question source in reach", () => {
  const items = [
    { id: "first", title: "First", approval: { state: "approved" } },
    { id: item, title: "Limit", approval: { state: "none" }, reviewCheck: { questions: ["Is that intended?"] } },
    { id: "later", title: "Later", approval: { state: "none" } },
  ] as unknown as ItemListing[];
  const review = { items, itemChains: [], review: {} } as unknown as ReviewView;
  const reading = { ready: true, read: new Set(items.map(i => i.id)), parked: new Set(["later"]) } as ContextType<typeof ReadingContext>;
  const html = renderToStaticMarkup(createElement(ReadingContext.Provider, { value: reading },
    createElement(ChapterCheckpoint, {
      review, current: { key: "last", n: 1, kind: "chapter", title: "Limits", items },
      onItem: vi.fn(), onQuestion: vi.fn(), onFinish: vi.fn(), onChain: vi.fn(), onOverview: vi.fn(),
    })));
  expect(html).toContain("1 of 3 approved · 0 unread · 1 parked");
  expect(html).toMatch(/Is that intended\?.*data-checkpoint-decision="limit".*data-checkpoint-item="limit".*data-checkpoint-item="later".*<details>.*data-checkpoint-item="first"/);
  expect(html.match(/data-checkpoint-item=/g)).toHaveLength(3);
});
