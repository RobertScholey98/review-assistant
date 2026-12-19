import { expect, it } from "vitest";
import { previewRows, sourceBuffer } from "../../src/renderer/inspection/preview";

it("round-trips LF and CRLF and refuses silent normalisation", () => {
  for (const text of ["", "one\ntwo\n", "alpha\r\nbeta", "α\r\nβ\r\n"]) {
    const { value, ending } = sourceBuffer(text)!;
    expect(value.replaceAll("\n", ending)).toBe(text);
  }
  for (const text of ["one\rtwo", "one\r\ntwo\n", "binary\0data"]) expect(sourceBuffer(text)).toBeNull();
});

it("shows exact whitespace and final-newline edits", () => {
  expect(previewRows("x\n  next\nend", "x\n next \nend\n").map(({ kind, text }) => [kind, text])).toEqual([
    ["ctx", "x"], ["del", "  next"], ["del", "end"], ["meta", "No newline at end of file"], ["add", " next "], ["add", "end"],
  ]);
  expect(previewRows("", "")).toEqual([]);
  expect(previewRows("", "\n")).toEqual([{ kind: "add", text: "", old: null, new: 1 }]);
  expect(previewRows("only\n", "")).toEqual([{ kind: "del", text: "only", old: 1, new: null }]);
});

it("keeps both line numbers around omitted context and separate edits", () => {
  const middle = "shared\n".repeat(14);
  const rows = previewRows("old\n" + middle + "gone\n", "new\nextra\n" + middle + "kept\n");
  expect(rows.filter((r) => r.kind !== "ctx").map((r) => [r.kind, r.old, r.new, r.text])).toEqual([
    ["del", 1, null, "old"], ["add", null, 1, "new"], ["add", null, 2, "extra"],
    ["hunk", null, null, "8 unchanged lines"], ["del", 16, null, "gone"], ["add", null, 17, "kept"],
  ]);
});

it("bounds the matcher on large rewrites and keeps the complete replacement", () => {
  const rows = previewRows("a\n".repeat(3000), "b\n".repeat(3000));
  expect(rows).toHaveLength(6000);
  expect(rows[2999]).toMatchObject({ kind: "del", old: 3000 });
  expect(rows.at(-1)).toMatchObject({ kind: "add", new: 3000 });
});
