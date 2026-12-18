import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { FileView, ItemId, ItemListing, ReviewView } from "../../src/core/types";
import { checkpointDecision } from "../../src/renderer/chapter/reading";
import type { ContentsGroup } from "../../src/renderer/contents";
import { approvalLabel } from "../../src/renderer/document/coverage";
import { Evidence, StepText } from "../../src/renderer/Evidence";

const item = { id: "retry" as ItemId, decisionToken: "latest", approval: { state: "none" } } as ItemListing;

it("prioritises an open question at the last checkpoint and leaves finished items alone", () => {
  const question = { ...item, id: "burst" as ItemId,
    reviewCheck: { token: "bound", tip: "current", questions: ["Was this intended?"], changed: false, outdated: false, files: [] } };
  const stale = { ...item, id: "delay", approval: { state: "stale" } } as ItemListing;
  const chapter = { key: "last", kind: "chapter", title: "Retry", n: 2, items: [item, stale] } satisfies ContentsGroup;
  expect(checkpointDecision(chapter, [question, item, stale])).toBe(question);
  expect(checkpointDecision(chapter, [item, stale])).toBe(stale);
  const done = { ...item, approval: { state: "approved", at: "now" } } as const;
  expect(checkpointDecision({ ...chapter, items: [done] }, [done])).toBeUndefined();
});

it("keeps the exact command text while offering breaks after separators", () => {
  const command = "node --input-type=module --eval loadConfig(config/alerts.example.json)";
  const html = renderToStaticMarkup(createElement(StepText, { text: "Run `" + command + "`." }));
  const code = html.match(/<code[^>]*>(.*?)<\/code>/)?.[1];
  expect(code).toContain("config/<wbr/>alerts.example.json");
  expect(code?.replaceAll("<wbr/>", "")).toBe(command);
  expect(html).toContain('aria-label="Copy command"');
});

const files = ["first", "second", "third"].map((path): FileView => ({
  path, status: "modified", items: [item.id], from: null, binary: false, added: 1, removed: 1,
  coverage: { approved: true, total: 2, covered: 2, gaps: [], selection: "all", changed: false, unmapped: false,
    matches: [{ item: item.id, blocks: [1] }] },
}));

it("keeps multi-file code credit distinct from approving only the explanation", () => {
  const review = { items: [item], files, git: { kind: "ok" } as ReviewView["git"] };
  expect(approvalLabel(review, item)).toMatchObject({ kind: "code", detail: "3 of 6 code changes", files: "3 files" });
  expect(approvalLabel({ ...review, files: [] }, item).kind).toBe("explanation");
  expect(approvalLabel(review, { ...item, decisionToken: "prior" }).kind).toBe("unknown");
});

it("shows changed paths first without rewriting saved evidence or hiding missing line notices", () => {
  const rows = files.map(change => ({
    path: change.path, change, listed: true, shownBy: null, note: null, tests: [],
    excerpts: [{ file: change.path, caption: "Original caption", before: null, after: "current" }],
  }));
  const props = {
    review: { review: { settledAt: null }, privateRuntime: true, git: { kind: "ok" } },
    item: item.id, earlier: true, sharedRevision: true, introductoryText: [],
    changedFiles: [{ path: "prior-name", change: files[2] }],
    evidence: { files: rows, parts: ["files"], open: "third", none: null, first: null, steps: null },
    links: { available: [], line: () => null, open: vi.fn() }, diffOn: () => false,
  } as unknown as ComponentProps<typeof Evidence>;
  const html = renderToStaticMarkup(createElement(Evidence, props));
  expect([...html.matchAll(/data-file="([^"]+)"/g)].map(m => m[1])).toEqual(["third", "first", "second"]);
  expect(rows.map(row => row.path)).toEqual(["first", "second", "third"]);
  expect(html).toContain("Original caption");
  expect(html).toContain("No current line link");
});
