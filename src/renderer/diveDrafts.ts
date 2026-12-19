import { TrackedMap } from "./navigation/TrackedMap";
import type { DiveN, DiveView, ItemId, ReviewId } from "../core/types";

/** Words the user left in a dive's chat and did not send, with the item the dive is on. */
export type Draft = { readonly item: ItemId; readonly text: string };

/** The notice that quotes words whose dive ended before the user sent them. */
export const ENDED_TITLE = "A dive ended before your words were sent";

/**
 * Words the user typed and did not send, one map for each review. They live as long as the window, so they wait through
 * a move to another item and back. `take` empties a review's map and keeps it, since a page the user left may still
 * write to it.
 */
export function reviewDrafts<K, V>() {
  const all = new Map<ReviewId, TrackedMap<K, V>>();
  const of = (review: ReviewId): TrackedMap<K, V> => {
    const known = all.get(review);
    if (known !== undefined) return known;
    const made = new TrackedMap<K, V>();
    all.set(review, made);
    return made;
  };
  const take = (review: ReviewId): V[] => {
    const drafts = all.get(review);
    const taken = drafts === undefined ? [] : [...drafts.values()];
    drafts?.clear();
    return taken;
  };
  return { of, take };
}

const DRAFTS = reviewDrafts<DiveN, Draft>();

// The open composer owns its words until it tucks them into draftsOf. Persist a separate copy so
// the live words survive shutdown without being appended twice or treated as stranded by the chat.
const open = new Map<ReviewId, Draft & { n: DiveN | null }>();
export const openDiveDraft = (review: ReviewId) => open.get(review);

export function setOpenDiveDraft(review: ReviewId, item: ItemId, n: DiveN | null, text: string) {
  const before = open.get(review);
  if (before?.n === n && before.item === item && before.text === text) return;
  if (text) open.set(review, { item, n, text });
  else if (!open.delete(review)) return;
  DRAFTS.of(review).changed?.();
}

/** What the user left in each dive's chat, for one review. */
export const draftsOf = DRAFTS.of;

/** Takes every draft of a review. A settle drops each dive that takes words, so none has a chat left to show them. */
export const takeDrafts = (review: ReviewId): string[] => DRAFTS.take(review).map((draft) => draft.text);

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
