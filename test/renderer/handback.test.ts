import { describe, expect, it } from "vitest";
import type { FixPreview } from "../../src/core/decisions/fixTypes";
import type { ChainN, ChainView, ItemId, ReviewView } from "../../src/core/types";
import { changeVisits, fixForReply, matchesPreview, nextVisit, returnedWork } from "../../src/renderer/navigation/handback";
import { activityFacts, groupedFacts, statusFacts } from "../../src/renderer/navigation/notifications";

const item = "alerts" as ItemId;
const other = "email" as ItemId;
const n = 1 as ChainN;
const request = { kind: "request", round: 1, text: "Use local time", seq: 1, at: "first" };
const reply = { kind: "reply", by: { kind: "author" }, text: "Changed the alert time", seq: 2, at: "second" };
const question = { kind: "ask", text: "Why?", seq: 3 };
const answer = { kind: "reply", by: { kind: "ask" }, text: "To match the calendar", seq: 4, at: "fourth" };
const change = {
  review: "demo", chain: 1, seq: 1, text: request.text, replySeq: 2, outcome: "changed",
  commits: ["head"], commitFiles: { head: ["alerts.ts"] },
};
const chain = { n, state: "waiting", anchor: { kind: "item", item }, entries: [request, reply] };
const stale = { id: "changed", kind: "changed", item, detail: "alerts.ts", at: "yesterday", title: "Changed since approval" };

function view(extra: Record<string, unknown> = {}): ReviewView {
  return {
    privateRuntime: true, review: { id: "demo", settledAt: null }, git: { kind: "ok", tipSha: "head" },
    items: [item, other].map(id => ({ id, title: id, approval: { state: "none" } })),
    files: [{ path: "alerts.ts" }], threads: [], chains: [], itemChains: [chain],
    coordination: { assignments: [{ state: "done", requests: [change] }] },
    ...extra,
  } as unknown as ReviewView;
}

describe("returning work", () => {
  it("keeps each reply in Activity after a follow-up and approval without changing its identity", () => {
    const rows = activityFacts(view({ attention: [stale] }));
    expect(rows).toMatchObject([{ kind: "fix", title: reply.text, target: { chain: n, seq: 2 } }]);
    const history = activityFacts(view({ itemChains: [{ ...chain, state: "approved", entries: [request, reply, question, answer] }] }));
    expect(history).toMatchObject([
      { key: rows[0]!.key, title: reply.text, target: { chain: n, seq: 2 } },
      { title: answer.text, target: { chain: n, seq: 4 } },
    ]);
    expect(history[1]!.key).not.toBe(history[0]!.key);
  });

  it("routes a fix and a later side answer to their own entries in the same item", () => {
    const original = statusFacts(view())[0]!;
    const facts = statusFacts(view({ itemChains: [{ ...chain, entries: [request, reply, question, answer] }] }));
    const inbox = groupedFacts(facts, []);
    expect(inbox.map(g => [g.kind, g.detail, g.target])).toEqual([
      ["fix", request.text, { page: { kind: "item", item }, chain: n, seq: 2 }],
      ["reply", answer.text, { page: { kind: "item", item }, chain: n, seq: 4 }],
    ]);
    expect(groupedFacts(facts, [original.key]).map(g => g.kind)).toEqual(["reply"]);
  });

  it("does not treat a claim or a reply to another request or review as confirmed work", () => {
    for (const patch of [{ commits: [] }, { review: "another" }, { replySeq: 1 }, { outcome: null }]) {
      const review = view({ coordination: { assignments: [{ state: "done", requests: [{ ...change, ...patch }] }] } });
      expect(statusFacts(review).map(f => f.kind)).toEqual(["reply"]);
    }
    const working = view({ coordination: { assignments: [{ state: "working", requests: [change] }] } });
    expect(statusFacts(working)).toEqual([]);
    expect(activityFacts(working)).toEqual([]);
    const superseded = view({ itemChains: [{ ...chain, entries: [request, reply, { ...request, seq: 3 }, answer] }] });
    expect(returnedWork(superseded).size).toBe(0);
  });

  it("keeps the stale file when the branch moves again, or a different file changes", () => {
    expect(statusFacts(view({ attention: [stale] })).map(f => f.kind)).toEqual(["fix"]);
    expect(statusFacts(view({ attention: [stale], git: { kind: "ok", tipSha: "later" } })).map(f => f.kind)).toEqual(["changed", "fix"]);
    expect(statusFacts(view({ attention: [{ ...stale, detail: "mail.ts" }] })).map(f => f.kind)).toEqual(["changed", "fix"]);
  });

  it("surfaces a writer question during the run and preserves its anchored destination", () => {
    const review = view({ coordination: { assignments: [{ state: "working", requests: [{ ...change, claim: "question" }] }] } });
    expect(statusFacts(review)).toMatchObject([{ kind: "question", detail: reply.text, target: { chain: n, seq: 2 } }]);
  });

  it("keeps distinct fix stops in reading order and wraps past the last change", () => {
    const review = view({
      itemChains: [chain, { ...chain, n: 2 }],
      coordination: { assignments: [{ state: "done", requests: [change, { ...change, chain: 2 }] }] },
      attention: [{ ...stale, item: other }, { ...stale, detail: "another.ts" }],
    });
    const facts = statusFacts(review);
    expect(groupedFacts(facts, [])[0]?.choices?.map(f => f.target.chain)).toEqual([1, 2]);
    const visits = changeVisits(facts, review.items);
    expect(visits.map(v => [v.item, v.target.chain])).toEqual([[item, 1], [item, 2], [other, undefined]]);
    expect(nextVisit(visits, review.items, null, undefined)).toBe(visits[0]);
    expect(nextVisit(visits, review.items, item, visits[0]!.key)).toBe(visits[1]);
    expect(nextVisit(visits, review.items, other, visits[2]!.key)).toBe(visits[0]);
  });

  it("never accepts a preview for a different item, commit, comparison, or conversation state", () => {
    const review = view();
    const current = review.itemChains[0]! as unknown as ChainView;
    const work = returnedWork(review).get(n)!;
    const preview: FixPreview = { item, token: "token", tip: "head", seq: 2, restore: { kind: "restore" },
      commits: [{ sha: "head", subject: "Use local time", files: ["alerts.ts"] }] };
    expect(fixForReply(review, current, work)).toBe(true);
    const pending = { ...request, seq: 2, round: null };
    const late = { ...chain, entries: [request, pending, { ...reply, seq: 3 }] } as unknown as ChainView;
    expect(fixForReply(review, late, { ...work, request: { ...work.request, replySeq: 3 } })).toBe(false);
    expect(fixForReply(review, current, { ...work, request: { ...work.request, recovered: true } })).toBe(false);
    expect(matchesPreview(review, current, preview, work)).toBe(true);
    for (const mismatch of [{ item: other }, { seq: 3 }, { tip: "moved" }, { commits: [] },
      { commits: [{ ...preview.commits[0]!, sha: "other" }] }]) {
      expect(matchesPreview(review, current, { ...preview, ...mismatch }, work)).toBe(false);
    }
    expect(fixForReply(review, { ...current, state: "approved" }, work)).toBe(false);
    expect(fixForReply(review, { ...current, anchor: { kind: "review" } }, work)).toBe(false);
  });
});
