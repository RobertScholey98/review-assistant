import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { linesOf } from "../../src/core/evidence";
import { UnifiedSample } from "../../src/renderer/document/CodeSample";
import { citationLine, excerptRows } from "../../src/renderer/document/excerpt";

const before = "function delay() {\n  return 90;\n}";
const after = "function delay() {\n  return 60;\n}";

describe("unified examples", () => {
  it("shows each shared line once and keeps the gutter out of the quoted text", () => {
    const rows = excerptRows({ before, after });
    const html = renderToStaticMarkup(createElement(UnifiedSample, { path: "report.ts", rows }));
    expect(html.replace(/<[^>]+>/g, "")).toBe("function delay() {\n  return 90;\n  return 60;\n}");
    expect(html).toContain('data-label="Before"');
    expect(html).toContain('data-label="After"');
    expect(html).toContain("data-syntax");
    expect(rows.map(row => row.kind)).toEqual(["ctx", "del", "add", "ctx"]);
  });

  it("targets the first changed line within a unique, trimmed after match and declines ambiguous matches", () => {
    const file = "// Heading\n\n" + after + "\n// end";
    const example = { before: "\n" + before, after: "\n" + after + "\n" };
    const rows = excerptRows(example);
    expect(citationLine(rows, linesOf(example.after, file)?.from)).toBe(4);
    expect(citationLine(rows, linesOf(example.after, file + "\n" + after)?.from)).toBeNull();
    expect(citationLine(rows, null)).toBeNull();
  });

  it("keeps changes to whitespace, repeated lines and the rest of a long line", () => {
    const long = "x".repeat(5000);
    const a = ["start", "  A", "", "B", "A", "B", "end"];
    const b = ["start", " A", "", "A", "B", long, "end"];
    const rows = excerptRows({ before: a.join("\r\n"), after: b.join("\n") });
    expect(rows.filter(row => row.old).map(row => row.text)).toEqual(a);
    expect(rows.filter(row => row.new).map(row => row.text)).toEqual(b);
    expect(citationLine(rows, 82)).toBe(83);
  });

  it("distinguishes unrelated examples and additions, and gives deletions no invented tip line", () => {
    const rows = excerptRows({ before: "old\ncode", after: "new\nfunction" });
    expect(rows.map(row => row.kind)).toEqual(["del", "del", "add", "add"]);
    expect(citationLine(rows, 31)).toBe(31);
    expect(citationLine(excerptRows({ before: null, after }), 7)).toBe(7);
    expect(citationLine(excerptRows({ before, after: null }), 7)).toBeNull();
    expect(citationLine(excerptRows({ before, after: "function delay() {\n}" }), 7)).toBeNull();
    expect(citationLine(excerptRows({ before, after: before }), 7)).toBe(7);
    expect(excerptRows({ before: null, after: null })).toEqual([]);
  });

  it("bounds a wholesale rewrite while retaining edges and both versions", () => {
    const source = (s: string) => ["start", ...Array(5000).fill(s), "end"].join("\n");
    const rows = excerptRows({ before: source("a"), after: source("b") });
    expect(rows).toHaveLength(10002);
    expect(rows[0]?.kind).toBe("ctx");
    expect(rows.at(-1)?.kind).toBe("ctx");
    expect(citationLine(rows, 500)).toBe(501);
  });
});
