import type { DiveN, DiveView, ItemId, ReviewId } from "../core/types";

/** Words Rob left in a dive's chat and did not send, with the item the dive is on. */
export type Draft = { readonly item: ItemId; readonly text: string };

/** The notice that quotes words whose dive ended before Rob sent them. */
export const ENDED_TITLE = "A dive ended before your words were sent";

// They live as long as the window, so his words wait through a move to another item and back.
const DRAFTS = new Map<ReviewId, Map<DiveN, Draft>>();
const SEEN = new Map<ReviewId, Set<DiveN>>();

const forReview = <T>(all: Map<ReviewId, T>, review: ReviewId, make: () => T): T => {
  const known = all.get(review);
  if (known !== undefined) return known;
  const made = make();
  all.set(review, made);
  return made;
};

/** What Rob left in each dive's chat, for one review. */
export const draftsOf = (review: ReviewId): Map<DiveN, Draft> => forReview(DRAFTS, review, () => new Map());

/** Every dive a page of the review has shown in this window. */
export const seenOf = (review: ReviewId): Set<DiveN> => forReview(SEEN, review, () => new Set());

/**
 * Takes every draft of a review. A settle drops each dive that takes words, so none has a chat left to show them. The
 * review keeps its one map, which a page Rob left may still write to.
 */
export function takeDrafts(review: ReviewId): string[] {
  const drafts = DRAFTS.get(review);
  const texts = drafts === undefined ? [] : [...drafts.values()].map((draft) => draft.text);
  drafts?.clear();
  return texts;
}

/**
 * The drafts no dive takes now, as a page of `item` sees the review: every one in a settled review, one whose item the
 * review no longer has, and one whose dive on this item was shown and takes no words now. A dive on this item that no
 * page has shown yet may still be starting, and another item's page judges that item's dives.
 */
export function stranded(
  drafts: ReadonlyMap<DiveN, Draft>,
  at: { readonly item: ItemId; readonly items: readonly ItemId[]; readonly settled: boolean; readonly dives: readonly DiveView[]; readonly seen: ReadonlySet<DiveN> },
): DiveN[] {
  return [...drafts].flatMap(([n, draft]) => {
    if (at.settled || !at.items.includes(draft.item)) return [n];
    if (draft.item !== at.item || !at.seen.has(n)) return [];
    return at.dives.some((dive) => dive.n === n && dive.state === "open") ? [] : [n];
  });
}
