import { Feedback, type Reaction } from "./document/Preferences";
import { ItemChat } from "./chat/context";
import {
  Quote,
  CircleAlert,
  GraduationCap,
  MessageCircleQuestionMark,
  MessageSquare,
  MessagesSquare,
  StickyNote,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
} from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { besideParagraph, besideSelection, clearOfControls } from "@/components/ui/selection-position";
import { placeInDocument } from "./document/selectionPlace";
import { noteShortcut, noteSpeech } from "./navigation/keys";
import { ReadingSelection } from "./navigation/positions";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { Hint, HintAnchor, TooltipAction, TooltipLabel } from "@/components/ui/tooltip";
import { selectedIn } from "../core/machines";
import { type DiveSpot, type ItemView, type ReviewView, type UserAction } from "../core/types";
import type { Api } from "./api";
import { diveSpot, diveTarget, quoteOf, type DiveTarget, type PhaseLine } from "./divePage";
import { anchorOf, type Commenting, type SelectionAnchor } from "./chainPage";
import { LearnContext, useLearning } from "./learning/Learning";
import { learnHint } from "./learning/model";
import { NoteDialog } from "./feedback/Promotion";
import { seenIn } from "./feedback/conversation";
import { useSay } from "./hooks";
import { type Notice } from "./notice";
import { Prose } from "./page";
import { OwnerWindow, useAskedIn } from "./hooks/use-owner-window";
import { isElement, isText, listen, paintWords, viewOf, windowOfNode, working } from "./panes/windows";

// ---- reading a selection ----

/**
 * A selection a dive can start from: where it would land, its words, the range that holds them, and the stretch of
 * each text node the words came from, which is what gets painted once the dive starts. A selection in the viewer's diff
 * has the spot in the diff it was made at, and the element in the viewer its button and chat go in.
 */
type Picked = {
  readonly target: DiveTarget;
  readonly quote: string;
  readonly range: Range;
  readonly words: readonly Range[];
  readonly diff: DiveSpot | null;
  /** Null for a selection on the item page. */
  readonly surface: HTMLElement | null;
};

/** What holds no words of the item or of a dive, wherever it sits in a section. */
export const NO_WORDS = "button, [data-no-dive], .sr-only";

const elementOf = (node: Node): Element | null => (isElement(node) ? node : node.parentElement);

/** Pulls a range's end back to where the scope's own words end: before the dives at its foot, or at its own end. */
function clip(range: Range, scope: Element): void {
  const limit = document.createRange();
  limit.selectNodeContents(scope);
  const foot = [...scope.querySelectorAll("[data-dives]")].find((list) => list.parentElement?.closest("[data-dive-body], [data-section]") === scope);
  if (foot !== undefined) limit.setEndBefore(foot);
  if (range.compareBoundaryPoints(Range.END_TO_END, limit) > 0) range.setEnd(limit.endContainer, limit.endOffset);
}

/**
 * The selected words of each paragraph, list entry or line of code in a range, in page order, and where each stretch
 * of them sits. It leaves out what is no word of the scope: a button, a dive's row or header, and the dives nested in
 * it. `keep` leaves out more: the other column of a side-by-side diff.
 */
function wordsOf(range: Range, scope: Element, keep: (holder: Element) => boolean = () => true): { readonly blocks: string[]; readonly words: Range[] } {
  if (range.collapsed) return { blocks: [], words: [] };
  const within = scope.matches("[data-dive-body]") ? scope : null;
  const top = range.commonAncestorContainer;
  const texts: Text[] = [];
  if (isText(top)) texts.push(top);
  else {
    const walker = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (isText(node) && range.intersectsNode(node)) texts.push(node);
  }
  const blockish = new Map<Element, boolean>();
  const isBlock = (el: Element): boolean => {
    const known = blockish.get(el);
    if (known !== undefined) return known;
    const display = getComputedStyle(el).display;
    const block = !display.startsWith("inline") && display !== "contents";
    blockish.set(el, block);
    return block;
  };
  const blocks: { readonly at: Element | null; text: string }[] = [];
  const words: Range[] = [];
  for (const text of texts) {
    const parent = text.parentElement;
    if (parent === null || !scope.contains(parent) || parent.closest(NO_WORDS) !== null || parent.closest("[data-dive-body]") !== within || !keep(parent)) continue;
    const [from, to] = [text === range.startContainer ? range.startOffset : 0, text === range.endContainer ? range.endOffset : text.data.length];
    if (to <= from) continue;
    const stretch = document.createRange();
    stretch.setStart(text, from);
    stretch.setEnd(text, to);
    words.push(stretch);
    let block: Element | null = parent;
    while (block !== null && block !== scope && !isBlock(block)) block = block.parentElement;
    const last = blocks.at(-1);
    if (last !== undefined && last.at === block) last.text += text.data.slice(from, to);
    else blocks.push({ at: block, text: text.data.slice(from, to) });
  }
  return { blocks: blocks.map((block) => block.text).filter((text) => text.trim() !== ""), words };
}

/**
 * Reads the selection against the item page: whether a dive can start from it, where the dive would land, and its
 * words. The range ends where its section's own words end, or its dive's, so a selection across two sections belongs
 * to the one it starts in. Each window has a selection of its own, so `view` says whose to read.
 */
function readSelection(page: HTMLElement, exact: boolean, view: Window): Picked | null {
  const selection = view.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  const start = elementOf(range.startContainer);
  if (start === null) return null;
  if (!page.contains(start)) return page.closest('[data-chapter-active="false"]') ? null : readDiffSelection(range, start, exact);
  const section = start.closest<HTMLElement>("[data-section]");
  const body = start.closest<HTMLElement>("[data-dive-body]");
  const scope = body ?? section;
  if (scope === null || !page.contains(scope)) return null;
  clip(range, scope);
  const { blocks, words } = wordsOf(range, scope);
  const quote = exact ? blocks.join("\n") : quoteOf(blocks);
  const target = diveTarget({
    quote,
    inPage: true,
    offLimits: start.closest("[data-no-dive], button") !== null,
    section: section?.dataset.section ?? null,
    parent: body?.dataset.diveBody ?? null,
  });
  return target === null ? null : { target, quote, range, words, diff: null, surface: null };
}

const lineNumber = (raw: string | undefined): number | null => (raw === undefined || raw === "" ? null : Number(raw));

/**
 * Reads a selection in the viewer's diff of one file, which the viewer offers only while an item is on the page. Its
 * dive lands under The files in the item's Evidence. Side by side, the words come from the column the selection starts
 * in, so a drag down the page never mixes the before and after of a line. Line numbers, signs and hunk headers are no
 * words.
 */
function readDiffSelection(range: Range, start: Element, exact: boolean): Picked | null {
  const surface = start.closest<HTMLElement>("[data-dive-surface]");
  const file = surface?.dataset.diveFile;
  const scope = surface?.querySelector("[data-diff-view]");
  if (surface == null || file === undefined || file === "" || scope == null || !scope.contains(start)) return null;
  clip(range, scope);
  const side = start.closest<HTMLElement>("[data-side]")?.dataset.side;
  const { blocks, words } = wordsOf(range, scope, side === undefined ? undefined : (holder) => holder.closest<HTMLElement>("[data-side]")?.dataset.side === side);
  const quote = exact ? blocks.join("\n") : quoteOf(blocks);
  if (quote === "") return null;
  const lines = words.flatMap((stretch) => {
    const line = elementOf(stretch.startContainer)?.closest<HTMLElement>("[data-diff-line]");
    return line == null ? [] : [{ old: lineNumber(line.dataset.old), new: lineNumber(line.dataset.new) }];
  });
  return { target: { section: "files", parent: null }, quote, range, words, diff: diveSpot(file, lines), surface };
}

// ---- where the pill and the chat sit ----

/** A place on the item page or in the viewer's diff, in pixels from the frame it sits in: a top edge, and the x the thing is centred on. */
export type Place = { readonly top: number; readonly x: number };

/** The gap between a selection or a row and what opens off it. */
const GAP = 6;
/** How far the pill and the chat stay inside the page's sides. */
const EDGE = 8;

export function placeUnder(box: DOMRect, root: HTMLElement): Place {
  const frame = root.getBoundingClientRect();
  return { top: box.bottom - frame.top + GAP, x: box.left + box.width / 2 - frame.left };
}

/**
 * The box a selection's words take up. On the item page it is the range's. In a side-by-side diff the range runs
 * through the other column too, so the box is drawn round the selected words alone.
 */
function boxOf(picked: Pick<Picked, "range" | "words" | "surface">): DOMRect {
  if (picked.surface === null || picked.words.length === 0) return picked.range.getBoundingClientRect();
  const boxes = picked.words.map((stretch) => stretch.getBoundingClientRect()).filter((box) => box.width > 0 || box.height > 0);
  if (boxes.length === 0) return picked.range.getBoundingClientRect();
  const [left, top] = [Math.min(...boxes.map((b) => b.left)), Math.min(...boxes.map((b) => b.top))];
  return new DOMRect(left, top, Math.max(...boxes.map((b) => b.right)) - left, Math.max(...boxes.map((b) => b.bottom)) - top);
}

/** Clears the selection words were picked from, in the window they are in. */
const unselect = (picked: Picked) => viewOf(picked.range.startContainer).getSelection()?.removeAllRanges();

/** Whether any of an element shows in the page's scroller, so news of it needs no notice. */
export function inView(el: Element | null | undefined): boolean {
  const box = el?.getBoundingClientRect();
  const view = el?.closest("[data-page-scroll]")?.getBoundingClientRect();
  return box !== undefined && view !== undefined && box.bottom > view.top && box.top < view.bottom;
}

/** Paints the words a dive's chat or a comment's box is about, or takes the paint away. */
export function paint(layer: "dive" | "comment" | "chain", words: readonly Range[] | null): void {
  paintWords(layer, words ?? []);
}

/** Puts the caret in a box once it has its place, and moves the scroller just enough to show what holds the box whole. */
export function useCaret(box: RefObject<HTMLTextAreaElement | null>, placed: boolean, holder: string): void {
  useLayoutEffect(() => {
    if (!placed) return;
    box.current?.focus({ preventScroll: true });
    box.current?.closest(holder)?.scrollIntoView({ block: "nearest" });
  }, [box, placed, holder]);
}

/** Draws what belongs where the selection was: in place on the item page, or in the viewer through a portal, whichever window that is in. */
export const where = (node: ReactNode, surface: HTMLElement | null): ReactNode =>
  (surface === null ? node : createPortal(<OwnerWindow value={windowOfNode(surface)}>{node}</OwnerWindow>, surface));

/** Keeps something `width` wide and centred on `x` inside the page's sides, and answers its left edge. */
export function useLeft(x: number, pad: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number | null; maxWidth?: number }>({ left: null });
  useLayoutEffect(() => {
    const node = ref.current;
    const frame = node?.offsetParent;
    if (!node || !frame) return;
    const viewport = frame.closest("[data-viewer-body]");
    const measure = () => {
      // The diff can extend far to either side of its viewport when panned.
      const start = viewport ? viewport.getBoundingClientRect().left - frame.getBoundingClientRect().left : 0;
      const maxWidth = Math.min(viewport?.clientWidth ?? frame.clientWidth, frame.clientWidth) - 2 * pad;
      const width = Math.min(node.offsetWidth, maxWidth);
      const left = Math.max(start + pad, Math.min(x - width / 2, start + pad + maxWidth - width));
      setPlace((old) => old.left === left && old.maxWidth === maxWidth ? old : { left, maxWidth });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(frame);
    watch.observe(node);
    if (viewport) watch.observe(viewport);
    return () => watch.disconnect();
  }, [x, pad]);
  return { ref, ...place };
}

/** A press on the pill keeps the selection painted, so the button takes neither the focus nor the selection. */
const keepSelection = { onPointerDown: (e: { preventDefault(): void }) => e.preventDefault(), onMouseDown: (e: { preventDefault(): void }) => e.preventDefault() };

// In a narrow split use the verdict bar's icons and keep the shortcuts visible.
function SelectionAction({ icon: Icon, label, shortcut, suggests, ...props }: ComponentProps<typeof TooltipAction> & {
  icon: typeof MessageSquare; label: string; shortcut: string; suggests?: boolean;
}) {
  return (
    <TooltipAction className="@max-md:gap-1 @max-md:px-1" tabIndex={-1} {...props} {...keepSelection}>
      <Icon aria-hidden className={cn("size-3.5", suggests ? "@sm:hidden" : "@md:hidden")} />
      <span className={suggests ? "@max-sm:sr-only" : "@max-md:sr-only"}>
        {label}{suggests && <span aria-hidden className="text-xs font-normal"> · Suggest questions</span>}
      </span>
      <Kbd tone="inverse">{shortcut}</Kbd>
    </TooltipAction>
  );
}

/**
 * Selection actions use the tooltip surface.
 * They take no focus, so the selection stays painted while the user reaches for them.
 */
function SelectionPill({ picked, onStart, onComment, onNote, onRate, suggests }: {
  onRate?: (vote: "up" | "down") => void;
  picked: Picked;
  onNote?: () => void;
  onStart: () => void;
  onComment: () => void;
  suggests?: boolean;
}) {
  const chat = useContext(ItemChat);
  const { target } = picked;
  const avoidText = !!onNote && !picked.surface;
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean }>();
  useLayoutEffect(() => {
    const el = ref.current;
    const frame = el?.offsetParent;
    const view = frame?.closest<HTMLElement>("[data-page-scroll], [data-viewer-body]");
    if (!el || !frame || !view) return;
    let visible = false;
    const measure = (event?: Event) => {
      const area = frame.getBoundingClientRect();
      const viewport = view.getBoundingClientRect();
      const bounds = {
        left: (picked.surface ? viewport.left : Math.max(area.left, viewport.left)) + EDGE,
        right: (picked.surface ? viewport.left + view.clientWidth : Math.min(area.right, viewport.right)) - EDGE,
        top: viewport.top + EDGE,
        bottom: viewport.top + view.clientHeight - EDGE,
      };
      const words = boxOf(picked);
      if (words.bottom <= viewport.top || words.top >= viewport.bottom || words.right <= viewport.left || words.left >= viewport.right) {
        visible = false;
        setPosition(undefined);
        return;
      }
      // A page scroll moves the toolbar with its paragraph. Only search for
      // a new gap when the toolbar reaches an edge or the text pans.
      if (visible && event?.target === view && !picked.surface) {
        const pill = el.getBoundingClientRect();
        if (pill.top >= bounds.top && pill.bottom <= bounds.bottom) return;
      }
      visible = true;
      // Measure after constraining the width. At large text the actions may
      // occupy two rows, and a panned diff may be wider than the viewport.
      el.style.maxWidth = `${bounds.right - bounds.left}px`;
      // The compact legacy pair stays centred directly under the selection.
      // In prose, also keep the adjacent rows available as click targets.
      const width = el.offsetWidth, height = el.offsetHeight;
      let spot;
      if (avoidText) {
        const parent = elementOf(picked.range.startContainer);
        const line = (parent && parseFloat(getComputedStyle(parent).lineHeight)) || words.height;
        const controls = Array.from(frame.querySelectorAll("button, summary, input, textarea, select, a[href]"))
          .filter(control => !el.contains(control))
          .flatMap(control => Array.from(control.getClientRects()));
        spot = clearOfControls(words, width, height, GAP, line, controls, gap => {
          const clear = placeInDocument(el, picked.range, gap, EDGE);
          return clear && { left: clear.left + area.left, top: clear.top + area.top };
        });
        const paragraph = parent?.closest("p");
        if (!spot && paragraph?.contains(picked.range.endContainer)) {
          spot = besideParagraph(bounds, words, paragraph.getBoundingClientRect(), width, height, GAP, line, controls);
        }
      }
      spot ??= besideSelection(bounds, words, width, height, GAP);
      const left = spot.left - area.left, top = spot.top - area.top;
      const above = spot.top < words.top;
      setPosition(prev => prev?.left === left && prev.top === top && prev.above === above ? prev : { left, top, above });
    };
    measure();
    const watch = new ResizeObserver(() => measure());
    for (const node of [view, frame, el]) watch.observe(node);
    view.addEventListener("scroll", measure, true);
    return () => {
      watch.disconnect();
      view.removeEventListener("scroll", measure, true);
    };
  }, [picked, avoidText]);

  // When a hint must flip, clear both the menu and the words that opened it.
  const hint = useMemo(() => ({
    text: () => null,
    anchor: () => ({ getBoundingClientRect: () => {
      const words = boxOf(picked);
      const pill = ref.current?.getBoundingClientRect() ?? words;
      const top = Math.min(pill.top, words.top);
      return new DOMRect(pill.left, top, pill.width, Math.max(pill.bottom, words.bottom) - top);
    } }),
  }), [picked]);
  const side = position?.above ? "top" : "bottom";
  return (
    <div
      ref={ref}
      className={cn("absolute z-popover w-max select-none", !position && "invisible")}
      style={{ top: position?.top ?? 0, left: position?.left ?? 0 }}
      data-no-dive
      data-dive-pill
      data-pill-section={target.section}
      data-pill-parent={target.parent ?? undefined}
    >
      {onNote ? (
        <HintAnchor.Provider value={hint}>
          <TooltipLabel className="flex-col">
            <span className="flex flex-wrap items-center justify-center gap-0.5">
              <Hint label="Comment on this selection" side={side}>
                <SelectionAction first icon={MessageSquare} label="Comment" shortcut="C" aria-keyshortcuts="C" onClick={onComment} data-pill-comment />
              </Hint>
              {chat ? <SelectionAction icon={Quote} label="Cite" shortcut="D" aria-keyshortcuts="D" onClick={onStart} data-pill-cite />
                : <Hint label={learnHint} disabled={!suggests} side={side}>
                <SelectionAction icon={GraduationCap} label="Learn" suggests={suggests} shortcut="D" aria-keyshortcuts="D" aria-description={suggests ? learnHint : undefined} onClick={onStart} data-pill-dive />
              </Hint>}
              <span className="flex gap-0.5">
                <Hint label="Add a private note" side={side}>
                  <SelectionAction icon={StickyNote} label="Note" shortcut={noteShortcut} aria-keyshortcuts="Alt+N" onClick={onNote} data-pill-note />
                </Hint>
                {onRate && <>
                  <Hint label="Helpful explanation" side={side}>
                    <TooltipAction aria-label="Helpful explanation" tabIndex={-1} {...keepSelection} onClick={() => onRate("up")} data-pill-up><ThumbsUp aria-hidden className="size-3.5" /></TooltipAction>
                  </Hint>
                  <Hint label="Improve explanation" side={side}>
                    <TooltipAction first aria-label="Improve explanation" tabIndex={-1} {...keepSelection} onClick={() => onRate("down")} data-pill-down><ThumbsDown aria-hidden className="size-3.5" /></TooltipAction>
                  </Hint>
                </>}
              </span>
            </span>
            {suggests && !chat && <span aria-hidden className="text-center text-xs @sm:hidden">Learn suggests questions</span>}
          </TooltipLabel>
        </HintAnchor.Provider>
      ) : <TooltipLabel>
        <TooltipAction first tabIndex={-1} aria-keyshortcuts="D" {...keepSelection} onClick={onStart} data-pill-dive>
          Learn
          <Kbd tone="inverse">D</Kbd>
        </TooltipAction>
        <TooltipAction tabIndex={-1} aria-keyshortcuts="C" {...keepSelection} onClick={onComment} data-pill-comment>
          Comment
          <Kbd tone="inverse">C</Kbd>
        </TooltipAction>
      </TooltipLabel>}
    </div>
  );
}

// ---- what the layer gives the page ----

/**
 * The item page uses D to cite the selection in Chat and C to start a comment.
 * Each answers false when there is no selection to start from.
 */
export type SelectionHandle = { start(wholeItem?: boolean): boolean; comment(): boolean };

const LayerContext = createContext<{ changed: Set<string>; viewing: string | null; onDiff(path: string): void } | null>(null);

export const TONE: Record<PhaseLine["tone"], string> = { muted: "text-fg-muted", accent: "text-fg", warning: "text-warning", danger: "text-danger" };

/** The glyph before a dive's line, so no state is said by colour alone. */
export function LineIcon({ line }: { line: PhaseLine }) {
  if (line.spins) return <Spinner aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />;
  if (line.icon === "talk") return <MessagesSquare aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />;
  if (line.tone === "accent") return <MessageCircleQuestionMark aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />;
  if (line.tone === "danger") return <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />;
  return <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />;
}

export function FromDiff({ spot }: { spot: DiveSpot }) {
  const layer = useContext(LayerContext);
  if (layer === null) return null;
  return (
    <div className="flex min-w-0 items-center gap-2" data-no-dive data-from-diff={spot.file}>
      <p className="min-w-0 flex-1 text-xs text-fg-muted wrap-anywhere">
        <Prose text={`${selectedIn(spot)}.`} />
      </p>
      {layer.changed.has(spot.file) && (
        <Button size="xs" aria-pressed={layer.viewing === spot.file} onClick={() => layer.onDiff(spot.file)} data-spot-open={spot.file}>
          Full diff
        </Button>
      )}
    </div>
  );
}

/** The time in milliseconds, fresh each second while `active`. */
export function useSeconds(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function SelectionLayer({
  api,
  review,
  item,
  tell,
  refresh,
  showNotice,
  viewing,
  onDiff,
  onComment,
  ref,
  children,
}: {
  api: Api;
  review: ReviewView;
  item: ItemView;
  /** Sends an action and answers why the server refused it, or null. It raises no notice, since the chat shows the reason. */
  tell: (action: UserAction) => Promise<string | null>;
  /** Reads the item again. */
  refresh: () => void;
  showNotice: (notice: Notice) => void;
  /** The path whose diff of the review the viewer shows. */
  viewing: string | null;
  onDiff: (path: string) => void;
  /** Opens a comment's box at the selection. */
  onComment: (from: Commenting) => void;
  ref?: Ref<SelectionHandle>;
  children: ReactNode;
}) {
  const page = useRef<HTMLDivElement>(null);
  const { tools, dialog, resumeItem } = useLearning({ api, review, refresh, item: item.id, onDiff });
  const paneChat = useContext(ItemChat);
  const selection = useContext(ReadingSelection);
  const [reaction, react] = useState<Reaction>();
  const [note, setNote] = useState<SelectionAnchor>();
  const settled = review.review.settledAt !== null;
  const changed = useMemo(() => new Set(review.files.map((file) => file.path)), [review.files]);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [say, live] = useSay("data-dive-live");
  const state = useRef({ picked, settled });
  state.current = { picked, settled };
  const dismissed = useRef<string | null>(null);
  const offered = useRef(false);
  const selectionAnchor = (from: Picked) => anchorOf(item.id, { section: from.target.section, diff: from.diff, quote: from.quote });
  const takeNote = (from: Picked) => {
    selection.current = from.words;
    unselect(from);
    setPicked(null);
    setNote(selectionAnchor(from));
  };
  const begin = (from: Picked) => {
    if (paneChat?.current) {
      paneChat.current.cite({ source: from.diff ? "diff" : "review", quote: from.quote, note: "",
        file: from.diff?.file, line: from.diff?.lines?.from }, from.range, from.words);
      setPicked(null);
      return;
    }
    if (tools) {
      selection.current = from.words;
      unselect(from);
      setPicked(null);
      tools.open({ about: selectionAnchor(from), seen: seenIn(review) });
      return;
    }
  };
  const comment = (from: Picked) => {
    const box = boxOf(from);
    unselect(from);
    setPicked(null);
    onComment({ section: from.target.section, diff: from.diff, quote: from.quote, box, surface: from.surface, words: from.words });
  };
  const noteIn = useAskedIn(!!note);

  // ---- the selection ----

  const read = (view = working().view): typeof picked => {
    const root = page.current;
    if (root === null || state.current.settled) return null;
    const next = readSelection(root, !!tools, view);
    if (next === null || view.getSelection()?.toString() === dismissed.current) return null;
    return next;
  };
  // The viewer can take away the place a pill or a chat sits in: it closes, or shows a screenshot. The chat is tucked
  // away then, and its words wait for its dive as they do after Esc.
  useLayoutEffect(() => {

    if (picked?.surface != null && !picked.surface.isConnected) setPicked(null);
  });
  useEffect(() => {
    if (settled) return setPicked(null);
    let down = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inPill = (target: EventTarget | null) => isElement(target) && target.closest("[data-dive-pill]") !== null;
    // A press in one window says nothing about words still selected in another.
    const unpick = (view: Window) => setPicked((at) => (at !== null && viewOf(at.range.startContainer) !== view ? at : null));
    const look = (view: Window) => {
      if (down) return;
      const next = read(view);
      if (next === null) unpick(view);
      else setPicked(next);
    };
    const onChange = (e: Event) => {
      const view = viewOf(e.target as Node);
      clearTimeout(timer);
      timer = setTimeout(() => look(view), 120);
    };
    // Nothing shows while the pointer is down, so the pill never sits under a drag.
    const onDown = (e: PointerEvent) => {
      if (inPill(e.target)) return;
      down = true;
      dismissed.current = null;
      clearTimeout(timer);
      unpick(viewOf(e.target as Node));
    };
    const onUp = (e: PointerEvent) => {
      down = false;
      if (!inPill(e.target)) look(viewOf(e.target as Node));
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Escape") look(viewOf(e.target as Node));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (tools && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyN" && !e.repeat && !e.defaultPrevented) {
        const from = state.current.picked ?? read();
        if (from) { e.preventDefault(); takeNote(from); }
      }
      if (e.key !== "Escape") return;
      clearTimeout(timer);
      dismissed.current = viewOf(e.target as Node).getSelection()?.toString() ?? null;
      setPicked(null);
    };
    const stops = [
      listen("document", "selectionchange", onChange),
      listen("document", "pointerdown", onDown),
      listen("document", "pointerup", onUp),
      listen("document", "keyup", onKeyUp),
      listen("document", "keydown", onKeyDown),
    ];
    return () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [settled, review.ownership]);
  // A screen reader is told once on each item page that a selection can be cited or commented on.
  useEffect(() => {
    if (picked === null || offered.current) return;
    offered.current = true;
    const learn = "D to cite in Chat";
    say(tools ? `Press C to comment, ${learn}, or ${noteSpeech} for a private note.` : "Learn and Comment are available. Press D or C.");
  }, [picked]);
  // The painted selection goes with the page.
  useEffect(() => () => paint("dive", null), []);

  useImperativeHandle(ref, () => ({
    start: (wholeItem) => {
      const from = state.current.picked ?? read();
      if (!from && tools && !settled && wholeItem) {
        resumeItem(item.id);
        return true;
      }
      if (from === null) return false;
      begin(from);
      return true;
    },
    comment: () => {
      const from = state.current.picked ?? read();
      if (from === null) return false;
      comment(from);
      return true;
    },
  }));


  return (
    <div
      ref={page}
      className="relative grid min-w-0 gap-4"
      data-item-page={item.id}
    >
      <LayerContext.Provider value={{ changed, viewing, onDiff }}><LearnContext.Provider value={tools}>{children}</LearnContext.Provider></LayerContext.Provider>
      {dialog}
      {reaction && !settled && <Feedback api={api} review={review} item={item} reaction={reaction} close={() => react(undefined)}
        onSave={() => showNotice({title:"Saved in Reading settings", detail:"", tone:"info", ms:2500})} />}
      {note && !settled && <OwnerWindow value={noteIn}><NoteDialog about={note} host={{ api, review, tell, refresh, showNotice }} close={() => setNote(undefined)} /></OwnerWindow>}
      {picked !== null && !settled && where(<SelectionPill suggests={true} onRate={!picked.surface ? vote => {
        react({ vote, quote:picked.quote });
        selection.current = picked.words;
        unselect(picked);
        setPicked(null);
      } : undefined} picked={picked} onStart={() => begin(picked)} onNote={tools ? () => takeNote(picked) : undefined} onComment={() => comment(picked)} />, picked.surface)}
      {live}
    </div>
  );
}
