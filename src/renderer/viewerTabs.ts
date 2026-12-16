import type { ItemView } from "../core/types";
import type { ViewerState } from "./Viewer";

/** The panel's views in the order their tabs stand, and the one it shows. No views means the panel is shut. */
export type ViewerTabs = { readonly open: readonly ViewerState[]; readonly active: number };

export const NO_TABS: ViewerTabs = { open: [], active: 0 };

export const shownTab = (tabs: ViewerTabs): ViewerState | null => tabs.open[tabs.active] ?? null;

/** A tab is one screenshot, or one file of one diff: a screenshot's side and the item a diff steps through are its state. */
export const tabKey = (state: ViewerState): string => (state.kind === "shot" ? `shot:${state.item}:${state.index}` : `diff:${state.thread ?? ""}:${state.path}`);

/** The item's files the review's diff changes, a view each, in the item's order. */
export function itemDiffs(item: ItemView): ViewerState[] {
  return item.files.flatMap((f) => (f.change === null ? [] : [{ kind: "diff" as const, path: f.change.path, thread: null, item: item.id }]));
}

type Entry = { readonly state: ViewerState; readonly shown: boolean };

/** Views in order with the one to show marked. A view listed twice keeps its first tab, which takes the mark if either had it. */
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
    } else if (state.kind === "diff" && state.pinned) {
      open[was] = state;
    }
    if (shown && active === -1) active = was ?? open.length - 1;
  }
  return { open, active: active >= 0 ? active : Math.max(0, Math.min(fallback, open.length - 1)) };
}

/** Opens a view in a tab of its own beside the shown one, or brings forward the tab that has it. */
export function openTab(tabs: ViewerTabs, state: ViewerState): ViewerTabs {
  const at = tabs.open.findIndex((s) => tabKey(s) === tabKey(state));
  if (at >= 0) return { open: tabs.open.map((s, i) => (i === at && !(s.kind === "diff" && s.pinned) ? state : s)), active: at };
  const index = tabs.open.length === 0 ? 0 : tabs.active + 1;
  return { open: [...tabs.open.slice(0, index), state, ...tabs.open.slice(index)], active: index };
}

/** Puts a view in the shown tab's place, as `[` and `]` do. A view that has a tab already brings that tab forward. */
export function replaceTab(tabs: ViewerTabs, state: ViewerState): ViewerTabs {
  if (tabs.open.length === 0) return { open: [state], active: 0 };
  const at = tabs.open.findIndex((s) => tabKey(s) === tabKey(state));
  const index = at >= 0 ? at : tabs.active;
  return { open: tabs.open.map((s, i) => (i === index ? state : s)), active: index };
}

export function closeTab(tabs: ViewerTabs, index: number): ViewerTabs {
  const open = tabs.open.filter((_, i) => i !== index);
  const active = index < tabs.active ? tabs.active - 1 : tabs.active;
  return { open, active: Math.max(0, Math.min(active, open.length - 1)) };
}

/** Shuts every tab `drop` picks. */
export function dropTabs(tabs: ViewerTabs, drop: (state: ViewerState) => boolean): ViewerTabs {
  return settle(
    tabs.open.flatMap((state, i) => (drop(state) ? [] : [{ state, shown: i === tabs.active }])),
    tabs.active,
  );
}

/**
 * The panel as the user moves to another page. The overview shuts each tab of an item's own screenshots and files. On another
 * item, the last item's screenshots become this item's first one, and its diffs become this item's: all of them when
 * the panel had more than one, or else its first.
 */
export function followItem(tabs: ViewerTabs, item: ItemView | null, overview: boolean): ViewerTabs {
  if (overview) return dropTabs(tabs, (s) => s.kind === "shot" || (!s.pinned && s.item !== null && s.thread === null));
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
  return settle(entries, tabs.active);
}
