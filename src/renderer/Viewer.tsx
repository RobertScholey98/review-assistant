import { ArrowLeft, Braces, ChevronLeft, ChevronRight, CloudOff, FileClock, FileText, Maximize2, Minimize2, Pin, PinOff, WrapText, X, ZoomIn } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import type { DiffPrefs } from "../core/prefs";
import type { ChainN, FileChange, ItemId, ItemListing, ItemView, ReviewView, Shot, StoredImage, ThreadN } from "../core/types";
import type { Api } from "./api";
import { notMade } from "./closing";
import { madeNotice, type Notice } from "./notice";
import { FullFile } from "./FullFile";
import { HistoryDialog } from "./history/History";
import { ImpactButton } from "./history/Impacts";
import type { ItemActions } from "./inspection/Block";
import { CommitDetails } from "./inspection/CommitDetails";
import { FileName } from "./inspection/FileName";
import type { GapDrafts } from "./inspection/gapDrafts";
import { filename, tabPath } from "./inspection/identity";
import { importShortcut } from "./navigation/keys";
import { sourceLink } from "./sourceLink";
import { ImportPicker } from "./inspection/Imports";
import { PaneGrip } from "./panes/PaneGrip";
import { PlainSource } from "./inspection/PlainSource";
import { comparedCommits, visibleLine, wrapAnchor, type Positions } from "./inspection/position";
import { usePresentation } from "./inspection/presentation";
import { WorkingCopy, draftsOf } from "./inspection/WorkingCopy";
import { linkedDecision, metadataFor, recheckingDiff, type InspectionDiff, type Layout } from "./inspection/model";
import type { PaneLimits } from "./hooks/use-pane-width";
import { plainProse } from "../core/voice";
import { BlobImage, Prose } from "./page";
import { closeTab, codeHistory, itemDiffs, NO_TABS, openTab, replaceTab, selectTab, shownTab, tabKey, type ViewerTabs } from "./viewerTabs";
import { focused } from "./panes/windows";

/** What the panel on the right shows: one screenshot pair of an item, or one file's diff. */
export type ViewerState =
  | { readonly kind: "shot"; readonly item: ItemId; readonly index: number; readonly side: Side }
  /** `thread` is a worktree thread whose branch the diff is of; null is the review's own diff. `item` is the item whose files `[` and `]` step through. */
  | {
      readonly kind: "diff";
      readonly path: string;
      readonly pinned?: boolean;
      readonly thread: ThreadN | null;
      readonly item: ItemId | null;
      /** One-based line in the reviewed source. A new request can target the same line again. */
      readonly focusLine?: number;
      readonly focusRevision?: string;
      readonly focusRequest?: number;
      /** A file selected for its changes should leave Full file or Plain source on this visit only. */
      readonly showChanges?: boolean;
    };

export type Side = "before" | "after" | "both";

type Loaded = { readonly key: string; readonly result: { readonly ok: true; readonly diff: InspectionDiff } | { readonly ok: false; readonly message: string } };

/** How many diffs the panel keeps once read, so a tab the user comes back to shows at once. */
const KEPT_DIFFS = 40;

function tabLabel(state: ViewerState, paths: string[]) {
  if (state.kind === "shot") return `Screenshot ${state.index + 1}`;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {state.pinned && <Pin className="size-3 shrink-0 text-accent" aria-label="Pinned" />}
      <FileName path={state.path} label={tabPath(state.path, paths)} />
      {state.thread !== null && <span data-tab-thread className="shrink-0">· thread {state.thread}</span>}
    </span>
  );
}

const tabName = (state: ViewerState): string => (state.kind === "shot" ? `screenshot ${state.index + 1}` : state.path);

/** Keep a route to every file even on devices without sideways scrolling. */
function OpenTabs({ tabs, state, onTabs }: { tabs: ViewerTabs; state: ViewerState; onTabs: (tabs: ViewerTabs) => void }) {
  const paths = tabs.open.flatMap(tab => tab.kind === "diff" ? [tab.path] : []);
  const choose = (key: string) => onTabs(selectTab(tabs, key));
  const picker = useRef<HTMLButtonElement>(null);
  const position = tabs.active + 1;
  return (
    <div className="flex h-8 min-w-0 items-center gap-1" data-viewer-tabs>
      <Tabs
        aria-label="Open in the panel"
        itemData="viewer-tab"
        value={tabKey(state)}
        onValueChange={choose}
        onClose={(key) => onTabs(closeTab(tabs, tabs.open.findIndex((s) => tabKey(s) === key)))}
        tabs={tabs.open.map((s) => ({
          value: tabKey(s), label: tabLabel(s, paths), closeLabel: `Close ${tabName(s)}`,
          name: s.kind === "diff" ? [s.path, s.thread && `thread ${s.thread}`, s.pinned && "pinned"].filter(Boolean).join(", ") : undefined,
        }))}
      />
      <Select value={tabKey(state)} onValueChange={(key, event) => {
        // Removing an option can make Select propose its initial value.
        // Only accept an unlabelled change for typeahead on the focused picker.
        if (event.reason === "none" && focused(picker.current) !== picker.current) return;
        if (key) choose(key);
      }}>
        <SelectTrigger ref={picker} quiet className="ml-auto shrink-0 gap-1 px-1" aria-label="Switch open tab" aria-description={`Tab ${position} of ${tabs.open.length}`} data-tab-picker={tabs.open.length}>
          <span className="text-xs tabular-nums">{position}/{tabs.open.length}</span>
        </SelectTrigger>
        <SelectContent align="end" data-open-files>
          {tabs.open.map(tab => {
            const name = tab.kind === "diff" ? filename(tab.path) : tabName(tab);
            const label = tab.kind === "diff" ? tabPath(tab.path, paths) : name;
            const folder = label.slice(0, label.length - name.length);
            const thread = tab.kind === "diff" && tab.thread ? " · thread " + tab.thread : "";
            return (
              <SelectItem key={tabKey(tab)} value={tabKey(tab)} label={name + thread} aria-label={label + thread}
                aria-description={tab.kind === "diff" && label !== tab.path ? tab.path : undefined}>
                {tab.kind === "diff" && tab.pinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-accent" />}
                <span className="grid min-w-0 text-sm">
                  <bdi dir="ltr" className="font-medium wrap-anywhere">{name}{thread}</bdi>
                  {folder && <bdi dir="ltr" className="text-xs text-fg-muted wrap-anywhere">{folder}</bdi>}
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The files `[` and `]` step through: a thread's branch files, or the item's files the diff still changes. */
export function diffList(state: Extract<ViewerState, { kind: "diff" }>, review: ReviewView, item: ItemView | null): readonly FileChange[] {
  if (state.thread !== null) return review.threads.find((t) => t.n === state.thread)?.work?.files ?? [];
  if (state.item !== null && item !== null && item.id === state.item) return item.files.flatMap((f) => (f.change === null ? [] : [f.change]));
  return [];
}

/** The state one step on, or null at either end. */
export function stepViewer(state: ViewerState, by: -1 | 1, review: ReviewView, item: ItemView | null): ViewerState | null {
  if (state.kind === "shot") {
    const count = item !== null && item.id === state.item ? item.content.shots.length : 0;
    const at = state.index + by;
    return at < 0 || at >= count ? null : { ...state, index: at };
  }
  const list = diffList(state, review, item);
  const current = list.findIndex((f) => f.path === state.path);
  if (current < 0) return null;
  const at = current + by;
  const next = list[at];
  return at < 0 || next === undefined ? null : { kind: "diff", path: next.path, thread: state.thread, item: state.item };
}

function Tool({ label, caption, detail, shortcut, keys, pressed, disabled, onClick, children, ...data }: { label: string; caption?: string; detail?: string; shortcut?: string; keys?: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode } & { [attr: `data-${string}`]: unknown }) {
  const button = (
    <Button variant="ghost" size={caption ? "xs" : "icon"} aria-label={label} aria-description={detail} aria-keyshortcuts={keys} aria-pressed={pressed} disabled={disabled} onClick={onClick} {...data}>
      {children}
      {caption && <span data-tool-caption>{caption}</span>}
    </Button>
  );
  return disabled ? (
    button
  ) : (
    <Hint name={detail ? label : undefined} label={detail ?? label} shortcut={shortcut} side="bottom">
      {button}
    </Hint>
  );
}

function Shots({ api, shot, side, zoom, onZoom, base, tip, positions, positionKey }: { api: Api; positions: Positions; positionKey: string; shot: Shot<StoredImage>; side: Side; zoom: "fit" | "full"; onZoom: () => void; base: string; tip: string }) {
  const sides = (["before", "after"] as const).filter((s) => shot[s] !== null && (side === "both" || side === s));
  const shots = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = shots.current;
    const body = root?.closest<HTMLElement>("[data-viewer-body]");
    if (!root || !body) return;
    // Lazy images grow the panel in stages. Don't replace a saved position with a placeholder's height.
    const top = positions.current.get(positionKey)?.[0] ?? 0;
    let pending = true;
    const remember = () => positions.current.set(positionKey, [pending ? top : body.scrollTop, 0]);
    const restore = () => {
      if (!pending) return;
      body.scrollTop = top;
      const loading = root.querySelector("[data-image-loading]") || Array.from(root.querySelectorAll("img")).some((image) => !image.complete);
      if (!loading || Math.abs(body.scrollTop - top) < 1) {
        pending = false;
        observer.disconnect();
        remember();
      }
    };
    const observer = new ResizeObserver(restore);
    observer.observe(root);
    restore();
    remember();
    body.addEventListener("scroll", remember);
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", remember);
      remember();
    };
  }, [positions, positionKey]);
  return (
    <div ref={shots} className={cn("grid gap-4 p-3", zoom === "full" && "w-max min-w-full")} data-viewer-shot data-zoom={zoom}>
      {sides.map((s) => (
        <figure key={s} className="grid min-w-0 gap-1.5" data-side={s}>
          <figcaption className="sticky left-3 w-fit text-xs font-medium text-fg-muted">{s === "before" ? `Before · ${base}` : `After · ${tip}`}</figcaption>
          <button type="button" onClick={onZoom} aria-label={zoom === "fit" ? "Show at actual size" : "Fit to the panel"} className={cn("block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", zoom === "fit" ? "cursor-zoom-in" : "cursor-zoom-out")}>
            <BlobImage
              api={api}
              image={shot[s]!}
              alt={`${s === "before" ? "Before" : "After"}: ${plainProse(shot.label)}`}
              className={cn("block rounded-md ring-1 ring-border", zoom === "fit" ? "h-auto w-full" : "max-w-none")}
            />
          </button>
        </figure>
      ))}
      {shot.note !== null && (
        <p className="sticky left-3 max-w-sm text-sm text-fg-muted">
          <Prose text={shot.note} />
        </p>
      )}
    </div>
  );
}

/**
 * The panel on the right of the page: a tab for each screenshot pair or file diff open in it, over the one it shows.
 * Its left edge drags, and its width and the diff's layout are kept. `[` and `]` step the shown tab through the item's
 * screenshots or files, and Escape closes the panel; the workspace owns those keys.
 */
export function Viewer({
  api,
  review,
  orderedItems,
  item,
  tabs,
  stacked,
  positions,
  restores,
  gapDrafts,
  onTabs,
  width,
  limits,
  onWidth,
  diff: prefs,
  onDiffPrefs,
  onItem,
  onApproveItem,
  onSaved,
  showNotice,
  onConflict,
  onChain,
  zones = false,
  maximised = false,
  onMaximise,
}: Omit<ItemActions, "describeItem"> & {
  zones?: boolean;
  maximised?: boolean;
  onMaximise?: () => void;
  onChain?: (item: ItemId | null, chain: ChainN) => void;
  api: Api;
  /** Refresh the workspace and its decisions after a local commit. */
  onSaved?: () => void;
  /** The review's notices, for a change made here that the server could not answer with. */
  showNotice?: (notice: Notice) => void;
  onConflict?: () => void;
  review: ReviewView;
  orderedItems?: readonly ItemListing[];
  /** The item on the page, which a screenshot or an item's file list comes from. */
  item: ItemView | null;
  /** Never empty: the workspace shows no panel when nothing is open. */
  stacked: boolean;
  positions: Positions;
  /** Changes when places in `positions` were put back, which a file that is already shown has to go to. */
  restores?: number;
  gapDrafts: GapDrafts;
  tabs: ViewerTabs;
  onTabs: (tabs: ViewerTabs) => void;
  width: number;
  /** None where nothing stands before the panel to trade width with. */
  limits?: PaneLimits;
  onWidth: (width: number) => void;
  diff: DiffPrefs;
  onDiffPrefs: (prefs: DiffPrefs) => void;
}) {
  const [importRevision, setImportRevision] = useState<string>();
  const [fileFooter, setFileFooter] = useState<HTMLDivElement | null>(null);
  const [historical, setHistorical] = useState<string>();
  const [editor, setEditor] = useState<{ path: string; line: number; fingerprint: string } | null>(null);
  const requestedInput = useRef<"find" | "jump" | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  const restoreWrap = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    restoreWrap.current?.();
    restoreWrap.current = undefined;
  }, [prefs.wrap]);
  const [committed, setCommitted] = useState<{ path: string; sha: string }>();
  const [zoom, setZoom] = useState<"fit" | "full">("fit");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const kept = useRef(new Map<string, Loaded>());
  const state = shownTab(tabs) ?? tabs.open[0]!;
  const onState = (next: ViewerState | null) => onTabs(next === null ? NO_TABS : replaceTab(tabs, next));
  const [attempt, setAttempt] = useState(0);
  const id = review.review.id;
  // A diff is read again when the commits under it move: the review's own with the tip, a thread's with its branch. A
  // branch is named by the commit it is at. How far ahead it is stays the same when its commit is amended or rebased.
  const thread = state.kind === "diff" && state.thread !== null ? review.threads.find((t) => t.n === state.thread) : undefined;
  const under = comparedCommits(review);
  const path = state.kind === "diff" ? state.path : null;
  const threadN = state.kind === "diff" ? state.thread : null;
  const comparison = [id, path, threadN, under, thread?.work?.head];
  const file = threadN === null && path !== null ? review.files.find((f) => f.path === path || f.from === path) : undefined;
  const request = state.kind === "diff" ? state.focusRequest : undefined;
  const line = state.kind === "diff" ? state.focusLine : undefined;
  const shared = path !== null && threadN === null && !file && !!(request || line);
  const { mode, choose, previous, focusLine: requestedLine, focusKey, sourceLine, viewKey } = usePresentation(positions, state, JSON.stringify(comparison), shared, prefs.layout, restores);
  const layout: Layout = mode === "plain" ? "file" : mode;
  const full = layout === "file";
  const positionKey = JSON.stringify([...comparison, mode]);
  // Explicit layout changes follow the selected edit. A tab visit uses its saved scroll position.
  const carry = previous && previous !== "plain" && !positions.current.has(positionKey)
    ? positions.current.get(JSON.stringify([...comparison, previous]))?.[1]
    : undefined;
  // A decision refresh must not replace the file with a skeleton. Keep the
  // last view per comparison and item revision, but always fetch fresh tokens.
  const subjects = file && new Set(file.items);
  const evidence = threadN === null ? review.items.filter(i => !subjects || subjects.has(i.id)) : [];
  const contentKey = JSON.stringify([...comparison, full, attempt, file?.fingerprint, evidence.map(i => [i.id, i.updatedAt])]);
  const key = path === null ? null : JSON.stringify([contentKey, evidence.map(i => [i.decisionToken, i.approval.state])]);
  const cached = kept.current.get(contentKey);
  const current = cached?.key === key ? cached.result : loaded?.key === key ? loaded.result : null;
  const interim = !current && cached?.result.ok && review.git.kind === "ok"
    ? recheckingDiff(cached.result.diff, review.git.tipSha, file?.fingerprint, evidence) : null;
  const result = current ?? (interim && { ok: true as const, diff: interim });
  // The branch may have moved in between rendering the reference and loading its file.
  const cited = state.kind === "diff" ? state.focusRevision : undefined;
  const actual = result?.ok ? result.diff.plain?.revision ?? result.diff.revision : undefined;
  const citationMoved = !!cited && !!result?.ok && (cited !== actual || review.git.kind !== "ok" || cited !== review.git.tipSha);
  const focusLine = citationMoved ? undefined : requestedLine;
  useLayoutEffect(() => {
    // Consume even a skipped citation. A tab visit must never jump to it later.
    if (requestedLine && result?.ok) positions.current.set(focusKey, [request ?? 0, requestedLine]);
  }, [requestedLine, result, positions, focusKey, request]);
  useLayoutEffect(() => {
    setEditor(null);
    setImportRevision(undefined);
    setCommitted(undefined);
    requestedInput.current = null;
    if (path === null || !pane.current) return;
    if (!focused(pane.current)?.closest("textarea, input, [contenteditable=true], [role=dialog], [role=tab]")) {
      pane.current.focus({ preventScroll: true });
    }
  }, [id, path, threadN, request, line]);
  useLayoutEffect(() => {
    // A compact diff must load full context before a find or line jump can take focus.
    if (mode !== "plain" || !requestedInput.current || !result) return;
    const input = pane.current?.querySelector<HTMLInputElement>(`[data-source-action="${requestedInput.current}"]`);
    input?.focus({ preventScroll: true });
    requestedInput.current = null;
  }, [mode, result]);
  useEffect(() => {
    if (key === null || path === null || kept.current.get(contentKey)?.key === key) return;
    let live = true;
    void api.diff(id, path, threadN ?? undefined, full).then((r) => {
      if (!live) return;
      const result: Loaded["result"] = r.ok ? { ok: true, diff: r.data } : { ok: false, message: r.error.message };
      // Only a diff that loaded is kept; one that failed is read again when the user comes back to its tab.
      if (result.ok) {
        kept.current.set(contentKey, { key, result });
        for (const old of kept.current.keys()) if (kept.current.size > KEPT_DIFFS) kept.current.delete(old);
      }
      setLoaded({ key, result });
    });
    return () => {
      live = false;
    };
  }, [api, id, key, contentKey, path, threadN, full]);
  const screenshotSteps = () => {
    const prev = stepViewer(state, -1, review, item);
    const next = stepViewer(state, 1, review, item);
    if (prev === null && next === null) return null;
    return (
      <span className="flex items-center">
        <Tool label="Previous screenshot" shortcut="[" disabled={prev === null} onClick={() => prev !== null && onState(prev)} data-viewer-prev>
          <ChevronLeft aria-hidden />
        </Tool>
        <Tool label="Next screenshot" shortcut="]" disabled={next === null} onClick={() => next !== null && onState(next)} data-viewer-next>
          <ChevronRight aria-hidden />
        </Tool>
      </span>
    );
  };
  const close = (
    <>
      {onMaximise && (
        <Tool label={maximised ? "Restore panel" : "Maximise panel"} onClick={onMaximise} data-viewer-maximise>
          {maximised ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
        </Tool>
      )}
      <Tool label={tabs.open.length > 1 ? "Close the panel" : "Close"} caption={maximised && !zones ? "Back to review" : undefined} detail={tabs.open.length > 1 ? "Close all tabs and return to review" : "Return to review"} shortcut="Esc" onClick={() => onTabs(NO_TABS)} data-viewer-close>
        <X aria-hidden />
      </Tool>
    </>
  );

  let eyebrow: ReactNode;
  let heading: ReactNode;
  let tools: ReactNode;
  let body: ReactNode;
  let fileNavigation: ReactNode;
  let notices: ReactNode;
  let showImports: (() => void) | undefined;
  let importPicker: ReactNode;
  let openPlain: (() => void) | undefined;
  if (state.kind === "shot") {
    const shots = item !== null && item.id === state.item ? item.content.shots : [];
    const shot = shots[state.index];
    const sides = shot === undefined ? [] : (["before", "after"] as const).filter((s) => shot[s] !== null);
    const side: Side = sides.length < 2 ? (sides[0] ?? "after") : state.side;
    eyebrow = `Screenshot ${state.index + 1} of ${shots.length}${shot?.same ? " · no pixel differs" : ""}`;
    heading = <span className="line-clamp-2 text-sm font-medium wrap-anywhere">{shot === undefined ? "This screenshot is gone" : <Prose text={shot.label} />}</span>;
    tools = (
      <>
        {sides.length === 2 && (
          <Segmented
            aria-label="Which side to show"
            fit="content"
            itemData="viewer-side"
            value={side}
            onValueChange={(next) => onState({ ...state, side: next })}
            options={[
              { value: "before", label: "Before" },
              { value: "after", label: "After" },
              { value: "both", label: "Both" },
            ]}
          />
        )}
        <Tool label={zoom === "fit" ? "Actual size" : "Fit to the panel"} pressed={zoom === "full"} onClick={() => setZoom((z) => (z === "fit" ? "full" : "fit"))} data-viewer-zoom>
          <ZoomIn aria-hidden />
        </Tool>
        {screenshotSteps()}
        {close}
      </>
    );
    body =
      shot === undefined ? (
        <p className="p-4 text-sm text-fg-muted">The item no longer has this screenshot.</p>
      ) : (
        <Shots api={api} shot={shot} side={side} positions={positions} positionKey={JSON.stringify([id, tabKey(state), side, zoom])} zoom={zoom} onZoom={() => setZoom((z) => (z === "fit" ? "full" : "fit"))} base={review.review.base} tip={review.review.tip} />
      );
  } else {
    const change = diffList(state, review, item).find((f) => f.path === state.path) ?? file ?? null;
    const diff = result?.ok ? result.diff : null;
    const canRead = !!diff?.text && !change?.binary && change?.status !== "deleted";
    const plain = !!diff?.plain || (canRead && mode === "plain");
    const wrap = (
      <Hint label={prefs.wrap ? "Turn off wrapping and scroll horizontally" : "Wrap long lines to fit the panel"} side="bottom">
        <Button variant="ghost" size="xs" aria-label="Wrap lines" aria-pressed={prefs.wrap} data-viewer-wrap
          onClick={() => {
            restoreWrap.current = wrapAnchor(pane.current);
            onDiffPrefs({ ...prefs, wrap: !prefs.wrap });
          }}>
          <WrapText aria-hidden /><span>Wrap<span data-wrap-unit className="sr-only"> lines</span></span>
        </Button>
      </Hint>
    );
    const back = previous && previous !== "plain" ? previous : "file";
    const togglePlain = () => {
      choose(plain ? back : "plain", plain ? undefined : visibleLine(pane.current));
      pane.current?.focus({ preventScroll: true });
    };
    const editable = state.thread === null && review.review.settledAt === null && review.ownership !== "peer";
    const editing = editable && !focusLine && editor && (editor.path === state.path || editor.path === file?.path) ? editor : null;
    const draft = draftsOf(id).has(diff?.path ?? state.path);
    if (canRead && !plain && !editing) openPlain = togglePlain;
    const shownPath = change?.path ?? state.path;
    const currentFiles = item && state.pinned ? itemDiffs(item).filter(f => f.kind === "diff") : [];
    const matching = currentFiles.find(f => f.path === shownPath);
    const mismatch = state.pinned && item && !matching && !item.files.some(f => f.path === state.path);
    const target = matching ?? currentFiles[0];
    const follow = () => {
      const unpinned = replaceTab(tabs, { ...state, pinned: false });
      onTabs(target ? replaceTab(unpinned, target) : unpinned);
    };
    eyebrow = (state.thread !== null || editing || plain) && (
      <span className="flex min-w-0 flex-wrap items-center gap-x-2">
        {state.thread !== null && <span>Thread {state.thread}</span>}
        {editing ? <span>Local edit</span> : plain && (
          <CommitDetails label={diff?.plain ? "Shared · read only" : "Plain source"} entries={[["Source", actual]]} />
        )}
      </span>
    );
    heading = <FileName path={shownPath} />;
    const local = !editing && !draft && committed?.path === state.path && state.thread === null &&
      review.git.kind === "ok" && review.git.tipSha === committed.sha ? committed.sha : undefined;
    const impacts = state.thread === null && !plain && !editing ? review.impacts?.filter(i => i.path === state.path) : undefined;
    const currentCode = review.git.kind === "ok" && actual === review.git.tipSha;
    notices = (
      <>
        {!editing && (citationMoved || local || !!impacts?.length) && (
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 bg-muted px-2 py-1 text-xs">
            {citationMoved && (
              <span role="status" data-citation-moved>
                <CommitDetails
                  label={currentCode ? "Citation from earlier code" : actual ? "Citation may be out of date" : "Unverified revision"}
                  entries={[["Cited commit", cited], [currentCode ? "Current code" : "Displayed code", actual]]}
                />
                {!actual && " The current file’s revision could not be verified."}
              </span>
            )}
            {local && <span role="status" className="text-success">
              {citationMoved && actual === local ? "Committed locally" : <CommitDetails label="Committed locally" entries={[["Local commit", local]]} />}
            </span>}
            {!!impacts?.length && <div className="ml-auto flex flex-wrap items-center gap-1">
              {impacts.map(impact => <ImpactButton key={impact.token} api={api} review={id} impact={impact} onItem={onItem} onSaved={() => onSaved?.()} showNotice={showNotice} />)}
            </div>}
          </div>
        )}
        {mismatch && (
          <div className="flex flex-wrap items-center gap-x-2 bg-muted px-3 py-1 text-xs" data-pin-mismatch>
            <span className="grid min-w-0 flex-1 basis-menu" role="status">
              {target ? <>This item uses a different file<FileName path={target.path} label={tabPath(target.path, [shownPath])} /></>
                : "Pinned file · This item has no changed files."}
            </span>
            {target && <Button size="xs" variant="outline" data-follow-item onClick={follow}>Follow current item</Button>}
          </div>
        )}
      </>
    );
    // The picker indexes the current revision. A layout’s diff may omit imports or include deleted ones.
    if (state.thread === null && !editing && !review.review.settledAt && actual &&
        review.git.kind === "ok" && actual === review.git.tipSha && (canRead || diff?.plain) &&
        /\.[cm]?[jt]sx?$/.test(shownPath)) {
      showImports = () => setImportRevision(actual);
      if (importRevision === actual) importPicker = <ImportPicker key={actual + shownPath} review={id} api={api}
        path={shownPath} revision={actual} pane={pane} close={() => setImportRevision(undefined)}
        follow={(target, line) => onTabs(openTab(tabs, sourceLink(target, null, line, actual)))} />;
    }
    fileNavigation = (
      <div className="ml-auto flex shrink-0 items-center text-fg-muted" data-file-navigation>
        {state.thread === null && (
          <Tool label={state.pinned ? "Unpin and follow the review" : "Pin this file"}
            pressed={!!state.pinned} onClick={() => state.pinned ? follow() : onState({ ...state, pinned: true })} data-viewer-pin>
            {state.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
          </Tool>
        )}
        <span className="ml-1 flex items-center border-l border-border pl-1">{close}</span>
      </div>
    );
    const fingerprint = !plain && state.thread === null && review.review.settledAt === null ? diff?.fingerprint : undefined;
    const canEdit = editable && (draft || canRead);
    const comparisonTools = editing || shared || change?.binary || (diff && !diff.text) ? null : plain ? (
      <Hint label="Return to the comparison with changes marked" side="bottom">
        <Button size="xs" variant="ghost" data-viewer-plain aria-label="Back to review" onClick={togglePlain}>
          <ArrowLeft aria-hidden /><span>Back to review</span>
          <span className="text-fg-muted" data-return-layout>· {back === "file" ? "Full file" : back === "split" ? "Side by side" : "Diff"}</span>
        </Button>
      </Hint>
    ) : (
      <Segmented
        aria-label="How the diff is laid out"
        fit="content"
        itemData="viewer-layout"
        value={layout}
        onValueChange={(next: "file" | "split" | "unified") => {
          positions.current.delete(JSON.stringify([...comparison, next]));
          choose(next);
          onDiffPrefs({ ...prefs, layout: next });
        }}
        options={[
          { value: "file", label: <><span>Full file</span><span aria-hidden className="sr-only" data-inline-label><span data-inline-context> · inline changes</span></span></>, hint: "Full file with inline changes, including deleted lines" },
          { value: "unified", label: "Diff", hint: "Show only changes and nearby lines" },
          { value: "split", label: <><span data-wide-layout>Side by side</span><span data-short-layout>Split</span></>, hint: "Compare before and after with wrapped lines" },
        ]}
      />
    );
    const historyAvailable = state.thread === null && !shared && !plain && !editing;
    tools = (comparisonTools || showImports || historyAvailable) && (
      <>
        <div className="flex items-center gap-1" data-file-layouts>
          {comparisonTools}
          {(plain || comparisonTools) && (layout !== "split" ? wrap : (
            <BlockedHint label="Side by side always wraps long lines" side="bottom">
              <Button variant="ghost" size="xs" aria-label="Wrap lines" aria-pressed disabled data-viewer-wrap>
                <WrapText aria-hidden /><span>Wrap<span data-wrap-unit className="sr-only"> lines</span></span>
              </Button>
            </BlockedHint>
          ))}
        </div>
        {((canRead && !plain) || showImports || historyAvailable) && (
          <span className="ml-auto flex items-center text-fg-muted" data-file-tools>
            {showImports && <Tool label="Follow an import" shortcut={importShortcut} keys="Meta+Shift+o Control+Shift+o" onClick={showImports} data-viewer-imports><Braces aria-hidden /></Tool>}
            {canRead && !plain && (
              <Tool label="Plain source" detail="View source without change markers or deleted lines" onClick={togglePlain} data-viewer-plain data-open-source>
                <FileText aria-hidden />
              </Tool>
            )}
            {historyAvailable && <Tool label="File history" detail="Compare approvals and commits" onClick={() => setHistorical(state.path)} data-file-history><FileClock aria-hidden /></Tool>}
          </span>
        )}
      </>
    );
    body =
      editing ? (
        <WorkingCopy
          key={editing.path} id={id} path={editing.path} line={editing.line}
          api={api} onConflict={onConflict} fingerprint={fingerprint ?? editing.fingerprint} wrap={prefs.wrap} wrapControl={wrap}
          onClose={() => { setEditor(null); pane.current?.focus({ preventScroll: true }); }}
          showNotice={showNotice}
          onSaved={(sha) => {
            if (sha !== null) setCommitted({ path: state.path, sha });
            setEditor((current) => current === editing ? null : current);
            setAttempt((n) => n + 1);
            onSaved?.();
          }}
        />
      ) : result === null ? (
        <div className="grid gap-2 p-4" aria-busy data-diff-loading>
          {["w-2/3", "w-1/2", "w-3/4", "w-1/3", "w-2/3", "w-1/2"].map((w, i) => (
            <Skeleton key={i} className={cn("h-3.5", w)} />
          ))}
        </div>
      ) : !result.ok ? (
        <Empty tone="danger" data-diff-failed>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CloudOff aria-hidden className="text-danger" />
            </EmptyMedia>
            <EmptyTitle>The diff didn't load</EmptyTitle>
            <EmptyDescription>{result.message}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setAttempt((a) => a + 1)}>Try again</Button>
          </EmptyContent>
        </Empty>
      ) : plain ? (
        <PlainSource
          key={viewKey} path={result.diff.path} text={result.diff.text} plain={result.diff.plain} wrap={prefs.wrap}
          wrapControl={!comparisonTools && !showImports ? wrap : undefined}
          focusLine={focusLine ?? (!positions.current.has(positionKey) ? sourceLine : undefined)}
          positions={positions} positionKey={positionKey}
        />
      ) : (
        // A selection belongs only to the recorded comparison, never the editable working copy.
        <div className="relative min-w-full" data-dive-surface
          data-chat-source={state.thread === null && item === null ? result.diff.path : undefined} data-dive-file={state.thread === null && item !== null && review.review.settledAt === null && result.diff.text !== null ? result.diff.path : undefined}>
          <FullFile
            footer={fileFooter}
            direct={state.thread===null && !review.review.settledAt && file?.gap && file.fingerprint===fingerprint ? {
              gap:file.gap,inspected:!!file.coverage?.approved,drafts:gapDrafts,save:async action=>{
                const saved=await api.act(id,action);
                const refused=notMade(saved);
                if(refused) throw Error(refused.message);
                // Recorded all the same. The review is read again below, which shows it.
                if(!saved.ok) showNotice?.(madeNotice(saved.error,id));
                onSaved?.();
              }
            }:undefined}
            key={viewKey} {...result.diff} fingerprint={fingerprint} focusBlock={carry ?? result.diff.focusBlock} focusLine={focusLine}
            metadata={result.diff.metadata ?? metadataFor(change, file?.coverage)}
            retained={file?.fingerprint === fingerprint ? file?.coverage?.selection : undefined}
            changedSinceApproval={state.thread === null ? file?.coverage?.changed ?? result.diff.changedSinceApproval : false}
            layout={layout} reviewId={id} change={change} item={state.thread === null ? item : null}
            wrap={prefs.wrap} positions={positions} positionKey={positionKey}
            onItem={onItem} onApproveItem={onApproveItem} onConflict={onConflict}
            describeItem={link => linkedDecision(review, orderedItems, link)}
            onCompare={state.thread === null ? () => setHistorical(result.diff.path) : undefined}
            onEdit={canEdit && fingerprint ? (line) => {
              setCommitted(undefined);
              setEditor({ path: result.diff.path, line, fingerprint });
            } : undefined} draft={draft}
          />
        </div>
      );
  }

  const handle = limits && !stacked && (zones || !maximised) && <ResizeHandle edge="left" value={width} min={limits.min} max={limits.max} reset={limits.fallback} onValueChange={onWidth} aria-label="Panel width" />;
  return <>
    {zones && handle}
    <aside id="pane-diff" className={cn("relative flex min-h-0 min-w-0 shrink-0 flex-col border-border bg-card", stacked ? "flex-1 border-t" : !zones && "border-l")} style={{ width }} aria-label="Screenshot and diff panel" data-viewer={state.kind}
      onKeyDown={(event) => {
        if (state.kind !== "diff" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        if ((event.target as Element).closest("textarea,input,select,[contenteditable],[role=dialog],[data-dive-chat],[data-chain-box]")) return;
        if (event.shiftKey) {
          if (showImports && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "o") {
            event.preventDefault();
            if (!event.repeat) showImports();
          }
          return;
        }
        if (event.ctrlKey || event.metaKey) {
          const key = event.key.toLowerCase();
          if (!event.altKey && openPlain && (key === "f" || key === "g")) {
            event.preventDefault();
            requestedInput.current = key === "f" ? "find" : "jump";
            openPlain();
          }
          return;
        }
        if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        if (!event.repeat) onTabs(codeHistory(tabs, event.key === "ArrowLeft" ? -1 : 1));
      }}>
      {importPicker}
      {historical && <HistoryDialog api={api} review={id} path={historical} layout={layout} onClose={() => setHistorical(undefined)}
        onSaved={(sha) => { if (sha !== null) setCommitted({ path: historical, sha }); setAttempt((n) => n + 1); onSaved?.(); }}
        onChain={onChain && ((n) => {
          const anchor = review.itemChains.find((chain) => chain.n === n)?.anchor;
          onChain(anchor && anchor.kind !== "review" ? anchor.item : null, n);
        })} />}
      {!zones && handle}
      <div className="shrink-0 border-b border-border" data-viewer-head data-pane-handle={zones || undefined}>
        {state.kind === "diff" && <div data-pane-heading className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-1">
          {zones && <PaneGrip pane="diff" />}
          {tools}
          {fileNavigation}
        </div>}
        {(state.kind === "diff" || tabs.open.length > 1) && (
          <div className="flex min-h-8 items-center gap-2 bg-canvas px-1" data-viewer-title={state.kind === "diff" ? "" : undefined}>
            {tabs.open.length > 1 ? <OpenTabs tabs={tabs} state={state} onTabs={onTabs} /> : heading}
            {state.kind === "diff" && eyebrow && (
              <div className="ml-auto flex items-center gap-2 pr-1 text-xs text-fg-muted" data-viewer-context>
                {eyebrow}
              </div>
            )}
          </div>
        )}
        {state.kind === "shot" && (
          <div className="flex flex-wrap items-center gap-2 px-2 py-1.5">
            {zones && <PaneGrip pane="diff" />}
            <div className="grid min-w-0 flex-1 basis-picker gap-0.5" data-viewer-title>
              <div className="min-w-0 text-xs text-fg-muted" data-viewer-context>{eyebrow}</div>
              {heading}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1">{tools}</div>
          </div>
        )}
      </div>
      {notices}
      <div ref={pane} className="min-h-0 flex-1 overflow-auto bg-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} aria-label={path ?? "Screenshot"} data-viewer-body>
        {body}
      </div>
      {state.kind === "diff" && <div ref={setFileFooter} data-file-footer className="shrink-0 border-t border-border bg-card empty:hidden" />}
    </aside>
  </>;
}
