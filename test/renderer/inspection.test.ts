import { describe, expect, it, vi } from "vitest";
import type { ItemId, WorkspaceMark } from "../../src/core/types";
import { DIFF_CAP, splitRows } from "../../src/renderer/diff";
import { comparison, coverage, editLine, inspectionWindow, metadataFor, purposes, type Annotation } from "../../src/renderer/inspection/model";
import { writeOnce } from "../../src/renderer/inspection/writes";

const expanded = "@@ -1,8 +1,8 @@\n-a\n-b\n+c\n+d\n+e\n gap\n gap\n gap\n gap\n gap\n-z\n";
const compact = "@@ -1,2 +1,3 @@\n-a\n-b\n+c\n+d\n+e\n@@ -8,1 +8,0 @@\n-z\n";
const mark = (value: "all" | number[], fingerprint = "current"): Extract<WorkspaceMark, { kind: "file" }> =>
  ({ kind: "file", path: "f", fingerprint, value });

describe("inspection across layouts", () => {
  it.each([expanded, compact])("indexes replacements and deletions identically before and after pairing", (text) => {
    const { rows, blocks, markers } = comparison(text);
    expect(blocks.map(({ added, removed }) => [added, removed])).toEqual([[3, 2], [0, 1]]);
    const split = splitRows(rows).flatMap((row) => row.kind === "pair" ? [row.del ?? row.add!] : []);
    for (const layout of [rows, rows.filter((r) => r.kind !== "hunk"), split]) {
      expect(layout.flatMap((row) => markers.has(row) ? [markers.get(row), row.text] : [])).toEqual([0, "a", 1, "z"]);
    }
  });

  it("does not give missing-newline notices their own approval", () => {
    const file = comparison("@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n");
    expect(file.blocks).toEqual([{ start: 1, end: 5, added: 1, removed: 1 }]);
    expect(editLine(file, 0)).toBe(1);
  });

  it("links all verified items, keeps gaps and falls back to exact legacy captions only without mappings", () => {
    const file = comparison(compact);
    const excerpts = [{ file: "f", before: "z", after: null, caption: "Remove z" }];
    const link: Annotation = { block: 0, item: "a" as ItemId, title: "A", summary: "One", caption: "Use c", approved: true, decisionToken: "revision-a" };
    const second = { ...link, item: "b" as ItemId, approved: false };
    expect(purposes(file, [link, second, { ...link, block: 99 }], excerpts)).toEqual([
      { links: [link, second], captions: [] },
      { links: [], captions: [] },
    ]);
    expect(purposes(file, [], excerpts)[1]?.captions).toEqual([]);
    expect(purposes(file, undefined, excerpts)[1]?.captions).toEqual(["Remove z"]);
  });

  it("limits a distant jump without changing block identity or enabling a partial block", () => {
    const file = comparison("@@ -1 +1 @@\n+first\n" + " same\n".repeat(DIFF_CAP * 2) + "+second\n" + "+more\n".repeat(DIFF_CAP));
    const window = inspectionWindow(file, 1, false);
    expect(window.complete).toBe(false);
    expect(window.end - window.start).toBe(DIFF_CAP);
    const second = file.blocks[1]!;
    expect(second.start).toBeGreaterThanOrEqual(window.start);
    expect(second.start).toBeLessThan(window.end);
    expect(second.end).toBeGreaterThan(window.end);
    expect(file.markers.get(file.rows[second.start]!)).toBe(1);
    expect(inspectionWindow(file, 1, true)).toEqual({ start: 0, end: file.rows.length, complete: true });
  });

  it("opens the editor on the new side, including surviving context after a deletion", () => {
    const file = comparison("@@ -50,4 +47,2 @@\n-removed\n kept\n-old\n+changed\n-end\n");
    expect(file.blocks.map((_, i) => editLine(file, i))).toEqual([47, 48]);
    expect(editLine(comparison(expanded), 1)).toBe(9);
    expect(editLine(comparison(compact), 1)).toBe(9);
  });
});

describe("approval and undo", () => {
  it("updates only the requested block, including when undoing part of a file approval", () => {
    expect(coverage(5, "current", mark([0, 2, 4])).toggle(1)).toEqual([0, 1, 2, 4]);
    expect(coverage(5, "current", mark([0, 1, 2, 4])).toggle(3)).toBe("all");
    expect(coverage(5, "current", mark("all")).toggle(1)).toEqual([0, 2, 3, 4]);
    expect(coverage(5, "current", mark([0, 1, 2, 3, 4])).toggle()).toEqual([]);
    expect(coverage(5, "current", mark([0, 2, 4])).toggle()).toBe("all");
  });

  it("can approve and undo binary or rename-only comparisons without phantom blocks", () => {
    expect(comparison(null).blocks).toEqual([]);
    expect(coverage(0, "current").all).toBe(false);
    expect(coverage(0, "current").toggle()).toBe("all");
    expect(coverage(0, "current", mark("all")).toggle()).toEqual([]);
  });

  it("never reuses stale indices and keeps the server's revalidated subset", () => {
    const stale = coverage(3, "current", mark("all", "old"));
    expect(stale.stale).toBe(true);
    expect(stale.approved).toBe(0);
    expect(stale.toggle(1)).toEqual([1]);
    const retained = coverage(3, "current", mark([2]));
    expect(retained.checked(2)).toBe(true);
    expect(retained.approved).toBe(1);
    expect(retained.toggle(1)).toEqual([1, 2]);
  });

  it("guards a review across navigation, including double clicks, and releases after failure", async () => {
    let fail!: (e: Error) => void;
    const start = writeOnce("a", () => new Promise<void>((_, reject) => { fail = reject; }));
    const save = vi.fn(async () => {});
    await writeOnce("a", save);
    expect(save).not.toHaveBeenCalled();
    await writeOnce("b", save);
    expect(save).toHaveBeenCalledTimes(1);
    fail(new Error("conflict"));
    await expect(start).rejects.toThrow("conflict");
    await writeOnce("a", save);
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("file metadata and older evidence", () => {
  it("labels a rename with a mode change even without coverage on a historical diff", () => {
    expect(metadataFor({
      path: "script", from: "old", binary: false, added: 1, removed: 1, status: "renamed", oldMode: "100644", newMode: "100755",
    })).toEqual(["Renamed from old", "Mode 100644 → 100755"]);
  });

  it("requires a separate file decision even when every text block is checked", () => {
    const partial = coverage(2, "current", mark([0]), false, true);
    expect(partial.toggle(1)).toEqual([0, 1]);
    const text = coverage(2, "current", mark([0, 1]), false, true);
    expect(text.all).toBe(false);
    expect(text.toggle()).toBe("all");
    const all = coverage(2, "current", mark("all"), false, true);
    expect(all.all).toBe(true);
    expect(all.toggle(1)).toEqual([0]);
  });

  it("keeps historical links identifiable and gives current evidence priority", () => {
    const historical: Annotation = {
      block: 0, item: "a" as ItemId, title: "Old", summary: "", caption: "Before", historical: true, approved: true, decisionToken: "old",
    };
    const current = { ...historical, historical: false, item: "b" as ItemId, title: "Current" };
    expect(purposes(comparison(expanded), [historical, current], [])[0]?.links).toEqual([current, historical]);
  });
});

describe("decision preconditions", () => {
  it("sends the exact selection and identifies only an individual block", () => {
    const marks = coverage(3, "current", mark([2, 0]), false, true);
    expect(marks.decision(1)).toEqual({ previous: [2, 0], block: 1, value: [0, 1, 2] });
    expect(marks.decision()).toStrictEqual({ previous: [2, 0], value: "all" });
    expect(coverage(3, "current", mark("all"), false, true).decision(0))
      .toEqual({ previous: "all", block: 0, value: [1, 2] });
    expect(coverage(0, "current", mark("all")).decision()).toStrictEqual({ previous: "all", value: [] });
  });

  it("starts from an empty selection for an older revision or a first decision", () => {
    for (const prior of [undefined, mark("all", "old")]) {
      expect(coverage(2, "current", prior).decision(0)).toStrictEqual({ previous: [], block: 0, value: [0] });
    }
  });
});
