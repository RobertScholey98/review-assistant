import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Delivered } from "../../src/core/learning/types";
import type { GitState } from "../../src/core/types";
import { AnswerMarkdown } from "../../src/renderer/feedback/AnswerReferences";
import { LearnIntegration } from "../../src/renderer/learning/integration";

const read: Delivered = {
  tip: "checked", base: "base", partial: false,
  citations: [
    { file: "src/settings.mjs", from: 1, to: 1, code: "let value = 30" },
    { file: "src/départ.mjs", from: 8, to: 9, code: "start()\nfinish()" },
  ],
};

function answer(source: string, tip = "checked", enabled = true) {
  const git = { kind: "ok", tipSha: tip } as GitState;
  const value = enabled ? { onFile: () => {} } : {};
  return renderToStaticMarkup(createElement(LearnIntegration.Provider, { value }, createElement(AnswerMarkdown, { source, read, git })));
}

describe("verified locations in a reply", () => {
  it("keeps punctuation, duplicates and accents while linking precise line ranges in prose", () => {
    const text = "Read src/settings.mjs:1, then (./src/départ.mjs#L8-L9). See src/settings.mjs:1.";
    const html = answer(text);
    expect(html.replace(/<[^>]*>/g, "")).toBe(text);
    expect(html.match(/data-answer-link="src\/settings.mjs:1"/g)).toHaveLength(2);
    expect(html).toContain('data-answer-link="src/départ.mjs:8-9"');
  });

  it("links the same evidence in emphasis, inline code, headings and lists", () => {
    const html = answer(["## See src/settings.mjs:1", "- `src/settings.mjs:1`", "- **src/départ.mjs:8-9**"].join("\n"));
    expect(html.match(/data-answer-link=/g)).toHaveLength(3);
  });

  it("leaves URLs, path fragments, lookalikes and unverified locations inert", () => {
    const html = answer([
      "https://remote.test/src/settings.mjs:1", "file:///src/settings.mjs:1", "/src/settings.mjs:1", "../src/settings.mjs:1",
      "other/src/settings.mjs:1", "src/settings.mjs:10", "src/settings.mjs:1-2", "src/settings.mjs:1:7", "src/settings.mjs:1abc",
      "src/départ.mjs:8", "src/settings.mjs:1.suffix", "src/settings.mjs:1:column", "missing.ts:8", "[a label](src/settings.mjs:1)", "<img src=x>",
    ].join(" "));
    expect(html).not.toContain("data-answer-link");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("<img");
  });

  it("keeps embedded paths in code fragments inert", () => {
    expect(answer("`grep pattern src/settings.mjs:1`")).not.toContain("data-answer-link");
  });

  it("retains ordinary Markdown for stale answers, unavailable navigation and code fences", () => {
    const text = "See src/settings.mjs:1 and `src/départ.mjs:8-9`.";
    for (const html of [answer(text, "later"), answer(text, "checked", false), answer("~~~\n" + text + "\n~~~")]) {
      expect(html).not.toContain("data-answer-link");
    }
  });
});
