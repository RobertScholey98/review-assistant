import { parseItemId, type ItemId } from "../types";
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

export const samePlace = (a: ReadingPlace | null, b: ReadingPlace | null): boolean =>
  a === b || (a !== null && b !== null && a.item === b.item &&
    (a.kind === "file" ? b.kind === "file" && a.path === b.path && a.line === b.line : b.kind === "item"));
