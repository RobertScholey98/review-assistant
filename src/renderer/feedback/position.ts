import { useLayoutEffect, type RefObject } from "react";
import { alignConversation } from "../navigation/positions";
import { focused } from "../panes/windows";

type Bounds = Pick<DOMRect, "top" | "bottom">;

/** Move just far enough to see the decision. Keep the reply heading if the
 * whole exchange fits. For a very tall preview, start at its heading. */
export function fixPreviewOffset(frame: Bounds, decision: Bounds, reply?: Bounds) {
  const height = frame.bottom - frame.top;
  const top = reply && decision.bottom - reply.top <= height ? Math.min(reply.top, decision.top) : decision.top;
  const available = top - frame.top;
  if (decision.bottom - top > height) return available - 8;
  if (available < 0) return Math.max(available - 8, decision.bottom - frame.bottom);
  if (decision.bottom <= frame.bottom - 8) return 0;
  return Math.min(available, decision.bottom - frame.bottom + 12);
}

/** Leave a deliberate reading position alone. At the start of an item a saved
 * draft may have its last row straddling the fold. Use only the space above
 * the title to reveal it. Editing gives the caret and controls priority. */
export function composerOffset(frame: Bounds, box: Bounds, active: boolean, title?: Bounds, actions?: Bounds) {
  const inset = 8;
  const bottom = box.bottom - frame.bottom + inset;
  const top = box.top - frame.top - inset;
  if (!active && (!title || !actions || actions.top >= frame.bottom || top < 0)) return 0;
  if (top < 0) return top;
  if (title && title.bottom > frame.top && active && title.top < frame.top) {
    // A taller window can clamp scroll at the end of the document, leaving
    // the top of the title just outside the pane. Recover it when both fit.
    const room = title.top - frame.top;
    if (bottom - inset <= room) return Math.min(room, Math.max(bottom, room - inset));
  }
  if (bottom <= 0) return 0;
  if (title && title.top >= frame.top) {
    const room = title.top - frame.top;
    // Prefer both edges intact over holding the usual padding.
    if (bottom - inset <= room) return Math.min(bottom, room);
    if (!active) return 0;
    // If the title cannot fit, avoid leaving only the bottom of its letters.
    return Math.min(top, Math.max(bottom, title.bottom - frame.top + inset));
  }
  return active ? Math.min(bottom, top) : 0;
}

/** A field can grow on focus or as lines wrap. In a question thread,
 * adding a reply also moves the focused composer down by one message. */
export function useComposerPosition(words: RefObject<HTMLTextAreaElement | null>, key: string) {
  useLayoutEffect(() => {
    const field = words.current;
    const surface = field?.closest<HTMLElement>("[data-comment-composer], [data-comments-new]");
    const pane = surface?.closest<HTMLElement>("[data-page-scroll], [data-viewer-body]");
    if (!field || !surface || !pane) return;
    let initial = true;
    const reveal = () => {
      const active = surface.contains(focused(surface));
      const restore = initial && field.value && !pane.scrollTop && surface.hasAttribute("data-comments-new")
        && !surface.closest("[data-chapter-item]");
      initial = false;
      if ((!active && !restore) || !pane.clientHeight || surface.closest("[inert]")) return;
      const title = surface.hasAttribute("data-comments-new") ? surface.closest("[data-item-page]")?.querySelector("h1") : null;
      const actions = restore ? surface.querySelector("[data-composer-actions]") : null;
      const frame = pane.getBoundingClientRect();
      const box = surface.getBoundingClientRect();
      // A long draft with expanded history can exceed a short pane. Keep
      // the focused control in view when tabbing through that composer.
      const focus = active && box.height > frame.height - 16 ? focused(surface) : null;
      const offset = composerOffset(frame, focus?.getBoundingClientRect() ?? box, active,
        title?.getBoundingClientRect(), actions?.getBoundingClientRect());
      if (offset) pane.scrollTop += offset;
    };
    // On pointer down, moving a control before pointer up can cancel its click.
    const onFocus = (event: FocusEvent) => {
      if (event.target === field || surface.querySelector(":focus-visible")) reveal();
    };
    const size = new ResizeObserver(reveal);
    size.observe(surface);
    size.observe(pane);
    const questions = surface.closest("[data-comments]")?.querySelector('[data-section="needs"]');
    if (questions) size.observe(questions);
    surface.addEventListener("focusin", onFocus);
    return () => {
      size.disconnect();
      surface.removeEventListener("focusin", onFocus);
    };
  }, [words, key]);
}

/** A whole-item card is the footer below the final entry. Include its
 * addressed message and original when they fit, even across other threads.
 * Explicit links to individual entries are still handled by the workspace. */
export function revealConversation(card: HTMLElement) {
  const pane = card.closest<HTMLElement>("[data-page-scroll]");
  const comments = card.closest("[data-comments]");
  const id = card.dataset.chainCard;
  const entries = comments?.querySelectorAll<HTMLElement>(`[data-entry-chain="${id}"]`);
  const last = entries?.[entries.length - 1];
  if (!pane || !last) return card.scrollIntoView({ block: "center" });
  const frame = pane.getBoundingClientRect();
  const bottom = card.getBoundingClientRect().bottom;
  const message = last.getBoundingClientRect();
  const top = bottom - message.top <= frame.height ? message.top : card.getBoundingClientRect().top;
  const originals = [...last.querySelectorAll<HTMLElement>("[data-answer-to]")].flatMap(link => {
    const entry = comments?.querySelector(`[data-chain-seq="${id}-${link.dataset.answerTo}"]`);
    return entry ? [entry.getBoundingClientRect()] : [];
  });
  alignConversation(pane, comments, { top, bottom }, originals, true);
}

/** A marker floats just below its passage. If the article ends there,
 * make room before Comments so both drafts remain visible in a split. */
export function useConversationSpace(panel: RefObject<HTMLElement | null>, top: number, placed: boolean) {
  useLayoutEffect(() => {
    const card = panel.current;
    const layer = card?.closest("[data-chain-layer]");
    const comments = layer?.querySelector<HTMLElement>('[data-comments="item"]');
    if (!placed || !card || !layer || !comments) return;
    const update = () => {
      // The section's top is independent of its own padding.
      const overlap = Math.ceil(card.getBoundingClientRect().bottom + 12 - comments.getBoundingClientRect().top);
      if (overlap > 0) comments.style.paddingTop = overlap + "px";
      else comments.style.removeProperty("padding-top");
      comments.toggleAttribute("data-conversation-space", overlap > 0);
    };
    update();
    const sizes = new ResizeObserver(update);
    sizes.observe(card);
    sizes.observe(layer);
    return () => {
      sizes.disconnect();
      comments.style.removeProperty("padding-top");
      comments.removeAttribute("data-conversation-space");
    };
  }, [panel, placed, top]);
}
