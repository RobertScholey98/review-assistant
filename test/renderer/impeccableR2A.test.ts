import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../src/core/planning/types";
import { PlanEditor } from "../../src/renderer/planning/PlanEditor";
import { proposal, type Draft } from "../../src/renderer/planning/choices";

const files = ["src/shared.ts", "src/feature.ts"];
const checkout = {
  path: "/example", branch: "feature", head: "f".repeat(40), holdsTip: true,
  uncommitted: { clean: true, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, paths: [], overlapping: [] },
};
const plan: Plan = {
  format: 1, token: "same-comparison", title: "Feature", source: { kind: "local" },
  project: { name: "Example", path: checkout.path, root: checkout.path }, checkout, tipCheckout: checkout,
  base: { kind: "branch", ref: "main", sha: "a".repeat(40) }, mergeBase: "a".repeat(40),
  tip: { kind: "branch", ref: checkout.branch, sha: checkout.head }, commits: 1,
  totals: { files: files.length, added: 2, removed: 0, binary: 0 },
  files: files.map(path => ({ path, status: "added", from: null, added: 1, removed: 0, binary: false })),
  chapters: [{ kind: "area", key: "src", title: "Feature", files, why: "A small change.", uses: [] }],
  questions: [], notes: [], facts: [], claims: [], shared: [],
};

function render(draft: Draft) {
  return renderToStaticMarkup(createElement(PlanEditor, { plan, draft, change: () => {} }));
}

describe("Reading order alongside the Git comparison", () => {
  it("keeps the chapter note and file count without repeating the comparison paths", () => {
    const draft = proposal(plan);
    draft.chapters[0]!.note = "Check the shared code.";
    const html = render(draft);
    expect(html).toContain("2 files");
    expect(html).toContain("Check the shared code.");
    expect(html).toContain("Add chapter");
    for (const file of files) expect(html).not.toContain(file);
  });

  it("makes each file movable as soon as there is another chapter", () => {
    const draft = proposal(plan);
    draft.chapters.push({ key: null, id: "new", files: [], title: "Shared code", note: "" });
    const html = render(draft);
    for (const file of files) expect(html).toContain(`aria-label="Move ${file} to chapter"`);
    expect(html).toContain("Remove chapter 2");
    expect(html).not.toContain("Remove chapter 1");
  });
});
