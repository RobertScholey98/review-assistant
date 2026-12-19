import { expect, it } from "vitest";
import type { ChainN, ItemId, ReviewView } from "../../src/core/types";
import { reminderLink, reminderOptions, reminderStatus } from "../../src/renderer/feedback/reminders";

const n = 429 as ChainN;
const item = "poll" as ItemId;
const waiting = { reason: "waiting", chain: n, seq: 1, text: "Confirm this." } as const;
const fix = { reason: "feedback", chain: n, seq: 2, text: "" } as const;
function view(state = "waiting") {
  const entries = [
    { kind: "ask", seq: 1, text: "Which limit?" },
    { kind: "request", seq: 2, text: "Check the bounds", round: 1 },
    { kind: "ask", seq: 3, text: "Why?" },
    { kind: "reply", seq: 4, text: "Intervening answer", by: { kind: "ask" } },
    { kind: "reply", seq: 5, text: "Five minutes", by: { kind: "ask" } },
    { kind: "reply", seq: 6, text: "Implemented", by: { kind: "author" } },
    { kind: "request", seq: 7, text: "Add a test", round: null },
  ];
  return {
    review: { id: "review" }, itemChains: [], items: [], completedAt: "today",
    chains: [{ n, entries, anchor: { kind: "review" }, state, ask: { answers: { 4: [3], 5: [1] } } }],
    coordination: { assignments: [{ state: "done", requests: [{ review: "review", chain: n, seq: 2, replySeq: 6, outcome: "changed" }] }] },
  } as unknown as ReviewView;
}

it("links to the saved question or request despite other replies in the conversation", () => {
  expect(reminderStatus(waiting, view())).toBe("Read the answer · Five minutes");
  expect(reminderStatus(fix, view())).toBe("Check the fix · Implemented");
  expect(reminderStatus({ ...fix, seq: 7 }, view())).toBe("Send the pending request · Add a test");
  expect(reminderStatus({ ...fix, seq: undefined }, view())).toBe("Send the pending request · Add a test");
  expect(reminderLink({ ...fix, seq: 1 }, view())).toBeUndefined();
  expect(reminderLink({ ...waiting, chain: 12 as ChainN }, view())).toBeUndefined();
});

it("keeps completed work open for review until the reviewer resolves it", () => {
  expect(reminderStatus(fix, view())).not.toMatch(/resolved/i);
  expect(reminderStatus(fix, view("approved"))).toMatch(/^Conversation resolved/);
  expect(reminderStatus({ reason: "ask", text: "Talk to Sam" }, view())).toBe("Ask someone");
});

it("offers concrete message excerpts for each matching entry without internal IDs", () => {
  expect(reminderOptions("waiting", view(), item).map((o) => o.label)).toEqual(["Review · Why?", "Review · Which limit?"]);
  expect(reminderOptions("feedback", view(), item).map((o) => o.label)).toEqual(["Review · Add a test", "Review · Check the bounds"]);
  expect(reminderOptions("later", view(), item)).toEqual([]);
});

it("shows the sent request's state when a different request is still pending", () => {
  const data = view("open");
  const chain = data.chains[0]!;
  const active = {
    ...data,
    chains: [{ ...chain, entries: chain.entries.filter(e => e.seq !== 6) }],
    coordination: { assignments: [{ state: "working", requests: [{ review: "review", chain: n, seq: 2, replySeq: null }] }] },
  } as unknown as ReviewView;
  expect(reminderStatus(fix, active)).toBe("Change in progress · Check the bounds");
  expect(reminderStatus({ ...fix, seq: 7 }, active)).toBe("Send the pending request · Add a test");
});

it("asks for input only on a reminder linked to the unresolved clarification", () => {
  const review = view();
  const chains = review.chains.map(chain => ({ ...chain, ask: { ...chain.ask!, clarification: { question: 1, reply: 5 } } }));
  const updated = { ...review, chains };
  expect(reminderStatus(waiting, updated)).toBe("Reply to the clarification · Five minutes");
  expect(reminderStatus({ ...waiting, seq: 3 }, updated)).toBe("Read the answer · Intervening answer");
  expect(reminderStatus(fix, updated)).toBe("Check the fix · Implemented");
});
