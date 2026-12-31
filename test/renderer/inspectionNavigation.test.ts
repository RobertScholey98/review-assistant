import { describe, expect, it } from "vitest";
import type { ItemId, ReviewView, ThreadN } from "../../src/core/types";
import { sourceLink } from "../../src/renderer/sourceLink";
import { DIFF_CAP } from "../../src/renderer/diff";
import { comparison, initialLocation, inspectionWindow } from "../../src/renderer/inspection/model";
import { findLine, sourceLines } from "../../src/renderer/inspection/source";
import { availableTabs, closeTab, codeHistory, NO_TABS, openTab, readTabs, replaceTab, selectTab, shownTab, tabKey } from "../../src/renderer/viewerTabs";

const file = (path: string) => ({ kind: "diff" as const, path, item: null, thread: null });
const a = { ...file("a"), pinned: true, item: "first" as ItemId };
const b = file("b");
const other = { ...b, thread: 3 as ThreadN };
const open = openTab(openTab(openTab(NO_TABS, a), b), other);

describe("source tab history", () => {
  it("returns through the same-path branch comparison without reopening or dislodging a pin", () => {
    const back = codeHistory(readTabs(JSON.parse(JSON.stringify(open))), -1);
    expect(shownTab(back)).toEqual(b);
    expect(shownTab(codeHistory(back, -1))).toEqual(a);
    expect(shownTab(codeHistory(back, 1))).toEqual(other);
    expect(codeHistory(back, 1).open).toBe(back.open);
    const click = selectTab(back, tabKey(a));
    expect(click.codeForward).toBeUndefined();
    expect(shownTab(codeHistory(click, -1))).toEqual(b);
  });

  it("forgets closed and unknown keys and does not put screenshots into code history", () => {
    const closed = closeTab(open, 1);
    expect(shownTab(codeHistory(closed, -1))).toEqual(a);
    const shot = { kind: "shot" as const, item: a.item, index: 0, side: "after" as const };
    const withShot = openTab(openTab(openTab(NO_TABS, a), shot), b);
    expect(shownTab(codeHistory(withShot, -1))).toEqual(a);
    const detour = openTab(codeHistory(open, -1), shot);
    expect(shownTab(codeHistory(selectTab(detour, tabKey(b)), 1))).toEqual(other);
    expect(readTabs({ ...withShot, codeBack: [null, tabKey(shot), "diff::removed", tabKey(b)] }).codeBack).toBeUndefined();
  });

  it("steps away from a pin without replacing it and honours fresh evidence inside it", () => {
    const stepped = replaceTab(openTab(NO_TABS, a), b);
    expect(stepped.open).toEqual([a, b]);
    const cited = openTab(stepped, { ...file("a"), focusLine: 43, focusRequest: 1 });
    expect(shownTab(cited)).toEqual({ ...a, focusLine: 43, focusRequest: 1 });
    const again = openTab(cited, { ...file("a"), focusLine: 43, focusRequest: 2 });
    expect(shownTab(again)).toEqual({ ...a, focusLine: 43, focusRequest: 2 });
    expect(again.codeBack).toEqual(cited.codeBack);
  });

  it("keeps a citation tied to the reviewed commit through pinning, resuming and retargeting", () => {
    const head = "a".repeat(40);
    const cited = sourceLink("a", null, 4, head);
    const restored = readTabs(JSON.parse(JSON.stringify(openTab(open, cited))));
    expect(shownTab(restored)).toMatchObject({ ...a, focusLine: 4, focusRevision: head });
    const next = openTab(restored, sourceLink("a", null, 23, "b".repeat(64)));
    expect(shownTab(readTabs(next))).toMatchObject({ ...a, focusLine: 23, focusRevision: "b".repeat(64) });
    expect(shownTab(openTab(next, sourceLink("a", null)))).not.toHaveProperty("focusRevision", head);
    expect(shownTab(readTabs({ open: [{ ...cited, focusRevision: "HEAD" }], active: 0 }))).not.toHaveProperty("focusLine");
  });

  it("retains explicitly requested shared files through resumption, but prunes missing ordinary diffs", () => {
    const shared = { ...file("shared"), focusLine: 2, focusRequest: 123 };
    const review = { review: { settledAt: null }, git: { kind: "ok" }, files: [], items: [] } as unknown as ReviewView;
    const whole = { ...file("whole"), focusRequest: 456 };
    const tabs = readTabs({ open: [shared, whole, { ...b, focusLine: -1, focusRequest: "abc" }], active: 0 });
    expect(availableTabs(tabs, review, null).open).toEqual([shared, whole]);
  });
});

describe("landing at the evidence", () => {
  const text = "@@ -1 +1 @@\n+first\n" + " same\n".repeat(DIFF_CAP * 2) + "-old\n+last\n";
  const model = comparison(text);
  const stale = { changed: true, checked: (i: number) => i === 0 };

  it("prioritises a new request, a saved place or a particular block over the first unapproved edit", () => {
    expect(initialLocation(model, stale).index).toBe(1);
    expect(initialLocation(model, { ...stale, saved: 0 }).index).toBe(0);
    expect(initialLocation(model, { ...stale, focusBlock: 0 }).index).toBe(0);
    expect(initialLocation(model, { ...stale, line: 1 }).index).toBe(0);
    expect(initialLocation(model, { ...stale, changed: false }).index).toBe(0);
  });

  it("includes cited unchanged context far outside the active block's window", () => {
    const line = DIFF_CAP + 42;
    const target = initialLocation(model, { ...stale, saved: 0, line });
    const { start, end } = inspectionWindow(model, target.index, false, target.row);
    expect(model.rows.slice(start, end).some((row) => row.new === line)).toBe(true);
    expect(end - start).toBe(DIFF_CAP);
  });
});

describe("plain source", () => {
  it("keeps only the new side, preserving empty lines, literal signs and indentation", () => {
    expect(sourceLines({ text: "@@ -1,2 +1,4 @@\n-old\n+  ++ a\r\n \n+-\n+last\n\\ No newline at end of file\n" }))
      .toEqual(["  ++ a", "", "-", "last"]);
    expect(sourceLines({ text: null, plain: { text: "a\r\n\r\nb\r\n", revision: "tip", fingerprint: "f" } })).toEqual(["a", "", "b"]);
    expect(sourceLines({ text: null, plain: { text: "", revision: "tip", fingerprint: "f" } })).toEqual([]);
  });

  it("visits repeated matches on one line before wrapping", () => {
    const lines = ["one one", "another one"];
    expect(findLine(lines, "one", 1, 1, 0)).toEqual({ line: 1, column: 4 });
    expect(findLine(lines, "one", 1, 1, 4)).toEqual({ line: 2, column: 8 });
    expect(findLine(lines, "one", 2, -1, 8)).toEqual({ line: 1, column: 4 });
    expect(findLine(lines, "one", 1, -1, 0)).toEqual({ line: 2, column: 8 });
  });

  it("finds literal text across windows and wraps in both directions", () => {
    const lines = ["  [x]", ...Array<string>(DIFF_CAP).fill("same"), "[X]"];
    expect(findLine(lines, "[x]", 1, 1)).toEqual({ line: lines.length, column: 0 });
    expect(findLine(lines, "[X]", lines.length, 1)).toEqual({ line: 1, column: 2 });
    expect(findLine(lines, "[X]", 1, -1)?.line).toBe(lines.length);
    expect(findLine(lines, "missing", 1, 1)).toBeUndefined();
  });
});
