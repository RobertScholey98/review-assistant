import { describe, expect, it } from "vitest";
import { failureOffset, testReport } from "../../src/renderer/verification/diagnostic";

describe("test output summary", () => {
  const summary = [
    "ℹ tests 3", "ℹ suites 0", "ℹ pass 1", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 1", "ℹ todo 0", "ℹ duration_ms 43.701084",
  ].join("\n");

  it("summarises retained Node spec and TAP counts separately from the verdict", () => {
    expect(testReport("✖ positive interval\n" + summary + "\n✖ failing tests:")).toBe("1 passed · 1 failed · 1 skipped · 44 ms");
    expect(testReport(summary.replaceAll("ℹ", "#").replace("skipped 1", "skipped 0").replace("todo 0", "todo 1")))
      .toBe("1 passed · 1 failed · 1 todo · 44 ms");
  });

  it("opens beside the matching assertion even when other tests also failed", () => {
    const name = "✖ positive interval (4ms)";
    const output = [name, summary, "", "✖ failing tests:", "", "test at suite.js:1", name,
      "  AssertionError: false == true", "✖ another failure"].join("\n");
    expect(failureOffset(output, name)).toBe(output.lastIndexOf(name));
    expect(failureOffset(output, "✖ another failure")).toBe(output.indexOf("✖ another failure"));
    expect(failureOffset(output, "Error: no longer retained")).toBe(-1);
  });

  it("leaves ambiguous, partial, inconsistent and unknown formats as plain output", () => {
    for (const log of [
      "", "Tests passed", summary.slice(0, -12), "… earlier output dropped\n" + summary, summary + "\n" + summary,
      summary.replace("pass 1", "pass 2"), summary.replace("pass 1", "pass [redacted]"),
    ]) expect(testReport(log)).toBeUndefined();
  });
});
