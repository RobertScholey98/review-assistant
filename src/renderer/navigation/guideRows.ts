import type { ItemId, ReviewView } from "../../core/types";
import type { ContentsGroup } from "../contents";
import { reasons, reminderLink, type LinkedReminder } from "../feedback/reminders";

/** Only a task belongs in the guide. The conversation and personal note stay on the item. */
export function guideReminder(reminder: LinkedReminder, review: ReviewView) {
  if (reminder.chain === undefined) return reasons[reminder.reason];
  return reminderLink(reminder, review)?.status ?? "Linked conversation unavailable";
}

/**
 * In a run of "Chapter 01 …", "Chapter 02 …", keep the repeated words on the
 * first row. Only elide an exact match after a unique numbered chapter name.
 * This changes the label alone, never the reading order or decision scope.
 */
export function repeatedTitles(group: ContentsGroup) {
  const short = new Map<ItemId, string>();
  if (group.kind !== "chapter" || group.items.length < 3) return short;
  const prefix = group.title + " ";
  const rows = group.items.map(({ title }) => {
    if (!title.startsWith(prefix)) return;
    const match = /^(\d+) (.+)$/.exec(title.slice(prefix.length));
    if (match) return { name: prefix + match[1], rest: match[2] };
  });
  const names = new Set<string>();
  for (const row of rows) {
    if (!row) continue;
    if (names.has(row.name)) return short;
    names.add(row.name);
  }
  for (let i = 0; i < rows.length;) {
    const row = rows[i++];
    if (!row) continue;
    const start = i;
    while (rows[i]?.rest === row.rest) i++;
    if (i - start >= 2) {
      for (let j = start; j < i; j++) short.set(group.items[j]!.id, rows[j]!.name);
    }
  }
  return short;
}

/** After a jump or keyboard focus, put the first whole neighbour under the
 * sticky chapter. Walk back only as far as the visible rows. A selected row
 * growing to three lines can leave a clipped neighbour even when it fits. */
export function revealGuideItem(panel: HTMLElement, head: Element, row: HTMLElement) {
  const entry = row.parentElement;
  const list = entry?.parentElement;
  if (!entry || !list || !panel.clientHeight) return;
  const top = panel.getBoundingClientRect().top;
  const start = top + head.getBoundingClientRect().height;
  const end = top + panel.clientHeight - parseFloat(getComputedStyle(panel).scrollPaddingBottom);
  const item = row.getBoundingClientRect();
  if (end <= start || !item.height) return;

  // For an upward jump keep one preceding row for context when it fits.
  if (item.top < start - 1) {
    const before = entry.previousElementSibling?.getBoundingClientRect().top;
    panel.scrollTop += Math.floor((before !== undefined && item.bottom - before <= end - start ? before : item.top) - start);
    return;
  }

  // Prefer the smallest move with a complete first row. At the end of a
  // chapter, scrolling back a little can be the only way to reveal it.
  let first = item.top;
  let clipped = false;
  for (let prev = entry.previousElementSibling; prev && first > start + 1; prev = prev.previousElementSibling) {
    const box = prev.getBoundingClientRect();
    if (box.bottom <= start + 1) break;
    clipped = box.top < start - 1;
    if (item.bottom - box.top > end - start) break;
    first = box.top;
  }
  if (!clipped && item.bottom <= end + 1) return;

  // At the last item the browser otherwise clamps the landing mid-row.
  // Add only the missing clearance above Messages, never an extra row.
  const target = panel.scrollTop + Math.floor(first - start);
  const range = panel.scrollHeight - panel.clientHeight;
  if (range <= 0) return;
  const extra = parseFloat(list.style.marginBottom) || 0;
  const needed = Math.max(0, target - (range - extra));
  if (needed !== extra) list.style.marginBottom = needed ? needed + "px" : "";
  panel.scrollTop = target;
}
