import { useState } from "react";
import type { PaneLimits } from "../hooks/use-pane-width";
import type { ReviewMemory } from "../navigation/storage";

/** The order of a review nobody has rearranged, and of the footer's toggles, which are labels rather than positions. */
export const paneNames = ["review", "diff", "chat", "browser"] as const;
export type Pane = typeof paneNames[number];

/** The width of every open pane but the flexible one. An older save can also hold a 0 for a closed pane. */
type Sizes = Partial<Record<Pane, number>>;
const min: Record<Pane, number> = { review: 352, diff: 340, chat: 304, browser: 320 };
const divider = 12;
/** The share of the room a pane takes before anyone drags it, by how many panes are open. */
const share: Record<Pane, readonly number[]> = {
  review: [0, 0, 0.45, 0.34, 0.25],
  diff: [0, 0, 0.55, 0.34, 0.26],
  chat: [0, 0, 0.45, 0.32, 0.22],
  browser: [0, 0, 0.5, 0.36, 0.27],
};

/**
 * The widths of one window's open `panes`, given left to right, in `room`. The leftmost takes the room the others leave.
 * Each of the others has its own width and a handle on its left edge, which trades width with the pane before it.
 */
export function paneLayout(room: number, panes: readonly Pane[], saved?: Sizes) {
  const gaps = divider * (panes.length - 1);
  const minimum = panes.reduce((sum, p) => sum + min[p], gaps);
  const wrap = room < minimum && panes.length > 1;
  const width = wrap ? room * panes.length : room - gaps;
  const large = width > 1280;
  const normal = (pane: Pane) => Math.round(width * share[pane][panes.length]!);
  const sizes: Record<Pane, number> = { review: 0, diff: 0, chat: 0, browser: 0 };
  const limits: Partial<Record<Pane, PaneLimits>> = {};
  // Sized from the right, each pane leaves every pane on its left at least its minimum.
  let left = width;
  let least = panes.reduce((sum, p) => sum + min[p], 0);
  for (const [at, pane] of [...panes.entries()].reverse()) {
    least -= min[pane];
    // A line of chat reads badly past this, so only a drag takes it wider.
    const wanted = pane === "chat" ? Math.min(large ? 680 : 520, normal(pane)) : normal(pane);
    sizes[pane] = wrap ? room : at === 0 ? left : Math.max(min[pane], Math.min(left - least, saved?.[pane] ?? wanted));
    left -= sizes[pane];
  }
  for (const [at, pane] of panes.entries()) {
    const before = panes[at - 1];
    if (before) limits[pane] = { min: min[pane], max: sizes[pane] + sizes[before] - min[before], fallback: normal(pane) };
  }
  return { ...sizes, minimum, wrap, panes, gaps: wrap ? 0 : gaps, limits };
}

/**
 * Where a set of open panes keeps its widths. A pane is as wide wherever it stands among the others, so their order is
 * not part of the name. Which pane is flexible is, since that one has no width of its own to keep. The set's usual
 * flexible pane goes unsaid, which leaves every width saved before panes could move where it was.
 */
export function widthField(panes: readonly Pane[]) {
  const set = paneNames.filter(p => panes.includes(p));
  return "panels/" + set.join("-") + (panes[0] && panes[0] !== set[0] ? "@" + panes[0] : "");
}

type Layout = ReturnType<typeof paneLayout>;

/** The widths a layout keeps: all but the first pane's. */
export const ownWidths = (layout: Layout, panes: readonly Pane[]): Sizes => Object.fromEntries(panes.slice(1).map(p => [p, layout[p]]));

/** The same widths once a pane's handle has been dragged to `width`. What it gains, the pane before it gives up. */
export function resized(layout: Layout, pane: Pane, width: number): Sizes {
  const next = ownWidths(layout, layout.panes);
  const before = layout.panes[layout.panes.indexOf(pane) - 1];
  next[pane] = width;
  if (before && before !== layout.panes[0]) next[before] = layout[before] + layout[pane] - width;
  return next;
}

function readSizes(value: unknown, panes: readonly Pane[]): Sizes | undefined {
  const sizes = value as Sizes | null | undefined;
  return sizes && typeof sizes === "object" && panes.slice(1).every(p => Number.isFinite(sizes[p])) ? sizes : undefined;
}

/**
 * Lays out any window's open panes. Each combination remembers its own dividers, whichever window it stands in. Moving
 * the right one leaves the reading column alone.
 */
export function usePanels(memory: ReviewMemory) {
  const [, render] = useState(0);
  return (room: number, panes: readonly Pane[]) => panelsOf(memory, room, panes, () => render(v => v + 1));
}
export type Panels = ReturnType<typeof panelsOf>;

function panelsOf(memory: ReviewMemory, room: number, panes: readonly Pane[], changed: () => void) {
  const field = widthField(panes);
  const stored = readSizes(memory.fields[field], panes);
  const layout = paneLayout(room, panes, stored);
  return {
    ...layout,
    resize(pane: Pane, width: number) {
      memory.patch({ [field]: resized(layout, pane, width) });
      changed();
    },
    /**
     * Keeps every pane as wide as it looks when a move makes another one flexible. Widths the reviewer already chose for
     * that arrangement win, and ones nobody ever chose stay free to follow the window.
     */
    carry(order: readonly Pane[]) {
      const to = widthField(order);
      if (!layout.wrap && stored && to !== field && !readSizes(memory.fields[to], order)) memory.patch({ [to]: ownWidths(layout, order) });
    },
  };
}
