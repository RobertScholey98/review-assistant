import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FileView, ItemId, ItemListing, ReviewView } from "../../src/core/types";
import { exampleIndex } from "../../src/renderer/document/content";
import { approvalLabel } from "../../src/renderer/document/coverage";
import { ReadingContext } from "../../src/renderer/readingState";
import { VerdictBar } from "../../src/renderer/VerdictBar";

it("keeps the three-digit target and scope beside the compact reapproval button", () => {
  const props = {
    item: { id: "retry", decisionToken: "now", content: { title: "Retry timing" }, approval: { state: "stale" } },
    review: { privateRuntime: true, review: { settledAt: null }, git: { kind: "ok" }, items: [{ id: "retry", decisionToken: "now" }], files: [] },
    position: 302, column: {}, checkpoint: true, nextTitle: null,
  } as unknown as ComponentProps<typeof VerdictBar>;
  const html = renderToStaticMarkup(createElement(ReadingContext, {
    value: { notes: new Map(), reminders: new Map(), noteSources: new Map(), decisions: new Map(),
      read: new Set<ItemId>(), parked: new Set<ItemId>(), ready: true, save: vi.fn(), ownSave: () => false },
  }, createElement(VerdictBar, props)));
  expect(html).toContain('data-verdict-item="retry">Item 303</span>');
  expect(html).toContain(">Approve again</button>");
  expect(html).toContain("Explanation only");
  expect(html).not.toContain("No code");
  expect(html).toContain("Final checkpoint");
});

describe("opening an illustration", () => {
  const requests = [
    { label: "Request 1", input: "3 tokens", before: "Allowed, 2 left.", after: "Allowed, 2 left." },
    { label: "Request 2", input: "2 tokens", before: "Allowed, 1 left.", after: "Allowed, 1 left." },
    { label: "Request 3", input: "1 token", before: "Allowed, 0 left.", after: "Refused with 429." },
  ];

  it("opens the single changed result unless the reviewer chose a case", () => {
    for (const saved of [undefined, -1, 3, "1", 0.5]) expect(exampleIndex(requests, saved)).toBe(2);
    for (const saved of [0, 1, 2]) expect(exampleIndex(requests, saved)).toBe(saved);
  });

  it("starts at the beginning of a walkthrough, incomplete comparison or ambiguous result", () => {
    for (const labels of [["Step 1", "Step 2", "Step 3"], ["10:00", "10:05", "10:15"]]) {
      const steps = requests.map((entry, i) => ({ ...entry, label: labels[i]! }));
      expect(exampleIndex(steps, undefined)).toBe(0);
      expect(exampleIndex(steps, 1)).toBe(1);
    }
    expect(exampleIndex(requests.map((c, i) => i === 1 ? { ...c, before: undefined } : c), undefined)).toBe(0);
    expect(exampleIndex(requests.map((c, i) => i === 1 ? { ...c, after: "Refused" } : c), undefined)).toBe(0);
  });
});

it("distinguishes an explanation, exact code coverage and unavailable scope", () => {
  const item = { id: "retry" as ItemId, decisionToken: "now" };
  const view = { git: { kind: "ok" } as ReviewView["git"], items: [item as ItemListing], files: [] };
  const linked: FileView = {
    path: "queue.ts", from: null, items: [item.id], status: "modified", binary: false, added: 2, removed: 2,
    coverage: {
      total: 2, gaps: [], matches: [{ item: item.id, blocks: [0] }],
      approved: false, covered: 0, changed: false, unmapped: false, selection: [],
    },
  };
  expect(approvalLabel(view, item).detail).toBe("Explanation only");
  expect(approvalLabel({ ...view, files: [linked] }, item).detail).toBe("1 of 2 code changes");
  expect(approvalLabel(view, { ...item, decisionToken: "old" }).detail).toBe("Code scope unavailable");
});
