import { ChevronLeft, ChevronRight, LayoutDashboard, RefreshCw } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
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
import { Switch } from "@/components/ui/switch";
import { BlockedHint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { followedPath, rewritable, STATUS_LABEL } from "../core/machines";
import type { ItemId, ItemListing, ItemStatus, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { contentsGroups, type ContentsGroup } from "./contents";
import { FileTree } from "./FileTree";
import { DiveMark, firstDiveMark, StatusMark } from "./status";
import type { TreeFilter } from "./tree";

export type SidebarTab = "items" | "files";
const TREE_FILTERS: Record<TreeFilter, string> = { all: "All files", open: "Not yet approved", uncovered: "No item covers" };
const NO_READING_ORDER = "This review has no reading order yet";

/** What a shut group says of the threads inside it: one that couldn't start, else that one is open. */
const THREAD_STATUSES: readonly ItemStatus[] = ["failed", "thread"];
const groupThreads = (items: readonly ItemListing[]): ItemStatus | null => THREAD_STATUSES.find((s) => items.some((i) => i.status === s)) ?? null;

/**
 * The data attribute a group's row, or `part` of it, is found by. A chapter's keep the names they had, and a group of
 * the reading order has its own.
 */
const hook = (group: ContentsGroup, part = ""): Record<string, string | number> => ({ [`data-${group.kind === "chapter" ? "chapter" : "path-group"}${part}`]: group.n ?? "unplaced" });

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
 * The In order switch: on, the items list follows the review's reading order. A review with no reading order shows it
 * off and disabled whatever the user last chose, and says why in a hint that a keyboard and a screen reader reach too.
 */
function InOrderSwitch({ path, inOrder, onInOrder }: { path: ReviewView["path"]; inOrder: boolean; onInOrder: (inOrder: boolean) => void }) {
  const why = useId();
  const on = followedPath(path, inOrder) !== null;
  const control = (
    <label className={cn("flex shrink-0 items-center gap-1.5 text-sm select-none", on ? "text-fg" : "text-fg-muted")}>
      In order
      <Switch size="sm" checked={on} disabled={path === null} onCheckedChange={onInOrder} aria-describedby={path === null ? why : undefined} data-in-order />
    </label>
  );
  if (path !== null) return <span className="ml-auto flex shrink-0">{control}</span>;
  return (
    <>
      <BlockedHint label={NO_READING_ORDER} side="right" className="ml-auto flex shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" data-in-order-blocked>
        {control}
      </BlockedHint>
      <span id={why} className="sr-only">
        {NO_READING_ORDER}
      </span>
    </>
  );
}

/**
 * The sidebar for one open review: the way back, the overview, then its items in groups or its changed files as a
 * tree. The tabs, the In order switch and the file filters stay put above the list, which scrolls.
 *
 * The groups are an accordion. They are the review's chapters, or with In order on the groups of its reading order.
 * One is open at a time, the group of the item on the page, so every group and its count stay in sight and the open
 * one's items sit indented under it.
 */
export function ReviewPanel({
  review,
  failed,
  current,
  overview,
  tab,
  onTab,
  inOrder,
  onInOrder,
  treeFilter,
  onTreeFilter,
  file,
  onFile,
  onHome,
  onOverview,
  onItem,
  onUpdateAll,
}: {
  /** Null while the review loads. */
  review: ReviewView | null;
  failed: boolean;
  /** The item on the page. */
  current: ItemId | null;
  overview: boolean;
  tab: SidebarTab;
  onTab: (tab: SidebarTab) => void;
  /** The user's choice to read by the reading order, which a review with none ignores. */
  inOrder: boolean;
  onInOrder: (inOrder: boolean) => void;
  treeFilter: TreeFilter;
  onTreeFilter: (filter: TreeFilter) => void;
  /** The file whose diff the panel shows from the tree. */
  file: string | null;
  onFile: (path: string | null) => void;
  onHome: () => void;
  onOverview: () => void;
  onItem: (item: ItemId) => void;
  /** Starts a thread on each item whose words are behind the code. True when the server took it. */
  onUpdateAll: () => Promise<boolean>;
}) {
  const uncovered = useMemo(() => (review?.files ?? []).filter((f) => f.items.length === 0).length, [review]);
  const groups = useMemo(() => (review === null ? [] : contentsGroups(review, inOrder)), [review, inOrder]);
  const followed = followedPath(review?.path ?? null, inOrder) !== null;
  // The items Update all would start a thread on. A settled review takes no thread, and with git unread no item reads behind.
  const behind = review === null || review.review.settledAt !== null ? 0 : review.items.filter(rewritable).length;
  const [updating, setUpdating] = useState(false);
  const updateAll = () => {
    setUpdating(true);
    void onUpdateAll().finally(() => setUpdating(false));
  };
  const currentGroup = current === null ? null : (groups.find((group) => group.items.some((i) => i.id === current))?.key ?? null);

  // The one open group, or null with every group shut, as on the overview: there the list is the review's groups and
  // their counts and nothing else. Arriving at an item opens its group.
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (currentGroup !== null) setOpen(currentGroup);
  }, [currentGroup]);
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
          {behind > 0 && (
            <SidebarMenuItem>
              {/* Each thread rewrites one item's words, and nobody reads it: its commit closes it, and its agent settles its T3 thread. */}
              <SidebarMenuButton onClick={updateAll} disabled={updating} data-update-all>
                <RefreshCw aria-hidden className={cn(updating && "animate-spin")} />
                <span>Update all</span>
                <Count className="ml-auto text-xs">{behind}</Count>
                <span className="sr-only">{behind === 1 ? "item whose words are behind the code" : "items whose words are behind the code"}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          <SidebarMenuItem>
            <SidebarMenuButton isActive={overview} onClick={onOverview} data-overview>
              <LayoutDashboard aria-hidden />
              <span>Overview</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        {/* The tabs hug their labels on both tabs, so they stay where they are when the switch beside them comes and goes. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Segmented
            aria-label="Contents"
            itemData="sidebar-tab"
            fit="content"
            value={tab}
            onValueChange={onTab}
            options={[
              { value: "items", label: "Review items" },
              { value: "files", label: "Files" },
            ]}
          />
          {tab === "items" && review !== null && <InOrderSwitch path={review.path} inOrder={inOrder} onInOrder={onInOrder} />}
        </div>
        {tab === "files" && (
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
        onKeyDown={(e) => arrowFocus(e, "[data-item-row], [data-tree-file], [data-tree-dir], [data-chapter-label], [data-path-group-label]")}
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
                {review.review.settledAt !== null ? "This review is settled, so git isn't read for it and there is no file map." : "Git can't be read just now, so there is no file map. The overview says why."}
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
            <SidebarMenu {...(followed ? { "data-path-groups": "" } : { "data-chapters": "" })}>
              {groups.map((group) => {
                const all = group.items;
                if (all.length === 0) {
                  return (
                    <SidebarMenuItem key={group.key} {...hook(group)} data-ready="false">
                      <SidebarMenuButton tone="quiet" aria-disabled>
                        <span className="w-4 shrink-0 text-right tabular-nums">{group.n}</span>
                        <Truncate>{plainProse(group.title)}</Truncate>
                        <Count className="ml-auto text-xs">to come</Count>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                }
                const approved = all.filter((i) => i.approval.state === "approved").length;
                const threads = groupThreads(all);
                const diving = firstDiveMark(all.map((i) => i.dive));
                const expanded = open === group.key;
                return (
                  <Collapsible key={group.key} open={expanded} onOpenChange={(next) => setOpen(next ? group.key : null)} render={<SidebarMenuItem {...hook(group)} />}>
                    {/* The open group's row stays at the top while its items scroll under it, so the group the user is in is always named. */}
                    <div className={cn(expanded && "sticky top-0 z-sticky bg-app")} {...hook(group, "-head")}>
                      <SidebarMenuButton render={<CollapsibleTrigger />} {...hook(group, "-label")}>
                        <span className="w-4 shrink-0 text-right text-fg-muted tabular-nums">{group.n}</span>
                        <Truncate className="font-medium" data-group-title>
                          {plainProse(group.title)}
                        </Truncate>
                        <span className="ml-auto flex shrink-0 items-center gap-1.5">
                          {threads !== null && (
                            <>
                              <StatusMark status={threads} />
                              <span className="sr-only">{STATUS_LABEL[threads]}</span>
                            </>
                          )}
                          {diving !== null && <DiveMark mark={diving} />}
                          <Count className={cn("text-xs", approved === all.length && "text-success")}>{`${approved}/${all.length}`}</Count>
                        </span>
                        <ChevronRight aria-hidden className="text-fg-muted transition-transform group-data-[panel-open]/menu-button:rotate-90" />
                      </SidebarMenuButton>
                    </div>
                    <CollapsibleContent>
                      <SidebarMenuSub className="mr-0 pr-0" {...hook(group, "-items")}>
                        {all.map((item) => (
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
                              <span className="line-clamp-2 min-w-0 flex-1 text-pretty">{plainProse(item.title)}</span>
                              {item.dive !== null && <DiveMark mark={item.dive} className="mt-0.5" />}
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
      </SidebarContent>
    </>
  );
}
