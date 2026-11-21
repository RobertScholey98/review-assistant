import { FOLD_SECTIONS, type FoldId, type ItemContent, type ItemView, type Shot } from "../core/types";
import { plainProse } from "../core/voice";

/** One fold of an item page, as its row reads while it is shut. */
export type Fold = { readonly id: FoldId; readonly heading: string; readonly preview: string };

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const parts = (...all: readonly (string | null)[]): string | null => all.filter((part) => part !== null).join(" · ") || null;

/** Each fold's heading, and what its row says of an item while shut. A null preview means the item has nothing for it. */
const FOLDS: { readonly [Id in FoldId]: { readonly heading: string; readonly preview: (item: ItemView) => string | null } } = {
  ruling: {
    heading: "What you ruled",
    preview: ({ content: c }) => parts(c.quotes.length > 0 ? count(c.quotes.length, "quote") : null, c.notRuled.length > 0 ? `${c.notRuled.length} decided without a ruling` : null),
  },
  shots: {
    heading: "Before and after",
    preview: ({ content: c }) => (c.shots.length > 1 ? count(c.shots.length - 1, "more pair") : null),
  },
  arch: {
    heading: "How it fits together",
    // A diagram with no caption and neither side has nothing to draw, so it gets no fold.
    preview: ({ content: c }) =>
      c.arch === null || (c.arch.caption === null && c.arch.before === null && c.arch.after === null) ? null : c.arch.caption === null ? "Before and after diagrams" : plainProse(c.arch.caption),
  },
  excerpts: {
    heading: "The code",
    preview: ({ content: c }) => (c.excerpts.length === 0 ? null : `${count(c.excerpts.length, "excerpt")} in ${count(new Set(c.excerpts.map((x) => x.file)).size, "file")}`),
  },
  weigh: {
    heading: "For and against",
    preview: ({ content: c }) => (c.pros.length + c.cons.length === 0 ? null : `${c.pros.length} for · ${c.cons.length} against`),
  },
  tests: {
    heading: "Tests",
    preview: ({ content: c }) => {
      const checked = c.tests.filter((t) => t.mutation !== null).length;
      return c.tests.length === 0 ? null : parts(count(c.tests.length, "test"), checked > 0 ? `${checked} checked by mutation` : null);
    },
  },
  files: {
    heading: "Files",
    preview: ({ files }) => {
      // Git gives no change for any of them when it can't be read, and then there are no lines to count.
      const changes = files.flatMap((f) => (f.change === null ? [] : [f.change]));
      const lines = (n: number): string => n.toLocaleString("en-GB");
      const sum = (pick: "added" | "removed"): number => changes.reduce((total, change) => total + change[pick], 0);
      return files.length === 0 ? null : parts(count(files.length, "file"), changes.length > 0 ? `+${lines(sum("added"))} −${lines(sum("removed"))}` : null);
    },
  },
  history: {
    heading: "How it got here",
    preview: ({ content: c }) => (c.history === null ? null : plainProse(c.history)),
  },
};

/** The folds this item has, in page order. A section with nothing in it is not in the list. */
export function foldsOf(item: ItemView): readonly Fold[] {
  return FOLD_SECTIONS.flatMap((id) => {
    const preview = FOLDS[id].preview(item);
    return preview === null ? [] : [{ id, heading: FOLDS[id].heading, preview }];
  });
}

/** How many of an item's costs the skim layer shows. The rest are under For and against. */
const RISK_SHOWN = 2;

/** The costs the skim layer shows, and the line that says how many more the fold holds, or null when it holds no more. */
export function riskOf(cons: readonly string[]): { readonly shown: readonly string[]; readonly more: string | null } {
  const more = cons.length - RISK_SHOWN;
  return { shown: cons.slice(0, RISK_SHOWN), more: more > 0 ? `${more} more under ${FOLDS.weigh.heading}` : null };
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
