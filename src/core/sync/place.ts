import { fail, ok, parseItemId, type ItemId, type Result } from "../types";
import type { ClientId } from "./client";

/**
 * Where someone is reading, in terms that a desktop and a phone can both open. `line` is a line of the file as the tip
 * has it, or null at its start or in a file the tip no longer has. A file's `item` is the item it was opened from. The
 * review's overview is no place to continue from, so it isn't one. Nothing here is a scroll offset: the two screens
 * wrap differently.
 */
export type ReadingPlace =
  | { readonly kind: "item"; readonly item: ItemId }
  | { readonly kind: "file"; readonly path: string; readonly line: number | null; readonly item: ItemId | null };

/**
 * What a client sends to say where it is reading: the place, and beside it the number it gave this move. The number
 * orders that one client's moves in that one review, so the host can tell a write that arrives late or twice. The
 * client raises it with every move. It is never compared with another client's, and it need not be a time.
 */
export type PlaceWrite = ReadingPlace & { readonly order?: number };

/** A place as it was sent, with its move's number, or null when the client gave none. */
export type PlaceMove = { readonly place: ReadingPlace; readonly order: number | null };

/** Where one client was last reading. `at` is the host's time, and no two positions in a review share one. */
export type ReadingPosition = {
  readonly client: ClientId;
  /** What to call that client in a sentence, such as "Continue from Mac". */
  readonly name: string;
  /** Whether it is the position of the client that asked. */
  readonly mine: boolean;
  /** Null once the place can't be opened, because its item has gone. The position still counts for which is newest. */
  readonly place: ReadingPlace | null;
  readonly at: string;
  /**
   * On the asking client's own position only, once it has sent a number: the highest the host has taken from it in this
   * review. Its next move needs a higher one, so a client that lost count starts again from here.
   */
  readonly order?: number;
};

const PATH_MAX = 4096;

/** Reads a place that came from a request or from the database. Null for anything else, a field it doesn't know included. */
export function parsePlace(value: unknown): ReadingPlace | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { kind, item, path, line, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (kind === "item") {
    const id = typeof item === "string" ? parseItemId(item) : null;
    return id === null || path !== undefined || line !== undefined ? null : { kind, item: id };
  }
  if (kind !== "file" || typeof path !== "string" || path === "" || path.length > PATH_MAX || path.includes("\0")) return null;
  if (line !== null && !(typeof line === "number" && Number.isSafeInteger(line) && line > 0)) return null;
  const id = typeof item === "string" ? parseItemId(item) : null;
  return item !== null && id === null ? null : { kind, path, line, item: id };
}

/**
 * Reads what a client sent to say where it is reading. A listener that passes `ordered` refuses a write that gives its
 * move no number, as the listener for devices does. The window's listener takes one without, as it did before there
 * were numbers, and such a write is never told from a late one.
 */
export function parseMove(value: unknown, ordered = false): Result<PlaceMove> {
  const unread = () => fail("usage", "Send a place to read from: an item, or a file with its line and the item it was opened from.");
  if (typeof value !== "object" || value === null || Array.isArray(value)) return unread();
  const { order, ...rest } = value as Record<string, unknown>;
  const place = parsePlace(rest);
  if (place === null) return unread();
  if (order === undefined) {
    return ordered ? fail("usage", "This write needs order: a whole number that the client raises with every move it makes in the review.") : ok({ place, order: null });
  }
  if (typeof order !== "number" || !Number.isSafeInteger(order) || order < 1) {
    return fail("usage", `order must be a whole number from 1 to ${Number.MAX_SAFE_INTEGER}, which the client raises with every move.`);
  }
  return ok({ place, order });
}

export const samePlace = (a: ReadingPlace | null, b: ReadingPlace | null): boolean =>
  a === b || (a !== null && b !== null && a.item === b.item &&
    (a.kind === "file" ? b.kind === "file" && a.path === b.path && a.line === b.line : b.kind === "item"));
