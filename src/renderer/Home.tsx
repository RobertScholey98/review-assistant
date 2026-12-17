import { Archive, ChevronRight, CircleCheck, CloudOff, FileSearch, GitCompareArrows, GitMerge, Plus, Trash2, Undo2 } from "lucide-react";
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
import type { Target } from "./navigation/notifications";
import { plainLabel } from "./navigation/copy";
import { Meter, tallyCounts } from "./Meter";
import { groupByProject } from "./Sidebar";
import { StatusMark, TONE_TEXT } from "./status";
import { age, useNow } from "./time";

/** Every message home shows in place of cards starts where the first card would, so the page top never moves. */
const MESSAGE = "flex-none rounded-none pt-0 pb-12";

/**
 * One review: where it is, how far it has got, how many threads it has open and how long ago it moved. The title is the
 * button that opens it, stretched over the whole card. Settle sits at the bottom right corner, above the stretched
 * button, and shows on hover or focus. A settled review has Bring back and Delete there. A review whose tip the base
 * now holds, with every item approved, says so on a row of its own, and its Settle stays in sight.
 */
function ReviewCard({
  review: r,
  now,
  onOpen,
  onStatus,
  onSettle,
  onBringBack,
  onDelete,
}: {
  review: ReviewListing;
  now: number;
  onOpen: () => void;
  onStatus: () => void;
  /** Asks first. */
  onSettle: () => void;
  onBringBack: () => void;
  /** Asks first. */
  onDelete: () => void;
}) {
  const settled = r.settledAt !== null;
  const t = r.tally;
  const privateReview = r.activity !== undefined;
  const waiting = !settled && r.activity?.waiting;
  const title = plainLabel(r.title);
  const archive = privateReview ? "Archive" : "Settle";
  return (
    <div
      className={cn(
        "group/card relative flex h-full min-w-0 flex-col gap-2 rounded-lg p-4 ring-1 ring-border transition has-[[data-card-open]:hover]:ring-border-strong",
        settled ? "bg-transparent has-[[data-card-open]:hover]:bg-hover" : "bg-card shadow-xs has-[[data-card-open]:hover]:shadow-sm dark:has-[[data-card-open]:hover]:bg-muted",
      )}
      data-review-card={r.id}
      data-settled={settled || undefined}
    >
      <button type="button" onClick={onOpen} className={cn("flex min-w-0 text-left text-base font-semibold outline-none after:absolute after:inset-0 after:rounded-lg", settled && "text-fg-muted")} data-card-open>
        <span className="line-clamp-2 min-w-0 text-pretty wrap-anywhere">{title}</span>
      </button>
      <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-fg-muted">
        <GitCompareArrows aria-hidden className="size-3.5 shrink-0" />
        <Truncate>{`${r.base} ← ${r.tip}`}</Truncate>
      </span>
      {r.generating ? (
        <span className="text-sm text-fg-muted" data-card-writing>
          {privateReview ? waiting ? "Waiting for input" : "Writing the review…" : "A thread was started to write it"}
        </span>
      ) : t.total === 0 ? (
        <span className="text-sm text-fg-muted">No items yet</span>
      ) : (
        <span className="grid gap-1.5">
          <Meter tally={t} />
          <span className="text-xs text-fg-muted tabular-nums">
            {tallyCounts(t, "changed").join(" · ")}
          </span>
        </span>
      )}
      {r.merged && (
        <span className="relative flex min-w-0 items-center gap-2 text-sm" data-card-merged>
          <GitMerge aria-hidden className="size-3.5 shrink-0 text-success" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            Merged into <Code>{r.base}</Code>
          </span>
          <Button size="xs" onClick={onSettle} aria-label={archive + " " + title} data-settle={r.id}>
            {archive}
          </Button>
        </span>
      )}
      <span className="mt-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-fg-muted" data-card-foot>
        {!settled && r.threads.failed > 0 && (
          <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.danger)} data-card-failed>
            <StatusMark status="failed" />
            {r.threads.failed} couldn't start
          </span>
        )}
        {waiting ? (
          <button type="button" className="relative font-medium text-warning hover:underline" data-card-sessions onClick={onStatus}>
            {waiting} {waiting === 1 ? "needs" : "need"} attention · Open Status
          </button>
        ) : !settled && !r.generating && r.activity && r.activity.active > 0 && (
          <span data-card-sessions>{r.activity.active} {r.activity.active === 1 ? "session" : "sessions"} running</span>
        )}
        {!settled && !privateReview && r.threads.open > 0 && (
          <span data-card-threads>
            {r.threads.open} thread{r.threads.open === 1 ? "" : "s"} open
          </span>
        )}
        <span>{settled ? (privateReview ? "Archived " : "Settled ") + age(r.settledAt ?? r.activeAt, now) : age(r.activeAt, now)}</span>
        {!r.merged && (
          <span className="relative ml-auto flex items-center gap-1 text-fg-muted opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100">
            {settled ? (
              <>
                <Hint label={privateReview ? "Restore this review" : "Bring it back among the reviews. Its threads stay closed."} side="top" align="end">
                  <Button variant="ghost" size="xs" onClick={onBringBack} aria-label={`Bring back ${title}`} data-bring-back={r.id}>
                    <Undo2 aria-hidden />
                    Bring back
                  </Button>
                </Hint>
                <Hint label="Delete it for good" side="top" align="end">
                  <Button variant="ghost" size="xs" onClick={onDelete} aria-label={`Delete ${title}`} data-delete-review={r.id}>
                    <Trash2 aria-hidden />
                    Delete
                  </Button>
                </Hint>
              </>
            ) : (
              <Hint label={privateReview ? "Archive without finishing. Keep all decisions." : "Close its threads and put it away. Your approvals are kept."} side="top" align="end">
                <Button variant="ghost" size="xs" onClick={onSettle} aria-label={archive + " " + title} data-settle={r.id}>
                  {privateReview ? <Archive aria-hidden /> : <CircleCheck aria-hidden />}
                  {archive}
                </Button>
              </Hint>
            )}
          </span>
        )}
      </span>
    </div>
  );
}

/** The main panel with no review open: every review as a card, by project, and the way to start one. */
export function HomeOverview({
  privateRuntime = false,
  reviews,
  error,
  onRetry,
  onReview,
  onNew,
  onSettle,
  onBringBack,
  onDelete,
}: {
  privateRuntime?: boolean;
  /** Null while the first list is loading. */
  reviews: readonly ReviewListing[] | null;
  error: string | null;
  onRetry: () => void;
  onReview: (id: ReviewId, target?: Target) => void;
  onNew: () => void;
  onSettle: (review: ReviewListing) => void;
  onBringBack: (review: ReviewListing) => void;
  onDelete: (review: ReviewListing) => void;
}) {
  const now = useNow();
  const groups = useMemo(() => groupByProject(reviews ?? []), [reviews]);
  const settled = useMemo(() => (reviews ?? []).filter((r) => r.settledAt !== null), [reviews]);
  const privateMode = privateRuntime || reviews?.some(review => !!review.activity);
  const failed = reviews === null && error !== null;
  const empty = reviews !== null && reviews.length === 0;
  const card = (r: ReviewListing) => (
    <li key={r.id} className="grid min-w-0">
      <ReviewCard review={r} now={now} onOpen={() => onReview(r.id)} onStatus={() => onReview(r.id, { page: { kind: "overview" }, status: true })} onSettle={() => onSettle(r)} onBringBack={() => onBringBack(r)} onDelete={() => onDelete(r)} />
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
                  privateMode ? <span>Compare local changes or open a pull request from GitHub or Azure DevOps.</span> :
                    <span>A review is everything on one branch that is not yet on another. Start one here, or run <Code>/use-review</Code> in a T3 thread.</span>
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
                <EmptyDescription>{privateMode ? <>Start here or hand over a branch from your coding agent with <Code>/start-review</Code>.</> :
                  "Pick a repository and two branches, and an agent writes the review of what is on one and not the other."}</EmptyDescription>
              </EmptyHeader>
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
                <p className="text-sm text-fg-muted" data-all-settled>
                  {privateMode ? "All reviews are archived." : "Every review is settled."}
                </p>
              )}
              {groups.map((group) => (
                <section key={group.projectId} className="grid gap-3" aria-label={group.label} data-home-project={group.projectId}>
                  <h2 className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg-muted">
                    <Truncate>{group.label}</Truncate>
                    <Count>{group.reviews.length}</Count>
                  </h2>
                  <ul className="grid-cards grid gap-3">{group.reviews.map(card)}</ul>
                </section>
              ))}
              {settled.length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger className="group/fold flex h-7 items-center gap-1 rounded-md pr-2 text-sm font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-home-settled>
                    <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]/fold:rotate-90" />
                    {privateMode ? "Archived" : "Settled"}
                    <Count className="pl-1">{settled.length}</Count>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pt-3">
                    <ul className="grid-cards grid gap-3">{settled.map(card)}</ul>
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
