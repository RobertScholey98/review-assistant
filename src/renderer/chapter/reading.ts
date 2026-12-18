import type { ItemId, ItemListing } from "../../core/types";
import type { ContentsGroup } from "../contents";

export type Layout = "flow" | "single";
export type Choice = Layout | "auto";

/** The row excludes the guide. Split narrow rows evenly, then give code
 * the next stretch up to 55%. A 640px pane leaves 560px of prose after
 * the insets and marker strip. Dragged widths are handled separately. */
export function defaultViewerWidth(room: number) {
  return Math.min(room * 0.55, Math.max(room / 2, room - 640));
}

/** Centre the sheet closer to the window centre beside the guide. Borrow
 * only the spare gutter outside the 720px sheet and its two 24px insets,
 * up to half the reply track (320px less the existing marker strip). */
export function guideOffset(room: number) {
  return Math.max(0, Math.min(144, Math.floor((room - 768) / 2)));
}

export function choiceOf(value: unknown): Choice {
  return value === "flow" || value === "single" ? value : "auto";
}

// The list's size estimate includes the evidence and diagrams. A newly published
// long item should not be buried in an otherwise short chapter.
export function automaticLayout(rows: readonly Pick<ItemListing, "files" | "readingLength">[]): Layout {
  return rows.length > 1 && rows.length <= 8 &&
    rows.every(row => row.files <= 2 && row.readingLength !== undefined && row.readingLength <= 900)
    ? "flow" : "single";
}

// A manual choice must work for chapters with hundreds of items too. Load a
// small neighbourhood around the current item, never the entire migration.
export function neighbours(group: ContentsGroup | undefined, active: ItemId | null) {
  if (!group || !active) return [];
  const index = group.items.findIndex(row => row.id === active);
  return index < 0 ? [] : group.items.slice(Math.max(index - 2, 0), index + 3);
}

/** A checkpoint is navigation only. Prefer a concrete question to a normal
 * unread item, breaking ties in favour of the chapter just read. */
export function checkpointDecision(chapter: ContentsGroup, items: readonly ItemListing[]) {
  const candidates = [...chapter.items, ...items].filter(item => item.approval.state !== "approved");
  return candidates.find(item => item.reviewCheck?.questions.length)
    ?? candidates.find(item => item.reviewCheck || item.approval.state === "stale")
    ?? candidates[0];
}
