import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { diffRows } from "../../src/renderer/diff";
import { SourceTokens, sourceLine } from "../../src/renderer/SourceTokens";
import { diffTokens, tokenize } from "../../src/renderer/inspection/syntax";

describe("source colouring", () => {
  it.each(["file.mjs", "File.tsx", "FILE.JS", "file.ts"])("renders only fixed spans around escaped code in %s", (path) => {
    const text = 'export const tag = "<img onerror=alert(1)>";\n\n\t// α & β  \n';
    const html = renderToStaticMarkup(createElement(SourceTokens, { path, text }));
    expect(html).toContain('data-syntax="keyword"');
    expect(html).not.toContain("<img");
    expect(html.replace(/<\/?span[^>]*>/g, "")).toEqual(renderToStaticMarkup(text));
  });

  it("keeps multiline comments, tabs, literal signs and the original offsets across empty rows", () => {
    const lines = ["/* hi", "", "\t++ x */ const y = 42;"];
    const tokens = tokenize("src/f.ts", lines)!;
    expect(tokens[0]).toEqual([{ start: 0, end: 5, tone: "comment" }]);
    expect(tokens[1]).toEqual([]);
    expect(tokens[2]?.map((token) => lines[2]!.slice(token.start, token.end))).toEqual(["\t++ x */", "const", "42"]);
    expect(renderToStaticMarkup(sourceLine("", []))).toBe("<br/>");
  });

  it("keeps a single contiguous mark across syntax boundaries", () => {
    const text = "const n = 33;";
    const html = renderToStaticMarkup(sourceLine(text, tokenize("n.ts", [text])?.[0], { start: 3, end: 11, className: "diff-add-mark" }));
    expect(html).toMatch(/<mark [^>]*>st n = 3<\/mark>/);
    expect(html.replace(/<[^>]+>/g, "")).toBe(text);
  });

  it("keeps the two sides independent and excludes hunk headers", () => {
    const rows = diffRows("@@ -1,2 +1,2 @@\n-/*\n+const n = 1;\n-*/\n+const n = 2;\n");
    const tokens = diffTokens("n.ts", rows);
    expect(tokens.has(rows[0]!)).toBe(false);
    expect(rows.slice(1).map((row) => tokens.get(row)?.[0]?.tone)).toEqual(["comment", "keyword", "comment", "keyword"]);
  });

  it("falls back to the supplied text for unknown, large or minified source", () => {
    expect(tokenize("a.unknown", ["const a = 3"])).toBeUndefined();
    expect(tokenize("a.ts", ["x".repeat(4096)])).toBeUndefined();
    expect(tokenize("a.ts", Array<string>(4000).fill("const n = 2;"))).toBeUndefined();
    expect(tokenize("a.ts", Array<string>(100).fill("x".repeat(1200)))).toBeUndefined();
    const text = "<script>doNothing()</script>";
    expect(renderToStaticMarkup(createElement(SourceTokens, { path: "README", text }))).toBe(renderToStaticMarkup(text));
  });
});
