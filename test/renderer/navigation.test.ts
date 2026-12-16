import { describe, expect, it } from "vitest";
import { NO_PREFS } from "../../src/core/prefs";
import type { ItemId, ItemView, ReviewView } from "../../src/core/types";
import { catchUp, groupedFacts, statusFacts, AWAY_MS } from "../../src/renderer/navigation/notifications";
import { overview, previous, readGuide, readRoute, reconcile, reviewPrefs, visit } from "../../src/renderer/navigation/state";
import { availableTabs, readTabs } from "../../src/renderer/viewerTabs";

const first = "first" as ItemId;
const second = "second" as ItemId;
const page = { kind: "item", item: first } as const;
const diff = { kind: "diff", item: first, path: "a.ts", thread: null, pinned: true } as const;
const shot = { kind: "shot", item: first, index: 0, side: "after" } as const;
const review = {
  review: { settledAt: null }, git: { kind: "ok" }, files: [{ path: "a.ts" }], threads: [], chains: [], itemChains: [],
  items: [{ id: first, title: "First", approval: { state: "none" } }, { id: second, title: "Second", approval: { state: "none" } }],
} as unknown as ReviewView;

describe("review resumption", () => {
  it("round-trips a detour with the original tabs, active file, location and comments filter", () => {
    const start = readRoute({ page, tabs: { active: 1, open: [shot, diff] } });
    const comments = visit(start, { kind: "comments", filter: "waiting" }, false, 190);
    const target = visit({ ...comments, tabs: readTabs(null) }, { kind: "item", item: second }, false, 33);
    const resumed = readRoute(JSON.parse(JSON.stringify(target)));
    const back = previous(resumed);
    expect(back.page).toEqual(comments.page);
    expect(back.restored?.top).toBe(33);
    expect(previous(back)).toMatchObject({ ...start, restored: { top: 190 } });
  });

  it("handles a jump on the same page and caps page history", () => {
    const start = readRoute({ page });
    expect(visit(start, page)).toBe(start);
    expect(previous(visit(start, page, false, 500, true)).restored?.top).toBe(500);
    let at = start;
    for (let i = 0; i < 65; i++) at = visit(at, i % 2 ? page : overview);
    expect(at.back).toHaveLength(50);
    expect(visit(at, page, true).back).toEqual(at.back);
  });

  it("drops malformed addresses and skips removed items on Back", () => {
    const gone = { kind: "item", item: "deleted" };
    const at = readRoute({ page: gone, back: [{ page }, { page: gone }, null, { page: { kind: "item", item: "../foo" } }] });
    expect(reconcile(at, review).page).toEqual(overview);
    expect(previous(reconcile(at, review)).page).toEqual(page);
    expect(readRoute({ page: { kind: "comments", filter: "invalid", at: -2 } }).page).toEqual({ kind: "comments", filter: "all" });
    expect(readRoute({ page: null, tabs: false, back: {} })).toEqual(readRoute({}));
  });

  it("keeps the selected tab through corrupt rows and temporary Git failures, prunes gone files and shots", () => {
    const tabs = readTabs({ open: [null, shot, diff, { ...diff, thread: -2 }, { ...diff, path: "gone.ts" }, { ...diff, thread: 12 }], active: 2 });
    expect(tabs.active).toBe(1);
    const item = { id: first, content: { shots: [] } } as unknown as ItemView;
    expect(availableTabs(tabs, review, item)).toEqual({ active: 0, open: [diff] });
    const offline = { ...review, git: { kind: "missing" }, files: [] } as unknown as ReviewView;
    expect(availableTabs(tabs, offline, null).open).toHaveLength(3);
    expect(availableTabs(tabs, { ...review, review: { ...review.review, settledAt: "today" } }, null).open).toEqual([shot]);
  });

  it("preserves guide defaults and applies saved reading choices only to their own review", () => {
    expect(readGuide({})).toEqual({ open: true, pinned: false, peek: false });
    expect(readGuide({ guide: { pinned: true } }).pinned).toBe(true);
    expect(reviewPrefs({ folds: ["risk", "old"], inOrder: true, viewerWidth: 530 }, NO_PREFS)).toMatchObject({ inOrder: true, folds: ["risk"], panes: { viewer: 530 } });
    expect(reviewPrefs({}, NO_PREFS)).toEqual(NO_PREFS);
  });
});

const update = { id: "one", kind: "fix", at: "today", title: "Fix is ready", detail: "Check the latest result", item: second } as const;
const facts = statusFacts({ ...review, attention: [update, { ...update, id: "two" }] });

describe("global notifications", () => {
  it("groups a batch once, dismisses identities independently and leaves new work visible", () => {
    const groups = groupedFacts(facts, []);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe("2 proposed fixes");
    expect(groupedFacts(facts, groups[0]?.keys)).toHaveLength(0);
    const next = statusFacts({ ...review, attention: [{ ...update, at: "tomorrow" }] });
    expect(groupedFacts(next, groups[0]?.keys)[0]?.target.page).toEqual({ kind: "item", item: second });
    expect(JSON.stringify(groups[0]?.keys)).not.toContain(update.detail);
  });

  it("only catches up a returning reader on new, undismissed events after a meaningful absence", () => {
    const visit = { at: 10, keys: [facts[0]!.key] };
    expect(catchUp(facts, undefined, [], 2 * AWAY_MS)).toHaveLength(0);
    expect(catchUp(facts, visit, [], AWAY_MS)).toHaveLength(0);
    expect(catchUp(facts.slice(0, 1), visit, [], 2 * AWAY_MS)).toHaveLength(0);
    expect(catchUp(facts, visit, [facts[1]!.key], 2 * AWAY_MS)).toHaveLength(0);
    expect(catchUp(facts, visit, [], 2 * AWAY_MS)[0]?.keys).toEqual([facts[1]!.key]);
  });

  it("links replies to a live chain, falling back to Comments if its item was removed", () => {
    const chain = { n: 7, state: "waiting", entries: [{ seq: 2, at: "now" }], anchor: { kind: "item", item: first } };
    const withReply = { ...review, itemChains: [chain] } as unknown as ReviewView;
    expect(statusFacts(withReply)[0]?.target).toEqual({ page, chain: 7 });
    expect(statusFacts({ ...withReply, items: [] })[0]?.target.page).toEqual({ kind: "comments", filter: "waiting", at: 7 });
    expect(statusFacts({ ...withReply, review: { ...withReply.review, settledAt: "today" } })).toEqual([]);
  });
});
