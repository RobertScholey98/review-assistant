import { ChartNoAxesColumn, ArrowLeft, ArrowRightToLine, ChevronRight, GitCompareArrows } from "lucide-react";
import { useContext, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { BlockedHint, Hint, HintAnchor } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { Tally } from "../core/types";
import { GlobalActions, ReviewSwitcher, WindowControls } from "./navigation/Controls";
import { plainLabel } from "./navigation/copy";
import { backShortcut } from "./navigation/keys";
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
            <SidebarTrigger />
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
 * and the controls that send requests. At narrower widths the item gets its own line.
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
  /** Null when nothing is left to review. */
  onNext: (() => void) | null;
  /** Send changes and its dropdown, once the review has loaded. */
  rounds: ReactNode;
}) {
  const actions = useRef<HTMLDivElement>(null);
  const back = useContext(WindowControls)?.backLabel;
  const backHint = back ? "Back to " + plainLabel(back) : "Back";
  return (
    <>
      {onBack === null ? (
        <BlockedHint label="There is no page to go back to" side="right" className="flex shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" data-page-back-blocked>
          <Button variant="ghost" size="icon-xs" aria-label="Back" disabled data-page-back>
            <ArrowLeft aria-hidden />
          </Button>
        </BlockedHint>
      ) : (
        <Hint label={backHint} shortcut={backShortcut} side="right">
          <Button variant="ghost" size={back ? "xs" : "icon-xs"} aria-label="Back" data-return={!!back || undefined} aria-description={backHint} aria-keyshortcuts="Alt+ArrowLeft" onClick={onBack} data-page-back>
            <ArrowLeft aria-hidden />{back && <span>Back</span>}
          </Button>
        </Hint>
      )}
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm" data-breadcrumb data-has-page={page !== null || undefined}>
        {project !== null && page === null && (
          <>
            <span data-project-name className="max-w-menu min-w-0 shrink text-fg-muted">
              <Truncate>{project}</Truncate>
            </span>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
          </>
        )}
        <button
          type="button"
          onClick={onOverview}
          aria-current={page === null ? "page" : undefined}
          className="flex min-w-0 rounded-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          data-review-title
        >
          <Truncate>{plainLabel(title)}</Truncate>
        </button>
        <ReviewSwitcher />
        {page !== null && (
          <>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
            <span className="flex min-w-0 flex-1 font-medium" aria-current="page">
              <Truncate>{plainLabel(page)}</Truncate>
            </span>
          </>
        )}
      </nav>
      <HintAnchor.Provider value={{ anchor: () => actions.current, text: () => null }}>
      <div ref={actions} className="ml-auto flex shrink-0 items-center gap-3" data-header-actions>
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
              <ArrowRightToLine aria-hidden /><span>Next<span> unreviewed</span></span>
            </Button>
          </BlockedHint>
        ) : (
          <Hint name="Next unreviewed" label={NEXT_UNREVIEWED.hint} shortcut="N" side="left">
            <Button variant="ghost" onClick={onNext} aria-keyshortcuts="N" aria-label="Next unreviewed" data-next-unreviewed>
              <ArrowRightToLine aria-hidden /><span>Next<span> unreviewed</span></span>
            </Button>
          </Hint>
        )}
        {verify}
        <Hint label="Review status and activity" side="left">
          <Button variant="ghost" onClick={onStatus} aria-label="Status" aria-haspopup="dialog" data-status-open><ChartNoAxesColumn aria-hidden /><span>Status</span></Button>
        </Hint>
        {rounds}
      </div>
      </HintAnchor.Provider>
    </>
  );
}
