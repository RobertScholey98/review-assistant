import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { FixPreview } from "../../src/core/decisions/fixTypes";
import type { ChangeHistory } from "../../src/core/history/types";
import type { ChainEntry, ChainN, ChainView, ItemId, ReviewView } from "../../src/core/types";
import { ChainContext, chainActions, type ChainHost, type Chains } from "../../src/renderer/feedback/chainActions";
import { ChainHead, Entry } from "../../src/renderer/feedback/ChainEntries";
import { clipPassages, PatchBody, patchPassages } from "../../src/renderer/feedback/ChangeEvidence";
import { accessFor, CommentActions } from "../../src/renderer/feedback/Composer";
import { privateProblem } from "../../src/renderer/feedback/conversation";
import { approveChange, decisionSeq } from "../../src/renderer/feedback/FixDecision";
import { standing } from "../../src/renderer/feedback/standing";
import { NextWords } from "../../src/renderer/feedback/WordsBox";
import { returnedWork } from "../../src/renderer/navigation/handback";

const item = "retention" as ItemId;
const id = "r_abcdef12";
const sha = "a".repeat(40);
const request = (seq: number, text: string, round: number | null = 1) => ({ kind: "request", seq, text, at: "2026-01-01T10:00:00Z", round }) as unknown as ChainEntry;
const reply = (seq: number, text: string) => ({ kind: "reply", seq, text, at: "2026-01-01T10:01:00Z", by: { kind: "author", thread: 2 } }) as unknown as ChainEntry;

function chainWith(entries: ChainEntry[], more: Partial<ChainView> = {}) {
  return { n: 4 as ChainN, anchor: { kind: "item", item }, state: "waiting", entries, ask: null, round: null, alsoChanged: [], expected: "expected", ...more } as unknown as ChainView;
}

function reviewWith(chain: ChainView, assignment?: Record<string, unknown>, requests: Record<string, unknown>[] = [], writer = "idle") {
  return {
    review: { id, settledAt: null, tip: "feature", title: "Offline errors" }, ownership: "mine", agent: { provider: "codex", access: "ask" },
    git: { kind: "ok", tipSha: "tip", mergeBase: "base" }, rounds: { open: [] }, tipCheckout: "/checkout", chains: [], itemChains: [chain],
    files: [{ path: "retention.ts", added: 1, removed: 1, status: "modified", binary: false, from: null }],
    items: [{ id: item, title: "Keep reports", approval: { state: "open" } }],
    sessions: [{ key: "fixer", role: "fix", thread: 2, title: "Fix", status: "running", pending: 0, at: "" }],
    ...(assignment && { coordination: { leases: [], writers: { 7: writer }, assignments: [{
      id: 7, state: "done", round: 1, attempts: [{ thread: 2, n: 1 }], hold: null, problem: null,
      requests: requests.map(r => ({ review: id, chain: chain.n, seq: 1, text: "Keep two reports", outcome: null, claim: null, replySeq: null, commits: [], recovered: false, basis: null, ...r })),
      ...assignment,
    }] } }),
  } as unknown as ReviewView;
}

const asked = [request(1, "Keep two reports"), reply(2, "Should drafts count?")];
const changed = [request(1, "Keep two reports"), reply(2, "The phone now keeps two reports.")];
const fix = { replySeq: 2, claim: "change", outcome: "changed", commits: [sha], commitFiles: { [sha]: ["retention.ts"] } };
const question = { replySeq: 2, claim: "question", outcome: "asked" };

const stand = (chain: ChainView, review: ReviewView) => standing(review, chain, returnedWork(review).get(chain.n));

function chainsFor(review: ReviewView, more: Partial<Chains> = {}): Chains {
  const drafts = new Map<string, string>();
  const host = {
    review, api: { history: vi.fn(), fixPreview: vi.fn() }, act: vi.fn(), tell: vi.fn(), refresh: vi.fn(), say: vi.fn(), showNotice: vi.fn(),
    layout: () => "margin", openItem: vi.fn(), sections: [], sends: { drafts, sent: new Map(), delivery: { draw: vi.fn(), write: vi.fn() } },
  } as unknown as ChainHost;
  return { ...chainActions(host), ...more };
}

const render = (chains: Chains, node: React.ReactElement) => renderToStaticMarkup(createElement(ChainContext.Provider, { value: chains }, node));

it("names where a sent request stands without claiming more than its assignment records", () => {
  const sent = chainWith([request(1, "Keep two reports")], { state: "working" } as Partial<ChainView>);
  const at = (state: string, more: Record<string, unknown> = {}, writer = "working") => stand(sent, reviewWith(sent, { state, ...more }, [{}], writer));
  expect(at("queued")).toEqual({ label: "Queued for the writer" });
  expect(at("dispatching")).toMatchObject({ label: "Sending to the writer", spins: true });
  expect(at("working")).toMatchObject({ label: "Writer is working on this", spins: true });
  expect(at("working", {}, "unread").label).toBe("Waiting for the writer");
  expect(at("working", {}, "unreachable").label).toBe("Checking the writer’s status");
  expect(at("held")).toMatchObject({ label: "Change needs attention", warning: true, open: { kind: "assignment", id: 7 } });
  expect(at("working", {}, "blocked")).toMatchObject({ label: "Writer needs a response", warning: true, open: { kind: "session", key: "fixer" } });
  // Without an assignment there is only the conversation to go by.
  expect(stand(sent, reviewWith(sent))).toEqual({ label: "Change requested" });
});

it("tells a staged request apart from one that was sent", () => {
  const staged = chainWith([request(1, "Keep two reports", null)], { state: "open" } as Partial<ChainView>);
  expect(stand(staged, reviewWith(staged))).toEqual({ label: "Pending review", note: "Not sent yet. Choose Send when you’re ready." });
  expect(stand(staged, { ...reviewWith(staged), ownership: "peer" } as ReviewView)).toEqual({ label: "Pending review" });
});

it("waits for the credited commit before offering a change to check", () => {
  const chain = chainWith(changed);
  expect(stand(chain, reviewWith(chain, { state: "working" }, [{ replySeq: 2, claim: "change" }], "idle")).label).toBe("Checking the writer’s reply");
  expect(stand(chain, reviewWith(chain, {}, [fix])).label).toBe("Change ready to check");
  expect(stand(chain, reviewWith(chain, {}, [{ ...fix, recovered: true }])).label).toBe("Recovered change to check");
  expect(stand(chain, reviewWith(chain, {}, [{ replySeq: 2, claim: "none", outcome: "unchanged" }])).label).toBe("No change reported");
});

it("puts the writer's question ahead of a private side question, with no invented answers", () => {
  const chain = chainWith(asked);
  const review = reviewWith(chain, {}, [question]);
  expect(stand(chain, review)).toEqual({ label: "Writer needs your answer", warning: true });
  const html = render(chainsFor(review), createElement(Entry, { chain, entry: chain.entries[1]! }));
  expect(html).toContain('data-writer-question="2"');
  expect(html).toContain("Should drafts count?");
  expect(html).not.toMatch(/data-preview-fix|data-check-change|role="radio"/);
});

it("sends an answer to the writer by default and only until another choice is made", () => {
  expect(accessFor(undefined, "", "change")).toBe("change");
  expect(accessFor("auto", "", "change")).toBe("auto");
  expect(accessFor("read-only", "Is this safe?", "change")).toBe("read-only");
  // Words written before the question arrived were meant to stay private.
  expect(accessFor(undefined, "Is this safe?", "change")).toBe("auto");
  expect(accessFor("nonsense", "", "auto")).toBe("auto");
});

it("opens the answer composer for the writer and leaves an ordinary follow-up private", () => {
  const chain = chainWith(asked);
  const answer = render(chainsFor(reviewWith(chain, {}, [question])), createElement(NextWords, { chain }));
  expect(answer).toContain('placeholder="Answer the writer…"');
  expect(answer).toContain('data-private-comment="change"');
  expect(answer).toContain("Send answer");
  const plain = chainWith(changed);
  const follow = render(chainsFor(reviewWith(plain, {}, [fix])), createElement(NextWords, { chain: plain }));
  expect(follow).not.toContain('data-private-comment="change"');
  expect(follow).not.toContain("Answer the writer");
  const peer = render(chainsFor({ ...reviewWith(chain, {}, [question]), ownership: "peer" } as ReviewView), createElement(NextWords, { chain }));
  expect(peer).not.toContain("Send answer");
});

it("keeps the audience, sharing notice and staging on an answer", () => {
  const chain = chainWith(asked);
  const html = (access: "change" | "read-only") => renderToStaticMarkup(createElement(CommentActions, {
    id: "answer", review: reviewWith(chain), conversation: chain, text: "Drafts don't count.", access,
    sending: false, send: vi.fn(), select: vi.fn(), shortcuts: true, answering: true,
  }));
  expect(html("change")).toContain("Codex writer · Ask first");
  expect(html("change")).toContain("Sending shares earlier messages and private answers.");
  expect(html("change")).toContain("data-add-pending");
  expect(html("read-only")).toContain("The writer won’t see this");
  expect(html("read-only")).not.toContain("Send answer");
});

it("offers token approval only for a change credited to a single request", () => {
  const chain = chainWith(changed);
  const entry = (of: ChainView, review: ReviewView, inComments = false) =>
    render(chainsFor(review, { inComments: () => inComments }), createElement(Entry, { chain: of, entry: of.entries.at(-1)! }));
  const exact = entry(chain, reviewWith(chain, {}, [fix]));
  expect(exact).toContain("data-preview-fix");
  expect(exact).toContain("Check change");
  // The decision carries the evidence, so the reply doesn't repeat it.
  expect(exact).not.toContain("data-change-details");
  const recovered = entry(chain, reviewWith(chain, {}, [{ ...fix, recovered: true }]));
  expect(recovered).toContain("data-check-change");
  expect(recovered).not.toMatch(/data-preview-fix|data-accept-fix/);
  const answered = chainWith([...asked, request(3, "Drafts don't count.", 2), reply(4, "Done.")]);
  const later = entry(answered, reviewWith(answered, {}, [{ ...fix, seq: 3, replySeq: 4 }]));
  expect(later).toContain("data-check-change");
  expect(later).not.toContain("data-preview-fix");
  // Comments group the decision with Reply under the final entry.
  expect(entry(chain, reviewWith(chain, {}, [fix]), true)).not.toContain("data-fix-decision");
});

it("keeps resolving separate from approving", () => {
  const chain = chainWith(changed);
  const html = render(chainsFor(reviewWith(chain, {}, [fix]), { inComments: () => true }), createElement(ChainHead, { chain, heading: null }));
  expect(html).toContain("data-preview-fix");
  expect(html).toContain("Resolve only this conversation without approving the change");
  expect(html).toContain("Resolve only");
});

it("approves with the exact previewed token and drops the kept evidence on a refusal", async () => {
  const chain = chainWith(changed);
  const preview = { token: "exact-token", item, seq: 2, tip: "tip", commits: [], restore: { kind: "restore" } } as FixPreview;
  const attempt = async (problem: string | null) => {
    const order: unknown[] = [];
    const chains = chainsFor(reviewWith(chain, {}, [fix]), { keep: kept => { order.push(kept); } });
    const host = { ...chains.host, tell: vi.fn(async action => { order.push(action); return problem; }), refresh: vi.fn(), say: vi.fn() };
    return { result: await approveChange({ ...chains, host }, chain.n, 2, preview), order, host };
  };
  const action = { kind: "approve_chain", chain: chain.n, fix: "exact-token" };
  const done = await attempt(null);
  expect([done.result, done.order]).toEqual([null, [{ chain: chain.n, seq: 2 }, action]]);
  expect(done.host.say).toHaveBeenCalledOnce();
  const refused = await attempt("The assignment changed. Check the latest attempt in Work.");
  expect(refused.result).toBe("The assignment changed. Check the latest attempt in Writer details.");
  expect(refused.order.at(-1)).toBeNull();
  expect(refused.host.refresh).toHaveBeenCalledOnce();
  expect(refused.host.say).not.toHaveBeenCalled();
});

it("keeps an approved change and its evidence open only where it was approved", () => {
  const chain = chainWith(changed, { state: "approved" });
  const review = reviewWith(chain, {}, [fix]);
  const kept = { chain: chain.n, seq: 2 };
  // The summary may arrive before the item payload. Don't unmount the
  // focused comparison during the gap, or reuse it for a new message.
  expect(decisionSeq({ ...chainsFor(review), kept }, chainWith(changed))).toBe(2);
  expect(decisionSeq({ ...chainsFor(review), kept }, chainWith([...changed, request(3, "Change the limit")]))).toBeUndefined();
  expect(decisionSeq({ ...chainsFor(review), kept }, chain)).toBe(2);
  const html = render(chainsFor(review, { kept, inComments: () => false }), createElement(Entry, { chain, entry: chain.entries[1]! }));
  expect(html).toContain("Change approved");
  expect(html).toContain("data-change-evidence");
  expect(html).not.toMatch(/data-accept-fix|data-preview-fix|Undo/);
  // In a later session the same patch stays reachable from the reply.
  const later = render(chainsFor(review, { inComments: () => false }), createElement(Entry, { chain, entry: chain.entries[1]! }));
  expect(later).not.toContain("data-fix-decision");
  expect(later).toContain("data-change-details");
  expect(later).toContain("View patch · 1 file");
  expect(later).toContain("Writer details");
});

it("leaves a late fix beside its original request when a later one is still pending", () => {
  const chain = chainWith([request(1, "Keep two reports"), request(2, "Change the time", null), reply(3, "Kept two.")]);
  const ctx = chainsFor(reviewWith(chain, {}, [{ ...fix, replySeq: 3 }]));
  expect(ctx.returned.get(chain.n)?.kind).toBe("fix");
  expect(decisionSeq(ctx, chain)).toBeUndefined();
  const html = render(ctx, createElement(Entry, { chain, entry: chain.entries[2]! }));
  expect(html).toContain("data-changed-in");
  expect(html).not.toContain("data-preview-fix");
});

const diff = `diff --git a/retention.ts b/retention.ts
index 1..2 100644
--- a/retention.ts
+++ b/retention.ts
@@ -1,2 +1,2 @@
-export const retention = 5;
+export const retention = 2;
 export const unit = "reports";
@@ -20 +20 @@
-old();
+next();
`;

it("shows the changed lines from Git and leaves its headers out", () => {
  const { passages } = patchPassages(diff);
  expect(passages.map(rows => rows.map(r => r.kind))).toEqual([["del", "add", "ctx"], ["del", "add"]]);
  const html = renderToStaticMarkup(createElement(PatchBody, {
    path: "retention.ts", history: { files: [], diff: { path: "retention.ts", text: diff } } as unknown as ChangeHistory,
  }));
  expect(html).toContain('data-changed="Before"');
  expect(html).toContain('data-changed="After"');
  expect(html).toContain("Line 20");
  expect(html).not.toContain("diff --git");
});

it("says when a file has no lines to show", () => {
  const body = (file: Record<string, unknown>) => renderToStaticMarkup(createElement(PatchBody, {
    path: "logo.png", history: { files: [{ path: "logo.png", ...file }], diff: { path: "logo.png", text: null } } as unknown as ChangeHistory,
  }));
  expect(body({ binary: true })).toContain("Binary file");
  expect(body({ from: "old.png" })).toContain("Renamed from old.png");
});

it("keeps a long patch short and says how much is hidden", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ kind: "add" as const, old: null, new: i + 1, text: "line " + i }));
  const { shown, hidden } = clipPassages([rows, rows, rows], 40);
  expect(shown.map(part => part.length)).toEqual([30, 10]);
  expect(hidden).toBe(50);
  expect(clipPassages([rows.slice(0, 22), rows.slice(0, 22)], 40).hidden).toBe(0);
});

it("names Writer details in stored diagnostics without touching other words", () => {
  expect(privateProblem("The message may have arrived. Check Work before retrying.")).toBe("The message may have arrived. Check Writer details before retrying.");
  expect(privateProblem("Reconcile the stopped assignment in Work first.")).toContain("in Writer details first.");
  expect(privateProblem("Open Work to finish it.")).toBe("Open Writer details to finish it.");
  expect(privateProblem("Work stopped. This will work in practice.")).toBe("Work stopped. This will work in practice.");
});
