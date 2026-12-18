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
