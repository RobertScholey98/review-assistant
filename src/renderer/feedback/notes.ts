import type { Seen } from "../../core/learning/types";
import type { ItemAnchor, ItemId, WorkspaceMark } from "../../core/types";

// Old reviews have a single free-form note. Never infer a selection, revision or
// permission to share from that text, even if it looks like a quoted passage.
export type Note = { readonly about: ItemAnchor; readonly text: string; readonly seen?: Seen };
export type NoteMark = Extract<WorkspaceMark, { kind: "note" }> & { notes: readonly Note[]; previous: string };

export function savedNotes(item: ItemId, previous: string, notes?: readonly Note[]): readonly Note[] {
  if (notes?.length && notes.every((note) => note.about.item === item) && notes.map(n => n.text).join("\n\n") === previous) return notes;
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

/** A selection can recur on other lines or after the comparison moves. Never adopt those notes. */
export function noteAt(notes: readonly Note[], about: ItemAnchor, seen?: Seen) {
  if (about.kind === "item") return 0;
  if (!seen) return notes.length;
  const index = notes.findIndex(note => {
    const saved = note.about;
    if (note.seen?.tip !== seen.tip || note.seen.base !== seen.base || saved.item !== about.item ||
        saved.kind === "item" || saved.quote !== about.quote) return false;
    if (about.kind === "section") return saved.kind === "section" && saved.section === about.section;
    if (saved.kind !== "diff" || saved.diff.file !== about.diff.file) return false;
    const a = saved.diff.lines, b = about.diff.lines;
    return a?.side === b?.side && a?.from === b?.from && a?.to === b?.to;
  });
  return index < 0 ? notes.length : index;
}
