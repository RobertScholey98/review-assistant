import type { Excerpt } from "../core/types";

import type { DiffRow, RowKind, changeBlocks } from "../core/changes";
export { changeBlocks, diffRows, type DiffRow, type RowKind } from "../core/changes";

export const DIFF_CAP = 4000;

/** A row of the side-by-side layout: a line on both sides, a removed line against the added one that replaced it, or a full-width note. */
export type SplitRow =
  | { readonly kind: "ctx"; readonly row: DiffRow }
  | { readonly kind: "pair"; readonly del: DiffRow | null; readonly add: DiffRow | null }
  | { readonly kind: "hunk" | "meta"; readonly row: DiffRow };

/** Side by side: a run of removed lines is set against the run of added lines that replaced it, row for row. */
export function splitRows(rows: readonly DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let dels: DiffRow[] = [];
  let adds: DiffRow[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i += 1) out.push({ kind: "pair", del: dels[i] ?? null, add: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const row of rows) {
    if (row.kind === "del") {
      if (adds.length > 0) flush();
      dels.push(row);
    } else if (row.kind === "add") adds.push(row);
    else {
      flush();
      out.push(row.kind === "ctx" ? { kind: "ctx", row } : { kind: row.kind, row });
    }
  }
  flush();
  return out;
}

/** A changed line in three parts: what it shares with its pair at each end, and the part between that differs. */
export type Marked = { readonly head: string; readonly mid: string; readonly tail: string };

/**
 * In a changed pair of lines the part that differs is marked, when the two share enough for that to mean something.
 * With no pair, or too little in common, the whole line is `head` and nothing is marked.
 */
export function marked(mine: string, other: string | null): Marked {
  if (other === null) return { head: mine, mid: "", tail: "" };
  const max = Math.min(mine.length, other.length);
  let p = 0;
  while (p < max && mine[p] === other[p]) p += 1;
  let s = 0;
  while (s < max - p && mine[mine.length - 1 - s] === other[other.length - 1 - s]) s += 1;
  const shared = (mine.slice(0, p) + mine.slice(mine.length - s)).replace(/\s/g, "").length;
  const least = Math.min(mine.trim().length, other.trim().length);
  if (shared < Math.max(4, least * 0.4)) return { head: mine, mid: "", tail: "" };
  return { head: mine.slice(0, p), mid: mine.slice(p, mine.length - s), tail: mine.slice(mine.length - s) };
}

/**
 * Which lines of two short pieces of code are in both, by longest common subsequence over trimmed lines. An excerpt's
 * before and after are each shown whole, with the lines only one of them has tinted.
 */
export function lineDiff(a: readonly string[], b: readonly string[]): readonly [ReadonlySet<number>, ReadonlySet<number>] {
  const n = a.length;
  const m = b.length;
  const same = (i: number, j: number) => a[i]?.trim() === b[j]?.trim();
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      L[i]![j] = same(i, j) ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    }
  }
  const keepA = new Set<number>();
  const keepB = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(i, j)) {
      keepA.add(i);
      keepB.add(j);
      i += 1;
      j += 1;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return [keepA, keepB];
}

/** Only attach an author's caption when the supplied lines identify exactly one edited block. */
export function blockCaptions(rows: readonly DiffRow[], blocks: ReturnType<typeof changeBlocks>, excerpts: readonly Excerpt[]) {
  const captions = new Map<number, string[]>();
  if (!excerpts.length) return captions;
  const lines = (text: string) => "\n" + text.trim().split("\n").map((s) => s.trim()).join("\n") + "\n";
  const changes = blocks.map(({ start, end }) => {
    const part = rows.slice(start, end);
    const side = (kind: RowKind) => lines(part.filter((row) => row.kind === kind).map((row) => row.text).join("\n"));
    return { start, before: side("del"), after: side("add") };
  });
  for (const excerpt of excerpts) {
    const before = excerpt.before?.trim() ? lines(excerpt.before) : null;
    const after = excerpt.after?.trim() ? lines(excerpt.after) : null;
    if (!before && !after) continue;
    const matches = changes.filter((change) => (!before || change.before.includes(before)) && (!after || change.after.includes(after)));
    if (matches.length !== 1) continue;
    const line = matches[0]!.start;
    captions.set(line, [...(captions.get(line) ?? []), excerpt.caption]);
  }
  return captions;
}
