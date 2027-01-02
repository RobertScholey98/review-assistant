import type { Seen } from "../../core/learning/types";
import type { ItemAnchor, ItemId, WorkspaceMark } from "../../core/types";
import { flat } from "../workspace/stored";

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

/** Whether two readings of an item's notes hold the same words about the same places. The order of a note's fields says nothing. */
export function sameNotes(a: readonly Note[], b: readonly Note[]): boolean {
  return flat(a) === flat(b);
}

/** A note as a list names it for the dialog that opens it: the note, and where it stood in the list. */
export type PickedNote = { readonly note: Note; readonly at: number };

/**
 * Where a picked note stands among an item's notes as they are read now, or -1 when it is no longer there. Each reading
 * of the marks makes new objects of the same notes, so a note is known by what it says, where, and at which commits.
 * Of several alike in all that, it is the one where it was picked, and the first of them when that place holds another.
 */
export function pickedIndex(notes: readonly Note[], { note, at }: PickedNote): number {
  const picked = (other: Note | undefined) => other !== undefined && sameNotes([other], [note]);
  return picked(notes[at]) ? at : notes.findIndex(picked);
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
