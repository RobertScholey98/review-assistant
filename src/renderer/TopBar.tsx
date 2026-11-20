import { ArrowRight, ChevronRight, GitCompareArrows } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { isBusy, needsRob } from "../core/machines";
import type { Tally, ThreadView } from "../core/types";
import { Mark } from "./Mark";
import { Meter, tallyText } from "./Meter";
import { LiveDot, PhaseMark, TONE_TEXT } from "./status";

/**
 * The window header: the native title bar is gone, so this row moves the window, and the native buttons overlay its
 * right end. The sidebar's toggle and the mark come here when the sidebar is hidden.
 */
export function TopBar({ children }: { children?: ReactNode }) {
  const { state, isMobile } = useSidebar();
  return (
    <header className="titlebar-inset flex h-12 shrink-0 items-center gap-3 pl-1" data-topbar data-drag-region data-sidebar-state={isMobile ? "collapsed" : state}>
      {(state === "collapsed" || isMobile) && (
        <div className="flex shrink-0 items-center gap-2" data-window-start>
          <SidebarTrigger />
          <Mark size={20} />
        </div>
      )}
      {children}
    </header>
  );
}

/** What the review's open threads are doing, as counts: working, waiting on Rob, and replied. */
export function threadCounts(threads: readonly ThreadView[]): { readonly working: number; readonly needsRob: number; readonly replied: number } {
  const open = threads.filter((t) => t.open);
  return {
    working: open.filter((t) => isBusy(t.phase.kind)).length,
    needsRob: open.filter((t) => needsRob(t.phase.kind)).length,
    replied: open.filter((t) => t.phase.kind === "replied").length,
  };
}

/**
 * One open review's header: where it is, its two branches, what its threads are doing, how far the review has got, and
 * the way to the next item. The breadcrumb gives way first when the window is narrow, and the branches go under 1280 px.
 */
export function ReviewBar({
  project,
  title,
  base,
  tip,
  tally,
  threads,
  page,
  onOverview,
  onThreads,
  onNext,
}: {
  /** Null until the review has loaded. */
  project: string | null;
  title: string;
  base: string | null;
  tip: string | null;
  tally: Tally | null;
  threads: readonly ThreadView[];
  /** The item on the page, for the breadcrumb's last step. */
  page: string | null;
  onOverview: () => void;
  onThreads: () => void;
  /** Null when nothing is left to review. */
  onNext: (() => void) | null;
}) {
  const counts = threadCounts(threads);
  const busy = counts.working + counts.needsRob + counts.replied > 0;
  return (
    <>
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm" data-breadcrumb>
        {project !== null && (
          <>
            <span className="max-w-menu min-w-0 shrink text-fg-muted">
              <Truncate>{project}</Truncate>
            </span>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
          </>
        )}
        <button
          type="button"
          onClick={onOverview}
          aria-current={page === null ? "page" : undefined}
          className={cn("flex min-w-0 shrink rounded-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring", page !== null && "font-normal text-fg-muted")}
          data-review-title
        >
          <Truncate>{title}</Truncate>
        </button>
        {page !== null && (
          <>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
            <span className="flex min-w-0 flex-1 font-semibold" aria-current="page">
              <Truncate>{page}</Truncate>
            </span>
          </>
        )}
      </nav>
      <div className="ml-auto flex shrink-0 items-center gap-3" data-header-actions>
        {base !== null && tip !== null && (
          <Hint label={`Everything on ${tip} that is not yet on ${base}`} side="left">
            <span className="hidden max-w-xs min-w-0 items-center gap-1.5 font-mono text-xs text-fg-muted xl:flex" tabIndex={0} data-refs>
              <GitCompareArrows aria-hidden className="size-3.5 shrink-0" />
              <Truncate>{`${base} ← ${tip}`}</Truncate>
            </span>
          </Hint>
        )}
        {busy && (
          <Hint label="What this review's threads are doing" side="left">
            <button
              type="button"
              onClick={onThreads}
              className="flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-xs outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
              data-thread-activity
            >
              {counts.needsRob > 0 && (
                <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.info)} data-activity="needs-rob">
                  <PhaseMark phase="asking" />
                  {counts.needsRob} need{counts.needsRob === 1 ? "s" : ""} you
                </span>
              )}
              {counts.working > 0 && (
                <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.accent)} data-activity="working">
                  <LiveDot tone="accent" />
                  {counts.working} working
                </span>
              )}
              {counts.replied > 0 && (
                <span className="flex items-center gap-1 text-fg-muted" data-activity="replied">
                  <PhaseMark phase="replied" />
                  {counts.replied} replied
                </span>
              )}
            </button>
          </Hint>
        )}
        {tally !== null && tally.total > 0 && (
          <>
            {busy && <Separator orientation="vertical" />}
            <Hint label={tallyText(tally)} side="left">
              <span className="flex shrink-0 items-center gap-2 text-xs" tabIndex={0} data-progress>
                <Meter tally={tally} className="w-meter" />
                <Count>{`${tally.approved}/${tally.total}`}</Count>
              </span>
            </Hint>
          </>
        )}
        {onNext === null ? (
          <BlockedHint label="Every item is approved or in a thread" side="left">
            <Button disabled data-next-unreviewed>
              Next unreviewed
              <ArrowRight data-icon="inline-end" aria-hidden />
            </Button>
          </BlockedHint>
        ) : (
          <Hint label="The next item that is neither approved nor in a thread" shortcut="N" side="left">
            <Button onClick={onNext} data-next-unreviewed>
              Next unreviewed
              <ArrowRight data-icon="inline-end" aria-hidden />
            </Button>
          </Hint>
        )}
      </div>
    </>
  );
}
