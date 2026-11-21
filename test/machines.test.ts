import { describe, expect, it } from "vitest";
import {
  approvalOf,
  followedPath,
  formatSettledMessage,
  formatThreadMessage,
  freshnessOf,
  isOpen,
  itemStatus,
  mergedIntoBase,
  nextUnreviewed,
  readingPath,
  tally,
  threadBranch,
  threadPhase,
  threadsToSettle,
  threadTitle,
  tighteningNeeded,
  walkOrder,
} from "../src/core/machines";
import type { Approval, BranchWork, GitState, ItemId, PathGroup, ReadingPath, ReviewId, Tally, ThreadId, ThreadN, ThreadPhase, ThreadView } from "../src/core/types";

describe("threadPhase", () => {
  const work = (state: BranchWork["state"]): BranchWork => ({ branch: "review/r_1/x-1", state, ahead: state === "ahead" ? 2 : 0, files: [] });

  it("reads a started thread as merged while the tip holds its branch, and as started whatever else git says or can't say", () => {
    expect(threadPhase("started", null, null)).toEqual({ kind: "started" });
    expect(threadPhase("started", null, work("empty"))).toEqual({ kind: "started" });
    expect(threadPhase("started", null, work("ahead"))).toEqual({ kind: "started" });
    expect(threadPhase("started", null, work("merged"))).toEqual({ kind: "merged" });
    expect(threadPhase("started", null, work("missing"))).toEqual({ kind: "started" });
  });

  it("reads a closed thread as closed whatever git says of its branch", () => {
    expect(threadPhase("closed", null, null)).toEqual({ kind: "closed" });
    expect(threadPhase("closed", null, work("empty"))).toEqual({ kind: "closed" });
    expect(threadPhase("closed", null, work("ahead"))).toEqual({ kind: "closed" });
    expect(threadPhase("closed", null, work("merged"))).toEqual({ kind: "closed" });
    expect(threadPhase("closed", null, work("missing"))).toEqual({ kind: "closed" });
  });

  it("reads a thread that is starting, or couldn't start, as that whatever git says of its branch", () => {
    expect(threadPhase("starting", null, null)).toEqual({ kind: "starting" });
    expect(threadPhase("starting", null, work("empty"))).toEqual({ kind: "starting" });
    expect(threadPhase("starting", null, work("ahead"))).toEqual({ kind: "starting" });
    expect(threadPhase("starting", null, work("merged"))).toEqual({ kind: "starting" });
    expect(threadPhase("starting", null, work("missing"))).toEqual({ kind: "starting" });
    expect(threadPhase("start_failed", "t3 is down", null)).toEqual({ kind: "start_failed", error: "t3 is down" });
    expect(threadPhase("start_failed", "t3 is down", work("empty"))).toEqual({ kind: "start_failed", error: "t3 is down" });
    expect(threadPhase("start_failed", "t3 is down", work("ahead"))).toEqual({ kind: "start_failed", error: "t3 is down" });
    expect(threadPhase("start_failed", "t3 is down", work("merged"))).toEqual({ kind: "start_failed", error: "t3 is down" });
    expect(threadPhase("start_failed", "t3 is down", work("missing"))).toEqual({ kind: "start_failed", error: "t3 is down" });
  });

  it("gives a failed start a reason when T3 gave none, and no error to a thread that isn't failed", () => {
    expect(threadPhase("start_failed", null, null)).toEqual({ kind: "start_failed", error: "T3 didn't start the thread." });
    expect(threadPhase("closed", "t3 is down", null)).toEqual({ kind: "closed" });
  });

  it("counts a thread as open while it is starting, started or couldn't start, and not once it is merged or closed", () => {
    expect(isOpen("starting")).toBe(true);
    expect(isOpen("start_failed")).toBe(true);
    expect(isOpen("started")).toBe(true);
    expect(isOpen("merged")).toBe(false);
    expect(isOpen("closed")).toBe(false);
  });
});

describe("an item's standing", () => {
  const approved: Approval = { state: "approved", at: "2026-01-01T00:00:00.000Z" };

  it("goes stale when the code's fingerprint moves, and never without both fingerprints", () => {
    expect(approvalOf(null, "a")).toEqual({ state: "none" });
    expect(approvalOf({ rev: "a", at: "t" }, "a")).toEqual({ state: "approved", at: "t" });
    expect(approvalOf({ rev: "a", at: "t" }, "b")).toEqual({ state: "stale", at: "t" });
    expect(approvalOf({ rev: null, at: "t" }, "b").state).toBe("approved");
    expect(approvalOf({ rev: "a", at: "t" }, null).state).toBe("approved");
  });

  it("says whether the words describe the tip, a pending branch, or neither", () => {
    expect(freshnessOf("a", "a", [])).toBe("current");
    expect(freshnessOf("a", "a", ["b"])).toBe("current");
    expect(freshnessOf("b", "a", ["b"])).toBe("pending");
    expect(freshnessOf("b", "a", ["c", "b"])).toBe("pending");
    expect(freshnessOf("b", "a", ["c"])).toBe("behind");
    expect(freshnessOf("b", "a", [])).toBe("behind");
    expect(freshnessOf(null, "a", [])).toBe("unknown");
    expect(freshnessOf("a", null, ["a"])).toBe("unknown");
  });

  it("ranks a failed start, then an open thread, then the verdict, then words behind the code", () => {
    const stale: Approval = { state: "stale", at: "t" };
    const none: Approval = { state: "none" };
    expect(itemStatus(approved, ["started", "start_failed"], "behind")).toBe("failed");
    expect(itemStatus(stale, ["starting"], "behind")).toBe("thread");
    expect(itemStatus(approved, ["started"], "current")).toBe("thread");
    expect(itemStatus(stale, [], "behind")).toBe("stale");
    expect(itemStatus(approved, [], "behind")).toBe("approved");
    expect(itemStatus(none, [], "behind")).toBe("behind");
    expect(itemStatus(none, [], "pending")).toBe("none");
    expect(itemStatus(none, [], "current")).toBe("none");
  });

  it("tallies each item once", () => {
    expect(
      tally([
        { approval: approved, threads: [1] },
        { approval: { state: "stale", at: "t" }, threads: [1] },
        { approval: { state: "none" }, threads: [1] },
        { approval: { state: "none" }, threads: [] },
      ]),
    ).toEqual({ total: 4, approved: 1, stale: 1, inThread: 1, none: 1 });
  });

  it("finds the next item with no verdict and no thread, wrapping round", () => {
    const items = [
      { id: "a" as ItemId, approval: { state: "none" } as Approval, threads: [] },
      { id: "b" as ItemId, approval: approved, threads: [] },
      { id: "c" as ItemId, approval: { state: "none" } as Approval, threads: [1] },
      { id: "d" as ItemId, approval: { state: "stale", at: "t" } as Approval, threads: [] },
    ];
    expect(nextUnreviewed(items, null)?.id).toBe("a");
    expect(nextUnreviewed(items, "a" as ItemId)?.id).toBe("d");
    expect(nextUnreviewed(items, "d" as ItemId)?.id).toBe("a");
    expect(nextUnreviewed([items[1]!], null)).toBeNull();
  });
});

describe("a review's reading order", () => {
  const ids = (...names: string[]) => names as ItemId[];
  const stored: PathGroup[] = [
    { why: "Back keeps your place", items: ids("back", "gone", "scroll") },
    { why: "Removed with its item", items: ids("gone") },
    { why: "Failed saves", items: ids("banner") },
  ];

  it("keeps the groups whose items the review still has, and lists the rest in the review's own order", () => {
    expect(readingPath(stored, ids("tokens", "back", "scroll", "banner", "late"))).toEqual({
      groups: [
        { why: "Back keeps your place", items: ["back", "scroll"] },
        { why: "Failed saves", items: ["banner"] },
      ],
      unplaced: ["tokens", "late"],
    });
  });

  it("is null for a review with none stored, and for one whose every group has emptied", () => {
    expect(readingPath(null, ids("back"))).toBeNull();
    expect(readingPath(stored, ids("tokens"))).toBeNull();
    expect(readingPath(stored, [])).toBeNull();
    expect(readingPath([], ids("tokens"))).toBeNull();
  });

  const items = ids("tokens", "back", "scroll", "banner").map((id) => ({ id }));
  const path: ReadingPath = {
    groups: [
      { why: "Failed saves", items: ids("banner") },
      { why: "Back keeps your place", items: ids("scroll", "back") },
    ],
    unplaced: ids("tokens"),
  };

  it("walks the groups' items in turn, then the unplaced ones, when In order is on", () => {
    expect(walkOrder(items, path, true).map((i) => i.id)).toEqual(["banner", "scroll", "back", "tokens"]);
  });

  it("walks the review's own order when In order is off or there is no reading order", () => {
    expect(walkOrder(items, path, false).map((i) => i.id)).toEqual(["tokens", "back", "scroll", "banner"]);
    expect(walkOrder(items, null, true).map((i) => i.id)).toEqual(["tokens", "back", "scroll", "banner"]);
    expect(followedPath(path, false)).toBeNull();
    expect(followedPath(null, true)).toBeNull();
    expect(followedPath(path, true)).toBe(path);
  });

  it("finds the next unreviewed item along the walk", () => {
    const none: Approval = { state: "none" };
    const listed = ids("tokens", "back", "scroll", "banner").map((id) => ({ id, approval: none, threads: [] }));
    expect(nextUnreviewed(walkOrder(listed, path, true), "banner" as ItemId)?.id).toBe("scroll");
    expect(nextUnreviewed(walkOrder(listed, path, false), "banner" as ItemId)?.id).toBe("tokens");
  });

  it("says what a thread to tighten the review would fix, or null when nothing is wrong", () => {
    expect(tighteningNeeded(38, false)).toBe("38 items need tightening, and there is no reading order");
    expect(tighteningNeeded(38, true)).toBe("38 items need tightening");
    expect(tighteningNeeded(1, true)).toBe("1 item needs tightening");
    expect(tighteningNeeded(1, false)).toBe("1 item needs tightening, and there is no reading order");
    expect(tighteningNeeded(0, false)).toBe("This review has no reading order");
    expect(tighteningNeeded(0, true)).toBeNull();
  });
});

describe("a settled review", () => {
  it("tells a thread so in one message that opens with the marker and names no review command", () => {
    expect(formatSettledMessage({ review: "r_8f2k3a" as ReviewId, thread: 4 as ThreadN })).toBe(
      "[review] review r_8f2k3a · thread 4 · settled\nRob settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.",
    );
  });

  describe("is suggested", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const held: GitState = { kind: "ok", baseSha: B, tipSha: A, mergeBase: A };
    const items = (fields: Partial<Tally>): Tally => ({ total: 2, approved: 0, stale: 0, inThread: 0, none: 0, ...fields });

    it("when the base holds the tip's commits and every item is approved", () => {
      expect(mergedIntoBase(false, held, items({ approved: 2 }))).toBe(true);
      expect(mergedIntoBase(false, { kind: "ok", baseSha: A, tipSha: A, mergeBase: A }, items({ total: 1, approved: 1 }))).toBe(true);
    });

    it("not for a review that is settled already", () => {
      expect(mergedIntoBase(true, held, items({ approved: 2 }))).toBe(false);
    });

    it("not while git can't read the branches", () => {
      expect(mergedIntoBase(false, { kind: "unavailable", reason: "fatal: bad revision 'feature'" }, items({ approved: 2 }))).toBe(false);
    });

    it("not while the tip has a commit the base lacks", () => {
      expect(mergedIntoBase(false, { kind: "ok", baseSha: B, tipSha: A, mergeBase: "c".repeat(40) }, items({ approved: 2 }))).toBe(false);
    });

    it("not for a review with no items", () => {
      expect(mergedIntoBase(false, held, items({ total: 0 }))).toBe(false);
    });

    it("not while an item is unreviewed, in a thread, or approved before its code changed", () => {
      expect(mergedIntoBase(false, held, items({ approved: 1, none: 1 }))).toBe(false);
      expect(mergedIntoBase(false, held, items({ approved: 1, inThread: 1 }))).toBe(false);
      expect(mergedIntoBase(false, held, items({ approved: 1, stale: 1 }))).toBe(false);
    });
  });

  it("counts, for the question before it, the threads it closes, their unmerged branches, the branches git gave no reading for, and the threads T3 is told", () => {
    const work = (state: BranchWork["state"]): BranchWork => ({ branch: "review/r_8f2k3a/x-1", state, ahead: state === "ahead" ? 2 : 0, files: [] });
    const thread = (n: number, phase: ThreadPhase, fields: Partial<ThreadView> = {}): ThreadView => ({
      n: n as ThreadN,
      scope: { kind: "review", purpose: "general" },
      thread: `5a000000-0000-4000-8000-00000000000${n}` as ThreadId,
      title: `Thread ${n}`,
      link: null,
      mode: "worktree",
      branch: "review/r_8f2k3a/x-1",
      phase,
      work: null,
      ...fields,
    });
    expect(threadsToSettle([])).toEqual({ open: 0, unmerged: 0, unchecked: 0, told: 0 });
    expect(
      threadsToSettle([
        thread(1, { kind: "started" }, { work: work("ahead") }),
        thread(2, { kind: "started" }, { work: work("empty") }),
        thread(3, { kind: "started" }, { mode: "tip", branch: "feature" }),
        thread(4, { kind: "starting" }, { thread: null }),
        thread(5, { kind: "start_failed", error: "t3 is down" }, { thread: null }),
        thread(6, { kind: "merged" }, { work: work("merged") }),
        thread(7, { kind: "closed" }, { work: work("ahead") }),
      ]),
    ).toEqual({ open: 5, unmerged: 1, unchecked: 0, told: 4 });

    // One thread at a time, with a branch ahead of the tip, a branch the tip holds, and a branch git gave no reading for.
    expect(threadsToSettle([thread(1, { kind: "started" }, { work: work("ahead") })])).toEqual({ open: 1, unmerged: 1, unchecked: 0, told: 1 });
    expect(threadsToSettle([thread(1, { kind: "merged" }, { work: work("merged") })])).toEqual({ open: 0, unmerged: 0, unchecked: 0, told: 1 });
    expect(threadsToSettle([thread(1, { kind: "started" })])).toEqual({ open: 1, unmerged: 0, unchecked: 1, told: 1 });
    // A closed thread's branch is nothing a settle closes, whether or not git read it.
    expect(threadsToSettle([thread(1, { kind: "closed" })])).toEqual({ open: 0, unmerged: 0, unchecked: 0, told: 0 });
  });
});

describe("a thread's first message", () => {
  const review = "r_8f2k3a" as ReviewId;
  const n = 4 as ThreadN;

  it("opens with a marker that names the review, the thread and the item", () => {
    const text = formatThreadMessage({ review, thread: n, scope: { kind: "item", item: "search-back-position" as ItemId }, message: "  Keep the filter.  ", cli: null, home: null });
    expect(text).toBe("[review] review r_8f2k3a · thread 4 · item search-back-position\nKeep the filter.\n\nHandle with the use-review skill: run `review context r_8f2k3a`.");
  });

  it("names the CLI's path and the home only when told them", () => {
    const text = formatThreadMessage({ review, thread: n, scope: { kind: "review", purpose: "generate" }, message: "", cli: "C:\\app\\bin\\review.mjs", home: "C:\\tmp\\home" });
    expect(text.split("\n")).toEqual([
      "[review] review r_8f2k3a · thread 4 · generate",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
      'If `review` is not on your PATH, run it as `node "C:\\app\\bin\\review.mjs"`.',
      "Set REVIEW_HOME=C:\\tmp\\home on every review command.",
    ]);
    expect(formatThreadMessage({ review, thread: n, scope: { kind: "review", purpose: "general" }, message: "x", cli: null, home: null })).toContain("· review\n");
    expect(formatThreadMessage({ review, thread: n, scope: { kind: "review", purpose: "tighten" }, message: "x", cli: null, home: null }).split("\n")[0]).toBe("[review] review r_8f2k3a · thread 4 · tighten");
  });

  it("names a worktree's branch by review, scope and thread, and titles the thread", () => {
    expect(threadBranch(review, { kind: "item", item: "basket-card" as ItemId }, n)).toBe("review/r_8f2k3a/basket-card-4");
    expect(threadBranch(review, { kind: "review", purpose: "cover" }, n)).toBe("review/r_8f2k3a/cover-4");
    expect(threadTitle({ kind: "item", item: "basket-card" as ItemId }, "Cards own their heading", "Storefront")).toBe("Cards own their heading");
    expect(threadTitle({ kind: "review", purpose: "generate" }, null, "Storefront")).toBe("Write the review: Storefront");
    expect(threadTitle({ kind: "review", purpose: "cover" }, null, "Storefront")).toBe("Cover new changes: Storefront");
    expect(threadTitle({ kind: "review", purpose: "tighten" }, null, "Storefront")).toBe("Tighten the review: Storefront");
    expect(threadTitle({ kind: "review", purpose: "general" }, null, "Storefront")).toBe("Review: Storefront");
    expect(threadBranch(review, { kind: "review", purpose: "tighten" }, n)).toBe("review/r_8f2k3a/tighten-4");
    expect(threadTitle({ kind: "item", item: "x" as ItemId }, "y".repeat(200), "Storefront")).toHaveLength(80);
  });

  it("takes the backticks off an item's title before it cuts it", () => {
    const scope = { kind: "item", item: "basket-card" as ItemId } as const;
    expect(threadTitle(scope, "`Card` owns its `header`", "Storefront")).toBe("Card owns its header");
    // With the backticks left on, the cut at 80 would land inside the pair and leave one behind.
    expect(threadTitle(scope, "Going back from a product page returns the shopper to the row that `restorePlace()` remembered", "Storefront")).toBe(
      "Going back from a product page returns the shopper to the row that restorePlace…",
    );
  });
});
