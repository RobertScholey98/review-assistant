import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Bounds } from "../../core/panes/window";
import type { Pane } from "../chat/panes";
import type { ReviewMemory } from "../navigation/storage";
import { closeWindow, hasToItself, keepMain, MAIN, mayMove, movePane, movePaneOut, placeAt, useArrangement, windowOf, type Arrange, type Arrangement } from "./arrangement";
import { boundsOf, closeWindowNow, front, mainWindow, onBounds, openWindow, placeAtDrop, showWindow, useAppWindows, type AppWindow } from "./windows";

/**
 * Where a pane can be sent: among the other panes of an open window, or to a window of its own at a place on the screen.
 * One let go at the place keeps to it, even when part of the window is then past the edge of the screen.
 */
export type Destination = { readonly window: string; readonly index: number } | { readonly bounds: Bounds; readonly dropped?: boolean };
/** A pane whose window is still opening, or is closed with it, waits out of sight in the main one. */
export const waiting = (id: string) => "waiting " + id;

type Open = Readonly<Record<Pane, boolean>>;

/**
 * The review's windows: which hold which panes, and the real ones on the screen that go with them. The arrangement is
 * what the reviewer chose, and everything here makes the screen agree with it: a window opens when one of its panes
 * does, hides while the workspace isn't showing, and closes when the last of them has closed or left.
 */
export function usePaneWindows(memory: ReviewMemory, leavePages: RefObject<((hidden: boolean) => void) | null>) {
  const [windows, change] = useArrangement(memory);
  // Whatever takes the Browser pane to another window comes through here, while its pages are still where they were.
  const arrange = useCallback<Arrange>(to => change(windows => {
    const next = to(windows);
    if (windowOf(next, "browser").id !== windowOf(windows, "browser").id) leavePages.current?.(false);
    return next;
  }), [change, leavePages]);
  const all = useAppWindows();
  const arriving = useRef(new Set<string>());
  const opening = useRef(new Set<string>());
  const onScreen = all.filter(({ id }) => id !== MAIN);
  // One that has lost its last pane is already out of the arrangement, and has only to be closed.
  const live = onScreen.filter(({ id }) => windows.some(w => w.id === id) || arriving.current.has(id));
  const mine = useRef(live);
  mine.current = onScreen;
  const mounted = useRef(false);
  // Weak, so that a window which has closed takes its whole page with it.
  const shown = useRef(new WeakMap<AppWindow, boolean>());
  const state = useRef<{ showing: boolean; open: Open } | null>(null);
  const show = (window: AppWindow, is: boolean) => {
    if (shown.current.get(window) === is) return;
    shown.current.set(window, is);
    showWindow(window, is);
  };

  // As a window goes, its panes come home while they can still be moved with every listener in them alive.
  const rescue = useCallback((id: string) => {
    if (mounted.current) flushSync(() => { arrange(windows => closeWindow(windows, id)); });
  }, [arrange]);

  useEffect(() => {
    mounted.current = true;
    const stop = onBounds(({ id }, bounds) => { arrange(windows => placeAt(windows, id, bounds)); });
    return () => {
      mounted.current = false;
      stop();
      for (const window of mine.current) closeWindowNow(window);
    };
  }, [arrange]);

  const settle = (showing: boolean, open: Open) => {
    if (!showing) {
      for (const window of live) show(window, false);
      return;
    }
    const wanted = windows.slice(1).filter(w => w.panes.some(pane => open[pane]));
    for (const window of onScreen) {
      if (wanted.some(w => w.id === window.id)) show(window, true);
      else if (!arriving.current.has(window.id)) {
        // The Browser pane closed in it stays here, and its pages go with the window.
        if (windowOf(windows, "browser").id === window.id) leavePages.current?.(true);
        closeWindowNow(window);
      }
    }
    for (const { id, bounds } of wanted) {
      if (!bounds || live.some(window => window.id === id) || opening.current.has(id)) continue;
      opening.current.add(id);
      void openWindow(id, bounds, () => rescue(id)).then(made => {
        opening.current.delete(id);
        if (!mounted.current) { if (made) closeWindowNow(made); }
        // Refused, or closed at once: the panes belong where the reviewer can see them.
        else if (!made) arrange(windows => closeWindow(windows, id));
      });
    }
  };

  /** The row each pane is in now: an open window's, the main one's, or the room where it waits for its window. */
  const rowOf = (pane: Pane, showing: boolean): string => {
    const { id } = showing ? windowOf(windows, pane) : windows[0];
    return id === MAIN || live.some(window => window.id === id) ? id : waiting(id);
  };

  /**
   * Moves a pane. The grip's menu calls this, and so can anything else that has a place to put one. Everything in the
   * pane goes with it, but a page in the Browser pane, which is made again with its history. Answers whether it went.
   */
  const go = useCallback(async (pane: Pane, to: Destination): Promise<boolean> => {
    const allowed = (windows: Arrangement) => !!state.current?.showing && mayMove(windows, state.current.open, pane, "window" in to ? to.window : null);
    if ("window" in to) {
      let moved = false;
      flushSync(() => arrange(windows => {
        if (!allowed(windows)) return windows;
        const next = movePane(windows, pane, to.window, to.index);
        moved = next !== windows;
        return next;
      }));
      const target = to.window === MAIN ? mainWindow : mine.current.find(window => window.id === to.window);
      if (moved && target) front(target);
      return moved;
    }
    const from = arrange(windows => windows);
    if (!allowed(from)) return false;
    const { id: at } = windowOf(from, pane);
    const own = !!state.current && hasToItself(from, state.current.open, pane) && mine.current.find(window => window.id === at);
    if (own) {
      // It has the window to itself already, so the window is what moves.
      const bounds = await placeAtDrop(own, to.bounds);
      if (bounds) arrange(windows => placeAt(windows, at, bounds));
      return !!bounds;
    }
    const id = crypto.randomUUID();
    arriving.current.add(id);
    const made = await openWindow(id, to.bounds, () => rescue(id));
    const bounds = made && (to.dropped && await placeAtDrop(made, to.bounds) || boundsOf(made));
    // Its row is drawn and measured before the pane is put in it, so nothing in the pane is laid out at no width.
    flushSync(() => {});
    const now = arrange(windows => windows);
    // While the window was opening, another move can have taken the pane elsewhere, or left it alone in the window it was in.
    const overtaken = windowOf(now, pane).id !== at;
    const alone = !!state.current && hasToItself(now, state.current.open, pane);
    const left = !made || !bounds || !mounted.current || overtaken || alone || !allowed(now);
    if (!left) flushSync(() => { arrange(windows => movePaneOut(windows, pane, { id, bounds })); });
    arriving.current.delete(id);
    if (left) {
      if (made) closeWindowNow(made);
      return !!made && mounted.current && alone && !overtaken && go(pane, to);
    }
    front(made);
    return true;
  }, [arrange, rescue]);

  return { windows, arrange, live, rowOf, go, settle, state };
}

/** Keeps the screen in step with the arrangement, once it is known which panes are open and whether they show at all. */
export function useOnScreen({ arrange, settle, state }: ReturnType<typeof usePaneWindows>, showing: boolean, open: Open) {
  state.current = { showing, open };
  useLayoutEffect(() => { if (showing) arrange(windows => keepMain(windows, open)); });
  useEffect(() => settle(showing, open));
}

/**
 * Where the Browser pane's pages can be. A page dies, and can take the app with it, when its element goes from one
 * document to another, so a move takes the pages out first and the window it arrives in makes new ones. This answers the
 * row the pane has settled in, a step behind the row it is bound for.
 */
export function useSettled(row: string): string {
  const [settled, settle] = useState<string>(MAIN);
  useLayoutEffect(() => settle(row), [row]);
  return settled;
}
