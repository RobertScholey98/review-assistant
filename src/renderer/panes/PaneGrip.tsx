import { GripVertical } from "lucide-react";
import { createContext, useContext, useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { paneLabels } from "../chat/PaneControls";
import type { Pane } from "../chat/panes";
import { isElement, listen } from "./windows";

export type PaneMove = {
  readonly id: string; readonly label: string; readonly disabled?: boolean;
  /** Why a move that looks as if it should work is off. An edge of the row needs none. */
  readonly reason?: string;
  readonly run: () => void;
};

/** Everywhere a pane can go from where it is, for its grip's menu. */
export const PaneMoves = createContext<((pane: Pane) => readonly PaneMove[]) | null>(null);

/** Whether a pane has anywhere to go, or a reason worth reading for staying. */
export const movable = (moves: readonly PaneMove[]) => moves.some(move => !move.disabled || move.reason);

/**
 * The start of a pane's header: drag it to move the pane, or press it for the same moves by keyboard. A pane with
 * nowhere to go has none.
 */
export function PaneGrip({ pane }: { pane: Pane }) {
  const moves = useContext(PaneMoves)?.(pane) ?? [];
  const [open, setOpen] = useState(false);
  const why = useId();
  // The press that starts a drag is no press of the grip, so it doesn't put the menu away, and the menu would go along.
  useEffect(() => open ? listen("document", "pointermove", event => {
    if (isElement(event.target) && event.target.ownerDocument.documentElement.hasAttribute("data-pane-dragging")) setOpen(false);
  }) : undefined, [open]);
  // Every move out is off for the same reason, so it is said once under them all.
  const reason = moves.find(move => move.disabled && move.reason)?.reason;
  if (!movable(moves)) return null;
  const label = paneLabels[pane];
  return <span data-pane-grip-place className="flex shrink-0 text-fg-muted">
    <Popover open={open} onOpenChange={setOpen}>
      <Hint label="Drag to move, or click for options" side="bottom" align="start">
        <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label={`Move the ${label} pane`} data-pane-grip={pane}><GripVertical /></Button>} />
      </Hint>
      {/* Taken away as it closes, so a pane on its way to another window doesn't take its menu along. */}
      {open && <PopoverContent size="sm" side="bottom" align="start" data-pane-menu={pane}>
        <PopoverHeader heading={`${label} pane`} />
        <div className="grid gap-0.5">
          {moves.map(move => <Button key={move.id} variant="ghost" size="choice" disabled={move.disabled} aria-describedby={move.disabled && move.reason ? why : undefined} data-pane-move={move.id}
            onClick={() => { flushSync(() => setOpen(false)); move.run(); }}>
            <span className="min-w-0 wrap-anywhere">{move.label}</span>
          </Button>)}
          {reason && <p id={why} className="px-2 pt-1 text-xs text-fg-muted" data-pane-move-reason>{reason}</p>}
        </div>
      </PopoverContent>}
    </Popover>
  </span>;
}
