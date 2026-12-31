import { samePlace, type ReadingPlace, type ReadingPosition } from "../../core/sync/place";
import type { ItemId, Result, ReviewView } from "../../core/types";
import { visit, type Route } from "../navigation/state";
import { sourceLink } from "../sourceLink";
import type { ViewerState } from "../Viewer";
import { openTab, tabKey } from "../viewerTabs";

/** The user's last move: to another page, or in the file that the tab with this key shows. */
export type Move = { readonly kind: "page" } | { readonly kind: "file"; readonly tab: string };
export const PAGE: Move = { kind: "page" };

/**
 * Where the desktop is reading. A file is the place only while the user's last move was in it and its tab is still the
 * one shown, and only as the review's own comparison or the current file: a thread's diff and a screenshot are no place
 * another device can open, so the item stands for them. The overview with no such file is no place.
 */
export function placeAt(move: Move | null, item: ItemId | null, viewer: ViewerState | null, line: () => number | null): ReadingPlace | null {
  if (move?.kind === "file" && viewer?.kind === "diff" && viewer.thread === null && tabKey(viewer) === move.tab) {
    return { kind: "file", path: viewer.path, line: line(), item: viewer.item };
  }
  return item === null ? null : { kind: "item", item };
}

/** How long after the last move the place is written, and so how often at most. */
export const PAUSE_MS = 1000;
/** The longest a move waits while more follow it. */
export const LONGEST_MS = 5000;
/** What the page gets to show a move before a place written at once is read from it. */
export const SETTLE_MS = 100;

/**
 * Decides when the desktop's place is written. A move after a quiet second is written at once, so a user who opens an
 * item and shuts the lid has left a mark. Moves that follow are written a second after the last of them, and every five
 * seconds while they go on, so scrolling doesn't write at each step. The place is asked for when it is written.
 */
export class PlaceWriter {
  readonly #place: () => ReadingPlace | null;
  readonly #send: (place: ReadingPlace) => Promise<boolean>;
  /** When the oldest move not yet written was made. */
  #waiting: number | null = null;
  /** When the place was last asked for. */
  #asked = -Infinity;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #atOnce = false;
  #sent: ReadingPlace | null = null;
  #closed = false;

  constructor(place: () => ReadingPlace | null, send: (place: ReadingPlace) => Promise<boolean>) {
    this.#place = place;
    this.#send = send;
  }

  moved(): void {
    if (this.#closed) return;
    const now = Date.now();
    if (this.#waiting === null) {
      this.#waiting = now;
      this.#atOnce = now - this.#asked >= PAUSE_MS;
    }
    // A move that follows one being written at once goes with it.
    if (this.#atOnce && this.#timer !== undefined) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), this.#atOnce ? SETTLE_MS : Math.min(PAUSE_MS, this.#waiting + LONGEST_MS - now));
  }

  /** Writes what is waiting, if anything is. */
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#waiting === null) return;
    this.#waiting = null;
    this.#asked = Date.now();
    const place = this.#place();
    if (place === null || samePlace(place, this.#sent)) return;
    this.#sent = place;
    // A write that failed is dropped. The next move writes the place again, the same one too.
    void this.#send(place).then((ok) => {
      if (!ok && this.#sent === place) this.#sent = null;
    });
  }

  /** The review is left: writes what is waiting and hears of no more moves. */
  close(): void {
    this.flush();
    this.#closed = true;
  }
}

/** How long after a wheel, a touch, a key or the opening of a file a scroll of it is still the user's. */
export const MOMENT_MS = 1000;

/**
 * Tells the user's scrolling of a file from the page's own: a saved offset restored, a cited line revealed, a layout
 * that shifted. A scroll is the user's for a moment after they acted on the file, and while a pointer is down in it, as
 * when a scrollbar is dragged. What they did in one tab says nothing of a scroll in another.
 */
export class FileScrolls {
  #tab: string | null = null;
  #at = -Infinity;
  #held = false;

  acted(tab: string): void {
    this.#tab = tab;
    this.#at = Date.now();
    this.#held = false;
  }

  pressed(tab: string): void {
    this.acted(tab);
    this.#held = true;
  }

  released(): void {
    if (!this.#held) return;
    this.#held = false;
    this.#at = Date.now();
  }

  /** Whether a scroll of the file in this tab is the user's. */
  scrolled(tab: string): boolean {
    return tab === this.#tab && (this.#held || Date.now() - this.#at <= MOMENT_MS);
  }
}

/**
 * The review's positions as last heard, from reads made one at a time and from the answers to the desktop's own writes.
 * An answer is taken unless something asked after it has answered already. One that failed changes nothing.
 */
export class PositionList {
  readonly #read: (() => Promise<Result<ReadingPosition[]>>) | undefined;
  readonly #heard: (positions: readonly ReadingPosition[]) => void;
  #asked = 0;
  #taken = 0;
  #reading = false;
  #again = false;
  #closed = false;

  /** A client that can't read positions has no `read`, and then nothing is asked. */
  constructor(read: (() => Promise<Result<ReadingPosition[]>>) | undefined, heard: (positions: readonly ReadingPosition[]) => void) {
    this.#read = read;
    this.#heard = heard;
  }

  /** Reads the positions, or once more after the read under way. */
  refresh(): void {
    const read = this.#read;
    if (this.#closed || !read) return;
    if (this.#reading) {
      this.#again = true;
      return;
    }
    this.#reading = true;
    void this.answer(read()).then(() => {
      this.#reading = false;
      if (!this.#again) return;
      this.#again = false;
      this.refresh();
    });
  }

  /** Takes the positions a request answers with. Resolves to whether it succeeded. */
  async answer(request: Promise<Result<ReadingPosition[]>>): Promise<boolean> {
    const n = ++this.#asked;
    const result = await request.catch(() => null);
    if (!result?.ok) return false;
    if (n > this.#taken && !this.#closed) {
      this.#taken = n;
      this.#heard(result.data);
    }
    return true;
  }

  close(): void {
    this.#closed = true;
  }
}

/** A position that can be continued from. */
export type Offer = ReadingPosition & { readonly place: ReadingPlace };

/** What a dismissed offer is known by. A later position of the same client is another one. */
export const offerKey = (position: ReadingPosition): string => position.client + " " + position.at;

/**
 * The position to offer to continue from: the newest that isn't the desktop's own, when its place can be opened, it is
 * newer than the desktop's own, the user isn't there already, and they didn't dismiss it. An older one never stands in
 * for a newest that isn't offered, since it is no longer where that reading stopped.
 */
export function offered(
  positions: readonly ReadingPosition[], here: ReadingPlace | null, opens: (place: ReadingPlace) => boolean, dismissed: ReadonlySet<string>,
): Offer | null {
  let mine: ReadingPosition | null = null;
  let newest: ReadingPosition | null = null;
  for (const position of positions) {
    if (position.mine) mine = position;
    else if (newest === null || position.at > newest.at) newest = position;
  }
  if (newest === null || newest.place === null || (mine !== null && newest.at <= mine.at)) return null;
  if (samePlace(newest.place, here) || dismissed.has(offerKey(newest)) || !opens(newest.place)) return null;
  return { ...newest, place: newest.place };
}

/** Whether a review can open a place: its item is in the review, and a settled review shows no files. */
export function opensIn(review: ReviewView | null): (place: ReadingPlace) => boolean {
  return (place) => review !== null && (place.item === null || review.items.some((row) => row.id === place.item)) &&
    (place.kind === "item" || review.review.settledAt === null);
}

/**
 * The route after continuing from a place: its item's page, with its file open at its line. The page left is a Back
 * stop even when only the file or the line changes. A file with no line opens at its start.
 */
export function continued(at: Route, place: ReadingPlace, review: ReviewView, top?: number): Route {
  const next = visit(at, place.item === null ? at.page : { kind: "item", item: place.item }, false, top, true);
  if (place.kind === "item") return next;
  // Only a file of the comparison belongs to an item, whose other files its tab steps through.
  const item = review.files.some((file) => file.path === place.path) ? place.item : null;
  return { ...next, tabs: openTab(at.tabs, sourceLink(place.path, item, place.line ?? 1)) };
}
