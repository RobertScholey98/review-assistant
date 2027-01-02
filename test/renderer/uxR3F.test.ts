import { describe, expect, it } from "vitest";
import type { ReviewId, ReviewView } from "../../src/core/types";
import type { Completion, TestRun, VerificationView } from "../../src/core/verification/types";
import { canCopy, readyDraft, verificationInputs } from "../../src/renderer/verification/status";

const id = "r_fixture" as ReviewId;
const head = "a".repeat(40);
const run: TestRun = {
  id: "test-1", plan: "test", steps: [], revision: { folder: "/fixture", branch: "feature", head, inputs: "clean", uncommitted: 0 },
  outcome: "passed", exitCode: 0, detail: null, changedDuringRun: false, startedAt: "", finishedAt: "", log: "",
};
const verification: VerificationView = {
  target: { id, head, branch: "feature", folder: "/fixture" },
  checkout: { kind: "ok", revision: run.revision, reason: null }, plans: [], planProblem: null, service: null,
  tests: [{ plan: run.plan, required: true, requiredBy: "project", offered: true, stale: [], run, failure: null, last: run.id }],
};
const ready: Completion = {
  head, verification, token: "decision", completedAt: "2026-12-01T12:00:00Z", ownership: "mine",
  draft: { title: "Tracking", body: "Review draft" }, readiness: { ready: true, blockers: [] },
};

describe("earlier private drafts", () => {
  const source = readyDraft(ready)!;
  it("requires the same full head, owner and decision on a fresh check", () => {
    expect(canCopy(source, structuredClone(ready))).toBe(true);
    for (const next of [{ ownership: "peer" as const }, { token: "other" }, { token: null }, { draft: null }]) {
      expect(canCopy(source, { ...ready, ...next })).toBe(false);
    }
    const another = { ...verification, target: { ...verification.target, id: "r_other" as ReviewId } };
    expect(canCopy(source, { ...ready, verification: another })).toBe(false);
    const moved = JSON.parse(JSON.stringify(ready).replaceAll(head, head.slice(0, -1) + "b")) as Completion;
    expect(readyDraft(moved)).toBeDefined();
    expect(canCopy(source, moved)).toBe(false);
  });

  it("never treats a saved decision as current evidence", () => {
    const dirty = { ...run.revision, uncommitted: 1, inputs: "edited" };
    const blockers = [{ key: "test", code: "tests_stale" as const, message: "Files changed" }];
    for (const next of [
      { verification: null },
      { verification: { ...verification, checkout: { kind: "ok" as const, revision: dirty, reason: null } } },
      { testHold: { id: "writer", title: "Busy" } },
      { readiness: { ready: false, blockers } },
      { readiness: { ready: true, blockers } },
    ]) {
      expect(readyDraft({ ...ready, ...next })).toBeUndefined();
      expect(canCopy(source, { ...ready, ...next })).toBe(false);
    }
    expect(canCopy(source, ready)).toBe(true);
  });
});

describe("passive verification", () => {
  it("ignores an equivalent reread but detects changed decisions, suite results and pending work", () => {
    const review = {
      git: { kind: "ok", tipSha: head }, items: [{ id: "a", approval: { state: "approved" }, decisionToken: "one" }],
      files: [], tests: verification.tests, chains: [], itemChains: [], threads: [], rounds: { underway: [] },
      sync: { round: null }, tighten: null,
    } as unknown as ReviewView;
    const previous = verificationInputs(review);
    expect(verificationInputs(structuredClone(review))).toEqual(previous);
    expect(verificationInputs({ ...review, items: review.items.map(i => ({ ...i, decisionToken: "two" })) })).not.toEqual(previous);
    expect(verificationInputs({ ...review, tests: verification.tests.map(t => ({ ...t, stale: ["files"] })) })).not.toEqual(previous);
    expect(verificationInputs({ ...review, attention: [{ id: "1", kind: "assignment", title: "Check", detail: "", at: "" }] })).not.toEqual(previous);
  });
});
