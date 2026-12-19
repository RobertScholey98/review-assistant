import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChainN, ChainView, ItemId } from "../../src/core/types";
import { AnswerReferences } from "../../src/renderer/feedback/AnswerReferences";
import { leadDiscussion } from "../../src/renderer/feedback/conversation";
import { fixPreviewOffset } from "../../src/renderer/feedback/position";

const discussion: ChainView = {
  n: 1 as ChainN, state: "waiting", createdAt: "", round: null,
  anchor: { kind: "section", item: "polling" as ItemId, section: "summary", quote: "interval" },
  entries: [{ kind: "comment", seq: 1, at: "", text: "Explain the upper bound." }],
  ask: null, discuss: { kind: "none" }, alsoChanged: [],
};

it("keeps the selected anchor when a different discussion needs a decision", () => {
  const pending: ChainView = { ...discussion, n: 2 as ChainN, state: "open",
    entries: [{ kind: "request", seq: 1, at: "", text: "Change the bound.", round: null }] };
  const decision: ChainView = { ...discussion, n: 3 as ChainN,
    ask: { status: { kind: "answered" }, link: null, clarification: { question: 1, reply: 2 } } };
  expect(leadDiscussion([pending, discussion], null)).toBe(pending.n);
  expect(leadDiscussion([decision, pending, discussion], null)).toBe(decision.n);
  expect(leadDiscussion([decision, pending, discussion], discussion.n)).toBe(discussion.n);
  expect(leadDiscussion([{ ...pending, state: "working" }, { ...discussion, state: "approved" }], discussion.n)).toBeUndefined();
});

it("reveals acceptance controls once, retaining the addressed reply whenever it fits", () => {
  const frame = { top: 90, bottom: 740 };
  expect(fixPreviewOffset(frame, { top: 500, bottom: 800 }, { top: 300, bottom: 499 })).toBe(72);
  expect(fixPreviewOffset(frame, { top: 428, bottom: 728 }, { top: 228, bottom: 427 })).toBe(0);
  expect(fixPreviewOffset(frame, { top: 500, bottom: 800 }, { top: 150, bottom: 499 })).toBe(60);
  expect(fixPreviewOffset(frame, { top: 500, bottom: 800 }, { top: 100, bottom: 499 })).toBe(72);
  expect(fixPreviewOffset(frame, { top: 110, bottom: 810 })).toBe(12);
});

it("keeps the earlier citation exact with one disclosure and a separate revision control", () => {
  const tip = "12345678" + "9".repeat(32);
  const html = renderToStaticMarkup(createElement(AnswerReferences, {
    source: { tip, base: "base", partial: false, citations: [{ file: "delay.ts", from: 4, to: 4, code: "const delay = 120;" }] },
    git: { kind: "ok", tipSha: "new", baseSha: "base", mergeBase: "base" },
  }));
  expect(html.match(/<summary/g)).toHaveLength(1);
  expect(html).toContain("Show full revision 12345678");
  expect(html).not.toContain(tip);
  expect(html).toContain("delay.ts:4");
  expect(html).not.toContain("data-answer-link");
});
