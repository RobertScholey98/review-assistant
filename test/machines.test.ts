import { describe, expect, it } from "vitest";
import {
  approvalOf,
  canSend,
  formatThreadMessage,
  freshnessOf,
  itemStatus,
  nextUnreviewed,
  observe,
  parseMarker,
  tally,
  threadBranch,
  threadPhase,
  threadTitle,
  type Observation,
} from "../src/core/machines";
import type { Approval, ItemId, ReviewId, RunId, ThreadId, ThreadMessage, ThreadN, ThreadSnapshot, ThreadStatus } from "../src/core/types";

const run = (n: number) => `run:${n}` as RunId;

function snapshot(fields: { status?: ThreadStatus; active?: RunId | null; latest?: RunId | null; pending?: number; messages?: ThreadMessage[] }): ThreadSnapshot {
  return {
    thread: {
      threadId: "5a000000-0000-4000-8000-000000000001" as ThreadId,
      projectId: "p",
      title: "T",
      link: "https://example.invalid",
      status: fields.status ?? "completed",
      activeRunId: fields.active ?? null,
      latestRunId: fields.latest ?? null,
      pendingRequestCount: fields.pending ?? 0,
      worktreePath: null,
      branch: null,
    },
    messages: fields.messages ?? [],
  };
}

const seen = (fields: Parameters<typeof snapshot>[0]): Observation => observe(snapshot(fields));
const user = (runId: RunId | null): ThreadMessage => ({ role: "user", runId, text: "do it" });
const assistant = (runId: RunId | null): ThreadMessage => ({ role: "assistant", runId, text: "done" });

describe("threadPhase", () => {
  it("reads the stored state before anything T3 says", () => {
    expect(threadPhase("closed", null, { kind: "missing" })).toEqual({ kind: "closed" });
    expect(threadPhase("starting", null, { kind: "none" })).toEqual({ kind: "starting" });
    expect(threadPhase("start_failed", "t3 is down", { kind: "none" })).toEqual({ kind: "start_failed", error: "t3 is down" });
    expect(threadPhase("start_failed", null, { kind: "none" })).toEqual({ kind: "start_failed", error: "T3 didn't start the thread." });
  });

  it("is queued until a run takes the first message", () => {
    expect(threadPhase("started", null, { kind: "none" }).kind).toBe("queued");
    expect(threadPhase("started", null, seen({ messages: [user(null)] })).kind).toBe("queued");
    expect(threadPhase("started", null, seen({ status: "unknown" })).kind).toBe("queued");
  });

  it("is working in an active run, and asking when that run waits on an answer", () => {
    expect(threadPhase("started", null, seen({ status: "running", active: run(1), latest: run(1), messages: [user(run(1))] })).kind).toBe("working");
    expect(threadPhase("started", null, seen({ status: "running", active: run(1), latest: run(1), pending: 1 })).kind).toBe("asking");
  });

  it("is replied once the run ends, and failed when the thread failed", () => {
    expect(threadPhase("started", null, seen({ latest: run(1), messages: [user(run(1)), assistant(run(1))] })).kind).toBe("replied");
    expect(threadPhase("started", null, seen({ status: "failed", latest: run(1), messages: [user(run(1))] })).kind).toBe("failed");
  });

  it("is queued again when a follow-up waits behind a finished run", () => {
    expect(threadPhase("started", null, seen({ latest: run(1), messages: [user(run(1)), assistant(run(1)), user(null)] })).kind).toBe("queued");
  });

  it("is lost when T3 no longer has the thread", () => {
    expect(threadPhase("started", null, { kind: "missing" }).kind).toBe("lost");
  });

  it("lets a follow-up go only to a thread T3 has", () => {
    expect((["queued", "working", "asking", "replied", "failed"] as const).every(canSend)).toBe(true);
    expect((["starting", "start_failed", "lost", "closed"] as const).some(canSend)).toBe(false);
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
    expect(freshnessOf("b", "a", ["b"])).toBe("pending");
    expect(freshnessOf("b", "a", ["c", null])).toBe("behind");
    expect(freshnessOf(null, "a", [])).toBe("unknown");
    expect(freshnessOf("a", null, [])).toBe("unknown");
  });

  it("puts a thread that needs Rob above one that is working, above his verdict", () => {
    expect(itemStatus(approved, ["working", "failed"])).toBe("failed");
    expect(itemStatus(approved, ["lost"])).toBe("failed");
    expect(itemStatus(approved, ["working", "asking"])).toBe("asking");
    expect(itemStatus(approved, ["replied", "queued"])).toBe("working");
    expect(itemStatus(approved, ["replied"])).toBe("replied");
    expect(itemStatus(approved, [])).toBe("approved");
    expect(itemStatus({ state: "stale", at: "t" }, [])).toBe("stale");
    expect(itemStatus({ state: "none" }, [])).toBe("none");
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

describe("a thread's first message", () => {
  const review = "r_8f2k3a" as ReviewId;
  const n = 4 as ThreadN;

  it("opens with a marker that parses back", () => {
    const text = formatThreadMessage({ review, thread: n, scope: { kind: "item", item: "search-back-position" as ItemId }, message: "  Keep the filter.  ", cli: null, home: null });
    expect(text).toBe("[review] review r_8f2k3a · thread 4 · item search-back-position\nKeep the filter.\n\nHandle with the use-review skill: run `review context r_8f2k3a`.");
    expect(parseMarker(text)).toEqual({ review, thread: n });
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
  });

  it("reads no marker out of other text", () => {
    expect(parseMarker("Please look at [review] review r_8f2k3a · thread 4 · generate")).toBeNull();
    expect(parseMarker("[review] review nope · thread 4 · generate")).toBeNull();
  });

  it("names a worktree's branch by review, scope and thread, and titles the thread", () => {
    expect(threadBranch(review, { kind: "item", item: "basket-card" as ItemId }, n)).toBe("review/r_8f2k3a/basket-card-4");
    expect(threadBranch(review, { kind: "review", purpose: "cover" }, n)).toBe("review/r_8f2k3a/cover-4");
    expect(threadTitle({ kind: "item", item: "basket-card" as ItemId }, "Cards own their heading", "Storefront")).toBe("Cards own their heading");
    expect(threadTitle({ kind: "review", purpose: "generate" }, null, "Storefront")).toBe("Write the review: Storefront");
    expect(threadTitle({ kind: "item", item: "x" as ItemId }, "y".repeat(200), "Storefront")).toHaveLength(80);
  });
});
