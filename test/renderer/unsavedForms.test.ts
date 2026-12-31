import { describe, expect, it } from "vitest";
import type { Plan } from "../../src/core/planning/types";
import { planWords } from "../../src/renderer/NewReview";
import { answerQuestion, moveFile, proposal } from "../../src/renderer/planning/choices";

const path = "/fixture/linked";
const checkout = {
  path, branch: "preview", head: "f".repeat(40), holdsTip: true,
  uncommitted: { clean: true, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, paths: [], overlapping: [] },
};
const plan: Plan = {
  format: 1, token: "comparison-one", project: { root: "/fixture/main", name: "Fleet", path },
  title: "Estimate monthly data use", source: { kind: "local" }, checkout, tipCheckout: checkout,
  base: { ref: "main", kind: "branch", sha: "0".repeat(40) },
  tip: { ref: "preview", kind: "branch", sha: checkout.head }, mergeBase: "0".repeat(40), commits: 2,
  totals: { added: 2, removed: 2, files: 2, binary: 0 },
  files: ["ui.ts", "estimate.ts"].map((path) => ({ path, added: 1, removed: 1, binary: false, from: null, status: "modified" })),
  chapters: [
    { key: "shared", kind: "shared", title: "Estimator", why: "Both screens share this code.", files: ["estimate.ts"], uses: [] },
    { key: "screen", kind: "area", title: "Settings", why: "Check the draft interval.", files: ["ui.ts"], uses: ["estimate.ts"] },
  ],
  questions: ["report", "draft"].map((id) => ({ id, text: "Which value?", why: "Two paths", paths: ["ui.ts"], options: ["Monthly"] })),
  claims: [], notes: [], facts: [], shared: [],
};

// What the app asks about before it closes over the new review form's plan: only a draft that differs from the proposal.
describe("a plan draft in the new review form", () => {
  const untouched = planWords(proposal(plan));
  const chapter = (patch: { title?: string; note?: string }) => {
    const draft = proposal(plan);
    return { ...draft, chapters: draft.chapters.map((c, i) => (i === 0 ? { ...c, ...patch } : c)) };
  };

  it("is nothing to lose while it is the plan that was proposed", () => {
    expect(planWords(proposal(plan))).toBe(untouched);
  });

  it("is nothing to lose once an answer or a note was typed and deleted again", () => {
    const typed = answerQuestion(proposal(plan), "report", "The monthly one");
    expect(planWords(typed)).not.toBe(untouched);
    expect(planWords(answerQuestion(typed, "report", ""))).toBe(untouched);
    expect(planWords(answerQuestion(typed, "report", "  \n"))).toBe(untouched);
    expect(planWords(chapter({ note: "Start with the tests" }))).not.toBe(untouched);
    expect(planWords(chapter({ note: " " }))).toBe(untouched);
    // A quick answer chosen and taken back leaves its key behind with nothing in it.
    const quick = answerQuestion(proposal(plan), "draft", "Monthly", true);
    expect(planWords(quick)).not.toBe(untouched);
    expect(planWords(answerQuestion(quick, "draft", "Monthly", true))).toBe(untouched);
  });

  it("counts a renamed chapter, a moved file and a changed order", () => {
    const draft = proposal(plan);
    expect(planWords(chapter({ title: "Shared estimator" }))).not.toBe(untouched);
    expect(planWords({ ...draft, chapters: moveFile(draft.chapters, "ui.ts", "shared") })).not.toBe(untouched);
    expect(planWords({ ...draft, chapters: draft.chapters.toReversed() })).not.toBe(untouched);
    expect(planWords({ ...draft, chapters: draft.chapters.slice(0, 1) })).not.toBe(untouched);
  });

  it("reads the same whatever order the answers were given in", () => {
    const one = answerQuestion(answerQuestion(proposal(plan), "report", "A"), "draft", "B");
    const other = answerQuestion(answerQuestion(proposal(plan), "draft", "B"), "report", "A");
    expect(planWords(one)).toBe(planWords(other));
  });
});
