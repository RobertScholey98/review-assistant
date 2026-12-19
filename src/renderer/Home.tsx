import { Archive, FolderGit2, ChevronRight, CircleCheck, CloudOff, GitCompareArrows, GitMerge, Plus, Search, Trash2, Undo2, X } from "lucide-react";
import { useMemo, useRef } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Code, Kbd } from "@/components/ui/kbd";
import { PageHeader } from "@/components/ui/page-header";
import { ScrollPane } from "@/components/ui/scroll-pane";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ReviewId, ReviewListing } from "../core/types";
import type { Target } from "./navigation/notifications";
import { plainLabel } from "./navigation/copy";
import { Meter, tallyCounts } from "./Meter";
import type { V1Archive, V1Review } from "../core/home";
import { matchingReviews } from "./navigation/reviewList";
import { arrowFocus } from "./arrowFocus";
import { StatusMark, TONE_TEXT } from "./status";
import { age, localTimestamp, useNow } from "./time";

/** The title opens the whole row. Nested actions sit above that target and keep their space on hover. */
function ReviewRow({
  review: r,
  privateRuntime,
  now,
  onOpen,
  onStatus,
  onSettle,
  onBringBack,
  onDelete,
}: {
  review: ReviewListing;
  privateRuntime: boolean;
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
  const activity = privateRuntime ? r.activity : undefined;
  const waiting = !settled && activity?.waiting;
  const title = plainLabel(r.title);
  const archive = privateRuntime ? "Archive" : "Settle";
  const timestamp = r.settledAt ?? r.activeAt;
  const timeLabel = settled ? privateRuntime ? "Archived" : "Settled" : "Updated";
  const counts = tallyCounts(t, "changed");
  return (
    <div
      className="relative flex min-w-0 items-center gap-4 rounded-lg p-4 text-sm text-fg-muted transition-colors hover:bg-hover"
      data-review-card={r.id}
      data-review-row={r.id}
      data-settled={settled || undefined}
    >
      {settled ? <Archive aria-hidden className="size-4 shrink-0" />
        : t.total > 0 && t.approved === t.total ? <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
        : <GitCompareArrows aria-hidden className="size-4 shrink-0" />}
      <div className="grid min-w-0 flex-1 gap-1">
        <button type="button" onClick={onOpen} className={cn("flex min-w-0 text-left text-base font-medium outline-none after:absolute after:inset-0 after:rounded-lg", !settled && "text-fg")} data-card-open>
          <span className="line-clamp-2 min-w-0 text-pretty wrap-anywhere">{title}</span>
        </button>
        <span className="flex min-w-0 items-center gap-1.5">
          <Truncate className="max-w-1/2 font-medium">{r.projectName}</Truncate>
          <span aria-hidden>·</span>
          <Truncate className="font-mono text-xs">{r.base + " ← " + r.tip}</Truncate>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden" data-card-foot>
          {!r.generating && counts.length > 1 && <span>{counts.slice(1).join(" · ")}</span>}
          {!settled && r.threads.failed > 0 && (
            <span className={cn("flex items-center gap-1 font-medium", TONE_TEXT.danger)} data-card-failed>
              <StatusMark status="failed" />
              {r.threads.failed} {privateRuntime ? "session" : "thread"}{r.threads.failed === 1 ? "" : "s"} couldn't start
            </span>
          )}
          {waiting ? (
            <button type="button" className="relative rounded-sm font-medium text-warning outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" data-card-sessions onClick={onStatus}>
              {waiting} {waiting === 1 ? "needs" : "need"} attention · Open Activity
            </button>
          ) : !settled && !r.generating && activity && activity.active > 0 && (
            <span data-card-sessions>{activity.active} {activity.active === 1 ? "session" : "sessions"} running</span>
          )}
          {!settled && !privateRuntime && r.threads.open > 0 && (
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
      <span className="grid w-meter max-w-1/3 shrink-0 justify-items-end gap-1.5 text-right text-xs tabular-nums">
        {r.generating ? (
          <span data-card-writing>
            {privateRuntime ? waiting ? "Waiting for input" : "Writing the review…" : "A thread was started to write it"}
          </span>
        ) : t.total === 0 ? "No items yet" : (
          <>
            <span>{counts[0]}</span>
            <Meter className="h-1 w-meter max-w-full" tally={t} />
          </>
        )}
      </span>
      <time dateTime={timestamp} aria-label={timeLabel + " " + localTimestamp(timestamp)} className="min-w-12 shrink-0 text-right text-xs tabular-nums" data-card-age>
        {age(timestamp, now)}
      </time>
      {!r.merged && (
        <span className="relative flex items-center gap-1 text-fg-muted">
          {settled ? (
            <>
              <Hint label={privateRuntime ? "Restore this review" : "Bring it back among the reviews. Its threads stay closed."} side="top" align="end">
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
            <Hint label={privateRuntime ? "Archive without finishing. Keep all decisions." : "Settle and close threads. Keep all approvals."} side="top" align="end">
              <Button variant="ghost" size="icon" onClick={onSettle} aria-label={archive + " " + title} data-settle={r.id}>
                {privateRuntime ? <Archive aria-hidden /> : <CircleCheck aria-hidden />}
              </Button>
            </Hint>
          )}
        </span>
      )}
    </div>
  );
}

/** One searchable list. Keep its filter and archive disclosure when a review opens. */
export function HomeOverview({
  query,
  onQuery,
  archiveOpen,
  legacy,
  onArchiveOpen,
  privateRuntime,
  reviews,
  error,
  onRetry,
  onReview,
  onNew,
  onProjects,
  onSettle,
  onBringBack,
  onDelete,
}: {
  query: string;
  onQuery: (value: string) => void;
  archiveOpen: boolean;
  legacy?: V1Archive & { settle: (id: ReviewId) => void; regenerate: (review: V1Review) => void };
  onArchiveOpen: (open: boolean) => void;
  privateRuntime: boolean;
  /** Null while the first list is loading. */
  reviews: readonly ReviewListing[] | null;
  error: string | null;
  onRetry: () => void;
  onReview: (id: ReviewId, target?: Target) => void;
  onNew: () => void;
  onProjects?: () => void;
  onSettle: (review: ReviewListing) => void;
  onBringBack: (review: ReviewListing) => void;
  onDelete: (review: ReviewListing) => void;
}) {
  const now = useNow();
  const search = useRef<HTMLInputElement>(null);
  const filtering = !!query.trim();
  const matches = useMemo(() => matchingReviews(reviews ?? [], query), [reviews, query]);
  const active = matches.filter(r => r.settledAt === null);
  const settled = matches.filter(r => r.settledAt !== null);
  const clear = () => {
    onQuery("");
    search.current?.focus();
  };
  const failed = reviews === null && error !== null;
  const empty = reviews !== null && reviews.length === 0 && !legacy?.reviews.length;
  const old = matchingReviews(legacy?.reviews ?? [], query);
  const pending = old.filter(r => !r.settledAt);
  const retired = old.filter(r => r.settledAt);
  const matchCount = matches.length + old.length;
  const archivedCount = settled.length + retired.length;
  const v1Rows = (rows: V1Review[]) => legacy && rows.length > 0 && (
    <ul className="mb-3 grid divide-y divide-border rounded-xl border border-border bg-card p-1">
      {rows.map(r => (
        <li key={r.id} data-v1-review={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
          <div className="mr-auto min-w-0 flex-1 basis-menu wrap-anywhere">
            <p className="text-sm font-medium">{r.title}</p>
            <p className="text-xs text-fg-muted">V1 · {r.projectName} · {r.tip} into {r.base}</p>
          </div>
          {!r.settledAt && <Button variant="ghost" onClick={() => legacy.settle(r.id)}>Settle</Button>}
          <Button variant="outline" onClick={() => legacy.regenerate(r)}>Regenerate</Button>
        </li>
      ))}
    </ul>
  );
  const row = (r: ReviewListing) => (
    <li key={r.id} className="grid min-w-0">
      <ReviewRow review={r} privateRuntime={privateRuntime} now={now} onOpen={() => onReview(r.id)} onStatus={() => onReview(r.id, { page: { kind: "overview" }, activity: true })} onSettle={() => onSettle(r)} onBringBack={() => onBringBack(r)} onDelete={() => onDelete(r)} />
    </li>
  );
  const projects = privateRuntime && onProjects && (
    <Button variant="outline" size="body" onClick={onProjects} data-projects-open>
      <FolderGit2 aria-hidden />Projects
    </Button>
  );
  const create = (
    <Button variant="accent" size="body" onClick={onNew} disabled={failed} data-home-row data-new-review>
      <Plus data-icon="inline-start" aria-hidden />
      New review
    </Button>
  );
  const archiveLabel = privateRuntime ? "Archived" : "Settled";
  const list = (rows: ReviewListing[]) => (
    <ul className="grid divide-y divide-border rounded-xl border border-border bg-card p-1">{rows.map(row)}</ul>
  );
  return (
    <div className="flex size-full flex-col" data-home onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === "Escape" && query) {
        event.preventDefault();
        clear();
      } else {
        arrowFocus(event, "[data-home-search], [data-card-open]");
      }
    }}>
      <ScrollPane
        inset={6}
        data-home-scroll
        head={!empty && (
          <div className="px-6 pt-10 pb-4" data-home-head>
            <div className="mx-auto flex max-w-page flex-wrap items-center gap-3">
              <div className="mr-auto"><PageHeader heading="Reviews" /></div>
              {reviews && (
                <div className="relative flex w-inspector max-w-full items-center">
                  <Search aria-hidden className="pointer-events-none absolute left-2 size-4 text-fg-muted" />
                  <Input
                    ref={search}
                    type="search"
                    data-home-search
                    aria-label="Search reviews by title, project or branch"
                    aria-keyshortcuts="/"
                    placeholder="Title, project or branch"
                    className="h-8 px-8 [&::-webkit-search-cancel-button]:hidden"
                    value={query}
                    onChange={event => onQuery(event.currentTarget.value)}
                    onKeyDown={event => {
                      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                      const first = active[0] ?? (filtering || archiveOpen ? settled[0] : undefined);
                      if (first) onReview(first.id);
                    }}
                  />
                  {query ? (
                    <span className="absolute right-1">
                      <Button variant="ghost" size="icon-xs" aria-label="Clear search" onClick={clear}><X aria-hidden /></Button>
                    </span>
                  ) : <span aria-hidden className="pointer-events-none absolute right-2 text-fg-muted"><Kbd>/</Kbd></span>}
                </div>
              )}
              {projects}
              {create}
            </div>
          </div>
        )}
      >
        <div className="mx-auto flex min-h-full max-w-page flex-col pt-1 pb-6">
          {legacy?.problem && <p role="alert" className="py-3 text-sm text-warning">{legacy.problem}</p>}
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
                  {privateRuntime ? "Compare local branches or review a pull request from GitHub or Azure DevOps." :
                    "Choose a repository and two branches. An agent will guide you through the changes."}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="gap-3">
                <div className="flex flex-wrap gap-2">{projects}{create}</div>
                <p className="text-xs text-fg-muted">{privateRuntime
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
              <span role="status" className="sr-only">{filtering && `${matchCount} matching review${matchCount === 1 ? "" : "s"}`}</span>
              {pending.length > 0 && (
                <p className="pb-2 text-sm text-fg-muted">V1 reviews are retired. Settle moves them to Archived. Regenerate lets you check the comparison before starting a new review.</p>
              )}
              {v1Rows(pending)}
              {active.length > 0 && list(active)}
              {filtering && !matchCount ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>No matching reviews</EmptyTitle>
                    <EmptyDescription>Try a review title, project or branch.</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent><Button onClick={clear}>Clear search</Button></EmptyContent>
                </Empty>
              ) : !active.length && !pending.length && !filtering && (
                <p className="py-3 text-sm text-fg-muted" data-all-settled>
                  {privateRuntime ? "All reviews are archived." : "Every review is settled."}
                </p>
              )}
              {archivedCount > 0 && (
                <Collapsible open={filtering || archiveOpen} onOpenChange={onArchiveOpen} data-settled-group>
                  {filtering ? (
                    <h2 className="mt-4 text-sm font-medium text-fg-muted">{archiveLabel}</h2>
                  ) : (
                    <CollapsibleTrigger className="group/fold mt-4 flex h-7 items-center gap-1 rounded-md pr-2 text-sm font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring" data-home-settled>
                      <ChevronRight aria-hidden className="size-4 transition-transform group-data-[panel-open]/fold:rotate-90" />
                      {archiveLabel}
                      <Count className="pl-1">{archivedCount}</Count>
                    </CollapsibleTrigger>
                  )}
                  <CollapsibleContent className="pt-3">
                    {v1Rows(retired)}
                    {settled.length > 0 && list(settled)}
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
