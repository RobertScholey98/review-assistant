/** Which items a writing preference may reword, and which of their words. Pure. */
import type { Insight, Story } from "../reading";
import type { ItemId } from "../types";
import type { Field, ItemFacts, Sent } from "./types";

/** At most this many items per preference, and this much of their prose, so one preference costs one small run. */
export const MAX_ITEMS = 4;
export const MAX_CHARS = 6000;

/** Only a writing preference is acted on, whichever way the reviewer voted. Project knowledge never rewords anything. */
export function wantsAdaptation(insight: Insight): boolean {
  return insight.scope === "writing";
}

/** The prose of an item that may be reworded: its summary and the free text of paragraph, detail, inference and concern blocks. */
export function proseOf(summary: string, story: Story | undefined): Map<Field, string> {
  const fields = new Map<Field, string>([["summary", summary]]);
  for (const [i, block] of (story?.blocks ?? []).entries()) {
    if (block.kind === "paragraph" || block.kind === "detail" || block.kind === "inference" || block.kind === "concern") fields.set(i, block.text);
  }
  return fields;
}

/** Whether nothing of the reviewer's rests on the item, so new words could not mislead them. */
export function eligible(item: ItemFacts, open: ItemId | null): boolean {
  return item.id !== open && !item.read && !item.approved && !item.anchored && item.current;
}

/**
 * The items to reword, in the order the reviewer will reach them: those after the open item first, then any before it.
 * Items stop at `MAX_ITEMS` or once their prose passes `MAX_CHARS`; one too long on its own is passed over.
 */
export function chooseItems(items: readonly ItemFacts[], open: ItemId | null): Sent[] {
  const at = items.findIndex((item) => item.id === open);
  const ordered = at < 0 ? items : [...items.slice(at + 1), ...items.slice(0, at)];
  const chosen: Sent[] = [];
  let chars = 0;
  for (const item of ordered) {
    if (chosen.length >= MAX_ITEMS) break;
    if (!eligible(item, open)) continue;
    const fields = proseOf(item.summary, item.story);
    const size = [...fields.values()].reduce((n, text) => n + text.length, 0);
    if (chars + size > MAX_CHARS) continue;
    chars += size;
    chosen.push({ key: String(chosen.length + 1), id: item.id, revision: item.revision, fields });
  }
  return chosen;
}
