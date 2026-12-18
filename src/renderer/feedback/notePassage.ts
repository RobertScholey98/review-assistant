import { useLayoutEffect, useState, type RefObject } from "react";
import type { ItemAnchor, ItemId } from "../../core/types";
import { textsIn } from "../Chains";
import { findQuote, indexWords } from "../chainPage";
import type { Notice } from "../notice";

type Passage = Extract<ItemAnchor, { kind: "section" }>;

/** A return to the current document. Never pick the first of two plausible
 * passages, and never use the user's active selection as a highlighter. */
export function useNotePassage(scroller: RefObject<HTMLElement | null>, item: ItemId | null,
  shown: ItemId | undefined, notify: (n: Notice) => void) {
  const [jump, request] = useState<Passage | null>(null);
  useLayoutEffect(() => {
    if (!jump) return;
    if (jump.item !== item) { request(null); return; }
    if (shown !== item) return;
    const frame = requestAnimationFrame(() => {
      const pane = scroller.current;
      if (!pane) return;
      const root = pane.querySelector(`[data-item-page="${CSS.escape(jump.item)}"]`) ?? pane;
      const id = CSS.escape(jump.section);
      const nodes = [...root.querySelectorAll(`[data-section="${id}"]`)].filter(el => el.getClientRects().length);
      const texts = nodes.flatMap(textsIn);
      const hit = findQuote(indexWords(texts.map(t => t.data)), jump.quote, true);
      const from = hit && texts[hit.start.text], to = hit && texts[hit.end.text];
      pane.focus({ preventScroll: true });
      if (hit && from && to) {
        const range = document.createRange();
        range.setStart(from, hit.start.offset);
        range.setEnd(to, hit.end.offset + 1);
        const rect = range.getClientRects()[0];
        if (rect) {
          pane.scrollTop += rect.top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
          if ("highlights" in CSS) CSS.highlights.set("note", new Highlight(range));
          return;
        }
      }
      (nodes[0] ?? root.querySelector(`[data-section-holds~="${id}"]`))?.scrollIntoView({ block: "center" });
      notify({ title: "Couldn’t locate a single match", detail: "The passage may have changed or appear more than once. The original quotation is in your note.", tone: "info", ms: 8000 });
    });
    const timer = setTimeout(() => request(null), 6000);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if ("highlights" in CSS) CSS.highlights.delete("note");
    };
  }, [jump, item, shown, notify, scroller]);
  return (target: Passage) => request({ ...target });
}
