import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { FileView, ItemId, ItemListing, ReviewView } from "../../src/core/types";
import { Unified } from "../../src/renderer/DiffView";
import { comparison, linkedDecision } from "../../src/renderer/inspection/model";

it("uses the reading order and each linked item's revision and coverage on a shared block", () => {
  const first = { id: "retry" as ItemId, decisionToken: "a" };
  const second = { id: "notify" as ItemId, decisionToken: "b" };
  const file: FileView = {
    path: "queue.ts", from: null, items: [first.id, second.id], status: "modified", binary: false, added: 2, removed: 2,
    coverage: {
      total: 2, gaps: [], matches: [{ item: first.id, blocks: [0] }, { item: second.id, blocks: [0, 1] }],
      approved: false, covered: 0, changed: false, unmapped: false, selection: [],
    },
  };
  const review = { git: { kind: "ok" } as ReviewView["git"], items: [first, second] as ItemListing[], files: [file] };
  const order = [second, first];
  const target = (item: ItemId, decisionToken: string) => linkedDecision(review, order, { item, decisionToken });
  expect(target(first.id, "a")).toEqual({ number: 2, scope: "1 of 2 code changes" });
  expect(target(second.id, "b")).toEqual({ number: 1, scope: "2 code changes" });
  expect(target(second.id, "a").scope).toBe("Code scope unavailable");
  expect(linkedDecision(review, [], { item: first.id, decisionToken: "a" }).number).toBeUndefined();
});

it("keeps one source target per real line when wrapping long unbroken text", () => {
  const text = "x".repeat(3000);
  const { rows } = comparison("@@ -1 +1,3 @@\n-old\n+" + text + "\n+\n+last\n");
  for (const wrap of [false, true]) {
    const html = renderToStaticMarkup(createElement(Unified, { rows, wrap }));
    expect(html).toContain(text);
    expect(html.match(/data-new="\d+"/g)).toEqual(['data-new="1"', 'data-new="2"', 'data-new="3"']);
    expect(html.match(/data-old="\d+"/g)).toEqual(['data-old="1"']);
  }
});
