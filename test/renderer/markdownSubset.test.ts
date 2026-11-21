import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../src/renderer/markdownSubset";

const text = (value: string) => ({ kind: "text", text: value });

describe("parseMarkdown", () => {
  it("reads paragraphs, lists, a fenced block and a heading into plain data", () => {
    const source = ["The banner reads `saveFailure()`.", "still the same paragraph", "", "- first **bold** point", "- second _leaning_ point", "", "1. one", "2) two", "", "```ts", "const a = 1;", "  return a;", "```", "", "## Where it is called"].join("\n");
    expect(parseMarkdown(source)).toEqual([
      { kind: "paragraph", inline: [text("The banner reads "), { kind: "code", text: "saveFailure()" }, text(". still the same paragraph")] },
      {
        kind: "list",
        ordered: false,
        items: [
          [text("first "), { kind: "strong", children: [text("bold")] }, text(" point")],
          [text("second "), { kind: "em", children: [text("leaning")] }, text(" point")],
        ],
      },
      { kind: "list", ordered: true, items: [[text("one")], [text("two")]] },
      { kind: "code", text: "const a = 1;\n  return a;" },
      { kind: "heading", inline: [text("Where it is called")] },
    ]);
  });

  it("keeps HTML as the characters an agent typed, so none of it is ever an element", () => {
    expect(parseMarkdown('<img src=x onerror="alert(1)"> and <b>bold</b>')).toEqual([{ kind: "paragraph", inline: [text('<img src=x onerror="alert(1)"> and <b>bold</b>')] }]);
  });

  it("keeps a link's words and drops its address", () => {
    expect(parseMarkdown("See [the form](https://example.com/form) for more.")).toEqual([{ kind: "paragraph", inline: [text("See the form for more.")] }]);
  });

  it("shows what a fence left open had", () => {
    expect(parseMarkdown("```\nconst a = 1;")).toEqual([{ kind: "code", text: "const a = 1;" }]);
  });

  it("leaves a lone star or underscore as it is", () => {
    expect(parseMarkdown("2 * 3 and snake_case")).toEqual([{ kind: "paragraph", inline: [text("2 * 3 and snake_case")] }]);
  });
});
