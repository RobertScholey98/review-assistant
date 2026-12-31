import { expect, it } from "vitest";
import type { ItemId } from "../../src/core/types";
import { sameNotes } from "../../src/renderer/feedback/Promotion";
import { savedNotes, type Note } from "../../src/renderer/feedback/notes";

const item = "pencil" as ItemId;
const seen = { tip: "a".repeat(40), base: "b".repeat(40) };
const passage = { kind: "section", item, section: "why", quote: "one lock" } as const;
const quoted: Note = { about: passage, text: "Is one lock enough?", seen };
const whole: Note = { about: { kind: "item", item }, text: "Ask about the retry." };

it("tells notes that changed elsewhere from the same notes read again, though their words together are the same", () => {
  const opened = [quoted, whole];
  const words = opened.map((note) => note.text).join("\n\n");
  // What the server sends back after a save and what it lists later hold the same fields in another order.
  const again: Note[] = [{ seen: { base: seen.base, tip: seen.tip }, text: quoted.text, about: { quote: "one lock", section: "why", item, kind: "section" } }, { ...whole, seen: undefined }];
  expect(sameNotes(savedNotes(item, words, again), opened)).toBe(true);

  // Another client moved a note to another passage, read it on a later commit, or made one note of the two.
  expect(sameNotes([{ ...quoted, about: { ...passage, quote: "one lock per queue" } }, whole], opened)).toBe(false);
  expect(sameNotes([{ ...quoted, seen: { ...seen, tip: "c".repeat(40) } }, whole], opened)).toBe(false);
  expect(sameNotes(savedNotes(item, words, [{ about: whole.about, text: words }]), opened)).toBe(false);
  expect(sameNotes(savedNotes(item, words), opened)).toBe(false);
  expect(sameNotes([whole, quoted], opened)).toBe(false);
});
