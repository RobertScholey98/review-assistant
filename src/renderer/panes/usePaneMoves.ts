import { useState } from "react";
import { paneLabels } from "../chat/PaneControls";
import { type Pane } from "../chat/panes";
import { hasToItself, listed, mayMove, movePane, step, windowOf } from "./arrangement";
import { type PaneMove } from "./PaneGrip";
import { paneIn } from "./PaneRow";
import { type Destination } from "./usePaneWindows";
import { adrift, boundsOf, canOpenWindows, windowOfNode } from "./windows";
import { FRAME, type useWorkspacePanes } from "./useWorkspacePanes";

const STEP = 24;

/** Menus and drag handles use one move path and restore focus in the destination window. */
export function usePaneMoves(layout: ReturnType<typeof useWorkspacePanes>, rememberPassage: () => void) {
  const { windows, open, slots, sendPane, desks, mainDesk, deskOf, focusPane } = layout;
  const { panels } = mainDesk;
  const [announced, announce] = useState("");
  const namesOf = (desk: typeof mainDesk) => listed(desk.panels.panes.map(p => paneLabels[p]));
  /** Moves a pane to a place in any window, or to a new one. The menu and a drag both end here. */
  const relocate = async (pane: Pane, to: Destination, dragged = false) => {
    rememberPassage();
    const from = deskOf(pane);
    const alone = hasToItself(windows, open, pane);
    const target = "window" in to ? desks.find(desk => desk.id === to.window) : undefined;
    if ("window" in to && target === from) {
      const shown = windowOf(movePane(windows, pane, to.window, to.index), pane).panes.filter(p => open[p]);
      from.panels.carry(shown);
      void sendPane(pane, to);
      announce(`${paneLabels[pane]} is pane ${shown.indexOf(pane) + 1} of ${shown.length}`);
    } else {
      if (!await sendPane(pane, to)) return;
      announce(paneLabels[pane] + (!target ? alone ? "'s window has moved" : " is in a new window" : target === mainDesk ? " is in the main window" : " is in the window with " + namesOf(target)));
      // A pane that left with its menu open takes the keyboard to its grip, so the next key has somewhere to go. One that was
      // dragged leaves it be: a ring and a hint on the grip would only tell the reviewer what they have just done.
      if (!dragged && adrift(slots[pane])) slots[pane].querySelector<HTMLElement>("[data-pane-grip]")?.focus({ preventScroll: true });
    }
    focusPane(pane);
  };
  /** A window of its own for a pane: as wide as the pane is now, as tall as its window, and a step down from where it stood. */
  const boundsFor = (pane: Pane) => {
    const { x, y, height } = boundsOf(windowOfNode(slots[pane]));
    const box = paneIn(slots[pane])?.getBoundingClientRect();
    return { x: Math.round(x + (box?.left ?? 0)) + STEP, y: y + STEP, width: Math.max(480, Math.round(box?.width ?? 0) + FRAME), height };
  };
  const paneMoves = (pane: Pane): readonly PaneMove[] => {
    const desk = deskOf(pane);
    const alone = desk.panels.panes.length === 1;
    const steps = alone ? [] : ([["left", -1], ["right", 1]] as const).map(([way, by]) => {
      const index = step(desk.order, desk.panels.panes, pane, by);
      return { id: way, label: "Move " + way, disabled: index === null, run: () => { if (index !== null) void relocate(pane, { window: desk.id, index }); } };
    });
    const others = desks.filter(other => other !== desk && other.window && other.panels.panes.length);
    if (!canOpenWindows()) return steps;
    // The only pane open anywhere stays where it is, and there is nothing to explain.
    if (alone && desk === mainDesk && !others.length) return [];
    const reason = mayMove(windows, open, pane, null) ? undefined : "Keep one pane in the main window";
    return [...steps,
      ...(alone && desk !== mainDesk ? [] : [{ id: "out", label: "Move to new window", disabled: !!reason, reason, run: () => void relocate(pane, { bounds: boundsFor(pane) }) }]),
      ...others.map(other => ({
        id: other === mainDesk ? "main" : "window:" + other.id, disabled: !!reason, reason,
        label: other === mainDesk ? "Move to main window" : "Move to the window with " + namesOf(other),
        run: () => void relocate(pane, { window: other.id, index: other.order.length }),
      })),
    ];
  };
  /** Whether a pane can be closed from its own header. The main window keeps one open. */
  const canHide = (pane: Pane) => deskOf(pane) !== mainDesk || panels.panes.length > 1;
  return { announced, paneMoves, relocate, canHide };
}
