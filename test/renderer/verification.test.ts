import { describe, expect, it, vi } from "vitest";
import type { ItemId, ReviewId, ReviewView } from "../../src/core/types";
import type { Completion, RouteCheck, ServiceView, TestRun, TestStanding, VerificationView } from "../../src/core/verification/types";
import type { Api } from "../../src/renderer/api";
import { draftBuffer, draftPatch, restoreDraft } from "../../src/renderer/verification/drafts";
import { confirmedTests, destination, groupOf, revisionName, routeLabel, selectedTest, testLabel, testReasons, verifySummary } from "../../src/renderer/verification/status";

const head = "a".repeat(40);
const item = "report" as ItemId;
const run: TestRun = {
  id: "last", plan: "test", steps: [], revision: { folder: "/repo", branch: "feature", head, inputs: "clean", uncommitted: 0 },
  outcome: "passed", exitCode: 0, detail: null, changedDuringRun: false, startedAt: "", finishedAt: "", log: "",
};
const primary: TestStanding = { plan: "test", required: true, requiredBy: "project", offered: true, run, stale: [], failure: null, last: run.id };
const unit: TestStanding = { plan: "test:unit", required: false, requiredBy: null, offered: true, run: null, stale: [], failure: null, last: null };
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
    expect(routeLabel(check, service)).toBe("Responded · HTTP 200");
    expect(routeLabel(check, service)).not.toMatch(/working|passed|verified/i);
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
    expect(restoreDraft({ finishDraft: { head, ...mine } }, head, "peer").current).toBeUndefined();
    expect(restoreDraft({ finishDraft: { head, title: "partial" } }, head, "mine").current).toBeUndefined();
    expect(restoreDraft({ ["finishDraft/mine/" + head]: { head: next, ...mine } }, head, "mine").current).toBeUndefined();
  });
});

const id = "r_example" as ReviewId;
const other = head.slice(0, -1) + "b";
const data: VerificationView = {
  target: { id, branch: "feature", folder: "/repo", head },
  checkout: { kind: "ok", reason: null, revision: run.revision },
  plans: [], planProblem: null, service: null, tests: [primary],
};
const confirmed = (verification: VerificationView) => confirmedTests({ head, verification } as Completion);

describe("evidence for the current comparison", () => {
  it("compares the full SHA even when the checkout and test agree on the wrong commit", () => {
    const revision = { ...run.revision, head: other };
    const stale = { ...primary, run: { ...run, revision } };
    const wrong: VerificationView = { ...data, checkout: { kind: "ok", reason: null, revision }, tests: [stale] };
    expect(revisionName(other, head)).not.toBe(revisionName(head));
    expect(testLabel(stale, wrong)).toBe("Out of date");
    expect(testReasons(stale, wrong)).toContain("commit");
    expect(confirmed(wrong)).toBe(false);
    expect(confirmed({ ...data, target: { ...data.target, head: other } })).toBe(false);
    expect(verifySummary({ ...review, tests: [stale] }, []).hint).not.toContain("passed");
    expect(verifySummary({ ...review, tests: [stale] }, []).tab).toBe("tests");
  });

  it("selects a mismatched required suite and rejects runs changed in flight or made with local edits", () => {
    for (const revision of [{ branch: "old" }, { inputs: "edits" }, { folder: "/another" }, { uncommitted: 1 }]) {
      const suite = { ...primary, plan: "test:second", run: { ...run, revision: { ...run.revision, ...revision } } };
      expect(testLabel(suite, data)).toBe("Out of date");
      expect(selectedTest([primary, suite], undefined, data)).toBe(suite);
      expect(confirmed({ ...data, tests: [primary, suite] })).toBe(false);
    }
    const changed = { ...primary, run: { ...run, changedDuringRun: true } };
    expect(testLabel(changed)).toBe("Out of date");
    expect(confirmed({ ...data, tests: [changed] })).toBe(false);
    const dirty = { ...run.revision, uncommitted: 1 };
    const tests = [{ ...primary, run: { ...run, revision: dirty } }];
    expect(confirmed({ ...data, checkout: { kind: "ok", revision: dirty, reason: null }, tests })).toBe(false);
  });

  it("keeps a historic failure distinct from a failure on the current revision", () => {
    const stale: TestStanding = { ...unit, run: { ...run, revision: { ...run.revision, head: other }, outcome: "failed" },
      failure: { head: other, run: run.id, outcome: "failed", detail: null, finishedAt: "" } };
    const tests = [primary, stale];
    expect(verifySummary({ ...review, tests }, []).hint).toContain("Unresolved failure at " + revisionName(other, head));
    expect(verifySummary({ ...review, tests }, []).hint).not.toMatch(/Tests failed|tests passed/);
    expect(confirmed({ ...data, tests })).toBe(false);
    expect(confirmed({ ...data, tests: [primary, unit] })).toBe(true);
    expect(confirmed({ ...data, tests: [unit] })).toBe(false);
    const stopped = { ...unit, run: { ...run, outcome: "stopped" as const } };
    expect(confirmed({ ...data, tests: [primary, stopped] })).toBe(false);
    expect(verifySummary({ ...review, tests: [primary, stopped] }, []).hint).toContain("Tests needed");
    expect(testLabel({ ...stale, run: { ...run, outcome: "running", changedDuringRun: true } }, data)).toBe("Out of date");
  });

  it("names the actual destination for each kind of blocker", () => {
    const b = { key: "one", message: "Needs review" };
    expect(destination({ ...b, code: "tests_stale", plan: "test:unit" })).toBe("Tests");
    expect(destination({ ...b, code: "dependency_check", path: "changed.ts" })).toBe("Status");
    expect(destination({ ...b, code: "file_changed", path: "changed.ts" })).toBe("Diff");
    expect(destination({ ...b, code: "item_parked", item })).toBe("Item");
    expect(destination({ ...b, code: "work_open", item, target: { kind: "assignment", id: 1 } })).toBe("Assignment");
    expect(destination({ ...b, code: "work_open", item, target: { kind: "agent" } })).toBe("Writer settings");
  });
});

describe("replacement and recovery", () => {
  const manual = { title: "Edited by hand", body: "Keep my wording." };
  const text = { title: "Alternate", body: "Suggestion" };
  it("keeps both manual fields recoverable after applying a suggestion, typing and reopening", () => {
    const applied = draftPatch(text, head, "mine", manual);
    const edited = draftPatch({ ...text, body: "Long private text".repeat(2000) }, head, "mine");
    expect(JSON.stringify(edited).match(/Long private text/g)).toHaveLength(2000);
    const fields = { ...applied, ...edited };
    expect(restoreDraft(fields, head, "mine").undo).toMatchObject(manual);
    expect(restoreDraft(fields, other, "mine").undo).toBeUndefined();
    expect(restoreDraft(fields, head, "peer").undo).toBeUndefined();
    expect(restoreDraft({ ...fields, finishDraft: "finishDraft/mine/" + head + "/undo" }, other, "mine").earlier).toBeUndefined();
  });

  it("batches typing and keeps the latest local edit available if the dialog reopens during close", async () => {
    let complete!: () => void;
    const saveNavigation = vi.fn().mockReturnValueOnce(new Promise(resolve => {
      complete = () => resolve({ ok: true, data: null });
    })).mockResolvedValue({ ok: true, data: null });
    const api = { saveNavigation } as unknown as Api;
    const first = draftBuffer(api, id, vi.fn());
    for (let i = 0; i < 40; ++i) first.memory.patch(draftPatch({ ...manual, body: String(i) }, head, "mine"));
    expect(saveNavigation).not.toHaveBeenCalled();
    const closing = first.release();
    expect(saveNavigation).toHaveBeenCalledTimes(1);
    const next = draftBuffer(api, id, vi.fn());
    expect(restoreDraft(next.memory.fields, head, "mine").current?.body).toBe("39");
    complete();
    expect(await closing).toBe(true);
    next.memory.patch(draftPatch(text, head, "mine", manual));
    expect(await next.release()).toBe(true);
    expect(saveNavigation).toHaveBeenCalledTimes(2);
    expect(restoreDraft(saveNavigation.mock.calls[1]![1], head, "mine").undo).toMatchObject(manual);
  });

  it("reports a failed drain, retains the unsaved edit and retries on the next close", async () => {
    const saveNavigation = vi.fn().mockResolvedValue({ ok: false });
    const api = { saveNavigation } as unknown as Api;
    const first = draftBuffer(api, id, vi.fn());
    expect(first.created).toBe(true);
    const detach = vi.fn();
    first.memory.onClose(detach);
    first.memory.patch(draftPatch(manual, head, "mine"));
    expect(await first.release()).toBe(false);
    expect(detach).not.toHaveBeenCalled();
    saveNavigation.mockResolvedValue({ ok: true });
    const second = draftBuffer(api, id, vi.fn());
    expect(second.created).toBe(false);
    expect(restoreDraft(second.memory.fields, head, "mine").current).toMatchObject(manual);
    expect(await second.release()).toBe(true);
    expect(detach).toHaveBeenCalledOnce();
    const fresh = draftBuffer(api, id, vi.fn());
    expect(fresh.memory.fields).toEqual({});
    await fresh.release();
  });
});
