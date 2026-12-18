import { Keyboard } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { backShortcut, importShortcut, noteShortcut, previousPaneShortcut, settingsShortcut, sidebarShortcut } from "./keys";

// Order is independent of DOM nesting. The decision bar is inside the reading pane.
const panes = [
  ["[data-topbar]", "[data-page-back][data-return]", "[data-review-title]", "[data-review-switcher]"],
  ["[data-slot=toast-stack]", "[data-toast-action]", "[data-toast-close]"],
  [
    "[data-slot=sidebar][data-state=expanded]",
    "[data-item-row][aria-current]", "[data-comments-entry][aria-current]", "[data-review-row][data-active]",
    "[data-tree-file][aria-pressed=true]", "[data-sidebar-tab=files][aria-pressed=true]",
    "[data-current-group] button", "[data-overview-entry]", "[data-home-row]",
  ],
  ["[data-home]", "[data-card-open]", "[data-home-retry]", "[data-new-review]"],
  ["[data-review-page]", "[data-page-scroll]", "[data-review-retry]", "[data-item-error] button"],
  ["[data-verdict-bar]", "[data-next]"],
  ["[data-viewer]", "[data-viewer-body]"],
] as const;

function cyclePanes(reverse: boolean) {
  const stops = panes.flatMap(([selector, ...targets]) => {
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

const windowKeys = [
  ["F6", "Move to the next pane"],
  [previousPaneShortcut, "Move to the previous pane"],
  [settingsShortcut, "Open Settings"],
  [sidebarShortcut, "Toggle the sidebar"],
  ["↑ / ↓", "Move between sidebar rows"],
] as const;

const reviewKeys = [
  ...windowKeys,
  [backShortcut, "Go back in the review or code"],
  ["/", "Find in a long list in the open guide"],
  ["J", "Next item or checkpoint"],
  ["K", "Previous item"],
  ["N", "Next unreviewed item"],
  ["C", "Comment"],
  ["D", "Learn from selected text"],
  ["Q", "Jump to questions"],
  ["A", "Approve from the document and go to the next unreviewed item"],
  ["[ / ]", "Previous or next file or screenshot"],
  ["Esc", "Restore or close the code panel"],
] as const;

const privateKeys = [
  ...reviewKeys,
  [noteShortcut, "Private note on a selection"],
  [importShortcut, "Follow an import from the code pane"],
] as const;

export function Shortcuts({ review, privateRuntime }: { review: boolean; privateRuntime?: boolean }) {
  const keys = !review ? windowKeys : privateRuntime ? privateKeys : reviewKeys;
  const [open, setOpen] = useState(false);
  const help = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "F6" && event.key !== "?" && event.key !== "/") return;
      if (document.querySelector(":popover-open, [role=dialog], [role=menu], [data-slot=select-content], [data-slot=popover-content]")) return;
      if (event.key === "F6") {
        event.preventDefault();
        cyclePanes(event.shiftKey);
      } else if (!document.activeElement?.closest("input, textarea, select, [role=textbox], [contenteditable]:not([contenteditable=false])")) {
        const trigger = event.key === "/" ? document.querySelector<HTMLButtonElement>("[data-guide-find]") : help.current;
        if (trigger?.getClientRects().length && !trigger.closest("[inert], [hidden]")) {
          event.preventDefault();
          trigger.click();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Hint label="Keyboard shortcuts" shortcut="?" side="bottom" align="end">
        <PopoverTrigger render={<Button ref={help} variant="ghost" size="icon-xs" aria-label="Keyboard shortcuts" aria-keyshortcuts="?" data-shortcuts>
          <Keyboard aria-hidden />
        </Button>} />
      </Hint>
      <PopoverContent size="md" align="end" data-shortcut-list>
        <PopoverHeader heading="Keyboard shortcuts" description={review ? "Next leaves approval unchanged. Letter shortcuts pause while you type." : undefined} />
        <dl className="grid gap-2">
          {keys.map(([key, label]) => (
            <div key={key} className="flex items-baseline justify-between gap-4">
              <dt>{label}</dt><dd className="shrink-0"><Kbd>{key}</Kbd></dd>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
