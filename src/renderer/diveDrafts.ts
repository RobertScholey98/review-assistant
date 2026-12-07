import type { DiveN, DiveView, ItemId, ReviewId } from "../core/types";

/** Words the user left in a dive's chat and did not send, with the item the dive is on. */
export type Draft = { readonly item: ItemId; readonly text: string };

/** The notice that quotes words whose dive ended before the user sent them. */
export const ENDED_TITLE = "A dive ended before your words were sent";

// They live as long as the window, so their words wait through a move to another item and back.
const DRAFTS = new Map<ReviewId, Map<DiveN, Draft>>();

const forReview = <T>(all: Map<ReviewId, T>, review: ReviewId, make: () => T): T => {
  const known = all.get(review);
  if (known !== undefined) return known;
  const made = make();
  all.set(review, made);
  return made;
};

/** What the user left in each dive's chat, for one review. */
export const draftsOf = (review: ReviewId): Map<DiveN, Draft> => forReview(DRAFTS, review, () => new Map());

/**
 * Takes every draft of a review. A settle drops each dive that takes words, so none has a chat left to show them. The
 * review keeps its one map, which a page the user left may still write to.
 */
export function takeDrafts(review: ReviewId): string[] {
  const drafts = DRAFTS.get(review);
  const texts = drafts === undefined ? [] : [...drafts.values()].map((draft) => draft.text);
  drafts?.clear();
  return texts;
}

/**
 * The drafts no dive takes now, as a page of `item` sees the review: every one in a settled review, one whose item the
 * review no longer has, and one whose dive on this item the page has read and that takes no words now. `last` is the
 * highest number a dive of the review had when the page was read, shown or not. A dive on this item past it may still
 * be starting, and another item's page judges that item's dives.
 */
export function stranded(
  drafts: ReadonlyMap<DiveN, Draft>,
  at: { readonly item: ItemId; readonly items: readonly ItemId[]; readonly settled: boolean; readonly dives: readonly DiveView[]; readonly last: DiveN | null },
): DiveN[] {
  return [...drafts].flatMap(([n, draft]) => {
    if (at.settled || !at.items.includes(draft.item)) return [n];
    if (draft.item !== at.item || at.last === null || n > at.last) return [];
    return at.dives.some((dive) => dive.n === n && dive.state === "open") ? [] : [n];
  });
}
