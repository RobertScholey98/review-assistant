/**
 * Undoing a commit that isn't the latest. Nothing is merged: the inverse is offered only when no later commit touched
 * the same files, so every one of them goes back to exactly the version before the fix, and when the import graph shows
 * that the later work and the undone files can't reach each other. Anything that can't be shown is refused.
 */
import { checkoutGit } from "../decisions/checkout";
import { commitsBetween } from "../coordination/checkout";
import type { Git } from "../git";
import { SOURCE } from "./imports";
import { NOTES, Tree, type Note } from "./resolve";
import { Sources } from "./sources";

const MAX_LATER = 500;
const MAX_MODULES = 2_000;
const FOLLOW_UP = " Request a follow-up fix to keep the later work intact.";
const PROSE = /(?:\.(?:md|markdown|rst|adoc)|(?:^|\/)(?:LICENSE|NOTICE|AUTHORS))$/i;
/** These steer a build or declare names for every file, without a single import saying so. */
const AMBIENT = /(?:\.d\.[cm]?ts|\.config\.[cm]?[jt]s|(?:^|\/)\.[^/]*)$/;
const REGULAR = new Set(["000000", "100644", "100755"]);
const short = (sha: string) => sha.slice(0, 9);

type Entry = { readonly path: string; readonly mode: string; readonly blob: string; readonly fromMode: string; readonly fromBlob: string };
export type Later = readonly { readonly sha: string; readonly subject: string }[];

/** Each path that differs between two commits, with no renames, so both names of one are listed. */
async function entries(repo: string, from: string, to: string): Promise<Entry[]> {
  const parts = (await checkoutGit(repo, ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", from, to])).split("\0");
  const out: Entry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [fromMode = "", mode = "", fromBlob = "", blob = ""] = parts[i]!.replace(/^:/, "").split(" ");
    out.push({ path: parts[i + 1]!, mode, blob, fromMode, fromBlob });
  }
  return out;
}

type Reach = { readonly kind: "apart" } | { readonly kind: "reaches"; readonly from: string; readonly to: string } | { readonly kind: "unsure"; readonly why: string; readonly at: string };

/** Whether any start file leads to a target through imports of any kind, types included. */
async function reach(tree: Tree, starts: ReadonlySet<string>, targets: ReadonlySet<string>): Promise<Reach> {
  let unsure: { why: string; at: string } | null = null;
  const doubt = (note: Note, at: string) => { unsure ??= { why: NOTES[note], at }; };
  const seen = new Map<string, string>();
  for (const path of starts) if (tree.blobs.has(path) && SOURCE.test(path)) seen.set(path, path);
  const queue = [...seen.keys()];
  // Wide steps let each level of the graph be read in one go.
  while (queue.length) {
    const level = queue.splice(0);
    const read = await Promise.all(level.map(async (path) => {
      const module = await tree.module(path);
      const to = module ? await Promise.all([...new Set(module.uses.map((u) => u.specifier))].map((s) => tree.resolve(path, s))) : [];
      return { path, module, to };
    }));
    for (const { path, module, to } of read) {
      if (!module) { doubt("unreadable", path); continue; }
      if (module.computed) doubt("computed", path);
      for (const { path: next, note } of to) {
        if (note) doubt(note, path);
        if (next === null || seen.has(next)) continue;
        if (targets.has(next)) return { kind: "reaches", from: seen.get(path)!, to: next };
        if (!SOURCE.test(next)) continue;
        if (seen.size >= MAX_MODULES) { doubt("limit", path); continue; }
        seen.set(next, seen.get(path)!);
        queue.push(next);
      }
    }
  }
  return unsure ? { kind: "unsure", ...(unsure as { why: string; at: string }) } : { kind: "apart" };
}

/** Why an earlier commit can't be undone under the later ones, or the later commits its inverse would keep. */
export async function undoUnder(git: Git, repo: string, commit: string, parent: string, head: string): Promise<{ reason: string } | { later: Later }> {
  if (await checkoutGit(repo, ["rev-list", "--merges", "-n", "1", commit + ".." + head]))
    return { reason: "A later merge may depend on this change." + FOLLOW_UP };
  const later = (await commitsBetween(repo, commit, head)).reverse();
  if (later.length > MAX_LATER) return { reason: "Too many later commits may depend on this change." + FOLLOW_UP };
  const [undone, since] = await Promise.all([entries(repo, commit, parent), entries(repo, commit, head)]);
  if (undone.some((e) => !REGULAR.has(e.mode) || !REGULAR.has(e.fromMode)))
    return { reason: "This change includes a link or a submodule. Revert it manually to keep the later work intact." };
  const mine = new Set(undone.map((e) => e.path));
  for (const { sha, subject, files } of later) {
    const shared = files.find((f) => mine.has(f.path));
    if (shared) return { reason: shared.path + " changed again in " + short(sha) + " (" + subject + "), which may depend on this change." + FOLLOW_UP };
  }
  const theirs = new Set(since.map((e) => e.path));
  if (since.some((e) => mine.has(e.path))) return { reason: "Later commits may depend on this change." + FOLLOW_UP };
  // A case-insensitive disk holds one of two names that differ by case, and a file can't share its name with a folder.
  const blobs = await git.blobs(repo, head);
  const restored = undone.filter((e) => e.mode !== "000000" && e.fromMode === "000000").map((e) => e.path.toLowerCase());
  if (restored.length) {
    const taken = new Set<string>();
    const folders = new Set<string>();
    for (const path of blobs.keys()) {
      if (mine.has(path)) continue;
      const name = path.toLowerCase();
      taken.add(name);
      for (let at = name.lastIndexOf("/"); at > 0; at = name.lastIndexOf("/", at - 1)) folders.add(name.slice(0, at));
    }
    const clash = restored.some((name) => taken.has(name) || folders.has(name) || name.split("/").some((_, i, parts) => i > 0 && taken.has(parts.slice(0, i).join("/"))));
    if (clash) return { reason: "A file this change removed now shares its name with a later one." + FOLLOW_UP };
  }
  const kept = { later: later.map(({ sha, subject }) => ({ sha, subject })) };

  const prose = [...mine].every((p) => PROSE.test(p)) || [...theirs].every((p) => PROSE.test(p));
  const opaque = prose ? undefined : [...mine, ...theirs].find((p) => !PROSE.test(p) && (!SOURCE.test(p) || AMBIENT.test(p)));
  if (opaque) return { reason: "Can’t tell whether the later work depends on this change, because " + opaque + " isn’t linked to other files by imports." + FOLLOW_UP };
  const result = new Map(blobs);
  for (const e of undone) if (e.mode === "000000") result.delete(e.path); else result.set(e.path, e.blob);
  const sources = new Sources(repo);
  let unsure: Extract<Reach, { kind: "unsure" }> | undefined;
  // The undone version can import what the current one doesn't, so both the tree now and the tree after count.
  for (const tree of [new Tree(blobs, sources), new Tree(result, sources)]) {
    for (const [starts, targets] of [[theirs, mine], [mine, theirs]] as const) {
      const answer = await reach(tree, starts, targets);
      if (answer.kind === "reaches") {
        const { from, to } = answer;
        return { reason: (starts === theirs ? from + " changed later and may depend on " + to + "." : from + " may depend on " + to + ", which changed later.") + FOLLOW_UP };
      }
      if (answer.kind === "unsure") unsure ??= answer;
    }
  }
  if (unsure && !prose) return { reason: "Can’t tell whether the later work depends on this change. " + unsure.why + " Check " + unsure.at + "." + FOLLOW_UP };
  return kept;
}

/** The tree of `head` with each file of one earlier commit as it was before it. Builds in an index of its own. */
export async function treeWithout(repo: string, commit: string, parent: string, head: string, index: string): Promise<string> {
  const undone = await entries(repo, commit, parent);
  await checkoutGit(repo, ["read-tree", head], undefined, index);
  const removed = "0".repeat(head.length);
  const lines = undone.map((e) => (e.mode === "000000" ? "0 " + removed : e.mode + " " + e.blob) + "\t" + e.path + "\0").join("");
  await checkoutGit(repo, ["update-index", "-z", "--index-info"], lines, index);
  const tree = await checkoutGit(repo, ["write-tree"], undefined, index);
  // Read back what was built. Only the inverse of that one commit may differ from the branch.
  const same = (list: readonly Entry[]) => JSON.stringify(list.map((e) => [e.path, e.fromMode, e.fromBlob, e.mode, e.blob]).sort());
  if (same(await entries(repo, head, tree)) !== same(undone)) throw new Error("The inverse would touch other work. Request a follow-up fix instead.");
  return tree;
}
