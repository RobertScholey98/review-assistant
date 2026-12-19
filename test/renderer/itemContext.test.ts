import { describe, expect, it } from "vitest";
import type { FileView, ItemId, ItemView, ReviewView } from "../../src/core/types";
import type { ContentsGroup } from "../../src/renderer/contents";
import { outlineNames } from "../../src/renderer/navigation/guideRows";
import { contextComments, contextFiles } from "../../src/renderer/navigation/itemDetails";
import { fileApproval } from "../../src/renderer/status";
import { buildTree, fileDecisionState } from "../../src/renderer/tree";
import { NO_TABS, openTab, shownTab } from "../../src/renderer/viewerTabs";

describe("current item context", () => {
  const review = {
    review: { settledAt: null }, git: { kind: "ok" },
    files: [
      { path: "new/index.ts", from: "old/index.ts", added: 5, removed: 1 },
      { path: "spec/index.ts", added: 2, removed: 2 },
      { path: "image.png", binary: true, added: 0, removed: 0 },
      { path: "unrelated.ts", added: 100, removed: 200 },
    ],
  } as unknown as ReviewView;
  const item = {
    content: {
      files: ["old/index.ts", "image.png", "shared.ts"],
      excerpts: [{ file: "new/index.ts" }, { file: "missing.ts" }],
      tests: [{ file: "spec/index.ts" }, { file: "spec/index.ts" }],
    },
    locations: { available: ["shared.ts"] },
  } as unknown as ItemView;

  it("counts a rename once, includes test-only files and disambiguates basenames", () => {
    const { files, total } = contextFiles(item, review);
    expect(files.map(file => file.label)).toEqual(["new/index.ts", "image.png", "shared.ts", "missing.ts", "spec/index.ts"]);
    expect(files[0]?.path).toBe("new/index.ts");
    expect(files[1]?.change?.binary).toBe(true);
    expect(files[2]).toMatchObject({ reason: null, change: undefined });
    expect(files[3]?.reason).toMatch(/unavailable/);
    expect(total).toEqual({ added: 7, removed: 3, binary: false });
  });

  it("does not offer comparisons on archived reviews or guess a total without Git", () => {
    const archived = { ...review, review: { ...review.review, settledAt: "2026-05-05" } };
    expect(contextFiles(item, archived).files.every(row => row.reason?.includes("Restore"))).toBe(true);
    const absent = { ...review, files: [], git: { kind: "unavailable" } } as unknown as ReviewView;
    expect(contextFiles(item, absent).total).toBeNull();
    expect(contextFiles(item, absent).files.every(row => !!row.reason)).toBe(true);
  });

  it("marks only partial and full code approvals, including saves and undo between snapshots", () => {
    const file: FileView = {
      path: "alerts.ts", fingerprint: "now", added: 2, removed: 2, from: null, binary: false, status: "modified",
      items: ["a" as ItemId, "b" as ItemId],
      coverage: { approved: false, changed: false, covered: 0, total: 2, selection: [], gaps: [], unmapped: false },
    };
    const mark = { kind: "file", path: file.path, fingerprint: "now" } as const;
    const icon = (value: number[] | "all") => fileApproval(fileDecisionState(file, { ...mark, value })).mark;
    expect(fileApproval(fileDecisionState(file)).mark).toBeUndefined();
    expect(icon([0])).toBe("partial");
    expect(icon("all")).toBe("approved");
    expect(icon([])).toBeUndefined();
    const tree = buildTree([file], id => id === "a" ? "approved" : "none");
    expect(fileApproval(tree.files[0]?.state).mark).toBeUndefined();
  });

  it("only shows a partial mark for a superseded decision when some blocks survive", () => {
    const file = review.files[0]!;
    const stale = fileDecisionState(file, { kind: "file", path: file.path, fingerprint: "older", value: "all" });
    expect(fileApproval(stale).mark).toBeUndefined();
    const coverage = { approved: false, changed: true, covered: 1, total: 2, selection: [1], gaps: [], unmapped: false };
    const retained = fileDecisionState({ ...file, coverage });
    expect(fileApproval(retained, coverage.covered).mark).toBe("partial");
  });

  it("keeps posted messages under the right question and excludes private requests and answers", () => {
    const anchor = { kind: "section", item: "one", section: "needs", quote: "Keep drafts?" };
    const messages = {
      id: "one", content: { open: ["Keep drafts?", "Archive old data?"] },
      chains: [
        { n: 1, anchor, entries: [{ kind: "ask", text: "Private" }, { kind: "reply", by: { kind: "ask" }, text: "Private answer" }] },
        { n: 2, anchor, entries: [{ kind: "request", text: "Keep them." }, { kind: "reply", text: "Done", by: { kind: "author" } }] },
        { n: 3, anchor: { kind: "item" }, entries: [{ kind: "comment", text: "Another point" }] },
      ],
    } as unknown as ItemView;
    expect(contextComments(messages)).toEqual([
      { by: "Review writer", text: "Keep drafts?" }, { by: "You", text: "Keep them." },
      { by: "Review writer", text: "Done" }, { by: "Review writer", text: "Archive old data?" },
      { by: "You", text: "Another point" },
    ]);
  });

  it("identifies full chapters by name without mislabelling mixed or partial groups", () => {
    const items = [{ chapter: 1 }, { chapter: 2 }, { chapter: 2 }];
    const review = { chapters: [{ n: 1, title: "Alerts" }, { n: 2, title: "Reports" }], items } as unknown as ReviewView;
    const path = (start: number, end: number) => ({ kind: "path", title: "Compare callers", items: items.slice(start, end) } as unknown as ContentsGroup);
    expect(outlineNames(review, [path(0, 1), path(1, 3)])).toEqual(["Alerts", "Reports"]);
    expect(outlineNames(review, [path(0, 2), path(2, 3)])).toEqual(["Compare callers", "Compare callers"]);
  });

  it("opens changes in a pinned tab without keeping its former citation or dropping the pin", () => {
    const file = { kind: "diff", path: "src/a.ts", item: null, thread: null } as const;
    const pinned = openTab(NO_TABS, { ...file, pinned: true, focusRequest: 1, focusLine: 33 });
    const tabs = openTab(pinned, { ...file, showChanges: true, focusRequest: 2 });
    expect(tabs.open).toHaveLength(1);
    expect(shownTab(tabs)).toMatchObject({ ...file, pinned: true, showChanges: true, focusRequest: 2, focusLine: undefined });
  });
});
