import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CodeSample, UnifiedSample } from "../../src/renderer/document/CodeSample";
import { excerptRows } from "../../src/renderer/document/excerpt";
import { StoryBlocks } from "../../src/renderer/document/Story";

it.each(["limits.ts", "limits.unknown"])("keeps compound operators together in selectable %s excerpts", path => {
  const before = "\tif (left >= 1) left -= 1;";
  const after = "\tif (left !== 0) left >>= 1;";
  const rows = excerptRows({ before, after });
  const html = renderToStaticMarkup(createElement(UnifiedSample, { path, rows }));
  expect(html.replace(/<[^>]+>/g, "")).toBe(renderToStaticMarkup(before + "\n" + after));
  for (const op of [">=", "-=", "!==", ">>="]) {
    expect(html).toContain('data-operator="true">' + renderToStaticMarkup(op) + "</span>");
  }
  const text = "left ??= 0;\n\n" + after;
  const single = renderToStaticMarkup(createElement(CodeSample, { path, text, side: "After", kept: null }));
  expect(single.replace(/<[^>]+>/g, "")).toBe(renderToStaticMarkup(text));
  expect(single).toContain('data-operator="true">??=</span>');
});

it("preserves every character when generated code exceeds the operator limit", () => {
  const text = "x -= 1; ".repeat(100) + "return x;";
  const html = renderToStaticMarkup(createElement(CodeSample, { path: "raw", text, side: "Before", kept: null }));
  expect(html.replace(/<[^>]+>/g, "")).toBe(text);
  expect(html).not.toContain("data-operator");
});

it("does not label an earlier illustration as current or drop a valid line link", () => {
  const host = {
    review: { review: { settledAt: null }, files: [] },
    item: { id: "count", revision: { n: 1 }, freshness: "behind", content: {
      story: { blocks: [
        { kind: "example", key: "limit", title: "Limit", cases: [{ label: "Last", input: "1", before: "1", after: "0" }] },
        { kind: "excerpt", index: 0 },
      ] },
      excerpts: [{ file: "count.ts", before: null, after: "left -= 1;", caption: "Spend one." }],
    } },
  } as unknown as ComponentProps<typeof StoryBlocks>["host"];
  const html = renderToStaticMarkup(createElement(StoryBlocks, {
    host, links: { available: ["count.ts"], line: () => 8, open: vi.fn() },
  }));
  expect(html).toContain("Earlier illustration");
  expect(html).toContain(">After</span>");
  expect(html).not.toContain(">Now</span>");
  expect(html).toContain("Earlier example");
  expect(html).toContain('aria-label="Open count.ts at line 8"');
});
