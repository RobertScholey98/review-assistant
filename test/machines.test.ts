import { describe, expect, it } from "vitest";
import {
  approvalOf,
  ASK_WRITES_NO_ITEM,
  CALLS,
  commentedItems,
  DISCUSS_WRITES_NOTHING,
  DIVE_WRITES_NO_ITEM,
  askDelivery,
  askRevival,
  asksOwed,
  askStatus,
  askTitle,
  asksAbout,
  chainReply,
  chainRound,
  chainState,
  DISCUSS_QUOTE_MAX,
  discussRules,
  discussTitle,
  disposableThread,
  formatDiscussMessage,
  readInText,
  formatRoundMessage,
  authorRun,
  choreOwed,
  commitStamp,
  contextTurn,
  NOTHING_WAITING,
  QUIET_POLLS,
  ITEM_PULLS,
  latestOfKind,
  readsNoCode,
  behindTurn,
  syncLeft,
  syncWork,
  tightenAsk,
  uncoveredFiles,
  roundAtRest,
  roundRetries,
  roundStatus,
  roundWords,
  unanswered,
  diveActions,
  diveBucket,
  divePhase,
  diveSpotText,
  diveTail,
  diveThread,
  diveTitle,
  followedPath,
  formatDiveMessage,
  formatDiveReply,
  formatAskMessage,
  formatAskSettledMessage,
  formatDroppedMessage,
  formatSettledMessage,
  formatThreadMessage,
  freshnessOf,
  isDiveOpen,
  isOpen,
  itemStatus,
  mergedIntoBase,
  nextUnreviewed,
  openQuestion,
  readingPath,
  runState,
  sectionText,
  snippetInFile,
  tally,
  threadBranch,
  threadPhase,
  threadsToSettle,
  threadTitle,
  tighteningNeeded,
  touchedItems,
  unaskedWorktree,
  unreviewed,
  UNASKED_CLASS,
  reviewThreadKind,
  waitsOnUser,
  walkOrder,
  type CallRule,
  type RoundFacts,
  type TurnAt,
} from "../src/core/machines";
import { readingOf, sinceOf, T3Watch, type Since, type Watched, type WatchHost } from "../src/core/watch";
import { parseSectionId, sectionHeading } from "../src/core/types";
import type {
  AgentRounds,
  Approval,
  AskStatus,
  BranchWork,
  ChainEntry,
  ChainFacts,
  ChainN,
  ChapterN,
  Delivery,
  DiveFacts,
  DiveN,
  DivePhase,
  DiveQuestion,
  DiveTurn,
  GitState,
  ItemContent,
  ItemId,
  PathGroup,
  ReadingPath,
  ReviewId,
  RoundKind,
  RoundN,
  ShownThread,
  StatusResult,
  RoundStatus,
  T3Reading,
  Tally,
  ThreadId,
  ThreadN,
  ThreadPhase,
  ThreadPurpose,
  ThreadStatus,
  ThreadView,
  TrailedCommit,
} from "../src/core/types";

describe("unaskedWorktree", () => {
  const WORKTREE = "/home/user/.t3/worktrees/repo/t3-1";
  const rows: readonly (readonly [ShownThread, string | null, ShownThread | null])[] = [
    ["ask", WORKTREE, "ask"],
    ["disposable", WORKTREE, "disposable"],
    ["dive", WORKTREE, "dive"],
    ["author", WORKTREE, "author"],
    ["tip", WORKTREE, "tip"],
    ["worktree", WORKTREE, null],
    ["attached", WORKTREE, null],
    ["ask", null, null],
    ["disposable", null, null],
    ["dive", null, null],
    ["author", null, null],
    ["tip", null, null],
    ["worktree", null, null],
    ["attached", null, null],
    ["dive", "", null],
    ["tip", "  ", null],
  ];

  it.each(rows)("reads a %s thread with the worktree %j as %j", (thread, worktreePath, expected) => {
    expect(unaskedWorktree(thread, { worktreePath })).toBe(expected);
  });

  it("puts the threads that only talk in one class, and those that work on the tip in the other", () => {
    expect(UNASKED_CLASS).toEqual({ ask: "talk", disposable: "talk", dive: "talk", author: "tip", tip: "tip" });
  });
});

describe("reviewThreadKind", () => {
  type Row = Parameters<typeof reviewThreadKind>[0];
  const rows: readonly (readonly [string, Row, ShownThread])[] = [
    ["an attached author", { message: null, mode: "tip", branch: null, purpose: "generate" }, "attached"],
    ["an attached thread in a worktree", { message: null, mode: "worktree", branch: "review/r_1/x-1", purpose: "generate" }, "attached"],
    ["an item thread in a worktree", { message: "Make b 42.", mode: "worktree", branch: "review/r_1/x-1", purpose: null }, "worktree"],
    ["an item thread on the tip", { message: "Make b 42.", mode: "tip", branch: null, purpose: null }, "tip"],
    ["a thread that writes the review, on the tip", { message: "", mode: "tip", branch: null, purpose: "generate" }, "tip"],
    ["a worktree thread with no branch, so started with no worktree", { message: "", mode: "worktree", branch: null, purpose: "cover" }, "tip"],
    ["the author a round started", { message: "", mode: "tip", branch: null, purpose: "rounds" }, "author"],
  ];

  it.each(rows)("reads %s", (_, row, expected) => {
    expect(reviewThreadKind(row)).toBe(expected);
  });
});

describe("threadPhase", () => {
  const work = (state: BranchWork["state"]): BranchWork => ({ branch: "review/r_1/x-1", state, head: state === "missing" ? null : "a".repeat(40), ahead: state === "ahead" ? 2 : 0, files: [] });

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

  describe("an item's status", () => {
    const stale: Approval = { state: "stale", at: "t" };
    const none: Approval = { state: "none" };
    it.each([
      ["a failed start outranks everything", approved, ["started", "start_failed"], "behind", true, "failed"],
      ["an open thread outranks a stale verdict", stale, ["starting"], "behind", true, "thread"],
      ["an open thread outranks an approval", approved, ["started"], "current", false, "thread"],
      ["a stale verdict outranks words behind the code", stale, [], "behind", true, "stale"],
      ["an approval outranks words behind the code and a chain", approved, [], "behind", true, "approved"],
      ["words behind the code outrank a chain", none, [], "behind", true, "behind"],
      ["a chain the user hasn't approved", none, [], "current", true, "commented"],
      ["a chain the user hasn't approved, on words pending on a branch", none, [], "pending", true, "commented"],
      ["nothing on words pending on a branch", none, [], "pending", false, "none"],
      ["nothing at all", none, [], "current", false, "none"],
    ] as const)("%s", (_case, approval, threads, freshness, commented, want) => {
      expect(itemStatus(approval, threads, freshness, commented)).toBe(want);
    });
  });

  describe("the items commented on", () => {
    const a = "a" as ItemId;
    const b = "b" as ItemId;
    it.each([
      ["no chain", [], []],
      ["a chain the user hasn't approved", [{ item: a, gone: false, approved: false }], [a]],
      ["an approved chain", [{ item: a, gone: false, approved: true }], []],
      ["one approved chain beside one that isn't", [{ item: a, gone: false, approved: true }, { item: a, gone: false, approved: false }], [a]],
      ["a removed item's chain", [{ item: a, gone: true, approved: false }], []],
      ["chains on two items", [{ item: b, gone: false, approved: false }, { item: a, gone: false, approved: false }], [b, a]],
    ] as const)("with %s", (_case, chains, want) => {
      expect([...commentedItems(chains)]).toEqual(want);
    });
  });

  it("tallies each item once, by its verdict, then an open thread, then a chain it waits on the user to approve", () => {
    const none: Approval = { state: "none" };
    const stale: Approval = { state: "stale", at: "t" };
    expect(
      tally([
        { approval: approved, threads: [1], commented: true },
        { approval: stale, threads: [1], commented: true },
        { approval: none, threads: [1], commented: true },
        { approval: none, threads: [], commented: true },
        { approval: none, threads: [], commented: false },
        { approval: none, threads: [], commented: true },
      ]),
    ).toEqual({ total: 6, approved: 1, stale: 1, inThread: 1, commented: 2, none: 1 });
  });

  describe("an unreviewed item", () => {
    const none: Approval = { state: "none" };
    const stale: Approval = { state: "stale", at: "t" };
    it.each([
      ["with no verdict, no thread and no chain", none, [], false, true],
      ["approved", approved, [], false, false],
      ["approved, with a chain waiting on the user", approved, [], true, false],
      ["whose approval went stale", stale, [], false, true],
      ["whose approval went stale, with a chain the user hasn't approved", stale, [], true, false],
      ["in a thread", none, [1], false, false],
      ["with a chain the user hasn't approved", none, [], true, false],
    ] as const)("is an item %s", (_case, approval, threads, commented, want) => {
      expect(unreviewed({ approval, threads, commented })).toBe(want);
    });
  });

  it("finds the next unreviewed item, wrapping round, past one with a chain the user hasn't approved", () => {
    const items = [
      { id: "a" as ItemId, approval: { state: "none" } as Approval, threads: [], commented: false },
      { id: "b" as ItemId, approval: approved, threads: [], commented: false },
      { id: "c" as ItemId, approval: { state: "none" } as Approval, threads: [1], commented: false },
      { id: "r" as ItemId, approval: { state: "none" } as Approval, threads: [], commented: true },
      { id: "d" as ItemId, approval: { state: "stale", at: "t" } as Approval, threads: [], commented: false },
    ];
    expect(nextUnreviewed(items, null)?.id).toBe("a");
    expect(nextUnreviewed(items, "a" as ItemId)?.id).toBe("d");
    expect(nextUnreviewed(items, "c" as ItemId)?.id).toBe("d");
    expect(nextUnreviewed(items, "d" as ItemId)?.id).toBe("a");
    expect(nextUnreviewed([items[1]!, items[3]!], null)).toBeNull();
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
    const listed = ids("tokens", "back", "scroll", "banner").map((id) => ({ id, approval: none, threads: [], commented: false }));
    expect(nextUnreviewed(walkOrder(listed, path, true), "banner" as ItemId)?.id).toBe("scroll");
    expect(nextUnreviewed(walkOrder(listed, path, false), "banner" as ItemId)?.id).toBe("tokens");
  });

  it("says what a thread to tighten the review would fix, or null when nothing is wrong", () => {
    expect(tighteningNeeded(38, false, "ok")).toBe("38 items need tightening, and there is no reading order");
    expect(tighteningNeeded(38, true, "ok")).toBe("38 items need tightening");
    expect(tighteningNeeded(1, true, "ok")).toBe("1 item needs tightening");
    expect(tighteningNeeded(1, false, "ok")).toBe("1 item needs tightening, and there is no reading order");
    expect(tighteningNeeded(0, false, "ok")).toBe("This review has no reading order");
    expect(tighteningNeeded(0, true, "ok")).toBeNull();
  });

  it("names the PR description beside the reading order, missing or drawing a warning", () => {
    expect(tighteningNeeded(0, true, "missing")).toBe("This review has no PR description");
    expect(tighteningNeeded(0, false, "missing")).toBe("This review has no reading order or PR description");
    expect(tighteningNeeded(2, true, "missing")).toBe("2 items need tightening, and there is no PR description");
    expect(tighteningNeeded(1, false, "missing")).toBe("1 item needs tightening, and there is no reading order or PR description");
    expect(tighteningNeeded(0, true, "warned")).toBe("The PR description needs tightening");
    expect(tighteningNeeded(1, true, "warned")).toBe("1 item and the PR description need tightening");
    expect(tighteningNeeded(3, false, "warned")).toBe("3 items and the PR description need tightening, and there is no reading order");
  });
});

describe("a settled review", () => {
  it("tells a thread so in one message that opens with the marker and names no review command", () => {
    expect(formatSettledMessage({ review: "r_8f2k3a" as ReviewId, thread: 4 as ThreadN })).toBe(
      "[review] review r_8f2k3a · thread 4 · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.",
    );
  });

  describe("is suggested", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const held: GitState = { kind: "ok", baseSha: B, tipSha: A, mergeBase: A };
    const items = (fields: Partial<Tally>): Tally => ({ total: 2, approved: 0, stale: 0, inThread: 0, commented: 0, none: 0, ...fields });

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
    const work = (state: BranchWork["state"]): BranchWork => ({ branch: "review/r_8f2k3a/x-1", state, head: state === "missing" ? null : "a".repeat(40), ahead: state === "ahead" ? 2 : 0, files: [] });
    const thread = (n: number, phase: ThreadPhase, fields: Partial<ThreadView> = {}): ThreadView => ({
      n: n as ThreadN,
      scope: { kind: "review", purpose: "general" },
      thread: `5a000000-0000-4000-8000-00000000000${n}` as ThreadId,
      title: `Thread ${n}`,
      link: null,
      mode: "worktree",
      branch: "review/r_8f2k3a/x-1",
      settles: false,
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

describe("a dive's phase", () => {
  const thread = "5a000000-0000-4000-8000-000000000001" as ThreadId;
  const AT = "2026-01-01T00:00:00.000Z";
  const T3_ERROR = "t3 did not answer within 15 s";
  /** A reading of a thread whose run is active, with `fields` in place of its own. */
  const read = (fields: Partial<ThreadStatus> = {}, idlePolls = 0): T3Reading => ({ kind: "ok", status: { status: "running", activeRunId: "run:1", latestRunId: "run:1", pending: 0, link: null, worktreePath: null, ...fields }, idlePolls, ranSince: true });
  /** A reading of a thread with no run, which the poller's interval has now seen `idlePolls` times in a row. */
  const idle = (idlePolls: number, word = "completed"): T3Reading => read({ status: word, activeRunId: null }, idlePolls);
  const GONE: T3Reading = { kind: "gone" };
  const UNREACHABLE: T3Reading = { kind: "unreachable" };
  const SENT: Delivery = { state: "sent", at: AT };
  const WAITING: Delivery = { state: "waiting" };
  const FAILED: Delivery = { state: "failed", error: T3_ERROR };
  const question = (seq: number, number = 1): DiveTurn => ({ kind: "question", seq, number, text: "Which part?", options: ["Where it is lost", "What is sent"] });
  const words = (seq: number, delivery: Delivery, replyTo: number | null = null): DiveTurn => ({ kind: "words", seq, text: "Only the first.", replyTo, delivery });
  const retry = (seq: number, delivery: Delivery): DiveTurn => ({ kind: "retry", seq, delivery });
  const talking = (...turns: DiveTurn[]): DiveFacts => ({ kind: "talking", thread, turns });
  const asking = (seq: number, number = 1): DiveQuestion => ({ seq, number, text: "Which part?", options: ["Where it is lost", "What is sent"] });
  const LANDED: DiveFacts = { kind: "landed", thread, content: { topic: "No-reason failures", answer: "It falls back.", detail: null, snippets: [] }, files: ["src/app.ts"], rev: "0123456789abcdef0123", at: AT, removedAt: null, goneAt: null };
  const DROPPED: DiveFacts = { kind: "dropped", at: AT, thread: null };
  /** A log whose tail T3 has taken, with no question open: the agent owes the next move. */
  const QUIET = talking(question(1), words(2, SENT, 1));

  it("reads each row of the truth table, the first row that matches winning", () => {
    const rows: [number, DiveFacts, T3Reading | null, DivePhase][] = [
      [1, LANDED, GONE, { kind: "landed" }],
      [2, DROPPED, GONE, { kind: "dropped" }],
      [3, { kind: "unstarted", error: null, turns: [words(1, WAITING)] }, GONE, { kind: "starting" }],
      [4, { kind: "unstarted", error: "T3 has no project for shop.", turns: [] }, GONE, { kind: "start_failed", error: "T3 has no project for shop." }],
      [5, talking(words(1, FAILED)), GONE, { kind: "lost" }],
      [6, talking(words(1, FAILED), words(2, WAITING)), UNREACHABLE, { kind: "unsent", error: T3_ERROR }],
      [7, talking(words(1, WAITING)), UNREACHABLE, { kind: "working", step: "unreachable" }],
      [8, talking(words(1, WAITING)), idle(5), { kind: "working", step: "sending" }],
      [9, talking(question(1)), null, { kind: "asked", question: asking(1), busy: false }],
      [10, QUIET, null, { kind: "working", step: "unread" }],
      [11, QUIET, UNREACHABLE, { kind: "working", step: "unreachable" }],
      [12, QUIET, read({ status: "preparing", pending: 1 }), { kind: "blocked" }],
      [13, QUIET, read({ status: "preparing" }), { kind: "working", step: "preparing" }],
      [14, QUIET, read(), { kind: "working", step: "running" }],
      [15, QUIET, idle(1, "failed"), { kind: "working", step: "between" }],
      [16, QUIET, idle(2, "failed"), { kind: "run_failed" }],
      [17, QUIET, idle(2), { kind: "stopped" }],
    ];
    for (const [row, facts, t3, phase] of rows) expect(divePhase(facts, t3), `row ${row}`).toEqual(phase);
  });

  it("reads a thread with no turn at all as it reads one whose turns are all sent", () => {
    expect(divePhase(talking(), null)).toEqual({ kind: "working", step: "unread" });
    expect(divePhase(talking(), read({ status: "preparing" }))).toEqual({ kind: "working", step: "preparing" });
    expect(divePhase(talking(), idle(1))).toEqual({ kind: "working", step: "between" });
    expect(divePhase(talking(), idle(2))).toEqual({ kind: "stopped" });
    expect(divePhase(talking(words(1, SENT), retry(2, SENT)), idle(3, "failed"))).toEqual({ kind: "run_failed" });
  });

  it("says a question is busy only while a reading answered and was not idle", () => {
    const facts = talking(words(1, SENT), question(2));
    expect(divePhase(facts, read())).toEqual({ kind: "asked", question: asking(2), busy: true });
    expect(divePhase(facts, read({ status: "preparing" }))).toEqual({ kind: "asked", question: asking(2), busy: true });
    // A request of the agent's own doesn't hide its question.
    expect(divePhase(facts, read({ pending: 2 }))).toEqual({ kind: "asked", question: asking(2), busy: true });
    expect(divePhase(facts, idle(0))).toEqual({ kind: "asked", question: asking(2), busy: false });
    expect(divePhase(facts, idle(9, "failed"))).toEqual({ kind: "asked", question: asking(2), busy: false });
    expect(divePhase(facts, UNREACHABLE)).toEqual({ kind: "asked", question: asking(2), busy: false });
    expect(divePhase(facts, GONE)).toEqual({ kind: "lost" });
  });

  it("keeps words T3 has not taken in front of a question the agent asked after them", () => {
    // Row 6: the words failed, then the agent asked.
    expect(divePhase(talking(words(1, FAILED), question(2)), read())).toEqual({ kind: "unsent", error: T3_ERROR });
    // Row 8: the words are on their way, then the agent asked.
    expect(divePhase(talking(words(1, WAITING), question(2)), read())).toEqual({ kind: "working", step: "sending" });
    expect(divePhase(talking(words(1, WAITING), question(2)), UNREACHABLE)).toEqual({ kind: "working", step: "unreachable" });
    // Row 9: once T3 has the words, the question that came after them is the open one.
    expect(divePhase(talking(words(1, SENT), question(2)), read())).toEqual({ kind: "asked", question: asking(2), busy: true });
  });

  it("names the first turn that failed, whatever waits or failed behind it", () => {
    const first: Delivery = { state: "failed", error: "Thread 5a000000-0000-4000-8000-000000000001 was not found." };
    expect(divePhase(talking(words(1, SENT), words(2, first), words(3, FAILED), words(4, WAITING)), null)).toEqual({ kind: "unsent", error: "Thread 5a000000-0000-4000-8000-000000000001 was not found." });
    expect(divePhase(talking(question(1), retry(2, FAILED)), idle(4))).toEqual({ kind: "unsent", error: T3_ERROR });
  });

  it("gives a log's tail: what follows the last question, and what T3 has not taken before it", () => {
    // No question: every turn.
    expect(diveTail([words(1, SENT), words(2, WAITING)])).toEqual([words(1, SENT), words(2, WAITING)]);
    expect(diveTail([])).toEqual([]);
    // Sent words before a question that is the last turn: nothing.
    expect(diveTail([words(1, SENT), question(2)])).toEqual([]);
    // Failed words before a question: those words.
    expect(diveTail([words(1, FAILED), words(2, SENT), question(3)])).toEqual([words(1, FAILED)]);
    expect(diveTail([retry(1, WAITING), question(2)])).toEqual([retry(1, WAITING)]);
    // An earlier question is never in it, and the turns after the last one always are.
    expect(diveTail([question(1), words(2, SENT, 1), question(3, 2), words(4, SENT, 3)])).toEqual([words(4, SENT, 3)]);
  });

  it("opens the last question only while the tail is empty", () => {
    expect(openQuestion([question(1), words(2, SENT, 1), question(3, 2)])).toEqual(asking(3, 2));
    expect(openQuestion([question(1), words(2, SENT, 1)])).toBeNull();
    expect(openQuestion([words(1, FAILED), question(2)])).toBeNull();
    expect(openQuestion([])).toBeNull();
  });

  it("reads T3's word for a run first, and the active run for a word it doesn't know", () => {
    const of = (status: string, activeRunId: string | null) => runState({ status, activeRunId, latestRunId: "run:1", pending: 0, link: null, worktreePath: null });
    expect(of("preparing", "run:1")).toBe("preparing");
    expect(of("starting", null)).toBe("preparing");
    expect(of("running", "run:1")).toBe("running");
    expect(of("running", null)).toBe("running");
    expect(of("waiting", "run:1")).toBe("running");
    expect(of("waiting", null)).toBe("running");
    expect(runState({ status: "completed", activeRunId: null, latestRunId: "run:1", pending: 0, link: null,
      worktreePath: null, background: 1 })).toBe("running");
    expect(of("completed", null)).toBe("idle");
    expect(of("failed", null)).toBe("idle");
    expect(of("compacting", "run:1")).toBe("running");
    expect(of("compacting", null)).toBe("idle");
  });

  it("says what each phase offers, whose move it waits on, and whether the poller may leave it alone", () => {
    const TALKS = { answer: true, retry: false, discard: true };
    const TALKS_AND_RETRIES = { answer: true, retry: true, discard: true };
    const NO_THREAD = { answer: false, retry: true, discard: true };
    const OVER = { answer: false, retry: false, discard: false };
    const rows: [DivePhase, { answer: boolean; retry: boolean; discard: boolean }, "wait" | "you" | "trouble" | "done", boolean][] = [
      [{ kind: "starting" }, TALKS, "wait", false],
      [{ kind: "start_failed", error: T3_ERROR }, NO_THREAD, "trouble", false],
      [{ kind: "working", step: "sending" }, TALKS, "wait", false],
      [{ kind: "working", step: "unread" }, TALKS, "wait", false],
      [{ kind: "working", step: "unreachable" }, TALKS, "wait", false],
      [{ kind: "working", step: "preparing" }, TALKS, "wait", false],
      [{ kind: "working", step: "running" }, TALKS, "wait", false],
      [{ kind: "working", step: "between" }, TALKS, "wait", false],
      [{ kind: "asked", question: asking(1), busy: false }, TALKS, "you", true],
      [{ kind: "asked", question: asking(1), busy: true }, TALKS, "you", false],
      [{ kind: "blocked" }, TALKS, "trouble", false],
      [{ kind: "unsent", error: T3_ERROR }, TALKS_AND_RETRIES, "trouble", true],
      [{ kind: "run_failed" }, TALKS_AND_RETRIES, "trouble", true],
      [{ kind: "stopped" }, TALKS_AND_RETRIES, "trouble", true],
      [{ kind: "lost" }, NO_THREAD, "trouble", true],
      [{ kind: "landed" }, OVER, "done", false],
      [{ kind: "dropped" }, OVER, "done", false],
    ];
    for (const [phase, actions, bucket, waits] of rows) {
      const name = JSON.stringify(phase);
      expect(diveActions(phase), name).toEqual(actions);
      expect(diveBucket(phase), name).toBe(bucket);
      expect(waitsOnUser(phase), name).toBe(waits);
      expect(isDiveOpen(phase), name).toBe(bucket !== "done");
    }
  });

  it("never reads stalled in the moments after the user answers an idle thread", () => {
    const answering = talking(question(1), words(2, WAITING, 1));
    const answered = talking(question(1), words(2, SENT, 1));
    // The reading from before their answer says the thread has long been idle. It is dropped when the send succeeds.
    expect(divePhase(answering, idle(7))).toEqual({ kind: "working", step: "sending" });
    expect(divePhase(answered, null)).toEqual({ kind: "working", step: "unread" });
    expect(divePhase(answered, read())).toEqual({ kind: "working", step: "running" });
    // The run's last moments: T3 says waiting, with the run still active.
    expect(divePhase(answered, read({ status: "waiting" }))).toEqual({ kind: "working", step: "running" });
    // The agent neither asked nor landed. One idle reading is not enough to say so.
    expect(divePhase(answered, idle(0))).toEqual({ kind: "working", step: "between" });
    expect(divePhase(answered, idle(1))).toEqual({ kind: "working", step: "between" });
    expect(divePhase(answered, idle(2))).toEqual({ kind: "stopped" });
  });

  it("reads asked through the same readings once the agent's question is the last turn", () => {
    const asked = talking(question(1), words(2, SENT, 1), question(3, 2));
    expect(divePhase(asked, null)).toEqual({ kind: "asked", question: asking(3, 2), busy: false });
    expect(divePhase(asked, read())).toEqual({ kind: "asked", question: asking(3, 2), busy: true });
    expect(divePhase(asked, idle(1))).toEqual({ kind: "asked", question: asking(3, 2), busy: false });
    expect(divePhase(asked, idle(2))).toEqual({ kind: "asked", question: asking(3, 2), busy: false });
  });

  it("never reads between or stopped while T3 names an active run", () => {
    // A queued run keeps `activeRunId` set through the hand-over, whatever the word and whatever was counted before.
    for (const word of ["running", "waiting", "completed", "failed", "compacting"]) {
      expect(divePhase(QUIET, read({ status: word, activeRunId: "run:2", latestRunId: "run:3" }, 9)), word).toEqual({ kind: "working", step: "running" });
    }
    expect(divePhase(QUIET, read({ status: "preparing", activeRunId: "run:1" }, 9))).toEqual({ kind: "working", step: "preparing" });
  });

  it("names the thread a dive's rows have", () => {
    expect(diveThread(QUIET)).toBe(thread);
    expect(diveThread(LANDED)).toBe(thread);
    expect(diveThread(DROPPED)).toBeNull();
    expect(diveThread({ kind: "unstarted", error: null, turns: [] })).toBeNull();
  });
});

describe("a dive's thread in T3", () => {
  const review = "r_8f2k3a" as ReviewId;
  const dive = 3 as DiveN;
  const item = "order-save-banner" as ItemId;
  const QUOTE = "The banner falls back to a generic message when the error has no body.";
  const first = { review, dive, item, sectionHeading: "What it costs", quote: QUOTE, diff: null, parentTopic: null, previous: null, cli: null, home: null };

  it("titles the thread by chapter and item, and numbers an item's dives from the second", () => {
    expect(diveTitle("Search", "search-back-position" as ItemId, 1)).toBe("DEEP_DIVE_Search - search-back-position");
    expect(diveTitle("Search", "search-back-position" as ItemId, 2)).toBe("DEEP_DIVE_Search - search-back-position 2");
    expect(diveTitle("`Search` results", "search-back-position" as ItemId, 1)).toBe("DEEP_DIVE_Search results - search-back-position");
    expect(diveTitle("", "search-back-position" as ItemId, 1)).toBe("DEEP_DIVE_ - search-back-position");
  });

  it("cuts a long chapter title so the whole fits 80 characters with the item's id whole", () => {
    expect(diveTitle("c".repeat(120), "search-back-position" as ItemId, 1)).toBe(`DEEP_DIVE_${"c".repeat(47)} - search-back-position`);
    expect(diveTitle("c".repeat(120), "search-back-position" as ItemId, 1)).toHaveLength(80);
    expect(diveTitle("c".repeat(120), "search-back-position" as ItemId, 12)).toBe(`DEEP_DIVE_${"c".repeat(44)} - search-back-position 12`);
    // A cut that lands after a space leaves none before the dash.
    expect(diveTitle(`${"c".repeat(46)} and more`, "search-back-position" as ItemId, 1)).toBe(`DEEP_DIVE_${"c".repeat(46)} - search-back-position`);
  });

  it("writes the first message for a selection under a section, with its first line ending in the item", () => {
    expect(formatDiveMessage(first).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · dive item order-save-banner",
      'The user selected this under "What it costs" and wants to dive deeper:',
      "",
      "> The banner falls back to a generic message when the error has no body.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
    ]);
  });

  it("names the command's path and the app's home when the app has them", () => {
    expect(formatDiveMessage({ ...first, cli: "C:\\app\\bin\\review.mjs", home: "C:\\tmp\\home" }).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · dive item order-save-banner",
      'The user selected this under "What it costs" and wants to dive deeper:',
      "",
      "> The banner falls back to a generic message when the error has no body.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
      'If `review` is not on your PATH, run it as `node "C:\\app\\bin\\review.mjs"`.',
      "Set REVIEW_HOME=C:\\tmp\\home on every review command.",
    ]);
  });

  it("says which dive a nested selection is inside, and quotes each line of a selection", () => {
    expect(formatDiveMessage({ ...first, parentTopic: "No-reason failures", quote: "reasonOf returns null.\r\n\r\nThe banner then says so." }).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · dive item order-save-banner",
      'The user selected this inside the dive "No-reason failures", under "What it costs", and wants to dive deeper:',
      "",
      "> reasonOf returns null.",
      ">",
      "> The banner then says so.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
    ]);
  });

  it("says where in the review's diff a selection was made, with the side its lines are numbered on", () => {
    const fromDiff = { ...first, sectionHeading: "The files", quote: "export const b = 20;", diff: { file: "src/app.ts", lines: { side: "after" as const, from: 2, to: 4 } } };
    expect(formatDiveMessage(fromDiff).split("\n").slice(0, 4)).toEqual([
      "[review] review r_8f2k3a · dive 3 · dive item order-save-banner",
      "The user selected this in the diff of `src/app.ts`, lines 2 to 4 as the tip has them, and wants to dive deeper:",
      "",
      "> export const b = 20;",
    ]);
    expect(diveSpotText({ file: "src/app.ts", lines: { side: "before", from: 7, to: 7 } })).toBe("the diff of `src/app.ts`, line 7 as the merge base had it");
    expect(diveSpotText({ file: "src/app.ts", lines: { side: "after", from: 7, to: 7 } })).toBe("the diff of `src/app.ts`, line 7 as the tip has it");
    expect(diveSpotText({ file: "src/old.ts", lines: { side: "before", from: 1, to: 3 } })).toBe("the diff of `src/old.ts`, lines 1 to 3 as the merge base had them");
    expect(diveSpotText({ file: "src/app.ts", lines: null })).toBe("the diff of `src/app.ts`");
    // A dive nested in a diff's dive, and Ask again of one, say what they always say.
    expect(formatDiveMessage({ ...fromDiff, parentTopic: "The new value of b" }).split("\n")[1]).toBe('The user selected this inside the dive "The new value of b", under "The files", and wants to dive deeper:');
    expect(formatDiveMessage({ ...fromDiff, previous: { n: 2 as DiveN, topic: "The new value of b" } }).split("\n")[1]).toBe(
      'The user asked this before as dive 2, "The new value of b". The code has changed since. Answer it again for the code as it is now:',
    );
  });

  it("says which dive Ask again asks again, whether or not it was nested", () => {
    const again = { ...first, dive: 5 as DiveN, previous: { n: 3 as DiveN, topic: "No-reason failures" } };
    const lines = [
      "[review] review r_8f2k3a · dive 5 · dive item order-save-banner",
      'The user asked this before as dive 3, "No-reason failures". The code has changed since. Answer it again for the code as it is now:',
      "",
      "> The banner falls back to a generic message when the error has no body.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
    ];
    expect(formatDiveMessage(again).split("\n")).toEqual(lines);
    expect(formatDiveMessage({ ...again, parentTopic: "The fallback" }).split("\n")).toEqual(lines);
  });

  it("sends the user's reply to a question as an answer, and their other words as words", () => {
    expect(formatDiveReply({ review, dive, turn: { kind: "words", text: "Only the case with no reason at all.", question: 1 } }).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · answer 1",
      "Only the case with no reason at all.",
      "",
      "Handle with the use-review skill: ask again with `review ask`, or land the dive with `review dive`.",
    ]);
    expect(formatDiveReply({ review, dive, turn: { kind: "words", text: "Look at the retry too.\nIt has no delay.", question: null } }).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · words",
      "Look at the retry too.",
      "It has no delay.",
      "",
      "Handle with the use-review skill: ask again with `review ask`, or land the dive with `review dive`.",
    ]);
  });

  it("asks the agent to carry on after a run that left nothing, and tells it when its dive is dropped", () => {
    expect(formatDiveReply({ review, dive, turn: { kind: "retry" } }).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · retry",
      "Your last turn left no question for the user and no dive.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`, then ask with `review ask` or land the dive with `review dive`.",
    ]);
    expect(formatDroppedMessage(review, dive).split("\n")).toEqual([
      "[review] review r_8f2k3a · dive 3 · dropped",
      "The user dropped this dive. Nothing more is needed in this thread.",
      "",
      "Handle with the use-review skill: settle this T3 thread, then stop.",
    ]);
  });
});

describe("sectionText", () => {
  const full: ItemContent<string> = {
    chapter: 2 as ChapterN,
    title: "The save banner says why",
    visible: true,
    ruling: "ruled",
    partly: false,
    summary: "The banner names the reason a save failed.\n\nIt keeps what you typed.",
    history: "The first version used a toast.",
    quotes: [
      { question: "Should a failed save keep the form?", answer: "Yes, always.", date: "2026-01-02", source: "thread 4" },
      { question: null, answer: null, date: null, source: null },
    ],
    notRuled: ["The banner's colour."],
    pros: ["Nothing typed is lost."],
    cons: ["The banner falls back to a generic message.", "A retry repeats the request without a delay.", "The banner hides the toolbar."],
    open: ["Should the banner close by itself?"],
    excerpts: [
      { file: "src/orders/saveFailure.ts", caption: "The reason is read here", before: null, after: "return reasonOf(error);" },
      { file: "src/orders/OrderForm.tsx", caption: " ", before: null, after: "<Banner />" },
    ],
    tests: [
      { file: "test/orders.test.ts", name: "names the reason", kind: "unit", proves: "The banner shows the server's words.", mutation: "Returned null from reasonOf." },
      { file: "test/form.test.ts", name: "keeps the form", kind: null, proves: "Nothing typed is lost.", mutation: null },
    ],
    arch: { caption: "The error's path", before: { kind: "text", src: "form -> toast" }, after: { kind: "svg", light: "after.svg", dark: null } },
    shots: [
      { label: "The banner", before: "a.png", after: "b.png", same: false, note: "It sits above the form." },
      { label: "The banner on a phone", before: null, after: "c.png", same: false, note: null },
    ],
    noShots: null,
    why: null,
    steps: null,
    evidenceLead: null,
    noEvidence: null,
    fileNotes: {},
    sections: [],
    files: ["src/orders/saveFailure.ts", "src/orders/OrderForm.tsx"],
  };
  const empty: ItemContent<string> = { ...full, history: null, quotes: [], notRuled: [], pros: [], cons: [], open: [], excerpts: [], tests: [], arch: null, shots: [], noShots: "Nothing a user sees changed.", files: [] };

  it("gives each section as plain lines", () => {
    expect(sectionText(full, "summary")).toEqual(["The banner names the reason a save failed.", "It keeps what you typed."]);
    expect(sectionText(full, "shot")).toEqual(["The banner", "It sits above the form."]);
    expect(sectionText(full, "needs")).toEqual(["Should the banner close by itself?"]);
    expect(sectionText(full, "risk")).toEqual(["The banner falls back to a generic message.", "A retry repeats the request without a delay.", "The banner hides the toolbar."]);
    expect(sectionText(full, "ruling")).toEqual(["Should a failed save keep the form?", "Yes, always.", "The banner's colour."]);
    expect(sectionText(full, "shots")).toEqual(["The banner on a phone"]);
    expect(sectionText(full, "arch")).toEqual(["The error's path", "form -> toast"]);
    expect(sectionText(full, "excerpts")).toEqual(["The reason is read here (src/orders/saveFailure.ts)", "src/orders/OrderForm.tsx"]);
    expect(sectionText(full, "weigh")).toEqual(["Nothing typed is lost."]);
    expect(sectionText(full, "tests")).toEqual([
      "names the reason (test/orders.test.ts)",
      "The banner shows the server's words.",
      "Returned null from reasonOf.",
      "keeps the form (test/form.test.ts)",
      "Nothing typed is lost.",
    ]);
    expect(sectionText(full, "files")).toEqual(["src/orders/saveFailure.ts", "src/orders/OrderForm.tsx"]);
    expect(sectionText(full, "history")).toEqual(["The first version used a toast."]);
  });

  it("gives the why, the steps, each file's note, and the reason nothing shows the item", () => {
    const more = {
      ...full,
      why: "The user ruled that a failed save keeps the form.",
      steps: { setup: "npm run seed", do: ["Open an order.", "Save it offline."], see: "The banner names the reason." },
      fileNotes: { "src/orders/OrderForm.tsx": "Draws the banner." },
      noEvidence: "The change is to a log line.",
    };
    expect(sectionText(more, "why")).toEqual(["The user ruled that a failed save keeps the form."]);
    expect(sectionText(more, "steps")).toEqual(["npm run seed", "Open an order.", "Save it offline.", "You should see: The banner names the reason."]);
    expect(sectionText(more, "files")).toEqual(["src/orders/saveFailure.ts", "src/orders/OrderForm.tsx: Draws the banner."]);
    // The page shows the reason nothing shows an item only while the item has none of the four kinds.
    expect(sectionText(more, "evidence")).toEqual([]);
    expect(sectionText({ ...more, shots: [], excerpts: [], tests: [], steps: null }, "evidence")).toEqual(["The change is to a log line."]);
  });

  it("gives no line for a section the item has nothing in, and the reason an item has no screenshot", () => {
    expect(sectionText(empty, "shot")).toEqual(["Nothing a user sees changed."]);
    expect(sectionText(empty, "evidence")).toEqual(["Nothing shows this item."]);
    for (const section of ["why", "steps", "needs", "risk", "ruling", "shots", "arch", "excerpts", "weigh", "tests", "files", "history"] as const) expect(sectionText(empty, section), section).toEqual([]);
  });

  const added: ItemContent<string> = {
    ...full,
    sections: [
      { type: "BeforeAfter", key: "change", title: "On screen", before: "A toast for four seconds.", after: "A banner above `Save`." },
      { type: "Table", key: "statuses", title: "What each status says", columns: ["Status", "Says"], rows: [["401", "You are signed out."], ["404", "It is gone."]] },
      { type: "Points", key: "left-out", title: "Left out", points: ["403 reads as the general failure.", "429 too."] },
      { type: "Note", key: "where", title: "Where the words live", text: "Every sentence is in `errors.ts`." },
      { type: "Costs", key: "costs", cons: [0] },
    ],
  };

  it("gives an added section's own words by its page: id, and none once the item no longer has it", () => {
    expect(sectionText(added, "page:change")).toEqual(["Before: A toast for four seconds.", "After: A banner above `Save`."]);
    expect(sectionText(added, "page:statuses")).toEqual(["Status | Says", "401 | You are signed out.", "404 | It is gone."]);
    expect(sectionText(added, "page:left-out")).toEqual(["403 reads as the general failure.", "429 too."]);
    expect(sectionText(added, "page:where")).toEqual(["Every sentence is in `errors.ts`."]);
    expect(sectionText(added, "page:gone")).toEqual([]);
    expect(sectionText(full, "page:change")).toEqual([]);
    // A Costs section keeps the costs' own id, and the costs are all the item's, wherever the page draws them.
    expect(sectionText(added, "risk")).toEqual(sectionText(full, "risk"));
  });

  it("names a section by its heading, an added one by its title while the item has it", () => {
    expect([
      sectionHeading("summary", null),
      sectionHeading("risk", added.sections),
      sectionHeading("page:change", added.sections),
      sectionHeading("page:where", added.sections),
      sectionHeading("page:gone", added.sections),
      sectionHeading("page:change", null),
    ]).toEqual(["What it does", "What it costs", "On screen", "Where the words live", "a section the agent added", "a section the agent added"]);
  });

  it("reads a section id at the boundary: a fixed id, or page: and a key", () => {
    expect(["summary", "page:change", "page:a1-b", "page:Bad Key", "page:", "page:9lives", "pages:change", `page:${"k".repeat(33)}`].map(parseSectionId)).toEqual([
      "summary",
      "page:change",
      "page:a1-b",
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("names an added section in an Ask's message by its title", () => {
    const about = { kind: "section", item: "app-constants" as ItemId, section: "page:change", quote: "A toast" } as const;
    const message = formatAskMessage({ review: "r_8f2k3a" as ReviewId, chain: 4 as ChainN, about, sections: added.sections, question: "Why?", cli: null, home: null });
    expect(message.split("\n")[1]).toBe('The user selected this under "On screen" in item app-constants:');
    expect(formatAskMessage({ review: "r_8f2k3a" as ReviewId, chain: 4 as ChainN, about, sections: null, question: "Why?", cli: null, home: null }).split("\n")[1]).toBe(
      'The user selected this under "a section the agent added" in item app-constants:',
    );
  });
});

describe("a comment chain's state", () => {
  const AT = "2026-12-07T10:00:00.000Z";
  const request = (seq: number): ChainEntry => ({ kind: "request", seq, text: "Name the reason in the banner.", round: null, at: AT });
  const reply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "Done in a1b2c3d.", by: { kind: "author", thread: 1 as ThreadN }, at: AT });

  it("is open while the user's words wait, waiting once a reply lands, and approved until the user writes again", () => {
    expect(chainState({ approvedAt: null, entries: [request(1)] }, null, null)).toBe("open");
    expect(chainState({ approvedAt: null, entries: [request(1), reply(2)] }, null, null)).toBe("waiting");
    expect(chainState({ approvedAt: null, entries: [request(1), reply(2), request(3)] }, null, null)).toBe("open");
    expect(chainState({ approvedAt: AT, entries: [request(1), reply(2)] }, null, null)).toBe("approved");
    expect(chainState({ approvedAt: AT, entries: [request(1)] }, null, null)).toBe("approved");
  });

  const sentIn = (seq: number, round: number): ChainEntry => ({ kind: "request", seq, text: "Name the reason in the banner.", round: round as RoundN, at: AT });

  it("is working while the round of its latest request is being sent or worked on", () => {
    expect(chainState({ approvedAt: null, entries: [sentIn(1, 1)] }, { kind: "sending" }, null)).toBe("working");
    expect(chainState({ approvedAt: null, entries: [sentIn(1, 1)] }, { kind: "working" }, null)).toBe("working");
    // A comment after the request leaves the author owing the reply.
    expect(chainState({ approvedAt: null, entries: [sentIn(1, 1), { kind: "comment", seq: 2, text: "Also the toast.", at: AT }] }, { kind: "working" }, null)).toBe("working");
  });

  it("is open again when its round was not sent, stopped, failed or was lost, and its round says which", () => {
    const entries = [sentIn(1, 1)];
    const reasons: RoundStatus[] = [{ kind: "unsent", error: "t3 did not answer within 15 s" }, { kind: "stopped" }, { kind: "failed" }, { kind: "lost" }];
    expect(reasons.map((status) => [chainState({ approvedAt: null, entries }, status, null), chainRound(entries)])).toEqual([
      ["open", 1],
      ["open", 1],
      ["open", 1],
      ["open", 1],
    ]);
  });

  it("goes by its latest request: one in the open round is open, whatever the round before is doing", () => {
    const entries = [sentIn(1, 1), reply(2), request(3)];
    expect([chainState({ approvedAt: null, entries }, null, null), chainRound(entries)]).toEqual(["open", null]);
    expect(chainState({ approvedAt: null, entries: [sentIn(1, 1), reply(2)] }, { kind: "working" }, null)).toBe("waiting");
    expect(chainState({ approvedAt: AT, entries: [sentIn(1, 1)] }, { kind: "working" }, null)).toBe("approved");
  });
});

describe("the items a chain's commits touched", () => {
  const REVIEW = "r_abc" as ReviewId;
  const banner = "order-save-banner" as ItemId;
  const retry = "order-save-retry" as ItemId;
  const toast = "order-toast" as ItemId;
  const tokens = "colour-tokens" as ItemId;
  const items = new Map<ItemId, readonly string[]>([
    [banner, ["src/banner.ts", "src/save.ts"]],
    [retry, ["src/retry.ts", "src/save.ts"]],
    [toast, ["src/toast.ts"]],
    [tokens, ["src/tokens.css"]],
  ]);
  const commit = (trailers: readonly string[], files: readonly string[]): TrailedCommit => ({ trailers, files });
  const chains = (entries: readonly (readonly [number, ItemId | null])[]) => new Map(entries.map(([n, item]) => [n as ChainN, item]));
  const touched = (commits: readonly TrailedCommit[], owners: ReadonlyMap<ChainN, ItemId | null>, list = items) => Object.fromEntries(touchedItems(commits, REVIEW, owners, list));

  it("lists every other item that lists a file the chain's commit changed, in the review's order", () => {
    expect(touched([commit(["r_abc/1"], ["src/save.ts", "src/banner.ts", "src/toast.ts"])], chains([[1, banner]]))).toEqual({ 1: [retry, toast] });
  });

  it("puts one item under each chain whose commits touched it, and gathers a chain's files across its commits", () => {
    const commits = [commit(["r_abc/1", "r_abc/2"], ["src/save.ts"]), commit(["r_abc/2"], ["src/tokens.css"])];
    expect(touched(commits, chains([[1, banner], [2, toast]]))).toEqual({ 1: [retry], 2: [banner, retry, tokens] });
  });

  it("leaves out no item for a chain about the whole review", () => {
    expect(touched([commit(["r_abc/3"], ["src/save.ts"])], chains([[3, null]]))).toEqual({ 3: [banner, retry] });
  });

  it("ignores a trailer for a chain the review doesn't have, another review's, and one whose chain is no number", () => {
    const commits = [commit(["r_abc/7", "r_other/1", "r_abc/first", "r_abc/01", "r_abc"], ["src/save.ts"]), commit(["r_abc/1"], ["src/toast.ts"])];
    expect(touched(commits, chains([[1, banner]]))).toEqual({ 1: [toast] });
  });

  it("touches no item the review no longer has, and leaves out a chain that touched nothing", () => {
    const without = new Map([...items].filter(([item]) => item !== retry));
    expect(touched([commit(["r_abc/1"], ["src/retry.ts"]), commit(["r_abc/2"], ["src/save.ts"])], chains([[1, banner], [2, toast]]), without)).toEqual({ 2: [banner] });
  });
});

describe("a round's status", () => {
  const AT = "2026-12-07T10:00:00.000Z";
  const T3_ERROR = "t3 did not answer within 15 s";
  const read = (fields: Partial<ThreadStatus> = {}, idlePolls = 0, ranSince = true): T3Reading => ({ kind: "ok", status: { status: "running", activeRunId: "run:1", latestRunId: "run:1", pending: 0, link: null, worktreePath: null, ...fields }, idlePolls, ranSince });
  const idle = (idlePolls: number, word = "completed"): T3Reading => read({ status: word, activeRunId: null }, idlePolls);
  const SENT: Delivery = { state: "sent", at: AT };
  const changes = (delivery: Delivery, owed: number): RoundFacts => ({ kind: "changes", delivery, unanswered: owed });
  const chore = (kind: "sync" | "tighten", delivery: Delivery, overAt: string | null = null): RoundFacts => ({ kind, delivery, overAt });

  it("reads each kind of round by each reading of the author", () => {
    const readings: (T3Reading | null)[] = [
      null,
      read(),
      read({ status: "preparing" }),
      idle(1),
      idle(2),
      idle(2, "failed"),
      { kind: "gone" },
      { kind: "unreachable" },
      read({ status: "completed", activeRunId: null, pending: 1 }, 2),
    ];
    const table = (facts: RoundFacts, settled = false) => readings.map((t3) => roundStatus(facts, t3, settled).kind);
    const atWork = ["working", "working", "working", "working"];
    const after = ["failed", "lost", "working", "working"];
    expect({
      changesOwed: table(changes(SENT, 2)),
      changesAnswered: table(changes(SENT, 0)),
      changesWaiting: table(changes({ state: "waiting" }, 2)),
      changesUnsent: table(changes({ state: "failed", error: T3_ERROR }, 2)),
      changesSettled: table(changes(SENT, 2), true),
      sync: table(chore("sync", SENT)),
      syncOver: table(chore("sync", SENT, AT)),
      syncWaiting: table(chore("sync", { state: "waiting" })),
      syncUnsent: table(chore("sync", { state: "failed", error: T3_ERROR })),
      syncSettled: table(chore("sync", SENT), true),
      syncOverSettled: table(chore("sync", SENT, AT), true),
      tighten: table(chore("tighten", SENT)),
      tightenOver: table(chore("tighten", SENT, AT)),
      tightenWaiting: table(chore("tighten", { state: "waiting" })),
      tightenUnsent: table(chore("tighten", { state: "failed", error: T3_ERROR })),
      tightenSettled: table(chore("tighten", SENT), true),
    }).toEqual({
      changesOwed: [...atWork, "stopped", ...after],
      changesAnswered: Array(9).fill("answered"),
      changesWaiting: Array(9).fill("sending"),
      changesUnsent: Array(9).fill("unsent"),
      changesSettled: Array(9).fill("stopped"),
      // The author's run came to rest after the round reached it, so the round is over: a sync or tighten waits on no reply.
      sync: [...atWork, "answered", ...after],
      syncOver: Array(9).fill("answered"),
      syncWaiting: Array(9).fill("sending"),
      syncUnsent: Array(9).fill("unsent"),
      syncSettled: Array(9).fill("stopped"),
      syncOverSettled: Array(9).fill("answered"),
      tighten: [...atWork, "answered", ...after],
      tightenOver: Array(9).fill("answered"),
      tightenWaiting: Array(9).fill("sending"),
      tightenUnsent: Array(9).fill("unsent"),
      tightenSettled: Array(9).fill("stopped"),
    });
    expect(roundStatus(chore("sync", { state: "failed", error: T3_ERROR }), null, false)).toEqual({ kind: "unsent", error: T3_ERROR });
  });

  it("ends a sync or a tighten round only on a run since the send, and stops one whose author shows none after QUIET_POLLS idle readings", () => {
    const answer = (fields: Partial<ThreadStatus>): StatusResult => ({ kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: "run:1", pending: 0, link: null, worktreePath: null, ...fields } });
    const IDLE = answer({});
    const RUNNING = answer({ status: "running", activeRunId: "run:1" });
    const RUN_2 = answer({ status: "running", activeRunId: "run:2", latestRunId: "run:2" });
    const REST_2 = answer({ latestRunId: "run:2" });
    const FAILED_2 = answer({ status: "failed", latestRunId: "run:2" });
    const reading = (result: StatusResult): T3Reading | null => readingOf(result, null, false, sinceOf(null, undefined, false)).reading;
    /** What a send keeps of the reading it drops, when the watch knew nothing before it. */
    const sent = (atSend: T3Reading | null, started = false): Since => sinceOf(atSend, undefined, started);
    /** The round as it stands after `answers`, one interval reading each, from what the watch knew of the author's runs. */
    const after = (since: Since, answers: readonly StatusResult[]): RoundStatus["kind"] => {
      let last: T3Reading | null = null;
      let now = since;
      for (const result of answers) ({ reading: last, since: now } = readingOf(result, last, true, now));
      return roundStatus(chore("sync", SENT), last, false).kind;
    };
    const quiet = (n: number): StatusResult[] => Array<StatusResult>(n).fill(IDLE);
    // A second send before any reading of the first keeps the run the first one knew.
    const secondSend = sinceOf(null, sent(reading(IDLE)).known, false);
    expect({
      idleThenRunThenRest: after(sent(reading(IDLE)), [IDLE, RUN_2, REST_2, REST_2]),
      runningThenRest: after(sent(reading(RUNNING)), [RUNNING, IDLE, IDLE]),
      idleThroughout: after(sent(reading(IDLE)), quiet(QUIET_POLLS)),
      idleNotYetQuiet: after(sent(reading(IDLE)), quiet(QUIET_POLLS - 1)),
      nothingKnownThenIdle: after(sent(null), quiet(QUIET_POLLS)),
      startedAndAlreadyAtRest: after(sent(null, true), [REST_2, REST_2]),
      secondSendAfterTheRunEnded: after(secondSend, [REST_2, REST_2]),
      failed: after(sent(reading(IDLE)), [RUN_2, FAILED_2, FAILED_2]),
      lost: after(sent(reading(IDLE)), [RUN_2, { kind: "gone" }]),
    }).toEqual({
      idleThenRunThenRest: "answered",
      runningThenRest: "answered",
      // No run since the send: the round stopped, and is not over, so the user can send it again.
      idleThroughout: "stopped",
      idleNotYetQuiet: "working",
      // The watch knew nothing of the author's runs, as when T3 answered no reading between a send and a close, so its first reading is where runs count from.
      nothingKnownThenIdle: "stopped",
      startedAndAlreadyAtRest: "answered",
      secondSendAfterTheRunEnded: "answered",
      failed: "failed",
      lost: "lost",
    });
    expect([secondSend, sinceOf(reading(RUN_2), "run:1", false), sinceOf(reading(IDLE), undefined, true)]).toEqual([
      { known: "run:1", ran: false },
      { known: "run:2", ran: false },
      { known: null, ran: false },
    ]);
    // After a restart the watch starts from what the round stored: the run before it, and whether a run was seen since.
    const stored = (known: string | null, ran = false): Since => ({ known, ran });
    expect({
      runEndedWhileClosed: after(stored("run:1"), [REST_2, REST_2]),
      runSeenThenEndedWhileClosed: after(stored("run:2", true), [REST_2, REST_2]),
      stillRunning: after(stored("run:1"), [RUN_2]),
      stillRunningThenRest: after(stored("run:1"), [RUN_2, REST_2, REST_2]),
      noRunAtAll: after(stored("run:1"), quiet(QUIET_POLLS)),
    }).toEqual({ runEndedWhileClosed: "answered", runSeenThenEndedWhileClosed: "answered", stillRunning: "working", stillRunningThenRest: "answered", noRunAtAll: "stopped" });
    // A changes round ends on its replies, but its author reads the same way.
    expect([authorRun(read({ status: "completed", activeRunId: null }, QUIET_POLLS - 1, false)).kind, authorRun(read({ status: "completed", activeRunId: null }, QUIET_POLLS, false)).kind]).toEqual(["working", "stopped"]);
  });

  it("keeps the run a watch knew across a second send that lands before any reading of the first", async () => {
    type Phase = { readonly kind: "any" };
    const work: Promise<void>[] = [];
    const host = {
      bridge: { status: async (): Promise<StatusResult> => ({ kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: "run:1", pending: 0, link: null, worktreePath: null } }) },
      closed: () => false,
      track: (one: Promise<void>) => void work.push(one),
      log: () => undefined,
      rests: () => false,
      restPolls: 2,
      shown: () => undefined,
    } as unknown as WatchHost<Phase>;
    const author: Watched<Phase> = { key: "author", thread: "t-1" as ThreadId, kind: "author", name: "the author", now: () => () => ({ kind: "any" }), link: () => false, changed: () => undefined };
    const watch = new T3Watch(host);
    watch.readNow(author);
    await Promise.all(work);
    watch.forget("author");
    watch.forget("author");
    expect([watch.since("author"), watch.forget("author", true).since]).toEqual([
      { known: "run:1", ran: false },
      { known: null, ran: false },
    ]);
  });

  it("names each status from the delivery, the replies and the author's run", () => {
    expect([
      roundStatus(changes({ state: "waiting" }, 2), null, false),
      roundStatus(changes({ state: "failed", error: T3_ERROR }, 2), null, false),
      roundStatus(changes(SENT, 2), null, false),
      roundStatus(changes(SENT, 2), read(), false),
      roundStatus(changes(SENT, 2), idle(2), false),
      roundStatus(changes(SENT, 2), idle(2, "failed"), false),
      roundStatus(changes(SENT, 2), { kind: "gone" }, false),
      roundStatus(changes(SENT, 0), idle(2, "failed"), false),
    ]).toEqual([
      { kind: "sending" },
      { kind: "unsent", error: T3_ERROR },
      { kind: "working" },
      { kind: "working" },
      { kind: "stopped" },
      { kind: "failed" },
      { kind: "lost" },
      { kind: "answered" },
    ]);
  });

  it("reads at work until two idle readings agree, while T3 doesn't answer, and while the author waits on the user in T3", () => {
    expect([
      roundStatus(changes(SENT, 1), idle(1), false),
      roundStatus(changes(SENT, 1), read({ status: "preparing" }), false),
      roundStatus(changes(SENT, 1), { kind: "unreachable" }, false),
      roundStatus(changes(SENT, 1), read({ status: "completed", activeRunId: null, pending: 1 }, 2), false),
    ]).toEqual([{ kind: "working" }, { kind: "working" }, { kind: "working" }, { kind: "working" }]);
  });

  it("reads stopped on a settled review while replies are owed, whatever the author's run, since nothing reads it", () => {
    expect([roundStatus(changes(SENT, 2), read(), true), roundStatus(changes(SENT, 2), null, true), roundStatus(changes(SENT, 0), read(), true), roundStatus(changes({ state: "waiting" }, 2), null, true)]).toEqual([
      { kind: "stopped" },
      { kind: "stopped" },
      { kind: "answered" },
      { kind: "sending" },
    ]);
  });

  it("counts the requests in a round that no reply follows, and none in an approved chain", () => {
    const request = (seq: number, round: number | null): ChainEntry => ({ kind: "request", seq, text: "Rename it.", round: round as RoundN | null, at: AT });
    const reply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "Done.", by: { kind: "author", thread: 2 as ThreadN }, at: AT });
    const open = (...entries: ChainEntry[]): ChainFacts => ({ approvedAt: null, entries });
    const chains = [open(request(1, 1), reply(2)), open(request(1, 1), request(2, 1)), open(request(1, 1), reply(2), request(3, 2)), open(request(1, null))];
    expect([unanswered(chains, 1 as RoundN), unanswered(chains, 2 as RoundN), unanswered(chains, 3 as RoundN)]).toEqual([2, 1, 0]);
    // The user approved a chain the author never replied in. It owes nothing.
    expect(unanswered([...chains, { approvedAt: AT, entries: [request(1, 1), request(2, 1)] }], 1 as RoundN)).toBe(2);
  });

  it("reads which rounds ask about a chain, and whether the chain owes their thread a reply, has one, or was approved", () => {
    const request = (seq: number, round: number | null): ChainEntry => ({ kind: "request", seq, text: "Rename it.", round: round as RoundN | null, at: AT });
    const reply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "Done.", by: { kind: "author", thread: 2 as ThreadN }, at: AT });
    const comment: ChainEntry = { kind: "comment", seq: 1, text: "Odd name.", at: AT };
    const rounds = (...ns: number[]) => new Set(ns as RoundN[]);
    const replied: ChainFacts = { approvedAt: null, entries: [request(1, 1), reply(2)] };
    const askedAgain: ChainFacts = { approvedAt: null, entries: [request(1, 1), reply(2), request(3, 2)] };
    const unsent: ChainFacts = { approvedAt: null, entries: [comment, request(2, null)] };
    const approved: ChainFacts = { approvedAt: AT, entries: [request(1, 2)] };
    expect([replied, askedAgain, unsent, approved].map((facts) => [asksAbout(facts, rounds(2)), asksAbout(facts, rounds(1, 3))])).toEqual([
      [false, true],
      [true, true],
      [false, false],
      [true, false],
    ]);
    // Round 2's request came after the reply, so the chain owes round 2's thread a reply and none to round 1's.
    expect([chainReply(replied, rounds(1)), chainReply(askedAgain, rounds(1)), chainReply(askedAgain, rounds(1, 2)), chainReply(approved, rounds(2))]).toEqual([
      "replied",
      "replied",
      "owed",
      "approved",
    ]);
  });
});

describe("a round's message", () => {
  const review = "r_8f2k3a" as ReviewId;
  const common = { review, cli: null, home: null };

  it("names the round on its first line, counts the chains, and closes the way a thread's first message does", () => {
    expect(formatRoundMessage({ ...common, round: 2 as RoundN, kind: "changes", chains: 3 })).toBe(
      "[review] review r_8f2k3a · round 2\nThe user asks for changes in 3 comment chains.\n\nHandle with the use-review skill: run `review context r_8f2k3a`.",
    );
    expect(formatRoundMessage({ review, round: 1 as RoundN, kind: "changes", chains: 1, cli: "C:\\Apps\\review\\cli.js", home: "D:\\review-home" }).split("\n")).toEqual([
      "[review] review r_8f2k3a · round 1",
      "The user asks for changes in 1 comment chain.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
      'If `review` is not on your PATH, run it as `node "C:\\Apps\\review\\cli.js"`.',
      "Set REVIEW_HOME=D:\\review-home on every review command.",
    ]);
  });

  it("sends a sync with its counts, and closes the way a round's message does", () => {
    expect(formatRoundMessage({ ...common, round: 3 as RoundN, kind: "sync", behind: 2, uncovered: 1 })).toBe(
      [
        "[review] review r_8f2k3a · round 3 · sync",
        "The tip's code moved since the review last matched it. 2 items read behind the code, and 1 changed file has no item.",
        "Bring each item up to date with the code, and cover each file with an item. Change no code.",
        "",
        "Handle with the use-review skill: run `review context r_8f2k3a`.",
      ].join("\n"),
    );
    expect(formatRoundMessage({ review, round: 1 as RoundN, kind: "sync", behind: 0, uncovered: 3, cli: "C:\\Apps\\review\\cli.js", home: "D:\\review-home" }).split("\n")).toEqual([
      "[review] review r_8f2k3a · round 1 · sync",
      "The tip's code moved since the review last matched it. No item reads behind the code, and 3 changed files have no item.",
      "Bring each item up to date with the code, and cover each file with an item. Change no code.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
      'If `review` is not on your PATH, run it as `node "C:\\Apps\\review\\cli.js"`.',
      "Set REVIEW_HOME=D:\\review-home on every review command.",
    ]);
    expect(formatRoundMessage({ ...common, round: 2 as RoundN, kind: "sync", behind: 1, uncovered: 0 }).split("\n")[1]).toBe(
      "The tip's code moved since the review last matched it. 1 item reads behind the code, and every changed file has an item.",
    );
  });

  it("sends a tighten with what is wrong and what tightening asks for", () => {
    expect(formatRoundMessage({ ...common, round: 4 as RoundN, kind: "tighten", items: 2, hasPath: false, pr: "ok" })).toBe(
      [
        "[review] review r_8f2k3a · round 4 · tighten",
        "2 items need tightening, and there is no reading order.",
        "Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. Then write the reading order. Change no code.",
        "",
        "Handle with the use-review skill: run `review context r_8f2k3a`.",
      ].join("\n"),
    );
    expect(formatRoundMessage({ review, round: 1 as RoundN, kind: "tighten", items: 1, hasPath: true, pr: "ok", cli: null, home: "D:\\review-home" }).split("\n")).toEqual([
      "[review] review r_8f2k3a · round 1 · tighten",
      "1 item needs tightening.",
      "Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. Keep the reading order, and place any item it leaves out. Change no code.",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
      "Set REVIEW_HOME=D:\\review-home on every review command.",
    ]);
    expect(formatRoundMessage({ ...common, round: 2 as RoundN, kind: "tighten", items: 0, hasPath: false, pr: "ok" }).split("\n").slice(1, 3)).toEqual([
      "This review has no reading order.",
      "Tighten this review: write the reading order. Change no code.",
    ]);
    expect(formatRoundMessage({ ...common, round: 3 as RoundN, kind: "tighten", items: 0, hasPath: true, pr: "missing" }).split("\n").slice(1, 3)).toEqual([
      "This review has no PR description.",
      "Tighten this review: keep the reading order, and place any item it leaves out. Last, write the PR description in review.json's pr, from what the items say. Change no code.",
    ]);
  });

  it("shows the start of a request on one line", () => {
    expect([roundWords("Name the reason\n\n  in the banner. "), roundWords("w".repeat(81)), roundWords(`${"w".repeat(78)} and more`)]).toEqual([
      "Name the reason in the banner.",
      `${"w".repeat(79)}…`,
      `${"w".repeat(78)}…`,
    ]);
  });
});

describe("a sync or a tighten round", () => {
  const review = "r_8f2k3a" as ReviewId;
  const banner = "i_banner" as ItemId;
  const toast = "i_toast" as ItemId;
  const retry = "i_retry" as ItemId;
  const GIT_DOWN = "git did not answer within 15 s";

  it("counts each item behind the code, whether or not a thread is open on it, and each changed file no item lists", () => {
    const items = [
      { id: banner, freshness: "behind" as const, files: ["src/banner.ts"] },
      { id: toast, freshness: "current" as const, files: ["src/toast.ts"] },
      { id: retry, freshness: "behind" as const, files: ["src/retry.ts", "src/old-name.ts"] },
      { id: "i_pending" as ItemId, freshness: "pending" as const, files: [] },
      { id: "i_unknown" as ItemId, freshness: "unknown" as const, files: [] },
    ];
    const changed = [
      { path: "src/banner.ts", from: null },
      { path: "src/new-name.ts", from: "src/old-name.ts" },
      { path: "src/save.ts", from: null },
      { path: "README.md", from: "README.txt" },
    ];
    expect(syncWork(items, changed, null)).toEqual({ behind: [banner, retry], uncovered: ["src/save.ts", "README.md"], unread: null });
    expect(syncWork([], [], null)).toEqual({ behind: [], uncovered: [], unread: null });
    // Git can't be read: the lists say nothing, and the work carries why.
    expect(syncWork(items, [], GIT_DOWN)).toEqual({ behind: [], uncovered: [], unread: GIT_DOWN });
    expect(uncoveredFiles(changed, new Set(["src/new-name.ts", "README.txt"]))).toEqual(["src/banner.ts", "src/save.ts"]);
  });

  it("tells the author of a sync round what is left after each commit, that the review is up to date, or that git can't be read", () => {
    expect([
      syncLeft({ behind: [banner, retry], uncovered: ["src/save.ts"], unread: null }),
      syncLeft({ behind: [banner], uncovered: [], unread: null }),
      syncLeft({ behind: [], uncovered: ["src/save.ts", "README.md"], unread: null }),
      syncLeft({ behind: [], uncovered: [], unread: null }),
      syncLeft({ behind: [], uncovered: [], unread: GIT_DOWN }),
    ]).toEqual([
      "2 items still read behind the code. 1 changed file has no item.",
      "1 item still reads behind the code.",
      "2 changed files have no item.",
      "The review is up to date: no item reads behind the code, and every changed file has an item.",
      "Git can't be read now (git did not answer within 15 s), so what the sync still asks for is unknown. Run review context again once git answers.",
    ]);
  });

  it("asks for what tightening needs, by what is wrong with the review", () => {
    expect([tightenAsk(2, true, "ok"), tightenAsk(1, false, "ok"), tightenAsk(0, false, "ok"), tightenAsk(0, true, "ok")]).toEqual([
      "Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. Keep the reading order, and place any item it leaves out. Change no code.",
      "Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. Then write the reading order. Change no code.",
      "Tighten this review: write the reading order. Change no code.",
      "Tighten this review: keep the reading order, and place any item it leaves out. Change no code.",
    ]);
    expect([tightenAsk(2, false, "missing"), tightenAsk(0, false, "missing"), tightenAsk(0, true, "warned")]).toEqual([
      "Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. Then write the reading order. Last, write the PR description in review.json's pr, from what the items say. Change no code.",
      "Tighten this review: write the reading order. Last, write the PR description in review.json's pr, from what the items say. Change no code.",
      "Tighten this review: keep the reading order, and place any item it leaves out. Rewrite the PR description in review.json's pr until review validate no longer warns about it. Change no code.",
    ]);
  });

  it("stamps an item only when the commit says its files were read", () => {
    const owes = (changes: boolean, sync: boolean, tighten: boolean) => ({ changes, sync, tighten });
    const NONE = owes(false, false, false);
    const item = (changed: boolean, fields: { sameFiles?: boolean; ownItem?: boolean; alone?: boolean } = {}) => ({ changed, sameFiles: true, ownItem: false, alone: false, ...fields });
    const other = (purpose: ThreadPurpose | null) => ({ purpose, author: false, owes: NONE });
    const author = (o = NONE) => ({ purpose: "rounds" as const, author: true, owes: o });
    const rows: [string, ReturnType<typeof item>, Parameters<typeof commitStamp>[1], "keep" | "stamp"][] = [
      ["unchanged, no thread", item(false), null, "keep"],
      ["unchanged, its own item thread", item(false, { ownItem: true }), other(null), "stamp"],
      ["unchanged, another item's thread", item(false), other(null), "keep"],
      ["unchanged, another item's thread, one-item copy", item(false, { alone: true }), other(null), "keep"],
      ["unchanged, a review thread that is not the author, one-item copy", item(false, { alone: true }), other("cover"), "keep"],
      ["unchanged, sync author, one-item copy", item(false, { alone: true }), author(owes(false, true, false)), "stamp"],
      ["unchanged, sync author, whole copy", item(false), author(owes(false, true, false)), "keep"],
      ["unchanged, author owing a changes round, one-item copy", item(false, { alone: true }), author(owes(true, false, false)), "stamp"],
      ["unchanged, author owing nothing, one-item copy", item(false, { alone: true }), author(), "stamp"],
      ["unchanged, author owing nothing, whole copy", item(false), author(), "keep"],
      ["changed, no thread", item(true), null, "stamp"],
      ["changed, files changed, tighten thread", item(true, { sameFiles: false }), other("tighten"), "stamp"],
      ["changed, same files, tighten thread", item(true), other("tighten"), "keep"],
      ["changed, same files, author owing a tighten alone", item(true), author(owes(false, false, true)), "keep"],
      ["changed, files changed, author owing a tighten alone", item(true, { sameFiles: false }), author(owes(false, false, true)), "stamp"],
      ["changed, same files, author owing a tighten and a sync", item(true), author(owes(false, true, true)), "stamp"],
      ["changed, same files, author owing a tighten and a changes round", item(true), author(owes(true, false, true)), "stamp"],
      ["changed, same files, author owing nothing", item(true), author(), "stamp"],
      ["changed, same files, item thread", item(true, { ownItem: true }), other(null), "stamp"],
    ];
    expect([readsNoCode(owes(false, false, true)), readsNoCode(owes(true, false, true)), readsNoCode(owes(false, true, true)), readsNoCode(NONE)]).toEqual([true, false, false, false]);
    expect(rows.map(([name, i, thread]) => [name, commitStamp(i, thread)])).toEqual(rows.map(([name, , , want]) => [name, want]));
  });

  it("owes a sync or a tighten round while it was sent, is not over, and is the latest of its kind", () => {
    const AT = "2026-12-08T10:00:00.000Z";
    const SENT: Delivery = { state: "sent", at: AT };
    const round = (n: number, kind: RoundKind, delivery: Delivery = SENT, overAt: string | null = null) => ({ n: n as RoundN, kind, delivery, overAt });
    const rounds = [round(1, "sync"), round(2, "tighten"), round(3, "sync"), round(4, "changes"), round(6, "sync", SENT, AT)];
    expect(rounds.map((r) => choreOwed(r, rounds))).toEqual([false, true, false, false, false]);
    // A newer tighten waiting to be sent asks for all the older one did.
    expect(choreOwed(round(2, "tighten"), [...rounds, round(5, "tighten", { state: "waiting" })])).toBe(false);
    expect([choreOwed(round(1, "sync"), [round(1, "sync")]), choreOwed(round(1, "tighten", { state: "failed", error: "t3 did not answer" }), [])]).toEqual([true, false]);
    // Retry asks the same of a round: only the latest of its kind can be sent again.
    expect(rounds.map((r) => latestOfKind(r, rounds))).toEqual([false, true, false, true, true]);
  });

  describe("what review context tells its author", () => {
    const sync = (behind: readonly ItemId[], uncovered: readonly string[] = [], unread: string | null = null) => ({ behind, uncovered, unread, rounds: [3 as RoundN] });
    const tighten = { items: [toast], hasPath: true, pr: "ok" as const, rounds: [4 as RoundN] };
    const rounds = (fields: Partial<AgentRounds>): AgentRounds => ({ rounds: [], chains: [], sync: null, tighten: null, ...fields });
    const at = (fields: Partial<TurnAt> = {}): TurnAt => ({
      settled: false,
      itemGone: false,
      rounds: null,
      ask: null,
      dive: null,
      item: null,
      thread: { scope: { kind: "review", purpose: "rounds" }, roundsSent: true, settles: false },
      tip: "feature/x",
      hasPath: true,
      pr: "ok",
      behind: [],
      ...fields,
    });

    it("pulls each item behind the code alone for a sync, and the whole review only to cover a file", () => {
      expect(contextTurn(review, "author", at({ rounds: rounds({ sync: sync([banner, retry]) }) }))).toEqual({
        todo: [
          "Bring each item up to date with the code, and cover each file with an item. Change no code.",
          "Work on feature/x. One item at a time: pull it with review pull --item, read its files as the tip has them now, rewrite what no longer holds or leave it as it is, and commit it. A commit of one item says its words match the code.",
          "To cover a changed file with an item the review has, pull that item alone, read its files and the changed file, add the file to its files, and commit it. To write a new item for the file, pull the whole review, write the item, put it in a group of review.json's path, and commit.",
          "There is no reply to write. review commit says what is left after each commit, and the round is over once you stop.",
        ],
        next: ["review pull r_8f2k3a --item i_banner", "review pull r_8f2k3a --item i_retry", 'review commit r_8f2k3a --note "<what changed>"'],
      });
      expect(contextTurn(review, "author", at({ rounds: rounds({ sync: sync([banner], ["src/save.ts"]) }) })).next).toEqual([
        "review pull r_8f2k3a --item i_banner",
        "review pull r_8f2k3a",
        'review commit r_8f2k3a --note "<what changed>"',
      ]);
    });

    it("bounds a sync's pulls and says where the rest are listed", () => {
      const many = Array.from({ length: ITEM_PULLS + 2 }, (_, i) => `i_item${i}` as ItemId);
      const turn = contextTurn(review, "author", at({ rounds: rounds({ sync: sync(many) }) }));
      expect(turn.next.filter((line) => line.includes("--item"))).toEqual(many.slice(0, ITEM_PULLS).map((item) => `review pull r_8f2k3a --item ${item}`));
      expect(turn.todo).toContain("next names the first 5 items behind the code. The rest are listed under the sync round above.");
    });

    it("says git can't be read rather than that a sync has nothing left", () => {
      const turn = contextTurn(review, "author", at({ rounds: rounds({ sync: sync([], [], GIT_DOWN) }) }));
      expect(turn.todo).toContain("Git can't be read now (git did not answer within 15 s), so what the sync still asks for is unknown. Run review context again once git answers.");
      // With nothing to pull there is nothing to commit, so next is the context to read again.
      expect(turn.next).toEqual(["review context r_8f2k3a"]);
      expect(contextTurn(review, "author", at({ rounds: rounds({ sync: sync([], [], GIT_DOWN), tighten }) })).next).toEqual([
        "review pull r_8f2k3a",
        "review validate r_8f2k3a",
        'review commit r_8f2k3a --note "<what changed>"',
        "review context r_8f2k3a",
      ]);
    });

    it("tells the author of a tighten alone that its rewrites keep their stamp, and beside a sync that a commit stamps", () => {
      expect(contextTurn(review, "author", at({ rounds: rounds({ tighten }) }))).toEqual({
        todo: [
          "Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. Keep the reading order, and place any item it leaves out. Change no code.",
          "You read no code for this round. An item whose files you leave as they are keeps the mark of the code its words were written against, so one behind the code still reads behind after you rewrite it.",
          "There is no reply to write. The round is over once you stop.",
        ],
        next: ["review pull r_8f2k3a", "review validate r_8f2k3a", 'review commit r_8f2k3a --note "<what changed>"'],
      });
      expect(contextTurn(review, "author", at({ rounds: rounds({ sync: sync([banner]), tighten }) })).todo).toContain(
        "A changes or a sync round is open too, so read an item's files before you commit it: a commit says its words match the code.",
      );
    });

    it("tells an author no round owes anything that nothing is waiting, with no command, once a round was ever sent to it", () => {
      expect(contextTurn(review, "author", at())).toEqual({ todo: [NOTHING_WAITING], next: [] });
      expect(NOTHING_WAITING).toBe("No round is waiting on this thread. The user sends the next one from revdoc, and it arrives as a message in this thread.");
      const generate = { scope: { kind: "review", purpose: "generate" } as const, settles: false };
      expect(contextTurn(review, "author", at({ thread: { ...generate, roundsSent: true } }))).toEqual({ todo: [NOTHING_WAITING], next: [] });
      // Still writing the review: no round was ever sent to it, whether or not it has items yet.
      expect(contextTurn(review, "author", at({ thread: { ...generate, roundsSent: false } }))).toEqual({
        todo: ["Write the review: its chapters in review.json and one folder per item. Commit a chapter at a time, so the user sees it fill in."],
        next: ["review pull r_8f2k3a", 'review commit r_8f2k3a --note "<what you wrote>"'],
      });
    });

    it("tells an author that owes no round to bring each item behind the code up to date alone, as the last reply does", () => {
      expect(contextTurn(review, "author", at({ behind: [banner, retry] }))).toEqual({
        todo: [
          "2 items read behind the code.",
          "Work on feature/x. One item at a time: pull it with review pull --item, read its files as the tip has them now, rewrite what no longer holds or leave it as it is, and commit it. A commit of one item says its words match the code.",
        ],
        next: ["review pull r_8f2k3a --item i_banner", "review pull r_8f2k3a --item i_retry", 'review commit r_8f2k3a --note "<what changed>"'],
      });
      const many = Array.from({ length: ITEM_PULLS + 1 }, (_, i) => `i_item${i}` as ItemId);
      const bounded = behindTurn(review, many, null);
      expect([bounded.todo, bounded.next.length]).toEqual([
        [
          "6 items read behind the code.",
          "One item at a time: pull it with review pull --item, read its files as the tip has them now, rewrite what no longer holds or leave it as it is, and commit it. A commit of one item says its words match the code.",
          "next names the first 5 items behind the code. review context marks every one.",
        ],
        ITEM_PULLS + 1,
      ]);
    });

    it("gives nothing to do on a settled review", () => {
      expect(contextTurn(review, "author", at({ settled: true, rounds: rounds({ sync: sync([banner]), tighten }) }))).toEqual({ todo: [], next: [] });
    });
  });
});

describe("an Ask", () => {
  const AT = "2026-12-07T10:00:00.000Z";
  const T3_ERROR = "t3 did not answer within 15 s";
  const SENT: Delivery = { state: "sent", at: AT };
  const read = (fields: Partial<ThreadStatus> = {}, idlePolls = 0): T3Reading => ({ kind: "ok", status: { status: "running", activeRunId: "run:1", latestRunId: "run:1", pending: 0, link: null, worktreePath: null, ...fields }, idlePolls, ranSince: true });
  const idle = (idlePolls: number, word = "completed"): T3Reading => read({ status: word, activeRunId: null }, idlePolls);
  const ask = (seq: number, delivery: Delivery = SENT): ChainEntry => ({ kind: "ask", seq, text: "Why 20?", at: AT, delivery });
  const reply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "It matches the API's page size.", by: { kind: "ask" }, at: AT });
  const authorReply = (seq: number): ChainEntry => ({ kind: "reply", seq, text: "Named it PAGE_SIZE.", by: { kind: "author", thread: 1 as ThreadN }, at: AT });
  const request = (seq: number, round: number | null): ChainEntry => ({ kind: "request", seq, text: "Name the limit.", round: round as RoundN | null, at: AT });
  const STARTED = { kind: "started", thread: "f0000000-0000-4000-8000-000000000001" as ThreadId, link: null } as const;
  const NONE = { kind: "none", error: null } as const;

  it("names each status from the delivery, the answer and the thread's run, with blocked for a thread that waits on the user", () => {
    const owed = [ask(1)];
    const answered = [ask(1), reply(2)];
    expect([
      askStatus(NONE, [request(1, null)], null, false),
      askStatus(NONE, [ask(1, { state: "waiting" })], null, false),
      askStatus(STARTED, [ask(1, { state: "failed", error: T3_ERROR })], null, false),
      askStatus(STARTED, owed, null, false),
      askStatus(STARTED, owed, read(), false),
      askStatus(STARTED, owed, { kind: "unreachable" }, false),
      askStatus(STARTED, owed, read({ status: "completed", activeRunId: null, pending: 1 }, 2), false),
      askStatus(STARTED, owed, idle(1), false),
      askStatus(STARTED, owed, idle(2), false),
      askStatus(STARTED, owed, idle(2, "failed"), false),
      askStatus(STARTED, owed, { kind: "gone" }, false),
      askStatus(STARTED, answered, idle(2, "failed"), false),
      askStatus(STARTED, owed, read(), true),
      askStatus(STARTED, answered, read(), true),
      // The author's reply answers no Ask.
      askStatus(STARTED, [ask(1), authorReply(2)], idle(2), false),
    ]).toEqual([
      null,
      { kind: "sending" },
      { kind: "unsent", error: T3_ERROR },
      { kind: "working" },
      { kind: "working" },
      { kind: "working" },
      { kind: "blocked" },
      { kind: "working" },
      { kind: "stopped" },
      { kind: "failed" },
      { kind: "lost" },
      { kind: "answered" },
      { kind: "stopped" },
      { kind: "answered" },
      { kind: "stopped" },
    ]);
  });

  it("is retried when unsent, stopped, failed or lost, and not while it is sent, at work, blocked or answered", () => {
    const all: AskStatus[] = [
      { kind: "sending" },
      { kind: "unsent", error: T3_ERROR },
      { kind: "working" },
      { kind: "blocked" },
      { kind: "stopped" },
      { kind: "failed" },
      { kind: "lost" },
      { kind: "answered" },
    ];
    expect(all.map((status) => [status.kind, roundRetries(status), roundAtRest(status)])).toEqual([
      ["sending", false, false],
      ["unsent", true, false],
      ["working", false, false],
      ["blocked", false, false],
      ["stopped", true, true],
      ["failed", true, true],
      ["lost", true, true],
      ["answered", false, false],
    ]);
  });

  it("is taken up again by letting a lost thread go, and by sending the latest Ask once more on Retry when T3 took it", () => {
    const refused: Delivery = { state: "failed", error: T3_ERROR };
    expect([
      askRevival({ kind: "stopped" }, [ask(1)], false),
      askRevival({ kind: "lost" }, [ask(1)], false),
      askRevival({ kind: "stopped" }, [ask(1)], true),
      askRevival({ kind: "lost" }, [ask(1), ask(2)], true),
      askRevival({ kind: "unsent", error: T3_ERROR }, [ask(1), ask(2, refused)], true),
      askRevival({ kind: "unsent", error: "t3 refused the start" }, [ask(1, { state: "waiting" })], true),
    ]).toEqual([
      { dropThread: false, resend: null },
      { dropThread: true, resend: null },
      { dropThread: false, resend: 1 },
      { dropThread: true, resend: 2 },
      { dropThread: false, resend: null },
      { dropThread: false, resend: null },
    ]);
  });

  it("stands with T3 as its first refused Ask, else a failed start, else its first waiting Ask, else its latest", () => {
    const refused: Delivery = { state: "failed", error: T3_ERROR };
    const later: Delivery = { state: "sent", at: "2026-12-07T11:00:00.000Z" };
    expect([
      askDelivery(NONE, [request(1, null)]),
      askDelivery(NONE, [ask(1, { state: "waiting" })]),
      askDelivery({ kind: "none", error: "t3 refused the start" }, [ask(1, { state: "waiting" })]),
      askDelivery(STARTED, [ask(1, refused), ask(2, { state: "waiting" })]),
      askDelivery(STARTED, [ask(1), reply(2), ask(3, { state: "waiting" }), ask(4, { state: "waiting" })]),
      askDelivery(STARTED, [ask(1), reply(2), ask(3, later)]),
    ]).toEqual([null, { state: "waiting" }, { state: "failed", error: "t3 refused the start" }, refused, { state: "waiting" }, later]);
  });

  it("owes an answer to every Ask since the Ask thread's last reply, oldest first, and the author's reply answers none", () => {
    const seqs = (entries: ChainEntry[]): number[] => asksOwed(entries).map((owed) => owed.seq);
    expect([
      seqs([request(1, null)]),
      seqs([ask(1)]),
      seqs([ask(1), reply(2)]),
      seqs([ask(1), reply(2), ask(3), ask(4)]),
      seqs([ask(1), ask(2), reply(3)]),
      seqs([ask(1), authorReply(2)]),
      seqs([ask(1), request(2, null)]),
    ]).toEqual([[], [1], [], [3, 4], [], [1], [1]]);
  });

  it("leaves its chain working while it is sent, at work or blocked, and open when unsent, stopped, failed or lost", () => {
    const entries = [ask(1)];
    const all: AskStatus[] = [
      { kind: "sending" },
      { kind: "working" },
      { kind: "blocked" },
      { kind: "unsent", error: T3_ERROR },
      { kind: "stopped" },
      { kind: "failed" },
      { kind: "lost" },
    ];
    expect(all.map((status) => chainState({ approvedAt: null, entries }, null, status))).toEqual(["working", "working", "working", "open", "open", "open", "open"]);
    expect(chainState({ approvedAt: null, entries: [ask(1), reply(2)] }, null, { kind: "answered" })).toBe("waiting");
    expect(chainState({ approvedAt: AT, entries }, null, { kind: "working" })).toBe("approved");
  });

  it("waits on the user once a reply is last, whoever wrote it, and otherwise goes by the user's latest request or Ask", () => {
    const facts = (...entries: ChainEntry[]): ChainFacts => ({ approvedAt: null, entries });
    const withdrawn: ChainEntry = { kind: "comment", seq: 2, text: "Name the limit.", at: AT };
    expect([
      // An unsent request, then an Ask the Ask thread answered.
      chainState(facts(request(1, null), ask(2), reply(3)), null, { kind: "answered" }),
      // A request at work in a round, then an Ask the Ask thread answered.
      chainState(facts(request(1, 1), ask(2), reply(3)), { kind: "working" }, { kind: "answered" }),
      // An answered Ask, then a new request not sent yet.
      chainState(facts(ask(1), reply(2), request(3, null)), null, { kind: "answered" }),
      // A request at work, then one taken out of the open round, which is a comment now.
      chainState(facts(request(1, 1), withdrawn), { kind: "working" }, null),
      // The author's reply, then an Ask after it.
      chainState(facts(request(1, 1), authorReply(2)), { kind: "answered" }, null),
      chainState(facts(request(1, 1), authorReply(2), ask(3)), { kind: "answered" }, { kind: "working" }),
      // The latest of a request and an Ask decides.
      chainState(facts(request(1, 1), ask(2)), { kind: "working" }, { kind: "stopped" }),
      chainState(facts(ask(1), request(2, 1)), { kind: "working" }, { kind: "stopped" }),
      chainState(facts(ask(1), request(2, null)), null, { kind: "working" }),
    ]).toEqual(["waiting", "waiting", "open", "working", "waiting", "working", "open", "working", "open"]);
  });

  it("titles its thread COMM - and the start of the user's words, on one line", () => {
    expect([askTitle("Why is\n\n  b 20? "), askTitle("w".repeat(73)), askTitle("w".repeat(74))]).toEqual(["COMM - Why is b 20?", `COMM - ${"w".repeat(73)}`, `COMM - ${"w".repeat(72)}…`]);
  });

  const review = "r_8f2k3a" as ReviewId;
  const item = "app-constants" as ItemId;

  it("marks an Ask on a chain on its first line, quotes the selection and the question, and closes like the other messages", () => {
    const about = { kind: "section", item, section: "summary", quote: "b is 20 now" } as const;
    expect(formatAskMessage({ review, chain: 4 as ChainN, about, sections: [], question: "Why 20?\nNot 25?", cli: "C:\\Apps\\review\\cli.js", home: "D:\\review-home" }).split("\n")).toEqual([
      "[review] review r_8f2k3a · chain 4 · ask",
      'The user selected this under "What it does" in item app-constants:',
      "",
      "> b is 20 now",
      "",
      "They ask:",
      "",
      "> Why 20?",
      "> Not 25?",
      "",
      "Handle with the use-review skill: run `review context r_8f2k3a`.",
      'If `review` is not on your PATH, run it as `node "C:\\Apps\\review\\cli.js"`.',
      "Set REVIEW_HOME=D:\\review-home on every review command.",
    ]);
  });

  it("says where a diff's selection is, or that the Ask is about an item or the review as a whole", () => {
    const diff = { kind: "diff", item, diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 3 } }, quote: "export const b = 20;" } as const;
    expect(formatAskMessage({ review, chain: 1 as ChainN, about: diff, sections: [], question: "Why?", cli: null, home: null })).toBe(
      "[review] review r_8f2k3a · chain 1 · ask\nThe user selected this in the diff of `src/app.ts`, lines 2 to 3 as the tip has them, in item app-constants:\n\n> export const b = 20;\n\nThey ask:\n\n> Why?\n\nHandle with the use-review skill: run `review context r_8f2k3a`.",
    );
    expect(formatAskMessage({ review, chain: 2 as ChainN, about: { kind: "item", item }, sections: [], question: "Why?", cli: null, home: null })).toBe(
      "[review] review r_8f2k3a · chain 2 · ask\nThe user asks about item app-constants as a whole:\n\n> Why?\n\nHandle with the use-review skill: run `review context r_8f2k3a`.",
    );
    expect(formatAskMessage({ review, chain: 3 as ChainN, about: { kind: "review" }, sections: null, question: "Why?", cli: null, home: null })).toBe(
      "[review] review r_8f2k3a · chain 3 · ask\nThe user asks about the review as a whole:\n\n> Why?\n\nHandle with the use-review skill: run `review context r_8f2k3a`.",
    );
  });

  it("tells a thread its review was settled on a line that names the chain", () => {
    expect(formatAskSettledMessage(review, 4 as ChainN)).toBe(
      "[review] review r_8f2k3a · chain 4 · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.",
    );
  });
});

describe("snippetInFile", () => {
  const FILE = ["export function reasonOf(error: SaveError): string | null {", "  if (error.body === null) {", "    return null;", "  }", "", "  return error.body.reason;", "}", ""].join("\n");

  it("takes whole lines that are next to each other in the file", () => {
    // An exact copy.
    expect(snippetInFile("  if (error.body === null) {\n    return null;\n  }", FILE)).toBe(true);
    // The indentation every line shares, taken off.
    expect(snippetInFile("if (error.body === null) {\n  return null;\n}", FILE)).toBe(true);
    // More shared indentation than the file has, as a snippet pasted into a list would carry.
    expect(snippetInFile("      if (error.body === null) {\n        return null;\n      }", FILE)).toBe(true);
    // CRLF line endings and spaces after a line's end, in the snippet or in the file.
    expect(snippetInFile("  if (error.body === null) {  \r\n    return null;\t\r\n  }\r\n", FILE)).toBe(true);
    expect(snippetInFile("    return null;\n  }", FILE.replaceAll("\n", " \r\n"))).toBe(true);
    // A lone CR ends a line too, as old Mac files have it.
    expect(snippetInFile("    return null;\n  }", FILE.replaceAll("\n", "\r"))).toBe(true);
    expect(snippetInFile("  if (error.body === null) {\r    return null;\r  }", FILE)).toBe(true);
    // A blank line inside, and blank lines around.
    expect(snippetInFile("\n\n  }\n\n  return error.body.reason;\n}\n\n", FILE)).toBe(true);
    expect(snippetInFile("return null;", FILE)).toBe(true);
    expect(snippetInFile(FILE, FILE)).toBe(true);
  });

  it("refuses lines the file doesn't have as written", () => {
    // A fragment of a line.
    expect(snippetInFile("error.body === null", FILE)).toBe(false);
    expect(snippetInFile("  if (error.body === null) {\n    return null", FILE)).toBe(false);
    // Two lines of the file that are not next to each other.
    expect(snippetInFile("  if (error.body === null) {\n  return error.body.reason;", FILE)).toBe(false);
    // One line indented differently from the file, against the others.
    expect(snippetInFile("  if (error.body === null) {\n  return null;\n  }", FILE)).toBe(false);
    // An ellipsis is a line the file doesn't have.
    expect(snippetInFile("  if (error.body === null) {\n    …\n  }", FILE)).toBe(false);
    expect(snippetInFile("  if (error.body === null) {\n    // ...\n  }", FILE)).toBe(false);
    // A line that is not there, and a blank line the file lacks.
    expect(snippetInFile("    return undefined;", FILE)).toBe(false);
    expect(snippetInFile("    return null;\n\n  }", FILE)).toBe(false);
    // Nothing but blank lines is no code.
    expect(snippetInFile(" \n\n", FILE)).toBe(false);
    expect(snippetInFile("return null;", "")).toBe(false);
  });

  it("takes line 1 of a file that starts with a byte order mark, and a snippet that starts with one", () => {
    const LINE_1 = "export function reasonOf(error: SaveError): string | null {";
    expect(snippetInFile(LINE_1, `\uFEFF${FILE}`)).toBe(true);
    expect(snippetInFile(`${LINE_1}\n  if (error.body === null) {`, `\uFEFF${FILE}`)).toBe(true);
    expect(snippetInFile(`\uFEFF${LINE_1}`, FILE)).toBe(true);
    expect(snippetInFile(`\uFEFF${LINE_1}`, `\uFEFF${FILE}`)).toBe(true);
    // One mark is taken off. A second one is a character line 1 doesn't have.
    expect(snippetInFile(LINE_1, `\uFEFF\uFEFF${FILE}`)).toBe(false);
    expect(snippetInFile(`\uFEFF\uFEFF${LINE_1}`, FILE)).toBe(false);
  });

  it("finds lines that start at the last of the many places the file has the snippet's first line", () => {
    // Fifty loops open with the same line, each indented one space more than the one before. Only the last holds `keep`.
    const loop = (n: number, body: string) => [`${" ".repeat(n)}for (const row of rows) {`, `${" ".repeat(n)}  ${body}`, `${" ".repeat(n)}}`];
    const file = [...Array.from({ length: 49 }, (_, n) => loop(n, `skip(${n});`)), loop(49, "keep(row);")].flat().join("\n");
    expect(snippetInFile("for (const row of rows) {\n  keep(row);\n}", file)).toBe(true);
    expect(snippetInFile("for (const row of rows) {\n  skip(48);\n}", file)).toBe(true);
    // No loop of the file goes on this way, and none closes straight after it opens.
    expect(snippetInFile("for (const row of rows) {\n  drop(row);\n}", file)).toBe(false);
    expect(snippetInFile("for (const row of rows) {\n}", file)).toBe(false);
  });
});

describe("a disposable thread", () => {
  const AT = "2026-12-07T10:00:00.000Z";
  const THREAD = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const LINK = `https://app.t3.codes/threads/fake/${THREAD}`;
  const review = "r_8f2k3a" as ReviewId;
  const item = "app-constants" as ItemId;
  const comment = (seq: number, text = "Is 20 right?"): ChainEntry => ({ kind: "comment", seq, text, at: AT });

  it("is none before Discuss in T3, starting until T3 answers, then started with its link once read, or failed with the reason", () => {
    expect([
      disposableThread({ at: null, thread: null, link: null, error: null }),
      disposableThread({ at: AT, thread: null, link: null, error: null }),
      disposableThread({ at: AT, thread: THREAD, link: null, error: null }),
      disposableThread({ at: AT, thread: THREAD, link: LINK, error: null }),
      disposableThread({ at: AT, thread: null, link: null, error: "t3 did not answer within 15 s" }),
    ]).toEqual([
      { kind: "none" },
      { kind: "starting" },
      { kind: "started", link: null },
      { kind: "started", link: LINK },
      { kind: "failed", error: "t3 did not answer within 15 s" },
    ]);
  });

  it("titles its thread DISP - and the start of the chain's first words, cut as an Ask's title is", () => {
    expect([discussTitle("Is 20\n\n  right? "), discussTitle("w".repeat(73)), discussTitle("w".repeat(74))]).toEqual(["DISP - Is 20 right?", `DISP - ${"w".repeat(73)}`, `DISP - ${"w".repeat(72)}…`]);
  });

  it("is told where to read the tip's code, from a checkout, from git, or that git can't read the repository now", () => {
    expect([
      readInText({ kind: "checkout", path: "C:\\repo" }, "feature"),
      readInText({ kind: "git", tipSha: "a1b2c3d" }, "feature"),
      readInText({ kind: "unknown", reason: "The folder is gone." }, "feature"),
    ]).toEqual([
      "Read in C:\\repo, which has feature out. Change no file.",
      "No checkout has feature out. Read files as the tip has them with `git show a1b2c3d:<path>` and `git grep <pattern> a1b2c3d`. Change no file.",
      "Git can't read the repository now: The folder is gone. Run review context again before you read code. Change no file.",
    ]);
  });

  const message = (fields: Partial<Parameters<typeof formatDiscussMessage>[0]> = {}) =>
    formatDiscussMessage({
      review,
      chain: 4 as ChainN,
      about: { kind: "section", item, section: "summary", quote: "b is 20 now" },
      itemTitle: "Constants grow a fourth",
      sections: [],
      entries: [comment(1)],
      readIn: "Read in C:\\repo, which has feature out. Change no file.",
      cli: "C:\\Apps\\review\\cli.js",
      home: "D:\\review-home",
      ...fields,
    }).split("\n");

  it("marks a discussion on its first line, quotes the selection and the chain with who wrote each entry, and gives the rules", () => {
    const entries: ChainEntry[] = [
      { kind: "request", seq: 1, text: "Name the limit.", round: 1 as RoundN, at: AT },
      { kind: "reply", seq: 2, text: "Named it PAGE_SIZE.", by: { kind: "author", thread: 2 as ThreadN }, at: AT },
      { kind: "ask", seq: 3, text: "Why 20?\nNot 25?", at: AT, delivery: { state: "sent", at: AT } },
      { kind: "reply", seq: 4, text: "It matches the API.", by: { kind: "ask" }, at: AT },
      comment(5, "Let's talk."),
    ];
    expect(message({ entries })).toEqual([
      "[review] review r_8f2k3a · chain 4 · discuss",
      "The user wants to talk this chain through with you before they decide what to ask for.",
      "",
      'The chain is about item app-constants, "Constants grow a fourth".',
      'The user selected this under "What it does" in item app-constants:',
      "",
      "> b is 20 now",
      "",
      "The chain so far, oldest first:",
      "",
      "The user asked for a change:",
      "",
      "> Name the limit.",
      "",
      "Thread 2, the review's author, replied:",
      "",
      "> Named it PAGE_SIZE.",
      "",
      "The user asked:",
      "",
      "> Why 20?",
      "> Not 25?",
      "",
      "The chain's Ask thread answered:",
      "",
      "> It matches the API.",
      "",
      "The user commented:",
      "",
      "> Let's talk.",
      "",
      "Read in C:\\repo, which has feature out. Change no file.",
      "",
      ...discussRules(review),
      "",
      "Handle with the use-review skill: talk with the user in this thread.",
      'If `review` is not on your PATH, run it as `node "C:\\Apps\\review\\cli.js"`.',
      "Set REVIEW_HOME=D:\\review-home on every review command.",
    ]);
    expect(discussRules(review)).toEqual([
      "This thread is for talk. Change no code, and write nothing to the review.",
      "What the user decides reaches the code through a request they write in revdoc.",
      "The user settles this thread themselves, so leave it open.",
      "`review context r_8f2k3a` reads the chain again.",
    ]);
  });

  it("says what a chain about a diff, an item, an item that was removed or the review is about", () => {
    const diff = { kind: "diff", item, diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 3 } }, quote: "export const b = 20;" } as const;
    expect(message({ about: diff }).slice(3, 8)).toEqual([
      'The chain is about item app-constants, "Constants grow a fourth".',
      "The user selected this in the diff of `src/app.ts`, lines 2 to 3 as the tip has them, in item app-constants:",
      "",
      "> export const b = 20;",
      "",
    ]);
    expect([
      message({ about: { kind: "item", item } })[3],
      message({ about: { kind: "item", item }, itemTitle: null })[3],
      message({ about: { kind: "review" }, itemTitle: null })[3],
    ]).toEqual(['The chain is about item app-constants, "Constants grow a fourth" as a whole.', "The chain is about item app-constants as a whole.", "The chain is about the review as a whole."]);
  });

  it("quotes the newest entries that fit, always the newest, and says how many earlier ones are left out", () => {
    const long = (seq: number, letter: string) => comment(seq, letter.repeat(DISCUSS_QUOTE_MAX / 2));
    const two = message({ entries: [long(1, "a"), long(2, "b"), long(3, "c"), comment(4, "Short.")] });
    expect(two.slice(8, 12)).toEqual(["The chain so far, oldest first:", "", "2 earlier entries are left out here. `review context r_8f2k3a` prints the whole chain.", ""]);
    // The selection, then the two newest.
    expect(two.filter((line) => line.startsWith(">")).map((line) => line.slice(0, 4))).toEqual(["> b ", "> cc", "> Sh"]);
    const one = message({ entries: [comment(1, "x"), long(2, "a"), long(3, "b")] });
    expect(one[10]).toBe("1 earlier entry is left out here. `review context r_8f2k3a` prints the whole chain.");
    // Every entry that fits is quoted, and nothing is said of one left out.
    expect(message({ entries: [long(1, "a"), comment(2, "x")] }).some((line) => line.includes("left out"))).toBe(false);
  });
});

describe("CALLS", () => {
  it("lets each kind of thread run each command, or says why not and whether before a settled review's refusal", () => {
    const cell = (rule: CallRule) => rule.kind === "through" ? "through" : `${rule.beforeSettled ? "first" : "after settled"}: ${rule.message}`;
    const read = Object.fromEntries(Object.entries(CALLS).map(([command, row]) => [command, Object.fromEntries(Object.entries(row).map(([caller, rule]) => [caller, cell(rule)]))]));
    const talk = `first: ${DISCUSS_WRITES_NOTHING}`;
    const dive = `after settled: ${DIVE_WRITES_NO_ITEM}`;
    const ask = `after settled: ${ASK_WRITES_NO_ITEM}`;
    expect([talk, dive, ask]).toEqual([
      "first: This thread is for talk, so it writes nothing to the review: the user asks for a change by writing a request in revdoc.",
      "after settled: A dive's thread answers a question. It writes no item.",
      "after settled: An Ask's thread answers a question in its chain with review reply. It changes no code and writes no item.",
    ]);
    expect(read).toEqual({
      context: { author: "through", thread: "through", dive: "through", ask: "through", disposable: "through", unknown: "through" },
      validate: { author: "through", thread: "through", dive: "through", ask: "through", disposable: "through", unknown: "through" },
      commit: { author: "through", thread: "through", dive, ask, disposable: talk, unknown: "through" },
      remove: { author: "through", thread: "through", dive, ask, disposable: talk, unknown: "through" },
      reply: { author: "through", thread: "through", dive: "through", ask: "through", disposable: talk, unknown: "through" },
      ask: { author: "through", thread: "through", dive: "through", ask: "through", disposable: talk, unknown: "through" },
      dive: { author: "through", thread: "through", dive: "through", ask: "through", disposable: talk, unknown: "through" },
    });
  });
});
