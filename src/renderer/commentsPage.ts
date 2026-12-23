/**
 * What the Comments page shows, with no DOM: every chain of the review under what it is about, in the review's order,
 * each as a row, the counts by state and the filter, the words that say what a filter shows, and the text Copy all
 * puts on the clipboard. The overview's counts and the sidebar's marks come from here too. `Comments.tsx` draws them.
 */
import { CHAIN_STATE_LABEL, quoted, roundWords, selectedIn } from "../core/machines";
import { type ChainEntry, type ChainN, type ChainState, type ItemId, type ListedChain, type ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { entryWho, REMOVED_ITEM, WHOLE_REVIEW } from "./chainPage";
import { quoteLine } from "./divePage";

/** Which chains the page shows: every one, or those in one state. It is part of the page's address, so Back returns to it. */
export type ChainFilter = "all" | ChainState;

export type MessageFilter = ChainFilter | "questions";

/** Project the writer's prompts into the same inbox as replies.
 * The first response creates an ordinary chain, never a second question.
 * No placeholder comment is written or counted towards approval. */
export function writerQuestions(review: Pick<ReviewView, "items" | "itemChains">) {
  const replies = new Map<ItemId, Map<string, ChainN>>();
  for (const { anchor, n, gone } of review.itemChains) {
    if (gone || anchor.kind !== "section" || anchor.section !== "needs") continue;
    const item = replies.get(anchor.item) ?? new Map<string, ChainN>();
    if (n > (item.get(anchor.quote) ?? 0)) item.set(anchor.quote, n);
    replies.set(anchor.item, item);
  }
  return review.items.flatMap(item => {
    const prompts = item.writerQuestions ?? item.reviewCheck?.questions ?? [];
    return prompts.flatMap(text => {
      const chain = replies.get(item.id)?.get(plainProse(text));
      // An approved prompt no longer needs a response, but its thread is still here.
      if (!chain && item.approval.state === "approved") return [];
      return [{ item: item.id, title: item.title, text, chain }];
    });
  });
}

export const CHAIN_FILTERS: readonly ChainFilter[] = ["all", "open", "working", "waiting", "approved"];

export const FILTER_LABEL: Readonly<Record<ChainFilter, string>> = { all: "All", ...CHAIN_STATE_LABEL };

/** What the review's chains carry that the page reads: those about the whole review, and those about an item. */
type Chains = Pick<ReviewView, "chains" | "itemChains">;

/** Every chain of the review, the ones about the whole review first. */
const allChains = (review: Chains): readonly ListedChain[] => [...review.chains.map((chain) => ({ ...chain, gone: false, sectionHeading: null })), ...review.itemChains];

/** How many of the review's chains are in each state, and in all. */
export function chainCounts(review: Chains): Readonly<Record<ChainFilter, number>> {
  const counts = { all: 0, open: 0, working: 0, waiting: 0, approved: 0 };
  for (const chain of allChains(review)) {
    counts.all += 1;
    counts[chain.state] += 1;
  }
  return counts;
}

/** What a group's heading names: the whole review, an item the review has, or an item it removed, whose title is gone with it. */
export type GroupHead = { readonly key: string; readonly title: string; readonly item: ItemId | null; readonly gone: boolean };

/** A chain as the page lists it. */
export type CommentRow = {
  readonly n: ChainN;
  readonly state: ChainState;
  /** What the chain is about: the section of a selection, the diff's file and lines, the whole item or the whole review. */
  readonly about: string;
  /** The start of the words it quotes, for a chain about a selection. */
  readonly quote: string | null;
  /** The start of the user's first words, and what kind of words they were. */
  readonly first: { readonly who: string; readonly words: string };
  /** The start of the latest reply, as one plain line, and who wrote it, or null before one. */
  readonly reply: { readonly who: string; readonly words: string } | null;
  /** How many entries the chain has, in words. */
  readonly entries: string;
  /** The chain as a screen reader hears it named on the row's button: where it is and the start of its first words. */
  readonly name: string;
};

export type CommentGroup = GroupHead & { readonly rows: readonly CommentRow[] };

/** What a row of a chain whose item was removed says in place of Open. */
export const GONE_LINE = "The original item was removed. Its conversation is still available in Writer details.";

/** What a chain is about, as one line. A diff's file names its code between backticks, as the chain's card shows it. */
function aboutOf(chain: ListedChain): string {
  const { anchor } = chain;
  switch (anchor.kind) {
    case "section":
      return `Under ${chain.sectionHeading}`;
    case "diff":
      return selectedIn(anchor.diff);
    case "item":
      return "About the whole item";
    case "review":
      return "About the whole review";
  }
}

/** The chains `filter` shows, under what they are about: the whole review, then each item in the review's order, then the removed items'. */
function grouped(review: Chains & Pick<ReviewView, "items">, filter: ChainFilter): readonly { readonly head: GroupHead; readonly chains: readonly ListedChain[] }[] {
  const shown = allChains(review).filter((chain) => filter === "all" || chain.state === filter);
  const groups = new Map<string, { readonly head: GroupHead; readonly chains: ListedChain[] }>();
  const add = (head: GroupHead, chain: ListedChain) => (groups.get(head.key) ?? groups.set(head.key, { head, chains: [] }).get(head.key)!).chains.push(chain);
  for (const chain of shown) if (chain.anchor.kind === "review") add({ key: "review", title: WHOLE_REVIEW, item: null, gone: false }, chain);
  for (const item of review.items) {
    for (const chain of shown) if (!chain.gone && chain.anchor.kind !== "review" && chain.anchor.item === item.id) add({ key: `item ${item.id}`, title: plainProse(item.title), item: item.id, gone: false }, chain);
  }
  for (const chain of shown) if (chain.gone && chain.anchor.kind !== "review") add({ key: `gone ${chain.anchor.item}`, title: REMOVED_ITEM, item: chain.anchor.item, gone: true }, chain);
  return [...groups.values()];
}

const lastReply = (entries: readonly ChainEntry[]) => entries.findLast((entry) => entry.kind === "reply") ?? null;

function rowOf(head: GroupHead, chain: ListedChain): CommentRow {
  const first = chain.entries[0];
  const reply = lastReply(chain.entries);
  const count = chain.entries.length;
  const where = head.item === null ? "the whole review" : head.gone ? "a removed item" : head.title;
  return {
    n: chain.n,
    state: chain.state,
    about: aboutOf(chain),
    quote: chain.anchor.kind === "section" || chain.anchor.kind === "diff" ? quoteLine(chain.anchor.quote) : null,
    first: { who: first === undefined ? "" : entryWho(first), words: roundWords(first?.text ?? "") },
    reply: reply === null ? null : { who: entryWho(reply), words: roundWords(plainProse(reply.text)) },
    entries: `${count} ${count === 1 ? "entry" : "entries"}`,
    name: `the comment on ${where}: ${quoteLine(first?.text ?? "")}`,
  };
}

/** The page's groups and rows for `filter`. A group with no chain the filter shows is left out. */
export function commentGroups(review: Chains & Pick<ReviewView, "items">, filter: ChainFilter): readonly CommentGroup[] {
  return grouped(review, filter).map(({ head, chains }) => ({ ...head, rows: chains.map((chain) => rowOf(head, chain)) }));
}

/** What the page says when a filter shows no chain. */
export const EMPTY_LINE: Readonly<Record<ChainFilter, string>> = {
  all: "You haven't commented on this review yet.",
  open: "No comment is open. An open comment is one no agent has yet.",
  working: "No agent is at work on a comment.",
  waiting: "No reply waits on you.",
  approved: "You haven't approved a comment yet.",
};

const comments = (count: number) => `${count} comment${count === 1 ? "" : "s"}`;

/** What a screen reader is told once a filter is pressed: how many chains it shows, or that it shows none. */
export function filterLine(filter: ChainFilter, count: number): string {
  if (count === 0) return EMPTY_LINE[filter];
  return filter === "all" ? `${comments(count)} showing.` : `${count} ${CHAIN_STATE_LABEL[filter].toLowerCase()} comment${count === 1 ? "" : "s"} showing.`;
}

/** What a screen reader is told once Copy all has put `count` chains on the clipboard. */
export const copiedLine = (count: number): string => `Copied ${comments(count)} to the clipboard.`;

/** Who wrote an entry, as a pull request a colleague reads names them: not "you", since the user is not the reader there. */
function copyWho(entry: ChainEntry): string {
  switch (entry.kind) {
    case "comment":
      return "Commented";
    case "ask":
      return "Asked";
    case "request":
      return "Asked for a change";
    case "reply":
      return entryWho(entry);
  }
}

/**
 * What Copy all puts on the clipboard: each chain `filter` shows, in the page's order, as plain text the user can paste
 * into a pull request. A chain gives its item's title and what it is about with the words it quotes, or "The whole
 * review" alone, then each entry with who wrote it. Chains are apart by a rule.
 */
export function copyText(review: Chains & Pick<ReviewView, "items">, filter: ChainFilter): string {
  const blocks = grouped(review, filter).flatMap(({ head, chains }) =>
    chains.map((chain) => {
      const { anchor } = chain;
      const title = head.gone ? `${head.title} (${head.item})` : head.title;
      const about = plainProse(aboutOf(chain));
      const lines = anchor.kind === "review" ? [title] : [title, anchor.kind === "section" || anchor.kind === "diff" ? [`${about}:`, ...quoted(anchor.quote)].join("\n") : about];
      for (const entry of chain.entries) lines.push(`${copyWho(entry)}:\n${entry.text}`);
      return lines.join("\n\n");
    }),
  );
  return blocks.length === 0 ? "" : `${blocks.join("\n\n---\n\n")}\n`;
}

/** What the sidebar reads to say what waits on the user: the review, for whether it is settled, and its chains. */
type Waits = Pick<ReviewView, "review" | "chains" | "itemChains">;

/** The items with a chain that waits on the user, which the sidebar marks. A removed item's chain marks nothing, and on a settled review nothing waits. */
export function waitingItems(review: Waits): ReadonlySet<ItemId> {
  if (review.review.settledAt !== null) return new Set();
  return new Set([...review.itemChains,...review.chains].flatMap(chain=>{
    if(chain.state!=="waiting") return [];
    const open=chain.parts?.filter(p=>p.state==="open");
    if(open?.length) return open.flatMap(p=>p.targets.map(t=>t.item));
    return !("gone" in chain && chain.gone) && chain.anchor.kind!=="review"?[chain.anchor.item]:[];
  }));
}

/** How many chains wait on the user, which the Comments entry counts. A removed item's chain counts, since the page can approve it. On a settled review nothing waits. */
export const waitingCount = (review: Waits): number => (review.review.settledAt !== null ? 0 : chainCounts(review).waiting);

/** What the Comments entry's count says: how many chains wait on the user. */
export const waitingWords = (count: number): string => `${comments(count)} ${count === 1 ? "waits" : "wait"} on you`;

/** How the overview words a count of each state. */
const COUNT_WORDS: Readonly<Record<ChainState, string>> = { open: "open", working: "working", waiting: "waiting on you", approved: "approved" };

/** The overview's counts, one for each state, in the order the page's filters take. */
export function stateCounts(review: Chains): readonly { readonly state: ChainState; readonly count: number; readonly label: string }[] {
  const counts = chainCounts(review);
  return CHAIN_FILTERS.flatMap((filter) => (filter === "all" ? [] : [{ state: filter, count: counts[filter], label: `${counts[filter]} ${COUNT_WORDS[filter]}` }]));
}
