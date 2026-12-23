import type { Page } from "../ReviewWorkspace";
import type { Target } from "./notifications";
import type { ReadingUpdate } from "./readingUpdates";
import type { Route } from "./state";

/** A visit belongs to one specific route in this window. Only the ordinary
 * Back stop (including the original file tabs) goes in saved navigation. */
export type ReadingTour = {
  from: Page;
  page: Extract<Page, { kind: "item" }>;
  key?: string;
  rest: readonly string[];
  conversation: boolean;
};

export function atUpdate(tour: ReadingTour | null, route: Route) {
  return tour && route.page === tour.page && route.back.at(-1)?.page === tour.from ? tour : null;
}

/** An Activity row always visits exactly the event that was clicked. The
 * outline and chapter offer a walk through the outstanding work at that
 * moment. Later arrivals never extend a walk that is already in progress. */
export function startTour(from: Page, target: Target, updates: readonly ReadingUpdate[], single = false): ReadingTour | null {
  const page = target.page;
  if (page.kind !== "item" || page.checkpoint) return null;
  const first = updates.find(u => u.item === page.item && u.target.chain === target.chain && u.target.seq === target.seq);
  return {
    from, page: { ...page }, conversation: target.chain !== undefined,
    key: first?.key, rest: first && !single ? updates.filter(row => row.key !== first.key).map(row => row.key) : [],
  };
}

/** Resolve each stop against the current review. A missing or superseded
 * question cannot redirect a click to a newer reply on that same item. */
export function nextUpdate(tour: ReadingTour, updates: readonly ReadingUpdate[]) {
  const byKey = new Map(updates.map(update => [update.key, update]));
  for (const [index, key] of tour.rest.entries()) {
    const row = byKey.get(key);
    if (!row || row.target.page.kind !== "item") continue;
    return {
      target: row.target,
      tour: { from: tour.from, page: { ...row.target.page }, conversation: row.target.chain !== undefined,
        key, rest: tour.rest.slice(index + 1) },
    };
  }
}
