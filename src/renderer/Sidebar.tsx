import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { Sidebar, SidebarHeader, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import type { PaneLimits } from "./hooks/use-pane-width";
import { HeaderHints, HomeButton } from "./navigation/Controls";
import { sidebarShortcut } from "./navigation/keys";
import { useSidebarSwipe } from "./navigation/sidebarSwipe";
import "./navigation/sidebar.css";

function SidebarTab() {
  const { open, setOpen, isMobile, openMobile, setOpenMobile } = useSidebar();
  const show = isMobile ? setOpenMobile : setOpen;
  const visible = isMobile ? openMobile : open;
  const start = useRef<number | null>(null);
  useSidebarSwipe(visible, show);
  return (
    <Hint label="Open sidebar" shortcut={sidebarShortcut} side="right" disabled={visible}>
      <Button data-sidebar-pull size="icon" aria-label="Open sidebar" aria-expanded={visible}
        onClick={() => show(true)}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          start.current = event.clientX;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (start.current === null || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          if (event.clientX - start.current >= 18) {
            start.current = null;
            show(true);
          }
        }}
        onLostPointerCapture={() => { start.current = null; }}>
        <ChevronRight aria-hidden />
      </Button>
    </Hint>
  );
}

export function AppSidebar({
  overlay,
  width,
  limits,
  onWidth,
  guide,
  children,
}: {
  overlay: boolean;
  guide: { pinned: boolean; toggle: () => void };
  width: number;
  limits: PaneLimits;
  onWidth: (width: number) => void;
  children: ReactNode;
}) {
  const { isMobile, state, temporary } = useSidebar();
  const canPin = !isMobile && !overlay;
  // The sidebar toggle changes parents when the guide closes. Keep keyboard
  // focus on its visible counterpart instead of the offscreen guide.
  useLayoutEffect(() => {
    if (isMobile || state !== "collapsed") return;
    if (document.activeElement?.closest("[data-slot=sidebar-container]")) {
      document.querySelector<HTMLElement>("[data-topbar] [data-sidebar=trigger]")?.focus();
    }
  }, [isMobile, state]);
  return (
    <>
      {overlay && <SidebarTab />}
      <Sidebar variant="inset" collapsible="offcanvas" overlayWidth={overlay ? width : undefined} inert={!isMobile && state === "collapsed"}>
        <SidebarHeader className="-mt-2 h-12 flex-row items-center gap-2 px-1 py-0" data-drag-region data-window-start>
          <HeaderHints>
            {(isMobile || state === "expanded") && <HomeButton />}
            <span className="flex-1" />
            <SidebarTrigger
              data-guide-pinned={canPin ? guide.pinned : undefined}
              aria-description={!canPin ? undefined : guide.pinned ? "Shift-click to unpin" : "Shift-click to keep open with code"}
              onClick={(event) => {
                if (!canPin || !event.shiftKey) return;
                event.preventDefault();
                guide.toggle();
              }}
            />
          </HeaderHints>
        </SidebarHeader>
        {children}
        {!isMobile && (!temporary || overlay) && <ResizeHandle edge="right" value={width} min={limits.min} max={limits.max} reset={limits.fallback} onValueChange={onWidth} aria-label="Sidebar width" />}
      </Sidebar>
    </>
  );
}
