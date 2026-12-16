import type { Seen } from "../../core/learning/types";
import type { ItemAnchor, ItemId, WorkspaceMark } from "../../core/types";

// Old reviews have a single free-form note. Never infer a selection, revision or
// permission to share from that text, even if it looks like a quoted passage.
export type Note = { readonly about: ItemAnchor; readonly text: string; readonly seen?: Seen };
export type NoteMark = Extract<WorkspaceMark, { kind: "note" }> & { notes: readonly Note[]; previous: string };

export function savedNotes(item: ItemId, previous: string, notes?: readonly Note[]): readonly Note[] {
  if (notes?.length && notes.every((note) => note.about.item === item)) return notes;
  return previous ? [{ about: { kind: "item", item }, text: previous }] : [];
}

/** Keep a plain-text summary for Status. It is never used to compose feedback. */
export function noteMark(item: ItemId, previous: string, notes: readonly Note[], index: number, note: Note): NoteMark {
  const next = [...notes];
  const text = note.text.trim();
  next.splice(index, 1, ...(text ? [{ ...note, text }] : []));
  const value = next.map((n) => n.text).join("\n\n");
  return { kind: "note", item, value, notes: next, previous };
}
