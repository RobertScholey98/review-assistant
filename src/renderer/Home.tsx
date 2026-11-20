import { Archive, ArchiveRestore, ChevronRight, CloudOff, FileSearch, GitCompareArrows, Plus } from "lucide-react";
import { useMemo } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Code } from "@/components/ui/kbd";
import { PageHeader } from "@/components/ui/page-header";
import { ScrollPane } from "@/components/ui/scroll-pane";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ReviewId, ReviewListing } from "../core/types";
import { Meter } from "./Meter";
import { groupByProject } from "./Sidebar";
import { LiveDot, PhaseMark, TONE_TEXT } from "./status";
import { age, useNow } from "./time";

/** Every message home shows in place of cards starts where the first card would, so the page top never moves. */
const MESSAGE = "flex-none rounded-none pt-0 pb-12";

/**
 * One review: where it is, how far it has got, what its threads are doing and how long ago it moved. The title is the
 * button that opens it, stretched over the whole card. Archive sits over the bottom right corner, above the stretched
 * button, and shows on hover or focus.
 */
function ReviewCard({ review: r, now, onOpen, onArchive }: { review: ReviewListing; now: number; onOpen: () => void; onArchive: () => void }) {
  const archived = r.archivedAt !== null;
  const t = r.tally;
  return (
    <div
      className={cn(
        "group/card relative flex h-full min-w-0 flex-col gap-2 rounded-lg p-4 ring-1 ring-border transition has-[[data-card-open]:focus-visible]:ring-2 has-[[data-card-open]:focus-visible]:ring-ring has-[[data-card-open]:hover]:ring-border-strong",
        archived ? "bg-transparent has-[[data-card-open]:hover]:bg-hover" : "bg-card shadow-xs has-[[data-card-open]:hover]:shadow-sm dark:has-[[data-card-open]:hover]:bg-muted",
      )}
      data-review-card={r.id}
      data-archived={archived || undefined}
    >
      <button type="button" onClick={onOpen} className={cn("flex min-w-0 text-left text-base font-semibold outline-none after:absolute after:inset-0 after:rounded-lg", archived && "text-fg-muted")} data-card-open>
        <span className="line-clamp-2 min-w-0 text-pretty">{r.title}</span>
      </button>
      <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-fg-muted">
        <GitCompareArrows aria-hidden className="size-3.5 shrink-0" />
        <Truncate>{`${r.base} ← ${r.tip}`}</Truncate>
      </span>
      {r.generating ? (
        <span className={cn("flex items-center gap-1.5 text-sm font-medium", TONE_TEXT.accent)} data-card-writing>
          <LiveDot tone="accent" />
          The agent is writing it
        </span>
      ) : t.total === 0 ? (
        <span className="text-sm text-fg-muted">No items yet</span>
      ) : (
        <span className="grid gap-1.5">
          <Meter tally={t} />
          <span className="text-xs text-fg-muted tabular-nums">
            {t.approved} of {t.total} approved
            {t.inThread > 0 ? ` · ${t.inThread} in a thread` : ""}
            {t.stale > 0 ? ` · ${t.stale} changed` : ""}
          </span>
        </span>
      )}
      <span className="mt-auto flex min-w-0 items-center gap-3 pt-1 text-xs whitespace-nowrap text-fg-muted" data-card-foot>
        {!archived && r.threads.attention > 0 && (
          <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.info)}>
            <PhaseMark phase="asking" />
            {r.threads.attention} need{r.threads.attention === 1 ? "s" : ""} you
          </span>
        )}
        {!archived && !r.generating && r.threads.working > 0 && (
          <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.accent)}>
            <LiveDot tone="accent" />
            {r.threads.working} working
          </span>
        )}
        <span>{archived ? `Archived ${age(r.archivedAt ?? r.activeAt, now)}` : age(r.activeAt, now)}</span>
      </span>
      <span className="absolute right-3 bottom-3 text-fg-muted opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100">
        <Hint label={archived ? "Bring it back among the reviews" : "Put it away. Its threads and approvals are kept."} side="top" align="end">
          <Button variant="ghost" size="xs" onClick={onArchive} aria-label={`${archived ? "Bring back" : "Archive"} ${r.title}`} data-archive={r.id}>
            {archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
            {archived ? "Bring back" : "Archive"}
          </Button>
        </Hint>
      </span>
    </div>
  );
}

/** The main panel with no review open: every review as a card, by project, and the way to start one. */
export function HomeOverview({
  reviews,
  error,
  onRetry,
  onReview,
  onNew,
  onArchive,
}: {
  /** Null while the first list is loading. */
  reviews: readonly ReviewListing[] | null;
  error: string | null;
  onRetry: () => void;
  onReview: (id: ReviewId) => void;
  onNew: () => void;
  onArchive: (review: ReviewListing) => void;
}) {
  const now = useNow();
  const groups = useMemo(() => groupByProject(reviews ?? []), [reviews]);
  const archived = useMemo(() => (reviews ?? []).filter((r) => r.archivedAt !== null), [reviews]);
  const failed = reviews === null && error !== null;
  const empty = reviews !== null && reviews.length === 0;
  const card = (r: ReviewListing) => (
    <li key={r.id} className="grid min-w-0">
      <ReviewCard review={r} now={now} onOpen={() => onReview(r.id)} onArchive={() => onArchive(r)} />
    </li>
  );
  return (
    <div className="flex size-full flex-col" data-home>
      <ScrollPane
        inset={6}
        data-home-scroll
        head={
          <div className="flex items-start gap-4 px-6 pt-6 pb-3" data-home-head>
            <div className="min-w-0 flex-1">
              <PageHeader
                heading="All reviews"
                description={
                  <span>
                    A review is everything on one branch that is not yet on another. Start one here, or run <Code>/use-review</Code> in a T3 thread.
                  </span>
                }
              />
            </div>
            <Button variant="accent" onClick={onNew} disabled={failed} data-new-review>
              <Plus data-icon="inline-start" aria-hidden />
              New review
            </Button>
          </div>
        }
      >
        <div className="flex min-h-full flex-col gap-6 pt-3 pb-6">
          {failed ? (
            <Empty align="start" tone="danger" className={MESSAGE} data-home-error>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CloudOff aria-hidden className="text-danger" />
                </EmptyMedia>
                <EmptyTitle>Your reviews didn't load</EmptyTitle>
                <EmptyDescription>{error}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={onRetry} data-home-retry>
                  Try again
                </Button>
              </EmptyContent>
            </Empty>
          ) : empty ? (
            <Empty align="start" className={MESSAGE} data-home-empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FileSearch aria-hidden />
                </EmptyMedia>
                <EmptyTitle>No reviews yet</EmptyTitle>
                <EmptyDescription>Pick a repository and two branches, and an agent writes the review of what is on one and not the other.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={onNew}>
                  <Plus data-icon="inline-start" aria-hidden />
                  New review
                </Button>
              </EmptyContent>
            </Empty>
          ) : reviews === null ? (
            <ul className="grid-cards grid gap-3" aria-busy data-home-loading>
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex flex-col gap-2 rounded-lg bg-card p-4 shadow-xs ring-1 ring-border">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-1.5 w-full" />
                  <Skeleton className="h-4 w-1/3" />
                </li>
              ))}
            </ul>
          ) : (
            <>
              {groups.length === 0 && (
                <p className="text-sm text-fg-muted" data-all-archived>
                  Every review is archived.
                </p>
              )}
              {groups.map((group) => (
                <section key={group.projectId} className="grid gap-3" aria-label={group.label} data-home-project={group.projectId}>
                  <h2 className="flex items-center gap-2 text-sm font-medium text-fg-muted">
                    {group.label}
                    <Count>{group.reviews.length}</Count>
                  </h2>
                  <ul className="grid-cards grid gap-3">{group.reviews.map(card)}</ul>
                </section>
              ))}
              {archived.length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger className="group/fold flex h-7 items-center gap-1 rounded-md pr-2 text-sm font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-home-archived>
                    <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]/fold:rotate-90" />
                    Archived
                    <Count className="pl-1">{archived.length}</Count>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pt-3">
                    <ul className="grid-cards grid gap-3">{archived.map(card)}</ul>
                  </CollapsibleContent>
                </Collapsible>
              )}
            </>
          )}
        </div>
      </ScrollPane>
    </div>
  );
}
