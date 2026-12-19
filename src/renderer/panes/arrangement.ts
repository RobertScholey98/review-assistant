import { useCallback, useRef, useState } from "react";
import type { Bounds } from "../../core/panes/window";
import { paneNames, type Pane } from "../chat/panes";
import type { ReviewMemory } from "../navigation/storage";

/** A window and the panes it holds, left to right. A closed pane keeps its place, so it opens again where it was. */
export type PaneWindow = { readonly id: string; readonly panes: readonly Pane[]; readonly bounds?: Bounds };
/** Every window, the main one first. Each pane is in exactly one of them. */
export type Arrangement = readonly [PaneWindow, ...PaneWindow[]];
export type Side = "before" | "after";

export const MAIN = "main";
export const USUAL: Arrangement = [{ id: MAIN, panes: paneNames }];

export const windowOf = (windows: Arrangement, pane: Pane): PaneWindow => windows.find(w => w.panes.includes(pane)) ?? windows[0];

/** A window left with nothing in it closes, except the main window. */
const occupied = ([main, ...others]: readonly PaneWindow[]): Arrangement => [main!, ...others.filter(w => w.panes.length > 0)];
const lift = (window: PaneWindow, pane: Pane): PaneWindow => window.panes.includes(pane) ? { ...window, panes: window.panes.filter(p => p !== pane) } : window;

/** Moves a pane to `index` in a window, counted among the other panes there. An unknown window changes nothing. */
export function movePane(windows: Arrangement, pane: Pane, to: string, index: number): Arrangement {
  if (!windows.some(w => w.id === to)) return windows;
  return occupied(windows.map(w => {
    const rest = lift(w, pane);
    return w.id === to ? { ...rest, panes: rest.panes.toSpliced(index, 0, pane) } : rest;
  }));
}

/** Whether a pane is the only open one in a window that holds panes, so that the window can go where the pane does. */
export const hasToItself = (windows: Arrangement, open: Readonly<Record<Pane, boolean>>, pane: Pane): boolean => {
  const { id, panes } = windowOf(windows, pane);
  return id !== MAIN && panes.every(p => p === pane || !open[p]);
};

/** Puts a pane in a window of its own. One that already has a window to itself takes that window with it. */
export function movePaneOut(windows: Arrangement, pane: Pane, { id, bounds }: { id: string; bounds: Bounds }): Arrangement {
  const from = windowOf(windows, pane);
  if (from.id !== MAIN && from.panes.length === 1) return occupied(windows.map(w => w === from ? { ...w, bounds } : w));
  return occupied([...windows.map(w => lift(w, pane)), { id, panes: [pane], bounds }]);
}

/** Closes a window. Its panes go to the right-hand end of the main window, which never closes. */
export function closeWindow(windows: Arrangement, id: string): Arrangement {
  const closed = windows.find(w => w.id === id);
  if (!closed || id === MAIN) return windows;
  const [main, ...others] = windows;
  return [{ ...main, panes: [...main.panes, ...closed.panes] }, ...others.filter(w => w !== closed)];
}

/** Remembers where the reviewer put a window. */
export function placeAt(windows: Arrangement, id: string, bounds: Bounds): Arrangement {
  const { x, y, width, height } = bounds;
  const at = windows.find(w => w.id === id);
  const was = at?.bounds;
  if (!at || id === MAIN || (was && was.x === x && was.y === y && was.width === width && was.height === height)) return windows;
  const [main, ...others] = windows;
  return [main, ...others.map(w => w === at ? { ...w, bounds: { x, y, width, height } } : w)];
}

/**
 * Brings a pane home when the main window has none open, as when the last file in it is closed while the rest stand
 * elsewhere. Review comes first, since it is what the main window is for.
 */
export function keepMain(windows: Arrangement, open: Readonly<Record<Pane, boolean>>): Arrangement {
  if (windows[0].panes.some(p => open[p])) return windows;
  const away = windows.slice(1).flatMap(w => w.panes.filter(p => open[p]));
  const home = away.includes("review") ? "review" : away[0];
  return home ? movePane(windows, home, MAIN, windows[0].panes.length) : windows;
}

/** A window's panes in words, for the menu that sends another pane there. */
export function listed(names: readonly string[]): string {
  return names.length < 2 ? names[0] ?? "" : names.slice(0, -1).join(", ") + " and " + names.at(-1);
}

/** Whether a pane may go to a window, or to a new one for null. The main window always keeps one open pane. */
export function mayMove(windows: Arrangement, open: Readonly<Record<Pane, boolean>>, pane: Pane, to: string | null): boolean {
  const from = windowOf(windows, pane);
  return from.id !== MAIN || to === MAIN || from.panes.some(p => p !== pane && open[p]);
}

/**
 * The index for `movePane` that puts a pane on one side of another in the window holding `panes`, or null where nobody
 * would see a change. `shown` is the open panes of that window: closed ones keep their places but can't be dropped beside.
 */
export function landing(panes: readonly Pane[], shown: readonly Pane[], pane: Pane, beside: Pane, side: Side): number | null {
  if (pane === beside || !panes.includes(beside)) return null;
  const put = (all: readonly Pane[]) => {
    const rest = all.filter(p => p !== pane);
    return { rest, index: rest.indexOf(beside) + (side === "after" ? 1 : 0) };
  };
  const seen = put(shown);
  return shown.indexOf(pane) === seen.index ? null : put(panes).index;
}

/** The index one step left or right among the open panes of a window, or null at its end and for a closed pane. */
export function step(panes: readonly Pane[], shown: readonly Pane[], pane: Pane, by: -1 | 1): number | null {
  const at = shown.indexOf(pane);
  const beside = shown[at + by];
  return at >= 0 && beside ? landing(panes, shown, pane, beside, by < 0 ? "before" : "after") : null;
}

const isBounds = (value: unknown): value is Bounds => {
  const { x, y, width, height } = (value ?? {}) as Record<string, unknown>;
  return [x, y, width, height].every(Number.isFinite) && Number(width) > 0 && Number(height) > 0;
};

/** Reads a saved arrangement. Anything but four panes, each once, in windows that make sense, is the usual order. */
export function readArrangement(value: unknown): Arrangement {
  if (!Array.isArray(value)) return USUAL;
  const windows: PaneWindow[] = [];
  for (const [at, saved] of value.entries()) {
    const { id, panes, bounds } = (saved ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id || !Array.isArray(panes) || (at === 0) !== (id === MAIN)) return USUAL;
    if (at === 0) windows.push({ id, panes });
    else if (panes.length && isBounds(bounds)) windows.push({ id, panes, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } });
    else return USUAL;
  }
  const held = windows.flatMap(w => w.panes);
  const [main, ...others] = windows;
  const whole = held.length === paneNames.length && paneNames.every(p => held.includes(p)) && new Set(windows.map(w => w.id)).size === windows.length;
  return main && whole ? [main, ...others] : USUAL;
}

const FIELD = "paneWindows";

export type Arrange = (change: (windows: Arrangement) => Arrangement) => Arrangement;

/** The review's arrangement, remembered with its widths and tabs. A window can close between two draws, so each change starts from the last. */
export function useArrangement(memory: ReviewMemory): [Arrangement, Arrange] {
  const [windows, set] = useState(() => readArrangement(memory.fields[FIELD]));
  const latest = useRef(windows);
  const arrange = useCallback<Arrange>(change => {
    const next = change(latest.current);
    if (next !== latest.current) {
      latest.current = next;
      set(next);
      memory.patch({ [FIELD]: next });
    }
    return next;
  }, [memory]);
  return [windows, arrange];
}
