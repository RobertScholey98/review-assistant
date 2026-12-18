import { expect, it } from "vitest";
import type { LearnView } from "../../src/core/learning/types";
import type { ItemId, ReviewView } from "../../src/core/types";
import { writerQuestions } from "../../src/renderer/commentsPage";
import { tabPath } from "../../src/renderer/inspection/identity";
import { explanationSubject, itemExplanation } from "../../src/renderer/learning/model";
import { statusFacts } from "../../src/renderer/navigation/notifications";
import { questionAnchor } from "../../src/renderer/needsPage";

const item = "drop-legacy-xls" as ItemId;
const prompt = "Does the `xls` request fail silently?";
const anchor = questionAnchor(item, prompt);
const ask = (seq: number, text: string) => ({ kind: "ask", seq, text });
const answer = (seq: number, text: string) => ({ kind: "reply", by: { kind: "ask" }, seq, text });
const initial = [ask(1, "I don’t know"), answer(2, "We need to check the caller.")];

function sample(entries = initial, approved = false) {
  return {
    privateRuntime: true, review: { settledAt: null }, files: [], chains: [], threads: [],
    items: [item, "preview"].map(id => ({
      id, title: id, writerQuestions: [prompt], approval: { state: approved ? "approved" : "none" },
    })),
    itemChains: [{ n: 5, anchor, entries, state: "waiting", ask: { answers: { 2: [1], 5: [3] } } }],
  } as unknown as ReviewView;
}

it("matches a prompt to its own item and keeps its conversation after approval", () => {
  expect(writerQuestions(sample())).toMatchObject([
    { item, text: prompt, chain: 5 }, { item: "preview", text: prompt, chain: undefined },
  ]);
  expect(writerQuestions(sample(initial, true))).toMatchObject([{ item, text: prompt, chain: 5 }]);
});

it("labels the first answer with the writer's question and follow-ups with the actual answered message", () => {
  expect(statusFacts(sample())).toMatchObject([{ question: anchor.quote, target: { chain: 5, seq: 2 } }]);
  const followUp = "Which formats work?";
  const review = sample([...initial, ask(3, followUp), ask(4, "What about older reports?"), answer(5, "CSV and JSON Lines.")]);
  expect(statusFacts(review)).toMatchObject([{ question: followUp, detail: "CSV and JSON Lines.", target: { chain: 5, seq: 5 } }]);
});

it("resumes a Learn question despite later suggestions, with separate drafts and selections", () => {
  const explanation = (n: number, about: object, text?: string) => ({
    n, createdAt: "2026-01-0" + n, source: { about },
    questions: text ? [{ kind: "ask", text, at: "2026-01-0" + n }] : [],
  }) as unknown as LearnView;
  const subject = { kind: "item", item };
  const question = "What does removing XLS mean for saved exports?";
  const first = explanation(1, subject, question);
  const docs = [first, explanation(2, subject), explanation(3, anchor, "What does this mean?"),
    explanation(4, { kind: "item", item: "another" }, "Where is the caller?")];
  expect(itemExplanation(docs, item, () => ({ text: "", quotes: [] }))).toBe(first);
  expect(explanationSubject(first)).toBe(question);
  expect(itemExplanation(docs, item, n => ({ text: n === 2 ? "draft" : "", quotes: [] }))).toBe(docs[1]);
});

it("shows just the name for unique files and enough context to distinguish ten matching names", () => {
  const path = "src/reporting/international-settlements/quarterly-reconciliation/adjustments.js";
  const paths = Array.from({ length: 10 }, (_, i) => "src/reporting/team-" + i + "/formats/index.js");
  expect(tabPath(path, [...paths, path])).toBe("adjustments.js");
  expect(paths.map(p => tabPath(p, paths))).toEqual(paths.map(p => p.slice("src/reporting/".length)));
});
