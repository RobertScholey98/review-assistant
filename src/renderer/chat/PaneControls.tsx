import { BookOpen, ChevronLeft, ChevronRight, FileDiff, Globe, MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { paneNames, type Pane } from "./panes";

export function ItemNavigator({ position, total, previous, next }: {
  position: number; total: number; previous?: () => void; next?: () => void;
}) {
  return <nav data-item-navigator aria-label="Review items" className="flex shrink-0 items-center">
    <BookOpen className="mr-1.5 size-3.5" aria-hidden />
    <span className="mr-1 whitespace-nowrap font-medium text-fg tabular-nums">Item {position} of {total}</span>
    <Hint label="Previous item" shortcut="K" side="top">
      <Button variant="ghost" size="icon-xs" aria-label="Go to previous item" aria-disabled={!previous} onClick={previous}><ChevronLeft /></Button>
    </Hint>
    <Hint label="Next item" shortcut="J" side="top">
      <Button variant="ghost" size="icon-xs" aria-label="Go to next item" aria-disabled={!next} onClick={next}><ChevronRight /></Button>
    </Hint>
  </nav>;
}

export const paneLabels: Record<Pane, string> = { review: "Review", diff: "Diff", chat: "Chat", browser: "Browser" };
export const paneIcons = { review: BookOpen, diff: FileDiff, chat: MessagesSquare, browser: Globe };

/** Turns through a window's open panes where it is too narrow to show them side by side. */
export function PanePager({ panes, current, focus }: { panes: readonly Pane[]; current: number; focus: (name: Pane) => void }) {
  const previous = panes[current - 1];
  const next = panes[current + 1];
  return <nav className="flex shrink-0 items-center" aria-label="Go to open pane" data-pane-pager>
    <Button size="icon-xs" variant="ghost" aria-label="Previous pane" aria-disabled={!previous}
      onClick={() => previous && focus(previous)}><ChevronLeft /></Button>
    <span className="tabular-nums" aria-live="polite">{current + 1} / {panes.length}</span>
    <Button size="icon-xs" variant="ghost" aria-label="Next pane" aria-disabled={!next}
      onClick={() => next && focus(next)}><ChevronRight /></Button>
  </nav>;
}

export function PanelFooter({ children, panes, open, toggle, hasFile, unread, wrap, current, focus, away, browser }: {
  children: ReactNode;
  /**
   * The open panes as they stand in this window's row, which the pager walks. The toggles keep one order, whatever the
   * row's, and reach a pane in any window.
   */
  panes: readonly Pane[];
  open: Record<Pane, boolean>;
  toggle: (name: Pane) => void;
  hasFile: boolean;
  unread: boolean;
  wrap: boolean;
  current: number;
  focus: (name: Pane) => void;
  /** Whether panes stand in other windows too, so the last one open here is not the last one open. */
  away: boolean;
  /** Whether this window can host a page. Without it there is no Browser pane to offer. */
  browser: boolean;
}) {
  const keepOne = away ? "Keep one pane in this window" : "Keep one pane open";
  return <footer data-panel-footer aria-label="Review controls" className="@container flex h-7 shrink-0 items-center gap-2 pl-2 text-xs text-fg-muted">
    <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
    {wrap && <PanePager panes={panes} current={current} focus={focus} />}
    <div role="group" aria-label="Content panes" className="flex shrink-0 items-center gap-0.5">
      {paneNames.filter(name => name !== "browser" || browser).map(name => {
        const Icon = paneIcons[name];
        const label = paneLabels[name];
        const only = panes.length === 1 && panes[0] === name;
        const unavailable = name === "diff" && !open.diff && !hasFile;
        const hint = unavailable ? "No changed files here" : only ? keepOne : (open[name] ? "Hide " : "Show ") + label;
        return <Hint key={name} label={hint} side="top">
          <Button variant="ghost" size="xs" aria-pressed={open[name]} aria-disabled={only || unavailable}
            aria-label={label} aria-controls={open[name] ? "pane-" + name : undefined} data-pane-toggle={name} onClick={() => { if (!only && !unavailable) toggle(name); }}>
            <Icon aria-hidden /><span>{label}</span>
            {name === "chat" && unread && <span className="size-1.5 rounded-full bg-accent" aria-label="New reply" />}
          </Button>
        </Hint>;
      })}
    </div>
  </footer>;
}
