import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Truncate } from "@/components/ui/truncate";
import { OwnerWindow } from "@/hooks/use-owner-window";
import { PanePager, paneLabels } from "../chat/PaneControls";
import type { Pane, Panels } from "../chat/panes";
import { listed } from "./arrangement";
import { paneIn, PaneRow, type PaneSlots } from "./PaneRow";
import type { AppWindow } from "./windows";

type RowProps = {
  slots: PaneSlots;
  /** Every pane the window holds, open or not, left to right. */
  order: readonly Pane[];
  panels: Panels;
  wrap: boolean;
  /** Set while a writing sheet has the window: which pane stays in view beside it. */
  context: string | undefined;
};

/**
 * All that is drawn in a window of panes besides the panes: a strip to move it by, with the review's name and room for
 * the system's buttons, over a row laid out as the main window's is. The panes are drawn into their slots, wherever
 * those are, by the workspace.
 */
export function PaneWindow({ window, title, said, footer, onRoom, onTurn, current, held, ...row }: RowProps & {
  window: AppWindow;
  title: string;
  /** Hears how much width the row has, which the workspace lays its panes out in. */
  onRoom: (id: string, room: number) => void;
  /** Hears which pane shows when there is only room for one. `current` is the last it heard. */
  onTurn: (id: string, turn: number) => void;
  current: number;
  /** The item's controls, under the window that holds Review. */
  footer: ReactNode;
  /** The last move of a pane, for a screen reader in this window. */
  said: string;
  /** A sheet has borrowed some of the row's width, which its panes are not laid out again for. */
  held: boolean;
}) {
  const { id, document } = window;
  const ref = useRef<HTMLDivElement>(null);
  const { slots, order, panels, wrap, context } = row;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || held) return;
    const read = () => onRoom(id, el.clientWidth);
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [id, onRoom, held]);
  const names = listed(panels.panes.map(pane => paneLabels[pane]));
  useEffect(() => { document.title = [title, names].filter(Boolean).join(" · "); }, [document, title, names]);

  const readTurn = () => onTurn(id, ref.current?.hasAttribute("data-chat-wrap") ? Math.round(ref.current.scrollLeft / Math.max(1, ref.current.clientWidth)) : 0);
  useLayoutEffect(readTurn);

  return createPortal(<OwnerWindow value={window}>
    <div data-pane-frame className="flex h-svh flex-col overflow-hidden bg-app px-2 pb-2">
      <header data-pane-strip data-drag-region className="titlebar-inset -mx-2 flex h-8 shrink-0 items-center gap-2 pl-3 text-xs text-fg-muted select-none">
        <span data-pane-strip-title className="flex min-w-0 flex-1"><Truncate>{title}</Truncate></span>
        {wrap && <PanePager panes={panels.panes} current={current}
          focus={pane => paneIn(slots[pane])?.scrollIntoView({ block: "nearest", inline: "start" })} />}
      </header>
      <PaneRow ref={ref} slots={slots} order={order} flexible={wrap || context ? undefined : panels.panes[0]} onScroll={readTurn}
        className="flex min-h-0 min-w-0 flex-1" data-zones data-workspace-layout="columns" data-pane-window-row={id} data-chat-wrap={wrap || undefined} inert={context !== undefined} data-sheet-context={context} />
      {footer && <footer data-pane-window-footer aria-label="Review controls" className="@container flex h-7 shrink-0 items-center gap-1.5 pl-2 text-xs text-fg-muted">{footer}</footer>}
      <span role="status" className="sr-only">{said}</span>
    </div>
  </OwnerWindow>, document.body, id);
}

/**
 * Where a window's panes are while it is opening, or closed because all of them are. They are laid out at the width they
 * will have, so each arrives scrolled to where it was, and nothing of them shows or answers.
 */
export function WaitingRow({ width, ...row }: Omit<RowProps, "wrap" | "context"> & { width: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { slots, order, panels } = row;
  return <PaneRow ref={ref} slots={slots} order={order} flexible={panels.panes[0]} data-pane-waiting inert aria-hidden style={{ width }} />;
}
