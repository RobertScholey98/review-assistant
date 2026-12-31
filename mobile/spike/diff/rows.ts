/**
 * The diff as the list draws it: every change's rows in one flat array, with one header item in front of each change.
 * This module imports nothing from React Native, so Node can run it.
 */

// `DiffRow`, `RowKind` and `diffRows` are copied from src/core/changes.ts. The real app will import that file; the
// spike copies it so that Metro does not have to watch a folder outside mobile/ yet.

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

/** What `GET /diff` on the test server answers. */
export type DiffFixture = {
  readonly rows: number;
  readonly source?: { readonly base: string; readonly tip: string };
  readonly changes: readonly { readonly path: string; readonly diff: string }[];
};

/** The row that starts a change. FlashList keeps the one in view stuck to the top. */
export type HeaderItem = {
  readonly kind: "header";
  readonly key: string;
  readonly index: number;
  readonly change: number;
  readonly of: number;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
};

/** A hunk's `@@` line, or a note such as a rename or a missing final newline. It has no line numbers. */
export type HunkItem = { readonly kind: "hunk"; readonly key: string; readonly index: number; readonly text: string };

/** A line of code. `chunk` and `slot` say where its colours are kept once its chunk has been tokenised. */
export type LineItem = {
  readonly kind: "line";
  readonly key: string;
  readonly index: number;
  readonly row: DiffRow;
  readonly gutter: string;
  readonly chunk: number;
  readonly slot: number;
};

export type Item = HeaderItem | HunkItem | LineItem;

/** The lines that are tokenised together: one hunk, or a part of a long one. */
export type Chunk = { readonly path: string; readonly rows: DiffRow[] };

export type DiffList = {
  readonly items: readonly Item[];
  /** Where the header items are, for FlashList's `stickyHeaderIndices`. */
  readonly headerIndices: number[];
  readonly chunks: readonly Chunk[];
  /** How many characters the gutter holds: both numbers, a space after each, and the sign. */
  readonly gutterChars: number;
  /** Rows as `diffRows` counts them, which leaves the header items out. */
  readonly rowCount: number;
};

const SIGN: Record<RowKind, string> = { ctx: " ", add: "+", del: "-", hunk: " ", meta: " " };

/** The largest chunk tokenised in one go. A hunk longer than this is cut, and loses colour that depends on text above the cut. */
export const CHUNK_ROWS = 200;

export function buildList(fixture: DiffFixture, chunkRows: number = CHUNK_ROWS): DiffList {
  const perChange = fixture.changes.map((change) => ({ path: change.path, rows: diffRows(change.diff) }));

  let largest = 1;
  for (const change of perChange) {
    for (const row of change.rows) largest = Math.max(largest, row.old ?? 0, row.new ?? 0);
  }
  const digits = String(largest).length;
  const blank = " ".repeat(digits);

  const items: Item[] = [];
  const headerIndices: number[] = [];
  const chunks: Chunk[] = [];
  let rowCount = 0;

  perChange.forEach((change, c) => {
    let added = 0;
    let removed = 0;
    for (const row of change.rows) {
      if (row.kind === "add") added += 1;
      else if (row.kind === "del") removed += 1;
    }
    headerIndices.push(items.length);
    items.push({ kind: "header", key: `h${c}`, index: items.length, change: c + 1, of: perChange.length, path: change.path, added, removed });

    let chunk: Chunk | null = null;
    change.rows.forEach((row, r) => {
      rowCount += 1;
      const key = `${c}:${r}`;
      if (row.kind === "hunk" || row.kind === "meta") {
        // A note inside a hunk, such as a missing final newline, does not end the chunk. A new hunk does.
        if (row.kind === "hunk") chunk = null;
        items.push({ kind: "hunk", key, index: items.length, text: row.text });
        return;
      }
      if (chunk === null || chunk.rows.length >= chunkRows) {
        chunk = { path: change.path, rows: [] };
        chunks.push(chunk);
      }
      const gutter = `${row.old === null ? blank : String(row.old).padStart(digits)} ${row.new === null ? blank : String(row.new).padStart(digits)} ${SIGN[row.kind]}`;
      items.push({ kind: "line", key, index: items.length, row, gutter, chunk: chunks.length - 1, slot: chunk.rows.length });
      chunk.rows.push(row);
    });
  });

  return { items, headerIndices, chunks, gutterChars: digits * 2 + 3, rowCount };
}
