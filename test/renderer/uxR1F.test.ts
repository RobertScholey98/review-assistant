import { describe, expect, it } from "vitest";
import type { Blocker, TestStanding } from "../../src/core/verification/types";
import { localTimestamp } from "../../src/renderer/time";
import { failureLine } from "../../src/renderer/verification/diagnostic";
import { nextBlockedSuite } from "../../src/renderer/verification/status";

describe("verification evidence", () => {
  it("quotes a named failure from retained output ahead of error text and the stack tail", () => {
    const line = "✖ positive interval (3.18ms)";
    expect(failureLine(["Error: setup", line, "ℹ fail 1", "✖ failing tests:", "    at Test.run"].join("\n"))).toBe(line);
    expect(failureLine("TAP version 13\nnot ok 1 - retries a request\n  ---")).toBe("not ok 1 - retries a request");
    expect(failureLine("  FAIL  test/a.test.ts > reconnects")).toBe("  FAIL  test/a.test.ts > reconnects");
  });

  it("falls back to an explicit error and never invents evidence from totals or the stack", () => {
    expect(failureLine("✖ failing tests:\n  AssertionError [ERR_ASSERTION]: false == true")).toBe("  AssertionError [ERR_ASSERTION]: false == true");
    expect(failureLine("… earlier output dropped\n at Test.run\nℹ fail 1\n    expected: true,")).toBeUndefined();
    expect(failureLine("")).toBeUndefined();
    expect(failureLine(undefined)).toBeUndefined();
  });

  it("uses local time with the same day and month form as the rest of the renderer", () => {
    expect(localTimestamp(new Date(2026, 8, 5, 9, 7).toISOString())).toBe("5 Sep 2026 · 09:07");
    expect(localTimestamp(new Date(2026, 8, 5, 9, 7, 4).toISOString(), "second")).toBe("5 Sep 2026 · 09:07:04");
    expect(localTimestamp("")).toBe("Time unknown");
  });
});

describe("moving between blocked suites", () => {
  const tests: TestStanding[] = ["test", "passed", "optional", "removed"].map(plan => ({
    plan, offered: plan !== "removed", required: plan === "test", requiredBy: plan === "test" ? "project" : null,
    stale: [], failure: null, run: null, last: null,
  }));
  const blockers: Blocker[] = ["missing", "removed", "test", "optional"].map(plan => ({
    key: plan, code: "tests_failed", plan, message: "Check suite",
  }));
  it("visits available rows in list order including blocked optional and removed suites", () => {
    expect(nextBlockedSuite(tests, blockers, "test")).toBe("optional");
    expect(nextBlockedSuite(tests, blockers, "optional")).toBe("removed");
    expect(nextBlockedSuite(tests, blockers, "removed")).toBe("test");
  });

  it("does not navigate to the same row, absent suites or unrelated blockers", () => {
    expect(nextBlockedSuite(tests, [
      { key: "tests", code: "tests_missing", message: "No test command" },
      { key: "work", code: "work_open", message: "Working" },
      ...blockers.filter(b => b.plan === "test" || b.plan === "missing"),
    ], "test")).toBeUndefined();
  });
});
