import { describe, expect, it } from "vitest";
import type { AssignmentView, Hold, Lease, Recovery, RequestRef, WriterReading } from "../../src/core/coordination/types";
import type { ReviewSession, ReviewView } from "../../src/core/types";
import { attentionRows } from "../../src/renderer/progress/attention";
import { agentLabel, progressLabel, sessionStatus, sessionTitle } from "../../src/renderer/progress/labels";
import { conflictChoices, recoveredResponse, retryAction, retryDescription, retryPlan, workSummary, workTitle } from "../../src/renderer/progress/work";

const ref = { review: "r_abc123", chain: 7, seq: 1 } as RequestRef;
const other = { ...ref, seq: 3 };
const past = { ...ref, seq: 5 };
const task = {
  id: 17, review: ref.review, state: "attention", branch: "feature", checkout: "/repo", hold: null,
  requests: [{ ...ref, text: "Keep **the timer**", outcome: "committed" }, { ...other, text: "Fix the tests" }, { ...past, text: "Done", outcome: "changed" }],
  attempts: [{ n: 4, run: "exact-run", thread: 3 }],
} as unknown as AssignmentView;

const recovery: Recovery = { writer: "stopped", attempt: 4, retry: "reply", replies: [ref], work: [] };
const session = {
  key: "session/opaque", role: "fix", title: "COMM - **Thread 3** on chain 7", thread: 3, pending: 1, at: "now", status: "blocked",
} as ReviewSession;

function view(plan: Recovery = recovery, writer?: WriterReading, assignment = task): ReviewView {
  return {
    review: { id: ref.review, settledAt: null, tip: task.branch }, ownership: "mine", privateRuntime: true, tipCheckout: task.checkout,
    coordination: { assignments: [assignment], writers: { [task.id]: writer }, recovery: { [task.id]: plan },
      leases: [{ holder: { kind: "assignment", id: 19 }, state: "active", checkout: task.checkout }] },
    git: { kind: "ok" }, files: [], threads: [], items: [], itemChains: [], chains: [],
  } as unknown as ReviewView;
}

describe("recovery at the selected attempt", () => {
  it("can recover local replies with no checkout, even while an unrelated writer is active", () => {
    const current = { ...view(), tipCheckout: null };
    const plan = retryPlan(current, task);
    expect(workTitle(current, task)).toMatch(/Committed/);
    expect(plan?.send).toBe(false);
    expect(retryDescription(recovery)).toContain("No writer");
    expect(retryAction(plan, "retry", false)).toEqual({ kind: "retry", assignment: task.id, attempt: 4 });
    expect(retryAction(plan, "restart", false)).toBeNull();
  });

  it("distinguishes unfinished work from the request already committed in the same conversation", () => {
    const mixed = { ...recovery, retry: "reply_and_send", work: [other] } as const;
    const current = view(mixed);
    expect(workSummary(current, task)).toBe("Fix the tests");
    expect(retryDescription(mixed)).toContain("one unfinished request");
    expect(retryDescription(mixed)).toContain("Committed requests won’t be sent again");
    expect(retryAction(retryPlan(current, task), "restart", true)).toEqual({ kind: "restart", assignment: task.id, attempt: 4 });
    expect(retryPlan({ ...current, tipCheckout: null }, task)?.blocked).toContain("feature");
  });

  it("requires explicit confirmation for the exact unconfirmed run and never confirms an active one", () => {
    const unknown = { ...task, state: "unknown" } as const;
    const first = { ...recovery, retry: "confirm_first", writer: "unconfirmed", work: [other] } as const;
    const plan = retryPlan(view(first, "gone", unknown), unknown);
    expect(retryAction(plan, "retry", false)).toBeNull();
    expect(retryAction(plan, "restart", true)).toEqual({ kind: "restart", assignment: task.id, attempt: 4, confirmedStopped: true });
    for (const writer of ["working", "blocked"] as const) {
      expect(retryAction(retryPlan(view(first, writer, unknown), unknown), "retry", true)).toBeNull();
    }
    expect(retryAction(retryPlan(view({ ...first, attempt: 5 }), unknown), "retry", true)).toBeNull();
    expect(retryAction(retryPlan(view({ ...first, attempt: null }), { ...unknown, attempts: [] }), "retry", true)).toBeNull();
    expect(retryAction(retryPlan(view(), unknown), "retry", true)).toBeNull();
  });

  it("keeps closed, peer, settled and unavailable work out of retry", () => {
    const current = view();
    for (const review of [
      view({ ...recovery, retry: "none" }), { ...current, coordination: undefined },
      { ...current, ownership: "peer" as const }, { ...current, review: { ...current.review, settledAt: "today" } },
    ]) expect(retryAction(retryPlan(review, task), "retry", true)).toBeNull();
    expect(retryAction(retryPlan(current, { ...task, state: "done" }), "retry", true)).toBeNull();
  });

  it("finds the recovered response by its entry, even after a later message", () => {
    const current = { ...view(), itemChains: [{ n: ref.chain, entries: [
      { kind: "reply", seq: 2, text: "Recovered by Review Assistant. **Saved** in `abcd`." },
      { kind: "reply", seq: 4, text: "An unrelated reply" },
    ] }] } as unknown as ReviewView;
    expect(recoveredResponse(current, { ...ref, recovered: true, replySeq: 2 })).toBe("Recovered by Review Assistant. Saved in abcd.");
    expect(recoveredResponse(current, { ...ref, recovered: false, replySeq: 2 })).toBeUndefined();
  });
});

describe("reviewer-facing work and attention", () => {
  it("retains exact conflict targets across groups and reviews with colliding conversation numbers", () => {
    const foreign = { ...ref, review: "r_fed987" };
    const hold = { kind: "conflict", detail: { requests: [
      ref, { ...other, text: "Use **15 seconds**", assignment: 19 }, { ...foreign, text: "Disable refresh", assignment: 21 },
    ] } } as unknown as Hold;
    const held = { ...task, state: "held", hold } as const;
    const current = view(recovery, undefined, held);
    const options = conflictChoices(current, held, hold);
    expect(options.map((c) => c.words)).toEqual(["Keep the timer", "Use 15 seconds", "Disable refresh"]);
    expect(options.map((c) => c.origin)).toEqual(["This group", "Another group", "Another review"]);
    expect(options.map((c) => c.request)).toEqual([ref, other, foreign]);
    expect(new Set(options.map((c) => c.key)).size).toBe(3);
    expect(retryAction(retryPlan(current, held), "retry", true)).toBeNull();
  });

  it("separates queued work, a running writer, and a finished run waiting for checks", () => {
    const working = { ...task, state: "working" } as const;
    const current = view(recovery, "working", working);
    expect(workTitle(current, { ...task, state: "queued" })).toContain("Queued");
    expect(workTitle(current, working)).toBe("Writer at work");
    expect(workTitle({ ...current, sessions: [{ ...session, pending: 0, status: "interrupted" }] }, working)).toContain("Checking");
  });

  it("routes a waiting writer to the exact session once and leaves historical failures in Activity", () => {
    const working = { ...task, state: "working" } as const;
    const current = { ...view(recovery, "blocked", working), sessions: [session, { ...session, key: "past", pending: 0, error: "stopped", status: "failed" }],
      attention: [
        { id: "session/" + session.key + "/now", kind: "request", title: "Pending", detail: session.title, at: "now" },
        { id: "assignment/17/working/4", kind: "assignment", title: "Assignment 17", detail: "Thread 3", at: "now" },
      ] } as const;
    expect(attentionRows(current)).toEqual([{ key: "s/" + session.key, title: "Fix writer · Respond in Activity",
      detail: "Keep the timer", to: { kind: "session", key: session.key } }]);
  });

  it("offers release only for this review’s unknown session even when launch left no session record", () => {
    const current = view();
    const lease: Lease = { checkout: "/repo", holder: { kind: "operation", id: 42 }, since: "now", session: ref.review, state: "unknown", reason: "writer" };
    const leases: Lease[] = [lease, { ...lease, holder: { kind: "assignment", id: 1 } }, { ...lease, state: "active" },
      { ...lease, holder: { kind: "operation", id: 12 }, session: "r_elsewhere" as typeof ref.review }];
    const input = { ...current, coordination: { assignments: [], writers: {}, leases }, attention: [
      { id: "release/42", kind: "request", at: "now", title: "Check this session", detail: "Check before releasing" },
      { id: "release/12", kind: "request", at: "past", title: "Out of date", detail: "Ignore" },
    ] } as const;
    expect(attentionRows(input).map((row) => row.to)).toEqual([{ kind: "release", operation: 42 }]);
    expect(attentionRows({ ...input, review: { ...input.review, settledAt: "now" } })).toEqual([]);
  });

  it("distinguishes a lost answer from a connection problem and keeps the right session target", () => {
    const question = { ...session, key: "question", role: "question", status: "unknown", pending: 0, thread: undefined } as const;
    const lost = { ...session, key: "lost", status: "unreachable", pending: 0 };
    expect(sessionStatus(question)).toBe("Answer unavailable");
    expect(sessionStatus(lost)).toBe("Connection lost");
    expect(attentionRows({ ...view(), sessions: [question, lost] }).map((row) => row.to)).toContainEqual({ kind: "session", key: question.key });
  });

  it("routes writer failures to setup and removes private labels without changing external T3 references", () => {
    const current = { ...view(), agentSetup: { token: "token", retry: { thread: session.thread!, reason: session.title } },
      attention: [{ id: "writer/3/token", kind: "request", title: "The review writer needs you", detail: "Thread 3", at: "now" }] } as const;
    expect(attentionRows(current).filter((r) => r.to.kind === "agent")).toHaveLength(1);
    expect(attentionRows(current)[0]?.detail).toBe("The agent on the request");
    expect(sessionTitle(current, { ...session, thread: undefined, title: "COMM - **Why** [now](https://example.invalid)?" })).toBe("Why now?");
    expect(progressLabel(current, "Chains 7 and 8 (of review r_abc123): They ask for opposite changes.")).toBe("They ask for opposite changes.");
    expect(progressLabel(current, "Assignment 65 on chain 9")).not.toMatch(/65|9/);
    expect(progressLabel({}, "Thread 3")).toBe("Thread 3");
    expect(agentLabel({ provider: "claudeAgent", model: "example", effort: "high", access: "read-only" })).toContain("Read-only");
  });
});
