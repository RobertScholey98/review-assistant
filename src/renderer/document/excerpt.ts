import type { Locations } from "../../core/evidence";
import type { Excerpt } from "../../core/types";
import { DIFF_CAP, lineDiff, type DiffRow } from "../diff";

function lines(text: string | null) {
  return text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
}

/** One set of rows for the document, syntax highlighter and citation. Keep source
 * whitespace significant even though lineDiff normally ignores indentation. */
export function excerptRows({ before, after }: Pick<Excerpt, "before" | "after">): DiffRow[] {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-end - 1) === b.at(-end - 1)) end++;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  // A large rewrite still shows its common prefix and suffix. Bound the LCS table.
  const quote = (s: string) => JSON.stringify(s);
  const [old, next] = left.length && right.length && Math.max(left.length, right.length) <= DIFF_CAP && left.length * right.length <= 1_000_000
    ? lineDiff(left.map(quote), right.map(quote)) : [new Set<number>(), new Set<number>()];
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i >= start && i < a.length - end && !old.has(i - start)) {
      rows.push({ kind: "del", text: a[i]!, old: ++i, new: null });
    } else if (j >= start && j < b.length - end && !next.has(j - start)) {
      rows.push({ kind: "add", text: b[j]!, old: null, new: ++j });
    } else {
      rows.push({ kind: "ctx", text: b[j]!, old: ++i, new: ++j });
    }
  }
  return rows;
}

/** The service locates only a unique, trimmed after quotation. Its first line
 * may be shared context. Never extrapolate outside the matched tip text. */
export function citationLine(rows: readonly DiffRow[], start?: number | null) {
  if (!start) return null;
  const first = rows.find(row => row.new !== null && row.text.trim())?.new;
  if (!first) return null;
  const change = rows.find(row => row.kind === "add" && row.text.trim());
  if (change?.new) return start + change.new - first;
  return rows.every(row => row.kind === "ctx") ? start : null;
}

/** Story and Evidence share the same lookup. Only the matching tip can
 * supply a coordinate, even while the old item is still on screen. */
export function excerptSources(excerpts: readonly Excerpt[], locations: Locations | undefined, tip: string | null,
  open: (path: string, from: HTMLElement, line?: number, revision?: string) => void) {
  const current = locations?.revision === tip ? locations : undefined;
  return {
    available: current?.available ?? [],
    line: (excerpt: Excerpt, rows: readonly DiffRow[]) => citationLine(rows, current?.lines[excerpts.indexOf(excerpt)]),
    open: (path: string, from: HTMLElement, line?: number) => open(path, from, current ? line : undefined, current?.revision),
  };
}

export type Sources = ReturnType<typeof excerptSources>;
