import type { ItemId } from "../core/types";

/** An explicit reference click can target even an already open or unchanged file. */
export function sourceLink(path: string, item: ItemId | null, line?: number, revision?: string) {
  return {
    kind: "diff" as const,
    path, item, thread: null,
    focusRequest: Date.now(),
    ...(line !== undefined && line > 0 && { focusLine: line, ...(revision && { focusRevision: revision }) }),
  };
}
