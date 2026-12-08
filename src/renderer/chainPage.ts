/**
 * What the window works out about comment chains and rounds with no DOM: whether chains sit in the margin, where a
 * chain sits, the order chains stack in, which fold to a marker, what a chain is called, who wrote each entry, where
 * unsent words are kept, which replies are news, and what the header says of the rounds. `Chains.tsx` and
 * `Rounds.tsx` measure and draw from these.
 */
import { noTipCheckout, roundRetries, roundWords } from "../core/machines";
import type { ChainEntry, ChainN, ChainState, ChainView, DiveSpot, ItemAnchor, ItemId, RoundChain, RoundView, SectionId } from "../core/types";
import { plainProse } from "../core/voice";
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

/** The layout, and how many px left of centre the page sits for it. */
export type ChainPlace = { readonly layout: ChainLayout; readonly shift: number };

/** How far left of centre the page and the verdict bar sit, and whether they glide there or jump. */
export type PageShift = { readonly px: number; readonly glide: boolean };

/**
 * The layout a column `column` px wide gives a page `page` px wide. The margin shows when the column holds the page, the
 * `gap` and a card `card` px wide side by side. The page then moves left of centre by what the gutter right of it lacks
 * for the gap and the card, rounded up to a whole pixel, while `chains`: the item has a chain the margin places. Only
 * its place moves, never its width.
 */
export function chainLayout({ column, page, card, gap, chains }: { readonly column: number; readonly page: number; readonly card: number; readonly gap: number; readonly chains: boolean }): ChainPlace {
  if (column < page + gap + card) return { layout: "markers", shift: 0 };
  return { layout: "margin", shift: chains ? Math.max(0, Math.ceil(card + gap - (column - page) / 2)) : 0 };
}

/** What changed the shift the layer measured: the column's or the page's width, or whether the item has a chain the margin places. */
export type ShiftCause = "width" | "chains";

/**
 * What the layer tells the page of the shift it measured, or null when the page sits there already. `last` is the
 * shift the layer last reported, or null before its first, when the page sits centred. The first jumps, so an item
 * opens in its place, and so does a change of width, so the page keeps up with a drag. A change of chains glides.
 */
export function shiftReport(last: number | null, next: number, cause: ShiftCause): PageShift | null {
  if (next === (last ?? 0)) return null;
  return { px: next, glide: last !== null && cause === "chains" };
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
      return "You commented";
    case "ask":
      return "You asked";
    case "request":
      return "You asked for a change";
    case "reply":
      return entry.by.kind === "author" ? "The author replied" : "The Ask thread answered";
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

/**
 * Whether a chain in the margin folds to its marker while its card is shut. An approved chain needs nothing more, and a
 * working one waits on the author, so the margin is kept for chains that wait on the user.
 */
export const foldsInMargin = (state: ChainState): boolean => state === "approved" || state === "working";

/**
 * The chains of an item whose newest reply came after an earlier reading of the same item. A chain the earlier reading
 * lacked counts once it has a reply.
 */
export function repliedChains(before: readonly ChainView[], after: readonly ChainView[]): readonly ChainView[] {
  const lastReply = (chain: ChainView) => chain.entries.findLast((entry) => entry.kind === "reply")?.seq ?? 0;
  const seen = new Map(before.map((chain) => [chain.n, lastReply(chain)]));
  return after.filter((chain) => lastReply(chain) > (seen.get(chain.n) ?? 0));
}

/** The heading of the notice that replies landed on chains of the item on the page. */
export const repliedTitle = (count: number): string => (count === 1 ? "A comment has a reply" : `${count} comments have replies`);

/** What replies that landed tell the user: a line for a screen reader, and a notice of the ones out of sight, whose Show opens the first. */
export type ReplyNews = { readonly line: string; readonly notice: { readonly title: string; readonly detail: string; readonly chain: ChainN } | null };

/**
 * What the replies since an earlier reading of the item tell the user, or null when none landed. In the margin a chain
 * on a selection shows its card again by itself, so only a chain drawn as a marker, or one under Comments, raises the
 * notice, and not while its card is open or in sight: `shown` holds those chains. The notice quotes the first one's reply.
 */
export function replyNews(before: readonly ChainView[], after: readonly ChainView[], layout: ChainLayout, shown: ReadonlySet<ChainN>): ReplyNews | null {
  const replied = repliedChains(before, after);
  if (replied.length === 0) return null;
  const unseen = replied.filter((chain) => !shown.has(chain.n) && (chain.anchor.kind === "item" || layout === "markers"));
  const first = unseen[0];
  const reply = first?.entries.findLast((entry) => entry.kind === "reply")?.text ?? "";
  return {
    line: `${repliedTitle(replied.length)}.`,
    notice: first === undefined ? null : { title: repliedTitle(unseen.length), detail: roundWords(plainProse(reply)), chain: first.n },
  };
}

/**
 * The line an open chain shows, beside Retry, when the round that took its latest request was not sent, stopped, failed
 * or was lost. Null for a chain in any other state, or whose round still runs.
 */
export function chainRoundLine(chain: Pick<ChainView, "state" | "round">): string | null {
  const { round } = chain;
  if (chain.state !== "open" || round === null || !roundRetries(round.status)) return null;
  switch (round.status.kind) {
    case "unsent":
      return `Round ${round.n} was not sent. ${round.status.error}`;
    case "stopped":
      return `Round ${round.n} stopped before the author replied to this.`;
    case "failed":
      return `Round ${round.n} failed before the author replied to this.`;
    default:
      return `Round ${round.n} was lost: T3 no longer has the author's thread.`;
  }
}

/** What a round underway is doing, as the header's Underway says it. A round that was not sent shows T3's reason under it. */
export function underwayLine(round: RoundView): string {
  // A chain whose Ask was answered reads waiting while the round still owes it, so the count is what the round owes.
  const owed = round.chains.filter((chain) => chain.owed).length;
  const unanswered = `${owed} comment${owed === 1 ? "" : "s"} unanswered`;
  switch (round.status.kind) {
    case "sending":
      return "Being sent to the author";
    case "unsent":
      return "Not sent";
    case "working":
      return "The author is at work on it";
    case "stopped":
      return `The author stopped with ${unanswered}`;
    case "failed":
      return `The author's run failed with ${unanswered}`;
    case "lost":
      return "T3 no longer has the author's thread";
    case "answered":
      return "Every comment has a reply";
  }
}

/** Why no round can go to the author, or null: no checkout has the tip out for them to work in. Send changes and Retry are off for it. */
export const roundBlocked = (tip: string, tipCheckout: string | null): string | null => (tipCheckout === null ? `${noTipCheckout(tip)} Check it out to send changes` : null);

/** Why Send changes is off, or null when it sends: the review is settled, the open round holds no request, or `roundBlocked`. */
export function sendBlocked({ settled, requests, tip, tipCheckout }: { readonly settled: boolean; readonly requests: number; readonly tip: string; readonly tipCheckout: string | null }): string | null {
  if (settled) return "This review is settled, so it takes no changes";
  if (requests === 0) return "Nothing to send. Comment on the item's words and press Request change";
  return roundBlocked(tip, tipCheckout);
}

/** What the dropdown's trigger shows: a round that needs Retry, one still underway, or none, and the words that name it. */
export type RoundsLook = { readonly kind: "retry" | "underway" | "idle"; readonly name: string };

/** The trigger's look. A settled review offers no Retry, so a round that ended there reads as underway. */
export function roundsLook(underway: readonly RoundView[], settled: boolean): RoundsLook {
  const count = `${underway.length} round${underway.length === 1 ? "" : "s"} underway`;
  if (!settled && underway.some((round) => roundRetries(round.status))) return { kind: "retry", name: `${count}, one needs Retry` };
  if (underway.length > 0) return { kind: "underway", name: count };
  return { kind: "idle", name: "nothing underway" };
}

/** A heading of the open round's list and the rows under it: one item's chains, or those about the whole review. */
export type RoundGroup = { readonly key: string; readonly title: string; readonly chains: readonly RoundChain[] };

/** The open round's rows under their item's title, in the order each item first comes. */
export function roundGroups(rows: readonly RoundChain[]): readonly RoundGroup[] {
  const groups = new Map<string, { readonly title: string; readonly chains: RoundChain[] }>();
  for (const row of rows) {
    const key = row.item === null ? "review" : `item ${row.item.id}`;
    const title = row.item === null ? "The whole review" : row.item.title === null ? "A removed item" : plainProse(row.item.title);
    const group = groups.get(key) ?? { title, chains: [] };
    group.chains.push(row);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}
