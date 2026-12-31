import { describe, expect, it } from "vitest";
import { NO_PREFS } from "../../src/core/prefs";
import type { ChapterN, ItemId, ItemView, ReviewView, ThreadN } from "../../src/core/types";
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

  it("keeps where the user was at a stop they left for another device's place, and drops what isn't that", () => {
    const left = { tab: "diff::a.ts", files: [["focus:diff::a.ts", [7, 20]]] };
    const saved = { page, tabs: { active: 0, open: [diff] }, back: [{ page, left }, { page, left: { tab: null, files: [] } }] };
    const at = readRoute(JSON.parse(JSON.stringify(saved)));
    expect(at.back.map((stop) => stop.left)).toEqual([left, { tab: null, files: [] }]);
    expect(readRoute(JSON.parse(JSON.stringify(at)))).toEqual(at);

    const bad = [undefined, null, "a.ts", {}, { tab: 3, files: [] }, { tab: null }, { tab: null, files: "a.ts" }];
    for (const wrong of bad) expect(readRoute({ page, back: [{ page, left: wrong }] }).back[0]).not.toHaveProperty("left");
    const rows = [null, "a.ts", ["a.ts"], ["a.ts", [1]], ["a.ts", [-1, 0]], [3, [1, 1]], ["a.ts", [1, "2"]], ["b.ts", [1, 2, 3]]];
    expect(readRoute({ page, back: [{ page, left: { tab: null, files: rows } }] }).back[0]!.left).toEqual({ tab: null, files: [["b.ts", [1, 2]]] });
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

describe("restoring an incomplete review", () => {
  const start = visit(readRoute({ page, tabs: { active: 0, open: [diff] } }), { kind: "item", item: second }, false, 295);
  const empty = { ...review, items: [], chapters: [], tally: { total: 0 } } as unknown as ReviewView;

  it("preserves the page, code and history while published lists are incomplete", () => {
    const partial = { ...empty, items: review.items.slice(0, 1), tally: { ...empty.tally, total: 2 } };
    expect(reconcile(start, partial)).toBe(start);
    expect(reconcile(start, { ...empty, chapters: [{ ready: true, n: 1 as ChapterN, title: "First", files: 0, blurb: "" }] })).toBe(start);
    expect(reconcile(start, review)).toBe(start);
    expect(previous(reconcile(start, review))).toMatchObject({ page, restored: { top: 295 }, tabs: start.tabs });
  });

  it("distinguishes an active writer from an old thread left open after generation", () => {
    const generating: ReviewView = { ...empty, threads: [{
      n: 1 as ThreadN, thread: null, title: "Write review", link: null, mode: "tip", branch: null, settles: false, work: null,
      scope: { kind: "review", purpose: "generate" }, phase: { kind: "started" },
    }] };
    expect(reconcile(start, generating)).toBe(start);
    const writer = { key: "1", title: "Writer", role: "writer", status: "running", pending: 0, at: "now" } as const;
    expect(reconcile(start, { ...generating, sessions: [writer] })).toBe(start);
    expect(reconcile(start, { ...generating, sessions: [{ ...writer, status: "completed" }] }))
      .toEqual({ page: overview, tabs: start.tabs, back: [] });
    expect(reconcile(start, empty).page).toEqual(overview);
  });
});

describe("notification destinations", () => {
  const clarify = { ...update, kind: "question", chain: 3, title: "Clarify the scope", detail: "Include existing trips?" };
  const chain = {
    n: 3, state: "waiting", anchor: { kind: "item", item: first },
    entries: [{ seq: 2, at: "today" }], ask: { clarification: { question: 1, reply: 2 } },
  };
  const view = { ...review, privateRuntime: true, itemChains: [chain], attention: [clarify] } as unknown as ReviewView;

  it("routes a clarification to the conversation's live anchor and never notifies twice", () => {
    const rows = statusFacts(view);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "question", title: clarify.title, target: { page, chain: 3 } });
    expect(groupedFacts(rows, [rows[0]!.key])).toEqual([]);
    expect(statusFacts({ ...view, attention: [] })[0]).toMatchObject({ kind: "question", target: { page, chain: 3 } });
    expect(statusFacts({ ...view, items: [] })[0]?.target).toEqual({ page: { kind: "comments", filter: "waiting", at: 3 } });
    const whole = { ...view, chains: [{ ...chain, anchor: { kind: "review" } }], itemChains: [] } as unknown as ReviewView;
    expect(statusFacts(whole)[0]?.target).toEqual({ page: overview, chain: 3, seq: 2 });
  });

  it("groups related fixes without discarding the item or merging different work destinations", () => {
    expect(groupedFacts(facts, [])[0]?.target).toEqual({ page: { kind: "item", item: second } });
    const targets = [{ kind: "agent" }, { kind: "session", key: "session-3" }, { kind: "release", operation: 9 }] as const;
    const attention = targets.map((target, index) => ({ ...update, id: String(index), kind: "request" as const, target }));
    const rows = statusFacts({ ...review, attention });
    const [group] = groupedFacts([...rows, ...rows], []);
    expect(group?.keys).toHaveLength(3);
    expect(group?.choices?.map(row => row.target.work)).toEqual(targets);
    expect(groupedFacts(rows, group?.keys.slice(1))[0]?.target).toEqual({ page: overview, work: targets[0] });
    expect(groupedFacts(rows, group?.keys)).toEqual([]);
  });

  it("uses the actual file path for unmapped changes and prefers an affected item when available", () => {
    const file = { ...update, kind: "changed", id: "file/a.ts/version", detail: "a.ts", item: undefined } as const;
    const [unmapped, mapped, unknown] = statusFacts({
      ...review, attention: [file, { ...file, item: second }, { ...file, detail: "absent.ts" }],
    });
    expect(unmapped?.target).toEqual({ page: overview, file: "a.ts" });
    expect(mapped?.target).toEqual({ page: { kind: "item", item: second } });
    expect(unknown?.target).toEqual({ page: overview, status: true });
  });

  it("keeps blocking questions first and directs failed tests separately from a stopped application", () => {
    const updates = ["test/a", "service/3"].map(id => ({ ...update, kind: "test" as const, id }));
    const task = { ...update, kind: "assignment", target: { kind: "assignment", id: 14 } } as const;
    const rows = statusFacts({ ...view, attention: [...updates, task, ...view.attention!] });
    const groups = groupedFacts(rows, []);
    expect(groups.map(group => group.kind)).toEqual(["question", "assignment", "test"]);
    expect(groups[1]?.target).toEqual({ page: overview, work: task.target });
    expect(groups[2]?.choices?.map(row => row.target.verify)).toEqual(["tests", "application"]);
  });
});
