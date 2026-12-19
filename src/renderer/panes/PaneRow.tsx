import { Component, useLayoutEffect, useState, type ComponentProps, type RefObject } from "react";
import type { Pane } from "../chat/panes";
import { holdPlace, transplant } from "./windows";

/**
 * The elements the panes are drawn into, one each, for as long as the workspace lives. A pane changes place by moving its
 * element, which keeps everything in it: a draft, an open thread, a half-written comment. React knows nothing of the
 * move, and must not: a portal given another element throws its pane away and builds a new one.
 */
export type PaneSlots = Readonly<Record<Pane, HTMLElement>>;

function slot(name: Pane): HTMLElement {
  const element = document.createElement("div");
  element.dataset.paneSlot = name;
  return element;
}

export function usePaneSlots(): PaneSlots {
  const [slots] = useState(() => ({ review: slot("review"), diff: slot("diff"), chat: slot("chat"), browser: slot("browser") }));
  return slots;
}

/** The pane itself, which shares its slot with its resize handle. */
export const paneIn = (slot: Element) => slot.querySelector<HTMLElement>(":scope > [id^=pane-]");

/**
 * Puts the slots in order in a row, taking them out of whichever row holds them, in this window or another. `still` is never moved once it is there, since a page in a webview does not survive
 * its element moving at all, and every order can be reached by moving the others round it.
 */
export function placePanes(row: HTMLElement, slots: readonly HTMLElement[], still: HTMLElement) {
  let next: HTMLElement | null = null;
  for (const slot of slots.toReversed()) {
    const here = slot.parentNode === row;
    if (!here) transplant(slot, () => row.insertBefore(slot, next));
    // Unlike insertBefore, this keeps the scroll positions and the focus inside the slot.
    else if (slot !== still && slot.nextElementSibling !== next) row.moveBefore(slot, next);
    next = slot;
  }
}

/**
 * Reads where the reviewer was in each pane that is about to change rows. Only a class hears of a change before React
 * makes it, and by the time an effect runs the row has closed up round the pane and its page has scrolled.
 */
export class PanePlaces extends Component<{ slots: PaneSlots; rows: Readonly<Record<Pane, string>> }> {
  override getSnapshotBeforeUpdate({ rows }: PanePlaces["props"]) {
    for (const [name, slot] of Object.entries(this.props.slots)) if (rows[name as Pane] !== this.props.rows[name as Pane]) holdPlace(slot);
    return null;
  }
  // React insists on it beside the other.
  override componentDidUpdate() {}
  override render() { return null; }
}

/** One window's row of panes. Render it before the panes, so each is in its place before its own effects measure it. */
export function PaneRow({ ref, slots, order, flexible, ...props }: Omit<ComponentProps<"div">, "ref" | "children"> & {
  ref: RefObject<HTMLDivElement | null>;
  slots: PaneSlots;
  order: readonly Pane[];
  /** The pane that takes whatever room the others leave, when they stand side by side. */
  flexible?: Pane | undefined;
}) {
  // Before a pane is put in the row, since where it is scrolled to is set by how wide it turns out there.
  useLayoutEffect(() => {
    for (const name of order) slots[name].toggleAttribute("data-pane-flexible", name === flexible);
  }, [slots, order, flexible]);
  useLayoutEffect(() => {
    if (ref.current) placePanes(ref.current, order.map(name => slots[name]), slots.browser);
  }, [ref, slots, order]);
  return <div ref={ref} {...props} />;
}
