import type { Excerpt, ItemContent, StoredImage } from "./types";

/** Navigation only. Approval always uses the exact comparison in decisions/ranges. */
export function linesOf(code: string, text: string): { from: number; to: number } | null {
  const bare = (value: string): string[] => value.split(/\r?\n/).map((line) => line.trim());
  const want = bare(code.trim());
  if (!want[0]) return null;
  const file = bare(text);
  let found = -1;
  for (let at = 0; at + want.length <= file.length; at++) {
    if (file[at] !== want[0] || !want.every((line, i) => file[at + i] === line)) continue;
    if (found !== -1) return null;
    found = at;
  }
  return found < 0 ? null : { from: found + 1, to: found + want.length };
}

export type Locations = {
  readonly revision: string;
  readonly available: readonly string[];
  /** In excerpt order. A missing or ambiguous quotation has no jump target. */
  readonly lines: readonly (number | null)[];
};

export async function locateEvidence(
  content: Pick<ItemContent<StoredImage>, "files" | "excerpts" | "tests">,
  revision: string,
  blobs: ReadonlyMap<string, string>,
  read: (blob: string, path: string) => Promise<string | null>,
  allowed?: ReadonlySet<string>,
): Promise<Locations> {
  const named = new Set([...content.files, ...content.tests.map((t) => t.file), ...content.excerpts.map((x) => x.file)]);
  const available = new Set(Array.from(named).filter((path) => blobs.has(path) && (!allowed || allowed.has(path))));
  const quotes = new Map<string, Excerpt[]>();
  for (const excerpt of content.excerpts) {
    if (excerpt.after && available.has(excerpt.file)) {
      const group = quotes.get(excerpt.file) ?? [];
      group.push(excerpt);
      quotes.set(excerpt.file, group);
    }
  }
  // Only the open item's cited blobs, once each. Avoid unbounded fanout on a large generated item.
  const results = new Map<Excerpt, number>();
  for (const [path, examples] of quotes) {
    const source = await read(blobs.get(path)!, path);
    if (source === null) continue;
    for (const example of examples) {
      const match = linesOf(example.after!, source);
      if (match) results.set(example, match.from);
    }
  }
  return { revision, available: [...available], lines: content.excerpts.map((e) => results.get(e) ?? null) };
}
