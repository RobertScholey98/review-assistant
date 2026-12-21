import { describe, expect, it } from "vitest";
import type { SessionQuestion } from "../../src/core/bridge/session";
import type { AssignmentView, Lease } from "../../src/core/coordination/types";
import type { FileView, ReviewView, ThreadN } from "../../src/core/types";
import { answersFor, batchBlocked, batchKey, batchProblem, fileApproved, forThread, needsInput, pendingEntries, sessionsOf, writeBlocked } from "../../src/renderer/progress/model";

function review(): ReviewView {
  return {
    review: { id: "review", tip: "feature", settledAt: null }, tipCheckout: "/repo", ownership: "mine",
    git: { kind: "ok", tipSha: "start" },
    rounds: { open: [{ chain: 1, words: "Repeated words…" }] },
    itemChains: [{ n: 1, entries: [{ kind: "request", seq: 1, text: "Repeated words but a new ending", round: null }] }],
    chains: [], threads: [],
  } as unknown as ReviewView;
}

describe("review progress", () => {
  it("rechecks the actual pending log even if the visible row and total are unchanged", () => {
    const key = batchKey(review());
    expect(batchProblem(key, review())).toBeNull();
    const current = review();
    const chain = current.itemChains[0]!;
    expect(batchProblem(key, { ...current, itemChains: [{ ...chain, entries: [{ kind: "request", seq: 2, text: "Repeated words but a new ending", at: "later", round: null }] }] })).toMatch(/changed/);
    expect(batchProblem(key, { ...current, git: { kind: "ok", tipSha: "other", baseSha: "first", mergeBase: "first" } })).toMatch(/changed/);
    expect(batchProblem(key, { ...current, rounds: { open: [], underway: [] } })).toMatch(/No pending changes/);
    expect(batchProblem(key, { ...current, ownership: "peer" })).toMatch(/someone else/);
    expect(batchBlocked({ ...current, review: { ...current.review, settledAt: "today" } })).toMatch(/settled/);
  });

  it("leaves withdrawn phrases out of a partly withdrawn message", () => {
    const current = review();
    const chain = current.itemChains[0]!;
    const parts = [{ seq: 1, quote: "Repeated words", state: "withdrawn" }, { seq: 1, quote: "a new ending", state: "open" }];
    const next = { ...current, itemChains: [{ ...chain, parts }] } as unknown as ReviewView;
    const words = pendingEntries(next)[0]!.words;
    expect(words).not.toContain("Repeated words");
    expect(words).toContain("a new ending");
    expect(batchKey(next)).not.toBe(batchKey(current));
  });

  it("previews every unsent request even when several belong to one conversation", () => {
    const current = review();
    const chain = current.itemChains[0]!;
    const entries = pendingEntries({ ...current, itemChains: [{ ...chain, entries: [...chain.entries,
      { kind: "comment", seq: 2, text: "Not a request", at: "later" },
      { kind: "request", seq: 3, text: "Second request", at: "later", round: null },
    ] }] });
    expect(entries.map((e) => e.words)).toEqual(["Repeated words but a new ending", "Second request"]);
  });

  it("protects the current checkout but allows the holder to reconcile its own uncertain writer", () => {
    const lease: Lease = { holder: { kind: "assignment", id: 4 }, checkout: "/repo", state: "unknown", reason: "Round 3", since: "today" };
    const current = { ...review(), coordination: { assignments: [], writers: {}, leases: [lease] } };
    expect(batchBlocked(current)).toMatch(/may still be writing/);
    expect(writeBlocked(current, 3)).toContain("A fix writer");
    expect(writeBlocked(current, 4)).toBeNull();
    expect(batchBlocked({ ...current, tipCheckout: "/different" })).toBeNull();
    expect(batchBlocked({ ...current, tipCheckout: null })).toMatch(/check out feature/i);
    expect(writeBlocked({ ...current, coordination: { ...current.coordination, leases: [{ ...lease, holder: { kind: "operation", id: 4 } }] } }, 4)).toMatch(/Another operation/);
  });

  it("keeps private sessions without a thread, gives input priority and avoids duplicate numbered sessions", () => {
    const view = {
      sessions: [
        { key: "learn", role: "learn", at: "later", pending: 0 },
        { key: "q", role: "question", at: "earlier", pending: 1 },
        { key: "fix", role: "fix", at: "latest", thread: 1, pending: 0 },
      ],
      threads: [{ n: 1, hasActivity: true }, { n: 2, hasActivity: true, phase: { kind: "closed" } }, { n: 3 }],
    } as unknown as ReviewView;
    const sessions = sessionsOf(view);
    expect(sessions.map((s) => s.key)).toEqual(["q", "fix", "learn", "thread/2"]);
    expect(forThread(sessions, 1 as ThreadN)).toEqual({ kind: "session", key: "fix" });
    expect(forThread(sessions, null)).toBeUndefined();
    expect(needsInput({ state: "working" } as AssignmentView, "blocked")).toBe(true);
    expect(needsInput({ state: "working" } as AssignmentView, "working")).toBe(false);
    expect(needsInput({ state: "unknown" } as AssignmentView)).toBe(true);
  });

  it("counts whole-file decisions at this fingerprint only and honours server coverage first", () => {
    const file = { path: "a", fingerprint: "v1" } as FileView;
    const mark = { kind: "file", path: "a", value: "all", fingerprint: "v1" } as const;
    expect(fileApproved(file, mark)).toBe(true);
    expect(fileApproved({ ...file, fingerprint: "v2" }, mark)).toBe(false);
    expect(fileApproved({ ...file, coverage: { approved: false } } as FileView, mark)).toBe(false);
  });
});

describe("private input", () => {
  const q: SessionQuestion = {
    id: "topic", question: "Which?", header: "Topic", multiple: false, custom: false, required: true,
    options: [{ label: "One", description: "", value: "1" }, { label: "Two", description: "", value: "2" }],
  };

  it("requires an offered value for a restricted question and omits unanswered optional fields", () => {
    expect(answersFor([q], new Map())).toBeNull();
    expect(answersFor([q], new Map([[q.id, { choices: ["One"], custom: "other" }]]))).toBeNull();
    expect(answersFor([q], new Map([[q.id, { choices: ["1", "2"], custom: "" }]]))).toBeNull();
    expect(answersFor([q, { ...q, id: "extra", required: false }], new Map([[q.id, { choices: ["2"], custom: "" }]]))).toEqual({ topic: "2" });
  });

  it("sends multi-select values as arrays, accepts custom answers only where offered and drops stale question IDs", () => {
    const answers = answersFor([{ ...q, multiple: true, custom: true }, { ...q, id: "why", custom: true }], new Map([
      ["old", { choices: [], custom: "other session" }],
      ["topic", { choices: ["1", "2"], custom: " Third " }],
      ["why", { choices: [], custom: "Details" }],
    ]));
    expect(answers).toEqual({ topic: ["1", "2", "Third"], why: "Details" });
    expect(answersFor([{ ...q, custom: true }], new Map([[q.id, { choices: [], custom: "  " }]]))).toBeNull();
    expect(answersFor([], new Map())).toBeNull();
  });
});
