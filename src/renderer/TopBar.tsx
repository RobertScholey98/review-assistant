import { ChartNoAxesColumn } from "lucide-react";
import { useContext, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { Hint } from "@/components/ui/tooltip";
import type { Tally } from "../core/types";
import { GlobalActions, HeaderHints, HomeButton, WindowControls } from "./navigation/Controls";
import { itemApprovals, tallyText } from "./Meter";

/** Home has no guide. Keep window dragging and global controls in the same place on both screens. */
export function WindowBar({ children, sidebarState }: {
  children: ReactNode;
  sidebarState?: "collapsed" | "expanded";
}) {
  return (
    <>
      <header className="titlebar-inset flex h-12 shrink-0 items-center gap-1.5 pl-1" data-topbar data-drag-region data-sidebar-state={sidebarState}>
        {children}
        <GlobalActions />
      </header>
      <div className="shrink-0" data-notice-region />
    </>
  );
}

export function TopBar({ children }: { children: ReactNode }) {
  const { state, isMobile, temporary } = useSidebar();
  const sidebarState = isMobile || temporary ? "collapsed" : state;
  return (
    <WindowBar sidebarState={sidebarState}>
      {sidebarState === "collapsed" && (
        <div className="flex shrink-0 items-center gap-2" data-window-start>
          <HeaderHints>
            <HomeButton compact />
            <SidebarTrigger />
          </HeaderHints>
        </div>
      )}
      {children}
    </WindowBar>
  );
}

export function ReviewBar({
  tally,
  onStatus,
  verify,
  rounds,
}: {
  tally: Tally | null;
  onStatus: () => void;
  verify?: ReactNode;
  /** Send changes and its dropdown, once the review has loaded. */
  rounds: ReactNode;
}) {
  // A pending private batch grows to the left of all panel triggers.
  // The external workflow always keeps Send changes last.
  const privateRuntime = useContext(WindowControls)?.privateRuntime;
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1" data-header-actions>
      <HeaderHints>
        {tally !== null && tally.total > 0 && (
          <Hint label={tallyText(tally)} side="left">
            <span className="flex shrink-0 items-center gap-2 text-xs" tabIndex={0} data-progress>
              <Count>{itemApprovals(tally)}</Count>
            </span>
          </Hint>
        )}
        <div role="group" aria-label="Review tools" data-work-panels className="flex shrink-0 items-center rounded-lg">
          {privateRuntime && rounds}
          {verify}
          {!privateRuntime && <Hint label="Review status and progress" side="left">
            <Button variant="ghost" onClick={onStatus} aria-label="Status" aria-haspopup="dialog" data-status-open><ChartNoAxesColumn aria-hidden /><span>Status</span></Button>
          </Hint>}
          {!privateRuntime && rounds}
        </div>
      </HeaderHints>
    </div>
  );
}
