import { ChartNoAxesColumn, ArrowRightToLine, ChevronRight, GitCompareArrows } from "lucide-react";
import { useContext, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ItemListing, Tally } from "../core/types";
import type { Page } from "./ReviewWorkspace";
import { GlobalActions, HeaderHints, PageBack, ReviewSwitcher, WindowControls } from "./navigation/Controls";
import { backDestination, plainLabel } from "./navigation/copy";
import { Mark } from "./Mark";
import { Meter, tallyText } from "./Meter";

/**
 * The window header: the native title bar is gone, so this row moves the window, and the native buttons overlay its
 * right end. The sidebar's toggle and the mark come here when the sidebar is hidden.
 */
export function TopBar({ children }: { children?: ReactNode }) {
  const { state, isMobile } = useSidebar();
  return (
    <>
      <header className="titlebar-inset flex h-12 shrink-0 items-center gap-1.5 pl-1" data-topbar data-drag-region data-sidebar-state={isMobile ? "collapsed" : state}>
        {(state === "collapsed" || isMobile) && (
          <div className="flex shrink-0 items-center gap-2" data-window-start>
            <HeaderHints><SidebarTrigger /></HeaderHints>
            <Mark size={20} />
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
  const nextLabel = <><ArrowRightToLine aria-hidden /><span><span>Next </span>unreviewed</span></>;
  const reviewName = plainLabel(title);
  const location = page === null ? null : plainLabel(page);
  // A pending private batch grows to the left of all panel triggers.
  // The external workflow always keeps Send changes last.
  const privateRuntime = useContext(WindowControls)?.privateRuntime;
  return (
    <>
      <PageBack onBack={onBack} destination={backDestination(backPage, items, privateRuntime)} />
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm" data-breadcrumb data-has-page={page !== null || undefined}>
        {project !== null && page === null && (
          <>
            <span data-project-name className="max-w-menu min-w-0 shrink text-fg-muted">
              <Truncate>{project}</Truncate>
            </span>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
          </>
        )}
        <HeaderHints>
          <Hint label={<span data-scope-hint>Overview · {project && project + " · "}{reviewName}</span>} side="right">
            <button
              type="button"
              onClick={onOverview}
              aria-current={page === null ? "page" : undefined}
              className="flex min-w-0 rounded-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              data-review-title
            >
              <Truncate>{reviewName}</Truncate>
            </button>
          </Hint>
          <ReviewSwitcher />
          {location !== null && (
            <Hint label={<span data-scope-hint>{location}</span>} side="right">
              <span className="flex min-w-0 font-medium" aria-current="page" tabIndex={0}>
                <Truncate>{location}</Truncate>
              </span>
            </Hint>
          )}
        </HeaderHints>
      </nav>
      <div className="ml-auto flex shrink-0 items-center gap-1" data-header-actions>
        <HeaderHints>
          {base !== null && tip !== null && (
            <Hint label={`Everything on ${tip} that is not yet on ${base}`} side="left">
              <span className="hidden max-w-xs min-w-0 items-center gap-1.5 font-mono text-xs text-fg-muted xl:flex" tabIndex={0} data-refs>
                <GitCompareArrows aria-hidden className="size-3.5 shrink-0" />
                <Truncate>{`${base} ← ${tip}`}</Truncate>
              </span>
            </Hint>
          )}
          {tally !== null && tally.total > 0 && (
            <Hint label={tallyText(tally)} side="left">
              <span className="flex shrink-0 items-center gap-2 text-xs" tabIndex={0} data-progress>
                <Meter tally={tally} className="w-meter" />
                <Count>{`${tally.approved}/${tally.total} approved`}</Count>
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
