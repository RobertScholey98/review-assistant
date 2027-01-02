import { samePlace, type ReadingPlace, type ReadingPosition } from "../../core/sync/place";
import type { ItemId, Result, ReviewView } from "../../core/types";
import { bounded, visit, type Left, type Route } from "../navigation/state";
import { sourceLink } from "../sourceLink";
import type { ViewerState } from "../Viewer";
import { openTab, tabKey } from "../viewerTabs";

/** The user's last move: to another page, or in the file that the tab with this key shows. */
export type Move = { readonly kind: "page" } | { readonly kind: "file"; readonly tab: string };
export const PAGE: Move = { kind: "page" };

/**
 * Where the desktop is reading. A file is the place only while the user's last move was in it and its tab is still the
 * one shown, and only as the review's own comparison or the current file: a thread's diff and a screenshot are no place
 * another device can open, so the item stands for them. The overview with no such file is no place. `viewer` is what
 * the panel shows, which is nothing while its file is loading or has failed.
 */
export function placeAt(move: Move | null, item: ItemId | null, viewer: ViewerState | null, line: () => number | null): ReadingPlace | null {
  if (move?.kind === "file" && viewer?.kind === "diff" && viewer.thread === null && tabKey(viewer) === move.tab) {
    return { kind: "file", path: viewer.path, line: line(), item: viewer.item };
  }
  return item === null ? null : { kind: "item", item };
}

/** A file the user opened, until the panel shows it. `from` is what the panel showed when they did, while it still does. */
export type Awaited = { readonly tab: string; readonly from?: ViewerState | null };

/**
 * How far an opened file has come. `later`: the page hasn't drawn the opening yet, and the rows on it are the last
 * file's. `loading`: the panel is on its tab without its lines, also after it failed, since the user can try again.
 * `shown`: its lines are there, scrolled where the panel puts them. `gone`: the panel is on something else.
 */
export function arrival(awaited: Awaited, viewer: ViewerState | null, ready: boolean): "later" | "loading" | "shown" | "gone" {
  if ("from" in awaited && viewer === awaited.from) return "later";
  if (viewer?.kind !== "diff" || tabKey(viewer) !== awaited.tab) return "gone";
  return ready ? "shown" : "loading";
}

/**
 * The tab of the file the user is in, for a Back stop: the one they opened, shown or not, or the one of their last move.
 * Until they move in a review that was opened again, they are where the desktop's own position says they were left.
 */
export function inTab(awaited: Awaited | null, move: Move | null, viewer: ViewerState | null, mine: ReadingPlace | null): string | null {
  if (awaited !== null) return awaited.tab;
  if (move !== null) return move.kind === "file" ? move.tab : null;
  return mine?.kind === "file" && viewer?.kind === "diff" && viewer.thread === null && viewer.path === mine.path ? tabKey(viewer) : null;
}

/**
 * The tab of the file to wait for after Back: the one the user was in when they left the stop, if it says so.
 * Otherwise the one Back shows, when their last move was in a file.
 */
export const backTo = (left: Left | undefined, move: Move | null, viewer: ViewerState | null): string | null =>
  left ? left.tab : move?.kind === "file" && viewer?.kind === "diff" ? tabKey(viewer) : null;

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
 *
 * A place the desktop wrote before is written again: the server ignores it while it is the newest, and has to hear of
 * it when another device has read since. A write that fails is dropped, and the next move writes.
 */
export class PlaceWriter {
  readonly #place: () => ReadingPlace | null;
  readonly #send: (place: ReadingPlace) => unknown;
  /** Whether the user has gone somewhere that isn't written yet. */
  #owed = false;
  /** When the oldest move with a write due was made. */
  #since: number | null = null;
  /** When the place was last asked for. */
  #asked = -Infinity;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #atOnce = false;
  #closed = false;

  constructor(place: () => ReadingPlace | null, send: (place: ReadingPlace) => unknown) {
    this.#place = place;
    this.#send = send;
  }

  moved(): void {
    if (this.#closed) return;
    const now = Date.now();
    this.#owed = true;
    if (this.#since === null) {
      this.#since = now;
      this.#atOnce = now - this.#asked >= PAUSE_MS;
    }
    // A move that follows one being written at once goes with it.
    if (this.#atOnce && this.#timer !== undefined) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), this.#atOnce ? SETTLE_MS : Math.min(PAUSE_MS, this.#since + LONGEST_MS - now));
  }

  /** The user opened something that isn't shown yet. No write is due for it, but leaving now writes where they are. */
  waits(): void {
    if (!this.#closed) this.#owed = true;
  }

  /** Writes where the user is, if they have moved since the last write. */
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#owed) return;
    this.#owed = false;
    this.#since = null;
    this.#asked = Date.now();
    const place = this.#place();
    if (place !== null) this.#send(place);
  }

  /** The review is left: writes what is waiting and hears of no more moves. */
  close(): void {
    this.flush();
    this.#closed = true;
  }
}

/**
 * The number the desktop gives each write of its place. The host takes a write only when its number is higher than the
 * last it took from this client in the review, so a write that arrives late or twice moves nothing back.
 *
 * The number is this machine's clock in milliseconds, raised above every number this page has sent and above the one
 * the host says it holds. The clock makes a page that was loaded again go on above the page before it with nothing
 * remembered, and puts two windows' writes in the order they were made. It is not trusted to do so: when it has gone
 * back, the host's number is higher, every answer that lists the positions says which it is, and the next write goes
 * on from there. A write made before the first such answer is passed over then, and the next move is written.
 */
export class MoveOrder {
  #last = 0;

  /** The number for the write about to be sent. */
  next(): number {
    this.#last = Math.max(this.#last + 1, Date.now());
    return this.#last;
  }

  /** Takes the number the host holds for the desktop, from any answer that lists the positions. */
  heard(positions: readonly ReadingPosition[]): void {
    const held = positions.find((position) => position.mine)?.order;
    if (held !== undefined && held > this.#last) this.#last = held;
  }
}

/** How long after a wheel, a touch, a key or a click a scroll of the file is still the user's. */
export const MOMENT_MS = 1000;

/**
 * Tells the user's scrolling of a file from the page's own: a saved offset restored, a cited line revealed, a layout
 * that shifted. A scroll is the user's for a moment after they acted anywhere in the file's panel, whose buttons and
 * keys step through the file too, and while a pointer is down in the file itself, as when its scrollbar is dragged.
 * What they did in one tab says nothing of a scroll in another.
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

  /** They acted where the panel shows no lines of the file, as in its editor. No scroll that follows is theirs. */
  away(): void {
    this.#tab = null;
    this.#held = false;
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

/** What an offer is known by once it is dismissed. A later position of the same client is another one. */
export const offerKey = (position: ReadingPosition): string => position.client + " " + position.at;

/** Whether a page that shows `here` shows this place. A file with no item says nothing of which item's page it was on. */
function shows(here: readonly ReadingPlace[], place: ReadingPlace): boolean {
  if (place.kind === "item") return here.some((at) => samePlace(place, at));
  return here.some((at) => at.kind === "file" && at.path === place.path && (at.line ?? 1) === (place.line ?? 1)) &&
    (place.item === null || here.some((at) => at.item === place.item));
}

/**
 * The position to offer to continue from: the newest that isn't the desktop's own, when its place can be opened, it is
 * newer than the desktop's own, the user isn't there already, and it isn't the one they dismissed. `here` is what the
 * page shows: its item, and the file in the panel. An older position never stands in for a newest that isn't offered,
 * since it is no longer where that reading stopped. So only one offer can ever be dismissed at a time, and `dismissed`
 * is its key.
 */
export function offered(
  positions: readonly ReadingPosition[], here: readonly ReadingPlace[], opens: (place: ReadingPlace) => boolean, dismissed: string | null,
): Offer | null {
  let mine: ReadingPosition | null = null;
  let newest: ReadingPosition | null = null;
  for (const position of positions) {
    if (position.mine) mine = position;
    else if (newest === null || position.at > newest.at) newest = position;
  }
  if (newest === null || newest.place === null || (mine !== null && newest.at <= mine.at)) return null;
  const { place } = newest;
  if (shows(here, place) || dismissed === offerKey(newest) || !opens(place)) return null;
  return { ...newest, place };
}

/** Whether a review can open a place: its item is in the review, and a settled review shows no files. */
export function opensIn(review: ReviewView | null): (place: ReadingPlace) => boolean {
  return (place) => review !== null && (place.item === null || review.items.some((row) => row.id === place.item)) &&
    (place.kind === "item" || review.review.settledAt === null);
}

/**
 * The route after continuing from a place: its item's page, with its file open at its line. The page left is a Back
 * stop even when only the file or the line changes, and `left` goes with it. A file with no line opens at its start.
 */
export function continued(at: Route, place: ReadingPlace, review: ReviewView, left: Left, top?: number): Route {
  const visited = visit(at, place.item === null ? at.page : { kind: "item", item: place.item }, false, top, true);
  const next = { ...visited, back: bounded(visited.back.map((stop, i, back) => (i === back.length - 1 ? { ...stop, left } : stop))) };
  if (place.kind === "item") return next;
  // Only a file of the comparison belongs to an item, whose other files its tab steps through.
  const item = review.files.some((file) => file.path === place.path) ? place.item : null;
  return { ...next, tabs: openTab(at.tabs, sourceLink(place.path, item, place.line ?? 1)) };
}
