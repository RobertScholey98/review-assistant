import { ArrowRight, Bookmark, Eye, StickyNote, ChevronRight, LayoutDashboard, ListOrdered, MessagesSquare, RefreshCw, TriangleAlert } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { arrowFocus } from "./arrowFocus";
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
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { followedPath, STATUS_LABEL } from "../core/machines";
import type { ItemId, ItemListing, ItemStatus, ReviewView } from "../core/types";
import { plainLabel } from "./navigation/copy";
import { changeVisits, nextVisit } from "./navigation/handback";
import { statusFacts, type Target } from "./navigation/notifications";
import { GuideTrack } from "./navigation/GuideTrack";
import { guideCautions, guideProgress, guideSelection } from "./navigation/progress";
import { guideReminder, outlineNames, repeatedTitles, revealGuideItem } from "./navigation/guideRows";
import { syncRow } from "./chainPage";
import { waitingCount, waitingItems, waitingWords } from "./commentsPage";
import { contentsGroups, type ContentsGroup } from "./contents";
import { itemApprovals } from "./Meter";
import { FileTree } from "./FileTree";
import { FilterChips } from "./FilterChips";
import { useBusy, useSay } from "./hooks";
import { useReading } from "./readingState";
import { DiveMark, firstDiveMark, ReplyMark, StatusMark } from "./status";
import type { ReviewMemory } from "./navigation/storage";
import type { TreeFilter } from "./tree";
import { fileProgress } from "./navigation/fileProgress";

export type SidebarTab = "items" | "files";
const TREE_FILTERS: Record<TreeFilter, string> = { all: "All files", open: "Unapproved", uncovered: "Evidence gaps" };
const NO_READING_ORDER = "This review has no reading order yet";

function titleFits(row: HTMLElement) {
  const title = row.querySelector<HTMLElement>("[data-item-row-title]");
  return !!title && title.scrollHeight <= title.clientHeight && title.scrollWidth <= title.clientWidth;
}

/** What a shut group says of the threads inside it: one that couldn't start, else that one is open. */
const THREAD_STATUSES: readonly ItemStatus[] = ["failed", "thread"];
const groupThreads = (items: readonly ItemListing[]): ItemStatus | null => THREAD_STATUSES.find((s) => items.some((i) => i.status === s)) ?? null;

/**
 * The data attribute a group's row, or `part` of it, is found by. A chapter's keep the names they had, and a group of
 * the reading order has its own.
 */
const hook = (group: ContentsGroup, part = ""): Record<string, string | number> => ({ [`data-${group.kind === "chapter" ? "chapter" : "path-group"}${part}`]: group.n ?? "unplaced" });

/**
 * The In order switch: on, the items list follows the review's reading order. A review with no reading order shows it
 * off and disabled whatever the user last chose, and says why in a hint that a keyboard and a screen reader reach too.
 */
function InOrderSwitch({ path, inOrder, onInOrder }: { path: ReviewView["path"]; inOrder: boolean; onInOrder: (inOrder: boolean) => void }) {
  const why = useId();
  const on = followedPath(path, inOrder) !== null;
  const help = on ? "Showing the writer’s reading order. Switch off to browse chapters." : "Follow the writer’s reading order instead of chapters.";
  const control = (
    <label className={cn("flex shrink-0 items-center gap-1.5 text-sm select-none", on ? "text-fg" : "text-fg-muted")}>
      <ListOrdered className="size-3.5" aria-hidden />In order
      <Switch size="sm" checked={on} disabled={path === null} onCheckedChange={onInOrder} aria-describedby={why} data-in-order />
    </label>
  );
  if (path !== null) return (
    <span className="ml-auto flex shrink-0">
      <Hint label={help} side="right">{control}</Hint>
      <span id={why} className="sr-only">{help}</span>
    </span>
  );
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
 * Sync, next to the list navigation: how many items are behind the code and changed files have no item, and one press that sends
 * the author a sync. It reads Syncing and is off while a sync is being sent or worked on, and is off while no checkout
 * has the tip out, and its hint says what the count is made of and what a press does, or why it is off. The window
 * starts no thread for it. A row that goes while it holds the focus hands it to Overview.
 */
function SyncRow({ review, onSync }: { review: ReviewView; onSync: () => Promise<boolean> }) {
  const why = useId();
  const [sending, run] = useBusy();
  const [say, live] = useSay("data-sync-live");
  const row = useRef<HTMLLIElement>(null);
  /** The row turns off once its sync is sent, so its wrapper takes the focus the button had. */
  const keep = useRef(false);
  useLayoutEffect(() => {
    if (!keep.current) return;
    keep.current = false;
    row.current?.querySelector<HTMLElement>("[data-sync-blocked]")?.focus();
  });
  const sync = syncRow({ settled: review.review.settledAt !== null, items: review.items.length, sync: review.sync, tip: review.review.tip, tipCheckout: review.tipCheckout });
  const shown = sync !== null;
  // React drops the focus with the element, so the row passes it on as it goes.
  const held = useRef(false);
  held.current = row.current?.contains(document.activeElement) ?? false;
  useLayoutEffect(() => {
    if (shown || !held.current) return;
    held.current = false;
    document.querySelector<HTMLElement>("[data-review-panel-head] [data-overview-entry]")?.focus();
  }, [shown]);
  if (sync === null) return null;
  const { behind, uncovered } = review.sync;
  const scope = behind
    ? behind === 1 ? "item behind the code" : "items behind the code"
    : uncovered === 1 ? "file without an item" : "files without an item";
  const off = sync.off !== null || sending;
  const press = () =>
    void run(async () => {
      if (!(await onSync())) return;
      say("A sync was sent to the author.");
      keep.current = true;
    });
  const button = (
    <SidebarMenuButton disabled={off} aria-describedby={why} onClick={off ? undefined : press} data-sync={sync.off ?? "ready"}>
      <RefreshCw aria-hidden className={cn(sync.off === "working" && "animate-spin motion-reduce:animate-none")} />
      <span><span data-sync-label>{sync.label}</span><span aria-hidden> review</span></span>
      {sync.count > 0 && (
        <span className="ml-auto text-xs text-fg-muted" data-sync-scope>
          <Count data-sync-count className={behind && uncovered ? "sr-only" : undefined}>{sync.count}</Count>
          <span aria-hidden>{behind && uncovered
            ? `${behind} ${behind === 1 ? "item" : "items"} behind · ${uncovered} ${uncovered === 1 ? "file" : "files"} without an item`
            : " " + scope}</span>
        </span>
      )}
    </SidebarMenuButton>
  );
  return (
    <SidebarMenuItem ref={row}>
      {off ? (
        <BlockedHint label={sync.hint} side="right" className="flex w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" data-sync-blocked>
          {button}
        </BlockedHint>
      ) : (
        <Hint label={sync.hint} side="right">
          {button}
        </Hint>
      )}
      <span id={why} className="sr-only" data-sync-hint>
        {sync.hint}
      </span>
      {live}
    </SidebarMenuItem>
  );
}

/**
 * The row that opens the Comments page, after the review's groups. While replies wait on the user it counts them, and
 * a screen reader hears the count in words alone.
 */
function CommentsRow({ review, active, onComments }: { review: ReviewView; active: boolean; onComments: () => void }) {
  const waiting = waitingCount(review);
  const words = waitingWords(waiting);
  const button = (
    <SidebarMenuButton isActive={active} aria-current={active ? "page" : undefined} onClick={onComments} data-comments-entry>
      <MessagesSquare aria-hidden />
      <span>{review.privateRuntime ? "Messages" : "Comments"}</span>
      {waiting > 0 && (
        <>
          <span aria-hidden className="ml-auto">
            <Count className="text-xs" data-comments-waiting>
              {waiting}
            </Count>
          </span>
          <span className="sr-only">{words}</span>
        </>
      )}
    </SidebarMenuButton>
  );
  return (
    <SidebarGroup className="bottom-0 z-sticky shrink-0 bg-app py-1" data-comments-group>
      <SidebarMenu>
        <SidebarMenuItem>
          {waiting > 0 ? (
            <Hint label={words} side="right">
              {button}
            </Hint>
          ) : (
            button
          )}
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}

/**
 * Overview and the active item's evidence sit above review-wide navigation.
 * A group with one item opens directly in the private workspace. Larger groups
 * share an accordion, with the active item's group revealed on navigation.
 */
export function ReviewPanel({
  memory,
  review,
  failed,
  current,
  context,
  checkpoint = false,
  overview,
  comments,
  tab,
  onTab,
  inOrder,
  onInOrder,
  treeFilter,
  onTreeFilter,
  file,
  onFile,
  onOverview,
  onComments,
  onRevisit,
  onProgress,
  onChangeVisit,
  onItem,
  onSync,
}: {
  memory: ReviewMemory;
  /** Null while the review loads. */
  review: ReviewView | null;
  failed: boolean;
  /** At a checkpoint this item locates the chapter, but is no longer the selection. */
  current: ItemId | null;
  context: ReactNode;
  checkpoint?: boolean;
  overview: boolean;
  /** True while the Comments page is on the page. */
  comments: boolean;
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
  onOverview: () => void;
  onComments: () => void;
  onRevisit: () => void;
  onProgress: () => void;
  onChangeVisit?: (target: Target) => void;
  onItem: (item: ItemId) => void;
  /** Sends the author a sync. True when the server took it. */
  onSync: () => Promise<boolean>;
}) {
  const { parked, read, notes, noteSources, reminders, ready, decisions } = useReading();
  const files = useMemo(() => tab === "files" && review?.git.kind === "ok"
    ? fileProgress(review, decisions, treeFilter) : null, [tab, review, decisions, treeFilter]);
  const groups = useMemo(() => (review === null ? [] : contentsGroups(review, inOrder)), [review, inOrder]);
  const names = useMemo(() => review?.privateRuntime ? outlineNames(review, groups) : [], [review, groups]);
  const order = useMemo(() => groups.flatMap(group => group.items), [groups]);
  const changes = useMemo(() => review?.privateRuntime ? changeVisits(statusFacts(review), order) : [], [review, order]);
  const [visited, setVisited] = useState<string>();
  const { currentGroup, activeItem, checkpointLabel } = guideSelection(groups, current, checkpoint);
  const next = nextVisit(changes, order, current, visited);
  const progress = useMemo(() => guideProgress(order, read, parked, activeItem), [order, read, parked, activeItem]);
  const cautions = useMemo(() => guideCautions(order, review?.guide?.attentionItems), [order, review?.guide?.attentionItems]);
  const noteCount = ready ? order.reduce((n, item) => n + (notes.has(item.id) ? noteSources.get(item.id)?.length || 1 : 0), 0) : 0;
  const followed = followedPath(review?.path ?? null, inOrder) !== null;
  const position = progress.position ? `Item ${progress.position} of ${progress.total}` : `${progress.total} ${progress.total === 1 ? "item" : "items"}`;
  const unread = new Set((review?.chats ?? []).flatMap(thread => {
    const answer = thread.turns.at(-1);
    return answer?.answer && memory.fields["chatSeen/" + JSON.stringify(thread.item)] !== answer.key ? [thread.item] : [];
  }));
  const replies = useMemo(() => (review === null ? new Set<ItemId>() : waitingItems(review)), [review]);

  // The one open group, or null with every group shut, as on the overview: there the list is the review's groups and
  // their counts and nothing else. Arriving at an item opens its group.
  const [open, setOpen] = useState<string | null>(() => typeof memory.fields.chapter === "string" ? memory.fields.chapter : null);
  const previous = useRef(memory.fields.chapterItem);
  useLayoutEffect(() => {
    if (!review) return;
    if (currentGroup && (activeItem && previous.current !== activeItem || open && !groups.some((g) => g.key === open))) {
      setOpen(currentGroup);
      memory.patch({ chapter: currentGroup, chapterItem: current });
    } else memory.patch({ chapter: open, chapterItem: current });
    previous.current = activeItem;
  }, [review, currentGroup, current, activeItem, open, groups, memory]);
  // A checkpoint belongs to the group, even when the last item remains the
  // route anchor. Position the actual group start, not its sticky copy.
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const group = panel?.querySelector("[data-current-group]")?.closest("[data-chapter], [data-path-group]");
    if (checkpoint && tab === "items" && panel && group) {
      panel.scrollTop += group.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    }
  }, [checkpoint, currentGroup, tab]);

  useLayoutEffect(() => {
    if (!activeItem || open !== currentGroup || tab !== "items") return;
    const panel = panelRef.current;
    const head = panel?.querySelector<HTMLElement>("[data-current-group]");
    if (!panel || !head) return;
    const row = panel.querySelector<HTMLElement>("[data-item-row][aria-current]");
    if (!row) return;
    const sizes = new ResizeObserver(() => {
      if (head.contains(row)) {
        const top = row.getBoundingClientRect().top - panel.getBoundingClientRect().top;
        const bottom = top + row.offsetHeight + parseFloat(getComputedStyle(panel).scrollPaddingBottom) - panel.clientHeight;
        if (top < 0 || bottom > 0) panel.scrollTop += top < 0 ? top : bottom;
      } else revealGuideItem(panel, head, row);
    });
    sizes.observe(panel);
    sizes.observe(head);
    sizes.observe(row);
    // Deliberate browsing takes over until the next navigation. A change
    // in scrollTop alone can also come from a resize clamping the range.
    const stop = () => sizes.disconnect();
    panel.addEventListener("wheel", stop, { passive: true });
    panel.addEventListener("pointerdown", stop);
    panel.addEventListener("keydown", stop);
    return () => {
      stop();
      panel.removeEventListener("wheel", stop);
      panel.removeEventListener("pointerdown", stop);
      panel.removeEventListener("keydown", stop);
    };
  }, [activeItem, currentGroup, tab, open]);

  const marksFor = (item: ItemListing) => (
    <span data-item-marks className="ml-auto flex shrink-0 items-center gap-1.5 text-fg-muted empty:hidden">
      {parked.has(item.id) && <Bookmark aria-label="Parked" className="size-3.5" />}
      {notes.has(item.id) && <StickyNote aria-label="Private note" className="size-3.5" />}
      {item.dive !== null && <DiveMark mark={item.dive} />}
      {replies.has(item.id) && <ReplyMark />}
      {unread.has(item.id) && <span className="size-1.5 rounded-full bg-accent" aria-label="New chat reply" />}
    </span>
  );

  return (
    <>
      <div className="grid shrink-0 gap-2 px-2 pb-2" data-review-panel-head>
        <SidebarMenu>
          <SidebarMenuItem>
            {/* The legacy window also identifies the navigation button by the page marker. */}
            <SidebarMenuButton
              isActive={overview}
              aria-current={overview ? "page" : undefined}
              onClick={onOverview}
              data-overview-entry
              data-overview={review && !review.privateRuntime ? true : undefined}
            >
              <LayoutDashboard aria-hidden />
              <span>Overview</span>
              {unread.has(null) && <span className="size-1.5 rounded-full bg-accent" aria-label="New chat reply" />}
            </SidebarMenuButton>
          </SidebarMenuItem>
          {review !== null && <SyncRow review={review} onSync={onSync} />}
        </SidebarMenu>
        {context}
        <div className="flex min-w-0 items-center gap-2" data-guide-tabs>
          <Segmented
            aria-label="Contents"
            itemData="sidebar-tab"
            fit="content"
            value={tab}
            onValueChange={onTab}
            options={[
              { value: "items", label: "Items" },
              { value: "files", label: "Files" },
            ]}
          />
          {tab === "items" && review !== null && (
            <InOrderSwitch path={review.path} inOrder={inOrder} onInOrder={onInOrder} />
          )}
        </div>
        {files && (
          <FilterChips
            label="Which files to show"
            quiet
            labels={TREE_FILTERS}
            counts={files.counts}
            keep={["all", "open"]}
            value={treeFilter}
            onChange={onTreeFilter}
          />
        )}
      </div>
      <SidebarContent
        ref={panelRef}
        className="motion-safe:animate-in motion-safe:duration-150 motion-safe:fade-in-0 motion-safe:slide-in-from-right-3"
        data-sidebar-panel="review"
        onFocus={(e) => {
          const row = e.target;
          if (!row.matches("[data-item-row]:focus-visible")) return;
          const head = row.closest("[data-chapter], [data-path-group]")?.querySelector("[data-chapter-head], [data-path-group-head]");
          if (head && !head.contains(row)) revealGuideItem(e.currentTarget, head, row);
        }}
        onKeyDown={(e) => arrowFocus(e, "[data-item-row], [data-tree-file], [data-file-item], [data-tree-dir], [data-chapter-label], [data-path-group-label], [data-comments-entry]")}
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
              files && <FileTree progress={files} filter={treeFilter} selected={file} onFile={onFile} onItem={onItem} />
            )}
          </SidebarGroup>
        ) : review.chapters.length === 0 ? (
          <>
            <p className="px-4 py-3 text-sm/relaxed text-fg-muted" data-no-chapters>
              No chapters yet. They appear here as the agent writes them.
            </p>
            <CommentsRow review={review} active={comments} onComments={onComments} />
          </>
        ) : (
          <>
            <SidebarGroup className="py-1">
              <SidebarMenu {...(followed ? { "data-path-groups": "" } : { "data-chapters": "" })}>
                {groups.map((group, index) => {
                  const name = plainLabel(names[index] ?? group.title);
                  const all = group.items;
                  if (all.length === 0) {
                    return (
                      <SidebarMenuItem key={group.key} {...hook(group)} data-ready="false">
                        <SidebarMenuButton tone="quiet" aria-disabled>
                          <span className="w-4 shrink-0 text-right tabular-nums">{group.n}</span>
                          <Truncate>{plainLabel(group.title)}</Truncate>
                          <Count className="ml-auto text-xs">to come</Count>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  }
                  const approved = all.filter((i) => i.approval.state === "approved").length;
                  const flags = all.flatMap(item => cautions.get(item.id) ?? []);
                  const flagged = flags.length;
                  const flag = flagged > 1 ? `${flagged} flagged` : flags[0] === "Open question" ? "Question" :
                    flags[0] === "Worth checking" ? "Flagged" : flags[0];
                  const threads = groupThreads(all);
                  const diving = firstDiveMark(all.map((i) => i.dive));
                  const replied = all.some((i) => replies.has(i.id));
                  const expanded = open === group.key;
                  const short = expanded ? repeatedTitles(group) : null;
                  const atCheckpoint = checkpoint && currentGroup === group.key;
                  const direct = review.privateRuntime && all.length === 1 ? all[0] : null;
                  if (direct) {
                    const title = plainLabel(direct.title);
                    const details = [name !== title && title, STATUS_LABEL[direct.status], flag, parked.has(direct.id) && "Parked"].filter(Boolean);
                    return (
                      <SidebarMenuItem key={group.key} {...hook(group)}>
                        <div data-current-group={currentGroup === group.key || undefined} {...hook(group, "-head")}>
                          <Hint side="right" label={<span data-scope-hint>{name}<span className="block">{details.join(" · ")}</span></span>}>
                            <SidebarMenuButton {...hook(group, "-label")} data-item-row={direct.id} data-status={direct.status}
                              isActive={atCheckpoint || direct.id === activeItem} aria-current={direct.id === activeItem ? "true" : undefined}
                              onClick={() => onItem(direct.id)}>
                              <span className="shrink-0 text-right text-xs text-fg-muted tabular-nums" data-group-number>{group.n}</span>
                              <span data-group-title data-item-row-title className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{name}</span>
                              {flag && <TriangleAlert className="text-warning" data-row-caution aria-label={flag} />}
                              {direct.status !== "none" && <StatusMark status={direct.status} />}
                              {marksFor(direct)}
                              <span className="sr-only">{atCheckpoint && "Reading checkpoint · "}{details.join(" · ")}</span>
                            </SidebarMenuButton>
                          </Hint>
                        </div>
                      </SidebarMenuItem>
                    );
                  }
                  return (
                    <Collapsible key={group.key} open={expanded} onOpenChange={(next) => setOpen(next ? group.key : null)} render={<SidebarMenuItem {...hook(group)} />}>
                      {/* The open group's row stays at the top while its items scroll under it, so the group the user is in is always named. */}
                      <div data-current-group={currentGroup === group.key || undefined} className={cn(expanded && "sticky top-0 z-sticky bg-app")} {...hook(group, "-head")}>
                        <Hint side="right" label={<span data-scope-hint>{name}{name !== plainLabel(group.title) && " · " + plainLabel(group.title)} · {approved} of {all.length} approved{flagged > 0 && " · " + flagged + " worth checking"}</span>}>
                          <SidebarMenuButton render={<CollapsibleTrigger />} isActive={atCheckpoint || (!!review.privateRuntime && !expanded && currentGroup === group.key)}
                            aria-current={atCheckpoint ? "page" : undefined} {...hook(group, "-label")}>
                            {atCheckpoint && <span className="sr-only">Reading checkpoint</span>}
                            <span className="min-w-4 shrink-0 text-right text-xs text-fg-muted tabular-nums" data-group-number>{group.n}</span>
                            <span className="grid min-w-0 flex-1 gap-0.5">
                              <span className="flex min-w-0 items-start gap-2">
                                <span className="line-clamp-2 min-w-0 flex-1 font-medium wrap-anywhere" data-group-title>
                                  {name}
                                </span>
                                {review.privateRuntime && !expanded && <>
                                  {flag && <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" data-group-cautions={flagged} aria-label={flag} />}
                                  {threads && <StatusMark status={threads} />}
                                  {diving && <DiveMark mark={diving} />}
                                  {replied && <ReplyMark />}
                                  {all.some(item => unread.has(item.id)) && <span className="size-1.5 self-center rounded-full bg-accent" aria-label="New chat reply" />}
                                </>}
                                <span aria-hidden data-group-count>
                                  <Count className={cn("text-xs", approved === all.length && "text-success")}>{review.privateRuntime ? all.length : `${approved}/${all.length}`}</Count>
                                </span>
                                <span className="sr-only">{approved} of {all.length} approved</span>
                              </span>
                              {!review.privateRuntime && (flagged > 0 || threads !== null || diving !== null || replied) && (
                                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                  {flagged > 0 && (
                                    <span className="flex min-w-0 items-center gap-1 text-xs text-warning wrap-anywhere" data-group-cautions={flagged}>
                                      <TriangleAlert aria-hidden />
                                      <span aria-hidden>{flag}</span>
                                      <span className="sr-only">{flagged} worth checking{flagged === 1 && flags[0] !== "Worth checking" && " · " + flags[0]}</span>
                                    </span>
                                  )}
                                  <span className="ml-auto flex shrink-0 items-center gap-1.5 empty:hidden">
                                    {threads !== null && (
                                      <>
                                        <StatusMark status={threads} />
                                        <span className="sr-only">{STATUS_LABEL[threads]}</span>
                                      </>
                                    )}
                                    {diving !== null && <DiveMark mark={diving} />}
                                    {replied && <ReplyMark />}
                                  </span>
                                </span>
                              )}
                            </span>
                            <ChevronRight aria-hidden className="text-fg-muted transition-transform group-data-[panel-open]/menu-button:rotate-90" />
                          </SidebarMenuButton>
                        </Hint>
                      </div>
                      <CollapsibleContent>
                        <SidebarMenuSub className="mr-0 pr-0" {...hook(group, "-items")}>
                          {all.map((item) => {
                            const title = plainLabel(item.title);
                            const caution = cautions.get(item.id);
                            const identity = !caution && short?.get(item.id);
                            const reminder = parked.has(item.id) && reminders.get(item.id);
                            const marks = marksFor(item);
                            const details = [
                              item.status !== "none" && item.status !== "stale" && item.status !== "behind" && STATUS_LABEL[item.status],
                              parked.has(item.id) && "Parked",
                              replies.has(item.id) && "Reply waiting",
                              unread.has(item.id) && "New chat reply",
                              caution ?? (item.status === "behind" && STATUS_LABEL.behind),
                            ].filter(Boolean);
                            const seen = ready && (read.has(item.id) ? "Seen" : "Unseen");
                            const state = [seen, ...details].filter(Boolean).join(" · ");
                            return (
                              <SidebarMenuSubItem key={item.id}>
                                <Hint label={<span data-scope-hint>{title}{state && <span className="block font-medium">{state}</span>}</span>} side="right"
                                  hoverOnly={!identity && !details.length && titleFits}>
                                  <SidebarMenuSubButton
                                    render={<button type="button" />}
                                    size="tall"
                                    isActive={item.id === activeItem}
                                    aria-current={item.id === activeItem ? "true" : undefined}
                                    className="w-full focus-visible:ring-inset"
                                    onClick={() => onItem(item.id)}
                                    data-item-row={item.id}
                                    data-status={item.status}
                                  >
                                    <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
                                      {item.status === "none" && read.has(item.id)
                                        ? <Eye aria-label="Seen" className="size-3.5 text-fg-muted" />
                                        : <StatusMark status={item.status} />}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span data-item-row-title className="line-clamp-2 text-pretty wrap-anywhere tabular-nums">
                                        {identity && title.startsWith(identity)
                                          ? <>{identity}<span data-repeat-tail>{title.slice(identity.length)}</span></>
                                          : title}
                                      </span>
                                      {(caution || reminder) && (
                                        <span className="mt-0.5 flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5 text-xs">
                                          <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                                            {caution && (
                                              <span className="flex items-center gap-1 font-medium text-warning" data-row-caution>
                                                <TriangleAlert aria-hidden className="size-3 shrink-0" />
                                                {caution === "Worth checking" && review.guide?.attentionItems?.includes(item.id) ? "Flagged by writer" : caution}
                                              </span>
                                            )}
                                            {reminder && <span data-row-reminder className="text-fg-muted">{guideReminder(reminder, review)}</span>}
                                          </span>
                                          {marks}
                                        </span>
                                      )}
                                    </span>
                                    {!caution && !reminder && marks}
                                    <span className="sr-only">{STATUS_LABEL[item.status]}</span>
                                  </SidebarMenuSubButton>
                                </Hint>
                              </SidebarMenuSubItem>
                            );
                          })}
                        </SidebarMenuSub>
                      </CollapsibleContent>
                    </Collapsible>
                  );
                })}
              </SidebarMenu>
            </SidebarGroup>
            <CommentsRow review={review} active={comments} onComments={onComments} />
          </>
        )}
      </SidebarContent>
      {review && progress.total > 0 && (
        <div className="grid min-w-0 shrink-0 gap-1 px-3 py-1 text-xs tabular-nums" data-guide-progress>
          {next && onChangeVisit && <Hint label={<span data-scope-hint>{next.title}</span>} side="right">
            <button type="button" className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md py-1 font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              data-next-change onClick={() => { setVisited(next.key); onChangeVisit(next.target); }}>
              {changes.every(change => change.target.chain) ? "Review fixes" : "Revisit changes"} <Count>{changes.length}</Count><ArrowRight aria-hidden className="ml-auto size-3.5" />
            </button>
          </Hint>}
          <GuideTrack groups={groups} progress={progress} position={checkpointLabel ?? position}
            summary={itemApprovals(review.tally)} onProgress={review.privateRuntime ? onProgress : undefined}
            ready={ready} onItem={onItem} />
          <div className="flex min-w-0 flex-wrap items-center gap-y-1 text-fg-muted empty:hidden">
            {ready && (progress.parked > 0 || noteCount > 0) && (
              <button type="button" data-guide-revisit className="ml-auto flex flex-wrap items-center gap-x-1 rounded-sm hover:text-fg hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                onClick={onRevisit} aria-haspopup="dialog">
                {progress.parked > 0 && <span>{progress.parked} parked</span>}
                {progress.parked > 0 && noteCount > 0 && <span aria-hidden>·</span>}
                {noteCount > 0 && <span>{noteCount} {noteCount === 1 ? "note" : "notes"}</span>}
                <ChevronRight aria-hidden className="size-3" />
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
