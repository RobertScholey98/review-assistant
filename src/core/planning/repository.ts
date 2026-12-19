/**
 * The git reads planning makes on a repository nobody has agreed to review yet. Each is an argument array with no shell,
 * and none can write a ref or an index, reach a remote, or start a program the repository names: hooks, the file
 * monitor, external diffs, text conversions, signature checks and clean filters are all off.
 */
import { spawn } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import type { FileChange, FileStatus } from "../types";
import type { Uncommitted } from "./types";

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 256 * 1024 * 1024;
export const UNCOMMITTED_SHOWN = 50;

/** Caps on the file contents read to find imports. Past them the plan says its analysis is partial. */
const TEXT_MAX = 512 * 1024;
const TEXTS_MAX = 6000;
const TOTAL_MAX = 48 * 1024 * 1024;

export const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Settings for one call. They go by the environment, where a name can hold the `=` that would cut a `-c` short. */
type Config = readonly (readonly [key: string, value: string])[];

/** A caller's own GIT_DIR, index or tracing would point these reads at another repository, so only where config is kept. */
const KEPT = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES", "GIT_EXEC_PATH"]);
function gitEnv(config: Config): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") || KEPT.has(key)));
  // A partial clone fetches a missing blob by itself. The first stops that in newer versions of git, the second in all.
  return { ...env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CONFIG_COUNT: String(config.length), ...Object.fromEntries(config.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])) };
}
const SAFE = ["--no-pager", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false"];

type Run = { readonly code: number | null; readonly out: Buffer };

function run(cwd: string, args: readonly string[], { stdin = "", config = [] }: { stdin?: string; config?: Config } = {}): Promise<Run> {
  return new Promise((done) => {
    const child = spawn("git", [...SAFE, ...args], { cwd, env: gitEnv(config), windowsHide: true, stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT_MS });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) child.kill();
      else chunks.push(chunk);
    });
    child.on("error", () => done({ code: null, out: Buffer.alloc(0) }));
    child.on("close", (code) => done({ code: size > MAX_OUTPUT ? null : code, out: Buffer.concat(chunks) }));
    // Git may stop reading early, which closes the pipe while the rest is still being written.
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

const textOf = ({ code, out }: Run): string | null => (code === 0 ? out.toString("utf8") : null);

/** Git ran and couldn't answer, which a plan reports rather than reading as "nothing". */
export class GitReadError extends Error {}
async function must(cwd: string, what: string, args: readonly string[], config: Config = []): Promise<string> {
  const text = textOf(await run(cwd, args, { config }));
  if (text === null) throw new GitReadError(`Git couldn't read ${what}.`);
  return text;
}

const STATUS: Readonly<Record<string, FileStatus>> = { A: "added", C: "added", D: "deleted", M: "modified", T: "modified", R: "renamed" };

/** `--raw --numstat -z`: every raw record, then every count, with a rename's two paths after its record in each. */
export function parseChanges(out: string): FileChange[] {
  const parts = out.split("\0");
  const statuses = new Map<string, FileStatus>();
  const files: FileChange[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const record = parts[i] ?? "";
    if (record === "") continue;
    if (record.startsWith(":")) {
      const letter = record.split(" ")[4]?.[0] ?? "M";
      const moved = letter === "R" || letter === "C";
      const path = parts[i + (moved ? 2 : 1)] ?? "";
      i += moved ? 2 : 1;
      statuses.set(path, STATUS[letter] ?? "modified");
      continue;
    }
    const [added = "", removed = "", ...rest] = record.split("\t");
    const binary = added === "-" || removed === "-";
    let path = rest.join("\t");
    let from: string | null = null;
    if (path === "") {
      from = parts[i + 1] ?? "";
      path = parts[i + 2] ?? "";
      i += 2;
    }
    files.push({ path, added: binary ? 0 : Number(added), removed: binary ? 0 : Number(removed), status: statuses.get(path) ?? "modified", binary, from });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** `status --porcelain=v2 -z`. The path follows a fixed number of fields, and a rename's old path is a record of its own. */
export function parseStatus(out: string): Omit<Uncommitted, "overlapping"> & { readonly all: readonly string[] } {
  const parts = out.split("\0");
  const all: string[] = [];
  const count = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  for (let i = 0; i < parts.length; i += 1) {
    const record = parts[i] ?? "";
    const kind = record[0];
    if (kind === "?") count.untracked += 1;
    if (kind !== "1" && kind !== "2" && kind !== "u") continue;
    const path = record.split(" ").slice(kind === "1" ? 8 : kind === "2" ? 9 : 10).join(" ");
    all.push(path);
    if (kind === "u") count.conflicted += 1;
    else {
      if (record[2] !== ".") count.staged += 1;
      if (record[3] !== ".") count.unstaged += 1;
    }
    if (kind === "2") i += 1;
  }
  return { ...count, clean: all.length + count.untracked === 0, paths: all.slice(0, UNCOMMITTED_SHOWN), all };
}

/**
 * `diff --unified=0`, with `a/` and `b/` before the names: each changed file's edits by its path at the tip, one string of
 * removed and added lines for each. A file whose name git has to quote is left out, as is one with no lines to show.
 */
export function parseEdits(out: string): Map<string, readonly string[]> {
  // Only a header starts a line with either mark, since a line of a file follows its own `+`, `-` or space.
  return new Map(
    `\n${out}`.split("\ndiff --git ").slice(1).flatMap((part) => {
      const [head = "", ...hunks] = part.split("\n@@ ");
      const path = /\n\+\+\+ b\/([^\n]*?)\t?$/.exec(head)?.[1];
      return path === undefined || hunks.length === 0 ? [] : [[path, hunks.map((hunk) => hunk.slice(hunk.indexOf("\n") + 1).replace(/\n$/, ""))] as const];
    }),
  );
}

export type CommitWords = { readonly sha: string; readonly author: string; readonly subject: string; readonly body: string };
export type Tree = ReadonlyMap<string, string>;

/** Whether `path` is `folder` or inside it. */
export function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!/^\.\.(?:[\\/]|$)/.test(rel) && !isAbsolute(rel));
}

export class PlanningGit {
  /** The folder's own checkout, or null in a bare repository. */
  async topLevel(path: string): Promise<string | null> {
    return textOf(await run(path, ["rev-parse", "--path-format=absolute", "--show-toplevel"]))?.trim() || null;
  }

  async currentBranch(path: string): Promise<string | null> {
    return textOf(await run(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() || null;
  }

  /** Local branches by name, or null when refs can't be read. */
  async branches(repo: string): Promise<ReadonlyMap<string, string>> {
    const out = await must(repo, "the local branches", ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads"]);
    return new Map(out.split("\n").flatMap((line) => (line === "" ? [] : [[line.slice(line.indexOf(" ") + 1).replace(/^refs\/heads\//, ""), line.slice(0, line.indexOf(" "))] as const])));
  }

  /** The commit any revision names in this clone, or null. `name` never reaches git as an option. */
  async commit(repo: string, name: string): Promise<string | null> {
    const sha = textOf(await run(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]))?.trim();
    return sha !== undefined && SHA.test(sha) ? sha : null;
  }

  async mergeBase(repo: string, a: string, b: string): Promise<string | null> {
    const found = await run(repo, ["merge-base", a, b]);
    if (found.code === 1) return null;
    const sha = textOf(found)?.trim();
    if (sha === undefined || !SHA.test(sha)) throw new GitReadError("Git couldn't find where the two sides part.");
    return sha;
  }

  async shallow(repo: string): Promise<boolean> {
    return textOf(await run(repo, ["rev-parse", "--is-shallow-repository"]))?.trim() === "true";
  }

  async changes(repo: string, from: string, to: string): Promise<FileChange[]> {
    const out = textOf(await run(repo, ["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", from, to]));
    if (out === null) throw new GitReadError("Git couldn't compare the two sides from this clone alone. If it is a partial clone, fetch the files of both commits and try again.");
    return parseChanges(out);
  }

  /** What each changed file's edits say, as git shows them. Empty when there is more than one read may hold. */
  async edits(repo: string, from: string, to: string): Promise<ReadonlyMap<string, readonly string[]>> {
    const out = textOf(await run(repo, ["diff", "--unified=0", "--inter-hunk-context=0", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", from, to]));
    return out === null ? new Map() : parseEdits(out);
  }

  /** The files at a commit that hold any of `words` whole, or null when git can't say. */
  async holding(repo: string, commit: string, words: readonly string[]): Promise<readonly string[] | null> {
    const found = await run(repo, ["grep", "-l", "-z", "-I", "-w", "-F", "--no-color", "--no-textconv", "--no-recurse-submodules", "--full-name", ...words.flatMap((word) => ["-e", word]), commit, "--", ":/"]);
    if (found.code === 1) return [];
    // Each name follows the commit it was read at.
    return textOf(found)?.split("\0").flatMap((name) => (name === "" ? [] : [name.slice(commit.length + 1)])) ?? null;
  }

  async commitCount(repo: string, from: string, to: string): Promise<number> {
    return Number(await must(repo, "the commits", ["rev-list", "--count", `${from}..${to}`])) || 0;
  }

  /** The newest commits the tip adds, in their authors' words. */
  async commits(repo: string, from: string, to: string, max: number): Promise<CommitWords[]> {
    const out = await must(repo, "the commits", ["log", "-z", `--max-count=${max}`, "--no-show-signature", "--no-merges", "--format=%H%x1f%an%x1f%s%x1f%b", `${from}..${to}`, "--"]);
    return out.split("\0").flatMap((record) => {
      const [sha = "", author = "", subject = "", ...body] = record.split("\x1f");
      return SHA.test(sha) ? [{ sha, author, subject, body: body.join("\x1f").trim() }] : [];
    });
  }

  /** Every ordinary file at a commit and its blob. A symlink or a submodule has no text of its own to read. */
  async tree(repo: string, commit: string): Promise<Tree> {
    const out = await must(repo, "the files", ["ls-tree", "-r", "-z", commit]);
    return new Map(
      out.split("\0").flatMap((record) => {
        const tab = record.indexOf("\t");
        const [mode = "", , blob = ""] = record.slice(0, tab).split(" ");
        return tab > 0 && mode.startsWith("100") ? [[record.slice(tab + 1), blob] as const] : [];
      }),
    );
  }

  /** The text of each blob that is small enough and is text. `partial` is true when a cap or a missing blob left one out. */
  async texts(repo: string, blobs: readonly string[]): Promise<{ readonly texts: ReadonlyMap<string, string>; readonly partial: boolean }> {
    const wanted = [...new Set(blobs)];
    const sizes = textOf(await run(repo, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], { stdin: wanted.map((b) => `${b}\n`).join("") }));
    if (sizes === null) return { texts: new Map(), partial: wanted.length > 0 };
    const chosen: string[] = [];
    let total = 0;
    for (const line of sizes.split("\n")) {
      const [blob = "", type, size] = line.split(" ");
      if (type !== "blob" || Number(size) > TEXT_MAX || chosen.length >= TEXTS_MAX || total + Number(size) > TOTAL_MAX) continue;
      total += Number(size);
      chosen.push(blob);
    }
    const { code, out } = await run(repo, ["cat-file", "--batch"], { stdin: chosen.map((b) => `${b}\n`).join("") });
    const texts = new Map<string, string>();
    if (code === 0) {
      for (let at = 0; at < out.length; ) {
        const end = out.indexOf(10, at);
        if (end < 0) break;
        const [blob = "", type, size] = out.toString("utf8", at, end).split(" ");
        if (type !== "blob") break;
        const body = out.subarray(end + 1, end + 1 + Number(size));
        if (!body.includes(0)) texts.set(blob, body.toString("utf8"));
        at = end + 2 + Number(size);
      }
    }
    return { texts, partial: code !== 0 || chosen.length < wanted.length };
  }

  /** Each remote's fetch URL as git would use it, `insteadOf` applied. They can hold credentials, so none is ever shown. */
  async remotes(repo: string): Promise<readonly { readonly name: string; readonly url: string }[]> {
    const out = textOf(await run(repo, ["remote", "--verbose"])) ?? "";
    return out.split("\n").flatMap((line) => {
      const found = /^(\S+)\t(\S+) \(fetch\)/.exec(line);
      return found === null ? [] : [{ name: found[1] ?? "", url: found[2] ?? "" }];
    });
  }

  async uncommitted(checkout: string, changed: ReadonlySet<string>): Promise<Uncommitted> {
    const off = await this.#filtersOff(checkout);
    const { all, ...rest } = parseStatus(await must(checkout, `the uncommitted work in ${checkout}`, ["status", "--porcelain=v2", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"], off));
    return { ...rest, overlapping: all.filter((path) => changed.has(path)).slice(0, UNCOMMITTED_SHOWN) };
  }

  /**
   * `git status` puts a touched file through its clean filter, which can be a script of the repository's own. Each is
   * turned off but Git LFS's, whose files would otherwise all read as edited.
   */
  async #filtersOff(checkout: string): Promise<Config> {
    const result = await run(checkout, ["config", "-z", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
    // Only an empty exit 1 means no matches. Status is unsafe after a failed or incomplete filter read.
    if (result.code === 1 && result.out.length === 0) return [];
    const out = textOf(result);
    if (!out?.endsWith("\0")) throw new GitReadError("Git couldn't check the file filters. Retry before inspecting uncommitted changes.");
    return out.split("\0").flatMap((entry) => {
      const cut = entry.indexOf("\n");
      const key = cut < 0 ? entry : entry.slice(0, cut);
      if (key === "" || (/^filter\.lfs\./.test(key) && /^(?:git-lfs (?:clean|filter-process)\b[^;&|`$<>]*|true)$/.test(entry.slice(cut + 1)))) return [];
      return [[key, key.endsWith(".required") ? "false" : ""] as const];
    });
  }
}
