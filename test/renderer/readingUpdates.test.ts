import { createElement, type ContextType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ItemId, ReviewView } from "../../src/core/types";
import { ReviewPanel } from "../../src/renderer/ReviewSidebar";
import { ChapterCheckpoint } from "../../src/renderer/chapter/Chapter";
import { SidebarProvider } from "../../src/renderer/components/ui/sidebar";
import { TooltipProvider } from "../../src/renderer/components/ui/tooltip";
import { contentsGroups } from "../../src/renderer/contents";
import { activityFacts } from "../../src/renderer/navigation/notifications";
import { readingUpdates, workingItems } from "../../src/renderer/navigation/readingUpdates";
import { ReviewMemory } from "../../src/renderer/navigation/storage";
import { ReadingContext } from "../../src/renderer/readingState";

const request = { kind: "request", seq: 1, round: 1, text: "Keep the old links", at: "first" };
const reply = { kind: "reply", by: { kind: "author", thread: 3 }, seq: 2, text: "Done.", at: "second" };
const ask = { kind: "ask", seq: 3, text: "Why?", at: "third" };
const answer = { kind: "reply", by: { kind: "ask" }, seq: 4, text: "Should we keep them?", at: "fourth" };
const chain = (n: number, item = "links") => ({
  n, gone: false, state: "waiting", anchor: { kind: "item", item }, entries: [request, reply],
});
const fix = (chain: number) => ({
  review: "demo", chain, seq: 1, replySeq: 2, text: request.text, outcome: "changed", commits: ["head"],
  commitFiles: { head: ["links.ts"] },
});
const question = (n: number) => ({ ...fix(n), claim: "question", outcome: "asked", commits: [] });
const item = (id: string, chapter: number, status = "none") => ({
  id, title: id.toUpperCase(), chapter, approval: { state: status, at: "earlier" }, status, dive: null, updatedAt: "today",
});
const changed = { id: "file/links.ts", kind: "changed", title: "Changed since approval", detail: "links.ts", item: "links", at: "today" };

function view(itemChains: unknown[], requests: unknown[], extra: Record<string, unknown> = {}, state = "done"): ReviewView {
  return {
    review: { id: "demo", settledAt: null }, git: { kind: "ok", tipSha: "head" },
    items: [item("links", 1), item("api", 2), item("offline", 2)], path: null,
    chapters: [{ n: 1, title: "Routing" }, { n: 2, title: "Offline errors" }],
    threads: [], chains: [], files: [], itemChains, sync: { round: null, behind: 0, uncovered: 0 },
    tally: { total: 3, approved: 0 }, coordination: { assignments: [{ id: 1, state, requests }], writers: {} },
    ...extra,
  } as unknown as ReviewView;
}

describe("outstanding reading updates", () => {
  it("puts questions first, then visits changes in document order with one stop per conversation", () => {
    const review = view([chain(1, "offline"), chain(2), chain(3), chain(4, "api")],
      [fix(3), question(4), question(1), fix(2)], {
        items: [item("links", 1, "stale"), item("api", 2), item("offline", 2), item("mail", 2, "stale")],
        attention: [changed, { ...changed, id: "other", item: "mail" }, { ...changed, id: "third", item: "mail" }],
      });
    const updates = readingUpdates(review);
    expect(updates.map(u => [u.kind, u.item, u.target.chain, u.target.seq])).toEqual([
      ["question", "api", 4, 2], ["question", "offline", 1, 2], ["change", "links", 2, 2],
      ["change", "links", 3, 2], ["change", "mail", undefined, undefined],
    ]);
    expect(new Set(updates.map(u => u.key)).size).toBe(5);
    expect(updates[2]?.title).toBe("Comment 2 · Keep the old links · LINKS");
    expect(updates[3]?.target).toEqual({ page: { kind: "item", item: "links" }, chain: 3, seq: 2 });
    expect(readingUpdates(view([], [], { items: [item("api", 1, "stale")] }))).toMatchObject([{ kind: "change", item: "api" }]);
  });

  it("keeps a writer's exact reply after a private answer, without turning that answer into a decision", () => {
    const mixed = { ...chain(1), entries: [request, reply, ask, answer] };
    const privateOnly = { ...chain(2, "api"), entries: [ask, answer] };
    const review = view([mixed, privateOnly], [fix(1), { ...fix(2), replySeq: 4 }]);
    expect(activityFacts(review).map(f => f.kind)).toEqual(["fix", "reply", "reply"]);
    expect(readingUpdates(review)).toEqual(readingUpdates(view([chain(1)], [fix(1)])));
    expect(readingUpdates(review)).toMatchObject([{ kind: "change", target: { chain: 1, seq: 2 } }]);
    expect(readingUpdates(view([mixed], [question(1)]))).toMatchObject([{ kind: "question", target: { chain: 1, seq: 2 } }]);
  });

  it("includes only a pending clarification, once, without attributing it to a writer", () => {
    const asked = { ...chain(3), entries: [ask, answer], ask: { clarification: { question: 3, reply: 4 } } };
    const notice = { kind: "question", id: "clarify/3/4", chain: 3, title: "Clarification", detail: answer.text, at: answer.at };
    const extra = { attention: [notice, notice], items: [{ ...item("links", 1), dive: "asking" }] };
    expect(readingUpdates(view([asked], [], extra))).toMatchObject([
      { kind: "question", clarification: true, target: { chain: 3, seq: 4 } },
    ]);
    expect(readingUpdates(view([{ ...asked, ask: null }], [], extra))).toEqual([]);
    expect(readingUpdates(view([{ ...asked, state: "approved" }], [], extra))).toEqual([]);
    expect(readingUpdates(view([asked], [], { attention: [{ ...notice, kind: "fix" }] })))
      .toMatchObject([{ kind: "question", clarification: true }]);
  });

  it("keeps one revision-bound stop as file notices change and drops it on reapproval", () => {
    const stale = (token: string, attention: unknown[]) => readingUpdates(view([], [], {
      items: [{ ...item("links", 1, "stale"), reviewCheck: { token, changed: true, questions: [] } }], attention,
    }));
    const first = stale("a", [changed]);
    expect(stale("a", [])).toEqual(first);
    expect(stale("b", [changed])[0]?.key).not.toBe(first[0]?.key);
    expect(readingUpdates(view([], [], { items: [item("links", 1, "approved")], attention: [changed] }))).toEqual([]);
  });

  it("rejects mismatched, unverified, superseded, removed and settled work", () => {
    for (const patch of [{ commits: [] }, { review: "foreign" }, { seq: 5 }, { replySeq: 1 },
      { outcome: "unverified" }, { outcome: "acknowledged", claim: "question" }]) {
      expect(readingUpdates(view([chain(1)], [{ ...fix(1), ...patch }]))).toEqual([]);
    }
    for (const patch of [{ gone: true }, { state: "approved" }, { parts: [{ seq: 1, state: "resolved" }] },
      { entries: [request, reply, { ...request, seq: 3 }, answer] }]) {
      expect(readingUpdates(view([{ ...chain(1), ...patch }], [question(1)]))).toEqual([]);
    }
    for (const patch of [{ items: [] }, { review: { id: "demo", settledAt: "today" } }, { completedAt: "today" }]) {
      expect(readingUpdates(view([chain(1)], [fix(1)], patch))).toEqual([]);
    }
    expect(readingUpdates(view([], [], { attention: [{ ...changed, kind: "fix" }, { ...changed, item: "missing" }] }))).toEqual([]);
  });

  it("shows a running assignment without offering an early fix, and its writer question immediately", () => {
    const running = view([{ ...chain(1), state: "working", entries: [request] }], [{ ...fix(1), replySeq: null, outcome: null }], {}, "working");
    expect([...workingItems(running)]).toEqual(["links"]);
    expect(readingUpdates(running)).toEqual([]);
    expect(readingUpdates(view([chain(1)], [fix(1)], {}, "working"))).toEqual([]);
    const duringEdit = view([chain(1)], [fix(1)], {
      items: [item("links", 1, "stale"), item("api", 2, "stale")], attention: [changed],
    }, "working");
    expect(readingUpdates(duringEdit).map(update => update.item)).toEqual(["api"]);
    const pending = view([chain(1)], [question(1)], {}, "working");
    expect(workingItems(pending).size).toBe(0);
    expect(readingUpdates(pending)).toMatchObject([{ kind: "question", target: { chain: 1, seq: 2 } }]);
    expect(workingItems(view([chain(1)], [fix(1)], {}, "unknown")).size).toBe(0);
    expect(workingItems(view([chain(1)], [{ ...fix(1), review: "elsewhere" }], {}, "working")).size).toBe(0);
    expect(workingItems(view([chain(1, "removed")], [fix(1)], {}, "working")).size).toBe(0);
  });
});

function render(review: ReviewView, panel = false, expanded = true) {
  const reading: ContextType<typeof ReadingContext> = {
    ready: true, read: new Set(review.items.map(i => i.id)), parked: new Set(), notes: new Map(),
    decisions: new Map(), reminders: new Map(), noteSources: new Map(), save: vi.fn(), ownSave: () => false,
  };
  const groups = contentsGroups(review, false);
  const memory = new ReviewMemory({}, review.review.id, {
    chapter: expanded ? "chapter-2" : null, notificationReads: activityFacts(review).map(f => f.key),
  }, vi.fn());
  const child = panel ? createElement(ReviewPanel, {
    memory, review, updates: readingUpdates(review), failed: false, current: "api" as ItemId, context: null, overview: false, comments: false,
    tab: "items", onTab: vi.fn(), inOrder: false, onInOrder: vi.fn(), treeFilter: "all", onTreeFilter: vi.fn(),
    file: null, onFile: vi.fn(), onOverview: vi.fn(), onComments: vi.fn(), onRevisit: vi.fn(), onProgress: vi.fn(),
    onChangeVisit: vi.fn(), onItem: vi.fn(), onSync: vi.fn(),
  }) : createElement(ChapterCheckpoint, {
    review, updates: readingUpdates(review), current: groups[1]!, onChangeVisit: vi.fn(), onItem: vi.fn(), onChain: vi.fn(), onFinish: vi.fn(), onOverview: vi.fn(),
  });
  return renderToStaticMarkup(createElement(TooltipProvider, null, createElement(SidebarProvider, null,
    createElement(ReadingContext.Provider, { value: reading }, child))));
}

it("keeps approvals left and one named indicator right on direct, nested and collapsed rows after reading everything", () => {
  const review = view([chain(1), chain(2, "offline")], [fix(1), question(2)], {
    items: [item("links", 1, "approved"), item("api", 2), item("offline", 2)],
  });
  const html = render(review, true);
  expect(html).toMatch(/data-item-row="links".*data-approval-mark="approved".*data-item-row-title.*data-reading-indicator="change"/);
  expect(html).toMatch(/data-item-row="offline".*data-approval-mark="none".*data-reading-indicator="question".*Needs your answer/);
  expect(html).not.toContain("data-reply-mark");
  expect(html).toMatch(/data-next-change.*Comment 2.*Review updates · 2/);
  expect(render(review, true, false)).toMatch(/Offline errors.*data-reading-indicator="question".*Needs your answer/);
});

it("offers one primary action at the end of a chapter and keeps outstanding work in earlier chapters reachable", () => {
  const review = view([chain(1), chain(2, "offline")], [fix(1), question(2)]);
  const html = render(review);
  expect(html).toContain("End of Offline errors");
  expect(html).toMatch(/1 question and 1 change need your review.*data-checkpoint-update="question".*Review updates/);
  expect(html.match(/data-variant="accent"/g)).toHaveLength(1);
  expect(html).not.toMatch(/data-checkpoint-decision|Open conversations/);
  expect(render(view([chain(1)], [fix(1)]))).toMatch(/LINKS.*Check the change/);
  expect(render(view([chain(1)], [question(1)]))).toMatch(/The writer has a question about.*LINKS.*Answer question/);
  const running = view([chain(2, "api")], [fix(2)], {}, "working");
  expect(render(running)).toContain("The writer is working on API.");
  expect(render(running)).not.toContain('data-checkpoint-decision="api"');
  expect(render(running, true)).toMatch(/data-reading-indicator="working".*Writer working/);
  expect(render(running, true)).not.toContain("data-next-change");
});
