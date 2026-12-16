import type { Excerpt } from "../types";

/**
 * Compare the actual quoted code, preserving whitespace and the order of the
 * examples for a file. The only allowed substitution is a file's own stem.
 * This is editorial information. It never establishes Git coverage.
 */
export function repeatedExamples(files: readonly string[], excerpts: readonly Excerpt[], perFile: number) {
  if (files.length < 2 || excerpts.length < files.length || excerpts.length > files.length * perFile) return null;
  const byPath = new Map(files.map(path => [path, [] as Excerpt[]]));
  if (byPath.size !== files.length) return null;
  for (const example of excerpts) {
    const group = byPath.get(example.file);
    if (!group || group.length === perFile || !example.before || !example.after || example.before === example.after) return null;
    group.push(example);
  }
  let first: string | undefined;
  let named = false;
  for (const [path, group] of byPath) {
    if (!group.length) return null;
    const leaf = path.split("/").at(-1)!;
    const filename = /^([a-zA-Z_$][a-zA-Z0-9_$]*)\.([a-zA-Z0-9]+)$/.exec(leaf);
    if (!filename) return null;
    const stem = filename[1]!;
    const parts = (code: string) => {
      // Splitting avoids mistaking literal source text for a placeholder.
      const pieces = code.split(stem);
      if (pieces.length > 1) named = true;
      return pieces;
    };
    const key = JSON.stringify([filename[2], group.map(x => [parts(x.before!), parts(x.after!)])]);
    if (first === undefined) first = key;
    else if (key !== first) return null;
  }
  return named ? "named" as const : "identical" as const;
}
