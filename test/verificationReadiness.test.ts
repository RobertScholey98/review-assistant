import { describe, expect, it } from "vitest";
import type { ChainView, FileView, GitState, ItemId, ItemListing, ListedChain, ReviewId, ReviewView, ThreadView, WorkspaceMark } from "../src/core/types";
import { readiness, type ReadinessFacts, type TestRun, type TestStanding, type VerificationView } from "../src/core/verification";

const HEAD = "a".repeat(40);
const A = "telematics" as ItemId;
const B = "permissions" as ItemId;

const item = (id: ItemId, state: "approved" | "none" | "stale" = "approved"): ItemListing =>
  ({ id, title: String(id), approval: state === "none" ? { state } : { state, at: "2026-01-01T00:00:00Z" } }) as ItemListing;
const file = (path: string, approved = true, over: object = {}): FileView =>
  ({ path, fingerprint: `${path}@1`, coverage: { approved, changed: false, total: 1, covered: 1, gaps: [], unmapped: false, selection: "all", ...over } }) as unknown as FileView;
const chain = (n: number, state: ChainView["state"], anchor: object = { kind: "review" }): ChainView => ({ n, state, anchor }) as unknown as ChainView;
const thread = (n: number, over: object): ThreadView => ({ n, title: `thread ${n}`, scope: { kind: "review", purpose: "rounds" }, phase: { kind: "started" }, work: null, ...over }) as unknown as ThreadView;

const run = (over: Partial<TestRun> = {}): TestRun => ({
  id: "run", plan: "test", steps: [], revision: { folder: "/repo", branch: "main", head: HEAD, inputs: "clean", uncommitted: 0 },
  outcome: "passed", exitCode: 0, detail: null, changedDuringRun: false, startedAt: "", finishedAt: "", log: "", ...over,
});
const standing = (over: Partial<TestStanding> = {}): TestStanding => ({ plan: "test", offered: true, required: true, run: run(), stale: [], ...over });
const verified = (...tests: TestStanding[]): VerificationView => ({
  target: { id: "demo" as ReviewId, folder: "/repo", branch: "main", head: HEAD },
  checkout: { kind: "ok", revision: run().revision, reason: null },
  plans: [], planProblem: null, tests, service: null,
});

type Over = { review?: Partial<ReviewView>; marks?: WorkspaceMark[]; verification?: VerificationView | null; work?: ReadinessFacts["work"] };
const complete = { git: { kind: "ok", baseSha: "b", mergeBase: "b", tipSha: HEAD }, items: [item(A), item(B)], files: [file("a.ts"), file("b.ts")], threads: [], rounds: { open: [], underway: [] }, chains: [], itemChains: [], sync: { behind: 0, uncovered: 0, round: null }, tighten: null };
const ask = ({ review, marks = [], verification = verified(standing()), work }: Over = {}) =>
  readiness({ review: { ...complete, ...review } as unknown as ReadinessFacts["review"], marks, verification, ...(work === undefined ? {} : { work }) });
const codes = (over: Over): string[] => ask(over).blockers.map((b) => b.code);

describe("readiness", () => {
  it("is ready when everything current is approved and the tests passed on it, whatever private notes and reading marks say", () => {
    expect(ask()).toEqual({ ready: true, blockers: [] });
    const marks: WorkspaceMark[] = [{ kind: "note", item: A, value: "ask about permissions" }, { kind: "read", item: B, value: false }, { kind: "park", item: A, value: false }];
    expect(ask({ marks, review: { chains: [chain(1, "approved")], threads: [thread(1, {}), thread(2, { phase: { kind: "closed" } })] } }).ready).toBe(true);
    // Archiving is a separate step, and the running application isn't evidence either way.
    expect(ask({ review: { review: { settledAt: null } } as unknown as Partial<ReviewView> }).ready).toBe(true);
  });

  const one: readonly (readonly [string, Over, object])[] = [
    ["an item with no verdict", { review: { items: [item(A), item(B, "none")] } }, { code: "item_unapproved", item: B }],
    ["an item approved before it changed", { review: { items: [item(A, "stale"), item(B)] } }, { code: "item_changed", item: A }],
    ["a parked item, though approved", { marks: [{ kind: "park", item: B, value: true }] }, { code: "item_parked", item: B }],
    ["a file with a block left", { review: { files: [file("a.ts"), file("b.ts", false)] } }, { code: "file_unapproved", path: "b.ts" }],
    ["a file that changed since", { review: { files: [file("a.ts", false, { changed: true })] } }, { code: "file_changed", path: "a.ts" }],
    ["a request nobody took up", { review: { chains: [chain(3, "open")] } }, { code: "conversation_open", chain: 3 }],
    ["a conversation an agent works on", { review: { itemChains: [chain(4, "working", { kind: "item", item: A }) as unknown as ListedChain] } }, { code: "conversation_working", chain: 4, item: A }],
    ["a reply to look at", { review: { chains: [chain(5, "waiting")] } }, { code: "conversation_waiting", chain: 5 }],
    ["a round underway", { review: { rounds: { open: [], underway: [{ n: 2, status: { kind: "working" }, chains: [] }] } } as unknown as Partial<ReviewView> }, { code: "round_open", round: 2 }],
    ["a sync round that failed", { review: { sync: { behind: 0, uncovered: 0, round: { n: 6, status: { kind: "failed" } } } } as unknown as Partial<ReviewView> }, { code: "round_open", round: 6 }],
    ["a thread with commits the tip lacks", { review: { threads: [thread(7, { work: { state: "ahead" } })] } }, { code: "thread_open", thread: 7 }],
    ["a thread that couldn't start", { review: { threads: [thread(8, { phase: { kind: "start_failed", error: "" } })] } }, { code: "thread_open", thread: 8 }],
    ["an assignment that still runs", { work: [{ id: "x", title: "Validation fix is running", item: A }] }, { code: "work_open", item: A }],
    ["a question that waits", { review: { attention: [{ id: "q", title: "Which report?", detail: "", at: "", kind: "question" }] } }, { code: "attention" }],
    ["no checkout", { verification: null }, { code: "tests_unavailable" }],
    ["no test command", { verification: verified() }, { code: "tests_missing" }],
    ["tests that never ran", { verification: verified(standing({ run: null })) }, { code: "tests_not_run", plan: "test" }],
    ["tests that run now", { verification: verified(standing({ run: run({ outcome: "running" }) })) }, { code: "tests_running" }],
    ["tests that failed", { verification: verified(standing({ run: run({ outcome: "failed", detail: "exit 1" }) })) }, { code: "tests_failed", message: "exit 1" }],
    ["tests the user stopped", { verification: verified(standing({ run: run({ outcome: "stopped" }) })) }, { code: "tests_failed" }],
    ["tests that passed on an earlier commit", { verification: verified(standing({ stale: ["commit"] })) }, { code: "tests_stale", message: expect.stringContaining("another commit") }],
    ["tests that passed with uncommitted files", { verification: verified(standing({ run: run({ revision: { ...run().revision, uncommitted: 2 } }) })) }, { code: "tests_uncommitted" }],
    ["an optional suite that fails on this code", { verification: verified(standing(), standing({ plan: "test:unit", required: false, run: run({ outcome: "failed" }) })) }, { code: "tests_failed", plan: "test:unit" }],
  ];
  it.each(one)("is blocked by %s, and by that alone", (_, over, blocker) => {
    const { ready, blockers } = ask(over);
    expect(ready).toBe(false);
    expect(blockers).toEqual([expect.objectContaining(blocker)]);
  });

  it("goes by the commit the review shows, not by the one the tests were asked for", () => {
    const moved: GitState = { kind: "ok", baseSha: "b", mergeBase: "b", tipSha: "c".repeat(40) };
    expect(codes({ review: { git: moved } })).toEqual(["tests_stale"]);
    const elsewhere = verified(standing());
    expect(codes({ verification: { ...elsewhere, checkout: { ...elsewhere.checkout, reason: "The checkout has side out." } as VerificationView["checkout"] } })).toEqual(["tests_stale"]);
  });

  it("isn't ready on an unreadable comparison or an empty review", () => {
    expect(codes({ review: { git: { kind: "unavailable", reason: "gone" }, items: [], files: [] } })).toEqual(["comparison_unavailable"]);
    expect(codes({ review: { items: [], files: [] } })).toEqual(["nothing_to_review"]);
  });

  it("takes a whole-file mark only for the exact comparison when the server sends no coverage", () => {
    const bare = { ...file("a.ts"), coverage: undefined } as unknown as FileView;
    const mark = (fingerprint: string, value: "all" | number[]): WorkspaceMark => ({ kind: "file", path: "a.ts", fingerprint, value });
    expect(codes({ review: { files: [bare] }, marks: [mark("a.ts@1", "all")] })).toEqual([]);
    for (const marks of [[], [mark("a.ts@0", "all")], [mark("a.ts@1", [0])]]) expect(codes({ review: { files: [bare] }, marks })).toEqual(["file_unapproved"]);
  });

  it("lists every fact on its own, and drops only the one that was dealt with", () => {
    const facts = (file1: boolean): Over => ({
      review: { items: [item(A, "none"), item(B)], files: [file("a.ts", file1)], itemChains: [{ ...chain(1, "waiting", { kind: "item", item: "removed" as ItemId }), gone: true } as unknown as ListedChain] },
      marks: [{ kind: "park", item: A, value: true }],
      verification: verified(standing({ run: run({ outcome: "failed" }) })),
    });
    const all = ask(facts(false)).blockers;
    expect(all.map((b) => b.code)).toEqual(["item_unapproved", "item_parked", "file_unapproved", "conversation_waiting", "tests_failed"]);
    expect(new Set(all.map((b) => b.key)).size).toBe(all.length);
    expect(all.find((b) => b.chain !== undefined)).not.toHaveProperty("item");
    expect(ask(facts(true)).blockers).toEqual(all.filter((b) => b.code !== "file_unapproved"));
  });
});
