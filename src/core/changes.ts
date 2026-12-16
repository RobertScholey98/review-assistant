/**
 * A unified diff read into rows the viewer draws, in both layouts. Ported from the published guide's own script, so a
 * diff reads here as it did there. Everything is plain data; the viewer turns it into elements, never into HTML.
 */

export type RowKind = "ctx" | "add" | "del" | "hunk" | "meta";

/** One line of a diff: its kind, its number on each side when it has one, and its text without the sign. */
export type DiffRow = { readonly kind: RowKind; readonly old: number | null; readonly new: number | null; readonly text: string };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HEADER = /^(?:diff --git|index |--- |\+\+\+ )/;

/** A file's diff as rows. Git's own header lines are left out; anything else before the first hunk, such as a rename, is kept as a note. */
export function diffRows(text: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let a = 0;
  let b = 0;
  let inHunk = false;
  for (const line of text.replace(/\n$/, "").split("\n")) {
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      a = Number(hunk[1]);
      b = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: "hunk", old: null, new: null, text: line });
    } else if (!inHunk) {
      if (!HEADER.test(line) && line !== "") rows.push({ kind: "meta", old: null, new: null, text: line });
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", old: null, new: b, text: line.slice(1) });
      b += 1;
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", old: a, new: null, text: line.slice(1) });
      a += 1;
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "meta", old: null, new: null, text: line.slice(2) });
    } else {
      rows.push({ kind: "ctx", old: a, new: b, text: line.slice(1) });
      a += 1;
      b += 1;
    }
  }
  return rows;
}

/** A block is a contiguous edit. End is exclusive, including any missing-newline notices. */
export function changeBlocks(rows: readonly DiffRow[]) {
  const blocks: { start: number; end: number; added: number; removed: number }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "ctx" || row.kind === "hunk") continue;
    let current = blocks.at(-1);
    if (!current || current.end !== i) {
      if (row.kind === "meta") continue;
      current = { start: i, end: i, added: 0, removed: 0 };
      blocks.push(current);
    }
    current.end++;
    if (row.kind === "add") current.added++;
    if (row.kind === "del") current.removed++;
  }
  return blocks;
}
