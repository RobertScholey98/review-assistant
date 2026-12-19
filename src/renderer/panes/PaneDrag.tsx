import { Ban } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TooltipLabel } from "@/components/ui/tooltip";
import type { Carried, Point, Release } from "../../core/panes/window";
import { paneIcons, paneLabels } from "../chat/PaneControls";
import { paneNames, type Pane } from "../chat/panes";
import type { Side } from "./arrangement";
import { paneIn, type PaneSlots } from "./PaneRow";
import { appWindows, canOpenWindows, carriedAway, carry, listen, onWindows, under, windowOfNode, type AppWindow } from "./windows";
import "./panes.css";

/** A press that travels less than this is a click. */
const SLOP = 6;
/** Where the row shows one pane at a time, holding a pane this near its edge for this long turns to the next one. */
const EDGE = 48;
const TURN_MS = 600;
/** What keeps a press in a pane's header for itself. */
const CONTROLS = "a, button, input, select, textarea, form, summary, label, [tabindex], [contenteditable], [role=separator], [role=group], [role=radiogroup], [data-slot=segmented], [data-slot=tab]";

/** A place in a row of panes: one side of a pane already in it. */
export type DropPoint = { readonly row: HTMLElement; readonly beside: Pane; readonly side: Side };
/** Where a pane would be let go: beside another in some window's row, or outside every window. */
export type Place = { readonly window: AppWindow; readonly at: DropPoint } | { readonly outside: Release };
/** What letting go there does: a move, nothing anyone would see, or nothing because the pane has to stay. */
export type Landing = (() => void) | "refused" | null;

type Line = { readonly document: Document; readonly x: number; readonly top: number; readonly height: number };
type Drag = {
  readonly pane: Pane; readonly refused: boolean;
  /** The window under the pointer, which draws the chip. Outside them all the main process draws it. */
  readonly chip: Document | null;
  /** In the window that would receive the pane, and no other. */
  readonly line: Line | null;
};
const same = (a: Line | null, b: Line | null) => a === b || !!a && !!b && a.document === b.document && a.x === b.x && a.top === b.top && a.height === b.height;

/** The header or grip a press would drag the pane by, or null where the press belongs to a control. */
function handleAt(target: EventTarget | null): HTMLElement | null {
  const el = target as Element | null;
  const grip = el?.closest<HTMLElement>("[data-pane-grip]");
  if (grip) return grip;
  const header = el?.closest<HTMLElement>("[data-pane-handle]");
  const control = el?.closest(CONTROLS);
  return header && !(control && header.contains(control)) ? header : null;
}

/** Where a pane dropped at a point of this document would go: before the pane under its left half, after it over its right. */
export function dropPoint(document: Document, x: number, y: number): DropPoint | null {
  const slot = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-pane-slot]");
  const row = slot?.closest<HTMLElement>("[data-zones]");
  const box = slot && paneIn(slot)?.getBoundingClientRect();
  if (!row || !box) return null;
  return { row, beside: slot.dataset.paneSlot as Pane, side: x < box.left + box.width / 2 ? "before" : "after" };
}

/** The gap a drop would open: between two panes, or just inside the pane at an end of the row, where the window's edge is too near to draw a line by. */
function lineAt({ row, beside, side }: DropPoint): Line | null {
  const shown = [...row.children].flatMap(slot => {
    const pane = paneIn(slot);
    return pane?.checkVisibility({ visibilityProperty: true }) ? [{ name: (slot as HTMLElement).dataset.paneSlot, box: pane.getBoundingClientRect() }] : [];
  });
  const at = shown.findIndex(pane => pane.name === beside);
  const here = shown[at]?.box;
  if (!here) return null;
  const [left, right] = side === "before" ? [shown[at - 1]?.box.right, here.left] : [here.right, shown[at + 1]?.box.left];
  const frame = row.getBoundingClientRect();
  const x = left === undefined ? right! : right === undefined ? left : (left + right) / 2;
  // Panes shown one at a time meet at the row's edge too, where half the line would be lost with the pane next door.
  return { document: row.ownerDocument, x: Math.max(frame.left + INSIDE, Math.min(frame.right - INSIDE, x)), top: here.top, height: here.height };
}
const INSIDE = 4;

/**
 * Dragging a pane by its header or its grip, within its window, to another, or out to a window of its own. The pointer is
 * captured, as the resize handles do, so the window the drag began in hears all of it: the moves over the other windows
 * and over none, the release wherever it happens, and Escape before anything else does. Where the pointer is comes from
 * its place on the screen. The listeners are on the slots, which outlive every header drawn in them. This draws only the
 * line and the chip, so a drag never draws the review again.
 */
export function PaneDrag({ slots, canMove, plan }: {
  slots: PaneSlots;
  canMove: (pane: Pane) => boolean;
  plan: (pane: Pane, place: Place) => Landing;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const chip = useRef<HTMLDivElement>(null);
  /** The pointer in the terms of the window that draws the chip. */
  const point = useRef<Point>({ x: 0, y: 0 });
  const latest = useRef({ canMove, plan });
  latest.current = { canMove, plan };

  const follow = () => {
    const el = chip.current;
    const view = el?.ownerDocument.defaultView;
    if (!el || !view) return;
    const x = Math.max(8, Math.min(point.current.x + 14, view.innerWidth - el.offsetWidth - 8));
    const y = Math.max(8, Math.min(point.current.y + 14, view.innerHeight - el.offsetHeight - 8));
    el.style.translate = `${x}px ${y}px`;
  };
  useLayoutEffect(follow, [drag?.pane, drag?.chip]);

  useEffect(() => {
    let cancel = () => {};
    const press = (pane: Pane) => (down: PointerEvent) => {
      const handle = handleAt(down.target);
      if (!handle || down.button !== 0 || down.ctrlKey || !latest.current.canMove(pane)) return;
      cancel();
      const slot = slots[pane];
      const source = windowOfNode(handle);
      const { document } = source;
      const events = new AbortController();
      const on = <K extends keyof DocumentEventMap>(type: K, listener: (event: DocumentEventMap[K]) => void) =>
        document.addEventListener(type, listener, { capture: true, signal: events.signal });
      const pressed: Point = { x: down.screenX, y: down.screenY };
      let pointer = pressed;
      let grab: Point = { x: 0, y: 0 };
      let moving = false;
      let turn: { by: number; row: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;

      // The page in every window gives the pointer up to the drag, one that opens meanwhile included.
      const marked = new Set<HTMLElement>();
      const mark = (refused: boolean) => {
        for (const { document } of appWindows()) marked.add(document.documentElement);
        for (const root of marked) root.dataset.paneDragging = refused ? "refused" : "";
      };

      let shown: Carried | null = null;
      let frame = 0;
      /** Tells the main process what to draw outside the windows, at most once a frame. */
      const label = (what: Carried | null) => {
        const had = shown;
        shown = what;
        if (!what) {
          cancelAnimationFrame(frame);
          frame = 0;
          if (had) carry(null);
        } else frame ||= requestAnimationFrame(() => { frame = 0; carry(shown); });
      };

      const look = (): Landing => {
        const hit = under(pointer, source);
        // In a plain browser there is nowhere else to go, so the chip waits at the window's edge and a release does nothing.
        const over = hit ?? (canOpenWindows() ? null : { window: source, at: { x: pointer.x - pressed.x + down.clientX, y: pointer.y - pressed.y + down.clientY } });
        const at = over && dropPoint(over.window.document, over.at.x, over.at.y);
        const landing = over ? at && latest.current.plan(pane, { window: over.window, at }) : latest.current.plan(pane, { outside: { point: pointer, grab } });
        const refused = landing === "refused";
        const line = at && landing && !refused ? lineAt(at) : null;
        const chip = over?.window.document ?? null;
        if (over) point.current = over.at;
        mark(refused);
        setDrag(was => was && was.chip === chip && was.refused === refused && same(was.line, line) ? was : { pane, refused, chip, line });
        label(over ? null : { pane, refused, ...pointer });
        turnAt(at, over?.at.x ?? 0);
        return landing;
      };
      /** Where a row shows one pane at a time, a pointer held at its edge turns to the next, in whichever window that is. */
      const turnAt = (at: DropPoint | null, x: number) => {
        const edge = at?.row.hasAttribute("data-chat-wrap") ? at.row.getBoundingClientRect() : null;
        const by = !edge ? 0 : x < edge.left + EDGE ? -1 : x > edge.right - EDGE ? 1 : 0;
        if (by === (turn?.by ?? 0) && (!by || turn?.row === at?.row)) return;
        clearTimeout(turn?.timer);
        turn = by && at ? { by, row: at.row, timer: setTimeout(() => {
          turn = null;
          at.row.scrollBy({ left: by * at.row.clientWidth, behavior: "instant" });
          look();
        }, TURN_MS) } : null;
      };
      const stop = () => {
        if (events.signal.aborted) return;
        events.abort();
        clearTimeout(turn?.timer);
        label(null);
        if (moving) carriedAway();
        for (const root of marked) delete root.dataset.paneDragging;
        delete slot.dataset.paneMoving;
        if (handle.hasPointerCapture(down.pointerId)) handle.releasePointerCapture(down.pointerId);
        setDrag(null);
      };
      const begin = () => {
        moving = true;
        const box = paneIn(slot)?.getBoundingClientRect();
        if (box) grab = { x: down.clientX - box.left, y: down.clientY - box.top };
        slot.dataset.paneMoving = "";
        document.getSelection()?.removeAllRanges();
        // The press gave a grip the keyboard, and in another window it would arrive with a ring and its hint open.
        if (document.activeElement === handle) handle.blur();
        // The release after a drag is not a press of the grip, nor is the one after Escape.
        const clicks = new AbortController();
        const { signal } = clicks;
        document.addEventListener("click", event => { event.preventDefault(); event.stopImmediatePropagation(); }, { capture: true, signal });
        document.addEventListener("pointerdown", () => clicks.abort(), { capture: true, signal });
        for (const end of ["pointerup", "pointercancel"] as const) document.addEventListener(end, () => setTimeout(() => clicks.abort()), { capture: true, signal });
      };

      on("pointermove", event => {
        if (event.pointerId !== down.pointerId) return;
        pointer = { x: event.screenX, y: event.screenY };
        if (!moving && Math.hypot(pointer.x - pressed.x, pointer.y - pressed.y) < SLOP) return;
        // The button came up where nothing could say so, as when the Mac is locked in the middle of a drag.
        if (event.buttons === 0) return stop();
        if (!moving) begin();
        look();
        follow();
      });
      on("pointerup", event => {
        if (event.pointerId !== down.pointerId) return;
        pointer = { x: event.screenX, y: event.screenY };
        const go = moving ? look() : null;
        stop();
        if (typeof go === "function") go();
      });
      on("pointercancel", stop);
      on("lostpointercapture", stop);
      events.signal.addEventListener("abort", listen("document", "keydown", event => {
        if (!moving || event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        stop();
      }, true));
      // A window that goes may be the one the drag began in, or the one it is over. Either way there is nothing left to finish.
      const there = appWindows();
      events.signal.addEventListener("abort", onWindows(() => { if (there.some(window => !appWindows().includes(window))) stop(); }));
      // A file name in the header is still text. A double click selects it, but a drag across it is the pane's.
      on("selectstart", event => { if (pointer.x !== pressed.x || pointer.y !== pressed.y) event.preventDefault(); });
      on("dragstart", event => event.preventDefault());
      handle.setPointerCapture(down.pointerId);
      cancel = stop;
    };
    const presses = paneNames.map(pane => [slots[pane], press(pane)] as const);
    for (const [slot, listener] of presses) slot.addEventListener("pointerdown", listener);
    return () => {
      cancel();
      for (const [slot, listener] of presses) slot.removeEventListener("pointerdown", listener);
    };
  }, [slots]);

  if (!drag) return null;
  const Icon = paneIcons[drag.pane];
  return <>
    {drag.line && createPortal(<div data-pane-drop-line aria-hidden style={{ left: drag.line.x, top: drag.line.top, height: drag.line.height }} />, drag.line.document.body)}
    {/* The main process draws the same label outside the windows: src/core/panes/label.ts. */}
    {drag.chip && createPortal(<div ref={chip} data-pane-drag-chip data-refused={drag.refused || undefined} aria-hidden>
      <TooltipLabel><span className="flex items-center gap-1.5 px-1">
        <span data-pane-drag-name className="flex items-center gap-1.5"><Icon className="size-3.5" />{paneLabels[drag.pane]}</span>
        {drag.refused && <Ban className="size-3.5" />}
      </span></TooltipLabel>
    </div>, drag.chip.body)}
  </>;
}
