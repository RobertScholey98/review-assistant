import { useLayoutEffect, useState, type RefObject } from "react";
import type { Page } from "../ReviewWorkspace";
import { activeArticle, PASSAGE_RESTORED } from "../chapter/useChapter";
import { isElement, listen } from "../panes/windows";

type Reading = {
  scroller: RefObject<HTMLDivElement | null>;
  page: Page;
  ready: boolean;
  revision: number;
};

const blocks = "[data-item-head], [data-section], [data-comment-row], [data-chain-seq], [data-comments-new], [data-checkpoint-item]";
const editors = "textarea[data-chain-words], textarea[data-note-draft]";

function blockKey({ dataset: d }: HTMLElement) {
  if (d.section !== undefined) return "section:" + d.section;
  if (d.commentRow !== undefined) return "comment:" + d.commentRow;
  if (d.chainSeq !== undefined) return "message:" + d.chainSeq;
  if (d.checkpointItem !== undefined) return "item:" + d.checkpointItem;
  if (d.commentsNew !== undefined) return "composer";
  return "heading";
}

type Block = { key: string; index: number };

function matches(root: HTMLElement, key: string) {
  return [...root.querySelectorAll<HTMLElement>(blocks)].filter(el => blockKey(el) === key);
}

function address(root: HTMLElement, el: HTMLElement): Block {
  const key = blockKey(el);
  return { key, index: matches(root, key).indexOf(el) };
}

function locate(root: HTMLElement, { key, index }: Block) {
  return matches(root, key)[index];
}

type Draft = {
  kind: "draft"; key: string; value: string; start: number; end: number;
  direction: HTMLTextAreaElement["selectionDirection"]; scroll: number; within: number;
};
type Words = { kind: "words"; scope?: Block; start: number; text: string; backwards: boolean };
type Place = {
  page: Page; revision: number; within: number; anchor?: Block & { within: number };
  selection?: Draft | Words; expanded: boolean;
};

function draftKey(field: HTMLTextAreaElement) {
  const whole = field.closest("[data-comments-new]");
  const reply = whole?.querySelector<HTMLElement>("[data-comments-replying]");
  return JSON.stringify([field.dataset.noteDraft, field.getAttribute("aria-label"),
    field.closest<HTMLElement>("[data-chain-card]")?.dataset.chainCard,
    !!whole, reply?.dataset.commentsReplying, reply?.textContent]);
}

// A live Range collapses when React unmounts its article. Character offsets
// within a section survive both the remount and changes to inline markup.
function selection(pane: HTMLElement, root: HTMLElement, active: Element | null): Draft | Words | undefined {
  if (active?.matches(editors) && root.contains(active)) {
    const field = active as HTMLTextAreaElement;
    const box = field.getBoundingClientRect();
    const frame = pane.getBoundingClientRect();
    if (box.bottom <= frame.top || box.top >= frame.bottom || !field.value) return;
    return { kind: "draft", key: draftKey(field), value: field.value, start: field.selectionStart,
      end: field.selectionEnd, direction: field.selectionDirection, scroll: field.scrollTop, within: frame.top - box.top };
  }
  const picked = pane.ownerDocument.getSelection();
  if (!picked?.rangeCount || picked.isCollapsed || !root.contains(picked.anchorNode) || !root.contains(picked.focusNode)) return;
  const range = picked.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const block = (isElement(common) ? common : common.parentElement)?.closest<HTMLElement>(blocks);
  const scope = block && root.contains(block) ? block : root;
  const before = range.cloneRange();
  before.selectNodeContents(scope);
  before.setEnd(range.startContainer, range.startOffset);
  return { kind: "words", scope: scope === root ? undefined : address(root, scope),
    start: before.toString().length, text: range.toString(),
    backwards: picked.anchorNode === range.endContainer && picked.anchorOffset === range.endOffset };
}

function restoreWords(root: HTMLElement, words: Words) {
  const scope = words.scope ? locate(root, words.scope) : root;
  const end = words.start + words.text.length;
  if (!scope || !words.text || scope.textContent?.slice(words.start, end) !== words.text) return;
  const walker = root.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let at = 0;
  let from: [Node, number] | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = at + (node as Text).length;
    if (!from && words.start < next) from = [node, words.start - at];
    if (from && end <= next) {
      const picked = root.ownerDocument.getSelection();
      if (words.backwards) picked?.setBaseAndExtent(node, end - at, ...from);
      else picked?.setBaseAndExtent(...from, node, end - at);
      return;
    }
    at = next;
  }
}

function remember(pane: HTMLElement, page: Page, revision: number, left?: Draft | Words): Place {
  const root = activeArticle(pane) ?? pane;
  const frame = pane.getBoundingClientRect();
  const anchor = [...root.querySelectorAll<HTMLElement>(blocks)].find(el => {
    const box = el.getBoundingClientRect();
    return box.height && box.bottom > frame.top + 8 && box.top < frame.bottom;
  });
  return {
    page, revision, within: root === pane ? pane.scrollTop : frame.top - root.getBoundingClientRect().top,
    anchor: anchor && { ...address(root, anchor), within: frame.top - anchor.getBoundingClientRect().top },
    expanded: !!root.querySelector("[data-chapter-checkpoint] details[open] [data-checkpoint-item]"),
    selection: selection(pane, root, pane.ownerDocument.activeElement) ?? left,
  };
}

function resume(pane: HTMLElement, place: Place, revision: number, trigger: Element | null) {
  const root = activeArticle(pane) ?? pane;
  const frame = pane.getBoundingClientRect();
  if (place.expanded) {
    const fold = root.querySelector("[data-chapter-checkpoint] details [data-checkpoint-item]")?.closest("details");
    if (fold) fold.open = true;
  }
  const { anchor, selection: saved } = place;
  const block = anchor && locate(root, anchor);
  const article = root === pane ? null : root.getBoundingClientRect();
  // A rewrite may remove the section or even most of the article. Never
  // carry an obsolete chapter offset on into the next item.
  let target = article ? pane.scrollTop + article.top - frame.top + (place.within < article.height ? place.within : -12) : place.within;
  if (block && anchor) {
    const box = block.getBoundingClientRect();
    const within = place.revision !== revision && anchor.within >= box.height ? 0 : anchor.within;
    if (box.height) target = pane.scrollTop + box.top - frame.top + within;
  }
  // The Return control may still be mounted. A new focus during a slow
  // load, a different window or an open dialog keeps the keyboard.
  const doc = pane.ownerDocument;
  const active = doc.activeElement;
  const free = !active || active === doc.body || active === pane || (active === trigger && active.matches("button"));
  if (free && doc.hasFocus() && !pane.closest("[inert]") && !doc.querySelector("[role=dialog], :popover-open")) {
    // The existing draft store owns the words. Never write back a stale
    // value, reopen a sent draft, or put its caret in another reply.
    const field = saved?.kind === "draft" && [...root.querySelectorAll<HTMLTextAreaElement>(editors)]
      .find(el => !el.disabled && !el.readOnly && el.offsetHeight && el.value === saved.value && draftKey(el) === saved.key);
    if (field && saved?.kind === "draft") {
      field.focus({ preventScroll: true });
      field.setSelectionRange(saved.start, saved.end, saved.direction);
      field.scrollTop = saved.scroll;
      target = pane.scrollTop + field.getBoundingClientRect().top - frame.top + saved.within;
    } else {
      root.focus({ preventScroll: true });
      if (saved?.kind === "words" && place.revision === revision) restoreWords(root, saved);
    }
  }
  return target;
}

function samePage(a: Page, b: Page) {
  if (a.kind === "item") return b.kind === "item" && a.item === b.item && a.checkpoint === b.checkpoint;
  if (a.kind === "comments") return b.kind === "comments" && a.filter === b.filter && a.at === b.at;
  return a.kind === b.kind;
}

/** One in-memory origin per workspace. Only an explicit return arms it.
 * Read the last committed page so even a retained navigation callback can
 * capture the article currently in view. */
export function createPassageReturn() {
  let current: Reading | undefined;
  let left: { selection: Draft | Words; top: number } | undefined;
  let place: Place | undefined;
  let returning: { trigger: Element | null; arrived?: boolean } | undefined;
  let settling: Place | undefined;
  const clear = () => { place = returning = left = settling = undefined; };
  const capture = () => {
    const pane = current?.scroller.current;
    place = current?.ready && pane?.isConnected && pane.clientHeight
      ? remember(pane, current.page, current.revision, left?.top === pane.scrollTop ? left.selection : undefined) : undefined;
    returning = left = settling = undefined;
  };
  const restore = () => {
    if (place) returning = { trigger: current?.scroller.current?.ownerDocument.activeElement ?? null };
  };
  const layout = (reading: Reading) => {
    if (!current || !samePage(current.page, reading.page) || current.revision !== reading.revision) left = undefined;
    current = reading;
    const pane = reading.scroller.current;
    if (!place || !returning) return;
    if (!samePage(place.page, reading.page)) {
      if (returning.arrived) clear();
      return;
    }
    returning.arrived = true;
    if (!reading.ready || !pane?.isConnected || !pane.clientHeight) return;
    const saved = place;
    const { trigger } = returning;
    clear();
    const target = resume(pane, saved, reading.revision, trigger);
    pane.scrollTop = target;
    const applied = pane.scrollTop;
    if (Math.abs(applied - target) <= 1) {
      pane.dispatchEvent(new Event(PASSAGE_RESTORED));
      return;
    }
    // Mounting the page controls can shrink the viewport in a second
    // layout pass. Retry a clamped offset once before paint, without
    // refocusing the editor or competing with a new scroll.
    settling = saved;
    queueMicrotask(() => {
      if (settling !== saved) return;
      settling = undefined;
      if (!current?.ready || current.scroller.current !== pane || !samePage(saved.page, current.page) ||
          !pane.isConnected || pane.scrollTop !== applied) return;
      pane.scrollTop = target;
      pane.dispatchEvent(new Event(PASSAGE_RESTORED));
    });
  };
  // Pointer down on the sidebar clears a selection before click. Tab can
  // move the keyboard out of a draft before the shortcut is activated too.
  const leaving = (event: PointerEvent | FocusEvent) => {
    const pane = current?.scroller.current;
    if (!current?.ready || !pane) return;
    const inside = pane.contains(event.target as Node);
    if (event.type === "pointerdown" && inside) { left = undefined; return; }
    if (event.type === "focusout" && (!inside || !isElement(event.relatedTarget) || pane.contains(event.relatedTarget))) return;
    const active = event.type === "focusout" ? event.target as Element : pane.ownerDocument.activeElement;
    const picked = selection(pane, activeArticle(pane) ?? pane, active);
    if (picked) left = { selection: picked, top: pane.scrollTop };
  };
  return { controls: { capture, restore, clear }, layout, leaving };
}

export function usePassageReturn(reading: Reading) {
  const [origin] = useState(createPassageReturn);
  useLayoutEffect(() => origin.layout(reading));
  useLayoutEffect(() => {
    const press = listen("document", "pointerdown", origin.leaving, true);
    const blur = listen("document", "focusout", origin.leaving, true);
    return () => { press(); blur(); };
  }, [origin]);
  return origin.controls;
}
