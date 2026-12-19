import { Feedback, type Reaction } from "./document/Preferences";
import { ItemChat } from "./chat/context";
import { Check, Quote, ChevronDown, ChevronRight, CircleAlert, ExternalLink, GraduationCap, MessageCircleQuestionMark, MessageSquare, MessagesSquare, RotateCcw, StickyNote, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, X } from "lucide-react";
import { createContext, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { besideParagraph, besideSelection, clearOfControls } from "@/components/ui/selection-position";
import { placeInDocument } from "./document/selectionPlace";
import { noteShortcut, noteSpeech } from "./navigation/keys";
import { ReadingSelection } from "./navigation/positions";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Kbd, SubmitKey } from "@/components/ui/kbd";
import { OverlayPanel, PopoverFooter } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Hint, HintAnchor, TooltipAction, TooltipLabel } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { diveActions, selectedIn } from "../core/machines";
import { type DiveFrom, type DiveN, type DiveSpot, type DiveView, type FoldId, type ItemView, type ReviewView, type UserAction, type SectionId } from "../core/types";
import { plainProse } from "../core/voice";
import type { Api } from "./api";
import { arrowFocus } from "./arrowFocus";
import { sendOnChord } from "./sendOnChord";
import { draftsOf, ENDED_TITLE, stranded } from "./diveDrafts";
import { diveNews, diveSpot, diveSteps, diveTarget, diveTree, hasClock, missedLanding, nestedIn, phaseLine, quoteLine, quoteOf, turnNote, type DiveNode, type DiveTarget, type LandedDive, type OpenDive, type PhaseLine } from "./divePage";
import { anchorOf, type Commenting, type SelectionAnchor } from "./chainPage";
import { LearnContext, SourceLinks, useLearning } from "./learning/Learning";
import { learnHint } from "./learning/model";
import { NoteDialog } from "./feedback/Promotion";
import { seenIn } from "./feedback/conversation";
import { useSay } from "./hooks";
import { Markdown } from "./Markdown";
import { failedTitle, NEWS_MS, type Notice } from "./notice";
import { CodeBox, PathText, Prose } from "./page";
import { plainHeading } from "./sections";
import { Tag } from "./status";
import type { Act } from "./Threads";
import { OwnerWindow, useAskedIn } from "./hooks/use-owner-window";
import { adrift, find, focused as focusedIn, isElement, isText, listen, paintWords, viewOf, windowOfNode, working } from "./panes/windows";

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
 * Selection actions use the tooltip surface. Private reviews also offer a note.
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
 * What the item page asks of the dive layer from outside it: `D` starts a dive from the selection, and `C` a comment.
 * Each answers false when there is no selection to start from.
 */
export type DiveHandle = { start(wholeItem?: boolean): boolean; comment(): boolean };

type Ops = {
  /** Opens the dive's chat under its row, or tucks it away when it is the one open. */
  readonly chat: (dive: OpenDive, row: HTMLElement) => void;
  readonly retry: (dive: OpenDive) => void;
  readonly discard: (dive: OpenDive, from: HTMLElement) => void;
  readonly remove: (dive: LandedDive, from: HTMLElement) => void;
  readonly again: (dive: LandedDive) => void;
  readonly fold: (dive: DiveN, open: boolean) => void;
  readonly diff: (path: string) => void;
};

type Layer = {
  readonly tree: ReadonlyMap<SectionId, readonly DiveNode[]>;
  readonly dives: readonly DiveView[];
  /** True on a settled review, which shows its landed dives and offers none of the dive actions. */
  readonly settled: boolean;
  /** The time in milliseconds, fresh each second while a line with a clock shows. */
  readonly now: number;
  /** The dive whose chat is open. */
  readonly chatOn: DiveN | null;
  /** The folds the user opened or shut on this visit. */
  readonly folds: ReadonlyMap<DiveN, boolean>;
  /** The dives that landed a moment ago. */
  readonly fresh: ReadonlySet<DiveN>;
  /** The paths the review's diff changes, which a snippet's file can open. */
  readonly changed: ReadonlySet<string>;
  /** The path whose diff the viewer shows. */
  readonly viewing: string | null;
  readonly ops: Ops;
};

const LayerContext = createContext<Layer | null>(null);

export const TONE: Record<PhaseLine["tone"], string> = { muted: "text-fg-muted", accent: "text-fg", warning: "text-warning", danger: "text-danger" };

/** The glyph before a dive's line, so no state is said by colour alone. */
export function LineIcon({ line }: { line: PhaseLine }) {
  if (line.spins) return <Spinner aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />;
  if (line.icon === "talk") return <MessagesSquare aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />;
  if (line.tone === "accent") return <MessageCircleQuestionMark aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />;
  if (line.tone === "danger") return <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />;
  return <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />;
}

export function OpenInT3({ link, name, icon = false, ...props }: { link: string; name: string; icon?: boolean } & ComponentProps<typeof Button>) {
  const anchor = <a href={link} target="_blank" rel="noreferrer" />;
  if (!icon) {
    return (
      <Button variant="ghost" size="xs" nativeButton={false} render={anchor} aria-label={`Open in T3, ${name}`} {...props}>
        <ExternalLink aria-hidden />
        Open in T3
      </Button>
    );
  }
  return (
    <Hint label="Open in T3" side="top">
      <Button variant="ghost" size="icon-xs" nativeButton={false} render={anchor} aria-label={`Open in T3, ${name}`} {...props}>
        <ExternalLink aria-hidden />
      </Button>
    </Hint>
  );
}

// ---- a dive in progress ----

/** The row a dive waits in, at the foot of its section or of the dive it is nested in, until it lands or is discarded. */
function DiveRow({ dive }: { dive: OpenDive }) {
  const layer = useContext(LayerContext);
  const row = useRef<HTMLDivElement>(null);
  if (layer === null) return null;
  const line = phaseLine(dive, layer.now);
  const actions = diveActions(dive.phase);
  const quote = quoteLine(dive.quote);
  const name = `dive on "${quote}"`;
  const asked = dive.phase.kind === "asked";
  return (
    <div
      ref={row}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 ring-1 ring-border"
      data-no-dive
      data-dive-row={dive.n}
      data-phase={dive.phase.kind}
      data-step={dive.phase.kind === "working" ? dive.phase.step : undefined}
    >
      <p className="flex min-w-0 flex-1 basis-popover-sm items-start gap-2 text-sm">
        <LineIcon line={line} />
        <span className="min-w-0 wrap-anywhere">
          <span className="text-fg-muted">
            Deeper dive · {dive.diff === null ? "" : `${dive.diff.file.slice(dive.diff.file.lastIndexOf("/") + 1)} · `}"{quote}" ·{" "}
          </span>
          <span className={TONE[line.tone]} data-dive-line>
            {line.text}
          </span>
          {line.clock !== null && <span className="text-xs text-fg-muted tabular-nums"> · {line.clock}</span>}
        </span>
      </p>
      {!layer.settled && (
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {actions.answer && (
            <Button
              size="xs"
              variant={asked ? "accent" : "outline"}
              aria-expanded={layer.chatOn === dive.n}
              aria-haspopup="dialog"
              aria-label={`${asked ? "Answer" : "Open chat for"} ${name}`}
              onClick={() => row.current !== null && layer.ops.chat(dive, row.current)}
              data-dive-chat-open
            >
              {asked ? "Answer" : "Open chat"}
            </Button>
          )}
          {actions.retry && (
            <Button size="xs" aria-label={`Retry ${name}`} onClick={() => layer.ops.retry(dive)} data-dive-retry>
              <RotateCcw aria-hidden />
              Retry
            </Button>
          )}
          {dive.link !== null && <OpenInT3 link={dive.link} name={name} data-dive-open />}
          {actions.discard && (
            <Button variant="ghost" size="xs" aria-label={`Discard ${name}`} onClick={(e) => layer.ops.discard(dive, e.currentTarget)} data-dive-discard>
              <X aria-hidden />
              Discard
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * What a dive is doing, in its chat: the steps that are done, then the line it is on. The lines sit outside the live
 * region, so a clock that ticks is never read out.
 */
function DiveProgress({ dive, now }: { dive: OpenDive | null; now: number }) {
  const line = phaseLine(dive, now);
  return (
    <div className="grid min-w-0 gap-1" data-dive-progress>
      {diveSteps(dive).map((step) => (
        <p key={step} className="flex min-w-0 items-start gap-2 text-fg-muted" data-dive-step>
          <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
          {step}
        </p>
      ))}
      <p className="flex min-w-0 items-start gap-2">
        <LineIcon line={line} />
        <span className={cn("min-w-0 flex-1 wrap-anywhere", TONE[line.tone])} data-dive-line>
          {line.text}
        </span>
        {line.clock !== null && (
          <span className="shrink-0 text-xs text-fg-muted tabular-nums" data-dive-clock>
            {line.clock}
          </span>
        )}
      </p>
      {line.hint !== null && (
        <p className="flex min-w-0 gap-2 text-xs text-fg-muted" data-dive-hint>
          <span aria-hidden className="size-3.5 shrink-0" />
          {line.hint}
        </p>
      )}
    </div>
  );
}

/** Why a chat closed: the user tucked it away, their answer was taken, its dive is over, or they threw its words away. */
type Closed = "tuck" | "answered" | "over" | "discard";

/**
 * The conversation with a dive's agent, open in the page where the user asked. It shows what the dive is doing, then the
 * agent's question with its choices as buttons, and takes their words. It never throws their words away: when its dive
 * can take no more, the words stay in the box with the reason above them until they close it.
 */
function DiveChat({
  dive,
  quote,
  at,
  now,
  draft,
  closing,
  over,
  failed,
  onDraft,
  onSend,
  onRetry,
  onDiscard,
  onClose,
  say,
}: {
  /** Null until the server has answered the start and the item has been read with the dive in it. */
  dive: OpenDive | null;
  quote: string;
  at: Place;
  now: number;
  /** The words the user left in this dive's box earlier in the visit. */
  draft: string;
  /** The chat is on its way out and takes nothing more. */
  closing: boolean;
  /** Why this chat's dive takes no more words, once it has landed, been dropped or been settled with its review. */
  over: string | null;
  /** Why the dive didn't start. Nothing was made. */
  failed: string | null;
  onDraft: (text: string) => void;
  /** Sends words and answers why the server refused them, or null once it has them. */
  onSend: (text: string, replyTo: number | null) => Promise<string | null>;
  onRetry: () => void;
  onDiscard: () => void;
  onClose: (why: Closed) => void;
  say: (text: string) => void;
}) {
  const id = useId();
  const [heading, selection] = [`${id}-heading`, `${id}-selection`];
  const [text, setText] = useState(draft);
  const [refused, setRefused] = useState<string | null>(null);
  const [sending, setSending] = useState(0);
  /** The question a send has started for, whose choices are off until the item is read again. */
  const [answering, setAnswering] = useState<number | null>(null);
  /** The user answered the open question and the server took it, so the chat closes once nothing else is in it. */
  const [answered, setAnswered] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const { ref: panel, left, maxWidth } = useLeft(at.x, 0);
  const latest = useRef(text);
  latest.current = text;

  const phase = dive?.phase ?? null;
  const actions = phase === null ? null : diveActions(phase);
  const question = phase?.kind === "asked" ? phase.question : null;
  const noThread = phase?.kind === "start_failed" || phase?.kind === "lost";
  const stopped = over !== null || failed !== null;
  const canType = !stopped && !noThread && !closing;
  const canSend = canType && text.trim() !== "";
  const reason = over ?? (failed === null ? null : `${failedTitle("dive")}. ${failed}`) ?? (phase?.kind === "lost" && text !== "" ? "T3 no longer has this dive's thread." : refused);
  const turns = dive?.turns ?? [];
  const log = question === null ? turns : turns.filter((turn) => turn.seq !== question.seq);

  // Once it has its place, the caret starts in the box and the scroller moves just enough to show the chat whole.
  const placed = left !== null;
  useCaret(box, placed, "[data-dive-chat]");
  // With no thread the box is off, so Retry keeps the focus until the dive starts again and Retry goes. The box takes
  // it then, or it would fall to the page.
  const lacked = useRef(noThread);
  useLayoutEffect(() => {
    if (lacked.current && !noThread && adrift(box.current)) box.current?.focus({ preventScroll: true });
    lacked.current = noThread;
  }, [noThread]);
  // It closes by itself only with an empty box and no send of its own on the way to the server.
  const idle = text === "" && sending === 0;
  useEffect(() => {
    if (!idle || closing) return;
    if (over !== null) onClose("over");
    else if (answered) onClose("answered");
  }, [idle, over, answered, closing, onClose]);

  const write = (next: string) => {
    setText(next);
    onDraft(next);
    if (next !== "") setAnswered(false);
  };
  /** The caret goes back to the box when the control the user pressed is about to switch off, or the focus falls to the page. */
  const holdFocus = () => box.current?.focus({ preventScroll: true });
  const send = async (words: string, replyTo: number | null) => {
    const body = words.trim();
    if (body === "" || !canType) return;
    holdFocus();
    if (words === text) write("");
    setRefused(null);
    setAnswered(false);
    if (replyTo !== null) setAnswering(replyTo);
    setSending((count) => count + 1);
    say("Sending.");
    const why = await onSend(body, replyTo);
    setSending((count) => count - 1);
    if (why === null) return setAnswered(replyTo !== null);
    setRefused(why);
    setAnswering(null);
    write(latest.current === "" ? body : `${body}\n${latest.current}`);
  };
  const sendBox = () => void send(text, question?.seq ?? null);

  return (
    <OverlayPanel
      ref={panel}
      size="md"
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      aria-describedby={selection}
      inert={closing}
      style={{ maxWidth, top: at.top, left: left ?? 0, visibility: left === null ? "hidden" : undefined }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // The chat keeps its own Escape, so the viewer beside the page stays open.
        e.stopPropagation();
        onClose(stopped ? "discard" : "tuck");
      }}
      data-no-dive
      data-dive-chat={dive?.n ?? ""}
      {...(closing ? { "data-closed": "" } : { "data-open": "" })}
    >
      <div className="flex min-w-0 items-center gap-1">
        <h2 id={heading} className="min-w-0 flex-1 text-sm font-semibold">
          Learn
        </h2>
        {dive !== null && dive.link !== null && <OpenInT3 link={dive.link} name={`dive on "${quoteLine(quote)}"`} icon data-dive-open />}
        {dive !== null && actions?.discard === true && !stopped && (
          <Button variant="ghost" size="xs" onClick={onDiscard} data-chat-discard>
            Discard
          </Button>
        )}
        <Hint label="Tuck away" shortcut="Esc" side="top" align="end" disabled={stopped}>
          <Button variant="ghost" size="icon-xs" aria-label="Tuck away" disabled={stopped} onClick={() => onClose("tuck")} data-chat-tuck>
            <ChevronDown aria-hidden />
          </Button>
        </Hint>
      </div>
      <p id={selection} className="line-clamp-2 min-w-0 text-xs text-fg-muted wrap-anywhere" data-chat-quote>
        {quote}
      </p>

      {log.length > 0 && (
        <ol role="log" aria-label="The conversation so far" className="grid max-h-picker min-w-0 gap-1.5 overflow-y-auto" data-chat-log>
          {log.map((turn) => {
            const note = turn.kind === "question" || phase === null ? null : turnNote(turn, phase);
            return (
              <li key={turn.seq} className="min-w-0 wrap-anywhere" data-chat-turn={turn.kind}>
                {turn.kind === "question" ? (
                  <Prose text={turn.text} />
                ) : (
                  <>
                    <span className="text-fg-muted">You: </span>
                    {turn.kind === "words" ? turn.text : "Retry"}
                    {note !== null && <span className="text-fg-muted"> · {note}</span>}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {question !== null ? (
        <div className="grid min-w-0 gap-2" data-chat-question={question.seq}>
          <p className="flex min-w-0 items-start gap-2 font-medium">
            <MessageCircleQuestionMark aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />
            <span className="min-w-0 wrap-anywhere">
              <Prose text={question.text} />
            </span>
          </p>
          {question.options.length > 0 && (
            <div role="group" aria-label="Answers" className="grid min-w-0 gap-1" onKeyDown={(e) => arrowFocus(e, "button")}>
              {question.options.map((option) => (
                <Button key={option} size="choice" disabled={!canType || answering === question.seq} onClick={() => void send(option, question.seq)} data-chat-option>
                  {option}
                </Button>
              ))}
            </div>
          )}
          {phase?.kind === "asked" && phase.busy && (
            <p className="text-xs text-fg-muted" data-dive-hint>
              The agent is still running in T3, so it may ask something else.
            </p>
          )}
        </div>
      ) : (
        failed === null && <DiveProgress dive={dive} now={now} />
      )}

      <div className="grid min-w-0 gap-1.5">
        {reason !== null && (
          <p role="alert" className="text-xs text-danger" data-chat-reason>
            {reason}
          </p>
        )}
        <Textarea
          ref={box}
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => sendOnChord(e, sendBox)}
          placeholder={noThread ? "Retry first" : question === null ? "Say what you want to know, or wait for its question" : "Or answer in your own words"}
          aria-label="Your words to the agent"
          rows={2}
          readOnly={!canType}
          disabled={noThread && text === ""}
          className="max-h-shot resize-none overflow-y-auto"
          data-chat-box
        />
        {phase?.kind === "unsent" && (
          <p className="text-xs text-fg-muted" data-chat-unsent>
            Retry sends your earlier words first.
          </p>
        )}
      </div>

      <PopoverFooter hint={stopped ? "Closing throws these words away" : "Esc tucks this away"}>
        {stopped && (
          <Button variant="ghost" onClick={() => onClose("discard")} data-chat-close>
            Close
          </Button>
        )}
        {!stopped && actions?.retry === true && (
          <Button
            onClick={() => {
              holdFocus();
              onRetry();
            }}
            data-chat-retry
          >
            <RotateCcw data-icon="inline-start" aria-hidden />
            Retry
          </Button>
        )}
        <SubmitKey disabled={!canSend}>
          <Button disabled={!canSend} onClick={sendBox} data-chat-send>
            Send
          </Button>
        </SubmitKey>
      </PopoverFooter>
    </OverlayPanel>
  );
}

// ---- a landed dive ----

/**
 * Where in the review's diff a dive's or a chain's words were selected, with the file's diff a click away while the
 * diff changes it.
 */
export function FromDiff({ spot }: { spot: DiveSpot }) {
  const layer = useContext(LayerContext);
  if (layer === null) return null;
  return (
    <div className="flex min-w-0 items-center gap-2" data-no-dive data-from-diff={spot.file}>
      <p className="min-w-0 flex-1 text-xs text-fg-muted wrap-anywhere">
        <Prose text={`${selectedIn(spot)}.`} />
      </p>
      {layer.changed.has(spot.file) && (
        <Button size="xs" aria-pressed={layer.viewing === spot.file} onClick={() => layer.ops.diff(spot.file)} data-spot-open={spot.file}>
          Full diff
        </Button>
      )}
    </div>
  );
}

/** Whether a dive in progress sits in these dives, at any depth. */
const holdsOpen = (nodes: readonly DiveNode[]): boolean => nodes.some((node) => node.dive.state === "open" || holdsOpen(node.nested));

/**
 * A landed dive: one row while shut, with its topic and the start of its answer. Open, it shows the words the user selected,
 * the answer, the detail and the code it points at, and then the dives nested in it. A selection inside its body starts
 * a dive nested in this one.
 */
function DiveFold({ node, depth }: { node: DiveNode & { readonly dive: LandedDive }; depth: number }) {
  const learn = useContext(LearnContext);
  const layer = useContext(LayerContext);
  const id = useId();
  if (layer === null) return null;
  const { dive } = node;
  const [heading, preview] = [`${id}-heading`, `${id}-preview`];
  const topic = plainProse(dive.topic);
  // A fold with a dive in progress inside it starts open, so a waiting row is never hidden in it.
  const open = layer.folds.get(dive.n) ?? holdsOpen(node.nested);
  // Ask again is off while a dive in progress already asks this one again.
  const canAskAgain = !layer.settled && dive.stale && !layer.dives.some((other) => other.state === "open" && other.againOf === dive.n);
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => layer.ops.fold(dive.n, next)}
      render={<div className={cn("min-w-0 rounded-md ring-1 ring-border", layer.fresh.has(dive.n) && "landed-flash")} data-dive={dive.n} data-fold={open ? "open" : "shut"} data-stale={dive.stale || undefined} />}
    >
      <div className="grid min-w-0" data-no-dive data-dive-head>
        <div className="flex min-w-0 items-center gap-1 pr-1">
          <div role="heading" aria-level={Math.min(6, 3 + depth)} className="min-w-0 flex-1">
            <CollapsibleTrigger
              aria-labelledby={heading}
              aria-describedby={open ? undefined : preview}
              className="group/fold flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              data-dive-toggle
            >
              <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted transition-transform group-data-[panel-open]/fold:rotate-90" />
              <Truncate id={heading} className="max-w-full shrink-0 text-sm font-semibold" data-dive-topic>
                {`Deeper dive: ${topic}`}
              </Truncate>
              {!open && (
                <Truncate id={preview} className="flex-1 text-sm text-fg-muted" data-dive-preview>
                  {plainProse(dive.answer)}
                </Truncate>
              )}
            </CollapsibleTrigger>
          </div>
          {dive.link !== null && <OpenInT3 link={dive.link} name={`dive "${topic}"`} icon data-dive-open />}
          {learn && !layer.settled && <Button size="xs" variant="ghost" onClick={() => learn.open({ dive: dive.n })} data-learn-copy={dive.n}>Personal copy</Button>}
          {!learn && !layer.settled && (
            <Hint label="Remove" side="top" align="end">
              <Button variant="ghost" size="icon-xs" aria-label={`Remove dive: ${topic}`} onClick={(e) => layer.ops.remove(dive, e.currentTarget)} data-dive-remove>
                <Trash2 aria-hidden />
              </Button>
            </Hint>
          )}
        </div>
        {/* Under the topic and not beside it: half a page's width can't hold the topic, the tag and Ask again in one row. */}
        {!layer.settled && dive.stale && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 pr-2 pb-2 pl-8">
            <Tag tone="warning" data-dive-stale>
              Written before the code changed
            </Tag>
            {!learn && canAskAgain && (
              <Button size="xs" aria-label={`Ask again: ${topic}`} onClick={() => layer.ops.again(dive)} data-dive-again>
                Ask again
              </Button>
            )}
          </div>
        )}
      </div>
      <CollapsibleContent className="grid min-w-0 gap-3 px-3 pt-1 pb-3" data-dive-body={dive.n}>
        {dive.diff !== null && <FromDiff spot={dive.diff} />}
        <blockquote className="min-w-0 pl-3 text-sm whitespace-pre-line text-fg-muted wrap-anywhere" data-dive-quote>
          {dive.quote}
        </blockquote>
        <p className="max-w-sheet text-sm/relaxed wrap-anywhere" data-dive-answer>
          <Prose text={dive.answer} />
        </p>
        {dive.detail !== null && <Markdown source={dive.detail} className="max-w-sheet" />}
        {dive.snippets.map((snippet, i) => (
          <div key={i} className="grid min-w-0 gap-2" data-dive-snippet={snippet.file}>
            <div className="flex min-w-0 items-center gap-2">
              <PathText path={snippet.file} className="flex-1" />
              {layer.changed.has(snippet.file) && (
                <Button size="xs" aria-pressed={layer.viewing === snippet.file} onClick={() => layer.ops.diff(snippet.file)} data-diff-open={snippet.file}>
                  Full diff
                </Button>
              )}
            </div>
            <p className="text-sm wrap-anywhere">
              <Prose text={snippet.caption} />
            </p>
            <CodeBox label="When the dive landed" text={snippet.code} />
          </div>
        ))}
        <DiveList nodes={node.nested} depth={depth + 1} />
      </CollapsibleContent>
    </Collapsible>
  );
}

const isLanded = (node: DiveNode): node is DiveNode & { readonly dive: LandedDive } => node.dive.state === "landed";

/** Some dives, one under the other: the landed folds, then the rows of the ones in progress. From the third level the indent stops growing. */
function DiveList({ nodes, depth }: { nodes: readonly DiveNode[]; depth: number }) {
  if (nodes.length === 0) return null;
  return (
    <ul className={cn("grid min-w-0 gap-2", depth >= 2 && "-mx-3")} data-dives>
      {nodes.map((node) => (
        <li key={node.dive.n} className="min-w-0">
          {isLanded(node) ? <DiveFold node={node} depth={depth} /> : node.dive.state === "open" && <DiveRow dive={node.dive} />}
        </li>
      ))}
    </ul>
  );
}

/** The dives at the foot of a section of the item page. It draws nothing when the section has none. */
export function SectionDives({ section }: { section: SectionId }) {
  const layer = useContext(LayerContext);
  return layer === null ? null : <><DiveList nodes={layer.tree.get(section) ?? []} depth={0} /><SourceLinks section={section} /></>;
}

// ---- the layer ----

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

/** The chat that is open: the dive it talks to and where it sits. */
type Chat = {
  /** Its own number, so a chat keeps its box when the server tells it which dive it started. */
  readonly id: number;
  /** Null until the server has answered the start with the dive's number. */
  readonly n: DiveN | null;
  readonly at: Place;
  /** The element in the viewer it sits in, for a dive started from a diff, and null on the item page. */
  readonly surface: HTMLElement | null;
  /** The words it was started from. */
  readonly quote: string;
  /** Why the start failed. */
  readonly failed: string | null;
  readonly closing: boolean;
};

/** How long a chat takes to shrink into its row once the user has answered. */
const SHRINK_MS = 150;
/** How long a fold that just landed keeps its ring. */
const FRESH_MS = 2400;
/** How long the notice that offers Undo stays. */
const UNDO_NOTICE_MS = 6000;

const selectorOf = (n: DiveN): string => `[data-dive-row="${n}"] button, [data-dive="${n}"] [data-dive-toggle]`;

/**
 * The item page's root, and everything about its dives that no one section owns: reading the selection, the pill, the
 * chat that is open, the painted selection, what a screen reader is told, and the notices. The sections draw their own
 * dives through `SectionDives`.
 */
export function DiveLayer({
  api,
  review,
  item,
  act,
  tell,
  refresh,
  showNotice,
  viewing,
  onDiff,
  openFolds,
  onFold,
  diveFolds,
  onComment,
  ref,
  children,
}: {
  api: Api;
  review: ReviewView;
  item: ItemView;
  act: Act;
  /** Sends an action and answers why the server refused it, or null. It raises no notice, since the chat shows the reason. */
  tell: (action: UserAction) => Promise<string | null>;
  /** Reads the item again. */
  refresh: () => void;
  showNotice: (notice: Notice) => void;
  /** The path whose diff of the review the viewer shows. */
  viewing: string | null;
  onDiff: (path: string) => void;
  openFolds: readonly FoldId[];
  onFold: (fold: FoldId, open: boolean) => void;
  /** The rows of Also on file that draw their section's dives, and so open to show one. */
  diveFolds: readonly FoldId[];
  /** Opens a comment's box at the selection. */
  onComment: (from: Commenting) => void;
  ref?: Ref<DiveHandle>;
  children: ReactNode;
}) {
  const page = useRef<HTMLDivElement>(null);
  const dives = item.dives;
  const { tools, dialog, resumeItem } = useLearning({ api, review, refresh, item: item.id, onDiff });
  const paneChat = useContext(ItemChat);
  const selection = useContext(ReadingSelection);
  const [reaction, react] = useState<Reaction>();
  const [note, setNote] = useState<SelectionAnchor>();
  const reviewId = review.review.id;
  const settled = review.review.settledAt !== null;
  const tree = useMemo(() => diveTree(dives), [dives]);
  const changed = useMemo(() => new Set(review.files.map((file) => file.path)), [review.files]);
  const items = useMemo(() => review.items.map((one) => one.id), [review.items]);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const [folds, setFolds] = useState<ReadonlyMap<DiveN, boolean>>(new Map());
  const [fresh, setFresh] = useState<ReadonlySet<DiveN>>(new Set());
  const [say, live] = useSay("data-dive-live");
  /** The dive a notice's Show is on its way to. */
  const [showing, setShowing] = useState<DiveN | null>(null);

  const chatDive = chat === null || chat.n === null ? undefined : dives.find((dive) => dive.n === chat.n);
  const now = useSeconds((chat !== null && chat.n === null && chat.failed === null) || dives.some((dive) => dive.state === "open" && hasClock(dive.phase)));
  /**
   * Why the open chat's dive takes no more words. The chat keeps what the user typed and says this above it. A dive the page
   * leaves out reads as dropped once the page was read after it started, and as still to come before.
   */
  const over =
    chat === null || chat.n === null
      ? null
      : settled
        ? "This review is settled."
        : chatDive?.state === "landed"
          ? "This dive landed before your words were sent."
          : chatDive === undefined && item.lastDive !== null && chat.n <= item.lastDive
            ? "This dive was dropped."
            : null;

  // What the callbacks below read, as it stands now: several run long after the render that made them.
  const state = useRef({ dives, chat, picked, openFolds, onFold, diveFolds, settled, stopped: false });
  state.current = { dives, chat, picked, openFolds, onFold, diveFolds, settled, stopped: over !== null || (chat !== null && chat.failed !== null) };
  const ids = useRef(0);
  /** The dive each start answered with, by chat. */
  const starts = useRef(new Map<number, Promise<DiveN | null>>());
  /** What each start answered, by chat: the dive's number, or why it failed. */
  const answered = useRef(new Map<number, { readonly n: DiveN } | { readonly error: string }>());
  /** The words a chat left before its start answered, by chat. The answer takes them. */
  const held = useRef(new Map<number, string>());
  /** The words of sends that wait for their chat's start, by chat. */
  const early = useRef(new Map<number, readonly string[]>());
  /** What the user left in each dive's box, kept for the review across its items' pages. */
  const drafts = useRef(draftsOf(reviewId));
  /** The words in the open chat's box. */
  const box = useRef("");
  /**
   * The user's messages on their way to T3, by dive: how many of their words the dive showed at the first of them, and each
   * message's key and words. They are said to be sent only once the dive shows them all and T3 has each.
   */
  const sent = useRef(new Map<DiveN, { readonly base: number; readonly out: readonly { readonly key: string; readonly text: string }[] }>());
  /** The keys of messages a landing's notice quoted already, so the answer to their send quotes them no more. */
  const quoted = useRef(new Set<string>());
  /** The dive whose row or chat last held the focus. */
  const focused = useRef<number | null>(null);
  /** The dive to put the focus on once the page shows it. */
  const focusNext = useRef<DiveN | null>(null);
  /** What to do once a dive has left the page. */
  const afterGone = useRef<{ readonly n: DiveN; readonly run: () => void } | null>(null);
  const dismissed = useRef<string | null>(null);
  const offered = useRef(false);

  const focusDive = (n: DiveN): boolean => {
    const el = page.current?.querySelector<HTMLElement>(selectorOf(n));
    el?.focus({ preventScroll: true });
    return el != null;
  };
  /** Where a dive sits, as a sentence names it. */
  const placeOf = (dive: DiveView): string => {
    const parent = dive.parent === null ? undefined : state.current.dives.find((other) => other.n === dive.parent);
    return parent?.state === "landed" ? `the dive "${plainProse(parent.topic)}"` : plainHeading(dive.section, item.content.sections, item.content.story);
  };

  // ---- the chat ----

  /**
   * Keeps the words a chat leaves for its dive. A chat whose start has not answered yet holds them for the answer. No
   * dive takes the words of a chat whose start failed, so a notice quotes them.
   */
  const keep = (open: Chat, words: string) => {
    const start = open.n !== null ? { n: open.n } : answered.current.get(open.id);
    if (start === undefined) held.current.set(open.id, words);
    else if ("n" in start) {
      // A page the user left may have put a refused send's words there since the chat opened.
      const kept = drafts.current.get(start.n);
      drafts.current.set(start.n, { item: item.id, text: kept === undefined ? words : `${kept.text}\n${words}` });
    }
    else showNotice({ title: failedTitle("dive"), detail: `${start.error}\n${words}` });
  };
  const closeChat = (why: Closed) => {
    const open = state.current.chat;
    if (open === null || open.closing) return;
    paint("dive", null);
    const holder = find("[data-dive-chat]");
    // A control that went while it held the focus dropped it on the page, which still counts as in the chat.
    const inside = holder?.contains(focusedIn(holder)) === true || (adrift(holder) && focused.current === open.n);
    const words = why === "tuck" ? box.current : "";
    if (words !== "") keep(open, words);
    // The focus goes to the dive's row, or to its fold once it has landed, and nothing scrolls. A chat in the viewer
    // gives it back to the diff the user was reading, since the row may sit in a fold they have shut.
    if (inside && open.surface !== null) open.surface.closest<HTMLElement>("[data-viewer-body]")?.focus({ preventScroll: true });
    else if (open.n !== null && inside && !focusDive(open.n)) focusNext.current = open.n;
    box.current = "";
    if (why === "answered" && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setChat({ ...open, closing: true });
      setTimeout(() => setChat((at) => (at?.id === open.id ? null : at)), SHRINK_MS);
    } else setChat(null);
  };
  const openChat = (n: DiveN | null, quote: string, at: Place, surface: HTMLElement | null = null) => {
    const open = state.current.chat;
    if (open !== null && box.current !== "") keep(open, box.current);
    const next: Chat = { id: ++ids.current, n, at, surface, quote, failed: null, closing: false };
    // While the chat is open its box holds the dive's words, so the draft goes into it.
    box.current = n === null ? "" : (drafts.current.get(n)?.text ?? "");
    if (n !== null) drafts.current.delete(n);
    setChat(next);
    return next;
  };
  // Leaving the item takes this layer away. The words in the open chat's box wait as its dive's draft, and an answer that
  // comes after finds no chat open, so its words go to a draft and a notice too.
  useEffect(
    () => () => {
      const open = state.current.chat;
      if (open !== null && box.current !== "") keep(open, box.current);
      state.current = { ...state.current, chat: null };
    },
    [],
  );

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
    paint("dive", from.words);
    unselect(from);
    setPicked(null);
    const frame = from.surface ?? page.current;
    if (!frame) return;
    const open = openChat(null, from.quote, placeUnder(boxOf(from), frame), from.surface);
    const body: DiveFrom =
      from.diff !== null
        ? { kind: "diff", item: item.id, diff: from.diff, quote: from.quote }
        : from.target.parent === null
          ? { kind: "section", item: item.id, section: from.target.section, quote: from.quote }
          : { kind: "dive", parent: from.target.parent, quote: from.quote };
    starts.current.set(
      open.id,
      api.startDive(reviewId, body).then((result) => {
        const still = state.current.chat?.id === open.id;
        const words = held.current.get(open.id);
        held.current.delete(open.id);
        if (result.ok) {
          const n = result.data.dive;
          answered.current.set(open.id, { n });
          if (words !== undefined) drafts.current.set(n, { item: item.id, text: words });
          if (still) setChat((at) => (at?.id === open.id ? { ...at, n } : at));
          refresh();
          return n;
        }
        const error = result.error.message;
        answered.current.set(open.id, { error });
        if (still) setChat((at) => (at?.id === open.id ? { ...at, failed: error } : at));
        // An open chat takes back the words it sent. One that is gone can't, so the notice quotes them with what it held.
        const lost = [...(still ? [] : (early.current.get(open.id) ?? [])), ...(words === undefined ? [] : [words])];
        if (!still || words !== undefined) showNotice({ title: failedTitle("dive"), detail: [error, ...lost].join("\n") });
        return null;
      }),
    );
  };

  const send = async (open: Chat, text: string, replyTo: number | null): Promise<string | null> => {
    // Words sent before the start answered wait here for the dive's number.
    if (open.n === null) early.current.set(open.id, [...(early.current.get(open.id) ?? []), text]);
    const n = open.n ?? (await starts.current.get(open.id)) ?? null;
    early.current.delete(open.id);
    if (n === null) return "The dive didn't start, so these words were not sent.";
    const action: UserAction = { kind: "answer_dive", dive: n, key: crypto.randomUUID(), text, replyTo };
    // Each send joins the ones on their way, so a second send made before the view shows the first is waited for too.
    // Only words are counted, since a Retry of a lost thread takes the agent's questions and the retries away.
    const dive = state.current.dives.find((other) => other.n === n);
    const shows = dive?.state === "open" ? dive.turns.filter((turn) => turn.kind === "words").length : 0;
    const before = sent.current.get(n);
    sent.current.set(n, { base: before?.base ?? shows, out: [...(before?.out ?? []), { key: action.key, text }] });
    const refused = await tell(action);
    const told = quoted.current.delete(action.key);
    if (refused === null) return null;
    const left = sent.current.get(n);
    if (left !== undefined) {
      const out = left.out.filter((one) => one.key !== action.key);
      if (out.length === 0) sent.current.delete(n);
      else sent.current.set(n, { ...left, out });
    }
    // The landing's notice quoted these words already.
    if (told) return refused;
    // A chat the user closed while its send was on the way can't take the words back, so the notice quotes them. A dive that
    // still takes words keeps them as its draft too, unless the user has its chat open again, whose box would write over it.
    if (state.current.chat?.id !== open.id) {
      const live = state.current.dives.some((other) => other.n === n && other.state === "open");
      if (live && state.current.chat?.n !== n) {
        const kept = drafts.current.get(n);
        drafts.current.set(n, { item: item.id, text: kept === undefined ? text : `${text}\n${kept.text}` });
      }
      showNotice({ title: failedTitle(action), detail: `${refused}\n${text}` });
    }
    return refused;
  };

  /** Hands the selection to the chain layer, with the chat tucked away so only one box is open at a time. */
  const comment = (from: Picked) => {
    if (state.current.chat !== null) closeChat("tuck");
    const box = boxOf(from);
    unselect(from);
    setPicked(null);
    onComment({ section: from.target.section, diff: from.diff, quote: from.quote, box, surface: from.surface, words: from.words });
  };

  // ---- what the rows and folds do ----

  const leave = (n: DiveN, from: HTMLElement) => {
    const li = from.closest("li");
    const beside = li?.nextElementSibling ?? li?.previousElementSibling ?? null;
    const scope = li?.parentElement?.parentElement?.closest("[data-dive-body], [data-section]") ?? null;
    afterGone.current = {
      n,
      run: () => {
        const next = beside?.isConnected === true ? beside.querySelector<HTMLElement>("[data-dive-toggle], button") : null;
        const head = scope?.matches("[data-dive-body]") === true ? scope.closest("[data-dive]")?.querySelector<HTMLElement>("[data-dive-toggle]") : (scope?.querySelector<HTMLElement>("[data-fold-toggle], [data-section-heading]") ?? scope?.closest("section")?.querySelector<HTMLElement>("[data-section-heading]"));
        (next ?? head)?.focus({ preventScroll: true });
      },
    };
  };
  const ops: Ops = {
    chat: (dive, row) => {
      if (state.current.chat?.n === dive.n) return closeChat("tuck");
      const open = state.current.chat;
      if (open !== null) closeChat("tuck");
      if (page.current !== null) openChat(dive.n, dive.quote, placeUnder(row.getBoundingClientRect(), page.current));
    },
    retry: (dive) => void act({ kind: "retry_dive", dive: dive.n, key: crypto.randomUUID() }),
    discard: (dive, from) => {
      drafts.current.delete(dive.n);
      leave(dive.n, from);
      void act({ kind: "drop_dive", dive: dive.n }).then((ok) => {
        if (!ok && afterGone.current?.n === dive.n) afterGone.current = null;
      });
    },
    remove: (dive, from) => {
      const topic = plainProse(dive.topic);
      const nested = nestedIn(state.current.dives, dive.n);
      leave(dive.n, from);
      void act({ kind: "remove_dive", dive: dive.n }).then((ok) => {
        if (!ok) {
          if (afterGone.current?.n === dive.n) afterGone.current = null;
          return;
        }
        say(`Removed ${topic}. Undo is available.`);
        showNotice({
          title: nested === 0 ? `Removed "${topic}"` : `Removed "${topic}" and ${nested} dive${nested === 1 ? "" : "s"} nested in it`,
          detail: "Undo puts it back as it was.",
          tone: "success",
          ms: UNDO_NOTICE_MS,
          action: {
            label: "Undo",
            run: () =>
              void act({ kind: "restore_dive", dive: dive.n }).then((back) => {
                if (!back) return;
                focusNext.current = dive.n;
                say(`Put back ${topic}.`);
              }),
          },
        });
      });
    },
    again: (dive) =>
      void api.startDive(reviewId, { kind: "again", dive: dive.n }).then((result) => {
        if (result.ok) refresh();
        else showNotice({ title: failedTitle("ask_again"), detail: result.error.message });
      }),
    fold: (n, open) => setFolds((before) => new Map(before).set(n, open)),
    diff: onDiff,
  };

  /** Brings a dive's row into view and opens its chat: the way on from the notice about a question. */
  const show = (n: DiveN) => {
    const all = state.current.dives;
    const dive = all.find((other) => other.n === n);
    if (dive === undefined) return;
    const fold = state.current.diveFolds.find((id) => id === dive.section);
    if (fold !== undefined && !state.current.openFolds.includes(fold)) state.current.onFold(fold, true);
    setFolds((before) => {
      const next = new Map(before);
      for (let up = dive.parent; up !== null; up = all.find((other) => other.n === up)?.parent ?? null) next.set(up, true);
      return next;
    });
    setShowing(n);
  };
  useLayoutEffect(() => {
    if (showing === null) return;
    const dive = dives.find((other) => other.n === showing);
    if (dive?.state !== "open") return setShowing(null);
    const row = page.current?.querySelector<HTMLElement>(`[data-dive-row="${showing}"]`);
    if (row == null || page.current === null) return;
    row.scrollIntoView({ block: "center" });
    if (chat?.n !== dive.n) openChat(dive.n, dive.quote, placeUnder(row.getBoundingClientRect(), page.current));
    setShowing(null);
  });

  // ---- what changed under the user ----

  /** Takes the drafts no dive takes now. Words left in a tucked chat whose dive takes no more would have nowhere to show. */
  const takeStranded = (): Map<DiveN, string> => {
    const left = new Map<DiveN, string>();
    for (const n of stranded(drafts.current, { item: item.id, items, settled, dives, last: item.lastDive })) {
      left.set(n, drafts.current.get(n)?.text ?? "");
      drafts.current.delete(n);
    }
    return left;
  };
  const before = useRef<readonly DiveView[] | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = dives;
    const left = takeStranded();
    const tellLeft = () => {
      if (left.size > 0) showNotice({ title: ENDED_TITLE, detail: [...left.values()].join("\n") });
    };
    if (was === null) return tellLeft();
    const outBefore = new Map(sent.current);
    for (const [n, { base, out }] of sent.current) {
      const dive = dives.find((other) => other.n === n);
      const words = dive?.state === "open" ? dive.turns.filter((turn) => turn.kind === "words") : [];
      if (dive?.state !== "open" || words.some((turn) => turn.delivery.state === "failed")) sent.current.delete(n);
      // The words count only once every message on its way is among them, and an earlier one T3 took says nothing of them.
      else if (words.length >= base + out.length && words.every((turn) => turn.delivery.state === "sent")) {
        sent.current.delete(n);
        say(`Sent. The dive waits at the foot of ${placeOf(dive)}.`);
      }
    }
    for (const news of diveNews(was, dives)) {
      const { dive } = news;
      if (news.kind === "landed") {
        // A landing takes the dive's log and its chat with it, so words that never reached the agent would go without a word to the user.
        const earlier = was.find((other) => other.n === dive.n);
        const shownWords = earlier?.state === "open" ? earlier.turns.filter((turn) => turn.kind === "words") : [];
        const waiting = shownWords.filter((turn) => turn.delivery.state !== "sent");
        // Messages on their way that no view showed yet went with the landing as well. They are the last ones sent.
        const out = outBefore.get(dive.n);
        const missing = out === undefined ? 0 : Math.min(out.out.length, Math.max(0, out.base + out.out.length - shownWords.length));
        const unseen = out === undefined ? [] : out.out.slice(out.out.length - missing);
        for (const one of unseen) quoted.current.add(one.key);
        // An open chat keeps its own box, and says why it takes no more. A tucked one's words are quoted with the rest.
        const draft = left.get(dive.n);
        left.delete(dive.n);
        const missed = missedLanding(waiting, unseen.map((one) => one.text), draft);
        say(`The dive landed: ${plainProse(news.dive.topic)}.${missed?.line ?? ""}`);
        if (missed !== null) showNotice({ title: missed.title, detail: missed.detail });
        setFresh((set) => new Set(set).add(dive.n));
        setTimeout(() => setFresh((set) => new Set([...set].filter((n) => n !== dive.n))), FRESH_MS);
        // The row the focus was on is gone, and its fold takes the focus in its place.
        if (focused.current === dive.n && adrift(page.current)) focusDive(dive.n);
      } else if (news.kind === "trouble") say(phaseLine(news.dive, Date.now()).text);
      else if (news.dive.phase.kind === "asked") {
        const { question } = news.dive.phase;
        const words = plainProse(question.text);
        if (state.current.chat?.n === dive.n) {
          say(`The agent asks: ${words}${/[.?!]$/.test(words) ? "" : "."}${question.options.length > 0 ? ` Options: ${question.options.join(", ")}.` : ""}`);
          continue;
        }
        say(`A dive in ${plainHeading(dive.section, item.content.sections, item.content.story)} has a question.`);
        if (inView(page.current?.querySelector(`[data-dive-row="${dive.n}"]`))) continue;
        showNotice({ title: `A dive in ${plainHeading(dive.section, item.content.sections, item.content.story)} has a question`, detail: words, tone: "info", ms: NEWS_MS, action: { label: "Show", run: () => show(dive.n) } });
      }
    }
    tellLeft();
  }, [dives]);
  // A settle, or an item the review no longer has, ends dives this page doesn't draw.
  useEffect(() => {
    const left = takeStranded();
    if (left.size > 0) showNotice({ title: ENDED_TITLE, detail: [...left.values()].join("\n") });
  }, [items, settled]);

  // The focus that waits for the page: on a dive once it shows, or off one once it is gone.
  useLayoutEffect(() => {
    if (focusNext.current !== null && focusDive(focusNext.current)) focusNext.current = null;
    const gone = afterGone.current;
    if (gone !== null && !dives.some((dive) => dive.n === gone.n)) {
      afterGone.current = null;
      gone.run();
    }
  });

  // A note on words in the Diff is written over the Diff, wherever that stands.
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
    if (chat?.surface != null && !chat.surface.isConnected) closeChat("tuck");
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
      // A press outside the chat tucks it away, and its words stay. A chat that can send no more keeps them on screen.
      const open = state.current.chat;
      const el = isElement(e.target) ? e.target : null;
      if (open === null || el === null || el.closest("[data-dive-chat], [data-slot='toast']") !== null) return;
      if (open.n !== null && el.closest(`[data-dive-row="${open.n}"]`) !== null) return;
      if (!state.current.stopped || box.current === "") closeChat("tuck");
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
  }, [settled, review.privateRuntime, review.ownership]);
  // A screen reader is told once on each item page that a selection can start a dive or a comment.
  useEffect(() => {
    if (picked === null || offered.current) return;
    offered.current = true;
    const learn = review.privateRuntime ? "D to cite in Chat" : "D to learn";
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

  const layer: Layer = { tree, dives, settled, now, chatOn: chat?.n ?? null, folds, fresh, changed, viewing, ops };

  return (
    <div
      ref={page}
      className="relative grid min-w-0 gap-4"
      onFocus={(e) => {
        const holder = e.target.closest<HTMLElement>("[data-dive-row], [data-dive-chat]");
        const n = Number(holder?.dataset.diveRow ?? holder?.dataset.diveChat ?? "");
        focused.current = holder === null || Number.isNaN(n) || n === 0 ? null : n;
      }}
      data-item-page={item.id}
    >
      <LayerContext.Provider value={layer}><LearnContext.Provider value={tools}>{children}</LearnContext.Provider></LayerContext.Provider>
      {dialog}
      {reaction && !settled && <Feedback api={api} review={review} item={item} reaction={reaction} close={() => react(undefined)}
        onSave={() => showNotice({title:"Saved in Reading settings", detail:"", tone:"info", ms:2500})} />}
      {note && !settled && <OwnerWindow value={noteIn}><NoteDialog about={note} host={{ api, review, tell, refresh, showNotice }} close={() => setNote(undefined)} /></OwnerWindow>}
      {picked !== null && !settled && where(<SelectionPill suggests={review.privateRuntime} onRate={review.privateRuntime && !picked.surface ? vote => {
        react({ vote, quote:picked.quote });
        selection.current = picked.words;
        unselect(picked);
        setPicked(null);
      } : undefined} picked={picked} onStart={() => begin(picked)} onNote={tools ? () => takeNote(picked) : undefined} onComment={() => comment(picked)} />, picked.surface)}
      {chat !== null &&
        where(
        <DiveChat
          key={chat.id}
          dive={chatDive?.state === "open" ? chatDive : null}
          quote={chat.quote}
          at={chat.at}
          now={now}
          draft={box.current}
          closing={chat.closing}
          over={over}
          failed={chat.failed}
          onDraft={(text) => {
            // A send that answers after its chat was replaced writes nothing here. The layer kept its words as that dive's draft.
            if (state.current.chat?.id === chat.id) box.current = text;
          }}
          onSend={(text, replyTo) => send(chat, text, replyTo)}
          onRetry={() => chatDive?.state === "open" && ops.retry(chatDive)}
          onDiscard={() => {
            if (chatDive?.state !== "open") return;
            drafts.current.delete(chatDive.n);
            const button = page.current?.querySelector<HTMLElement>(`[data-dive-row="${chatDive.n}"] button`);
            closeChat("discard");
            if (button == null) void act({ kind: "drop_dive", dive: chatDive.n });
            else ops.discard(chatDive, button);
          }}
          onClose={closeChat}
          say={say}
        />,
          chat.surface,
        )}
      {live}
    </div>
  );
}
