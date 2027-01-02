import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ItemId, ItemListing, ReviewView } from "../../src/core/types";
import type { Note } from "../../src/renderer/feedback/notes";
import type { Progress } from "../../src/renderer/progress/Changes";
import { drawn, propsOf, undrawn } from "./drawn";

/**
 * The note that Edit note opens from the list of what to revisit. The marks are read again whenever the host says they
 * changed, and each reading makes new objects of the same notes. So the list says which note was picked by what names
 * it: its words, its place and the commits it was written at, and among notes alike in all of that, its position.
 */
const item = "pencil" as ItemId;
const now = { tip: "b".repeat(40), base: "c".repeat(40) };
const earlier = { tip: "a".repeat(40), base: "c".repeat(40) };
const passage = { kind: "section", item, section: "why", quote: "one lock" } as const;
const review = {
  review: { id: "r_example1", settledAt: null }, ownership: "mine", items: [{ id: item, title: "The lock" }], itemChains: [], chains: [],
  git: { kind: "ok", baseSha: now.base, mergeBase: now.base, tipSha: now.tip },
} as unknown as ReviewView;
const listed = [{ id: item, title: "The lock", approval: { state: "none" } }] as unknown as ItemListing[];

type Props = Record<string, unknown>;

/** The list over `notes`, which `readAgain` replaces with the same notes as another reading gives them. */
async function revisit(notes: readonly Note[]) {
  const reading = {
    ready: true, parked: new Set<ItemId>(), reminders: new Map(), read: new Set<ItemId>(), decisions: new Map(), save: vi.fn(), ownSave: () => false,
    notes: new Map([[item, notes.map((note) => note.text).join("\n\n")]]), noteSources: new Map([[item, notes]]),
  };
  vi.doMock("../../src/renderer/readingState", async (original) => {
    const { createContext } = await import("react");
    return { ...(await original<typeof import("../../src/renderer/readingState")>()), ReadingContext: createContext(reading), useReading: () => reading };
  });
  const nothing = vi.fn();
  const host = { review, api: {}, tell: nothing, refresh: nothing, showNotice: nothing };
  const part = await drawn(() => import("../../src/renderer/progress/Revisit"), ({ Revisit }) => {
    const list = Revisit({ progress: { review, item: nothing, chain: nothing } as unknown as Progress, items: listed, noteHost: host as never, onOrigin: nothing, revisit: false }) as ReactNode;
    const opened = (function find(node: ReactNode): ReactElement<Props> | undefined {
      if (Array.isArray(node)) return node.map(find).find(Boolean);
      const element = node as ReactElement<Props> | null;
      if (!element?.props || typeof element.props !== "object") return undefined;
      return "selected" in element.props && "close" in element.props ? element : find(element.props["children"] as ReactNode);
    })(list);
    return { list, dialog: opened && (opened.type as (props: Props) => ReactNode)(opened.props) };
  });
  return {
    /** Presses Edit note on the note at `index`, and answers what the dialog then holds: which note it is on, and its words. */
    edit: (index: number, between: () => void = () => {}) => {
      const row = propsOf(part.again()!.list, (props) => props["data-status-note"] === index);
      (propsOf(row!["children"] as ReactNode, (props) => "data-status-note-edit" in props)!["onClick"] as () => void)();
      between();
      const dialog = part.again()!.dialog;
      return { at: propsOf(dialog, (props) => "onValueChange" in props && "items" in props)?.["value"], words: propsOf(dialog, (props) => props["aria-label"] === "Note")?.["value"] };
    },
    /** The host says the marks changed, and the page reads them: the same notes, as new objects with their fields in another order. */
    readAgain: (read: readonly Note[] = notes) => {
      reading.notes.set(item, read.map((note) => note.text).join("\n\n"));
      reading.noteSources.set(item, read.map(({ about, text, seen }) => ({ text, ...(seen && { seen: { ...seen } }), about: { ...about } }) as Note));
    },
  };
}

afterEach(() => {
  vi.doUnmock("../../src/renderer/readingState");
  undrawn();
});

it("opens the note that was picked when the notes were read again before its dialog was drawn", async () => {
  // The second was written on an earlier commit, so nothing about where the user is now leads to it.
  const notes: Note[] = [{ about: { kind: "item", item }, text: "Ask about the retry.", seen: now }, { about: passage, text: "Is one lock enough?", seen: earlier }];
  const list = await revisit(notes);
  expect(list.edit(1, list.readAgain)).toEqual({ at: 1, words: "Is one lock enough?" });
});

it("opens the second of two notes on the same words", async () => {
  const notes: Note[] = [{ about: passage, text: "Is one lock enough?", seen: now }, { about: passage, text: "And who holds it?", seen: now }];
  const list = await revisit(notes);
  expect(list.edit(1, list.readAgain)).toEqual({ at: 1, words: "And who holds it?" });
});

it("opens the one that was picked of two notes alike in everything", async () => {
  const notes: Note[] = [{ about: passage, text: "Is one lock enough?", seen: now }, { about: passage, text: "Is one lock enough?", seen: now }];
  const list = await revisit(notes);
  expect(list.edit(1, list.readAgain)).toEqual({ at: 1, words: "Is one lock enough?" });
});

it("opens the picked note where it stands now, when another window removed one before it", async () => {
  const notes: Note[] = [{ about: { kind: "item", item }, text: "Ask about the retry.", seen: now }, { about: passage, text: "Is one lock enough?", seen: earlier }];
  const list = await revisit(notes);
  expect(list.edit(1, () => list.readAgain([notes[1]!]))).toEqual({ at: 0, words: "Is one lock enough?" });
});

it("opens a new note on the same place when the picked note is no longer among them", async () => {
  const notes: Note[] = [{ about: { kind: "item", item }, text: "Ask about the retry.", seen: now }, { about: passage, text: "Is one lock enough?", seen: earlier }];
  const list = await revisit(notes);
  // Another window rewrote it. The dialog offers no other note in its place.
  expect(list.edit(1, () => list.readAgain([notes[0]!, { ...notes[1]!, text: "One lock is enough." }]))).toEqual({ at: 2, words: "" });
});
