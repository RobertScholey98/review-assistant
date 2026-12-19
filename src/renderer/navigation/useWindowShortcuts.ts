import { useEffect } from "react";
import type { Pane } from "../chat/panes";
import { listen, viewOf } from "../panes/windows";

type Stop = readonly [selector: string, ...targets: string[]];
const before: readonly Stop[] = [
  ["[data-topbar]", "[data-work-panels] button:enabled", "[data-notifications]"],
  ["[data-slot=toast-stack]", "[data-toast-action]", "[data-toast-close]"],
  [
    "[data-slot=sidebar][data-state=expanded]",
    "[data-item-row][aria-current]", "[data-comments-entry][aria-current]",
    "[data-tree-file][aria-pressed=true]", "[data-sidebar-tab=files][aria-pressed=true]",
    "[data-current-group] button", "[data-overview-entry]",
  ],
  ["[data-home]", "[data-card-open]", "[data-home-retry]", "[data-new-review]"],
];
// Order is independent of DOM nesting. The decision bar is inside the reading pane.
const inPane: Record<Pane, readonly Stop[]> = {
  review: [["[data-review-page]", "[data-page-scroll]", "[data-review-retry]", "[data-item-error] button"], ["[data-verdict-bar]", "[data-next]"]],
  diff: [["[data-viewer]", "[data-viewer-body]"]],
  chat: [["[data-item-chat]", "[data-chat-editor]", "[aria-label=Conversation]"]],
  browser: [["[data-browser-pane]:not([data-parked])", "[data-browser-guest][data-active]:not([data-covered]) > webview", "[data-browser-address]"]],
};
const after: readonly Stop[] = [["[data-pane-window-footer]", "button:enabled"], ["[data-panel-footer]", "[data-pane-toggle][aria-pressed=true]", "[data-pane-toggle]"]];

/** Goes to the next pane of this window, taking the split panes in the order they stand in its row. */
function cyclePanes(document: Document, reverse: boolean) {
  const row = [...document.querySelectorAll<HTMLElement>("[data-pane-slot]")].flatMap(slot => inPane[slot.dataset.paneSlot as Pane]);
  const stops = [...before, ...row, ...after].flatMap(([selector, ...targets]) => {
    const pane = document.querySelector<HTMLElement>(selector);
    if (!pane?.getClientRects().length) return [];
    for (const target of targets) {
      const control = pane.querySelector<HTMLElement>(target);
      if (control?.getClientRects().length && !control.closest("[inert], [hidden], :disabled")) return [{ pane, control }];
    }
    return [];
  });
  if (!stops.length) return;
  const index = stops.findLastIndex(({ pane }) => pane.contains(document.activeElement));
  const next = index < 0 ? (reverse ? stops.length - 1 : 0) : (index + (reverse ? -1 : 1) + stops.length) % stops.length;
  stops[next]?.control.focus();
}

export function useWindowShortcuts() {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "F6" && event.key !== "/") return;
      const { document } = viewOf(event.target as Node | null);
      if (document.querySelector(":popover-open, [role=dialog], [role=menu], [data-slot=select-content][data-open], [data-slot=popover-content]")) return;
      if (event.key === "F6") {
        event.preventDefault();
        cyclePanes(document, event.shiftKey);
      } else if (!document.activeElement?.closest("input, textarea, select, [role=textbox], [contenteditable]:not([contenteditable=false])")) {
        const search = document.querySelector<HTMLInputElement>("[data-home-search]");
        if (search) {
          event.preventDefault();
          search.select();
        }
      }
    };
    return listen("document", "keydown", key);
  }, []);
}
