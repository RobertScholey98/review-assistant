import { describe, expect, it } from "vitest";
import { recoverText } from "../../src/renderer/inspection/reconcile";

describe("draft recovery", () => {
  it("preserves both edits on opposite sides of an unchanged line in either order", () => {
    const base = "old\nsame\nfuture\n";
    const left = "first\nsecond\nsame\nfuture\n";
    const right = "old\nsame\nend";
    for (const [a, b] of [[left, right], [right, left]] as const) {
      expect(recoverText(base, a, b)).toEqual({ kind: "disjoint", text: "first\nsecond\nsame\nend" });
    }
  });

  it("leaves an insertion at a deletion boundary open for an explicit decision", () => {
    expect(recoverText("a\nb\nc\n", "a\nc\n", "a\nb\nd\nc\n"))
      .toEqual({ kind: "overlap", prefix: "a\n", suffix: "c\n", line: 2, base: "b\n", mine: "", current: "b\nd\n" });
  });

  it("does not duplicate an incoming edit already applied", () => {
    expect(recoverText("old", "now", "now")).toEqual({ kind: "disjoint", text: "now" });
  });

  it("keeps the exact whitespace and final newline in a conflict", () => {
    const versions = ["", "\n", "b\n", "a\nc", " \na\n", "a\nb\n", "a\nb  \n", "a\nb\nc\n"];
    for (const original of versions) for (const mine of versions) for (const latest of versions) {
      const result = recoverText(original, mine, latest);
      if (result.kind !== "overlap") continue;
      expect(result.prefix + result.mine + result.suffix).toBe(mine);
      expect(result.prefix + result.current + result.suffix).toBe(latest);
      expect(result.prefix + result.base + result.suffix).toBe(original);
    }
  });
});
