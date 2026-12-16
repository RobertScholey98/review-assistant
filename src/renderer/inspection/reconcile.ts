/**
 * A conservative suggestion for recovering a local draft. Treat each side as one replacement.
 * Intersecting (or even adjacent) edits stay together for the reviewer to decide. Never swap
 * the checkout or issue a commit from here. A resolved value still goes through Preview.
 */
type Edit = { start: number; end: number; replacement: string };
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function edit(base: readonly string[], text: string): Edit {
  const changed = lines(text);
  const limit = Math.min(base.length, changed.length);
  let start = 0;
  while (start < limit && base[start] === changed[start]) start++;
  let tail = 0;
  while (start + tail < limit && base.at(-tail - 1) === changed.at(-tail - 1)) tail++;
  return { start, end: base.length - tail, replacement: changed.slice(start, changed.length - tail).join("") };
}

export type Recovery =
  | { kind: "disjoint"; text: string }
  | { kind: "overlap"; line: number; prefix: string; suffix: string; base: string; mine: string; current: string };

export function recoverText(original: string, draft: string, committed: string): Recovery {
  if (original === committed) return { kind: "disjoint", text: draft };
  if (original === draft || draft === committed) return { kind: "disjoint", text: committed };
  const base = lines(original);
  const mine = edit(base, draft);
  const current = edit(base, committed);
  const from = Math.min(mine.start, current.start);
  const to = Math.max(mine.end, current.end);
  const slice = (a: number, b?: number) => base.slice(a, b).join("");
  const prefix = slice(0, from);
  const suffix = slice(to);
  const [first, last] = mine.start < current.start ? [mine, current] : [current, mine];
  if (first.end < last.start) {
    return { kind: "disjoint", text: prefix + first.replacement + slice(first.end, last.start) + last.replacement + suffix };
  }
  const part = ({ start, end, replacement }: Edit) => slice(from, start) + replacement + slice(end, to);
  return { kind: "overlap", line: from + 1, prefix, suffix, base: slice(from, to), mine: part(mine), current: part(current) };
}
