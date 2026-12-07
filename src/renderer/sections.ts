import { FOLD_SECTIONS, RISK_SHOWN, SECTION_HEADING, type FoldId, type ItemContent, type ItemView, type SectionId, type Shot } from "../core/types";
import { plainProse } from "../core/voice";
import { diveCounts } from "./divePage";

/** One fold of an item page, as its row reads while it is shut. */
export type Fold = {
  readonly id: FoldId;
  readonly heading: string;
  readonly preview: string;
  /** The item has nothing of its own under it, and it is on the page for its dives. */
  readonly empty: boolean;
  /** A dive in it asks the user a question. */
  readonly asking: boolean;
};

/** The attribute a section of the page is found by: by the dive layer, to place a selection, and by the verify scripts. */
export const sectionAttr = (id: SectionId): { readonly "data-section": SectionId } => ({ "data-section": id });

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const parts = (...all: readonly (string | null)[]): string | null => all.filter((part) => part !== null).join(" · ") || null;

/** What each fold's row says of the item's own words while shut. Null means the item has nothing for it. */
const PREVIEW: { readonly [Id in FoldId]: (item: ItemView) => string | null } = {
  ruling: ({ content: c }) => parts(c.quotes.length > 0 ? count(c.quotes.length, "quote") : null, c.notRuled.length > 0 ? `${c.notRuled.length} decided without a ruling` : null),
  shots: ({ content: c }) => (c.shots.length > 1 ? count(c.shots.length - 1, "more pair") : null),
  // A diagram with no caption and neither side has nothing to draw, so it gets no fold.
  arch: ({ content: c }) => (c.arch === null || (c.arch.caption === null && c.arch.before === null && c.arch.after === null) ? null : c.arch.caption === null ? "Before and after diagrams" : plainProse(c.arch.caption)),
  excerpts: ({ content: c }) => (c.excerpts.length === 0 ? null : `${count(c.excerpts.length, "excerpt")} in ${count(new Set(c.excerpts.map((x) => x.file)).size, "file")}`),
  weigh: ({ content: c }) => (c.pros.length + c.cons.length === 0 ? null : `${c.pros.length} for · ${c.cons.length} against`),
  tests: ({ content: c }) => {
    const checked = c.tests.filter((t) => t.mutation !== null).length;
    return c.tests.length === 0 ? null : parts(count(c.tests.length, "test"), checked > 0 ? `${checked} checked by mutation` : null);
  },
  files: ({ files }) => {
    // Git gives no change for any of them when it can't be read, and then there are no lines to count.
    const changes = files.flatMap((f) => (f.change === null ? [] : [f.change]));
    const lines = (n: number): string => n.toLocaleString("en-GB");
    const sum = (pick: "added" | "removed"): number => changes.reduce((total, change) => total + change[pick], 0);
    return files.length === 0 ? null : parts(count(files.length, "file"), changes.length > 0 ? `+${lines(sum("added"))} −${lines(sum("removed"))}` : null);
  },
  history: ({ content: c }) => (c.history === null ? null : plainProse(c.history)),
};

/**
 * The folds this item has, in page order. A section with nothing in it is not in the list, unless a dive sits in it.
 * A preview ends with how many dives the section holds, at any depth, and how many of them wait on the user.
 */
export function foldsOf(item: ItemView): readonly Fold[] {
  return FOLD_SECTIONS.flatMap((id) => {
    const own = PREVIEW[id](item);
    const dives = diveCounts(item.dives, id);
    const preview = parts(own, dives.total > 0 ? count(dives.total, "dive") : null, dives.asking > 0 ? `${dives.asking} waiting on you` : null);
    return preview === null ? [] : [{ id, heading: SECTION_HEADING[id], preview, empty: own === null, asking: dives.asking > 0 }];
  });
}

/** The costs the skim layer shows, and the line that says how many more the fold holds, or null when it holds no more. */
export function riskOf(cons: readonly string[]): { readonly shown: readonly string[]; readonly more: string | null } {
  const more = cons.length - RISK_SHOWN;
  return { shown: cons.slice(0, RISK_SHOWN), more: more > 0 ? `${more} more under ${SECTION_HEADING.weigh}` : null };
}

/**
 * What the skim layer shows where a picture goes: the first screenshot pair, and the item's reason for having no
 * picture, or no more of them. A visible item with neither still says that no screenshot was taken. Null when there is
 * nothing to show: an item under the hood with no screenshot and no reason.
 */
export function skimShot<I>(content: ItemContent<I>): { readonly pair: Shot<I> | null; readonly reason: string | null } | null {
  const pair = content.shots[0] ?? null;
  if (pair !== null || content.noShots !== null) return { pair, reason: content.noShots };
  return content.visible ? { pair: null, reason: "No screenshot was taken of this item." } : null;
}
