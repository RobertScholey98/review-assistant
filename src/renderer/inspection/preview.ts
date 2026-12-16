import { DIFF_CAP, lineDiff, type DiffRow } from "../diff";

/** Textarea values are always LF. Refuse to silently rewrite mixed or legacy line endings. */
export function sourceBuffer(text: string) {
  const ending = text.includes("\r\n") ? "\r\n" : "\n";
  const value = text.replaceAll("\r\n", "\n");
  if (value.includes("\r") || value.includes("\0") || value.replaceAll("\n", ending) !== text) return null;
  return { value, ending };
}

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * Only diff the changed span. Quote each line for the excerpt matcher so indentation,
 * trailing spaces and the final newline all count. For a large rewrite, show the span
 * as a single replacement instead of allocating a quadratic table.
 */
export function previewRows(original: string, draft: string): DiffRow[] {
  const before = lines(original);
  const after = lines(draft);
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  if (head === before.length && head === after.length) return [];
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const quote = (s: string) => JSON.stringify(s);
  const [left, right] = a.length && b.length && Math.max(a.length, b.length) <= DIFF_CAP && a.length * b.length <= 1_000_000
    ? lineDiff(a.map(quote), b.map(quote))
    : [new Set<number>(), new Set<number>()];

  const rows: DiffRow[] = [];
  let old = head;
  let now = head;
  const context = (count: number) => {
    for (let i = 0; i < count; i++) {
      if (count > 6 && i === 3) {
        const omitted = count - 6;
        rows.push({ kind: "hunk", text: `${omitted} unchanged lines`, old: null, new: null });
        old += omitted;
        now += omitted;
        i += omitted;
      }
      rows.push({ kind: "ctx", text: before[old]!.replace(/\n$/, ""), old: ++old, new: ++now });
    }
  };
  const leading = Math.min(head, 3);
  old -= leading;
  now -= leading;
  context(leading);
  while (old < before.length - tail || now < after.length - tail) {
    let shared = 0;
    while (left.has(old + shared - head) && right.has(now + shared - head)) shared++;
    if (shared) {
      context(shared);
      continue;
    }
    const removed = old < before.length - tail && !left.has(old - head);
    const line = removed ? before[old]! : after[now]!;
    rows.push({
      kind: removed ? "del" : "add", text: line.replace(/\n$/, ""),
      old: removed ? ++old : null, new: removed ? null : ++now,
    });
    if (!line.endsWith("\n")) rows.push({ kind: "meta", text: "No newline at end of file", old: null, new: null });
  }
  context(Math.min(tail, 3));
  return rows;
}
