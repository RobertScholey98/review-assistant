import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Page } from "../ReviewWorkspace";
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

export function useFilePositions(memory: ReviewMemory) {
  const [map] = useState(() => positions<[number, number]>(memory, "files", (p) =>
    Array.isArray(p) && offset(p[0]) && offset(p[1]) ? [p[0], p[1]] : null));
  return useRef<Map<string, [number, number]>>(map);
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

export function usePassages(memory: ReviewMemory, scroller: RefObject<HTMLDivElement | null>, page: Page, revision: number, inspecting: boolean, ready: boolean, restored: Route["restored"]) {
  const [places] = useState(() => positions(memory, "passages", passage));
  const key = page.kind === "item" ? "item:" + page.item : page.kind === "comments" ? "comments:" + page.filter : "overview";
  const location = key + (inspecting ? ":split" : ":reading");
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
    const oldRow = document.activeElement?.matches("[data-item-row]:not([aria-current])");
    if (was !== key && (document.activeElement === document.body || oldRow) && !document.querySelector("[role=dialog]")) {
      pane.focus({ preventScroll: true });
    }
    const back = restored && restored !== used.current ? restored.top : undefined;
    used.current = restored;
    const saved = places.get(location);
    // Opening the editor for the first time leaves the pressed reference in view.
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
    const remember = () => {
      if (!restoring && pane.isConnected) places.set(location, capture(pane, revision));
    };
    pane.addEventListener("scroll", remember);
    pane.addEventListener("wheel", stop);
    pane.addEventListener("pointerdown", stop);
    pane.addEventListener("keydown", stop);
    window.addEventListener("pagehide", remember, true);
    return () => {
      pane.removeEventListener("scroll", remember);
      pane.removeEventListener("wheel", stop);
      pane.removeEventListener("pointerdown", stop);
      pane.removeEventListener("keydown", stop);
      window.removeEventListener("pagehide", remember, true);
      stop();
    };
  }, [memory, scroller, key, location, ready, revision, restored, places]);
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
