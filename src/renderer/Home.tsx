import { Archive, ChevronRight, CircleCheck, CloudOff, GitCompareArrows, GitMerge, Plus, Trash2, Undo2 } from "lucide-react";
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

/** The title opens the whole row. Nested actions sit above that target and keep their space on hover. */
function ReviewRow({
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
  const counts = tallyCounts(t, "changed");
  return (
    <div
      className="group/card relative flex min-w-0 items-center gap-3 rounded-md px-2 py-3 text-xs text-fg-muted transition-colors hover:bg-hover has-[[data-card-open]:focus-visible]:ring-2 has-[[data-card-open]:focus-visible]:ring-ring"
      data-review-card={r.id}
      data-settled={settled || undefined}
    >
      <GitCompareArrows aria-hidden className="size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 gap-1">
        <button type="button" onClick={onOpen} className={cn("flex min-w-0 text-left text-base font-medium outline-none after:absolute after:inset-0 after:rounded-md", !settled && "text-fg")} data-card-open>
          <span className="line-clamp-2 min-w-0 text-pretty wrap-anywhere">{title}</span>
        </button>
        <span className="flex min-w-0 items-center gap-1.5">
          <Truncate className="max-w-1/2 font-medium">{r.projectName}</Truncate>
          <span aria-hidden>·</span>
          <Truncate className="font-mono">{r.base + " ← " + r.tip}</Truncate>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden" data-card-foot>
          {!r.generating && counts.length > 1 && <span>{counts.slice(1).join(" · ")}</span>}
          {!settled && r.threads.failed > 0 && (
            <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.danger)} data-card-failed>
              <StatusMark status="failed" />
              {r.threads.failed} couldn't start
            </span>
          )}
          {waiting ? (
            <button type="button" className="relative rounded-sm font-medium text-warning outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" data-card-sessions onClick={onStatus}>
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
        </span>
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
      </div>
      <span className="grid max-w-1/3 justify-items-end gap-1.5 text-right tabular-nums">
        {r.generating ? (
          <span data-card-writing>
            {privateReview ? waiting ? "Waiting for input" : "Writing the review…" : "A thread was started to write it"}
          </span>
        ) : t.total === 0 ? "No items yet" : (
          <>
            <span>{counts[0]}</span>
            <Meter className="h-1 w-meter max-w-full" tally={t} />
          </>
        )}
      </span>
      <span className="min-w-10 shrink-0 text-right tabular-nums">
        {settled && <span className="sr-only">{privateReview ? "Archived " : "Settled "}</span>}
        {age(r.settledAt ?? r.activeAt, now)}
      </span>
      {!r.merged && (
        <span className="relative flex items-center gap-1 text-fg-muted opacity-0 pointer-coarse:opacity-100 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100">
          {settled ? (
            <>
              <Hint label={privateReview ? "Restore this review" : "Bring it back among the reviews. Its threads stay closed."} side="top" align="end">
                <Button variant="ghost" size="icon" onClick={onBringBack} aria-label={`Bring back ${title}`} data-bring-back={r.id}>
                  <Undo2 aria-hidden />
                </Button>
              </Hint>
              <Hint label="Delete it for good" side="top" align="end">
                <Button variant="ghost" size="icon" onClick={onDelete} aria-label={`Delete ${title}`} data-delete-review={r.id}>
                  <Trash2 aria-hidden />
                </Button>
              </Hint>
            </>
          ) : (
            <Hint label={privateReview ? "Archive without finishing. Keep all decisions." : "Settle and close threads. Keep all approvals."} side="top" align="end">
              <Button variant="ghost" size="icon" onClick={onSettle} aria-label={archive + " " + title} data-settle={r.id}>
                {privateReview ? <Archive aria-hidden /> : <CircleCheck aria-hidden />}
              </Button>
            </Hint>
          )}
        </span>
      )}
    </div>
  );
}

/** The main panel with no review open: every review as a row, by project, and the way to start one. */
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
  const row = (r: ReviewListing) => (
    <li key={r.id} className="grid min-w-0">
      <ReviewRow review={r} now={now} onOpen={() => onReview(r.id)} onStatus={() => onReview(r.id, { page: { kind: "overview" }, status: true })} onSettle={() => onSettle(r)} onBringBack={() => onBringBack(r)} onDelete={() => onDelete(r)} />
    </li>
  );
  const create = (
    <Button variant="accent" onClick={onNew} disabled={failed} data-new-review>
      <Plus data-icon="inline-start" aria-hidden />
      New review
    </Button>
  );
  return (
    <div className="flex size-full flex-col" data-home>
      <ScrollPane
        inset={6}
        data-home-scroll
        head={!empty && (
          <div className="px-6 pt-6 pb-3" data-home-head>
            <div className="mx-auto flex max-w-page items-center justify-between gap-4">
              <PageHeader heading="All reviews" />
              {create}
            </div>
          </div>
        )}
      >
        <div className="mx-auto flex min-h-full max-w-page flex-col pt-3 pb-6">
          {failed ? (
            <Empty align="start" tone="danger" className="flex-none pt-0" data-home-error>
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
            <Empty data-home-empty>
              <EmptyHeader data-home-head>
                <PageHeader heading="Start your first review" />
                <EmptyDescription>
                  {privateMode ? "Compare local branches or review a pull request from GitHub or Azure DevOps." :
                    "Choose a repository and two branches. An agent will guide you through the changes."}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="gap-3">
                {create}
                <p className="text-xs text-fg-muted">{privateMode
                  ? <>Or run <Code>/start-review</Code> in your coding agent.</>
                  : <>Or run <Code>/use-review</Code> in a T3 thread.</>}</p>
              </EmptyContent>
            </Empty>
          ) : reviews === null ? (
            <ul className="grid gap-1" aria-busy data-home-loading>
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex flex-col gap-1 px-2 py-3">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-4 w-1/2" />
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
                <section key={group.projectId} className="min-w-0 border-t border-border" aria-label={group.label} data-home-project={group.projectId}>
                  <ul className="grid divide-y divide-border">{group.reviews.map(row)}</ul>
                </section>
              ))}
              {settled.length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger className="group/fold mt-4 flex h-7 items-center gap-1 rounded-md pr-2 text-sm font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-home-settled>
                    <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]/fold:rotate-90" />
                    {privateMode ? "Archived" : "Settled"}
                    <Count className="pl-1">{settled.length}</Count>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pt-3">
                    <ul className="grid divide-y divide-border">{settled.map(row)}</ul>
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
