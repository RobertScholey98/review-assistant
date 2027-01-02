import { createHash } from "node:crypto";
import { changeBlocks, diffRows } from "../changes";
import type { Excerpt, FileChange, GitState } from "../types";

export type Comparison = {
  readonly git: GitState;
  readonly files: readonly FileChange[];
  readonly baseBlobs: ReadonlyMap<string, string>;
  readonly tipBlobs: ReadonlyMap<string, string> | null;
};
/** What a file's identity is made from: a comparison without how its branches stand. */
type Trees = Omit<Comparison, "git">;

export function digest(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Older records omit ordinary modes. New records also distinguish identical blobs with different permissions. */
export function treeChange(file: FileChange): string | undefined {
  return file.oldMode === undefined && file.newMode === undefined ? undefined : [file.oldMode, file.newMode].join("/");
}

export function metadataFor(file: FileChange): readonly string[] | undefined {
  const names: Record<string, string> = { "100644": "Regular file", "100755": "Executable", "120000": "Symbolic link", "160000": "Submodule" };
  const mode = (v: string) => (names[v] ?? "Mode") + " (" + v + ")";
  const changes = file.from ? ["Renamed from " + file.from] : [];
  if (file.oldMode !== file.newMode) {
    if (file.oldMode && file.newMode) changes.push(mode(file.oldMode) + " → " + mode(file.newMode));
    else if (file.newMode) changes.push("Added " + mode(file.newMode).toLowerCase());
    else if (file.oldMode) changes.push("Removed " + mode(file.oldMode).toLowerCase());
  }
  return changes.length ? changes : undefined;
}

export function fileIdentity(file: FileChange, live: Trees): string {
  const before = file.from ?? file.path;
  const mode = treeChange(file);
  return digest([before, live.baseBlobs.get(before), file.path, live.tipBlobs?.get(file.path), file.status, ...(mode ? [mode] : [])]);
}

// Git returns an immutable change list per comparison. Keep exact paths ahead of old names
// when an old path has been reused by another file.
const byPath = new WeakMap<Comparison["files"], Map<string, FileChange>>();
export function changeFor(live: Pick<Comparison, "files">, path: string): FileChange | undefined {
  let index = byPath.get(live.files);
  if (!index) {
    index = new Map();
    for (const file of live.files) if (file.from) index.set(file.from, file);
    for (const file of live.files) index.set(file.path, file);
    byPath.set(live.files, index);
  }
  return index.get(path);
}

/** Recognise a renamed path or an unchanged dependency too. */
export function identityAt(path: string, live: Trees): string {
  const file = changeFor(live, path);
  return file ? fileIdentity(file, live) : digest([path, live.baseBlobs.get(path), live.tipBlobs?.get(path)]);
}

type Span = { first: number; last: number };
type Region = {
  readonly key: string;
  readonly boundary: number;
  readonly before: Span | null;
  readonly after: Span | null;
};

export type ChangeMap = {
  readonly blocks: readonly Region[];
  /** The entire pair of files is available when matching evidence, even with abbreviated on-screen context. */
  readonly before: string;
  readonly after: string;
};

const span = (numbers: number[]): Span | null => numbers.length ? { first: numbers[0]!, last: numbers.at(-1)! } : null;

/**
 * All three layouts use changeBlocks. An ordinal alone only makes sense on an exact comparison.
 * A retained decision is bound to an edit on a fixed baseline. Insertions earlier on the new side
 * can shift every displayed line without changing the old boundary or either side of the edit.
 */
export function mapChanges(file: FileChange, live: Comparison, full: string | null): ChangeMap {
  if (full === null) return { blocks: [], before: "", after: "" };
  const rows = diffRows(full);
  const base = file.from ?? file.path;
  const identity = [base, file.path, file.status, live.baseBlobs.get(base)];
  const blocks = changeBlocks(rows).map(({ start, end }): Region => {
    const edit = rows.slice(start, end);
    const before = span(edit.flatMap((row) => row.old === null ? [] : [row.old]));
    const after = span(edit.flatMap((row) => row.new === null ? [] : [row.new]));
    // At the beginning of a file an insertion has no preceding unchanged line.
    const boundary = before?.first ?? (rows[start - 1]?.old ?? 0) + 1;
    return { before, after, boundary, key: digest([identity, boundary, edit.map((row) => [row.kind, row.text])]) };
  });
  const side = (field: "old" | "new") => "\n" + rows.filter((row) => row[field] !== null).map((row) => row.text.replace(/\r$/, "")).join("\n") + "\n";
  return { blocks, before: side("old"), after: side("new") };
}

/** Partial strings, whitespace changes, and ambiguous repetitions must never convey approval. */
export function locate(text: string, quoted: string | null): Span | null {
  if (!quoted?.trim()) return null;
  const lines = quoted.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const needle = "\n" + lines + "\n";
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + 1) !== -1) return null;
  const first = text.slice(0, at).split("\n").length;
  return { first, last: first + lines.split("\n").length - 1 };
}

function encloses(excerpt: Span | null, side: Span | null): boolean {
  return side === null || (excerpt !== null && excerpt.first <= side.first && excerpt.last >= side.last);
}

/** A caption with context around a change is valid. Every changed line on both sides must be accounted for. */
export function verifiedBlocks(map: ChangeMap, excerpt: Excerpt): number[] {
  const before = locate(map.before, excerpt.before);
  const after = locate(map.after, excerpt.after);
  if ((!before && excerpt.before?.trim()) || (!after && excerpt.after?.trim()) || (!before && !after)) return [];
  return map.blocks.flatMap((block, index) => encloses(before, block.before) && encloses(after, block.after) ? [index] : []);
}

export function anchorKeys(map: ChangeMap, indexes: readonly number[]): string[] {
  return indexes.map((index) => map.blocks[index]!.key);
}

/** A short quote may explain one part of an edit without justifying approval of the rest.
 * Permit indentation stripped for display here only. Never use this to transfer a decision. */
export function relatedBlock(map: ChangeMap, excerpt: Excerpt): number | null {
  const position = (body: string, quote: string | null) => quote && locate(body.replace(/^[ \t]+/gm, ""), quote.replace(/^[ \t]+/gm, ""));
  const before = position(map.before, excerpt.before);
  const after = position(map.after, excerpt.after);
  if (excerpt.before !== null && !before || excerpt.after !== null && !after || !before && !after) return null;
  const overlaps = (a: Span, b: Span | null) => b && a.last >= b.first && a.first <= b.last;
  const matches = map.blocks.flatMap((b, i) => (!before || overlaps(before, b.before)) && (!after || overlaps(after, b.after)) ? [i] : []);
  return matches.length === 1 ? matches[0]! : null;
}

/** Even if an upstream diff has duplicated a path, never choose between two candidate anchors. */
export function retainedBlocks(map: Pick<ChangeMap, "blocks">, keys: readonly string[]): number[] {
  const unique = new Map<string, number | null>();
  map.blocks.forEach(({ key }, index) => unique.set(key, unique.has(key) ? null : index));
  const indexes = new Set<number>();
  for (const key of keys) {
    const i = unique.get(key);
    if (i != null) indexes.add(i);
  }
  return [...indexes].sort((a, b) => a - b);
}
