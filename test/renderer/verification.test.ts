import { describe, expect, it } from "vitest";
import type { ItemId, ReviewView } from "../../src/core/types";
import type { RouteCheck, ServiceView, TestRun, TestStanding } from "../../src/core/verification/types";
import { draftPatch, restoreDraft } from "../../src/renderer/verification/drafts";
import { groupOf, routeLabel, selectedTest, testLabel, verifySummary } from "../../src/renderer/verification/status";

const head = "a".repeat(40);
const item = "report" as ItemId;
const run: TestRun = {
  id: "last", plan: "test", steps: [], revision: { folder: "/repo", branch: "feature", head, inputs: "clean", uncommitted: 0 },
  outcome: "passed", exitCode: 0, detail: null, changedDuringRun: false, startedAt: "", finishedAt: "", log: "",
};
const primary: TestStanding = { plan: "test", required: true, requiredBy: "project", offered: true, run, stale: [], failure: null };
const unit: TestStanding = { plan: "test:unit", required: false, requiredBy: null, offered: true, run: null, stale: [], failure: null };
const review = {
  git: { kind: "ok", tipSha: head }, items: [{ id: item, approval: { state: "approved" } }], files: [{ path: "a", coverage: { approved: true } }],
  chains: [], itemChains: [], rounds: { underway: [] }, threads: [], sync: { round: null }, tighten: null,
} as unknown as ReviewView;

describe("verification summary", () => {
  it("leaves readiness to the fresh decision, even with approved items, files and a passed suite", () => {
    expect(verifySummary(review, [])).toMatchObject({ label: "Verify", hint: expect.stringContaining("Tests unknown") });
    expect(verifySummary({ ...review, tests: [primary] }, [])).toMatchObject({ label: "Verify", tab: "finish" });
    const waiting = { ...review, chains: [{ n: 1, anchor: { kind: "review" }, state: "waiting" }],
      coordination: { assignments: [{ state: "working" }] }, tests: [primary, { ...unit, required: true, requiredBy: "reviewer" }],
    } as unknown as ReviewView;
    const summary = verifySummary(waiting, [{ kind: "park", item, value: true }]);
    expect(summary.tab).toBe("tests");
    expect(summary.hint).toMatch(/Parked.*Open comments.*Assignments.*Tests needed/);
  });

  it("keeps an unresolved optional failure visible and selects the exact suite from a blocker", () => {
    const removed: TestStanding = { ...unit, offered: false, failure: { run: "old", outcome: "failed", head, detail: null, finishedAt: "" } };
    const tests = [primary, removed, { ...unit, plan: "other", run: { ...run, outcome: "running" as const } }];
    expect(selectedTest(tests)?.plan).toBe("other");
    expect(selectedTest(tests, unit.plan)).toBe(removed);
    expect(testLabel(removed)).toBe("Missing");
    expect(verifySummary({ ...review, tests: [primary, removed] }, [])).toMatchObject({ tab: "tests", warning: true });
    expect(groupOf({ key: "work", item, code: "work_open", message: "Writing" })).toBe("Outstanding work");
  });

  it("distinguishes unrun, obsolete and local results from passes", () => {
    expect(testLabel(unit)).toBe("Not run");
    expect(testLabel({ ...primary, stale: ["unreadable"] })).toBe("Unknown");
    expect(testLabel({ ...primary, stale: ["command"] })).toBe("Out of date");
    const local = { ...primary, run: { ...run, revision: { ...run.revision, uncommitted: 1 } } };
    expect(testLabel(local)).toBe("Local pass");
    expect(verifySummary({ ...review, tests: [local] }, []).tab).toBe("tests");
  });

  it("shows what answered on the page and flags both stale checks and obsolete services", () => {
    const service = { stale: [] } as unknown as ServiceView;
    const check = { status: 200, outcome: "working", stale: [] } as unknown as RouteCheck;
    expect(routeLabel(check, service)).toBe("Working · HTTP 200");
    expect(routeLabel({ ...check, outcome: "not_found", status: 404 }, service)).toBe("Page not found · HTTP 404");
    expect(routeLabel({ ...check, outcome: "redirected", status: 302 }, service)).toBe("Redirected · HTTP 302");
    expect(routeLabel({ ...check, stale: ["files"] }, service)).toMatch(/^Out of date/);
    expect(routeLabel(check, { ...service, stale: ["commit"] })).toMatch(/^Out of date/);
  });
});

describe("private completion drafts", () => {
  const mine = { title: "Local", body: "Edited description" };
  const next = head.slice(0, -1) + "b";
  it("matches the full commit, supports returning to a commit and isolates ownership", () => {
    const first = draftPatch(mine, head, "mine");
    expect(restoreDraft(first, next, "mine")).toMatchObject({ current: undefined, earlier: { ...mine, head } });
    const fields = { ...first, ...draftPatch({ title: "Second", body: "" }, next, "mine") };
    expect(restoreDraft(fields, head, "mine").current).toMatchObject(mine);
    expect(restoreDraft(fields, next, "peer")).toEqual({ current: undefined, earlier: undefined });
    const reply = { title: "", body: "Private reply" };
    expect(restoreDraft(draftPatch(reply, next, "peer"), next, "peer").current).toMatchObject(reply);
  });

  it("reads the earlier single field but ignores malformed or misfiled drafts", () => {
    expect(restoreDraft({ finishDraft: { head, ...mine } }, head, "mine").current).toMatchObject(mine);
    expect(restoreDraft({ finishDraft: { head, title: "partial" } }, head, "mine").current).toBeUndefined();
    expect(restoreDraft({ ["finishDraft/mine/" + head]: { head: next, ...mine } }, head, "mine").current).toBeUndefined();
  });
});
