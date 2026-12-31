import { describe, expect, it } from "vitest";
import type { BlobHash, FileChange, ItemId, ItemView, Shot, StoredImage, ThreadN } from "../../src/core/types";
import type { ViewerState } from "../../src/renderer/Viewer";
import { closeTab, dropTabs, followItem, itemDiffs, NO_TABS, openTab, readTabs, replaceTab, shownTab, type ViewerTabs } from "../../src/renderer/viewerTabs";

const change = (path: string, from: string | null = null): FileChange => ({ path, added: 1, removed: 0, status: from === null ? "modified" : "renamed", binary: false, from });
const image: StoredImage = { blob: "0".repeat(64) as BlobHash, name: "a.png" };
const shotOf: Shot<StoredImage> = { label: "A", before: image, after: image, same: false, note: null };

/** Only what the tabs read of an item: its id, its files and its screenshots. */
const item = (id: string, files: Record<string, FileChange | null>, shots = 0): ItemView =>
  ({
    id: id as ItemId,
    files: Object.entries(files).map(([path, c]) => ({ path, change: c })),
    content: { shots: Array.from({ length: shots }, () => shotOf) },
  }) as unknown as ItemView;

const diff = (path: string, of: string | null = null, thread: number | null = null): ViewerState => ({ kind: "diff", path, item: of as ItemId | null, thread: thread as ThreadN | null });
const shot = (of: string, index = 0): ViewerState => ({ kind: "shot", item: of as ItemId, index, side: "both" });
const paths = (tabs: ViewerTabs) => tabs.open.map((s) => (s.kind === "diff" ? `${s.thread === null ? "" : `${s.thread}:`}${s.path}${s.item === null ? "" : `@${s.item}`}` : `shot ${s.index}@${s.item}`));

const A = item("a", { "src/one.ts": change("src/one.ts"), "src/gone.ts": null, "src/old.ts": change("src/new.ts", "src/old.ts") }, 2);
const B = item("b", { "src/two.ts": change("src/two.ts"), "src/three.ts": change("src/three.ts") });

describe("the viewer's tabs", () => {
  it("keeps pinned files through navigation including shared files, then follows again on unpin", () => {
    const pinned: ViewerState = { kind: "diff", path: "src/one.ts", item: A.id, thread: null, pinned: true };
    const tabs = openTab(NO_TABS, pinned);
    expect(shownTab(followItem(tabs, B, false))).toEqual(pinned);
    expect(shownTab(followItem(tabs, null, true))).toEqual(pinned);
    expect(shownTab(openTab(tabs, diff("src/one.ts", "b")))).toEqual(pinned);
    const unpinned = replaceTab(tabs, { ...pinned, pinned: false });
    expect(shownTab(followItem(unpinned, B, false))).toEqual(diff("src/two.ts", "b"));
  });

  it("lists an item's diffs by the path the diff has now, leaving out a file it no longer changes", () => {
    expect(itemDiffs(A).map((s) => s.kind === "diff" && s.path)).toEqual(["src/one.ts", "src/new.ts"]);
  });

  it("opens a view beside the shown tab, or brings forward the tab that has it", () => {
    let tabs = openTab(NO_TABS, diff("x.ts"));
    tabs = openTab(tabs, diff("y.ts"));
    tabs = openTab({ ...tabs, active: 0 }, diff("z.ts"));
    expect(paths(tabs)).toEqual(["x.ts", "z.ts", "y.ts"]);
    expect(tabs.active).toBe(1);
    const again = openTab(tabs, diff("y.ts", "a"));
    expect(paths(again)).toEqual(["x.ts", "z.ts", "y.ts@a"]);
    expect(again.active).toBe(2);
    // A thread's branch diff of the same path is a tab of its own.
    expect(paths(openTab(tabs, diff("x.ts", null, 3)))).toEqual(["x.ts", "z.ts", "3:x.ts", "y.ts"]);
  });

  it("steps the shown tab in place, and onto a tab that already has the view", () => {
    const tabs: ViewerTabs = { open: [diff("x.ts"), diff("y.ts")], active: 0 };
    expect(paths(replaceTab(tabs, diff("z.ts")))).toEqual(["z.ts", "y.ts"]);
    // With every file of an item open, `]` goes to the next tab and closes none.
    const onto = replaceTab(tabs, diff("y.ts", "a"));
    expect([paths(onto), onto.active]).toEqual([["x.ts", "y.ts@a"], 1]);
    expect(replaceTab(NO_TABS, diff("x.ts")).open).toHaveLength(1);
  });

  it("shows the tab after a closed one, or the one before at the end", () => {
    const tabs: ViewerTabs = { open: [diff("x.ts"), diff("y.ts"), diff("z.ts")], active: 1 };
    expect(shownTab(closeTab(tabs, 1))).toEqual(diff("z.ts"));
    expect(shownTab(closeTab({ ...tabs, active: 2 }, 2))).toEqual(diff("y.ts"));
    expect(shownTab(closeTab(tabs, 0))).toEqual(diff("y.ts"));
    expect(shownTab(closeTab({ open: [diff("x.ts")], active: 0 }, 0))).toBeNull();
    expect(shownTab(dropTabs(tabs, (s) => s.kind === "diff" && s.path !== "x.ts"))).toEqual(diff("x.ts"));
  });

  it("follows the user to the next item with all its diffs when the panel had more than one", () => {
    const tabs: ViewerTabs = { open: [diff("README.md"), ...itemDiffs(A)], active: 2 };
    const next = followItem(tabs, B, false);
    expect(paths(next)).toEqual(["README.md", "src/two.ts@b", "src/three.ts@b"]);
    expect(shownTab(next)).toEqual(diff("src/two.ts", "b"));
  });

  it("follows with the first diff and the first screenshot when the panel had one of each", () => {
    const tabs: ViewerTabs = { open: [shot("a", 1), diff("src/one.ts", "a")], active: 0 };
    const next = followItem(tabs, A, false);
    expect(next).toBe(tabs);
    const onB = followItem(tabs, B, false);
    expect(paths(onB)).toEqual(["src/two.ts@b"]);
    expect(onB.active).toBe(0);
    expect(paths(followItem({ open: [diff("src/two.ts", "b")], active: 0 }, A, false))).toEqual(["src/one.ts@a"]);
    expect(paths(followItem({ open: [shot("b")], active: 0 }, A, false))).toEqual(["shot 0@a"]);
  });

  it("keeps the line the user was sent to when the tab that follows them to the item is the same file", () => {
    // A link to line 271 of an item's file, taken while another item's file was open.
    const cited: ViewerState = { kind: "diff", path: "src/one.ts", item: A.id, thread: null, focusLine: 271, focusRequest: 9 };
    const sent = openTab({ open: [diff("src/two.ts", "b")], active: 0 }, cited);
    const next = followItem(sent, A, false);
    expect(paths(next)).toEqual(["src/one.ts@a"]);
    expect(shownTab(next)).toBe(cited);
    // The followed tab is the one shown when the cited one stands behind it, and it stays as it was.
    const behind = followItem({ ...sent, active: 0 }, A, false);
    expect([paths(behind), shownTab(behind)]).toEqual([["src/one.ts@a"], diff("src/one.ts", "a")]);
  });

  it("keeps a pinned tab over the same file listed again, shown or not", () => {
    const pinned: ViewerState = { kind: "diff", path: "src/one.ts", item: null, thread: null, pinned: true };
    const cited: ViewerState = { kind: "diff", path: "src/one.ts", item: A.id, thread: null, focusLine: 271, focusRequest: 9 };
    const first = readTabs({ open: [pinned, cited, diff("src/two.ts", "b")], active: 1 });
    expect([first.open.length, shownTab(first)]).toEqual([2, pinned]);
    const second = readTabs({ open: [cited, pinned], active: 0 });
    expect([second.open.length, shownTab(second)]).toEqual([1, pinned]);
  });

  it("shuts an item's own tabs on the overview and keeps a thread's branch and the sidebar's files", () => {
    const tabs: ViewerTabs = { open: [shot("a"), diff("src/one.ts", "a"), diff("src/one.ts", "a", 2), diff("README.md")], active: 1 };
    const over = followItem(tabs, null, true);
    expect(paths(over)).toEqual(["2:src/one.ts@a", "README.md"]);
    expect(over.active).toBe(1);
  });
});
