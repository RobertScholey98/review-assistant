import { expect, it } from "vitest";
import { linesOf, locateEvidence } from "../src/core/evidence";

it("doesn't invent a target when the same line occurs twice", () => {
  expect(linesOf(" return a;\n", "return a;\n\nreturn a;\n")).toBeNull();
  expect(linesOf("\n", "  \n")).toBeNull();
  expect(linesOf("gone()", "kept()\n")).toBeNull();
  expect(linesOf("\n  b()\nreturn a;\n", "return a;\r\nb()\r\n   return a;\r\n")).toEqual({ from: 2, to: 3 });
});

it("reads a blob once per file and keeps every result aligned with the cited excerpt", async () => {
  const reads: string[] = [];
  const locations = await locateEvidence({ files: ["empty", "f"], tests: [], excerpts: [
    { file: "f", caption: "output", before: null, after: "added" },
    { file: "f", caption: "multiple", before: null, after: "common" },
    { file: "removed", caption: "old", before: "gone", after: null },
    { file: "f", caption: "first", before: null, after: "start" },
    { file: "bin", caption: "can't show", before: null, after: "x" },
  ] }, "tip", new Map([["f", "a"], ["bin", "b"], ["empty", "c"]]), async (id) => {
    reads.push(id);
    return id === "a" ? "start\ncommon\nadded\ncommon\n" : null;
  });
  expect(reads).toEqual(["a", "b"]);
  expect(locations).toEqual({ revision: "tip", lines: [3, null, null, 1, null], available: ["empty", "f", "bin"] });
});
