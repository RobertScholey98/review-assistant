import { createContext, useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ItemId } from "../../core/types";
import { activeArticle, PASSAGE_RESTORED, useFlowPosition } from "../chapter/useChapter";
import type { Page } from "../ReviewWorkspace";
import type { PaneSlots } from "../panes/PaneRow";
import type { ViewerState } from "../Viewer";
import { adrift, find, focused, isHTMLElement, mainWindow, paintWords } from "../panes/windows";
import { TrackedMap } from "./TrackedMap";
import { offset, record, type Route } from "./state";
import type { ReviewMemory } from "./storage";

function positions<T>(memory: ReviewMemory, field: string, read: (value: unknown) => T | null) {
  const map = new TrackedMap<string, T>();
  map.limit = 256;
  const rows = memory.fields[field];
  if (Array.isArray(rows)) for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== "string") continue;
    const value = read(row[1]);
    if (value !== null) map.set(row[0], value);
  }
  map.changed = () => memory.patch({ [field]: [...map] });
  return map;
}

export function useFilePositions(memory: ReviewMemory, writing: boolean) {
  const [map] = useState(() => positions<[number, number]>(memory, "files", (p) =>
    Array.isArray(p) && offset(p[0]) && offset(p[1]) ? [p[0], p[1]] : null));
  const ref = useRef<Map<string, [number, number]>>(map);
  // Temporary line wrapping and horizontal panning still fire the viewer's
  // scroll events. Keep them out of the saved positions, even on app close.
  useLayoutEffect(() => {
    if (!writing) return;
    ref.current = new Map(map);
    return () => { ref.current = map; };
  }, [map, writing]);
  return ref;
}

type Passage = { top: number; anchor?: string; within?: number; revision?: number; width?: number };

function passage(value: unknown): Passage | null {
  const { top, anchor, within, revision, width } = record(value);
  if (!offset(top)) return null;
  return typeof anchor === "string" && offset(within) && offset(revision) && offset(width)
    ? { top, anchor, within, revision, width } : { top };
}

const anchors = (pane: HTMLElement) => [...pane.querySelectorAll<HTMLElement>("[data-section], [data-comment-row]")];
const anchorKey = ({ dataset }: HTMLElement) => dataset.section ?? "comment:" + dataset.commentRow;

/** Use exact pixels on an unchanged page, a section and its offset when the words or measure change. */
function capture(pane: HTMLElement, revision: number): Passage {
  const top = Math.max(0, pane.scrollTop);
  const start = pane.getBoundingClientRect().top;
  const el = anchors(pane).findLast((el) => el.offsetHeight && el.getBoundingClientRect().top <= start);
  return el ? { top, revision, width: pane.clientWidth, anchor: anchorKey(el), within: start - el.getBoundingClientRect().top } : { top };
}

type Bounds = Pick<DOMRect, "top" | "bottom">;
type Title = { heading: Element; inset: number };
type Citation = { button: HTMLElement; y: number; title?: Title };

// The selection toolbar clears the browser selection to let the editor take
// focus. Retain just the ranges it read (one side of a split diff).
export const ReadingSelection = createContext<RefObject<readonly Range[]>>({ current: [] });

/** What a writing sheet was opened from, and the document it opened over. */
type WritingOrigin = { words: readonly Range[]; trigger: Element | null; document: Document };

export function useWritingOrigin() {
  const selection = useRef<readonly Range[]>([]);
  const [origin, setOrigin] = useState<WritingOrigin>();
  const mount = useCallback((trigger: Element | null, document: Document) => {
    const words = selection.current;
    setOrigin({ words, trigger: words.length ? null : trigger, document });
    paintWords("writing", words);
    return () => {
      selection.current = [];
      setOrigin(undefined);
      paintWords("writing", []);
    };
  }, []);
  return { selection, mount, origin };
}

function visibleTitle(root: Element, frame: Bounds): Title | undefined {
  const heading = root.querySelector("[data-item-head] h1");
  const box = heading?.getBoundingClientRect();
  if (heading && box?.height && box.top >= frame.top && box.bottom <= frame.bottom) {
    return { heading, inset: box.top - frame.top };
  }
}

/** Preserve a visible title through reflow when the passage fits below it.
 * Further down, keep the passage on its line, adjusting only if that would
 * slice through a heading at the top of the pane. */
export function passageOffset(frame: Bounds, passage: Bounds, by: number, headings: Bounds[], title?: Bounds, inset = 12) {
  const min = passage.bottom - frame.bottom;
  const max = passage.top - frame.top;
  if (min > max) return by;
  if (title && title.top - frame.top >= min) return Math.max(min, Math.min(max, title.top - frame.top - inset));
  const edge = frame.top + by;
  const cut = headings.find(h => h.top < edge && h.bottom > edge);
  if (!cut) return by;
  if (cut.top - frame.top >= min) return Math.max(min, cut.top - frame.top - 12);
  return Math.min(max, cut.bottom - frame.top + 8);
}

function alignPassage(pane: HTMLElement, target: HTMLElement, by: number, title?: Title) {
  const root = activeArticle(pane) ?? pane;
  const headings = [...root.querySelectorAll("h1, h2, h3")].map(el => el.getBoundingClientRect()).filter(box => box.height > 1);
  const heading = title && root.contains(title.heading) ? title.heading.getBoundingClientRect() : undefined;
  const offset = Math.min(by, pane.scrollHeight - pane.clientHeight - pane.scrollTop);
  pane.scrollTop += passageOffset(pane.getBoundingClientRect(), target.getBoundingClientRect(), offset, headings, heading, title?.inset);
}

/** Closing returns to the original citation position, including an
 * intentional partial scroll. Only opening can tidy up the heading. */
export function alignCitation(pane: HTMLElement, button: HTMLElement, y: number, opening?: { title?: Title }) {
  const frame = pane.getBoundingClientRect();
  const box = button.getBoundingClientRect();
  if (!box.height || !pane.contains(button)) return;
  const target = Math.max(frame.top, Math.min(y, frame.bottom - box.height));
  if (opening) alignPassage(pane, button, box.top - target, opening.title);
  else pane.scrollTop += box.top - target;
}

/** Centre the addressed exchange, including intervening messages. A reply
 * too tall to fit starts at its heading, with the link back in view. */
export function conversationOffset(frame: Bounds, reply: Bounds, originals: Bounds[], heading?: Bounds, remaining = Infinity) {
  const height = frame.bottom - frame.top;
  const first = Math.min(reply.top, ...originals.filter(box => reply.bottom - box.top <= height).map(box => box.top));
  const spare = height - (reply.bottom - first);
  const centre = Math.min(remaining, first - frame.top - (spare < 0 ? 12 : spare / 2));
  if (!heading || heading.bottom <= frame.top + centre || heading.top >= frame.top + centre) return centre;
  // Don't leave a sliver of the Comments heading. Include it when possible,
  // otherwise use the space between the heading and the first message.
  if (reply.bottom - heading.top <= height) return Math.max(reply.bottom - frame.bottom, heading.top - frame.top - 12);
  return Math.min(first, heading.bottom + 8) - frame.top;
}

/** On a jump to a reply, the stale-code warning can be the first thing
 * left in view. Keep its explanation and actions together when they fit. */
export function alignConversation(pane: HTMLElement, comments: Element | null, reply: Bounds, originals: Bounds[], includeHeading = false) {
  const frame = pane.getBoundingClientRect();
  const heading = comments?.querySelector("[data-section-title], h2")?.getBoundingClientRect();
  const remaining = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  const context = includeHeading && heading ? [...originals, heading] : originals;
  const by = conversationOffset(frame, reply, context, heading, remaining);
  const warning = comments?.closest("[data-item-page]")?.querySelector('[data-slot="callout"][data-banner]')?.getBoundingClientRect();
  pane.scrollTop += warning && warning.top < reply.top && reply.bottom - warning.top <= frame.height
    ? passageOffset(frame, reply, by, [warning]) : by;
}

export function revealEntry(pane: HTMLElement, entry: HTMLElement) {
  entry.focus({ preventScroll: true });
  const comments = entry.closest("[data-comments]");
  const chain = entry.dataset.chainSeq?.split("-")[0];
  const log = entry.closest("[role=log]");
  const originals = [...entry.querySelectorAll<HTMLElement>("[data-answer-to]")].flatMap(link => {
    const original = log?.querySelector<HTMLElement>(`[data-chain-seq="${chain}-${link.dataset.answerTo}"]`);
    return original?.offsetHeight ? [original.getBoundingClientRect()] : [];
  });
  alignConversation(pane, comments, entry.getBoundingClientRect(), originals);
}

/** Neighbours can wrap to very different heights in the temporary column.
 * Keep the block being read in sight, falling back to the current article. */
function readingAnchor(pane: HTMLElement | null, origin?: WritingOrigin) {
  const trigger = origin?.trigger;
  if (pane && isHTMLElement(trigger) && pane.contains(trigger) && trigger.matches("button")) {
    const y = trigger.getBoundingClientRect().top;
    const title = visibleTitle(activeArticle(pane) ?? pane, pane.getBoundingClientRect());
    return () => alignCitation(pane, trigger, y, { title });
  }
  if (!pane?.clientHeight || !pane.scrollTop) return;
  const frame = pane.getBoundingClientRect();
  const middle = frame.top + frame.height / 2;
  const article = activeArticle(pane);
  const title = visibleTitle(article ?? pane, frame);
  const blocks = (article ?? pane).querySelectorAll<HTMLElement>("[data-section], [data-comment-row], [data-chain-seq], figure");
  const target = [...blocks].findLast(el => {
    const box = el.getBoundingClientRect();
    return box.top <= middle && middle <= box.bottom;
  }) ?? article;
  if (!target) return;
  const offset = target.getBoundingClientRect().top - frame.top;
  return () => {
    if (!pane.contains(target) || !target.offsetHeight) return;
    const box = target.getBoundingClientRect();
    const space = pane.clientHeight - box.height;
    const top = space < 0 ? offset : Math.max(0, Math.min(offset, space));
    alignPassage(pane, target, box.top - pane.getBoundingClientRect().top - top, title);
  };
}

/** Keep the chosen words in view after wrapping, even when the reviewer
 * narrows the sheet again. Scroll the owning pane only, never the window. */
function selectionAnchor(pane: HTMLElement, words: readonly Range[]) {
  const first = words[0]!;
  const last = words.at(-1)!;
  const offset = first.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  const title = visibleTitle(activeArticle(pane) ?? pane, pane.getBoundingClientRect());
  return () => {
    if (!pane.contains(first.startContainer) || !pane.clientHeight) return;
    const a = first.getBoundingClientRect();
    const b = last.getBoundingClientRect();
    const frame = pane.getBoundingClientRect();
    const controls = pane.querySelector<HTMLElement>("[data-inspection-controls]");
    const inset = controls ? controls.offsetHeight + 8 : 0;
    const top = Math.max(inset, Math.min(offset, pane.clientHeight - (b.bottom - a.top)));
    const by = a.top - frame.top - top;
    pane.scrollTop += title && pane.contains(title.heading)
      ? passageOffset(frame, { top: a.top, bottom: b.bottom }, by, [], title.heading.getBoundingClientRect(), title.inset)
      : by;
    if (pane.scrollWidth > pane.clientWidth) {
      const line = first.startContainer.parentElement?.closest("[data-diff-line]");
      const gutter = line?.previousElementSibling?.getBoundingClientRect().width ?? 0;
      const room = pane.clientWidth - gutter;
      const left = frame.left + gutter;
      if (a.left < left || Math.max(a.right, b.right) > left + room) {
        pane.scrollLeft += a.left - left - Math.max(0, (room - (Math.max(a.right, b.right) - a.left)) / 2);
      }
    }
  };
}

function usePassages(memory: ReviewMemory, scroller: RefObject<HTMLDivElement | null>, page: Page, revision: number, inspecting: boolean, ready: boolean, restored: Route["restored"]) {
  const [places] = useState(() => positions(memory, "passages", passage));
  const key = page.kind === "item" ? "item:" + page.item : page.kind === "comments" ? "comments:" + page.filter : "overview";
  const location = key + (inspecting ? ":split" : ":reading");
  // A navigation key or citation click can precede the browser's scroll
  // event. Snapshot the outgoing document while its geometry is still live.
  const remember = useCallback(() => {
    const pane = scroller.current;
    if (ready && pane?.isConnected && pane.clientHeight) places.set(location, capture(pane, revision));
  }, [ready, scroller, places, location, revision]);
  const citation = useRef<Citation | null>(null);
  const previous = useRef<string | null>(null);
  const used = useRef<Route["restored"]>(undefined);
  useLayoutEffect(() => {
    const pane = scroller.current;
    if (!ready || !pane) return;
    const was = previous.current;
    previous.current = key;
    // The Home card and Next button unmount during navigation. Give their
    // keyboard users a place to continue without taking focus from a draft,
    // a sidebar row, a restored comment or an open inspection.
    if (!pane.hasAttribute("tabindex")) pane.tabIndex = -1;
    // Letter navigation can leave focus on the old row, now off screen.
    const oldRow = focused(pane)?.matches("[data-item-row]:not([aria-current])");
    if (was !== key && (adrift(pane) || oldRow) && !find("[role=dialog]")) {
      pane.focus({ preventScroll: true });
    }
    const back = restored && restored !== used.current ? restored.top : undefined;
    used.current = restored;
    // An explicit citation wins over an older split position, including a
    // still unreachable offset that the resize observer would otherwise retry.
    const saved = inspecting && citation.current ? undefined : places.get(location);
    const top = back ?? saved?.top ?? (was === key ? pane.scrollTop : 0);
    let restoring = true;
    const resize = new ResizeObserver(restore);
    function restore() {
      if (!pane || !restoring) return;
      const anchor = back === undefined && saved?.anchor && (revision !== saved.revision || pane.clientWidth !== saved.width)
        ? anchors(pane).find((el) => anchorKey(el) === saved.anchor) : null;
      const target = anchor ? pane.scrollTop + anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top + (saved?.within ?? 0) : top;
      pane.scrollTop = target;
      if (Math.abs(target - pane.scrollTop) <= 1) stop();
    }
    function stop() {
      restoring = false;
      resize.disconnect();
    }
    // Images and expanding folds can make a saved offset reachable only after the first layout.
    if (pane.firstElementChild) resize.observe(pane.firstElementChild);
    restore();
    const onScroll = () => { if (!restoring) remember(); };
    // A return supersedes even an unreachable Back offset awaiting resize.
    const returned = () => { stop(); remember(); };
    pane.addEventListener(PASSAGE_RESTORED, returned);
    pane.addEventListener("scroll", onScroll);
    pane.addEventListener("wheel", stop);
    pane.addEventListener("pointerdown", stop);
    pane.addEventListener("keydown", stop);
    window.addEventListener("pagehide", onScroll, true);
    return () => {
      pane.removeEventListener(PASSAGE_RESTORED, returned);
      pane.removeEventListener("scroll", onScroll);
      pane.removeEventListener("wheel", stop);
      pane.removeEventListener("pointerdown", stop);
      pane.removeEventListener("keydown", stop);
      window.removeEventListener("pagehide", onScroll, true);
      stop();
    };
  }, [memory, scroller, key, location, ready, revision, restored, places, remember, inspecting]);
  return { remember, citation };
}

/** Single pages keep separate split and reading positions. Continuous
 * chapters follow an article instead. Snapshot either before navigation,
 * while the current content and its final scroll offset are still available. */
export function useReadingPosition({
  memory, scroller, page, revision, viewer, ready, restored, flowId, followArticle, slots, room, sheet, aside, origin,
}: {
  memory: ReviewMemory;
  scroller: RefObject<HTMLDivElement | null>;
  page: Page;
  revision: number;
  viewer: ViewerState | null;
  ready: boolean;
  restored: Route["restored"];
  flowId: ItemId | null;
  followArticle: (item: ItemId) => void;
  slots: PaneSlots;
  /** The width the page's own row was last laid out in. */
  room: number;
  sheet: boolean;
  /** The sheet is over another window than the page, which then keeps its width and can still be read. */
  aside: boolean;
  origin?: WritingOrigin;
}) {
  // Snapshot the original layout before lending space to a modal. The
  // temporary column must never persist a scroll or select another article.
  const [held, hold] = useState<{
    page: Page; viewer: ViewerState | null; top?: number; align?: () => void;
    code: boolean; aside: boolean; origin?: WritingOrigin;
    file?: { pane: HTMLElement; top: number; left: number };
  }>();
  const inspecting = viewer !== null;
  const suspended = sheet && !!held;
  const { remember, citation } = usePassages(memory, scroller, page, revision, inspecting, ready && (!suspended || aside), restored);
  const selectArticle = useFlowPosition(memory, scroller, suspended && !aside ? null : flowId, followArticle, inspecting);
  const rememberPassage = useCallback(() => {
    const article = activeArticle(scroller.current);
    if (article && flowId) selectArticle(article, flowId);
    else remember();
  }, [remember, flowId, selectArticle, scroller]);
  useLayoutEffect(() => {
    if (sheet && !held) {
      rememberPassage();
      const pane = slots.diff.querySelector<HTMLElement>("[data-viewer-body]");
      const words = origin?.words ?? [];
      const start = words[0]?.startContainer;
      const code = !!start && !!pane?.contains(start);
      const source = code ? pane : scroller.current;
      const align = start && source?.contains(start) ? selectionAnchor(source, words) : aside ? undefined : readingAnchor(scroller.current, origin);
      hold({ page, viewer, top: scroller.current?.scrollTop, align, code, aside, origin,
        file: pane ? { pane, top: pane.scrollTop, left: pane.scrollLeft } : undefined });
    } else if (!sheet && held) {
      hold(undefined);
      if (page !== held.page || viewer !== held.viewer) return;
      if (scroller.current && !held.aside && held.top !== undefined) scroller.current.scrollTop = held.top;
      const file = held.file;
      if (file?.pane.isConnected) {
        file.pane.scrollTop = file.top;
        file.pane.scrollLeft = file.left;
      }
      // Let the focus scope release the workspace before returning. Selection
      // pills disappear on use, so return to the pane that owned the words.
      if (held.origin) {
        const target = held.code ? file?.pane : scroller.current;
        const trigger = held.origin.trigger;
        queueMicrotask(() => {
          if (!target?.isConnected || !adrift(target) || find("[role=dialog]")) return;
          if (isHTMLElement(trigger) && trigger.isConnected) trigger.focus({ preventScroll: true });
          if (adrift(target)) target.focus({ preventScroll: true });
        });
      }
    }
  }, [sheet, aside, held, rememberPassage, scroller, slots, page, viewer, origin]);
  useLayoutEffect(() => {
    const pane = held?.code ? held.file?.pane : scroller.current;
    if (!suspended || !pane || !held.align || page !== held.page) return;
    held.align();
    const resize = new ResizeObserver(held.align);
    resize.observe(pane);
    return () => resize.disconnect();
  }, [suspended, held, scroller, page]);
  const viewerOrigin = useRef<HTMLElement | null>(null);
  const flowReturn = useRef<Citation & { top: number } | null>(null);
  const rememberOrigin = useCallback((from?: HTMLElement) => {
    const active = focused();
    const button = from ?? (isHTMLElement(active) ? active : null);
    viewerOrigin.current = button;
    flowReturn.current = null;
    citation.current = null;
    if (inspecting) return;
    rememberPassage();
    const pane = scroller.current;
    if (pane && button && pane.contains(button) && !button.closest("[data-chain-card]")) {
      citation.current = { button, y: button.getBoundingClientRect().top,
        title: visibleTitle(activeArticle(pane) ?? pane, pane.getBoundingClientRect()) };
    }
  }, [inspecting, rememberPassage, citation, scroller]);
  // Align once at the settled width, before paint. Continuous mode has
  // one shared offset per article, so undo the adjustment on close only
  // while the reader has stayed at the same citation.
  useLayoutEffect(() => {
    const pane = scroller.current;
    const at = inspecting ? citation.current : flowReturn.current;
    if (!at || (inspecting && slots.review.parentElement?.clientWidth !== room)) return;
    citation.current = null;
    flowReturn.current = null;
    if (!pane || !pane.clientHeight || !pane.contains(at.button)) return;
    const article = activeArticle(pane);
    if (article && !article.contains(at.button)) return;
    alignCitation(pane, at.button, at.y, inspecting ? at : undefined);
    if (article && flowId) {
      selectArticle(article, flowId);
      if (inspecting) flowReturn.current = { ...at, top: pane.scrollTop };
    }
  }, [inspecting, room, slots, scroller, citation, flowId, selectArticle]);
  const onScroll = () => {
    if (!suspended && flowReturn.current && flowReturn.current.top !== scroller.current?.scrollTop) flowReturn.current = null;
  };
  return { rememberPassage, rememberOrigin, viewerOrigin, selectArticle, onScroll, suspended, codeOrigin: held?.code, heldTop: held?.top };
}

/** Opening the source pane can replace a margin conversation with a compact card.
 * Restore the cited reply once the card is drawn, after the split page's saved scroll. */
export function useAnswerPosition(scroller: RefObject<HTMLDivElement | null>, inspecting: boolean, opening: boolean) {
  const pending = useRef<{ button: HTMLElement; reply?: string } | null>(null);
  useLayoutEffect(() => {
    const at = pending.current;
    if (!at || !inspecting || opening) return;
    const frame = requestAnimationFrame(() => {
      pending.current = null;
      let button: HTMLElement | undefined = at.button;
      if (!button.isConnected) {
        // Match by conversation, reply and address, even when several answers cite the same line.
        const reply = Array.from(scroller.current?.querySelectorAll<HTMLElement>("[data-chain-seq]") ?? [])
          .find(el => el.dataset.chainSeq === at.reply);
        if (!reply) return;
        const { answerLink, answerFile } = button.dataset;
        button = Array.from(reply.querySelectorAll<HTMLElement>("[data-answer-link], [data-answer-file]"))
          .find(el => el.dataset.answerLink === answerLink && el.dataset.answerFile === answerFile);
        const details = button?.closest("details");
        if (details) details.open = true;
      }
      button?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [inspecting, opening, scroller]);

  return (button: HTMLElement) => {
    if (inspecting || !scroller.current?.contains(button)) return;
    pending.current = { button, reply: button.closest<HTMLElement>("[data-chain-seq]")?.dataset.chainSeq };
    if (button.closest("[data-chain-margin]")) return button.closest<HTMLElement>("[data-chain-card]")?.dataset.chainCard;
  };
}
