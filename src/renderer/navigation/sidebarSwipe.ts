import { useEffect, useEffectEvent } from "react";
import { find, viewOf } from "../panes/windows";

const otherLayers = "[data-sheet-context], :popover-open, [role=dialog]:not([data-sidebar-drawer]), [role=alertdialog], [role=menu], [data-slot=select-content][data-open], [data-slot=popover-content], [data-chat-citation]";

/** Whether a layer is open over the sidebar, a key pressed `near` a menu in another window belongs to that menu, or a sheet has the review. */
export function sidebarBlocked(near?: Node | null) {
  return [document, viewOf(near).document].some(document => document.querySelector(otherLayers)) || find("[data-sheet-context]") !== null;
}

// A scroll that starts in a horizontal scroller belongs to it for the
// entire gesture, including momentum and both ends of the scroll range.
function ownsSwipe(target: Element | null) {
  if (target?.closest("input, textarea, [contenteditable=true], [role=slider], [role=separator]")) return true;
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

export function useSidebarSwipe(open: boolean, setOpen: (open: boolean) => void) {
  const reveal = useEffectEvent((next: boolean) => {
    if (open === next || sidebarBlocked()) return;
    setOpen(next);
  });
  useEffect(() => {
    let last = -Infinity;
    let distance = 0;
    let ignore = false;
    const wheel = (event: WheelEvent) => {
      const { deltaX: x, deltaY: y, timeStamp } = event;
      if (!x && !y) return;
      // One decision per gesture. Keep the latch through the inertial tail.
      const start = timeStamp - last > 180;
      last = timeStamp;
      if (start) {
        distance = 0;
        ignore = false;
      }
      if (ignore) return;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL || Math.abs(x) < Math.abs(y) * 1.5) {
        ignore = true;
        return;
      }
      if (start && (sidebarBlocked() || ownsSwipe(event.target instanceof Element ? event.target : null))) {
        ignore = true;
        return;
      }
      distance += x;
      if (Math.abs(distance) < 64) return;
      ignore = true;
      reveal(distance < 0);
    };
    const swipe = (event: Event) => {
      const hovered = document.querySelectorAll(":hover");
      if (!ownsSwipe(hovered.item(hovered.length - 1))) reveal(event.type === "review-swipe-right");
    };
    document.addEventListener("wheel", wheel, { passive: true });
    window.addEventListener("review-swipe-right", swipe);
    window.addEventListener("review-swipe-left", swipe);
    return () => {
      document.removeEventListener("wheel", wheel);
      window.removeEventListener("review-swipe-right", swipe);
      window.removeEventListener("review-swipe-left", swipe);
    };
  }, []);
}
