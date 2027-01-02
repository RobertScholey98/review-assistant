import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ItemId, ReviewId, ReviewView } from "../../src/core/types";
import type { Completion, TestStanding } from "../../src/core/verification/types";
import type { Api } from "../../src/renderer/api";
import { Finish } from "../../src/renderer/verification/Finish";
import { verifySummary } from "../../src/renderer/verification/status";

const head = "a".repeat(40);
const at = "2026-12-01T12:00:00Z";
const item = "polling" as ItemId;
const test: TestStanding = {
  plan: "test", required: true, requiredBy: "project", offered: true, failure: null, stale: [], last: "run",
  run: {
    id: "run", plan: "test", steps: [], revision: { folder: "/fixture", branch: "feature", head, inputs: "clean", uncommitted: 0 },
    outcome: "passed", changedDuringRun: false, exitCode: 0, detail: null, startedAt: at, finishedAt: at, log: "",
  },
};
const review = {
  git: { kind: "ok", tipSha: head }, items: [{ id: item, approval: { state: "approved" } }], files: [],
  tests: [test], completedAt: at, chains: [], itemChains: [], rounds: { underway: [] }, threads: [], sync: { round: null }, tighten: null,
} as unknown as ReviewView;

describe("returning to Finish", () => {
  it("offers the saved decision as a destination only while the snapshot is consistent", () => {
    expect(verifySummary(review, [])).toMatchObject({ tab: "finish", hint: expect.stringContaining("View decision") });
    expect(verifySummary({ ...review, tests: [{ ...test, stale: ["files"] }] }, [])).toMatchObject({
      tab: "tests", hint: expect.stringContaining("Tests needed"),
    });
    expect(verifySummary({ ...review, tests: [] }, []).hint).toContain("Tests unknown");
    expect(verifySummary(review, [{ kind: "park", item, value: true }]).hint).toContain("Parked");
    expect(verifySummary({ ...review, completedAt: undefined }, []).hint).not.toContain("View decision");
  });

  it.each(["mine", "peer"] as const)("keeps a blocked %s decision collapsed and outside the live editor", ownership => {
    const state: Completion = {
      head, ownership, token: null, draft: null, verification: null, completedAt: null, earlierDecision: { head, at },
      readiness: { ready: false, blockers: [{ key: "tests", code: "tests_stale", plan: "test", message: "Files changed." }] },
    };
    const navigation = vi.fn();
    const html = renderToStaticMarkup(createElement(Finish, {
      api: { navigation } as unknown as Api, review: "r_example" as ReviewId, state, busy: false,
      visit: vi.fn(), finish: vi.fn(), suggest: vi.fn(), recheck: vi.fn(), refresh: vi.fn(),
    }));
    expect(html).toContain('data-completion="blocked"');
    expect(html).toContain('data-blocker-plan="test"');
    expect(html).toMatch(/<details data-earlier-decision[^>]*>/);
    expect(html).toContain(at);
    expect(html).not.toMatch(/<details[^>]* open|data-pr-body|data-copy-draft|data-suggest-text|data-finish-review|data-completion="finished"/);
    expect(navigation).not.toHaveBeenCalled();
  });
});
