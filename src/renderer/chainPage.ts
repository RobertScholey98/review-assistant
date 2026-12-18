/**
 * What the window works out about comment chains and rounds with no DOM: whether chains sit in the margin, where a
 * chain sits, the order chains stack in, which fold to a marker, what a chain is called, who wrote each entry, where
 * unsent words are kept, which replies are news, and what the header says of the rounds. `Chains.tsx` and
 * `Rounds.tsx` measure and draw from these.
 */
import { noTipCheckout, roundRetries, roundWords, tighteningNeeded } from "../core/machines";
import {
  type AskStatus,
  type ChainAnchor,
  type ChainEntry,
  type ChainN,
  type ChainView,
  type ChoreRound,
  type DisposableThread,
  type DiveSpot,
  type ItemAnchor,
  type ItemId,
  type PrStanding,
  type ReviewView,
  type RoundChain,
  type RoundKind,
  type RoundN,
  type RoundStatus,
  type RoundView,
  type SectionId,
} from "../core/types";
import { plainProse } from "../core/voice";
import { line, quoteLine, waitClock, type PhaseLine } from "./divePage";

/** A chain about words the user selected: in a section of the item page, or in the review's diff. */
export type SelectionAnchor = Extract<ItemAnchor, { readonly kind: "section" | "diff" }>;

/** Words the user selected, as the dive layer reads them: the section the selection starts in, and its place in the diff for one made there. */
export type Selected = { readonly section: SectionId; readonly diff: DiveSpot | null; readonly quote: string };

/** A selection a comment starts from, with the box its words take up and the viewer's element for one in the diff. */
export type Commenting = Selected & { readonly box: DOMRect; readonly surface: HTMLElement | null; readonly words: readonly Range[] };

/** What a chain started from a selection is about. One in the diff is about the diff, wherever the page draws it. */
export const anchorOf = (item: ItemId, from: Selected): SelectionAnchor =>
  from.diff === null ? { kind: "section", item, section: from.section, quote: from.quote } : { kind: "diff", item, diff: from.diff, quote: from.quote };

/** The section a chain's marker sits by. A chain from the diff sits under The files, as a dive from the diff does. */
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
export function findQuote(index: WordIndex, quote: string, unique = false): { readonly start: TextPoint; readonly end: TextPoint } | null {
  const wanted = quote.replace(/…$/, "").replace(/\s+/g, "");
  if (wanted === "") return null;
  const from = index.words.indexOf(wanted);
  if (unique && index.words.indexOf(wanted, from + 1) !== -1) return null;
  const [start, end] = [index.at[from], index.at[from + wanted.length - 1]];
  return from === -1 || start === undefined || end === undefined ? null : { start, end };
}

/** How the item page draws its chains on selections: as cards in the margin right of the content, or as markers on its edge. */
export type ChainLayout = "margin" | "markers";

/** The layout, and how many px left of centre the page sits for it. */
export type ChainPlace = { readonly layout: ChainLayout; readonly shift: number };

/** How far left of centre the page and the verdict bar sit, and whether they glide there or jump. */
export type PageShift = { readonly px: number; readonly glide: boolean };

/** Use the spare width on the right for comments without narrowing the document. */
export function chainLayout({ column, page, card, gap, chains, reserve = false }: {
  column: number; page: number; card: number; gap: number; chains: boolean; reserve?: boolean;
}): ChainPlace {
  const spare = column - page;
  const margin = card + gap;
  if (reserve) {
    // Keep at least half a card on the left before showing full replies
    // on the right. Both layouts meet at a quarter-card shift, independent
    // of whether the first reply has arrived.
    const gutter = spare / 2;
    if (gutter < margin * 0.75) {
      return { layout: "markers", shift: Math.max(0, Math.round(gutter - margin * 0.5)) };
    }
    return { layout: "margin", shift: Math.max(0, Math.ceil(margin - gutter)) };
  }
  if (spare < margin) return { layout: "markers", shift: 0 };
  return { layout: "margin", shift: chains ? Math.max(0, Math.ceil(margin - spare / 2)) : 0 };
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

/** Whether a chain is about a whole thing, the item or the review, and so drawn under a Comments section rather than by words it quotes. */
export const aboutWhole = (anchor: ChainAnchor): anchor is Extract<ChainAnchor, { readonly kind: "item" | "review" }> => anchor.kind === "item" || anchor.kind === "review";

/** A chain as a button's name or a sentence names it: by the words it quotes, or by its first words when it is about the whole item or review. */
export function chainName(chain: Pick<ChainView, "anchor" | "entries">): string {
  return aboutWhole(chain.anchor) ? `comment "${quoteLine(chain.entries[0]?.text ?? "")}"` : `comment on "${quoteLine(chain.anchor.quote)}"`;
}

/** How the user confirms their words: as a question, which a T3 thread of the chain's own answers there, or as a request for the author. */
export type Confirm = "ask" | "request";

/**
 * What each confirm takes and says: its chord as the window shows it and as `aria-keyshortcuts` names it, the step a
 * refused start names, the call that starts a chain with it, the action that adds it to a chain, and what a screen
 * reader is told once the server has it.
 * Ctrl+Enter sends a request, as a box everywhere else sends.
 */
export const CONFIRM = {
  ask: { chord: "Alt+Enter", keys: "Alt+Enter", start: "question", starts: "startAsk", action: "ask_chain", added: "Question asked", addedTo: "Your question was added to the comment." },
  request: { chord: "Ctrl+Enter", keys: "Control+Enter Meta+Enter", start: "comment", starts: "startChain", action: "request_chain", added: "Comment added", addedTo: "Your words were added to the comment." },
} as const satisfies Record<Confirm, { readonly chord: string; readonly keys: string; readonly start: string; readonly starts: StartCall; readonly action: string; readonly added: string; readonly addedTo: string }>;

/** The `Api` call that starts a chain with a press. */
type StartCall = "startAsk" | "startChain" | "startDiscuss";

/**
 * What Discuss in T3 says, as `CONFIRM` holds what the two confirms say: its button, the step a refused start names, the
 * calls that start it in a new chain and on a chain, and what a screen reader is told once the server has it. `addedTo`
 * follows words added to a chain, and `soFar` a press on a chain's empty box. It has no chord. Once a chain's thread has
 * started, the button reads `again` with the hint `againHint`.
 */
export const DISCUSS = {
  label: "Discuss in T3",
  again: "New discussion",
  againHint: "Starts another T3 thread. The earlier one stays in T3.",
  start: "discussion",
  starts: "startDiscuss",
  action: "discuss_chain",
  added: "Comment added",
  starting: "A thread is starting in T3 to discuss it.",
  addedTo: "Your words were added to the comment, and a thread is starting in T3 to discuss it.",
  soFar: "A thread is starting in T3 to discuss the comment so far.",
} as const;

/** What the user pressed in a box: one of the two confirms, or Discuss in T3. */
export type Press = Confirm | "discuss";

/** What a press starts a chain with or adds to one, and what it says, from `CONFIRM` or `DISCUSS`. */
export const pressWords = (as: Press) => (as === "discuss" ? DISCUSS : CONFIRM[as]);

/** What a screen reader is told once words are added to a chain, or once Discuss in T3 on its empty box is taken. */
export const addedLine = (as: Press, text: string): string => (as === "discuss" && text === "" ? DISCUSS.soFar : pressWords(as).addedTo);

/**
 * Whether Discuss in T3 is on in a box, from its words and its chain's disposable thread, or null for a box that would
 * start a new chain. It is on with words, or with the box empty on a chain, which starts the thread on the chain so far.
 * It is off while the chain's thread starts, since the server refuses a second start then.
 */
export const discussOn = (words: string, thread: DisposableThread["kind"] | null): boolean => thread !== "starting" && (words.trim() !== "" || thread !== null);

/** What Discuss in T3 reads in a box, and its hint, from the box's chain's disposable thread, or null for a new chain. */
export const discussButton = (thread: DisposableThread["kind"] | null): { readonly label: string; readonly hint: string | null } =>
  thread === "started" ? { label: DISCUSS.again, hint: DISCUSS.againHint } : { label: DISCUSS.label, hint: null };

/** The confirm a key press in a box asks for, or null. AltGr reads as Ctrl and Alt together, so it asks for neither. */
export function chordOf(keys: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">): Confirm | null {
  if (keys.key !== "Enter" || keys.shiftKey) return null;
  const ctrl = keys.ctrlKey || keys.metaKey;
  if (keys.altKey) return ctrl ? null : "ask";
  return ctrl ? "request" : null;
}

/** What a screen reader is told once a chain starts: by the heading of the section its card or marker sits by, or that it sits under Comments. */
export function startedLine(as: Press, heading: string | null, layout: ChainLayout): string {
  const { added } = pressWords(as);
  const placed = heading === null ? `${added} under Comments.` : `${added}. Its ${layout === "margin" ? "card" : "marker"} sits by ${heading}.`;
  return as === "discuss" ? `${placed} ${DISCUSS.starting}` : placed;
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
      return entry.by.kind === "author" ? "The author replied" : "Answer";
  }
}

/** Who wrote an entry, as the head over its words names them. */
export function entryName(entry: ChainEntry): string {
  if (entry.kind !== "reply") return "You";
  return entry.by.kind === "author" ? "The author" : "Answer";
}

/** What kind of words the user wrote, as the tag in the head over them names it. A reply has none. */
export function entryTag(entry: ChainEntry): string | null {
  switch (entry.kind) {
    case "comment":
      return "Comment";
    case "ask":
      return "Question";
    case "request":
      return "Change request";
    case "reply":
      return null;
  }
}

/** One entry of the conversation that Comments draws, from the chains about the whole item or the whole review. */
export type Said = {
  readonly chain: ChainN;
  readonly entry: ChainEntry;
  /** The user wrote it, so it sits on the right. An agent's reply sits on the left. */
  readonly mine: boolean;
  /** It is its chain's last entry, so the chain's state, lines and buttons sit under it. */
  readonly last: boolean;
  /** The entry of its own chain it follows, when the entry before it in the conversation is of another chain. Null for a chain's first entry. */
  readonly answers: ChainEntry | null;
  /** The round of the request an author's reply follows. Null for every other entry. */
  readonly round: RoundN | null;
};

const at = (entry: ChainEntry): number => Date.parse(entry.at);

/**
 * Every entry of the chains about a whole thing, oldest first, as one conversation. Two entries at the same moment go by
 * chain, then by their place in it. An entry that follows one of another chain names the entry of its own it answers.
 * A chain with no entries has nothing here. The store writes a chain with its first entry, so none reaches the page.
 */
export function conversationOf(chains: readonly Pick<ChainView, "n" | "anchor" | "entries">[]): readonly Said[] {
  const all = chains
    .filter((chain) => aboutWhole(chain.anchor))
    .flatMap((chain) => {
      let asked: RoundN | null = null;
      return chain.entries.map((entry, i) => {
        const round = entry.kind === "reply" && entry.by.kind === "author" ? asked : null;
        if (entry.kind === "request" && entry.round !== null) asked = entry.round;
        return { chain: chain.n, entry, before: chain.entries[i - 1] ?? null, last: i === chain.entries.length - 1, round };
      });
    })
    .sort((a, b) => at(a.entry) - at(b.entry) || a.chain - b.chain || a.entry.seq - b.entry.seq);
  return all.map(({ chain, entry, before, last, round }, i) => ({
    chain,
    entry,
    mine: entry.kind !== "reply",
    last,
    answers: i > 0 && all[i - 1]?.chain !== chain ? before : null,
    round,
  }));
}

const CLOCK = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const DATE_AND_YEAR = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** The time an entry was written, as its head shows it: hours and minutes on the user's clock. */
export const clockOf = (iso: string): string => CLOCK.format(new Date(iso));

/**
 * The day an entry was written, as the line over the day's first entry names it: Today, Yesterday, or its date. `now` is
 * the time in milliseconds. Days are the user's calendar days, so a day that loses or gains an hour to the clocks
 * changing is still one day.
 */
export function dayOf(iso: string, now: number): string {
  const [then, today] = [new Date(iso), new Date(now)];
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (then.toDateString() === today.toDateString()) return "Today";
  if (then.toDateString() === yesterday.toDateString()) return "Yesterday";
  return (then.getFullYear() === today.getFullYear() ? DATE : DATE_AND_YEAR).format(then);
}

/**
 * What follows an Ask in its chain, as a dive's chat words a message's delivery, or null once T3 has it. It is "sending"
 * only while the app is sending it. One T3 refused, and one waiting behind it, are not sent.
 */
export function askNote(entry: Extract<ChainEntry, { readonly kind: "ask" }>, status: AskStatus | null): "sending" | "not sent" | null {
  if (entry.delivery.state === "sent") return null;
  return entry.delivery.state === "failed" || status?.kind === "unsent" ? "not sent" : "sending";
}

/** Whose unsent words a box holds: a chain's next words, or the first words of a chain still to start. */
export type DraftFor = { readonly kind: "chain"; readonly n: ChainN } | ChainAnchor;

/**
 * The key a box's unsent words are kept under for the review. A new chain's words are kept by what it would be about,
 * so the same selection, or the box under the same question, opens with them again.
 */
export function draftKey(about: DraftFor): string {
  switch (about.kind) {
    case "chain":
      return `chain ${about.n}`;
    case "item":
      return `item ${about.item}`;
    case "review":
      return "review";
    case "section":
      return `section ${about.item} ${about.section} ${about.quote}`;
    case "diff": {
      const { file, lines } = about.diff;
      return `diff ${about.item} ${file} ${lines === null ? "file" : `${lines.side} ${lines.from}-${lines.to}`} ${about.quote}`;
    }
  }
}

/** What an open chain says under its last entry while the user's latest words in it are a request that waits in the open round. */
export const IN_OPEN_ROUND = "In the open round. Send changes sends it to the author.";

/** Whether an open chain's latest words from the user are a request no round has taken yet. */
export function inOpenRound(chain: Pick<ChainView, "state" | "entries">): boolean {
  const latest = chain.entries.findLast((entry) => entry.kind !== "reply");
  return chain.state === "open" && latest?.kind === "request" && latest.round === null;
}

/**
 * Whether a chain in the margin folds to its marker while its card is shut. An approved chain needs nothing more, and a
 * working one waits on the author, so the margin is kept for chains that wait on the user. A working chain whose Ask is
 * still unanswered stays as its card, whichever the user wrote last, since its answer, Retry and Open in T3 show there.
 */
export function foldsInMargin(chain: Pick<ChainView, "state" | "ask">): boolean {
  return chain.state === "approved" || (chain.state === "working" && (chain.ask === null || chain.ask.status.kind === "answered"));
}

/**
 * Whether an open chain in the margin folds to its marker once its round is sent again. Its request goes back to work
 * when it is the latest of the user's requests and Asks, and the chain folds unless an Ask of its is unanswered.
 */
export function foldsOnRetry(chain: Pick<ChainView, "entries" | "ask">): boolean {
  const latest = chain.entries.findLast((entry) => entry.kind === "request" || entry.kind === "ask");
  return latest?.kind === "request" && foldsInMargin({ state: "working", ask: chain.ask });
}

/**
 * The chains of an item whose newest reply came after an earlier reading of the same item. A chain the earlier reading
 * lacked counts once it has a reply.
 */
export function repliedChains(before: readonly ChainView[], after: readonly ChainView[]): readonly ChainView[] {
  const lastReply = (chain: ChainView) => chain.entries.findLast((entry) => entry.kind === "reply")?.seq ?? 0;
  const seen = new Map(before.map((chain) => [chain.n, lastReply(chain)]));
  return after.filter((chain) => lastReply(chain) > (seen.get(chain.n) ?? 0));
}

/** The heading of the notice that replies landed on chains of the page. Answers to the user's questions alone say so. */
export function repliedTitle(chains: readonly Pick<ChainView, "entries">[]): string {
  const answers = chains.every((chain) => {
    const last = chain.entries.findLast((entry) => entry.kind === "reply");
    return last?.kind === "reply" && last.by.kind === "ask";
  });
  if (answers) return chains.length === 1 ? "A question has an answer" : `${chains.length} questions have answers`;
  return chains.length === 1 ? "A comment has a reply" : `${chains.length} comments have replies`;
}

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
  const unseen = replied.filter((chain) => !shown.has(chain.n) && (aboutWhole(chain.anchor) || layout === "markers"));
  const first = unseen[0];
  const reply = first?.entries.findLast((entry) => entry.kind === "reply")?.text ?? "";
  return {
    line: `${repliedTitle(replied)}.`,
    notice: first === undefined ? null : { title: repliedTitle(unseen), detail: roundWords(plainProse(reply)), chain: first.n },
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

/** The line a chain's Ask shows under its header, as a dive's row words its phase, and what it offers: Retry, and Open in T3. */
export type AskLine = PhaseLine & { readonly retry: boolean; readonly open: boolean };

type SentAsk = Extract<ChainEntry, { readonly kind: "ask" }> & { readonly delivery: { readonly state: "sent" } };

/**
 * What a chain's Asks are doing, or null for a chain with none or whose every Ask is answered. An Ask being answered
 * counts its clock from when T3 last took one. One blocked waits on the user in T3, and offers Open in T3 once T3 gave
 * the thread's link. One not sent gives T3's reason, and one not sent, stopped, failed or lost offers Retry, except on
 * a settled review, which takes nothing. `now` is the time in milliseconds.
 */
export function askLine(chain: Pick<ChainView, "ask" | "entries">, now: number, settled: boolean): AskLine | null {
  const ask = chain.ask;
  const shown = (text: string, tone: PhaseLine["tone"], more: Partial<PhaseLine> = {}, offers: Partial<Pick<AskLine, "retry" | "open">> = {}): AskLine => ({ ...line(text, tone, more), retry: false, open: false, ...offers });
  const atRest = { retry: !settled };
  switch (ask?.status.kind) {
    case undefined:
    case "answered":
      return null;
    case "sending":
      return shown("Sending your question to T3", "muted", { spins: true });
    case "working": {
      // askStatus reads working only once T3 took the chain's latest Ask, so a sent one is always there.
      const sent = chain.entries.findLast((entry): entry is SentAsk => entry.kind === "ask" && entry.delivery.state === "sent");
      return shown("Your question is being answered", "muted", { spins: true, clock: sent === undefined ? null : waitClock(sent.delivery.at, now) });
    }
    case "blocked":
      return shown("The answer waits on you in T3", "warning", {}, { open: ask.link !== null });
    case "unsent":
      return shown(`Your question didn't reach T3: ${ask.status.error}`, "danger", {}, atRest);
    case "stopped":
      return shown("The thread's run ended with no answer", "warning", {}, atRest);
    case "failed":
      return shown("The thread's run failed before it answered", "danger", {}, atRest);
    case "lost":
      return shown("T3 no longer has this question's thread. Retry starts a new one.", "danger", {}, atRest);
  }
}

/** The line a chain's disposable thread shows, and what it offers: the thread's page in T3, and Retry. */
export type DiscussLine = PhaseLine & { readonly link: string | null; readonly retry: boolean };

/**
 * What a chain's disposable thread is doing, as an Ask's line says it, or null for a chain with none. A started thread
 * offers Open in T3 once T3 gave its link, and a settled review keeps it. A failed start gives T3's reason, and offers
 * Retry, which starts again on the chain so far, except on a settled review.
 */
export function discussLine(discuss: DisposableThread, settled: boolean): DiscussLine | null {
  switch (discuss.kind) {
    case "none":
      return null;
    case "starting":
      return { ...line("Starting a thread in T3", "muted", { spins: true }), link: null, retry: false };
    case "started":
      return { ...line("Discussion started in T3", "muted", { icon: "talk" }), link: discuss.link, retry: false };
    case "failed":
      return { ...line(`The thread couldn't start: ${discuss.error}`, "danger"), link: null, retry: !settled };
  }
}

/**
 * A round underway as the header's Underway lists it: a changes round with the chains it took, or a sync or tighten
 * round, which takes no chain.
 */
export type UnderwayRound = (RoundView & { readonly kind: "changes" }) | (ChoreRound & { readonly kind: Exclude<RoundKind, "changes">; readonly chains: readonly RoundChain[] });

/**
 * Every round underway, in the order they were sent: each changes round that owes a reply, and the sync and the
 * tighten round the author still owes.
 */
export function underwayRounds(review: Pick<ReviewView, "rounds" | "sync" | "tighten">): readonly UnderwayRound[] {
  const chore = (kind: "sync" | "tighten", round: ChoreRound | null): UnderwayRound[] => (round === null ? [] : [{ ...round, kind, chains: [] }]);
  const changes = review.rounds.underway.map((round): UnderwayRound => ({ ...round, kind: "changes" }));
  return [...changes, ...chore("sync", review.sync.round), ...chore("tighten", review.tighten)].sort((a, b) => a.n - b.n);
}

/** A round as Underway names it. */
export function underwayTitle(round: Pick<UnderwayRound, "kind" | "n">): string {
  switch (round.kind) {
    case "changes":
      return `Round ${round.n}`;
    case "sync":
      return `Sync, round ${round.n}`;
    case "tighten":
      return `Tighten, round ${round.n}`;
  }
}

/** What a round of any kind says while it is on its way, was not sent, or lost its author. */
const SENT_LINE = { sending: "Being sent to the author", unsent: "Not sent", lost: "T3 no longer has the author's thread" } as const;
type SentKind = keyof typeof SENT_LINE;
const sentKind = (kind: RoundStatus["kind"]): kind is SentKind => kind in SENT_LINE;

/** What a sync or a tighten round is doing while the author works on it, or once its run ended before it was over. A round the author finished leaves Underway. */
const CHORE_LINE: Record<Exclude<RoundKind, "changes">, Record<Exclude<ChoreRound["status"]["kind"], SentKind>, string>> = {
  sync: {
    working: "The author is bringing the review up to date",
    stopped: "The author stopped before the review was up to date",
    failed: "The author's run failed before the review was up to date",
  },
  tighten: {
    working: "The author is tightening the review",
    stopped: "The author stopped before the review was tightened",
    failed: "The author's run failed before the review was tightened",
  },
};

/** What a round underway is doing, as the header's Underway says it, by its kind and status. A round that was not sent shows T3's reason under it. */
export function underwayLine(round: UnderwayRound): string {
  if (round.kind !== "changes") {
    const { kind } = round.status;
    return sentKind(kind) ? SENT_LINE[kind] : CHORE_LINE[round.kind][kind];
  }
  const { kind } = round.status;
  if (sentKind(kind)) return SENT_LINE[kind];
  // A chain whose Ask was answered reads waiting while the round still owes it, so the count is what the round owes.
  const owed = round.chains.filter((chain) => chain.owed).length;
  const unanswered = `${owed} comment${owed === 1 ? "" : "s"} unanswered`;
  switch (kind) {
    case "working":
      return "The author is at work on it";
    case "stopped":
      return `The author stopped with ${unanswered}`;
    case "failed":
      return `The author's run failed with ${unanswered}`;
    case "answered":
      return "Every comment has a reply";
  }
}

/** Why the author can't be sent what `then` names, or null: no checkout has the tip out for them to work in. */
const tipBlocked = (tip: string, tipCheckout: string | null, then: string): string | null => (tipCheckout === null ? `${noTipCheckout(tip)} Check it out to ${then}.` : null);

/** Why no changes round can go to the author, or null: no checkout has the tip out for them to work in. Send changes and Retry are off for it. */
export const roundBlocked = (tip: string, tipCheckout: string | null): string | null => tipBlocked(tip, tipCheckout, "send changes");

/**
 * Why Retry can't send a round of `kind` again, or null. A changes round and a sync read the tip's code, so each needs a
 * checkout that has it out. A tighten reads only the review's words.
 */
export function retryBlocked(kind: RoundKind, tip: string, tipCheckout: string | null): string | null {
  switch (kind) {
    case "changes":
      return roundBlocked(tip, tipCheckout);
    case "sync":
      return tipBlocked(tip, tipCheckout, "sync");
    case "tighten":
      return null;
  }
}

/** Whether the author is on a sync or tighten round: it is being sent, or the author works on it. A send of its kind waits until it is not. */
const atWork = (round: ChoreRound | null): boolean => round !== null && (round.status.kind === "sending" || round.status.kind === "working");

/** What a sync would ask the author for, in words: the items behind the code and the changed files with no item. Null when it would ask for nothing. */
export function syncCount(behind: number, uncovered: number): string | null {
  const items = behind === 1 ? "1 item is behind the code" : `${behind} items are behind the code`;
  const files = uncovered === 1 ? "1 changed file has no item" : `${uncovered} changed files have no item`;
  if (behind > 0 && uncovered > 0) return `${items} and ${files}`;
  if (behind > 0) return items;
  if (uncovered > 0) return files;
  return null;
}

const SYNC_AT_WORK = "The author is at work on a sync.";

/**
 * The review sidebar's Sync: its label, how much a sync would ask for, its hint, and why a press sends nothing, which is
 * `working` while a sync is being sent or the author works on one, when the label reads Syncing, and `blocked` while no
 * checkout has the tip out. Null when the row is gone: on a settled review, on one with no items, which is still being
 * written and so counts every changed file as one with no item, and with nothing to sync and no sync at work.
 */
export type SyncRow = { readonly label: "Sync" | "Syncing"; readonly count: number; readonly hint: string; readonly off: "working" | "blocked" | null };

export function syncRow({
  settled,
  items,
  sync,
  tip,
  tipCheckout,
}: {
  readonly settled: boolean;
  readonly items: number;
  readonly sync: ReviewView["sync"];
  readonly tip: string;
  readonly tipCheckout: string | null;
}): SyncRow | null {
  if (settled || items === 0) return null;
  const count = sync.behind + sync.uncovered;
  const made = syncCount(sync.behind, sync.uncovered);
  if (atWork(sync.round)) return { label: "Syncing", count, hint: made === null ? SYNC_AT_WORK : `${SYNC_AT_WORK} ${made}.`, off: "working" };
  if (made === null) return null;
  const blocked = tipBlocked(tip, tipCheckout, "sync");
  return { label: "Sync", count, hint: `${made}. ${blocked ?? "Sync asks the author to bring the review up to date."}`, off: blocked === null ? null : "blocked" };
}

/** What the overview's offer to tighten says under its heading, by what is wrong with the review. */
const TIGHTEN_WHY = {
  both: "Some items run past the length limits or use words the review's writing rules ban, and nothing says what order to read them in. Tighten asks the author to rewrite those items and write the order.",
  words: "Some items run past the length limits or use words the review's writing rules ban. Tighten asks the author to rewrite them.",
  order: "Nothing says what order to read its items in. Tighten asks the author to write the order, and you read by it with In order in the sidebar.",
} as const;
/** What the offer adds about the PR description, by how it stands. */
const TIGHTEN_PR_WHY = {
  ok: null,
  missing: "No PR description has been written, so the end of the overview has none to copy. Tighten asks the author to write one from the items.",
  warned: "The PR description runs past its limits or uses words the review's writing rules ban. Tighten asks the author to rewrite it.",
} as const;
const TIGHTEN_AT_WORK = "The author is tightening this review";
const TIGHTEN_KEEPS = "It changes no code, and an item whose files stay the same keeps your approval.";
const TIGHTEN_WAIT = "The author is still writing this review, and writes the reading order and the PR description last. If it is still at work, let it finish before you tighten.";

/**
 * The overview's banner about tightening the review. While the author tightens it, the banner says so and what a
 * tighten keeps. Otherwise it says what is wrong and what Tighten asks for, offers Tighten, says what a tighten keeps,
 * and while the thread that writes the review is open, says to let it finish first. Null on a settled review, on one
 * with no items, and on one with nothing to tighten and no tighten at work.
 */
export type TightenOffer = {
  readonly heading: string;
  /** What is wrong and what Tighten asks for, or null while the author tightens. */
  readonly why: string | null;
  /** Whether Tighten shows. It never does while the author tightens. */
  readonly button: boolean;
  readonly keeps: string;
  /** Why to wait before pressing Tighten, or null. */
  readonly wait: string | null;
};

export function tightenOffer({
  settled,
  items,
  needsTightening,
  hasPath,
  pr,
  round,
  writerOpen,
}: {
  readonly settled: boolean;
  readonly items: number;
  readonly needsTightening: number;
  readonly hasPath: boolean;
  readonly pr: PrStanding;
  readonly round: ChoreRound | null;
  /** Whether the thread that writes the review is open. Whether its agent is still at work, only T3 knows. */
  readonly writerOpen: boolean;
}): TightenOffer | null {
  if (settled || items === 0) return null;
  if (atWork(round)) return { heading: TIGHTEN_AT_WORK, why: null, button: false, keeps: TIGHTEN_KEEPS, wait: null };
  const wrong = tighteningNeeded(needsTightening, hasPath, pr);
  if (wrong === null) return null;
  const words = needsTightening > 0 ? TIGHTEN_WHY[hasPath ? "words" : "both"] : hasPath ? null : TIGHTEN_WHY.order;
  const why = [words, TIGHTEN_PR_WHY[pr]].filter((sentence) => sentence !== null).join(" ");
  return { heading: wrong, why, button: true, keeps: TIGHTEN_KEEPS, wait: writerOpen ? TIGHTEN_WAIT : null };
}

/**
 * What the overview's last section says when the author has written no PR description: that none has, then how one
 * comes. Tighten asks for one on a review with items that is not settled, and the author writes one last on a review
 * still being written.
 */
export function noPrDescription(settled: boolean, items: number): string {
  const none = "No PR description has been written.";
  if (settled) return none;
  return `${none} ${items === 0 ? "The author writes one last, once the items are in." : "Tighten, above, asks the author for one."}`;
}

/** Why Send changes is off, or null when it sends: the review is settled, the open round holds no request, or `roundBlocked`. */
export function sendBlocked({ settled, requests, tip, tipCheckout }: { readonly settled: boolean; readonly requests: number; readonly tip: string; readonly tipCheckout: string | null }): string | null {
  if (settled) return "This review is settled, so it takes no changes";
  if (requests === 0) return "Nothing to send. Comment on the item's words and press Request change.";
  return roundBlocked(tip, tipCheckout);
}

/** What the dropdown's trigger shows: a round that needs Retry, one still underway, or none, and the words that name it. */
export type RoundsLook = { readonly kind: "retry" | "underway" | "idle"; readonly name: string };

/** The trigger's look, from every round underway of any kind. A settled review offers no Retry, so a round that ended there reads as underway. */
export function roundsLook(underway: readonly Pick<RoundView, "status">[], settled: boolean): RoundsLook {
  const count = `${underway.length} round${underway.length === 1 ? "" : "s"} underway`;
  if (!settled && underway.some((round) => roundRetries(round.status))) return { kind: "retry", name: `${count}, one needs Retry` };
  if (underway.length > 0) return { kind: "underway", name: count };
  return { kind: "idle", name: "nothing underway" };
}

/** The heading of the chains about the whole review, in the open round's list and on the Comments page. */
export const WHOLE_REVIEW = "The whole review";

/** The heading of a removed item's chains, whose title went with it. */
export const REMOVED_ITEM = "A removed item";

/** A heading of the open round's list and the rows under it: one item's chains, or those about the whole review. */
export type RoundGroup<Row extends RoundChain = RoundChain> = { readonly key: string; readonly title: string; readonly chains: readonly Row[] };

/** The open round's rows under their item's title, in the order each item first comes. */
export function roundGroups<Row extends RoundChain>(rows: readonly Row[]): readonly RoundGroup<Row>[] {
  const groups = new Map<string, { readonly title: string; readonly chains: Row[] }>();
  for (const row of rows) {
    const key = row.item === null ? "review" : `item ${row.item.id}`;
    const title = row.item === null ? WHOLE_REVIEW : row.item.title === null ? REMOVED_ITEM : plainProse(row.item.title);
    const group = groups.get(key) ?? { title, chains: [] };
    group.chains.push(row);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}
