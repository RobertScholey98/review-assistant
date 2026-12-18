import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChainEntry, ChainN, ReviewView, ThreadN } from "../../src/core/types";
import { BatchSharing, batchQuestions, sharingLabel } from "../../src/renderer/feedback/SharedQuestions";
import { pendingEntries } from "../../src/renderer/progress/model";

const question: ChainEntry = { kind: "ask", seq: 1, delivery: { state: "sent", at: "" }, at: "", text: "Identical question" };
const request: ChainEntry = { kind: "request", seq: 3, round: null, at: "", text: "Change it." };
const answer: ChainEntry = { kind: "reply", seq: 2, by: { kind: "ask" }, at: "", text: "Private answer" };
const first = 4 as ChainN;
const other = 8 as ChainN;
const review = {
  privateRuntime: true, ownership: "mine",
  chains: [{ n: first, entries: [
    question, answer, request,
    { kind: "comment", seq: 4, text: "Imported note" },
    { ...answer, seq: 5, by: { kind: "author", thread: 1 as ThreadN } },
    { ...question, seq: 6 }, { ...request, seq: 7 },
    { ...answer, seq: 8, text: "Delayed answer" },
  ] }],
  itemChains: [
    { n: other, entries: [question, { ...request, seq: 2 }, { ...answer, seq: 3 }] },
    { n: 10, entries: [question, answer] },
  ],
  rounds: { open: [{ chain: first }, { chain: other }] },
} as unknown as ReviewView;
const requests = pendingEntries(review);

it("unites each request’s earlier private messages by comment and entry, regardless of order", () => {
  const delivered = batchQuestions(review, [...requests].reverse());
  expect(delivered.map(({ chain, entry }) => [chain, entry.seq])).toEqual([[other, 1], [first, 1], [first, 2], [first, 6]]);
  expect(sharingLabel(delivered)).toBe("3 private questions and 1 read-only answer");
  expect(batchQuestions(review, [{ chain: first, seq: 3 }, { chain: other, seq: null }]).map(m => m.entry))
    .toEqual([question, answer]);
});

it("keeps private wording out of closed previews and excludes peer and external sends", () => {
  const preview = (view: ReviewView) => renderToStaticMarkup(createElement(BatchSharing, { review: view, requests }));
  expect(preview(review)).toContain("Writers can read 3 private questions and 1 read-only answer");
  expect(preview(review)).not.toContain(question.text);
  expect(preview(review)).not.toContain(answer.text);
  expect(preview({ ...review, ownership: "peer" })).toBe("");
  expect(preview({ ...review, privateRuntime: false })).toBe("");
});
