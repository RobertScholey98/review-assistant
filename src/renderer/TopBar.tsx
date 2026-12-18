import { ChartNoAxesColumn, ArrowRightToLine } from "lucide-react";
import { useContext, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ItemListing, Tally } from "../core/types";
import type { Page } from "./ReviewWorkspace";
import { GlobalActions, HeaderHints, HomeButton, PageBack, ReviewSwitcher, WindowControls } from "./navigation/Controls";
import { backDestination, plainLabel } from "./navigation/copy";
import { Mark } from "./Mark";
import { itemApprovals, tallyText } from "./Meter";

/**
 * The window header: the native title bar is gone, so this row moves the window, and the native buttons overlay its
 * right end. The sidebar's toggle and the mark come here when the sidebar is hidden.
 */
export function TopBar({ children }: { children?: ReactNode }) {
  const { state, isMobile } = useSidebar();
  const controls = useContext(WindowControls);
  return (
    <>
      <header className="titlebar-inset flex h-12 shrink-0 items-center gap-1.5 pl-1" data-topbar data-drag-region data-sidebar-state={isMobile ? "collapsed" : state}>
        {(state === "collapsed" || isMobile) && (
          <div className="flex shrink-0 items-center gap-2" data-window-start>
            <HeaderHints><SidebarTrigger /></HeaderHints>
            {controls?.current ? <HomeButton compact /> : <Mark size={20} />}
          </div>
        )}
        {children ?? <ReviewSwitcher />}
        <GlobalActions />
      </header>
      <div className="shrink-0" data-notice-region />
    </>
  );
}

/** What Next unreviewed says it goes to, and why it is off. */
export const NEXT_UNREVIEWED = {
  hint: "The next item that isn't approved, has no thread and has no comment still to approve",
  none: "Every item is approved, in a thread or has a comment still to approve",
} as const;

/**
 * One open review's header: Back, where it is, its two branches, how far the review has got, the way to the next item,
 * and the controls that send requests. The item keeps its own line even when a sheet borrows the guide.
 */
export function ReviewBar({
  project,
  title,
  base,
  tip,
  tally,
  page,
  onOverview,
  onStatus,
  verify,
  onBack,
  backPage,
  items,
  onNext,
  rounds,
}: {
  /** Null until the review has loaded. */
  project: string | null;
  title: string;
  base: string | null;
  tip: string | null;
  tally: Tally | null;
  /** The item on the page, for the breadcrumb's last step. */
  page: string | null;
  onOverview: () => void;
  onStatus: () => void;
  verify?: ReactNode;
  /** Goes back to the page shown before, or null when there is none. */
  onBack: (() => void) | null;
  backPage?: Page;
  items?: readonly ItemListing[];
  /** Null when nothing is left to review. */
  onNext: (() => void) | null;
  /** Send changes and its dropdown, once the review has loaded. */
  rounds: ReactNode;
}) {
  const nextLabel = <><ArrowRightToLine aria-hidden /><span>Next unreviewed</span></>;
  const reviewName = plainLabel(title);
  const location = page === null ? null : plainLabel(page);
  const comparison = base !== null && tip !== null ? `${base} ← ${tip}` : null;
  const scope = [project, comparison].filter(Boolean).join(" · ");
  const scopeHint = [project, comparison && `Everything on ${tip} that is not yet on ${base}`].filter(Boolean).join(" · ");
  // A pending private batch grows to the left of all panel triggers.
  // The external workflow always keeps Send changes last.
  const privateRuntime = useContext(WindowControls)?.privateRuntime;
  return (
    <>
      <PageBack onBack={onBack} destination={backDestination(backPage, items, privateRuntime)} />
      <nav aria-label="Breadcrumb" className="min-w-0 flex-1 items-center gap-1.5 text-sm" data-breadcrumb data-has-page={page !== null || undefined}>
        <HeaderHints>
          <Hint label={<span data-scope-hint>Overview · {reviewName}{scope && <span className="block">{scope}</span>}</span>} side="right">
            <button
              type="button"
              onClick={onOverview}
              aria-current={page === null ? "page" : undefined}
              className="flex min-w-0 rounded-sm text-left font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              data-review-title
            >
              <Truncate>{reviewName}</Truncate>
            </button>
          </Hint>
          <ReviewSwitcher />
          {(location || scope) && (
            <Hint label={<span data-scope-hint>{location && <span className="block">{location}</span>}{scopeHint}</span>} side="right">
              <span className="flex min-w-0 text-xs text-fg-muted" aria-current={location ? "page" : undefined}
                role="group" aria-label={[location, scope].filter(Boolean).join(" · ")} tabIndex={0} data-review-location>
                {location && <Truncate data-page-name>{location}</Truncate>}
                {scope && <Truncate data-refs data-project-name>{scope}</Truncate>}
              </span>
            </Hint>
          )}
        </HeaderHints>
      </nav>
      <div className="ml-auto flex shrink-0 items-center gap-1" data-header-actions>
        <HeaderHints>
          {tally !== null && tally.total > 0 && (
            <Hint label={tallyText(tally)} side="left">
              <span className="flex shrink-0 items-center gap-2 text-xs" tabIndex={0} data-progress>
                <Count>{itemApprovals(tally)}</Count>
              </span>
            </Hint>
          )}
          {onNext === null ? (
            <BlockedHint name="Next unreviewed" label={NEXT_UNREVIEWED.none} side="left">
              <Button variant="ghost" disabled aria-label="Next unreviewed" data-next-unreviewed>
                {nextLabel}
              </Button>
            </BlockedHint>
          ) : (
            <Hint name="Next unreviewed" label={NEXT_UNREVIEWED.hint} shortcut="N" side="left">
              <Button variant="ghost" onClick={onNext} aria-keyshortcuts="N" aria-label="Next unreviewed" data-next-unreviewed>
                {nextLabel}
              </Button>
            </Hint>
          )}
          <div role="group" aria-label="Review tools" data-work-panels className="flex shrink-0 items-center rounded-lg">
            {privateRuntime && rounds}
            {verify}
            <Hint label="Review status and progress" side="left">
              <Button variant="ghost" onClick={onStatus} aria-label="Status" aria-haspopup="dialog" data-status-open><ChartNoAxesColumn aria-hidden /><span>Status</span></Button>
            </Hint>
            {!privateRuntime && rounds}
          </div>
        </HeaderHints>
      </div>
    </>
  );
}
