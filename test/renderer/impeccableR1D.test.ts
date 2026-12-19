import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChainEntry, ReviewView, ThreadN } from "../../src/core/types";
import { CommentActions } from "../../src/renderer/feedback/Composer";
import { sharedQuestions, SharedQuestions } from "../../src/renderer/feedback/SharedQuestions";

const entries: ChainEntry[] = [
  { kind: "comment", seq: 1, at: "", text: "Imported note" },
  { kind: "ask", delivery: { state: "sent", at: "" }, seq: 2, at: "", text: "Private question" },
  { kind: "reply", by: { kind: "ask" }, seq: 3, at: "", text: "Private answer" },
  { kind: "request", seq: 4, at: "", text: "First request", round: null },
  { kind: "reply", by: { kind: "author", thread: 1 as ThreadN }, seq: 5, at: "", text: "Writer reply" },
  { kind: "ask", delivery: { state: "sent", at: "" }, seq: 6, at: "", text: "Later question" },
  { kind: "request", seq: 7, at: "", text: "Second request", round: null },
  { kind: "reply", by: { kind: "ask" }, seq: 8, at: "", text: "Delayed answer" },
];

it("limits the private preview to questions and answers preceding each individual request", () => {
  expect(sharedQuestions(entries, 4).map(e => e.seq)).toEqual([2, 3]);
  expect(sharedQuestions(entries, 7).map(e => e.seq)).toEqual([2, 3, 6]);
  expect(sharedQuestions(entries, Infinity).map(e => e.seq)).toEqual([2, 3, 6, 8]);
  expect(renderToStaticMarkup(createElement(SharedQuestions, { entries, before: 2 }))).toBe("");
});

it("keeps private words out of collapsed controls and offers no sharing on a read-only route", () => {
  const controls = (ownership: "mine" | "peer", access: "change" | "read-only") =>
    renderToStaticMarkup(createElement(CommentActions, {
      review: { ownership, rounds: { open: [] } } as unknown as ReviewView,
      conversation: { entries }, access, text: "Change the limit.", sending: false,
      id: "audience", send: vi.fn(), select: vi.fn(),
    }));
  const personal = controls("mine", "change");
  expect(personal).toContain("Shares 4 private messages");
  for (const entry of entries) expect(personal).not.toContain(entry.text);
  expect(controls("mine", "read-only")).not.toContain("data-shared-questions");
  expect(controls("peer", "change")).not.toContain("data-shared-questions");
});
