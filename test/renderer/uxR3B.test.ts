import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { StoryBlock } from "../../src/core/reading";
import type { ReviewId } from "../../src/core/types";
import { fileScope } from "../../src/renderer/document/coverage";
import { StoryBlocks } from "../../src/renderer/document/Story";
import { StepText } from "../../src/renderer/Evidence";
import { ReviewMemory } from "../../src/renderer/navigation/storage";

function example(saved?: number) {
  const block: StoryBlock = { kind: "example", key: "burst", title: "Requests", cases: [
    { label: "First", input: "3", before: "Allowed", after: "Allowed" },
    { label: "Second", input: "2", after: "Allowed" },
    { label: "Third", input: "1", before: "Allowed", after: "Refused" },
  ] };
  const host = {
    review: { review: { settledAt: null }, files: [] },
    item: { id: "limit", revision: { n: 1 }, content: { story: { blocks: [block] }, excerpts: [] } },
  } as unknown as ComponentProps<typeof StoryBlocks>["host"];
  const memory = new ReviewMemory({}, "example" as ReviewId, { "story:limit:1:page:burst": saved }, vi.fn());
  const html = renderToStaticMarkup(createElement(StoryBlocks, {
    host, memory, links: { available: [], line: vi.fn(), open: vi.fn() },
  }));
  return (html.match(/<button\b.*?<\/button>/g) ?? []).filter(button => button.includes("aria-pressed") && /(First|Second|Third)<\/span>/.test(button));
}

describe("illustrated results", () => {
  it("only marks a supplied before and after difference and leaves the name alone", () => {
    const cases = example();
    expect(cases).toHaveLength(3);
    expect(cases[0]).toContain('aria-pressed="true"');
    expect(cases[0]).not.toContain("data-result-differs");
    expect(cases[1]).not.toContain("data-result-differs");
    expect(cases[2]).toMatch(/Third<\/span><span aria-hidden="true"[^>]*data-result-differs/);
    expect(cases[2]).toContain('aria-pressed="false"');
  });

  it("keeps the reviewer’s choice even when another case changes", () => {
    expect(example(1).map(button => button.includes('aria-pressed="true"'))).toEqual([false, true, false]);
  });
});

describe("copying a command", () => {
  const command = "node --input-type=module --eval " + "x".repeat(60);
  const render = (text: string) => renderToStaticMarkup(createElement(StepText, { text }));

  it("preserves the command and keeps the sentence period outside the copy target", () => {
    const html = render("Run `" + command + "`.");
    expect(html).toContain(">" + command + "</code>");
    expect(html).toContain('aria-label="Copy command"');
    expect(html).toMatch(/<span class="sr-only">\.<\/span>$/);
  });

  it("retains ordinary punctuation and prose after inline code", () => {
    const html = render("Run `foo`. Then check `bar`.");
    expect(html).toContain("foo</code>. Then check");
    expect(html).toMatch(/bar<\/code>\.$/);
    expect(html).not.toContain("Copy command");
  });
});

it("describes only the file changes this item can approve", () => {
  expect(fileScope({ matched: 0, total: 3 })).toBe("Item approval excludes this file’s code.");
  expect(fileScope({ matched: 1, total: 3 })).toBe("1 of 3 changes covered by this item");
  expect(fileScope({ matched: 1, total: null })).toBe("1 verified change covered by this item");
  expect(fileScope({ matched: 2, total: 2 })).toBe("2 changes covered by this item");
});
