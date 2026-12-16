import { expect, it } from "vitest";
import type { LearnN, LearnQuote, LearnView } from "../../src/core/learning/types";
import type { ReviewId } from "../../src/core/types";
import { addQuotes, askAction, learnMemory, learnStatus, matches, quoteProblem, readDraft, withSuggestion } from "../../src/renderer/learning/model";

const empty = readDraft(null);
const quotes: LearnQuote[] = [
  { passage: "p2", quote: "  an earlier excerpt  ", comment: "Show an example" },
  { passage: "p6", quote: "A related constraint", comment: "Explain the limit" },
];
const doc = {
  n: 1, source: { about: { kind: "review" }, origin: { tip: "abc123" } },
  current: { n: 1, document: { title: "Cache", passages: [] } },
  revisions: [{ n: 1 }, { n: 2 }], questions: [], suggestions: { kind: "none" },
} as unknown as LearnView;

it("sends a multi-quote draft with the original version after undo, including a removed passage", () => {
  const draft = addQuotes(empty, quotes, 2);
  expect(addQuotes(draft, [quotes[0]!], 1)).toBe(draft);
  const restored = readDraft(JSON.parse(JSON.stringify(draft)));
  expect(askAction(doc, restored)).toEqual({ kind: "ask", text: "", quotes, on: 2 });
  expect(askAction(doc, empty)).toBeUndefined();
  expect(askAction({ ...doc, current: null }, empty)).toEqual({ kind: "ask", text: "", quotes: [] });
  expect(askAction(doc, { text: "Why?", quotes: [], on: 2 })).not.toHaveProperty("on");
});

it("keeps text and comments editable when an older draft lacks provenance", () => {
  for (const on of [undefined, -1, 3, "2", 1.5]) {
    const draft = readDraft({ text: "Question", quotes, on });
    expect(draft.quotes).toEqual(quotes);
    expect(quoteProblem(doc, draft)).toContain("unknown");
    expect(askAction(doc, draft)).toBeUndefined();
  }
});

it("keeps suggestions additive, and scopes drafts to the review and document", () => {
  const draft = withSuggestion({ text: "My words", quotes, on: 1 }, "Suggested?");
  expect(draft.text).toBe("My words\nSuggested?");
  const home = learnMemory("mine" as ReviewId);
  home.save("draft", doc.n, draft);
  expect(learnMemory("mine" as ReviewId).load("draft", doc.n)).toBe(draft);
  expect(home.load("draft", 2 as LearnN)).toBeUndefined();
  expect(learnMemory("other" as ReviewId).load("draft", doc.n)).toBeUndefined();
  expect(matches(doc, "earlier EXAMPLE cache", "", draft)).toBe(true);
  expect(learnStatus(doc, draft)).toBe("Draft");
  expect(learnStatus({ ...doc, stale: true })).toBe("Code changed");
  expect(learnStatus({ ...doc, current: null, suggestions: { kind: "working" } })).toBe("Finding questions…");
});
