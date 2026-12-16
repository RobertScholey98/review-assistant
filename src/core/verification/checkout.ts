/** What code a checkout holds now: its commit, and a digest of the content of everything that differs from it. Reads only. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import { lstat, readdir, readlink, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Revision } from "./types";

const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 256 * 1024 * 1024;
/** How deep a submodule in a submodule is followed. */
const MAX_DEPTH = 4;

/**
 * Settings of the repo that would let git skip a changed file, or run a program of the repo's choosing, are overridden.
 * Git then compares size, inode and change time, which no tool can set back, and reads the content when in doubt.
 */
const CONFIG = ["core.fsmonitor=false", "core.untrackedCache=false", "core.trustctime=true", "core.checkStat=default", "core.quotepath=off"].flatMap((c) => ["-c", c]);

function git(folder: string, args: readonly string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  // The app may be started from a git hook, or with settings of git's own that point at another repo or hide files.
  for (const name of Object.keys(env)) if (/^GIT_(?!EXEC_PATH$|OPTIONAL_LOCKS$)/i.test(name)) delete env[name];
  return new Promise((done, failed) => {
    execFile("git", [...CONFIG, ...args], { cwd: folder, env, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error === null) done(stdout);
      else failed(new Error(stderr.trim().split(/\r?\n/)[0] || error.message));
    });
  });
}

/** A digest of one path's content, whatever it is. */
async function contentOf(path: string, depth: number): Promise<string> {
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
  if (info === null) return "missing";
  if (info.isSymbolicLink()) return `link ${await readlink(path)}`;
  if (info.isFile()) {
    const hash = createHash("sha256");
    await pipeline(createReadStream(path), hash);
    return `${info.mode & 0o111 ? "executable" : "file"} ${hash.digest("hex")}`;
  }
  // Git names a folder only for a submodule, or for a repo of its own that nothing tracks.
  if (info.isDirectory()) {
    if (depth >= MAX_DEPTH) throw new Error(`${path} nests too many repositories.`);
    const inner = await changesIn(path, depth + 1);
    return `repository ${inner.head} ${inner.digest}`;
  }
  return "special";
}

type Changes = { readonly branch: string; readonly head: string; readonly digest: string; readonly changed: ReadonlySet<string>; readonly tracked: ReadonlySet<string> };

/** The paths in `git status --porcelain=v2 -z`, with the commit and branch its headers give. */
function parseStatus(out: string): { head: string; branch: string; changed: Set<string> } {
  let head = "";
  let branch = "";
  const changed = new Set<string>();
  for (const record of out.split("\0")) {
    if (record.startsWith("# branch.oid ")) head = record.slice(13);
    else if (record.startsWith("# branch.head ")) branch = record.slice(14);
    else if (record.startsWith("? ")) changed.add(record.slice(2).replace(/\/$/, ""));
    else if (record.startsWith("1 ")) changed.add(record.split(" ").slice(8).join(" "));
    else if (record.startsWith("u ")) changed.add(record.split(" ").slice(10).join(" "));
  }
  return { head, branch, changed };
}

async function changesIn(folder: string, depth: number): Promise<Changes> {
  const [status, index] = await Promise.all([
    git(folder, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=none", "--no-renames"]),
    git(folder, ["ls-files", "-v", "-s", "-z"]),
  ]);
  const { head, branch, changed } = parseStatus(status);
  const tracked = new Set<string>();
  const flagged = new Map<string, { blob: string; sparse: boolean }>();
  for (const record of index.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [tag = "", , blob = ""] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    tracked.add(path);
    // `git status` never reports these: a lower-case tag is assume-unchanged, and S is skip-worktree.
    if (tag.toUpperCase() === "S" || tag !== tag.toUpperCase()) flagged.set(path, { blob, sparse: tag.toUpperCase() === "S" });
  }

  const contents = new Map<string, string>();
  for (const path of changed) contents.set(path, await contentOf(join(folder, path), depth));
  const present: string[] = [];
  for (const [path, { sparse }] of flagged) {
    const content = await contentOf(join(folder, path), depth);
    // A sparse checkout leaves these out by design.
    if (content === "missing" && sparse) continue;
    contents.set(path, content);
    if (content === "missing") changed.add(path);
    else present.push(path);
  }
  for (let i = 0; i < present.length; i += 200) {
    const paths = present.slice(i, i + 200);
    const blobs = (await git(folder, ["hash-object", "--", ...paths])).trim().split("\n");
    paths.forEach((path, n) => {
      if (blobs[n] !== flagged.get(path)?.blob) changed.add(path);
    });
  }
  if (depth === 0) {
    // Ignored files that decide what a command does: its settings, and which dependencies are installed.
    const settings = (await readdir(folder)).filter((name) => /^\.env(\.|$)/.test(name));
    for (const path of [...settings, "node_modules/.package-lock.json", "node_modules/.modules.yaml", "node_modules/.yarn-integrity", "node_modules/.yarn-state.yml"]) {
      if (contents.has(path)) continue;
      const file = await stat(join(folder, path)).catch(() => null);
      if (file?.isFile()) contents.set(path, await contentOf(join(folder, path), depth));
    }
  }

  const hash = createHash("sha256");
  for (const path of [...contents.keys()].sort()) hash.update(`${path}\0${contents.get(path)}\0`);
  return { branch, head, digest: hash.digest("hex"), changed, tracked };
}

export type Checkout = { readonly revision: Revision; readonly changed: ReadonlySet<string>; readonly tracked: ReadonlySet<string> };

/** A folder's real path, so two names for one checkout are one, or null when it is gone. */
export function realFolder(folder: string): string | null {
  try {
    return realpathSync.native(folder);
  } catch {
    return null;
  }
}

/** Reads the checkout at `folder`, which must be its top folder. Throws with a reason the user can read. */
export async function readCheckout(folder: string): Promise<Checkout> {
  const real = realFolder(folder);
  if (real === null) throw new Error("The checkout's folder is gone.");
  let top: string | null;
  try {
    top = realFolder((await git(real, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, ""));
  } catch {
    throw new Error("Git can't read the checkout.");
  }
  if (top !== real) throw new Error("The folder isn't the top of a checkout.");
  const { branch, head, digest, changed, tracked } = await changesIn(real, 0);
  return { revision: { folder: real, branch, head, inputs: digest, uncommitted: changed.size }, changed, tracked };
}
