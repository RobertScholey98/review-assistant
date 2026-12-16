import { describe, expect, it } from "vitest";
import type { GuideExplainer, Plan } from "../../src/core/planning/types";
import type { AgentChoice, ItemId } from "../../src/core/types";
import { comparison, launch, moveFile, proposal, writer } from "../../src/renderer/planning/choices";
import { explainersFor, explainerTop, restoreExplainer } from "../../src/renderer/planning/explainerState";

const path = "/fixture/linked";
const input = { path, base: "main", tip: "preview" };
const checkout = {
  path, branch: input.tip, head: "f".repeat(40), holdsTip: true,
  uncommitted: { clean: false, staged: 1, unstaged: 0, untracked: 1, conflicted: 0, paths: ["ui.ts"], overlapping: ["ui.ts"] },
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
  questions: ["report", "draft"].map((id) => ({ id, text: "Which value?", why: "Two paths", paths: ["ui.ts"], options: [] })),
  claims: [{ from: "commit", who: "Author", text: "Apply changes now", url: null, truncated: false }],
  notes: [], facts: [], shared: [],
};

describe("new review", () => {
  it("keeps the linked checkout and never adds branch selectors to a PR", () => {
    expect(comparison(" " + path, "main", "preview", null)).toEqual(input);
    for (const url of ["https://github.com/org/project/pull/14", "https://dev.azure.com/org/project/_git/repo/pullrequest/7"]) {
      expect(comparison(path, "main", "preview", url + " ")).toEqual({ path, url });
    }
    expect(comparison(path, "main", "main", null)).toBeNull();
    expect(comparison(path, "main", "preview", " ")).toBeNull();
    expect(comparison("", "main", "preview", null)).toBeNull();
  });

  it("honours configured writer defaults and switches models when changing provider", () => {
    const configured: AgentChoice = { provider: "claudeAgent", model: "custom", effort: "medium", access: "read-only" };
    expect(writer("claudeAgent", configured)).toEqual(configured);
    expect(writer("codex", configured)).toEqual({ provider: "codex", model: "gpt-6.1-terra", effort: "low" });
    expect(writer("claudeAgent")).toEqual({ provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low" });
  });

  it("skips planning without copying PR claims, excluded files or suggested answers into instructions", () => {
    const agent = writer("codex");
    expect(launch(input, plan, null, "  Inspect costs  ", "", "peer", agent)).toEqual({
      input, token: plan.token, title: plan.title, ownership: "peer", agent, choice: { kind: "skip", instructions: "Inspect costs" },
    });
  });

  it("keeps file ownership unique when moving, renaming and reordering chapters, omitting skipped answers", () => {
    const draft = proposal(plan);
    const chapters = moveFile([...draft.chapters, { key: null, id: "new", title: " Live preview ", files: [], note: " Focus on drafts " }], "ui.ts", "new");
    const edited = { ...draft, chapters: chapters.reverse(), answers: { report: " Keep existing ", draft: " ", unknown: "ignore" } };
    expect(launch(input, plan, edited, "", " My review ", "mine", writer("codex"))).toMatchObject({
      title: "My review", choice: { kind: "revise", answers: { report: "Keep existing" }, chapters: [
        { key: null, title: "Live preview", files: ["ui.ts"], note: "Focus on drafts" },
        { key: "screen", files: [] }, { key: "shared", files: ["estimate.ts"] },
      ] },
    });
    expect(draft.chapters[1]?.files).toEqual(["ui.ts"]);
    expect(() => launch(input, { ...plan, token: "moved" }, edited, "", "", "mine", writer("codex"))).toThrow(/comparison changed/);
  });
});

describe("shared reading context", () => {
  const item = "interval" as ItemId;
  const link: GuideExplainer = { id: "estimate", title: "Estimator", summary: "Shared", body: "Two screens", files: ["estimate.ts"], items: [item] };
  const saved = { explainer: { id: link.id, origin: item }, explainerOffsets: { estimate: 173 } };

  it("offers all explainers on the overview but restores only a matching, still-linked document on an item", () => {
    expect(explainersFor([link])).toEqual([link]);
    expect(explainersFor([link], "other" as ItemId)).toEqual([]);
    expect(explainersFor(undefined, item)).toEqual([]);
    expect(restoreExplainer(saved, [link], item)).toEqual(link.id);
    expect(restoreExplainer(saved, [link])).toBeNull();
    expect(restoreExplainer(saved, [], item)).toBeNull();
    expect(restoreExplainer({ explainer: { id: link.id, origin: null } }, [link])).toEqual(link.id);
    expect(restoreExplainer({ explainer: null }, [link], item)).toBeNull();
  });

  it("shares the saved position across links without trusting corrupt offsets", () => {
    expect(explainerTop(saved, link.id)).toBe(173);
    expect(explainerTop(saved, "other")).toBe(0);
    for (const estimate of [-1, Infinity, null, "123"]) expect(explainerTop({ explainerOffsets: { estimate } }, link.id)).toBe(0);
  });
});
