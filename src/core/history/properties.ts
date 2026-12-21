import { digest } from "../decisions/ranges";
import type { ItemId } from "../types";
import type { Sources } from "./sources";
import type { ImpactScan } from "./types";

type Tree = ReadonlyMap<string, string>;
export type CachedSource = (path: string, blob: string) => string | null;
type Signs = { definitions: Map<string, string[]>; uses: Set<string>; unsupported: boolean };
const style = /\.(css|less|scss|sass|vue|svelte|html|astro|[jt]sx?)$/i;
const cache = new Map<string, Signs>();

async function parse(sources: Sources, path: string, sha: string, cached?: CachedSource) {
  const known = cache.get(sha);
  if (known) return known;
  const raw = cached?.(path, sha) ?? await sources.text(sha).catch(() => null);
  if (raw === null) return null;
  const text = raw.replace(/\/\*[^]*?\*\//g, " ");
  const definitions = new Map<string, string[]>();
  for (const match of text.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
    // Include the selector. Moving a declaration to another rule can matter.
    const start = text.lastIndexOf("{", match.index);
    const selector = text.slice(Math.max(text.lastIndexOf("}", start), text.lastIndexOf("{", start - 1)) + 1, start).trim();
    const values = definitions.get(match[1]!) ?? [];
    values.push(selector + " " + match[2]!.trim());
    definitions.set(match[1]!, values);
  }
  const uses = new Set([...text.matchAll(/\bvar\s*\(\s*(--[\w-]+)/gi)].map((m) => m[1]!));
  const result = { definitions, uses, unsupported: /--[^\s:;,)]*(?:\\|#\{|\$\{)|\b(?:setProperty|registerProperty)\s*\(/.test(text) };
  if (cache.size >= 4000) cache.delete(cache.keys().next().value!);
  cache.set(sha, result);
  return result;
}

const MAX = 2000;
const limit = "Some files were omitted from the custom property search. Inspect dynamic values and generated styles separately.";
const cascade = "Text matches cannot establish the CSS cascade, inherited values or the rendered result. Check the affected controls.";

/** A conservative search on both snapshots. Group a changed definition and
 * all its potential uses under one decision, including uses removed since. */
export async function properties(
  sources: Sources,
  before: Tree,
  after: Tree,
  since: string,
  current: string,
  consumers: Map<ItemId, { title: string; files: string[] }>,
  acknowledged: ReadonlyMap<string, unknown>,
  cached?: CachedSource,
): Promise<ImpactScan> {
  const paths = [...new Set([...before.keys(), ...after.keys()])].filter((path) => style.test(path)).sort();
  const changed = paths.filter((path) => before.get(path) !== after.get(path));
  if (!changed.length) return { impacts: [], notes: [] };
  const notes = new Set<string>();
  const records = new Map<string, [Signs | undefined, Signs | undefined]>();
  const load = async (paths: string[]) => {
    if (paths.length > MAX) notes.add(limit);
    await Promise.all(
      paths.slice(0, MAX).map(async (path) => {
        const values = await Promise.all(
          [before, after].map(async (tree) => {
            const sha = tree.get(path);
            if (!sha) return;
            const result = await parse(sources, path, sha, cached);
            if (!result) notes.add("Some dependency sources were unreadable or too large. Inspect them directly.");
            if (result?.unsupported) notes.add("Dynamic or escaped property names need a manual check.");
            return result ?? undefined;
          }),
        );
        records.set(path, [values[0], values[1]]);
      }),
    );
  };
  await load(changed);
  const definitions = new Map<string, string[]>();
  for (const path of changed.slice(0, MAX)) {
    const [old, now] = records.get(path)!;
    for (const name of new Set([...(old?.definitions.keys() ?? []), ...(now?.definitions.keys() ?? [])])) {
      if (JSON.stringify(old?.definitions.get(name)) === JSON.stringify(now?.definitions.get(name))) continue;
      const files = definitions.get(name) ?? [];
      files.push(path);
      definitions.set(name, files);
    }
  }
  if (!definitions.size) return { impacts: [], notes: [...notes].sort() };
  await load(paths.filter((path) => !records.has(path)));
  const uses = new Map<string, string[]>();
  for (const [path, [old, now]] of records) {
    for (const name of new Set([...(old?.uses ?? []), ...(now?.uses ?? [])])) {
      if (!definitions.has(name)) continue;
      const files = uses.get(name) ?? [];
      files.push(path);
      uses.set(name, files);
    }
  }
  notes.add(cascade);
  const limitations = [...notes].sort();
  const impacts = [...definitions].flatMap(([name, definitions]) => {
    const files = (uses.get(name) ?? []).sort();
    if (!files.length && notes.size === 1) return [];
    const items = [...consumers].flatMap(([id, item]) => (item.files.some((f) => files.includes(f)) ? [{ id, title: item.title }] : []));
    const key = digest(["property", name, [...definitions, ...files].map((p) => [p, before.get(p), after.get(p)]), limitations]);
    if (acknowledged.has(key + "/checked")) return [];
    const groups = [{ reason: "Possible effects of " + name + " from " + definitions.join(", "), files, items }];
    return [
      {
        property: name,
        path: definitions[0]!,
        since,
        current,
        token: digest([key, current, groups]),
        key,
        groups,
        incomplete: true,
        notes: limitations,
      },
    ];
  });
  return { impacts, notes: limitations };
}
