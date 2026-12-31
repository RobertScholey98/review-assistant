import { posix } from "node:path";
import { digest, type Comparison } from "../decisions/ranges";
import type { Git } from "../git";
import type { Store } from "../store";
import type { ItemId, ItemListing, ReviewId } from "../types";
import { SOURCE, type Link, type Module, type Name } from "./imports";
import { NOTES, Tree, type Note, type Resolved } from "./resolve";
import { properties, type CachedSource } from "./properties";
import { Sources } from "./sources";
import type { ConsumerGroup, Impact, ImpactScan } from "./types";

/** Fixed counts, never a clock: the same review must always give the same answer, since a decision is made against it. */
const MAX_CONSUMERS = 2_000;
const MAX_BASELINES = 48;
const MAX_BARRELS = 6;
const MAX_STEPS = 200;

type Pair = { readonly before: Tree; readonly after: Tree };
type Sides = { readonly before: Resolved; readonly after: Resolved };
/** The names asked of a module, or null for all of it. */
type Wanted = readonly Name[] | null;
type Step = { readonly from: string; readonly specifier: string; readonly wanted: Wanted; readonly via: readonly string[]; readonly reexport: boolean };
type Hit = {
  readonly path: string;
  readonly was: string | undefined;
  readonly now: string | undefined;
  readonly previousPath?: string;
  readonly via: readonly string[];
  readonly reexport: boolean;
  readonly names: ReadonlySet<string>;
};
type Found = { readonly hits: ReadonlyMap<string, Hit>; readonly notes: ReadonlySet<Note> };

const linkKey = (link: Link) => JSON.stringify([link.specifier, link.exported, link.imported]);

/** Whether a module exports a name itself or passes it on. Only a yes is certain. */
async function provides(tree: Tree, path: string | null, name: string, depth = 0): Promise<boolean> {
  const module = path === null || depth > MAX_BARRELS ? null : await tree.module(path);
  if (!module) return false;
  if (module.values.has(name) || module.types.has(name) || module.links.some((l) => l.exported === name)) return true;
  if (name === "default") return false;
  for (const { specifier } of module.links.filter((l) => l.exported === "*")) {
    if (await provides(tree, (await tree.resolve(path!, specifier)).path, name, depth + 1)) return true;
  }
  return false;
}

/** A value import of something that is only a type leaves nothing behind once compiled. */
async function onlyTypes({ before, after }: Pair, sides: Sides, wanted: Wanted): Promise<boolean> {
  if (!wanted?.length || sides.before.path === null || sides.after.path === null) return false;
  const modules = await Promise.all([before.module(sides.before.path), after.module(sides.after.path)]);
  return wanted.every(([name]) => modules.every((m) => m?.types.has(name) && !m.values.has(name)));
}

/** What one file's imports lead to at both revisions, through files that only pass names on. */
async function examine(pair: Pair, file: string): Promise<Found> {
  const { before, after } = pair;
  const hits = new Map<string, Hit>();
  const notes = new Set<Note>();
  const module = await after.module(file);
  if (!module) return { hits, notes: new Set(["unreadable"]) };
  if (module.computed) notes.add("computed");
  const seen = new Set<string>();

  // Breadth first, so a direct import is always found before a longer way to the same file.
  const queue: Step[] = module.uses.filter((u) => !u.type).map((u) => ({ from: file, specifier: u.specifier, wanted: u.names, via: [], reexport: u.reexport }));

  async function visit({ from, specifier, wanted, via, reexport }: Step): Promise<void> {
    const sides: Sides = { before: await before.resolve(from, specifier), after: await after.resolve(from, specifier) };
    for (const side of [sides.before, sides.after]) if (side.note) notes.add(side.note);
    const path = sides.after.path ?? sides.before.path;
    if (path === null) return;
    const key = JSON.stringify([path, wanted]);
    if (seen.has(key)) return;
    if (seen.size >= MAX_STEPS) return void notes.add("limit");
    seen.add(key);
    const was = sides.before.path === null ? undefined : before.blobs.get(sides.before.path);
    const now = sides.after.path === null ? undefined : after.blobs.get(sides.after.path);
    const moved = sides.before.path !== sides.after.path;
    if ((moved || was !== now) && !await onlyTypes(pair, sides, wanted)) {
      const previousPath = moved && sides.before.path !== null && sides.after.path !== null ? sides.before.path : undefined;
      const change = digest([path, was, now ?? null, ...(previousPath ? [previousPath] : [])]);
      const known = hits.get(change);
      // One reason per consumer and file. The most direct import explains it best.
      if (!known) {
        hits.set(change, { path, was, now, previousPath, via, reexport, names: new Set(wanted?.map(([, shown]) => shown)) });
      } else if (via.join() === known.via.join()) {
        hits.set(change, { ...known, reexport: known.reexport && reexport, names: new Set([...known.names, ...(wanted ?? []).map(([, shown]) => shown)]) });
      }
    }
    if (moved || !SOURCE.test(path)) return;
    const modules = await Promise.all([before.module(path), after.module(path)]);
    if (!modules[0] || !modules[1]) return void notes.add("unreadable");
    const links = await follow(path, [modules[0], modules[1]], wanted);
    if (!links.length) return;
    if (via.length >= MAX_BARRELS) return void notes.add("limit");
    for (const [target, names] of links) queue.push({ from: path, specifier: target, wanted: names, via: [...via, path], reexport });
  }

  /** Where a module gets the wanted names from. A link on one side only is a change to the module, already reported. */
  async function follow(path: string, [old, current]: readonly [Module, Module], wanted: Wanted): Promise<(readonly [string, Wanted])[]> {
    const kept = new Set(old.links.map(linkKey));
    const links = current.links.filter((l) => kept.has(linkKey(l)));
    if (wanted === null) return [...new Set(links.map((l) => l.specifier))].map((specifier) => [specifier, null]);
    const next = new Map<string, Name[] | null>();
    const ask = (specifier: string, name: Name | null) => {
      const names = next.get(specifier);
      if (name === null || names === null) next.set(specifier, null);
      else next.set(specifier, [...(names ?? []), name]);
    };
    const stars = links.filter((l) => l.exported === "*");
    for (const [name, shown] of wanted) {
      const named = links.filter((l) => l.exported === name);
      for (const link of named) ask(link.specifier, link.imported === null ? null : [link.imported, shown]);
      const own = [old, current].some((m) => m.values.has(name) || m.types.has(name) || m.links.some((l) => l.exported === name));
      if (own || name === "default") continue;
      const certain: Link[] = [];
      for (const link of stars) {
        const [a, b] = await Promise.all([before.resolve(path, link.specifier), after.resolve(path, link.specifier)]);
        if (await provides(before, a.path, name) || await provides(after, b.path, name)) certain.push(link);
      }
      // When no target visibly has the name, any of them may.
      for (const link of certain.length ? certain : stars) ask(link.specifier, [name, shown]);
    }
    return [...next];
  }

  for (let next = queue.shift(); next; next = queue.shift()) await visit(next);
  return { hits, notes };
}

function reasonFor(hit: Hit, after: Tree): string {
  const names = [...hit.names].sort();
  const target = posix.basename(hit.path);
  const what = names.length
    ? (hit.reexport ? "Re-exports " : "Imports ") + names.slice(0, 5).join(", ") + (names.length > 5 ? " and others" : "")
    : hit.via.length ? "Uses " + target : "Directly imports " + target;
  const via = hit.via.length ? " through " + hit.via.join(" and ") : "";
  if (hit.previousPath) return what + via + ", now from " + hit.path + " instead of " + hit.previousPath;
  return what + via + (hit.now === undefined && !after.blobs.has(hit.path) ? ", but the file was removed" : "");
}

type Reason = { files: Set<string>; items: Map<ItemId, string>; via: readonly string[] };
type Candidate = Pick<Hit, "path" | "previousPath"> & { since: string; reasons: Map<string, Reason> };

/** Compare from each still-approved consumer's own decision, even after the shared file is approved again. */
export async function scanImpacts(db: Store, git: Git, repo: string, review: ReviewId, live: Comparison,
  listings: readonly Pick<ItemListing, "id" | "title" | "approval">[], cached?: CachedSource): Promise<ImpactScan> {
  if (live.git.kind !== "ok" || !live.tipBlobs) return { impacts: [], notes: [] };
  const { tipSha } = live.git;
  const { tipBlobs } = live;
  const approvals = db.decisions.latest(review, "item");
  const acknowledged = db.records.all(review, "impact");
  const notes = new Set<Note>();
  const ready = listings.flatMap((item) => {
    const decided = approvals.get(item.id);
    return item.approval.state === "approved" && decided?.approved && decided.comparison.tipSha !== tipSha ? [{ item, decided }] : [];
  });
  const sources = new Sources(repo);
  const after = new Tree(tipBlobs, sources);
  const baselines = new Map<string, Pair | null>();
  for (const { decided } of ready) {
    const since = decided.comparison.tipSha;
    if (baselines.has(since)) continue;
    if (baselines.size >= MAX_BASELINES) { notes.add("limit"); continue; }
    // One at a time: each answer is a whole tree.
    const blobs = await git.blobs(repo, since).catch(() => null);
    if (!blobs) notes.add("unreadable");
    baselines.set(since, blobs && { before: new Tree(blobs, sources), after });
  }

  const found = new Map<string, Promise<Found>>();
  const consumers = ready.flatMap(({ item, decided }) => {
    const since = decided.comparison.tipSha;
    const pair = baselines.get(since);
    if (!pair) return [];
    return decided.bindings.flatMap(({ path: file }) => {
      const sha = tipBlobs.get(file);
      // A consumer can retain approved ranges across an unrelated edit.
      if (!SOURCE.test(file) || !sha) return [];
      const key = since + "\0" + file;
      if (!found.has(key)) {
        if (found.size >= MAX_CONSUMERS) { notes.add("limit"); return []; }
        found.set(key, examine(pair, file).catch((): Found => ({ hits: new Map(), notes: new Set(["unreadable"]) })));
      }
      return [{ item, decided, since, file, result: found.get(key)! }];
    });
  });

  const candidates = new Map<string, Candidate>();
  for (const { item, decided, since, file, result } of consumers) {
    const { hits, notes: partial } = await result;
    for (const note of partial) notes.add(note);
    for (const [key, hit] of hits) {
      if (decided.bindings.some((b) => b.path === hit.path) || acknowledged.has(key + "/" + item.id)) continue;
      const value = candidates.get(key) ?? { path: hit.path, previousPath: hit.previousPath, since, reasons: new Map<string, Reason>() };
      candidates.set(key, value);
      const reason = reasonFor(hit, after);
      const group = value.reasons.get(reason) ?? { files: new Set<string>(), items: new Map<ItemId, string>(), via: hit.via };
      group.files.add(file);
      group.items.set(item.id, item.title);
      value.reasons.set(reason, group);
    }
  }
  const said:string[] = [...notes].sort().map((note) => NOTES[note]);
  const impacts = [...candidates].map(([key, { path, previousPath, since, reasons }]): Impact => {
    const groups: ConsumerGroup[] = [...reasons].map(([reason, group]) => ({
      reason, files: [...group.files].sort(),
      items: [...group.items].map(([id, title]) => ({ id, title })).sort((a, b) => a.id.localeCompare(b.id)),
      ...(group.via.length ? { via: group.via } : {}),
    })).sort((a, b) => a.reason.localeCompare(b.reason));
    return {
      path, since, current: tipSha, token: digest([key, tipSha, groups]), key, groups, incomplete: said.length > 0,
      ...(previousPath ? { previousPath } : {}), ...(said.length ? { notes: said } : {}),
    };
  }).sort((a, b) => a.path.localeCompare(b.path) || a.key.localeCompare(b.key));
  const consumersByItem=new Map(listings.flatMap(item=>{
    const decision=approvals.get(item.id);
    return item.approval.state==="approved" && decision?.approved ?
      [[item.id,{title:item.title,files:decision.bindings.map(b=>b.path)}] as const]:[];
  }));
  const scopes=new Map([[live.git.mergeBase,live.baseBlobs]]);
  for(const [since,pair] of baselines) if(pair) scopes.set(since,pair.before.blobs);
  const seen=new Set<string>();
  for(const [since,before] of scopes) {
    const css=await properties(sources,before,tipBlobs,since,tipSha,consumersByItem,acknowledged,cached);
    for(const impact of css.impacts) if(!seen.has(impact.key)) {
      seen.add(impact.key);
      impacts.push(impact);
    }
    said.push(...css.notes);
  }
  // Reopening from an impact stores the comparison and each item's revision as what the user read, so its token names both.
  const seenAt = (impact: Impact): string => digest([impact.token, live.git, impact.groups.flatMap((g) => g.items.map(({ id }) => db.item(review, id)?.revision))]);
  return { impacts: impacts.map((impact) => ({ ...impact, token: seenAt(impact) })), notes:[...new Set(said)] };
}

/** The impacts alone. `scanImpacts` also says when an empty answer is an incomplete one. */
export async function possibleImpacts(...args: Parameters<typeof scanImpacts>): Promise<Impact[]> {
  return [...(await scanImpacts(...args)).impacts];
}
