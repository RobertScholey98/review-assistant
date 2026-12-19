import { expect, it } from "vitest";
import type { LearnRevision, LearnView } from "../../src/core/learning/types";
import { matches, passageDifference, revisionSummary, readDraft, learnTitle } from "../../src/renderer/learning/model";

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

it("compares only the actual parent after a restore and identifies the revision of fallback quotes", () => {
  const previous = { n: 2, document: { passages: [{ id: "p1", text: "Earlier" }] } } as unknown as LearnRevision;
  const current = { n: 4, parent: 2, added: ["p3"], replaced: ["p1"] } as unknown as LearnRevision;
  const quotes = [{ passage: "p1", quote: "Excerpt", comment: "Why?" }];
  const updated = { ...doc, current, questions: [{ state: { kind: "done", revision: 4 }, quotes, on: 1 }] } as unknown as LearnView;
  expect(revisionSummary(current)).toBe("From revision 2 · 1 updated · 1 new");
  expect(passageDifference({ ...updated, previous }, "p1")?.before?.text).toBe("Earlier");
  expect(passageDifference(updated, "p1", previous)?.before?.text).toBe("Earlier");
  expect(passageDifference({ ...updated, previous: { ...previous, n: 3 } }, "p1")).toEqual({ revision: 1, quotes, before: undefined });
  expect(passageDifference(updated, "p3", previous)).toBeUndefined();
});
