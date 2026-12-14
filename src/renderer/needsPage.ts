/**
 * What the window works out about an item's questions with no DOM: the chain an answer to a question starts, the chains
 * that answer it, what the line under a question says of the latest one, the count the item bar shows, which question a
 * jump goes to, whether the user dismissed Needs you, and where Back returns the page to. `NeedsYou.tsx` draws from these.
 *
 * The questions are the author's own words, the item's `open` list, and nothing marks one answered. A question counts as
 * replied once a chain of the user's quotes it whole from Needs you, as the box under each question starts
 * one. A reply never resolves the question: the count stays the author's until the author rewrites the item.
 */
import type { ChainAnchor, ChainView, ItemId, ItemView, ReviewId } from "../core/types";
import { plainProse } from "../core/voice";

/** What a chain started from the box under a question is about: the question, quoted whole, in Needs you. */
export const questionAnchor = (item: ItemId, question: string): Extract<ChainAnchor, { readonly kind: "section" }> => ({ kind: "section", item, section: "needs", quote: plainProse(question) });

/** The chains of the item that quote the question whole from Needs you, oldest first. */
export function chainsOnQuestion(item: Pick<ItemView, "id" | "chains">, question: string): readonly ChainView[] {
  const quote = plainProse(question);
  return item.chains.filter(({ anchor }) => anchor.kind === "section" && anchor.item === item.id && anchor.section === "needs" && anchor.quote === quote).toSorted((a, b) => a.n - b.n);
}

/**
 * What the line under a question says of the latest chain that answers it: what the user did and where it stands, never
 * that the question is settled. A request waits in the open round until Send changes, an Ask is answered by a thread of
 * its own, and a request sent in a round waits on the author.
 */
export function questionStatus(chain: Pick<ChainView, "state" | "entries" | "round" | "ask" | "discuss">): string {
  if (chain.state === "approved") return "You approved your comment on it";
  const at = chain.entries.findLastIndex((entry) => entry.kind !== "reply");
  const latest = chain.entries[at];
  const replied = (by: "author" | "ask") => chain.entries.slice(at + 1).some((entry) => entry.kind === "reply" && entry.by.kind === by);
  switch (latest?.kind) {
    case "request": {
      if (latest.round === null) return "Request queued. It goes with Send changes";
      const r = latest.round;
      if (replied("author")) return `Sent in round ${r}. The author replied`;
      switch (chain.round?.status.kind) {
        case "sending":
          return `Sending in round ${r}`;
        case "unsent":
          return `Round ${r} was not sent. Retry is on the comment`;
        case "stopped":
        case "failed":
        case "lost":
          return `Round ${r} ended before the author replied`;
        default:
          return `Sent in round ${r}. The author has it`;
      }
    }
    case "ask": {
      if (replied("ask")) return "You asked. The answer is in the comment";
      switch (chain.ask?.status.kind) {
        case "sending":
          return "Sending your question";
        case "blocked":
          return "You asked. The answer waits on you in T3";
        case "unsent":
        case "stopped":
        case "failed":
        case "lost":
          return "Your question wasn't answered. Retry is on the comment";
        default:
          return "You asked. A thread is answering";
      }
    }
    case "comment":
      switch (chain.discuss.kind) {
        case "starting":
          return "A thread is starting in T3 to discuss it";
        case "started":
          return "You discussed it in T3";
        default:
          return replied("author") ? "You commented. The author replied" : "You commented";
      }
    default:
      return "You commented";
  }
}

/** One question of Needs you, as the card and the item bar read it. */
export type Question = {
  readonly i: number;
  readonly text: string;
  /** The latest chain that answers it, or null while none does. */
  readonly latest: ChainView | null;
};

/** The item's questions, each with the latest chain that answers it. */
export const questionsOf = (item: Pick<ItemView, "id" | "chains" | "content">): readonly Question[] => item.content.open.map((text, i) => ({ i, text, latest: chainsOnQuestion(item, text).at(-1) ?? null }));

/** The question a jump goes to: the first no chain answers, or the first. Null for an item that asks nothing. */
export const jumpTarget = (questions: readonly Question[]): Question | null => questions.find((q) => q.latest === null) ?? questions[0] ?? null;

/**
 * What the item bar's Needs you button reads and is named: the author's count, which a reply never lowers, and how many
 * the user replied to, apart from it. Null for an item that asks nothing.
 */
export function needsChip(questions: readonly Question[], dismissed: boolean): { readonly text: string; readonly replied: string | null; readonly label: string } | null {
  const n = questions.length;
  if (n === 0) return null;
  const done = questions.filter((q) => q.latest !== null).length;
  const replied = done === 0 ? null : done === n ? "replied" : `${done} replied`;
  const them = n === 1 ? "it" : "them";
  const parts = [`Needs you, ${n} question${n === 1 ? "" : "s"}`, dismissed ? "dismissed" : null, done === 0 ? null : `you replied to ${done}`];
  return { text: `Needs you · ${n}`, replied, label: `${parts.filter((p) => p !== null).join(", ")}. Go to ${them}` };
}

/** What the one line of a dismissed Needs you says: the question while there is one, or how many. */
export const dismissedLine = (questions: readonly Pick<Question, "text">[]): string => (questions.length === 1 ? plainProse(questions[0]?.text ?? "") : `${questions.length} questions, dismissed`);

// ---- dismissing Needs you ----

/**
 * The items whose Needs you the user dismissed, for one review, each with the questions it held then. They live as long
 * as the window, as unsent words do, and no longer. A question the author adds or rewrites later brings the card back, so
 * dismissing it never hides a question the user hasn't seen.
 */
const DISMISSED = new Map<ReviewId, Map<ItemId, readonly string[]>>();

const dismissalsOf = (review: ReviewId): Map<ItemId, readonly string[]> => {
  const known = DISMISSED.get(review);
  if (known !== undefined) return known;
  const made = new Map<ItemId, readonly string[]>();
  DISMISSED.set(review, made);
  return made;
};

/** Whether Needs you is dismissed on an item: the user dismissed it, and every question it holds now was there then. */
export function isDismissed(review: ReviewId, item: ItemId, questions: readonly string[]): boolean {
  const then = dismissalsOf(review).get(item);
  return then !== undefined && questions.length > 0 && questions.every((q) => then.includes(q));
}

/** Dismisses an item's Needs you with the questions it holds, or brings it back with null. */
export function setDismissed(review: ReviewId, item: ItemId, questions: readonly string[] | null): void {
  if (questions === null) dismissalsOf(review).delete(item);
  else dismissalsOf(review).set(item, questions);
}

// ---- the reading place ----

/**
 * Where the user was reading: a block of the page by the attribute that finds it, what Back calls it, how far the
 * reading line sat below the block's top, and the block's height then. Back finds the block again however the page has
 * reflowed, as when the panel opened or closed, and puts the line at the same offset, or at the same share of a block
 * whose height changed.
 */
export type ReadingPlace = { readonly item: ItemId; readonly target: string; readonly nth: number; readonly label: string; readonly offset: number; readonly height: number };

/**
 * A block the page could be read at: the selector that finds it and which of its matches it is, its name, and its top
 * and height in pixels.
 */
export type Block = { readonly target: string; readonly nth: number; readonly label: string; readonly top: number; readonly height: number };

/**
 * The block the user is reading at the line: of the blocks that reach past it, the one whose top is nearest it, so the
 * saved offset stays small and survives a reflow. Null when no block reaches past the line.
 */
export function placeAt(item: ItemId, blocks: readonly Block[], line: number): ReadingPlace | null {
  let best: Block | null = null;
  for (const block of blocks) {
    if (block.top + block.height <= line) continue;
    if (best === null || Math.abs(block.top - line) < Math.abs(best.top - line)) best = block;
  }
  return best === null ? null : { item, target: best.target, nth: best.nth, label: best.label, offset: line - best.top, height: best.height };
}

/** How far to scroll so the block, now at `top` and `height`, sits under the line as it did when the place was saved. */
export function scrollBackBy(place: Pick<ReadingPlace, "offset" | "height">, top: number, height: number, line: number): number {
  const offset = place.height > 0 && height !== place.height && place.offset > 0 ? (place.offset / place.height) * height : place.offset;
  return top + offset - line;
}
