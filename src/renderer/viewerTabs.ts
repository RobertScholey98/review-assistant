import { parseItemId, parseThreadN, type ItemView, type ReviewView } from "../core/types";
import type { ViewerState } from "./Viewer";

/** The panel's views in the order their tabs stand, and the one it shows. No views means the panel is shut. */
export type ViewerTabs = {
  readonly open: readonly ViewerState[];
  readonly active: number;
  /** Only keys of open source tabs. Their pins, positions and current item stay with the tab. */
  readonly codeBack?: readonly string[];
  readonly codeForward?: readonly string[];
};

export const NO_TABS: ViewerTabs = { open: [], active: 0 };

export const shownTab = (tabs: ViewerTabs): ViewerState | null => tabs.open[tabs.active] ?? null;

/** A tab is one screenshot, or one file of one diff: a screenshot's side and the item a diff steps through are its state. */
export const tabKey = (state: ViewerState): string => (state.kind === "shot" ? `shot:${state.item}:${state.index}` : `diff:${state.thread ?? ""}:${state.path}`);

const HISTORY_LIMIT = 50;

function history(tabs: ViewerTabs, back: readonly unknown[], forward: readonly unknown[]): ViewerTabs {
  const keys = new Set(tabs.open.filter((s) => s.kind === "diff").map(tabKey));
  const active = shownTab(tabs);
  const trim = (from: readonly unknown[]) => {
    const stack: string[] = [];
    for (const key of from.slice(-HISTORY_LIMIT)) {
      if (typeof key === "string" && keys.has(key) && key !== stack.at(-1)) stack.push(key);
    }
    if (active && stack.at(-1) === tabKey(active)) stack.pop();
    return stack;
  };
  const codeBack = trim(back);
  const codeForward = trim(forward);
  return { open: tabs.open, active: tabs.active, ...(codeBack.length && { codeBack }), ...(codeForward.length && { codeForward }) };
}

function visit(tabs: ViewerTabs, next: ViewerTabs): ViewerTabs {
  const before = shownTab(tabs);
  const after = shownTab(next);
  const back = tabs.codeBack ?? [];
  const forward = tabs.codeForward ?? [];
  if (!before || (after && tabKey(before) === tabKey(after))) return history(next, back, forward);
  // Looking at a screenshot and returning to the same source is not a new code visit.
  if (before.kind === "shot" && after && tabKey(after) === back.at(-1)) return history(next, back, forward);
  return history(next, before.kind === "diff" ? [...back, tabKey(before)] : back, after?.kind === "diff" ? [] : forward);
}

export function selectTab(tabs: ViewerTabs, key: string): ViewerTabs {
  const active = tabs.open.findIndex((s) => tabKey(s) === key);
  return active < 0 || tabs.active === active ? tabs : visit(tabs, { ...tabs, active });
}

export function codeHistory(tabs: ViewerTabs, by: -1 | 1): ViewerTabs {
  const current = shownTab(tabs);
  const stack = by === -1 ? tabs.codeBack : tabs.codeForward;
  if (current?.kind !== "diff" || !stack?.length) return tabs;
  const active = tabs.open.findIndex((s) => tabKey(s) === stack.at(-1));
  if (active < 0) return tabs;
  const remaining = stack.slice(0, -1);
  const opposite = [...((by === -1 ? tabs.codeForward : tabs.codeBack) ?? []), tabKey(current)];
  return by === -1 ? history({ ...tabs, active }, remaining, opposite) : history({ ...tabs, active }, opposite, remaining);
}

/** The item's files the review's diff changes, a view each, in the item's order. */
export function itemDiffs(item: ItemView): ViewerState[] {
  return item.files.flatMap((f) => (f.change === null ? [] : [{ kind: "diff" as const, path: f.change.path, thread: null, item: item.id }]));
}

type Entry = { readonly state: ViewerState; readonly shown: boolean };

const pinned = (state: ViewerState | undefined): boolean => state?.kind === "diff" && !!state.pinned;

/**
 * Views in order with the one to show marked. A view listed twice keeps its first tab, which takes the mark if either
 * had it. The tab holds the pinned one of the two, or else the one to show: it can carry the line the user was sent to.
 */
function settle(entries: readonly Entry[], fallback: number): ViewerTabs {
  const open: ViewerState[] = [];
  const at = new Map<string, number>();
  let active = -1;
  for (const { state, shown } of entries) {
    const key = tabKey(state);
    const was = at.get(key);
    if (was === undefined) {
      at.set(key, open.length);
      open.push(state);
    } else if (pinned(state) || (shown && !pinned(open[was]))) {
      open[was] = state;
    }
    if (shown && active === -1) active = was ?? open.length - 1;
  }
  return { open, active: active >= 0 ? active : Math.max(0, Math.min(fallback, open.length - 1)) };
}

/** Opens a view in a tab of its own beside the shown one, or brings forward the tab that has it. */
export function openTab(tabs: ViewerTabs, state: ViewerState): ViewerTabs {
  const at = tabs.open.findIndex((s) => tabKey(s) === tabKey(state));
  if (at >= 0) {
    const existing = tabs.open[at]!;
    let next = state;
    if (existing.kind === "diff" && existing.pinned && state.kind === "diff") {
      // A citation can move the reader inside a pin without changing what it follows.
      next = state.focusLine || state.focusRequest
        ? { ...existing, focusLine: state.focusLine, focusRequest: state.focusRequest, focusRevision: state.focusRevision, showChanges: state.showChanges }
        : existing;
    }
    return visit(tabs, { open: tabs.open.map((s, i) => i === at ? next : s), active: at });
  }
  const index = tabs.open.length === 0 ? 0 : tabs.active + 1;
  return visit(tabs, { open: [...tabs.open.slice(0, index), state, ...tabs.open.slice(index)], active: index });
}

/** Puts a view in the shown tab's place, as `[` and `]` do. A view that has a tab already brings that tab forward. */
export function replaceTab(tabs: ViewerTabs, state: ViewerState): ViewerTabs {
  if (tabs.open.length === 0) return { open: [state], active: 0 };
  const at = tabs.open.findIndex((s) => tabKey(s) === tabKey(state));
  const current = shownTab(tabs);
  if (current?.kind === "diff" && current.pinned && at !== tabs.active) return openTab(tabs, state);
  const destination = tabs.open[at];
  if (at !== tabs.active && destination?.kind === "diff" && destination.pinned) return selectTab(tabs, tabKey(destination));
  const index = at >= 0 ? at : tabs.active;
  return visit(tabs, { open: tabs.open.map((s, i) => (i === index ? state : s)), active: index });
}

export function closeTab(tabs: ViewerTabs, index: number): ViewerTabs {
  const open = tabs.open.filter((_, i) => i !== index);
  const active = index < tabs.active ? tabs.active - 1 : tabs.active;
  return history({ open, active: Math.max(0, Math.min(active, open.length - 1)) }, tabs.codeBack ?? [], tabs.codeForward ?? []);
}

/** Shuts every tab `drop` picks. */
export function dropTabs(tabs: ViewerTabs, drop: (state: ViewerState) => boolean): ViewerTabs {
  return history(settle(
    tabs.open.flatMap((state, i) => (drop(state) ? [] : [{ state, shown: i === tabs.active }])),
    tabs.active,
  ), tabs.codeBack ?? [], tabs.codeForward ?? []);
}

/**
 * The panel as the user moves to another page. The overview shuts each tab of an item's own screenshots and files. On another
 * item, the last item's screenshots become this item's first one, and its diffs become this item's: all of them when
 * the panel had more than one, or else its first.
 */
export function followItem(tabs: ViewerTabs, item: ItemView | null, overview: boolean): ViewerTabs {
  if (overview) {
    const specific = (s: ViewerState) => s.kind === "shot" || (!s.pinned && s.item !== null && s.thread === null);
    return tabs.open.some(specific) ? dropTabs(tabs, specific) : tabs;
  }
  if (item === null) return tabs;
  const left = (s: ViewerState) => (s.kind !== "diff" || !s.pinned) && s.item !== null && s.item !== item.id;
  if (!tabs.open.some(left)) return tabs;
  const diffs = itemDiffs(item);
  const takeAll = tabs.open.filter((s) => left(s) && s.kind === "diff").length > 1;
  const entries: Entry[] = [];
  let placed = false;
  for (const [i, s] of tabs.open.entries()) {
    const shown = i === tabs.active;
    if (!left(s)) {
      entries.push({ state: s, shown });
    } else if (s.kind === "shot") {
      if (item.content.shots.length > 0) entries.push({ state: { kind: "shot", item: item.id, index: 0, side: s.side }, shown });
    } else if (!placed) {
      // This item's diffs stand where the last item's first diff tab stood.
      placed = true;
      for (const [n, state] of diffs.slice(0, takeAll ? undefined : 1).entries()) entries.push({ state, shown: shown && n === 0 });
    } else if (shown && diffs[0] !== undefined) {
      entries.push({ state: diffs[0], shown });
    }
  }
  return visit(tabs, settle(entries, tabs.active));
}

/** Read only viewer addresses, never arbitrary data from an earlier version of the app. */
export function readTabs(value: unknown): ViewerTabs {
  if (!value || typeof value !== "object" || !("open" in value) || !Array.isArray(value.open)) return NO_TABS;
  const active = "active" in value && typeof value.active === "number" && Number.isSafeInteger(value.active) ? value.active : 0;
  const entries: Entry[] = [];
  for (const [i, raw] of value.open.entries()) {
    if (!raw || typeof raw !== "object") continue;
    const item = typeof raw.item === "string" ? parseItemId(raw.item) : null;
    const shown = i === active;
    if (raw.kind === "shot" && item && Number.isSafeInteger(raw.index) && raw.index >= 0) {
      const side = raw.side === "before" || raw.side === "after" ? raw.side : "both";
      entries.push({ state: { kind: "shot", item, index: raw.index, side }, shown });
    } else if (raw.kind === "diff" && typeof raw.path === "string" && raw.path) {
      const thread = parseThreadN(raw.thread);
      if (raw.thread !== null && !thread) continue;
      const revision = typeof raw.focusRevision === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(raw.focusRevision)
        ? raw.focusRevision : undefined;
      entries.push({ state: {
        kind: "diff", item, path: raw.path, thread,
        ...(raw.pinned === true && !thread && { pinned: true }),
        ...(Number.isSafeInteger(raw.focusLine) && raw.focusLine > 0 && (raw.focusRevision === undefined || revision)
          && { focusLine: raw.focusLine, ...(revision && { focusRevision: revision }) }),
        ...(Number.isSafeInteger(raw.focusRequest) && raw.focusRequest > 0 && { focusRequest: raw.focusRequest }),
      }, shown });
    }
  }
  return history(settle(entries, active),
    "codeBack" in value && Array.isArray(value.codeBack) ? value.codeBack : [],
    "codeForward" in value && Array.isArray(value.codeForward) ? value.codeForward : []);
}

/** A temporary Git failure says nothing about whether a file was removed. */
export function availableTabs(tabs: ViewerTabs, review: ReviewView, item: ItemView | null): ViewerTabs {
  if (!tabs.open.length) return tabs;
  const paths = new Set(review.files.map((file) => file.path));
  const ids = new Set(review.items.map((row) => row.id));
  const keep = (state: ViewerState) => {
    if (state.kind === "shot") return ids.has(state.item) && (state.item !== item?.id || state.index < item.content.shots.length);
    if (review.review.settledAt !== null) return false;
    if (state.thread === null) {
      // Explicit references can name shared source outside the changed-file list.
      return review.git.kind !== "ok" || paths.has(state.path) || !!state.focusLine || !!state.focusRequest;
    }
    const thread = review.threads.find((row) => row.n === state.thread);
    return !!thread && (!thread.work || thread.work.files.some((file) => file.path === state.path));
  };
  const available = tabs.open.every(keep) ? tabs : dropTabs(tabs, (state) => !keep(state));
  const removed = (state: ViewerState) => state.kind === "diff" && state.item !== null && !ids.has(state.item);
  if (!available.open.some(removed)) return available;
  return { ...available, open: available.open.map((state) => state.kind === "diff" && removed(state) ? { ...state, item: null } : state) };
}
