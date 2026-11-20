import { ChevronLeft, ChevronRight, LayoutDashboard } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "cn";
import { arrowFocus } from "./arrowFocus";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { Segmented } from "@/components/ui/segmented";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { Truncate } from "@/components/ui/truncate";
import { needsRob, STATUS_LABEL } from "../core/machines";
import type { ChapterN, ItemId, ItemListing, ItemStatus, ReviewView } from "../core/types";
import { FileTree } from "./FileTree";
import { StatusMark } from "./status";
import type { TreeFilter } from "./tree";

export type SidebarTab = "items" | "files";
export type ItemFilter = "all" | "needs" | "open" | "thread" | "changed" | "unruled";

/** In the order the chips read: everything, then what waits on Rob, then what is left, then the rest. */
const ITEM_FILTERS: Record<ItemFilter, string> = {
  all: "All",
  needs: "Needs you",
  open: "Not reviewed",
  thread: "In a thread",
  changed: "Changed",
  unruled: "Not ruled",
};

const TREE_FILTERS: Record<TreeFilter, string> = { all: "All files", open: "Not yet approved", uncovered: "No item covers" };

/** A thread that waits on Rob: one that asks, failed or was lost, or one whose agent has replied and is done. */
const waitsOnRob = (item: ItemListing): boolean => item.threads.some((t) => needsRob(t.phase) || t.phase === "replied");

/**
 * Whether an item passes a filter. `needs` is an item whose thread waits on Rob; `changed` is an approval gone stale,
 * or words the code has moved on from.
 */
export function passes(item: ItemListing, filter: ItemFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "needs":
      return waitsOnRob(item);
    case "open":
      return item.approval.state === "none" && item.threads.length === 0;
    case "thread":
      return item.threads.length > 0;
    case "changed":
      return item.approval.state === "stale" || item.freshness === "behind";
    case "unruled":
      return item.ruling !== "ruled" || item.partly;
  }
}

/** What a shut chapter says of the threads inside it: the one that most needs Rob, else one that is working. */
const THREAD_STATUSES: readonly ItemStatus[] = ["failed", "asking", "replied", "working"];
const chapterThreads = (items: readonly ItemListing[]): ItemStatus | null => THREAD_STATUSES.find((s) => items.some((i) => i.status === s)) ?? null;

/**
 * A row of chips, one pressed: the filters, shown whole so each count is in sight without opening anything. A chip
 * with nothing behind it is left out unless it is the one pressed, or `keep` names it.
 */
function FilterChips<T extends string>({
  label,
  labels,
  counts,
  keep,
  value,
  onChange,
}: {
  label: string;
  labels: Record<T, string>;
  /** A filter with no count shows none. */
  counts: Partial<Record<T, number>>;
  keep: readonly T[];
  value: T;
  onChange: (value: T) => void;
}) {
  const shown = (Object.keys(labels) as T[]).filter((f) => f === value || keep.includes(f) || (counts[f] ?? 1) > 0);
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1" data-filter-chips>
      {shown.map((f) => (
        <Button key={f} size="xs" aria-pressed={f === value} onClick={() => onChange(f)} data-filter-chip={f}>
          {labels[f]}
          {counts[f] !== undefined && <Count>{counts[f]}</Count>}
        </Button>
      ))}
    </div>
  );
}

/**
 * The sidebar for one open review: the way back, the overview, then its items by chapter or its changed files as a
 * tree. The tabs and the filters stay put above the list, which scrolls.
 *
 * The chapters are an accordion. One is open at a time, the chapter of the item on the page, so the whole review's
 * chapters and their counts stay in sight and the open one's items sit indented under it. A filter opens every chapter
 * that has a match, since what it leaves is short.
 */
export function ReviewPanel({
  review,
  failed,
  current,
  overview,
  tab,
  onTab,
  filter,
  onFilter,
  treeFilter,
  onTreeFilter,
  file,
  onFile,
  onHome,
  onOverview,
  onItem,
}: {
  /** Null while the review loads. */
  review: ReviewView | null;
  failed: boolean;
  /** The item on the page. */
  current: ItemId | null;
  overview: boolean;
  tab: SidebarTab;
  onTab: (tab: SidebarTab) => void;
  filter: ItemFilter;
  onFilter: (filter: ItemFilter) => void;
  treeFilter: TreeFilter;
  onTreeFilter: (filter: TreeFilter) => void;
  /** The file whose diff the panel shows from the tree. */
  file: string | null;
  onFile: (path: string | null) => void;
  onHome: () => void;
  onOverview: () => void;
  onItem: (item: ItemId) => void;
}) {
  const counts = useMemo(() => {
    const items = review?.items ?? [];
    return Object.fromEntries((Object.keys(ITEM_FILTERS) as ItemFilter[]).map((f) => [f, items.filter((i) => passes(i, f)).length])) as Record<ItemFilter, number>;
  }, [review]);
  const uncovered = useMemo(() => (review?.files ?? []).filter((f) => f.items.length === 0).length, [review]);
  const currentChapter = review?.items.find((i) => i.id === current)?.chapter ?? null;

  // The one open chapter, or null with every chapter shut, as on the overview: there the list is the review's
  // chapters and their counts and nothing else. Arriving at an item opens its chapter.
  const [open, setOpen] = useState<ChapterN | null>(null);
  useEffect(() => {
    if (currentChapter !== null) setOpen(currentChapter);
  }, [currentChapter]);
  // Under a filter every chapter with a match is open, less the ones Rob shut.
  const [shut, setShut] = useState<ReadonlySet<ChapterN>>(new Set());
  useEffect(() => setShut(new Set()), [filter]);
  const isOpen = (n: ChapterN) => (filter === "all" ? open === n : !shut.has(n));
  const toggle = (n: ChapterN, next: boolean) => {
    if (filter === "all") return setOpen(next ? n : null);
    setShut((s) => {
      const copy = new Set(s);
      if (next) copy.delete(n);
      else copy.add(n);
      return copy;
    });
  };

  // The row of the item on the page stays in sight as J, K and Next unreviewed move it.
  useEffect(() => {
    if (current === null || tab !== "items") return;
    const frame = requestAnimationFrame(() => document.querySelector(`[data-sidebar-panel="review"] [data-item-row="${current}"]`)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [current, tab, open]);

  return (
    <>
      <div className="grid shrink-0 gap-2 px-2 pb-2" data-review-panel-head>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tone="quiet" onClick={onHome} data-back>
              <ChevronLeft aria-hidden />
              <span>All reviews</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={overview} onClick={onOverview} data-overview>
              <LayoutDashboard aria-hidden />
              <span>Overview</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <Segmented
          aria-label="Contents"
          itemData="sidebar-tab"
          value={tab}
          onValueChange={onTab}
          options={[
            { value: "items", label: "Review items" },
            { value: "files", label: "Files" },
          ]}
        />
        {tab === "items" ? (
          <FilterChips label="Which items to show" labels={ITEM_FILTERS} counts={review === null ? {} : counts} keep={["all", "open"]} value={filter} onChange={onFilter} />
        ) : (
          <FilterChips
            label="Which files to show"
            labels={TREE_FILTERS}
            counts={review === null ? {} : { uncovered }}
            keep={["all", "open"]}
            value={treeFilter}
            onChange={onTreeFilter}
          />
        )}
      </div>
      <SidebarContent
        className="animate-in pb-8 duration-200 fade-in-0 slide-in-from-right-3"
        data-sidebar-panel="review"
        onKeyDown={(e) => arrowFocus(e, "[data-item-row], [data-tree-file], [data-tree-dir], [data-chapter-label]")}
      >
        {review === null && failed ? (
          <p className="px-4 py-3 text-sm/relaxed text-fg-muted">The review didn't load. Use Try again on the right.</p>
        ) : review === null ? (
          <SidebarGroup className="py-1" data-review-loading>
            <SidebarMenu>
              {(["w-3/4", "w-1/2", "w-2/3", "w-3/4", "w-1/2"] as const).map((w, row) => (
                <SidebarMenuItem key={row}>
                  <SidebarMenuSkeleton width={w} />
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ) : tab === "files" ? (
          <SidebarGroup className="py-1">
            {review.git.kind === "unavailable" ? (
              <p className="px-2 py-3 text-sm/relaxed text-fg-muted" data-tree-unavailable>
                Git can't be read just now, so there is no file map. The overview says why.
              </p>
            ) : (
              <FileTree review={review} filter={treeFilter} selected={file} onFile={onFile} onItem={onItem} />
            )}
          </SidebarGroup>
        ) : review.chapters.length === 0 ? (
          <p className="px-4 py-3 text-sm/relaxed text-fg-muted" data-no-chapters>
            No chapters yet. They appear here as the agent writes them.
          </p>
        ) : (
          <SidebarGroup className="py-1">
            <SidebarMenu data-chapters>
              {review.chapters.map((chapter) => {
                const all = review.items.filter((i) => i.chapter === chapter.n);
                const shown = all.filter((i) => passes(i, filter));
                if (filter !== "all" && shown.length === 0) return null;
                if (!chapter.ready) {
                  return (
                    <SidebarMenuItem key={chapter.n} data-chapter={chapter.n} data-ready="false">
                      <SidebarMenuButton tone="quiet" aria-disabled>
                        <span className="w-4 shrink-0 text-right tabular-nums">{chapter.n}</span>
                        <Truncate>{chapter.title}</Truncate>
                        <Count className="ml-auto text-xs">to come</Count>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                }
                const approved = all.filter((i) => i.approval.state === "approved").length;
                const threads = chapterThreads(all);
                const expanded = isOpen(chapter.n);
                return (
                  <Collapsible key={chapter.n} open={expanded} onOpenChange={(next) => toggle(chapter.n, next)} render={<SidebarMenuItem data-chapter={chapter.n} />}>
                    {/* The open chapter's row stays at the top while its items scroll under it, so the chapter Rob is in is always named. */}
                    <div className={cn(expanded && "sticky top-0 z-sticky bg-app")} data-chapter-head>
                      <SidebarMenuButton render={<CollapsibleTrigger />} data-chapter-label>
                        <span className="w-4 shrink-0 text-right text-fg-muted tabular-nums">{chapter.n}</span>
                        <Truncate className="font-medium">{chapter.title}</Truncate>
                        <span className="ml-auto flex shrink-0 items-center gap-1.5">
                          {threads !== null && (
                            <>
                              <StatusMark status={threads} />
                              <span className="sr-only">{STATUS_LABEL[threads]}</span>
                            </>
                          )}
                          <Count className={cn("text-xs", approved === all.length && "text-success")}>{filter === "all" ? `${approved}/${all.length}` : shown.length}</Count>
                        </span>
                        <ChevronRight aria-hidden className="text-fg-muted transition-transform group-data-[panel-open]/menu-button:rotate-90" />
                      </SidebarMenuButton>
                    </div>
                    <CollapsibleContent>
                      <SidebarMenuSub className="mr-0 pr-0" data-chapter-items={chapter.n}>
                        {shown.map((item) => (
                          <SidebarMenuSubItem key={item.id}>
                            <SidebarMenuSubButton
                              render={<button type="button" />}
                              size="tall"
                              isActive={item.id === current}
                              aria-current={item.id === current ? "true" : undefined}
                              className="w-full"
                              onClick={() => onItem(item.id)}
                              data-item-row={item.id}
                              data-status={item.status}
                            >
                              <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
                                <StatusMark status={item.status} />
                              </span>
                              <span className="line-clamp-2 min-w-0 flex-1 text-pretty">{item.title}</span>
                              <span className="sr-only">{STATUS_LABEL[item.status]}</span>
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        ))}
                      </SidebarMenuSub>
                    </CollapsibleContent>
                  </Collapsible>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        )}
        {review !== null && tab === "items" && filter !== "all" && counts[filter] === 0 && (
          <p className="px-4 py-3 text-sm/relaxed text-fg-muted" data-none-pass>
            No item is {filter === "needs" ? "waiting on you" : ITEM_FILTERS[filter].toLowerCase()}.
          </p>
        )}
      </SidebarContent>
    </>
  );
}
