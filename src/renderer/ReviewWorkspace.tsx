import { CloudOff, FileX } from "lucide-react";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { WritingPanel } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollPane } from "@/components/ui/scroll-pane";
import { SidebarInset, useSidebar } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { nextUnreviewed, walkOrder } from "../core/machines";
import { applyPrefs, type UiPrefs, type UiPrefsPatch } from "../core/prefs";
import { FOLD_SECTIONS, type ChainN, type FoldId, type ItemId, type ItemView, type ReviewId, type ReviewSummary, type ReviewView, type UserAction } from "../core/types";
import { plainProse } from "../core/voice";
import type { Api } from "./api";
import type { PageShift } from "./chainPage";
import { commentOnWhole } from "./Chains";
import { CommentsPage } from "./Comments";
import type { MessageFilter } from "./commentsPage";
import { DecisionCheck, useDecisionCheck } from "./DecisionCheck";
import { approvalLabel } from "./document/coverage";
import type { DiveHandle } from "./Dives";
import { clampWidth, usePaneWidth, type PaneLimits } from "./hooks/use-pane-width";
import { ItemPage } from "./ItemPage";
import type { NeedsHandle } from "./NeedsYou";
import { watchComposer } from "./navigation/drafts";
import { CatchUp } from "./navigation/Controls";
import type { Target } from "./navigation/notifications";
import type { Target as ActivityTarget } from "./progress/model";
import { ReadingSelection, revealEntry, useAnswerPosition, useFilePositions, useReadingPosition, useWritingOrigin } from "./navigation/positions";
import "./workspace.css";
import { reconcile, reviewPrefs, visit, type Route } from "./navigation/state";
import type { ReviewMemory } from "./navigation/storage";
import { useCatchUp, type Notifications } from "./navigation/useNotifications";
import { approvalDetail, failedTitle, type Notice } from "./notice";
import { WriterSettings } from "./planning/WriterSettings";
import { Overview } from "./Overview";
import { ReadingContext, useReviewReading } from "./readingState";
import { ChapterCheckpoint, ChapterLayout } from "./chapter/Chapter";
import { defaultViewerWidth, guideOffset } from "./chapter/reading";
import { activeArticle, canApprove, useChapter, useItemWindow } from "./chapter/useChapter";
import { contentsGroups } from "./contents";
import { ReviewStatus } from "./ReviewStatus";
import { ReviewPanel, type SidebarTab } from "./ReviewSidebar";
import { RoundsControls } from "./Rounds";
import type { Act } from "./Threads";
import { useNow } from "./time";
import { ReviewBar, TopBar } from "./TopBar";
import { RouteLink } from "./verification/RouteLink";
import { ResumeLearning } from "./learning/Learning";
import { WindowControls } from "./navigation/Controls";
import { LearnIntegration } from "./learning/integration";
import { Verify, VerifyTrigger, type RunTab } from "./verification/Verify";
import type { TreeFilter } from "./tree";
import { VerdictBar, VerdictBarSkeleton } from "./VerdictBar";
import { sourceLink } from "./sourceLink";
import { useNotePassage } from "./feedback/notePassage";
import { stepViewer, Viewer, type ViewerState } from "./Viewer";
import { availableTabs, closeTab, followItem, itemDiffs, NO_TABS, openTab, replaceTab, shownTab, type ViewerTabs } from "./viewerTabs";

/** How often the open review asks git for news, besides on window focus. */
const CHECK_MS = 15_000;
const VIEWER: PaneLimits = { fallback: 640, min: 360, max: 1600 };
/** The least the page keeps beside the panel, so an item is still readable with a diff open. */
const PAGE_MIN = 400;

type Display = { item: ItemView | null; view: ReviewView | null; ready: boolean };

/** An annotation can refer to a different item from the reading pane.
 * Neither surface may borrow a newer token from the listing. */
function canDecide(display: Display | null, source: "document" | "annotation", id: ItemId, expected?: string) {
  if (!expected || !display?.view || display.view.review.settledAt !== null) return false;
  return source === "document"
    ? display.ready && display.item?.id === id && display.item.decisionToken === expected
    : approvalLabel(display.view, { id, decisionToken: expected }).kind !== "unknown";
}

/** A page of the review. The Comments page keeps the chain it last opened, whose row takes the focus when Back returns to it. */
export type Page = { readonly kind: "overview" } | { readonly kind: "item"; readonly item: ItemId; readonly checkpoint?: true } | { readonly kind: "comments"; readonly filter: MessageFilter; readonly at?: ChainN };

/** Whether a mouse's back button was pressed, which goes Back as Alt+Left does. */
const BACK_BUTTON = 3;

/** Whether a dialog, a select or a popover is open over the page, which keeps the window's keys. */
const layerOpen = (): boolean => document.querySelector(":popover-open, [data-sheet-context], [data-slot='dialog-content'], [data-slot='select-content'], [data-slot='popover-content']") !== null;

/** Whether the user is typing in `target`. */
const typing = (target: EventTarget | null): boolean => target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']") !== null;

/** Whether a key press belongs to something the user is typing in or a layer over the page, which keep their own keys. */
function busyElsewhere(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  return typing(target) || el?.closest("[data-dive-chat], [data-chain-box], [data-chain-card]") != null || layerOpen();
}

/**
 * Whether Back is the page's to take. A text box keeps Alt+Left, which moves by a word there on a Mac, and a layer over
 * the page keeps both. A chain's card doesn't.
 */
const backHeld = (target: EventTarget | null): boolean => typing(target) || layerOpen();

/**
 * The classes and style that put the page, and the verdict bar's column under it, where the margin needs them. A move
 * is a translate, so nothing reflows, and every place measured inside the page moves with it.
 */
const movedBy = ({ px, glide }: PageShift): Pick<ComponentProps<"div">, "className" | "style"> => ({
  className: glide ? "transition-transform duration-150 ease-out motion-reduce:transition-none" : undefined,
  style: px === 0 ? undefined : { translate: `-${px}px 0` },
});

/** Reveal the inspector behind the moving page at its final width. Keep
 * the verdict and panel controls in place throughout. */
function revealSplit(layout: HTMLElement, pane: HTMLElement, left: number) {
  if (!pane.parentElement || !pane.firstElementChild || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const source = layout.querySelector("[data-viewer]");
  const controls = source?.querySelector("[data-file-navigation]");
  if (!source || !controls) return;
  const delta = Math.min(left - pane.firstElementChild.getBoundingClientRect().left,
    source.clientWidth - controls.clientWidth - 32);
  if (delta <= 0) return;
  const timing = { duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };
  const animations = [
    pane.parentElement.animate([{ translate: `${delta}px` }, { translate: "0px" }], timing),
    source.animate([{ clipPath: `inset(0 0 0 ${delta}px)` }, { clipPath: "inset(0)" }], timing),
  ];
  // Bring in the file as the leading gutter clears the page. A click
  // during the reveal must never land on an invisible code decision.
  for (const part of source.querySelectorAll("[data-viewer-title] > :not([data-file-navigation]), [data-file-layouts], [data-viewer-body]")) {
    animations.push(part.animate([{ opacity: 0, pointerEvents: "none" }, { opacity: 1, pointerEvents: "auto" }],
      { delay: 90, duration: 70, fill: "backwards" }));
  }
  return () => animations.forEach(animation => animation.cancel());
}

function PageSkeleton() {
  return (
    <div className="mx-auto grid w-full max-w-page gap-4 px-6 pt-6" aria-busy data-page-loading>
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-16 w-full max-w-sheet" />
      <div className="grid gap-3 rounded-lg bg-card p-4 ring-1 ring-border">
        <Skeleton className="h-5 w-1/4" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <div className="grid gap-3 rounded-lg bg-card p-4 ring-1 ring-border">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-shot w-full" />
      </div>
    </div>
  );
}

/** One open review. It is keyed by review, so everything here starts fresh when another one opens. */
export function ReviewWorkspace({
  api,
  reviewId,
  title,
  revision,
  memory,
  route,
  onRoute,
  jump,
  receive,
  tab,
  onTab: setTab,
  onBack,
  sidebar,
  onSettle,
  onDelete,
  prefs: defaults,
  showNotice: presentNotice,
  clearNotice,
  clearReceipt,
  toast,
}: {
  api: Api;
  reviewId: ReviewId;
  /** The review's title from the list, shown until the review itself has loaded. */
  title: string;
  /** Bumped each time the server says this review changed. */
  revision: number;
  memory: ReviewMemory;
  route: Route;
  onRoute: (change: (route: Route) => Route, reveal?: boolean) => void;
  jump?: Target;
  receive: Notifications["receive"];
  tab: SidebarTab;
  onTab: (tab: SidebarTab) => void;
  /** Goes back to the page shown before, or null when there is none. */
  onBack: (() => void) | null;
  sidebar: (panel: ReactNode) => ReactNode;
  /** Asks whether to settle this review. */
  onSettle: (review: ReviewSummary) => void;
  /** Asks whether to delete it, once it is settled. */
  onDelete: (review: ReviewSummary) => void;
  prefs: UiPrefs;
  showNotice: (notice: Notice) => void;
  clearNotice: () => void;
  clearReceipt: (id: ReviewId) => void;
  toast: ReactNode;
}) {
  // Show, Reply and Undo all close over this review's navigation and actions.
  // Leave them with their workspace when a dialog or another review opens.
  const showNotice = useCallback((notice: Notice) => {
    presentNotice(notice.action ? { ...notice, review: reviewId } : notice);
  }, [presentNotice, reviewId]);
  const [view, setView] = useState<ReviewView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { page } = route;
  const itemId = page.kind === "item" ? page.item : null;
  const listing = view?.items.find(row => row.id === itemId);
  const known = !!listing;
  const [prefs, setPrefs] = useState(() => reviewPrefs(memory.fields, defaults));
  const [itemTurn, setItemTurn] = useState(0);
  const groups = useMemo(() => view ? contentsGroups(view, prefs.inOrder).filter((g) => g.items.length > 0) : [], [view, prefs.inOrder]);
  const atGroup = groups.findIndex((group) => group.items.some((i) => i.id === itemId));
  const current = groups[atGroup];
  const boundary = current?.items.at(-1)?.id === itemId;
  const checkpoint = !!(view?.privateRuntime && current && page.kind === "item" && page.checkpoint);
  const chapter = view?.privateRuntime && current && current.items.length > 1 ? current : undefined;
  const mode = useChapter(memory, chapter);
  const continuous = !checkpoint && mode.layout === "flow" ? chapter : undefined;
  const { rows, loaded: details, item, itemError } = useItemWindow(api, reviewId, listing, continuous, revision, itemTurn);
  const shown = useMemo(() => {
    if (!listing || item?.id !== listing.id) return null;
    // While the detailed read catches up, revoke a stale badge immediately. Keep the old
    // token with the words actually displayed. Only an item read can give them a new one.
    if (item.decisionToken !== listing.decisionToken && listing.approval.state === "stale" && item.approval.state === "approved") {
      return { ...item, approval: listing.approval, freshness: listing.freshness, status: listing.status };
    }
    return item;
  }, [item, listing]);
  const tabs = useMemo(() => view ? availableTabs(route.tabs, view, shown) : route.tabs, [route.tabs, view, shown]);
  const catchUp = useCatchUp(memory, view, !!jump, receive);
  const savePrefs = useCallback((patch: UiPrefsPatch) => {
    setPrefs((old) => applyPrefs(old, patch));
    memory.patch(patch);
  }, [memory]);
  const { selection, mount, origin } = useWritingOrigin();
  const filePositions = useFilePositions(memory, !!origin);
  const setTabs = useCallback((change: SetStateAction<ViewerTabs>) => onRoute((at) => {
    const tabs = typeof change === "function" ? change(at.tabs) : change;
    return tabs === at.tabs ? at : { ...at, tabs };
  }), [onRoute]);
  const viewer = shownTab(tabs);
  const [sourceOnly, setSourceOnly] = useState(() => memory.fields.sourceOnly === true);
  // A notification can briefly reveal a passage beside a maximised file. Back
  // restores the file's layout unless the reviewer explicitly changes it here.
  const [layoutChoice, setLayoutChoice] = useState<Target | undefined>();
  const revealPassage = jump && jump !== layoutChoice && (jump.chain || jump.page.kind !== "overview");
  const maximised = sourceOnly && !!viewer && !revealPassage;
  const maximise = useCallback((value: boolean) => {
    setSourceOnly(value);
    setLayoutChoice(jump);
    memory.patch({ sourceOnly: value });
  }, [memory, jump]);
  useEffect(() => {
    if (view && !viewer && sourceOnly && !route.tabs.open.length) maximise(false);
  }, [view, viewer, sourceOnly, maximise, route.tabs.open.length]);
  const [treeFilter, changeTreeFilter] = useState<TreeFilter>(() => {
    const filter = memory.fields.treeFilter;
    return filter === "open" || filter === "uncovered" ? filter : "all";
  });
  const setTreeFilter = (treeFilter: TreeFilter) => {
    changeTreeFilter(treeFilter);
    memory.patch({ treeFilter });
  };
  const [attempt, setAttempt] = useState(0);
  const [viewTurn, setViewTurn] = useState(0);
  const [shift, setShift] = useState<PageShift>({ px: 0, glide: false });
  // All visible pages share a margin. A page without comments must not
  // reclaim the space occupied by the next page's open conversation.
  const shifts = useRef(new Map<ItemId, number>());
  const move = useCallback((id: ItemId, shift: PageShift) => {
    if (shift.px) shifts.current.set(id, shift.px);
    else shifts.current.delete(id);
    setShift({ ...shift, px: Math.max(0, ...shifts.current.values()) });
  }, []);
  // The panel never takes more than leaves the page readable, however wide the user left it in a wider window.
  const { open: guideOpen } = useSidebar();
  const [verifying, setVerifying] = useState<RunTab | null>(null);
  const [status, setStatus] = useState<"review" | "checkpoint" | "revisit" | "activity" | ActivityTarget | null>(null);
  const sheet = !!view && !!(status || verifying || origin);
  const row = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    if (row.current && itemId) return watchComposer(row.current, memory, itemId);
  }, [memory, itemId]);
  useLayoutEffect(() => {
    const el = row.current;
    // The code viewer keeps its layout while the dialog borrows its space.
    if (el === null || sheet) return;
    const read = () => setRoom(el.clientWidth);
    // A guide toggle changes the available width in this very commit.
    // Measure before paint instead of waiting for the next resize delivery.
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    return () => sizes.disconnect();
  }, [guideOpen, sheet]);
  const sizing = { ...VIEWER, fallback: clampWidth(defaultViewerWidth(room), VIEWER) };
  const [viewerWidth, setViewerWidth] = usePaneWidth(prefs.panes.viewer, sizing, (viewerWidth) => memory.patch({ viewerWidth }));
  const limits = useMemo<PaneLimits>(() => ({ ...sizing, max: Math.max(VIEWER.min, room - PAGE_MIN) }), [room]);
  const stacked = maximised || room > 0 && room < PAGE_MIN + VIEWER.min;
  const width = stacked ? room : clampWidth(viewerWidth, limits);

  const reading = useReviewReading(api, reviewId, shown?.id, showNotice, view);
  const settled = view !== null && view.review.settledAt !== null;
  const loaded = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const visitPage = useCallback((page: Page, replace = false, top = scroller.current?.scrollTop) => {
    if (sourceOnly) maximise(false);
    onRoute((at) => visit(at, page, replace, top), true);
  }, [onRoute, sourceOnly, maximise]);
  const followArticle = useCallback((item: ItemId) => visitPage({ kind: "item", item }, true), [visitPage]);
  const inspecting = viewer !== null;
  const { rememberPassage, rememberOrigin, viewerOrigin, selectArticle, onScroll, suspended, codeOrigin, heldTop } = useReadingPosition({
    memory, scroller, page, revision: shown?.revision.n ?? 0, viewer, restored: route.restored, sheet, origin,
    ready: !!view && !continuous && !checkpoint && (!itemId || !!shown),
    flowId: continuous && shown && !maximised ? shown.id : null, followArticle, row, room,
  });
  const besideGuide = view?.privateRuntime && guideOpen && !inspecting && !suspended && !checkpoint && !!shown;
  const moved = suspended ? {} : movedBy(besideGuide ? { px: guideOffset(room), glide: false } : shift);
  const onPage = useCallback((page: Page, replace = false) => {
    rememberPassage();
    visitPage(page, replace, heldTop);
  }, [rememberPassage, visitPage, heldTop]);
  const citationRequest = useRef<number | undefined>(undefined);
  const readingLeft = useRef<number | undefined>(undefined);
  const rememberOpening = useCallback((from?: HTMLElement) => {
    readingLeft.current = !inspecting && from?.closest('[data-review-page="item"]')
      ? scroller.current?.firstElementChild?.getBoundingClientRect().left : undefined;
    rememberOrigin(from);
  }, [rememberOrigin, inspecting]);
  const showView = useCallback((state: ViewerState | null, from?: HTMLElement) => {
    citationRequest.current = state?.kind === "diff" && from?.hasAttribute("data-excerpt-location") ? state.focusRequest : undefined;
    if (state) rememberOpening(from);
    setTabs(t => state === null ? closeTab(t, t.active) : openTab(t, state));
  }, [setTabs, rememberOpening]);
  // The guide can yield its space in a second layout pass before paint.
  useLayoutEffect(() => {
    const layout = row.current;
    if (!inspecting || !layout || room !== layout.clientWidth) return;
    const left = readingLeft.current;
    readingLeft.current = undefined;
    const pane = scroller.current;
    if (left !== undefined && pane && !stacked && !sheet) return revealSplit(layout, pane, left);
  }, [inspecting, room, stacked, sheet, itemId]);
  useLayoutEffect(() => {
    const trigger = viewerOrigin.current;
    if (!trigger || viewer?.kind !== "diff" || !viewer.focusRequest || viewer.focusRequest !== citationRequest.current) return;
    trigger.dataset.sourceOrigin = "";
    return () => { delete trigger.dataset.sourceOrigin; };
  }, [viewer, viewerOrigin]);
  const readingRoot = () => activeArticle(scroller.current) ?? scroller.current;
  const dives = useRef<DiveHandle>(null);
  const needs = useRef<NeedsHandle>(null);
  /** The element over the page scroller that holds an item's bar, while an item is on the page. */
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  /** The chain asked to open, on its item or on the overview for one about the whole review, until that page meets the ask or drops it. */
  const [chainAsked, setChainAsked] = useState<{ readonly item: ItemId | null; readonly n: ChainN } | null>(null);
  const now = useNow();
  // Reads, focus checks and actions can overlap. A late response must not roll back
  // the Status facts, the list of valid destinations or the next review's notices.
  const mounted = useRef(true);
  const issued = useRef(0);
  const applied = useRef(0);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const accept = useCallback((number: number, data: ReviewView) => {
    if (!mounted.current || number < applied.current || data.review.id !== reviewId) return;
    applied.current = number;
    loaded.current = true;
    setView(data);
    setLoadError(null);
  }, [reviewId]);

  // The review, read again whenever the server says it changed.
  useEffect(() => {
    let live = true;
    const number = ++issued.current;
    void api.view(reviewId).then((r) => {
      if (!live) return;
      if (r.ok) accept(number, r.data);
      else if (loaded.current) showNotice({ title: failedTitle("load"), detail: r.error.message });
      else setLoadError(r.error.message);
    });
    return () => {
      live = false;
    };
  }, [api, reviewId, revision, attempt, viewTurn, showNotice, accept]);

  // The key listener can outlive a render. Check against the committed
  // document, including when only the guide changed under the same words.
  const decisionReady = !!view && !!shown && !itemError && !settled && !checkpoint && !maximised &&
    approvalLabel(view, shown).kind !== "unknown";
  const displayed = useRef<Display | null>(null);
  useLayoutEffect(() => {
    displayed.current = { item: shown, view, ready: decisionReady };
    return () => { displayed.current = null; };
  }, [shown, view, decisionReady]);
  const decision = useDecisionCheck(view);
  const { checkItem } = decision;
  const send = useCallback(
    async (action: UserAction, source: "document" | "annotation" = "document"): Promise<ReviewView | null> => {
      let request = action;
      // Quick undo is bound to its receipt, even after advancing.
      if (action.kind === "approve" || (action.kind === "unapprove" && !action.restore)) {
        if (source === "document" && shown !== displayed.current?.item) return null;
        const expected = action.expected ?? (source === "document" ? shown?.decisionToken : undefined);
        if (!canDecide(displayed.current, source, action.item, expected)) {
          showNotice({ title: "Review the item again", detail: "Couldn’t verify the current scope. No approval changed.", tone: "info" });
          setViewTurn(n => n + 1);
          setItemTurn(n => n + 1);
          return null;
        }
        request = { ...action, expected };
      }
      if (request.kind === "approve") {
        const confirmed = await checkItem(request.item);
        if (confirmed === null || !mounted.current) return null;
        if (confirmed) {
          // A question may have stayed open through another refresh.
          // Keep the original consent and recheck its scope before writing.
          if (!canDecide(displayed.current, source, request.item, request.expected)) {
            showNotice({ title: "Review the item again", detail: "The item or comparison changed. Nothing was approved.", tone: "info" });
            return null;
          }
          request = { ...request, confirmed };
        }
      }
      const number = ++issued.current;
      const result = await api.act(reviewId, request);
      if (!mounted.current) return result.ok ? result.data : null;
      if (!result.ok) {
        if (result.error.code === "invalid_action" && (request.kind === "approve" || request.kind === "unapprove")) {
          setViewTurn(n => n + 1);
          setItemTurn(n => n + 1);
        }
        showNotice({ title: failedTitle(action), detail: result.error.message });
        return null;
      }
      clearNotice();
      accept(number, result.data);
      setItemTurn((n) => n + 1);
      return result.data;
    },
    [api, reviewId, showNotice, clearNotice, shown, accept, checkItem],
  );
  const act: Act = useCallback(async (action) => (await send(action)) !== null, [send]);
  // Skip removed items in history and fall back to Overview if the current item disappeared.
  useLayoutEffect(() => {
    if (view) onRoute((at) => reconcile(at, view));
  }, [view, onRoute, page]);
  // A dive's chat shows a refusal itself, beside the words it could not send, so this raises no notice. The item is read
  // again either way, since a refusal says the dive is not where the page thought.
  const tell = useCallback(
    async (action: UserAction): Promise<string | null> => {
      const number = ++issued.current;
      const result = await api.act(reviewId, action);
      if (result.ok) accept(number, result.data);
      setItemTurn((n) => n + 1);
      return result.ok ? null : result.error.message;
    },
    [api, reviewId, accept],
  );
  const refreshItem = useCallback(() => setItemTurn((n) => n + 1), []);
  const refreshView = useCallback(() => setViewTurn((n) => n + 1), []);

  // Uncommitted edits can invalidate a test run even when the review is unchanged.
  // Verify handles window focus itself and shares the workspace's periodic check.
  const [checkoutCheck, setCheckoutCheck] = useState(0);
  useEffect(() => {
    const check = (periodic: boolean) => {
      if (document.hidden) return;
      if (periodic) setCheckoutCheck(n => n + 1);
      const number = ++issued.current;
      void api.act(reviewId, { kind: "check" }).then((r) => r.ok && accept(number, r.data));
    };
    const timer = setInterval(() => check(true), CHECK_MS);
    const onFocus = () => check(false);
    addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", onFocus);
    };
  }, [api, reviewId, accept]);

  // The panel can disappear via Escape, Close, or its last tab. Return to
  // the invoking passage only if focus left with it. Never select a different
  // article or scroll back to a passage the reader has since left.
  const hadViewer = useRef(inspecting);
  useLayoutEffect(() => {
    const closed = hadViewer.current && !inspecting;
    hadViewer.current = inspecting;
    if (!closed) return;
    const origin = viewerOrigin.current;
    viewerOrigin.current = null;
    const pane = scroller.current;
    if (!pane || document.activeElement !== document.body || layerOpen()) return;
    const article = activeArticle(pane) ?? pane;
    if (origin && article.contains(origin) && !origin.matches(":disabled")) {
      const box = origin.getBoundingClientRect();
      const frame = pane.getBoundingClientRect();
      if (box.height && box.bottom > frame.top && box.top < frame.bottom) origin.focus({ preventScroll: true });
    }
    if (document.activeElement === document.body) pane.focus({ preventScroll: true });
  }, [inspecting]);
  const keepAnswer = useAnswerPosition(scroller, !!viewer, chainAsked !== null);
  const openPassage = useNotePassage(scroller, itemId, shown?.id, showNotice);

  // An item rewritten while the user is on it says so, since its words change under them without a click.
  const seen = useRef<{ readonly id: ItemId; readonly n: number } | null>(null);
  useEffect(() => {
    if (shown === null) return;
    const before = seen.current;
    seen.current = { id: shown.id, n: shown.revision.n };
    if (before === null || before.id !== shown.id || shown.revision.n <= before.n) return;
    showNotice({ title: "This item was rewritten", detail: shown.revision.thread === null ? "Its words changed just now." : `Thread ${shown.revision.thread} changed its words just now.`, tone: "success" });
  }, [shown, showNotice]);

  // Follow only after the destination has loaded. In particular, a pending item must not
  // be mistaken for an overview and drop the tabs we are in the middle of restoring.
  useLayoutEffect(() => {
    if (!view) return;
    const next = followItem(tabs, shown, page.kind !== "item");
    if (next !== route.tabs) setTabs((old) => old === route.tabs ? next : old);
  }, [view, shown, page.kind, tabs, route.tabs, setTabs]);

  // The items in the order the user walks them: the review's own, or its reading order with In order on.
  const items = useMemo(() => (view === null ? [] : walkOrder(view.items, view.path, prefs.inOrder)), [view, prefs.inOrder]);
  const [writerSettings, setWriterSettings] = useState(false);
  const [testsReturn, setTestsReturn] = useState<"local" | "previous" | null>(null);
  const [learn, setLearn] = useState<Target["learn"]>();
  const windowControls = useContext(WindowControls);
  const position = itemId === null ? -1 : items.findIndex((i) => i.id === itemId);
  const go = useCallback((target: ItemId) => onPage({ kind: "item", item: target }), [onPage]);
  // Wait for the target article, including when the checkpoint used the
  // same item id. The normal Q action then preserves its reading position.
  const questionTarget = useRef<{ id: ItemId; text?: string } | null>(null);
  const openQuestion = (id: ItemId, text?: string) => {
    questionTarget.current = { id, text };
    go(id);
  };
  useLayoutEffect(() => {
    if (!questionTarget.current) return;
    if (itemId === questionTarget.current.id && !checkpoint && !itemError) {
      if (!shown) return;
      needs.current?.jump(questionTarget.current.text);
    }
    questionTarget.current = null;
  }, [itemId, checkpoint, itemError, shown]);
  const advance = useCallback((open = go) => {
    if (itemId !== null && !shown) return;
    const after = items[position + 1];
    if (checkpoint) {
      if (after) open(after.id);
      else if (!settled) setVerifying("finish");
      else onPage({ kind: "overview" });
    } else if (shown && (boundary || !after)) {
      if (view?.privateRuntime && current) onPage({ kind: "item", item: shown.id, checkpoint: true });
      else setStatus("checkpoint");
    } else if (after) open(after.id);
  }, [itemId, shown, boundary, items, position, go, onPage, checkpoint, settled, view, current]);
  const nextOpen = useMemo(() => nextUnreviewed(items, itemId), [items, itemId]);
  const goNext = nextOpen === null ? null : () => go(nextOpen.id);
  const entryToShow = useRef<string | null>(null);
  const openChain = useCallback(
    (target: ItemId | null, n: ChainN, seq?: number) => {
      entryToShow.current = seq === undefined ? null : n + "-" + seq;
      if (target === null && page.kind !== "overview") onPage({ kind: "overview" });
      else if (target !== null && (checkpoint || itemId !== target)) go(target);
      setChainAsked({ item: target, n });
    },
    [go, itemId, onPage, page.kind, checkpoint],
  );
  // A question lives in a portal. Its citation temporarily replaces the
  // chat, so the usual return to a still-mounted source link cannot work.
  const answerReturn = useRef<{ item: ItemId; n: ChainN; seq: number } | null>(null);
  useLayoutEffect(() => {
    const target = answerReturn.current;
    if (!target) return;
    if (itemId !== target.item || checkpoint) answerReturn.current = null;
    else if (!inspecting) {
      answerReturn.current = null;
      openChain(target.item, target.n, target.seq);
    }
  }, [inspecting, itemId, checkpoint, openChain]);
  const chainAskedDone = useCallback(() => setChainAsked(null), []);
  // A journal link addresses one specific request or reply. The relevant card
  // is mounted by the chain layer, which acknowledges it before the next paint.
  useLayoutEffect(() => {
    const key = entryToShow.current;
    if (chainAsked || !key) return;
    const frame = requestAnimationFrame(() => {
      entryToShow.current = null;
      const pane = scroller.current;
      const conversation = document.querySelector<HTMLElement>("[data-question-log]");
      const message = conversation?.querySelector<HTMLElement>(`[data-chain-seq="${key}"]`);
      if (conversation && message) return revealEntry(conversation, message);
      const entry = pane?.querySelector<HTMLElement>(`[data-chain-seq="${key}"]`);
      if (!pane || !entry) return;
      revealEntry(pane, entry);
      // Focus can change the article's height. Its resize observer must
      // restore this exchange, not the chain footer's earlier position.
      rememberPassage();
    });
    return () => cancelAnimationFrame(frame);
  }, [chainAsked, rememberPassage]);
  // An ask whose page the user left before it showed is dropped with it.
  useEffect(() => {
    setChainAsked((asked) => (asked !== null && asked.item !== itemId ? null : asked));
  }, [itemId]);
  const handled = useRef<Target | undefined>(undefined);
  useEffect(() => {
    if (!view || !jump || jump === handled.current) return;
    handled.current = jump;
    setTestsReturn(jump.returnToTests && (jump.status || (jump.work && jump.work.kind !== "agent")) ? "previous" : null);
    if (jump.chain) {
      const chain = [...view.chains, ...view.itemChains].find(c => c.n === jump.chain);
      if (!chain) setStatus("review");
      else if ("gone" in chain && chain.gone) onPage({ kind: "comments", filter: "all", at: jump.chain }, true);
      else openChain(chain.anchor.kind === "review" ? null : chain.anchor.item, chain.n, jump.seq);
    } else if (jump.work?.kind === "agent") {
      if (view.agentSetup) setWriterSettings(true);
      else setStatus("activity");
    } else if (jump.work) setStatus(jump.work);
    else if (jump.verify) setVerifying(jump.verify);
    else if (jump.file) {
      if (view.files.some(file => file.path === jump.file)) showView({ kind: "diff", path: jump.file, item: null, thread: null });
      else setStatus("review");
    } else if (jump.learn) setLearn(jump.learn);
    else if (jump.status) setStatus("review");
  }, [view, jump, onPage, openChain, showView]);
  const approving = useRef(false);
  const pageTurn = useRef(0);
  useLayoutEffect(() => { pageTurn.current++; }, [page]);
  const approveNext = useCallback(async () => {
    if (shown === null || approving.current || !displayed.current?.ready || displayed.current.item !== shown) return;
    const turn = pageTurn.current;
    approving.current = true;
    const already = shown.approval.state === "approved";
    const after = already ? view : await send({ kind: "approve", item: shown.id, ...(view?.privateRuntime && { advance: true }) });
    approving.current = false;
    if (!mounted.current || after === null || turn !== pageTurn.current || displayed.current?.item?.id !== shown.id) return;
    const receipt = after.justApproved;
    if (!already && receipt && receipt.item === shown.id) {
      const undo = async () => {
        if (!mounted.current) return;
        const restored = await send({ kind: "unapprove", ...receipt, restore: true });
        if (mounted.current && restored) onPage({ kind: "item", item: receipt.item });
      };
      showNotice({
        review: reviewId, title: "Approved · " + plainProse(shown.content.title), tone: "success",
        detail: approvalDetail(after, receipt.item), ms: 8000, action: { label: "Undo", run: () => void undo() },
      });
    }
    const next = nextUnreviewed(walkOrder(after.items, after.path, prefs.inOrder), shown.id);
    onPage(next === null ? { kind: "overview" } : { kind: "item", item: next.id });
  }, [shown, view, send, onPage, prefs.inOrder, showNotice, reviewId]);
  const setInOrder = useCallback((inOrder: boolean) => savePrefs({ inOrder }), [savePrefs]);
  const setFold = useCallback((fold: FoldId, open: boolean) => savePrefs({ folds: FOLD_SECTIONS.filter((id) => (id === fold ? open : prefs.folds.includes(id))) }), [savePrefs, prefs.folds]);

  // Keyboard opening focuses the dialog's Close button. Its tooltip otherwise
  // consumes the first Escape and leaves the checkpoint over the reading surface.
  useEffect(() => {
    if (!sheet && !catchUp.groups.length) return;
    const modalKey = (event: KeyboardEvent) => {
      // A selection behind the dialog doesn't own the private-note shortcut.
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === "KeyN") event.preventDefault();
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Element)) return;
      const dialog = event.target.closest('[data-slot="dialog-content"]');
      if (!dialog?.matches("[data-review-status], [data-verify], [data-catch-up]")) return;
      if (!event.repeat && (typing(event.target) || dialog.matches("[data-verify]") || document.querySelector(":popover-open, [data-slot=select-content], [data-slot=popover-content]"))) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (dialog.matches("[data-catch-up]")) catchUp.close();
      else { setStatus(null); setTestsReturn(null); }
    };
    window.addEventListener("keydown", modalKey, true);
    return () => window.removeEventListener("keydown", modalKey, true);
  }, [sheet, catchUp.groups, catchUp.close]);

  // Alt+Left and a mouse's back button go Back, as in a browser.
  useEffect(() => {
    if (onBack === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.key !== "ArrowLeft" || backHeld(e.target)) return;
      e.preventDefault();
      if (!e.repeat) onBack();
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button !== BACK_BUTTON || backHeld(e.target)) return;
      e.preventDefault();
      onBack();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mouseup", onMouse);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mouseup", onMouse);
    };
  }, [onBack]);

  // Tab after a reading shortcut should start at this article, even when
  // earlier items are still mounted. Never follow a scroll or steal a new
  // focus while the destination is loading.
  const keyboardStep = useRef<{ item: ItemId; from: Element } | null>(null);
  useLayoutEffect(() => {
    const step = keyboardStep.current;
    if (!step) return;
    if (step.item === itemId && !shown && !itemError) return;
    keyboardStep.current = null;
    const pane = scroller.current;
    const focus = document.activeElement;
    if (!pane || step.item !== shown?.id || checkpoint || maximised || layerOpen()) return;
    if (focus !== step.from && focus !== document.body && focus !== pane) return;
    (activeArticle(pane) ?? pane).focus({ preventScroll: true });
  }, [itemId, shown, itemError, checkpoint, maximised]);

  // The page's own keys. A text box, a dialog and a menu keep theirs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey || busyElsewhere(e.target)) return;
      const key = e.key.toLowerCase();
      if (viewer !== null && view !== null) {
        if (key === "escape") {
          e.preventDefault();
          return maximised ? maximise(false) : setTabs(NO_TABS);
        }
        if (key === "[" || key === "]") {
          const next = stepViewer(viewer, key === "[" ? -1 : 1, view, shown);
          if (next !== null) setTabs((t) => replaceTab(t, next));
          return;
        }
        if (key === "b" && viewer.kind === "shot") {
          const shot = shown?.content.shots[viewer.index];
          if (shot?.before != null && shot.after != null) setTabs((t) => replaceTab(t, { ...viewer, side: viewer.side === "before" ? "after" : "before" }));
          return;
        }
      }
      // The document's decision shortcuts must not approve an item that is hidden behind code.
      if (maximised) return;
      const step = (item: ItemId) => {
        const from = document.activeElement;
        if (from && (from === document.body || from.closest("[data-review-page], [data-item-row]"))) {
          keyboardStep.current = { item, from };
        }
        go(item);
      };
      if (checkpoint) {
        if (key === "j") advance(step);
        else if ((key === "k" || key === "escape") && shown) step(shown.id);
        return;
      }
      const before = items[position - 1];
      if (key === "j") advance(step);
      else if (key === "k" && position > 0 && before !== undefined) step(before.id);
      else if (key === "n" && nextOpen !== null) step(nextOpen.id);
      // Q goes to the item's questions, on a settled review too, since it only moves the page.
      else if (key === "q" && shown !== null && needs.current?.jump() === true) e.preventDefault();
      else if (settled) return;
      else if (key === "a" && shown !== null) {
        const target = e.target;
        const inDocument = target === document.body || (target instanceof HTMLElement &&
          (scroller.current?.contains(target) || target.closest("[data-verdict-bar]")));
        if (continuous && (!canApprove(scroller.current, shown.id) || (target instanceof Element && target.closest('[data-chapter-active="false"]')))) return;
        if (!inDocument || e.shiftKey || window.getSelection()?.isCollapsed === false) return;
        e.preventDefault();
        void approveNext();
      }
      else if (key === "d" && dives.current?.start() === true) e.preventDefault();
      else if (key === "c" && (shown !== null || page.kind === "overview")) {
        // With no selection, C points the box at the foot of Comments at a new comment on the whole item, or on the
        // overview the whole review, with the caret in it. A page with no such box, as an overview with no items, leaves
        // the key alone.
        if (shown !== null && dives.current?.comment() === true) return e.preventDefault();
        if (commentOnWhole(readingRoot())) e.preventDefault();
      }
    };
    // Unpinning moves focus to the visible guide toggle. Its hint can consume
    // Escape before the document hears it, even before the hint has painted.
    const fromGuide = (e: KeyboardEvent) => {
      if (e.key === "Escape" && e.target instanceof Element && e.target.closest("[data-topbar] [data-sidebar=trigger]")) onKey(e);
    };
    window.addEventListener("keydown", fromGuide, true);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", fromGuide, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [viewer, view, shown, items, position, nextOpen, go, approveNext, settled, page.kind, advance, setTabs, maximised, maximise, checkpoint, continuous]);

  const file = viewer?.kind === "diff" && viewer.item === null && viewer.thread === null ? viewer.path : null;
  const panel = (
    <ReviewPanel
      memory={memory}
      review={view}
      failed={loadError !== null}
      current={itemId}
      checkpoint={checkpoint}
      overview={page.kind === "overview"}
      comments={page.kind === "comments"}
      tab={tab}
      onTab={setTab}
      inOrder={prefs.inOrder}
      onInOrder={setInOrder}
      treeFilter={treeFilter}
      onTreeFilter={setTreeFilter}
      file={file}
      onFile={(path) => showView(path === null ? null : { kind: "diff", path, thread: null, item: null })}
      onOverview={() => onPage({ kind: "overview" })}
      onComments={() => onPage({ kind: "comments", filter: "all" })}
      onChangeVisit={(target) => {
        if (maximised) maximise(false);
        if (target.page.kind === "item" && target.chain) openChain(target.page.item, target.chain, target.seq);
        else onPage(target.page);
      }}
      onRevisit={() => setStatus("revisit")}
      onItem={go}
      onSync={() => act({ kind: "send_sync" })}
    />
  );

  // An item's bar stands over the scroller, level with the page's column, so it never covers the page and the page
  // scrolls out of sight under it.
  const pageTitle = checkpoint ? current?.title ?? "Reading checkpoint" : page.kind === "comments" ? (view?.privateRuntime ? "Messages" : "Comments") : (shown?.content.title ?? (itemId !== null ? (items[position]?.title ?? null) : null));
  const scroll = (children: ReactNode, head?: boolean) => (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollPane
        ref={scroller}
        inset={6}
        head={
          head === true ? (
            <div className="px-6">
              {chapter ? <div className={cn("@container mx-auto flex w-full max-w-sheet items-center gap-2", moved.className)} style={moved.style}>
                <div ref={setBar} className="min-w-0 flex-1" data-item-bar-slot />
                <ChapterLayout {...mode} />
              </div> : <div ref={setBar} className={cn("mx-auto w-full max-w-sheet", moved.className)} style={moved.style} data-item-bar-slot />}
            </div>
          ) : undefined
        }
        tabIndex={-1}
        aria-label={plainProse(pageTitle ?? view?.review.title ?? title)}
        data-page-scroll
        onScroll={onScroll}
        style={continuous ? { overflowAnchor: "none" } : undefined}
      >
        <div className={cn("@container mx-auto w-full pb-8", head ? "max-w-sheet pt-3" : "max-w-page pt-6", moved.className)} style={moved.style}>
          {children}
        </div>
      </ScrollPane>
      {toast}
    </div>
  );

  let content: ReactNode;
  const scrolls = view !== null && (page.kind !== "item" || shown !== null);
  if (view === null && loadError !== null) {
    content = (
      <Empty tone="danger" data-review-error>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CloudOff aria-hidden className="text-danger" />
          </EmptyMedia>
          <EmptyTitle>The review didn't load</EmptyTitle>
          <EmptyDescription>{loadError}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => setAttempt((a) => a + 1)} data-review-retry>
            Try again
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else if (view === null) {
    content = <PageSkeleton />;
  } else if (page.kind === "overview") {
    content = scroll(
      <Overview
        onChangeAgent={view.agentSetup ? () => setWriterSettings(true) : undefined}
        onActivity={() => setStatus("activity")}
        onFinish={() => setVerifying("finish")}
        memory={memory}
        api={api}
        review={view}
        act={act}
        tell={tell}
        refresh={refreshView}
        showNotice={showNotice}
        viewer={viewer}
        onViewer={showView}
        onItem={go}
        onNext={goNext}
        onUncovered={() => {
          setTab("files");
          setTreeFilter("uncovered");
        }}
        chainAsked={chainAsked?.item === null ? chainAsked.n : null}
        onChainAsked={chainAskedDone}
        onChain={(n) => openChain(null, n)}
        onComments={(filter) => onPage({ kind: "comments", filter })}
        onSettle={() => onSettle(view.review)}
        onDelete={() => onDelete(view.review)}
      />,
    );
  } else if (page.kind === "comments") {
    content = scroll(
      <CommentsPage
        api={api}
        refresh={refreshView}
        review={view}
        filter={page.filter}
        onQuestion={openQuestion}
        onFilter={(filter) => onPage({ kind: "comments", filter }, true)}
        onOpen={(target, n) => {
          onPage({ kind: "comments", filter: page.filter, at: n }, true);
          openChain(target, n);
        }}
        returnTo={page.at ?? null}
        act={act}
        showNotice={showNotice}
      />,
    );
  } else if (!known) {
    // Keep a restored deep link while a writer publishes the guide in stages.
    content = (
      <Empty data-item-pending>
        <EmptyHeader>
          <EmptyTitle>Waiting for this item</EmptyTitle>
          <EmptyDescription role="status">Your saved place will open when the guide includes this item.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => onPage({ kind: "overview" })}>View overview</Button>
          <Button variant="ghost" onClick={refreshView}>Check again</Button>
        </EmptyContent>
      </Empty>
    );
  } else if (shown === null && itemError !== null) {
    content = (
      <Empty tone="danger" data-item-error>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileX aria-hidden className="text-danger" />
          </EmptyMedia>
          <EmptyTitle>This item didn't load</EmptyTitle>
          <EmptyDescription>{itemError}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => setItemTurn((n) => n + 1)}>Try again</Button>
          <Button variant="ghost" onClick={() => onPage({ kind: "overview" })}>
            Back to the overview
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else if (shown === null) {
    content = (
      <>
        <div className="min-h-0 flex-1 overflow-hidden">
          <PageSkeleton />
        </div>
        <VerdictBarSkeleton />
      </>
    );
  } else if (checkpoint && current) {
    content = scroll(<ChapterCheckpoint review={view} current={current} next={groups[atGroup + 1]}
      onQuestion={openQuestion}
      onItem={go} onChain={openChain} onFinish={() => setVerifying("finish")} onOverview={() => onPage({ kind: "overview" })} />);
  } else {
    const before = items[position - 1];
    const after = items[position + 1];
    const renderItem = (entry: ItemView, active: boolean) => (
      <ItemPage api={api} memory={memory} onTests={() => setVerifying("tests")} demo={entry.content.route
        ? <RouteLink key={entry.id} service={view.service} head={view.git.kind === "ok" ? view.git.tipSha : null} route={entry.content.route} onRun={() => setVerifying("application")} />
        : undefined} review={view} item={entry} now={now} act={act} tell={tell} refresh={refreshItem} showNotice={showNotice}
        dives={active ? dives : null} viewer={active ? viewer : null} onViewer={showView}
        continuous={!!continuous} active={active} decisionReady={active && decisionReady}
        onAllDiffs={from => { rememberOpening(from); setTabs({ open: itemDiffs(entry), active: 0 }); }}
        chainAsked={active && chainAsked?.item === entry.id ? chainAsked.n : null} onChainAsked={chainAskedDone}
        onChain={openChain} onItem={go} onShift={shift => move(entry.id, shift)} openFolds={prefs.folds} onFold={setFold}
        position={active ? position : items.findIndex(i => i.id === entry.id)} bar={active ? bar : null} needs={active ? needs : null} />
    );
    content = (
      <>
        {scroll(continuous ? rows.map(row => {
          const active = row.id === shown.id;
          const data = details.get(row.id);
          const entry = active ? shown : data?.item;
          return <article key={row.id} data-chapter-item={row.id} data-chapter-active={active}
            tabIndex={-1} aria-label={plainProse(row.title)}
            className="flow-root border-b border-border py-4 first:pt-0 last:border-0"
            onPointerDownCapture={e => { if (!active && entry && e.currentTarget.contains(e.target as Node)) selectArticle(e.currentTarget, row.id); }}
            onFocusCapture={e => { if (!active && entry && e.currentTarget.contains(e.target)) selectArticle(e.currentTarget, row.id); }}>
            {entry ? renderItem(entry, active) : data?.error ?
              <Button variant="outline" onClick={() => { refreshItem(); go(row.id); }}>Retry · {plainProse(row.title)}</Button> : <PageSkeleton />}
          </article>;
        }) : renderItem(shown, true), true)}
        <VerdictBar
          position={(continuous || view.privateRuntime) && position >= 0 ? position : undefined}
          noteHost={{ review: view, api, tell, refresh: refreshItem, showNotice }}
          review={view}
          item={shown}
          itemError={itemError}
          onRetry={() => { refreshView(); refreshItem(); }}
          act={async action => {
            if (continuous && (action.kind === "approve" || action.kind === "unapprove") && !canApprove(scroller.current, action.item)) {
              // A rapid scroll can leave the previous controls on screen for a
              // frame. Bring their item into view and require a deliberate click.
              const article = activeArticle(scroller.current);
              if (article?.dataset.chapterItem === action.item) article.scrollIntoView({ block: "center" });
              showNotice({ title: "Check the item before deciding", detail: "The reading position moved. No approval changed.", tone: "info" });
              return false;
            }
            return act(action);
          }}
          onPrevious={before === undefined ? null : () => go(before.id)}
          key={shown.id}
          onConversation={(n) => {
            const chain = view.itemChains.find((c) => c.n === n);
            if (chain?.gone) onPage({ kind: "comments", filter: "all", at: n });
            else openChain(chain && chain.anchor.kind !== "review" ? chain.anchor.item : null, n);
          }}
          onNext={() => advance()}
          checkpoint={boundary}
          nextTitle={after === undefined ? null : plainProse(after.title)}
          onComment={() => { if (!dives.current?.comment()) commentOnWhole(readingRoot()); }}
          onLearn={() => {
            if (dives.current?.start(true)) return;
            const summary = readingRoot()?.querySelector("[data-item-summary]");
            if (summary) {
              summary.scrollIntoView({ block: "nearest" });
              const range = document.createRange();
              range.selectNodeContents(summary);
              const selection = document.getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
            }
            if (!dives.current?.start()) showNotice({ title: "Select a passage to learn about", detail: "Highlight text in the review or code, then press D.", tone: "info" });
          }}
          column={moved}
        />
      </>
    );
  }

  function citeSource(path: string, line?: number, revision?: string, origin?: ItemId | null, context = "Learn", from?: HTMLElement) {
    const stale = revision && (view?.git.kind !== "ok" || view.git.tipSha !== revision);
    showView(sourceLink(path, view?.files.some((file) => file.path === path) ? origin ?? null : null, stale ? undefined : line, revision), from);
    if (stale) showNotice({ title: "Showing the current file", detail: "The citation is from " + revision.slice(0, 8) + ". Check the original excerpt in " + context + "." });
  }
  return (
    <WritingPanel.Provider value={mount}>
    <ReadingSelection.Provider value={selection}>
    <LearnIntegration.Provider value={{
      memory,
      related: windowControls?.reviews?.filter(r => r.id !== reviewId).map(({ id, title }) => ({ id, title })),
      onSession: key => setStatus({ kind: "session", key }),
      onRelated: (id, learn) => windowControls?.onReview(id, { page: { kind: "overview" }, learn }),
      onSource: ({ about, origin }) => {
        if (about.kind === "review") return onPage({ kind: "overview" });
        go(about.item);
        if (about.kind === "diff") citeSource(about.diff.file, about.diff.lines?.side === "after" ? about.diff.lines.from : undefined, origin.tip ?? undefined, about.item);
      },
      onFile: (path, line, revision, from) => {
        if (from?.closest("[data-question-thread]") && shown) {
          const key = from.closest<HTMLElement>("[data-chain-seq]")?.dataset.chainSeq;
          const thread = shown.chains.find(c => c.entries.some(e => c.n + "-" + e.seq === key));
          const entry = thread?.entries.find(e => thread.n + "-" + e.seq === key);
          if (thread && entry) answerReturn.current = { item: shown.id, n: thread.n, seq: entry.seq };
        } else if (from) {
          const margin = keepAnswer(from);
          const chain = margin && shown?.chains.find(c => String(c.n) === margin);
          if (chain) openChain(itemId, chain.n);
        }
        citeSource(path, line, revision, itemId, from ? "Messages" : "Learn", from);
      },
    }}>
    <ReadingContext.Provider value={reading}>
      {sidebar(panel)}
      <SidebarInset
        header={
          <TopBar>
            <ReviewBar
              backPage={route.back.at(-1)?.page} items={view?.items}
              project={view?.project.name ?? null}
              title={view?.review.title ?? title}
              base={view?.review.base ?? null}
              tip={view?.review.tip ?? null}
              tally={view?.tally ?? null}
              page={pageTitle === null ? null : plainProse(pageTitle)}
              onOverview={() => onPage({ kind: "overview" })}
              onStatus={() => setStatus("review")}
              verify={view && <VerifyTrigger review={view} onOpen={setVerifying} />}
              onBack={onBack}
              onNext={goNext}
              rounds={view === null ? null : <RoundsControls review={view} act={act} onChain={openChain} onActivity={(target) => setStatus(target ?? "activity")} api={api} onRefresh={refreshView} />}
            />
          </TopBar>
        }
      >
        <div ref={row} className={cn("flex min-h-0 min-w-0 flex-1", stacked && "flex-col")} data-workspace-layout={stacked ? "stacked" : "columns"}
          inert={suspended} data-sheet-context={suspended ? maximised || codeOrigin ? "source" : "document" : undefined}>
          <section hidden={maximised} className={cn("relative min-h-0 min-w-0 flex-1 flex-col", !maximised && "flex", page.kind === "item" ? "bg-card" : "bg-canvas")} aria-label={view?.review.title ?? title} data-review-page={page.kind}
            data-private-reading={view?.privateRuntime && page.kind === "item" || undefined}
            data-beside-guide={besideGuide || undefined}
            data-reading-split={inspecting && !guideOpen && !suspended || undefined}>
            {content}
            {/* A page that scrolls holds the notice itself, clear of the verdict bar; any other state shows it here. */}
            {!scrolls && toast}
          </section>
          {viewer !== null && view !== null && (
            <Viewer
              api={api}
              review={view}
              orderedItems={items}
              item={shown}
              positions={filePositions}
              maximised={maximised}
              onMaximise={() => maximise(!maximised)}
              stacked={stacked}
              tabs={tabs}
              onTabs={setTabs}
              width={width}
              limits={limits}
              onWidth={(width) => { memory.patch({ viewerWidth: width }); setViewerWidth(width); }}
              diff={prefs.diff}
              onDiffPrefs={(diff) => savePrefs({ diff })}
              onItem={go}
              onChain={(item, n) => { if (maximised) maximise(false); openChain(item, n); }}
              onApproveItem={async (item, expected) => {
                // send shows a specific error on refusal. Cancelling the question dialog is a normal exit.
                await send({ kind: "approve", item, expected }, "annotation");
              }}
              onConflict={() => { refreshView(); refreshItem(); }}
              onSaved={() => { setViewTurn((v) => v + 1); setItemTurn((i) => i + 1); }}
            />
          )}
        </div>
      </SidebarInset>
      <DecisionCheck {...decision} conversation={(item, n) => { if (maximised) maximise(false); openChain(item, n); }} inspect={(item, path) => {
        if (item !== itemId) go(item);
        if (path) {
          const file = view?.files.find((f) => f.path === path || f.from === path);
          showView({ kind: "diff", path: file?.path ?? path, item, thread: null });
        }
      }} />
      {writerSettings && view?.agentSetup && <WriterSettings key={reviewId} api={api} view={view} setup={view.agentSetup}
        close={() => setWriterSettings(false)} refresh={refreshView} />}
      {view && verifying && <Verify api={api} review={view} checkoutCheck={checkoutCheck} initial={verifying} route={shown?.content.route}
        onClose={() => setVerifying(null)} onRefresh={refreshView} onFinished={clearReceipt} onVisit={(b, fromTests = false) => {
          const inspect = (destination: ActivityTarget | "activity") => {
            setTestsReturn(fromTests ? "local" : null);
            setStatus(destination);
          };
          if (b.chain && view.itemChains.find(c => c.n === b.chain)?.gone) onPage({ kind: "comments", filter: "all", at: b.chain });
          else if (b.chain) openChain(b.item ?? null, b.chain);
          else if (b.target?.kind === "agent") setWriterSettings(true);
          else if (b.target) inspect(b.target);
          else if (b.code === "thread_open" || b.code === "work_open" || b.code === "round_open") {
            const session = b.thread && view.sessions?.find(s => s.thread === b.thread);
            inspect(session ? { kind: "session", key: session.key } : "activity");
          }
          else if (b.code === "attention" || b.code === "dependency_check") setStatus("review");
          else if (b.item) go(b.item);
          else if (b.path) showView({ kind: "diff", path: b.path, item: null, thread: null });
          else setStatus("review");
        }} />}
      {view && <CatchUp groups={catchUp.groups} title={view.review.title} onClose={catchUp.close} onDismiss={catchUp.remove} />}
      {!!learn && view && <ResumeLearning key={learn} n={learn} api={api} review={view} refresh={refreshView} onItem={go} dismiss={() => setLearn(undefined)} />}
      {status && view && <ReviewStatus
        api={api}
        revisit={status === "revisit"}
        noteHost={view.privateRuntime || view.ownership === "peer" ? { review: view, api, tell, refresh: refreshItem, showNotice } : undefined}
        onOrigin={({ about, seen }) => {
          go(about.item);
          if (about.kind === "diff") {
            const after = about.diff.lines?.side === "after" && seen?.tip ? about.diff.lines.from : undefined;
            citeSource(about.diff.file, after, seen?.tip, about.item, "your note");
          } else if (about.kind === "section") {
            const fold = FOLD_SECTIONS.find(id => id === about.section);
            if (fold && !prefs.folds.includes(fold)) setFold(fold, true);
            openPassage(about);
          }
        }}
        onChangeAgent={view.agentSetup ? () => setWriterSettings(true) : undefined}
        initialTab={status === "activity" || typeof status === "object" ? "activity" : "status"}
        initialTarget={typeof status === "object" ? status : undefined}
        onRefresh={refreshView}
        onChain={(item, n, seq) => { if (maximised) maximise(false); openChain(item, n, seq); }}
        onLearn={setLearn}
        onVerify={setVerifying}
        onReturnToTests={testsReturn === "previous" ? onBack ?? undefined :
          testsReturn === "local" ? () => setVerifying("tests") : undefined}
        review={view}
        checkpoint={status === "checkpoint" ? current ?? null : null}
        next={groups[atGroup + 1] ?? null}
        onClose={() => { setStatus(null); setTestsReturn(null); }}
        onItem={go}
        onFile={(path) => {
          const top = heldTop ?? scroller.current?.scrollTop;
          onRoute((at) => ({
            ...visit(at, at.page, false, top, true),
            tabs: openTab(at.tabs, { kind: "diff", path, thread: null, item: null }),
          }), true);
        }}
        onOverview={() => onPage({ kind: "overview" })}
        onComments={(filter, at) => onPage({ kind: "comments", filter, at })}
      />}
    </ReadingContext.Provider>
    </LearnIntegration.Provider>
    </ReadingSelection.Provider>
    </WritingPanel.Provider>
  );
}
