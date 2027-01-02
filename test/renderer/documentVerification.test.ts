import { describe, expect, it } from "vitest";
import type { TestRun, TestStanding } from "../../src/core/verification/types";
import { suiteEvidence } from "../../src/renderer/document/verification";

const git = { kind: "ok", tipSha: "abc12345bc", mergeBase: "b", baseSha: "b" } as const;
const run: TestRun = {
  id: "run", plan: "unit", steps: [], revision: { head: git.tipSha, inputs: "", folder: "", branch: "feature", uncommitted: 0 },
  outcome: "passed", exitCode: 0, detail: null, changedDuringRun: false, startedAt: "", finishedAt: "", log: "",
};
const suite: TestStanding = { plan: run.plan, run, offered: true, required: true, requiredBy: "project", failure: null, stale: [], last: run.id };
const summary = (patch: Partial<TestStanding>) => suiteEvidence({ git, tests: [{ ...suite, ...patch }] });

describe("verification next to cited tests", () => {
  it("reports a suite outcome separately from the cited example", () => {
    expect(suiteEvidence({ git })).toBe("Suite results unknown");
    expect(summary({ run: null })).toContain("Not run");
    expect(summary({})).toBe("Suite unit · Passed · abc12345");
    expect(summary({ run: { ...run, outcome: "running" } })).toContain("Running");
    expect(summary({ run: { ...run, outcome: "empty" } })).toContain("No tests found");
    expect(summary({ run: { ...run, outcome: "failed" } })).toContain("Failed");
    expect(summary({ run: { ...run, revision: { ...run.revision, uncommitted: 1 } } })).toContain("local edits");
  });

  it("never certifies a stale, superseded, changed or unreadable checkout", () => {
    expect(summary({ stale: ["command"] })).toContain("Out of date");
    expect(summary({ run: { ...run, changedDuringRun: true } })).toContain("Out of date");
    expect(summary({ run: { ...run, revision: { ...run.revision, head: "abc12345ff" } } })).toContain("Out of date");
    expect(summary({ stale: ["unreadable"] })).toContain("unverified");
    expect(suiteEvidence({ git: { kind: "unavailable", reason: "" }, tests: [suite] })).toContain("unverified");
  });

  it("prioritises an unresolved failure including on another suite", () => {
    const failing = { ...suite, plan: "integration", run: null, failure: {
      run: "earlier", head: "a1234567", outcome: "failed" as const, detail: null, finishedAt: null,
    } };
    expect(suiteEvidence({ git, tests: [suite, failing] })).toContain("Suite integration · Not run · Unresolved failure at a1234567 · +1 more");
  });
});
