import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CodeSample } from "../../src/renderer/document/CodeSample";

describe("code evidence", () => {
  it("uses syntax spans while preserving the original code as text", () => {
    const text = 'const value = "<img src=x>";\n\n  return value;';
    const html = renderToStaticMarkup(createElement(CodeSample, { path: "item.ts", side: "After", text, kept: null }));
    expect(html).toContain("data-syntax");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).toContain("\n\n  ");
  });

  it("preserves empty lines and indentation where an edit includes unchanged context", () => {
    const text = "  /* sample\n\n     line */\nconst n = 4;";
    const html = renderToStaticMarkup(createElement(CodeSample, { path: "item.ts", side: "Before", text, kept: new Set([0, 1, 2]) }));
    expect(html.replace(/<[^>]+>/g, "")).toBe(text);
    expect(html.match(/data-changed/g)).toHaveLength(1);
  });
});
