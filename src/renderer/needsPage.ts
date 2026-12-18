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

/** An authored question is an opening message, without synthesising an
 * ask, changing entry numbers or handing private messages to the writer. */
export function opensQuestion(anchor: ChainAnchor, item: Pick<ItemView, "id" | "content">) {
  return anchor.kind === "section" && anchor.section === "needs" && anchor.item === item.id
    && item.content.open.some(question => plainProse(question) === anchor.quote);
}

/** The chains of the item that quote the question whole from Needs you, oldest first. */
export function chainsOnQuestion(item: Pick<ItemView, "id" | "chains">, question: string): readonly ChainView[] {
  const quote = plainProse(question);
  return item.chains.filter(({ anchor }) => anchor.kind === "section" && anchor.item === item.id && anchor.section === "needs" && anchor.quote === quote).toSorted((a, b) => a.n - b.n);
}

/**
 * What the line under a question says of the latest chain that answers it, and whether something went wrong with it. A
 * request waits in the open round until Send changes, an Ask is answered by a thread of its own, and a request sent in a
 * round waits on the author. It never says the question is settled. A round, an Ask or a discussion that didn't go is
 * `trouble`, and points to Retry on the comment while the comment offers it, which a settled review never does.
 */
export type QuestionLine = { readonly text: string; readonly trouble: boolean };

export function questionStatus(chain: Pick<ChainView, "state" | "entries" | "round" | "ask" | "discuss">, settled = false): QuestionLine {
  const fine = (text: string): QuestionLine => ({ text, trouble: false });
  const trouble = (text: string, retry: boolean): QuestionLine => ({ text: retry && !settled ? `${text}. Retry is on the comment` : text, trouble: true });
  if (chain.state === "approved") return fine("You approved your comment on it");
  const at = chain.entries.findLastIndex((entry) => entry.kind !== "reply");
  const latest = chain.entries[at];
  const replied = (by: "author" | "ask") => chain.entries.slice(at + 1).some((entry) => entry.kind === "reply" && entry.by.kind === by);
  switch (latest?.kind) {
    case "request": {
      if (latest.round === null) return fine("Request queued. It goes with Send changes");
      const r = latest.round;
      if (replied("author")) return fine(`Sent in round ${r}. The author replied`);
      // The comment offers Retry on a round that didn't go while the comment is open.
      const retry = chain.state === "open";
      switch (chain.round?.status.kind) {
        case "sending":
          return fine(`Sending in round ${r}`);
        case "unsent":
          return trouble(`Round ${r} was not sent`, retry);
        case "stopped":
        case "failed":
        case "lost":
          return trouble(`Round ${r} ended before the author replied`, retry);
        default:
          return fine(`Sent in round ${r}. The author has it`);
      }
    }
    case "ask": {
      if (replied("ask")) return fine("You asked. The answer is in the comment");
      switch (chain.ask?.status.kind) {
        case "sending":
          return fine("Sending your question");
        case "blocked":
          return fine("You asked. The answer waits on you in T3");
        case "unsent":
        case "stopped":
        case "failed":
        case "lost":
          return trouble("Your question wasn't answered", true);
        default:
          return fine("You asked. A thread is answering");
      }
    }
    case "comment":
      switch (chain.discuss.kind) {
        case "starting":
          return fine("A thread is starting in T3 to discuss it");
        case "started":
          return fine("You discussed it in T3");
        case "failed":
          return trouble("The thread to discuss it didn't start", true);
        default:
          return fine(replied("author") ? "You commented. The author replied" : "You commented");
      }
    default:
      return fine("You commented");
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
 * One step of the way to where the user was reading: the selector that finds the element inside the step before it, or
 * inside the item's page for the first step, and which of its matches it is there. `label` is what Back calls a block,
 * and null on a picture pair, a file's row, an excerpt or a test, which Back names by the block around them. `offset` is
 * how far the reading line sat below the element's top, and `height` the element's height then. `scales` is true on an
 * element whose height changes only with its own words or pictures, so a reflow that grows it moves the line down its
 * share, and false on one that grows with what opens inside it, as a file's row does.
 */
export type Step = { readonly sel: string; readonly nth: number; readonly label: string | null; readonly scales: boolean; readonly offset: number; readonly height: number };

/**
 * Where the user was reading: the item, what Back calls the place, and the steps from a block of the page down to the
 * smallest element the line sat in, such as one picture pair or one file's excerpt. Back finds the deepest step that is
 * still on the page and puts the line where it sat in it, so nothing that opens, closes or reflows elsewhere moves it.
 */
export type ReadingPlace = { readonly item: ItemId; readonly label: string; readonly steps: readonly Step[] };

/**
 * An element the page could be read at, as the page lays it out now: its step's selector and which match it is, its
 * name, whether it scales, its top and height in pixels, and the elements inside it it could be read at, in page order.
 * `skip` marks Needs you itself, which is never a reading place.
 */
export type Spot = {
  readonly sel: string;
  readonly nth: number;
  readonly label: string | null;
  readonly scales: boolean;
  readonly top: number;
  readonly height: number;
  readonly inner: readonly Spot[];
  readonly skip?: boolean;
};

/**
 * Of spots in page order, the one the line reads: the last whose top is at or above it, so a line in the gap under one
 * reads that one, or with none above it the first. Null when there are none.
 */
const spotAt = (spots: readonly Spot[], line: number): Spot | null => spots.findLast((s) => s.top <= line) ?? spots[0] ?? null;

const stepOf = (s: Spot, line: number): Step => ({ sel: s.sel, nth: s.nth, label: s.label, scales: s.scales, offset: line - s.top, height: s.height });

/**
 * The place the user is reading at the line: the block it falls in, or the gap under, then the smallest element inside
 * that it falls in, and so on down. Null when the page has no block, or when the line is in Needs you, so a jump from
 * the card itself keeps whatever place Back holds and makes none up. A line in the gap under Needs you reads the block
 * after it.
 */
export function placeAt(item: ItemId, spots: readonly Spot[], line: number): ReadingPlace | null {
  let at = spotAt(spots, line);
  if (at?.skip === true) {
    if (line >= at.top && line < at.top + at.height) return null;
    const below = spots.find((s) => s.top > line && s.skip !== true);
    at = below ?? spots.findLast((s) => s.skip !== true && s.top <= line) ?? null;
  }
  if (at === null) return null;
  const steps: Step[] = [stepOf(at, line)];
  // Down from a block only while the line is inside it, and into an element only once the line has reached its top.
  for (let inside = at; line >= inside.top && line < inside.top + inside.height; ) {
    const next = inside.inner.findLast((s) => s.top <= line);
    if (next === undefined) break;
    steps.push(stepOf(next, line));
    inside = next;
  }
  const label = steps.findLast((s) => s.label !== null)?.label ?? null;
  return label === null ? null : { item, label, steps };
}

/**
 * How far to scroll to put the line back where the place saw it, given where each of its steps lies now, in order, with
 * null from the first that is gone. The deepest step still there sets it: at its own offset, or at its share of an
 * element that scales and was reflowed, while the line sat inside it. A line in a gap keeps its distance from the bottom
 * of the element above it. A step whose element went, as an excerpt does when
 * its file's row is shut, leaves the line where that element began in the step above, within what that one holds now.
 * Null when not even the block is there.
 */
export function scrollBackBy(place: Pick<ReadingPlace, "steps">, now: readonly ({ readonly top: number; readonly height: number } | null)[], line: number): number | null {
  const found = now.findIndex((box) => box === null);
  const deepest = (found === -1 ? Math.min(now.length, place.steps.length) : Math.min(found, place.steps.length)) - 1;
  const step = place.steps[deepest];
  const box = now[deepest];
  if (step === undefined || box == null) return null;
  const lost = place.steps[deepest + 1];
  let offset = step.offset;
  if (lost !== undefined) offset = Math.min(step.offset - Math.max(0, lost.offset), Math.max(0, box.height - 1));
  else if (step.offset >= step.height) offset = box.height + (step.offset - step.height);
  else if (step.scales && step.offset > 0 && box.height !== step.height) offset = (step.offset / step.height) * box.height;
  else if (!step.scales && step.offset >= box.height && box.height < step.height) offset = Math.max(0, box.height - 1);
  return box.top + offset - line;
}

/**
 * The place Back holds after a jump: the place the jump found, so Back follows a user who read on elsewhere since the
 * last jump, or the one Back held already when the jump found none, as a jump from Needs you itself finds none.
 */
export const placeOnJump = <P extends ReadingPlace>(kept: P | null, found: P | null): P | null => found ?? kept;
