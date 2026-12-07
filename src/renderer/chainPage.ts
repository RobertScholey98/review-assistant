/**
 * What the item page works out about its comment chains with no DOM: whether chains sit in the margin, where a chain
 * sits, the order chains stack in, what a chain is called, who wrote each entry, and where unsent words are kept.
 * `Chains.tsx` measures the page and draws from these.
 */
import type { ChainEntry, ChainN, ChainView, DiveSpot, ItemAnchor, ItemId, SectionId } from "../core/types";
import { quoteLine } from "./divePage";

/** A chain about words the user selected: in a section of the item page, or in the review's diff. */
export type SelectionAnchor = Extract<ItemAnchor, { readonly kind: "section" | "diff" }>;

/** Words the user selected, as the dive layer reads them: the section the selection starts in, and its place in the diff for one made there. */
export type Selected = { readonly section: SectionId; readonly diff: DiveSpot | null; readonly quote: string };

/** A selection a comment starts from, with the box its words take up and the viewer's element for one in the diff. */
export type Commenting = Selected & { readonly box: DOMRect; readonly surface: HTMLElement | null; readonly words: readonly Range[] };

/** What a chain started from a selection is about. One in the diff is about the diff, wherever the page draws it. */
export const anchorOf = (item: ItemId, from: Selected): SelectionAnchor =>
  from.diff === null ? { kind: "section", item, section: from.section, quote: from.quote } : { kind: "diff", item, diff: from.diff, quote: from.quote };

/** The section a chain's marker sits by. A chain from the diff sits under Files, as a dive from the diff does. */
export const chainSection = (anchor: SelectionAnchor): SectionId => (anchor.kind === "diff" ? "files" : anchor.section);

/** A character of a section's words: which of its texts, in page order, and the offset into that text. */
export type TextPoint = { readonly text: number; readonly offset: number };

/**
 * A section's words with no whitespace, and where each of their characters sits in the section's texts. Whitespace
 * counts for nothing, since a quote puts a line break between blocks the page draws with none. One index serves every
 * chain in the section.
 */
export type WordIndex = { readonly words: string; readonly at: readonly TextPoint[] };

export function indexWords(texts: readonly string[]): WordIndex {
  const kept: string[] = [];
  const at: TextPoint[] = [];
  texts.forEach((text, i) => {
    for (let offset = 0; offset < text.length; offset += 1) {
      const char = text.charAt(offset);
      if (/\s/.test(char)) continue;
      kept.push(char);
      at.push({ text: i, offset });
    }
  });
  return { words: kept.join(""), at };
}

/**
 * Where a chain's quote occurs in a section's words: its first character and its last that is not a space. A quote cut
 * short with an ellipsis matches on the words before it, and one that occurs twice is found where it occurs first. Null
 * when the quote does not occur, which is the case for words a rewrite took away and for words in a fold that is shut.
 */
export function findQuote(index: WordIndex, quote: string): { readonly start: TextPoint; readonly end: TextPoint } | null {
  const wanted = quote.replace(/…$/, "").replace(/\s+/g, "");
  if (wanted === "") return null;
  const from = index.words.indexOf(wanted);
  const [start, end] = [index.at[from], index.at[from + wanted.length - 1]];
  return from === -1 || start === undefined || end === undefined ? null : { start, end };
}

/** How the item page draws its chains on selections: as cards in the margin right of the content, or as markers on its edge. */
export type ChainLayout = "margin" | "markers";

/**
 * The layout a column `column` px wide gives, with the page centred in it at `page` px. The margin is the gutter right
 * of the page, and it shows when that gutter holds a card `card` px wide and the `gap` before it.
 */
export function chainLayout({ column, page, card, gap }: { readonly column: number; readonly page: number; readonly card: number; readonly gap: number }): ChainLayout {
  return (column - page) / 2 >= card + gap ? "margin" : "markers";
}

/** Something that stands in a strip down the page: its key, the top it wants, and its height. */
export type Wanted<K extends number> = { readonly key: K; readonly top: number; readonly height: number };

/**
 * The tops of things in one strip, each as near the top it wants as the ones above it allow, and `gap` apart. They go
 * down the strip in the order of the tops they want, and two that want the same top go by key.
 */
export function stack<K extends number>(wants: readonly Wanted<K>[], gap: number): ReadonlyMap<K, number> {
  const tops = new Map<K, number>();
  let free = -Infinity;
  for (const want of [...wants].sort((a, b) => a.top - b.top || a.key - b.key)) {
    const top = Math.max(want.top, free);
    tops.set(want.key, top);
    free = top + want.height + gap;
  }
  return tops;
}

/** A chain as a button's name or a sentence names it: by the words it quotes, or by its first words when it is about the whole item. */
export function chainName(chain: Pick<ChainView, "anchor" | "entries">): string {
  return chain.anchor.kind === "item" ? `comment "${quoteLine(chain.entries[0]?.text ?? "")}"` : `comment on "${quoteLine(chain.anchor.quote)}"`;
}

/** Who wrote an entry of a chain, and what kind of words it is. */
export function entryWho(entry: ChainEntry): string {
  switch (entry.kind) {
    case "comment":
      return "You";
    case "ask":
      return "You asked";
    case "request":
      return "You asked for a change";
    case "reply":
      return entry.thread === null ? "The agent replied" : `Thread ${entry.thread} replied`;
  }
}

/** Whose unsent words a box holds: a chain's next words, or the first words of a chain still to start. */
export type DraftFor = { readonly kind: "chain"; readonly n: ChainN } | ItemAnchor;

/**
 * The key a box's unsent words are kept under for the review. A new chain's words are kept by what it would be about,
 * so the same selection, or Answer on the same question, opens its box with them again.
 */
export function draftKey(about: DraftFor): string {
  switch (about.kind) {
    case "chain":
      return `chain ${about.n}`;
    case "item":
      return `item ${about.item}`;
    case "section":
      return `section ${about.item} ${about.section} ${about.quote}`;
    case "diff": {
      const { file, lines } = about.diff;
      return `diff ${about.item} ${file} ${lines === null ? "file" : `${lines.side} ${lines.from}-${lines.to}`} ${about.quote}`;
    }
  }
}
