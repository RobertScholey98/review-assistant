import { followedPath } from "../core/machines";
import type { ItemId, ItemListing, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";

/**
 * One row of the sidebar's accordion and the items under it: a chapter, a group of the reading order, or the items the
 * reading order leaves out.
 */
export type ContentsGroup = {
  /**
   * Tells the groups of one list apart, and a chapter from a group of the reading order. A group of the reading order
   * is known by its first item, so the group the user has open stays open when an agent moves the groups around it.
   */
  readonly key: string;
  readonly kind: "chapter" | "path" | "unplaced";
  /** The chapter's number, or the group's place in the reading order. The unplaced items have none. */
  readonly n: number | null;
  /** The chapter's title, the group's `why`, or the heading of the unplaced items. */
  readonly title: string;
  /** Empty only for a chapter that is still to come. */
  readonly items: readonly ItemListing[];
};

/** The heading of the items no group of the reading order names. */
const NOT_PLACED = "Not placed yet";

/**
 * The groups the sidebar lists a review's items under. They are the chapters while In order is off or the review has
 * no reading order. With it on they are the reading order's groups, each headed by its `why`, then the unplaced items
 * when there are any.
 */
export function contentsGroups(review: Pick<ReviewView, "chapters" | "items" | "path">, inOrder: boolean): ContentsGroup[] {
  const path = followedPath(review.path, inOrder);
  if (path === null) {
    return review.chapters.map((chapter) => ({ key: `chapter-${chapter.n}`, kind: "chapter", n: chapter.n, title: chapter.title, items: review.items.filter((item) => item.chapter === chapter.n) }));
  }
  const byId = new Map(review.items.map((item) => [item.id, item]));
  const listed = (ids: readonly ItemId[]): ItemListing[] => ids.flatMap((id) => byId.get(id) ?? []);
  return [
    ...path.groups.map((group, index): ContentsGroup => ({ key: `path-${group.items[0] ?? index + 1}`, kind: "path", n: index + 1, title: plainProse(group.why), items: listed(group.items) })),
    ...(path.unplaced.length === 0 ? [] : [{ key: "unplaced", kind: "unplaced", n: null, title: NOT_PLACED, items: listed(path.unplaced) } satisfies ContentsGroup]),
  ];
}
