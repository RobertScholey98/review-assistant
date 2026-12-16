import { expect, it } from "vitest";
import type { LearnView } from "../../src/core/learning/types";
import { matches, readDraft, learnTitle } from "../../src/renderer/learning/model";

const doc = {
  source: { about: { kind: "review" }, origin: { excerpt: "Saved excerpt" } },
  questions: [{ text: "What changed?", quotes: [{ quote: "In-cache lookup", comment: "Is it atomic?" }] }],
  current: { document: { title: "Cache lifetime", passages: [
    { heading: "Invalidation", text: "Keys expire.", citations: [{ file: "cache.ts", code: "return maxAge", caption: "Limit" }] },
  ] } },
} as unknown as LearnView;

it("searches the document, source, citations and questions", () => {
  for (const term of ["excerpt", "WHAT", "lookup", "atomic", "lifetime", "invalidation", "expire", "cache.ts", "maxAge", "limit", "project"]) {
    expect(matches(doc, term, "Project setup")).toBe(true);
  }
  expect(matches(doc, "unrelated")).toBe(false);
  expect(learnTitle({ ...doc, current: null })).toBe("What changed?");
});
it("keeps per-quote comments and exact whitespace when reopening a draft", () => {
  const quotes = [{ passage: "p9", quote: "  keys  ", comment: "When?" }, { passage: "p2", quote: "limit", comment: "How big?" }];
  expect(readDraft({ text: "Explain", quotes: [...quotes, null, { passage: "old" }] })).toEqual({ text: "Explain", quotes });
  expect(readDraft(null)).toEqual({ text: "", quotes: [] });
});
