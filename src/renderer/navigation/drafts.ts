import { parseDiveN, type ItemId } from "../../core/types";
import { resumeSourceDrafts } from "../inspection/draft";
import { commentDraftsOf, submissions, type Attempt } from "../chainDrafts";
import { draftsOf, openDiveDraft, setOpenDiveDraft } from "../diveDrafts";
import { itemId, record } from "./state";
import { isHTMLElement } from "../panes/windows";
import { PREPARE_CLOSE } from "../../core/types";
import type { ReviewMemory } from "./storage";

const bound = new WeakSet<ReviewMemory>();

/** Bind before showing the first page. Late sends then update the same review even after switching. */
export function resumeDrafts(memory: ReviewMemory): string | null {
  if (bound.has(memory)) return null;
  bound.add(memory);
  resumeSourceDrafts(memory);
  const { id, fields } = memory;
  const comments = commentDraftsOf(id);
  const dives = draftsOf(id);
  if (Array.isArray(fields.comments)) for (const row of fields.comments) {
    if (Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string" && row[1]) comments.set(row[0], row[1]);
  }
  const operations=submissions.of(id);
  if(Array.isArray(fields.submissions)) for(const pair of fields.submissions){
    if(!Array.isArray(pair) || !comments.has(pair[0])) continue;
    const previous=record(pair[1]);
    if(typeof previous.operation==="string" && typeof previous.action==="string") operations.set(pair[0],previous as Attempt);
  }
  operations.changed=()=>memory.patch({submissions:[...operations]});
  if (Array.isArray(fields.dives)) for (const row of fields.dives) {
    if (!Array.isArray(row)) continue;
    const n = parseDiveN(row[0]);
    const { item, text } = record(row[1]);
    const parsed = itemId(item);
    if (n && parsed && typeof text === "string" && text) dives.set(n, { item: parsed, text });
  }

  comments.changed = () => memory.patch({ comments: [...comments] });
  dives.changed = () => {
    const active = openDiveDraft(id);
    const saved = new Map(dives);
    if (active?.n) {
      const left = saved.get(active.n);
      // Tucking transfers the same words back into the map before React removes the box.
      if (left?.text !== active.text) saved.set(active.n, { item: active.item, text: left ? left.text + "\n" + active.text : active.text });
    }
    memory.patch({ dives: [...saved], startingDive: active?.n === null ? active.text : null });
  };
  memory.onClose(() => {
    comments.changed = dives.changed = operations.changed = undefined;
    operations.clear();
    const active = openDiveDraft(id);
    if (active) setOpenDiveDraft(id, active.item, active.n, "");
    comments.clear();
    dives.clear();
  });
  // A window can close while the service is still assigning a number. Never guess the recipient.
  return typeof fields.startingDive === "string" ? fields.startingDive : null;
}

/**
 * An open Learn composer takes the draft out of draftsOf. It can live on the document
 * or in a portal over the file. Restrict capture to that composer's own textarea.
 * The panes are watched one by one, since each can stand in a window of its own.
 */
export function watchComposer(panes: readonly HTMLElement[], memory: ReviewMemory, item: ItemId) {
  const capture = () => {
    const chat = panes.map(pane => pane.querySelector<HTMLElement>("[data-dive-chat]")).find(chat => chat);
    const box = chat?.querySelector("textarea");
    const n = parseDiveN(Number(chat?.dataset.diveChat));
    setOpenDiveDraft(memory.id, item, n, box?.value ?? "");
  };
  const input = (event: Event) => {
    if (isHTMLElement(event.target) && event.target.matches("textarea") && event.target.closest("[data-dive-chat]")) capture();
  };
  // Opening, tucking, a refused send, or a starting chat getting its number needn't emit input.
  const observer = new MutationObserver(capture);
  for (const pane of panes) {
    observer.observe(pane, { childList: true, subtree: true, attributeFilter: ["data-dive-chat"] });
    pane.addEventListener("input", input);
  }
  window.addEventListener("pagehide", capture, true);
  window.addEventListener(PREPARE_CLOSE, capture, true);
  capture();
  return () => {
    observer.disconnect();
    for (const pane of panes) pane.removeEventListener("input", input);
    window.removeEventListener("pagehide", capture, true);
    window.removeEventListener(PREPARE_CLOSE, capture, true);
    setOpenDiveDraft(memory.id, item, null, "");
  };
}
