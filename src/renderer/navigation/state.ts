import { FOLD_SECTIONS, parseChainN, parseItemId, type ChainN, type ItemId, type ReviewView } from "../../core/types";
import type { UiPrefs } from "../../core/prefs";
import type { Page } from "../ReviewWorkspace";
import { CHAIN_FILTERS } from "../commentsPage";
import type { FilePlaces } from "../inspection/position";
import { readTabs, type ViewerTabs } from "../viewerTabs";
import type { Fields } from "./storage";

const BACK_MAX = 50;
export const overview = { kind: "overview" } as const;
/** Where the user was when they went on from another device's place: the tab of the file they were in, or none on a page, and what the panel remembered of the files that Back puts back. */
export type Left = { readonly tab: string | null; readonly files: FilePlaces };
type Stop = { topic?:ChainN; page: Page; tabs: ViewerTabs; top?: number; left?: Left };
export type Route = { page: Page; tabs: ViewerTabs; back: readonly Stop[]; restored?: Stop };

export function record(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : {};
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : [];
}

export const itemId = (value: unknown): ItemId | null => typeof value === "string" ? parseItemId(value) : null;
export const offset = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

function readPage(value: unknown): Page | null {
  const p = record(value);
  if (p.kind === "overview") return overview;
  const item = itemId(p.item);
  if (p.kind === "item" && item) return p.checkpoint === true ? { kind: "item", item, checkpoint: true } : { kind: "item", item };
  if (p.kind !== "comments") return null;
  const filter = p.filter === "questions" ? "questions" : CHAIN_FILTERS.find((f) => p.filter === f) ?? "all";
  const at = typeof p.at === "number" && parseChainN(p.at);
  return at ? { kind: "comments", filter, at } : { kind: "comments", filter };
}

function readLeft(value: unknown): Left | null {
  const { tab, files } = record(value);
  if ((tab !== null && typeof tab !== "string") || !Array.isArray(files)) return null;
  return { tab, files: files.flatMap((row: unknown): FilePlaces => {
    const [key, at] = Array.isArray(row) ? row : [];
    return typeof key === "string" && Array.isArray(at) && offset(at[0]) && offset(at[1]) ? [[key, [at[0], at[1]]]] : [];
  }) };
}

export function readRoute({ page, tabs, back }: Fields): Route {
  return {
    page: readPage(page) ?? overview,
    tabs: readTabs(tabs),
    back: Array.isArray(back) ? back.slice(-BACK_MAX).flatMap((value): Stop[] => {
      const row = record(value);
      const page = readPage(row.page);
      const topic=typeof row.topic==="number" && parseChainN(row.topic);
      const left = readLeft(row.left);
      return page ? [{ page,...(topic && {topic}), tabs: readTabs(row.tabs), top: offset(row.top) ? row.top : undefined, ...(left && { left }) }] : [];
    }) : [],
  };
}

/**
 * What the places kept with Back stops may take, and what the stops may take with them, in bytes. A save of the review's
 * layout is refused whole beyond 2,000,000, and other parts of the layout can go with the stops.
 */
const LEFT_BYTES = 200_000;
const BACK_BYTES = 1_500_000;
const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** The oldest stops that there is no room for forget where their files stood. Back still goes to their page and tabs. */
export function bounded(back: Route["back"]): Route["back"] {
  if (!back.some((stop) => stop.left)) return back;
  const bare = back.map(({ left: _, ...stop }) => stop);
  let room = Math.min(LEFT_BYTES, BACK_BYTES - bytes(bare));
  return back.map((_, n) => {
    const i = back.length - 1 - n;
    const { left } = back[i]!;
    if (left) room -= bytes(left);
    return room >= 0 ? back[i]! : bare[i]!;
  }).reverse();
}

export function visit(at: Route, page: Page, replace = false, top?: number, detour = false): Route {
  if (!detour && JSON.stringify(at.page) === JSON.stringify(page)) return at;
  const stop = { page: at.page, tabs: at.tabs, top };
  return { page, tabs: at.tabs, back: replace ? at.back : bounded([...at.back, stop].slice(-BACK_MAX)) };
}

export function previous(at: Route): Route {
  const stop = at.back.at(-1);
  return stop ? { page: stop.page, tabs: stop.tabs, restored: stop, back: at.back.slice(0, -1) } : at;
}

export function reconcile(at: Route, review: ReviewView): Route {
  // A partial list is not evidence of removal. Replacing a restored page here
  // also overwrites the saved address and loses the user's Back stack.
  if (review.tally?.total > review.items.length) return at;
  if (!review.items.length && !review.review.settledAt) {
    const writers = review.sessions?.filter(s => s.role === "writer");
    const generating = writers?.length
      ? writers.some(s => s.pending || ["starting", "preparing", "running", "blocked"].includes(s.status))
      : review.threads.some(t => t.scope.kind === "review" && t.scope.purpose === "generate" &&
          (t.phase.kind === "starting" || t.phase.kind === "started"));
    if (generating || review.chapters?.some(chapter => chapter.ready)) return at;
  }
  const ids = new Set(review.items.map((i) => i.id));
  const valid = (p: Page) => p.kind !== "item" || ids.has(p.item);
  const back = at.back.filter((s) => valid(s.page));
  if (!valid(at.page)) return { page: overview, back, tabs: at.tabs };
  return back.length === at.back.length ? at : { ...at, back };
}

export function readGuide(fields: Fields) {
  const guide = record(fields.guide);
  return {
    pinned: guide.pinned === true, open: guide.open !== false, peek: guide.peek === true,
    width: offset(guide.width) ? guide.width : undefined,
  };
}

/** Old installations keep their chosen defaults. Subsequent changes belong to the review. */
export function reviewPrefs(fields: Fields, defaults: UiPrefs): UiPrefs {
  const diff = record(fields.diff);
  const folds = fields.folds;
  return {
    ...defaults,
    inOrder: typeof fields.inOrder === "boolean" ? fields.inOrder : defaults.inOrder,
    folds: Array.isArray(folds) ? FOLD_SECTIONS.filter((id) => folds.includes(id)) : defaults.folds,
    diff: (diff.layout === "file" || diff.layout === "split" || diff.layout === "unified") && typeof diff.wrap === "boolean" ? { layout: diff.layout, wrap: diff.wrap } : defaults.diff,
    panes: { ...defaults.panes, viewer: offset(fields.viewerWidth) ? fields.viewerWidth : defaults.panes.viewer },
  };
}
