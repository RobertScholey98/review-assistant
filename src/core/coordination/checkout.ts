/**
 * What the coordinator reads of a checkout: which one a folder is, its branch and commit, what is uncommitted, and the
 * commits a writer made. Every call reads only. Unlike `Git`, nothing is cached, since each answer guards a write.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { COMMENT_TRAILER } from "../types";
import type { FileEffect, Versions } from "./types";

/** A file over this is told apart by its size and time, not its content. */
const HASH_MAX_BYTES = 16 * 1024 * 1024;
const NO_BLOB = /^0+$/;

function git(cwd: string, args: readonly string[]): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  return new Promise((done) => {
    execFile(
      "git",
      ["--literal-pathspecs", "-c", "core.quotepath=off", ...args],
      { cwd, timeout: 30_000, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } },
      (error, out, err) => done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out, err: err || (error?.message ?? "") }),
    );
  });
}

async function must(cwd: string, args: readonly string[]): Promise<string> {
  const ran = await git(cwd, args);
  if (ran.code !== 0) throw new Error(ran.err.trim().split("\n")[0] || `git ${args[0]} failed`);
  return ran.out;
}

/** The one name of the checkout a folder is in, so two paths to it never read as two checkouts. Throws outside a checkout. */
export async function checkoutOf(folder: string): Promise<string> {
  return realpathSync.native((await must(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel"])).replace(/\r?\n$/, ""));
}

/** The checkout that has a branch out, or null when none does. */
export async function checkoutWith(repo: string, branch: string): Promise<string | null> {
  const tree = (await must(repo, ["worktree", "list", "--porcelain"])).split(/\r?\n\r?\n/).find((entry) => entry.split(/\r?\n/).includes(`branch refs/heads/${branch}`));
  return tree === undefined ? null : checkoutOf(tree.split(/\r?\n/)[0]!.slice("worktree ".length));
}

/** A version of what is on disk now: a hash of the content, or null when the file is gone. */
async function versionOnDisk(root: string, path: string): Promise<string | null> {
  const file = join(root, path);
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (stat === undefined) return null;
  if (stat.isSymbolicLink()) return `link:${await readlink(file)}`;
  if (stat.isDirectory()) return "folder";
  if (stat.size > HASH_MAX_BYTES) return `${stat.size}:${stat.mtimeMs}`;
  // An empty file isn't opened, because it may be the lock of a review home in this checkout: see HOST_LOCK_FILE.
  return createHash("sha256").update(stat.size > 0 ? await readFile(file) : "").digest("hex");
}

export type CheckoutState = {
  readonly head: string;
  /** Null on a detached head. */
  readonly branch: string | null;
  readonly staged: readonly string[];
  /** Pre-existing untracked paths outside the assignment. Git ends a whole untracked directory with a slash. */
  readonly protectedPaths: readonly string[];
  /** Paths whose contents need version checks. App operations check every file. */
  readonly dirty: Versions;
  /** The merge, rebase, cherry-pick or revert git is in the middle of. */
  readonly unfinished: string | null;
};

const UNFINISHED = { MERGE_HEAD: "a merge", "rebase-merge": "a rebase", "rebase-apply": "a rebase", CHERRY_PICK_HEAD: "a cherry-pick", REVERT_HEAD: "a revert" };

/** A protected directory includes every descendant, never a sibling with a similar name. */
export function protectedPath(paths: ReadonlySet<string>, path: string): boolean {
  if (paths.has(path) || paths.has(path + "/")) return true;
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
    if (paths.has(path.slice(0, i + 1))) return true;
  }
  return false;
}

type WriterScan =
  | { readonly watch: ReadonlySet<string> }
  | { readonly protected: ReadonlySet<string> };

/** Only expand directories that can hide requested or unfinished work, or first appeared during the run. */
async function statusEntries(root: string, writer?: WriterScan): Promise<string[]> {
  const mode = writer ? "normal" : "all";
  const status = await must(root, ["status", "--porcelain=v1", "-z", "--untracked-files=" + mode, "--no-renames"]);
  const entries = status.split("\0").filter(Boolean);
  if (!writer) return entries;
  const parents = new Set<string>();
  if ("watch" in writer) {
    for (const path of writer.watch) {
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) parents.add(path.slice(0, i + 1));
    }
  }
  const folders: string[] = [];
  const visible = entries.filter(entry => {
    if (!entry.startsWith("?? ") || !entry.endsWith("/")) return true;
    const path = entry.slice(3);
    if ("watch" in writer ? !parents.has(path) : protectedPath(writer.protected, path)) return true;
    folders.push(path);
    return false;
  });
  // Literal pathspecs, NUL-delimited output and small batches keep spaces, newlines and long paths safe.
  for (let i = 0; i < folders.length; i += 16) {
    const files = await must(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...folders.slice(i, i + 16)]);
    for (const path of files.split("\0")) if (path) visible.push("?? " + path);
  }
  return visible;
}

/**
 * A writer checks tracked edits, its scope and previous unfinished work. Other untracked files belong to
 * the user. Keep a local record of their paths without opening them. At the end, inspect newly created
 * files individually so a retry can resume a particular file but never claim a directory.
 */
export async function readCheckout(root: string, writer?: WriterScan): Promise<CheckoutState> {
  const names = Object.keys(UNFINISHED) as (keyof typeof UNFINISHED)[];
  const watch = writer && "watch" in writer ? writer.watch : null;
  const [head, branch, entries, paths] = await Promise.all([
    must(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    statusEntries(root, writer),
    must(root, ["rev-parse", "--path-format=absolute", ...names.flatMap((name) => ["--git-path", name])]),
  ]);
  const found = paths.split("\n").findIndex((path) => path !== "" && existsSync(path));
  const staged: string[] = [];
  const protectedPaths: string[] = [];
  const dirty: string[] = [];
  for (const entry of entries) {
    let path = entry.slice(3);
    if (entry.startsWith("?? ")) {
      // A local directory can occupy the exact path of a deleted file in the comparison.
      if (path.endsWith("/") && watch?.has(path.slice(0, -1))) path = path.slice(0, -1);
      if (watch && !watch.has(path)) {
        protectedPaths.push(path);
        continue;
      }
      if (writer && "protected" in writer && protectedPath(writer.protected, path)) continue;
    } else if (entry[0] !== " ") staged.push(path);
    dirty.push(path);
  }
  const versions = new Map<string, string | null>();
  for (let i = 0; i < dirty.length; i += 8) {
    const batch = dirty.slice(i, i + 8);
    const values = await Promise.all(batch.map(path => versionOnDisk(root, path)));
    batch.forEach((path, index) => versions.set(path, values[index]!));
  }
  const name = names[found];
  return {
    head: head.trim(), branch: branch.code === 0 ? branch.out.trim() : null,
    dirty: Object.fromEntries(versions), staged, protectedPaths,
    unfinished: name === undefined ? null : UNFINISHED[name],
  };
}

/** Each file's blob at a commit, or null where the commit doesn't have it. */
export async function versionsAt(root: string, commit: string, files: readonly string[]): Promise<Versions> {
  if (files.length === 0) return {};
  const wanted = new Map<string, string | null>(files.map((file) => [file, null]));
  // The whole tree is read, since a long list of paths would pass the limit of a command line.
  for (const record of (await must(root, ["ls-tree", "-r", "-z", commit])).split("\0")) {
    const tab = record.indexOf("\t");
    const path = record.slice(tab + 1);
    if (tab >= 0 && wanted.has(path)) wanted.set(path, record.slice(0, tab).split(" ")[2] ?? null);
  }
  return Object.fromEntries(wanted);
}

/** The commit a local branch was at when a request was written, as its reflog has it. Null when git can't say. */
export async function headWhen(root: string, branch: string, at: string): Promise<string | null> {
  const ran = await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}@{${at}}`]);
  const sha = ran.out.trim();
  return ran.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

/** The commit a local branch is at now. Null when the checkout's repo has no such branch. */
export async function branchHead(root: string, branch: string): Promise<string | null> {
  const ran = await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  return ran.code === 0 ? ran.out.trim() : null;
}

/** Names a linear attempt window. A merge or rewritten parent cannot
 * authenticate a claim about a change made by this attempt. */
export async function reportCommits(root:string,from:string,to:string) {
  if((await git(root,["merge-base","--is-ancestor",from,to])).code!==0) return [];
  const log=await must(root,["rev-list","--first-parent","--no-merges",from+".."+to]);
  const shas=new Set(log.trim().split("\n"));
  return (await commitsBetween(root,from,to)).filter(c=>shas.has(c.sha) && c.files.length);
}

export type Commit = {
  readonly sha: string;
  readonly author: string;
  readonly subject: string;
  /** Each `Review-Comment` trailer's value. */
  readonly trailers: readonly string[];
  readonly files: readonly Pick<FileEffect, "path" | "change" | "before" | "after">[];
};

/** The commits `to` has that `from` lacks, oldest first, each with its blobs before and after. A merge reads against its first parent. */
export async function commitsBetween(root: string, from: string, to: string): Promise<Commit[]> {
  if (from === to) return [];
  const format = `--format=%x1e%H%x1f%an%x1f%s%x1f%(trailers:key=${COMMENT_TRAILER},valueonly,unfold,separator=%x1d)%x02`;
  const out = await must(root, ["log", "-z", "--reverse", "--topo-order", "--raw", "--no-abbrev", "--no-renames", "--diff-merges=first-parent", format, `${from}..${to}`]);
  return out.split("\x1e").flatMap((record): Commit[] => {
    const end = record.indexOf("\x02");
    const [sha = "", author = "", subject = "", trailers = ""] = record.slice(0, Math.max(end, 0)).split("\x1f");
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return [];
    const raw = record.slice(end + 1).replace(/^[\0\n]+/, "").split("\0");
    const files: Commit["files"][number][] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, , before = "", after = ""] = (raw[i] ?? "").split(" ");
      const path = raw[i + 1];
      if (path === undefined || before === "") continue;
      const [was, now] = [NO_BLOB.test(before) ? null : before, NO_BLOB.test(after) ? null : after];
      files.push({ path, before: was, after: now, change: was === null ? "added" : now === null ? "deleted" : "modified" });
    }
    return [{ sha, author, subject, trailers: trailers.split("\x1d").map((t) => t.trim()).filter((t) => t !== ""), files }];
  });
}
