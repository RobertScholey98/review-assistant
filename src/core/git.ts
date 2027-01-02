/**
 * Every `git` call the app makes. Each runs with an argument array and no shell, in the repo's main checkout, and reads
 * only: nothing here writes a ref, an index or a working tree. Answers that depend only on commits are cached by those
 * commits, so a review whose branches haven't moved costs one `rev-parse` to show again.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, resolve } from "node:path";
import { COMMENT_TRAILER, REF_PATTERN, type FileChange, type FileObject, type FileStatus, type GitState, type RepoInfo, type TrailedCommit } from "./types";

const TIMEOUT_MS = 30_000;
const MAX_BUFFER = 256 * 1024 * 1024;
const CACHE_MAX = 96;
/** The largest file a snippet is checked against. */
const TEXT_MAX_BYTES = 1024 * 1024;

/** Fast path for a citation when we have already loaded a full diff. Diff rows
 * lose line endings, so verify the candidate against the Git object itself. */
export function exactBlobText(blob: string, candidate: string): string | null {
  if ((blob.length !== 40 && blob.length !== 64) || candidate.includes("\0")) return null;
  const bytes = Buffer.byteLength(candidate);
  if (bytes > TEXT_MAX_BYTES) return null;
  const oid = createHash(blob.length === 64 ? "sha256" : "sha1")
    .update("blob " + bytes + "\0").update(candidate).digest("hex");
  return oid === blob ? candidate : null;
}

type Run = { readonly code: number | null; readonly stdout: string; readonly stderr: string };

function run(cwd: string, args: readonly string[], maxBuffer = MAX_BUFFER): Promise<Run> {
  return new Promise((done) => {
    execFile(
      "git",
      ["-c", "core.quotepath=off", ...args],
      { cwd, timeout: TIMEOUT_MS, maxBuffer, windowsHide: true, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } },
      (error, stdout, stderr) => {
        if (error === null) return done({ code: 0, stdout, stderr });
        const code = typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : null;
        done({ code, stdout: stdout ?? "", stderr: (stderr ?? "") || error.message });
      },
    );
  });
}

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0] ?? "";

/** A repo as the app knows it: its main `.git`, which every worktree shares, and its main checkout. */
export type Repo = { readonly gitDir: string; readonly root: string; readonly name: string };

export type Worktree = { readonly path: string; readonly head: string | null; readonly branch: string | null };

/** A bounded map: the oldest answer goes when a new one would pass the cap. */
class Cache<V> {
  readonly #map = new Map<string, V>();
  get(key: string): V | undefined {
    return this.#map.get(key);
  }
  set(key: string, value: V): V {
    if (this.#map.size >= CACHE_MAX) {
      const oldest = this.#map.keys().next();
      if (!oldest.done) this.#map.delete(oldest.value);
    }
    this.#map.set(key, value);
    return value;
  }
  delete(key: string): void {
    this.#map.delete(key);
  }
}

/** The cached answer, or a new one that is kept only if it arrives: a failure is asked again next time. */
function memo<V>(cache: Cache<Promise<V>>, key: string, make: () => Promise<V>): Promise<V> {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const made = cache.set(key, make());
  made.catch(() => cache.delete(key));
  return made;
}

/**
 * An item's code fingerprint: a hash over the paths it lists and the blob each has at one commit. Two commits give the
 * same fingerprint exactly when none of those files differ between them.
 */
export function fingerprint(files: readonly string[], blobs: ReadonlyMap<string, string>): string {
  const hash = createHash("sha1");
  for (const path of [...new Set(files)].sort()) hash.update(`${path}\0${blobs.get(path) ?? "-"}\n`);
  return hash.digest("hex").slice(0, 20);
}

const STATUS: Readonly<Record<string, FileStatus>> = { A: "added", C: "added", D: "deleted", M: "modified", T: "modified", R: "renamed" };

/** `--numstat -z`: `added\tremoved\tpath\0`, or for a rename `added\tremoved\t\0old\0new\0`. */
function parseNumstat(out: string): Map<string, { added: number; removed: number; binary: boolean; from: string | null }> {
  const parts = out.split("\0");
  const stats = new Map<string, { added: number; removed: number; binary: boolean; from: string | null }>();
  for (let i = 0; i < parts.length; i += 1) {
    const record = parts[i] ?? "";
    if (record === "") continue;
    const [added = "", removed = "", ...rest] = record.split("\t");
    const binary = added === "-" || removed === "-";
    const numbers = { added: binary ? 0 : Number(added), removed: binary ? 0 : Number(removed), binary };
    const path = rest.join("\t");
    if (path !== "") stats.set(path, { ...numbers, from: null });
    else {
      const from = parts[i + 1] ?? "";
      const to = parts[i + 2] ?? "";
      i += 2;
      if (to !== "") stats.set(to, { ...numbers, from });
    }
  }
  return stats;
}

/** --raw -z has a mode pair and a status, followed by one or two unescaped paths. */
function parseRawStatus(out: string) {
  const parts = out.split("\0");
  const statuses = new Map<string, Pick<FileChange, "status" | "oldMode" | "newMode">>();
  for (let i = 0; i < parts.length; i += 1) {
    const code = parts[i] ?? "";
    if (code === "") continue;
    const [old, next, , , state] = code.slice(1).split(" ");
    if (!code.startsWith(":") || !old || !next || !state) throw new Error("Git returned an incomplete file change.");
    const letter = state[0]!;
    const renamed = letter === "R" || letter === "C";
    const path = parts[i + (renamed ? 2 : 1)] ?? "";
    i += renamed ? 2 : 1;
    const special = [old, next].some((mode) => mode !== "000000" && mode !== "100644");
    if (path !== "") statuses.set(path, {
      status: STATUS[letter] ?? "modified",
      ...(special && { oldMode: old === "000000" ? null : old, newMode: next === "000000" ? null : next }),
    });
  }
  return statuses;
}

/**
 * `git log -z --name-only` in the format `trailedCommits` asks for: each commit is `\x1e<sha>\x1f<trailer>\x1f…\x1d`,
 * then `\0\n` and its paths, each ending `\0`. A commit with no trailer has no `\x1f`, and one that changed no file no paths.
 * A message or a path may hold those bytes too, so a record counts only when it starts with a full commit id.
 */
function parseTrailedLog(out: string): TrailedCommit[] {
  const commits: TrailedCommit[] = [];
  for (const record of out.split("\x1e")) {
    const end = record.indexOf("\x1d");
    if (end < 0) continue;
    const [sha = "", ...trailers] = record.slice(0, end).split("\x1f");
    const values = trailers.map((t) => t.trim()).filter((t) => t !== "");
    if (!/^[0-9a-f]{40,64}$/.test(sha) || values.length === 0) continue;
    const files = record.slice(end + 1).replace(/^\0\n?/, "").split("\0").filter((f) => f !== "");
    commits.push({ trailers: values, files });
  }
  return commits;
}

/**
 * How a patch is drawn, named in full so that it never follows the user's Git settings or a driver in the repository's
 * attributes. The user checks a file's changes one by one, and a change is a run of lines as Git divides the file. Two
 * algorithms divide the same two files in different places, so a setting would change what a check was given for.
 */
const DRAWN = ["--diff-algorithm=myers", "--indent-heuristic", "--inter-hunk-context=0", "--src-prefix=a/", "--dst-prefix=b/"];
/** An empty line of context keeps its leading space. Git has a setting for it and no option. */
const BLANKS = ["-c", "diff.suppressBlankEmpty=false"];

export class Git {
  readonly #mergeBases = new Cache<Promise<string | null>>();
  readonly #trailed = new Cache<Promise<readonly TrailedCommit[]>>();
  readonly #changes = new Cache<Promise<readonly FileChange[]>>();
  readonly #trees = new Cache<Promise<{ blobs: ReadonlyMap<string, string>; special: ReadonlySet<string> }>>();
  readonly #ahead = new Cache<Promise<number>>();
  readonly #diffs = new Cache<Promise<string | null>>();
  readonly #texts = new Cache<Promise<string | null>>();
  readonly #comparisonCommits = new Cache<Promise<ReadonlySet<string>>>();
  readonly #messages = new Cache<Promise<string>>();

  /** Only attribute changes across a short, complete, linear history. */
  async linearHistory(repo: string, from: string, to: string): Promise<string[] | undefined> {
    if (![from, to].every(sha => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha))) return;
    const out = await run(repo, ["rev-list", "--parents", "--max-count=17", from + ".." + to, "--"], 8192);
    if (out.code !== 0) return;
    const path: string[] = [];
    let next = to;
    for (const line of out.stdout.trim().split("\n").filter(Boolean)) {
      const [commit, parent, merge] = line.split(" ");
      if (!parent || merge || commit !== next || path.length >= 16) return;
      path.push(commit);
      next = parent;
    }
    if (next === from) return path.reverse();
  }

  /** Match all the writer's citations against one comparison, including commits before the tip. */
  comparisonCommits(repo: string, from: string, to: string): Promise<ReadonlySet<string>> {
    return memo(this.#comparisonCommits, JSON.stringify([repo, from, to]), async () => {
      const out = await run(repo, ["rev-list", `${from}..${to}`, "--"], 4 * 1024 * 1024);
      if (out.code !== 0) throw new Error("Could not read the commits in this comparison.");
      return new Set(out.stdout.split(/\r?\n/).filter(Boolean));
    });
  }

  /** Never resolve a writer's reference as a Git expression or let it read outside this comparison. */
  async reasonSource(repo: string, git: GitState, sha: string) {
    if (git.kind !== "ok") return null;
    try {
      if (!(await this.comparisonCommits(repo, git.mergeBase, git.tipSha)).has(sha)) return null;
      const message = await memo(this.#messages, JSON.stringify([repo, sha]), async () => {
        const out = await run(repo, ["log", "-1", "--no-show-signature", "--no-notes", "--format=%B", sha, "--"], 1024 * 1024);
        if (out.code !== 0) throw new Error("Could not read the commit message.");
        return out.stdout.trim().slice(0, 4097);
      });
      return { sha, message: message.slice(0, 4096), truncated: message.length > 4096 };
    } catch {
      return null;
    }
  }

  /** The repo a folder is in, or null when it isn't in one. A worktree's folder answers with its repo's main checkout. */
  async repoOf(path: string): Promise<Repo | null> {
    const out = await run(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (out.code !== 0) return null;
    const gitDir = resolve(firstLine(out.stdout));
    if (basename(gitDir) === ".git") return { gitDir, root: dirname(gitDir), name: basename(dirname(gitDir)) };
    // A bare repo with its worktrees beside it, such as project/.bare: git reads from the bare folder itself, and the
    // project goes by the folder that holds it, or by the bare folder's own name without its .git.
    const own = basename(gitDir);
    return { gitDir, root: gitDir, name: own.startsWith(".") ? basename(dirname(gitDir)) : own.replace(/.git$/, "") };
  }

  /** The commit a branch, tag or commit names now, or null when the repo has none by that name. */
  async resolve(repo: string, ref: string): Promise<string | null> {
    if (!REF_PATTERN.test(ref)) return null;
    const out = await run(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    const sha = firstLine(out.stdout);
    return out.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  }

  /**
   * Where two commits part, or null when they share no history, which is `git merge-base` exiting 1. Any other failure
   * throws, and is asked again next time rather than remembered as no history.
   */
  mergeBase(repo: string, a: string, b: string): Promise<string | null> {
    const key = `${repo}\0${a}\0${b}`;
    return memo(this.#mergeBases, key, async () => {
      const out = await run(repo, ["merge-base", a, b]);
      if (out.code === 0 && firstLine(out.stdout) !== "") return firstLine(out.stdout);
      if (out.code === 1) return null;
      throw new Error(firstLine(out.stderr) || "git merge-base failed");
    });
  }

  /** What a review's two refs resolve to now, and where they part. */
  async state(repo: string, base: string, tip: string): Promise<GitState> {
    // One call resolves both when both exist, which is nearly always.
    let baseSha: string | null = null;
    let tipSha: string | null = null;
    if (REF_PATTERN.test(base) && REF_PATTERN.test(tip)) {
      const both = await run(repo, ["rev-parse", `${base}^{commit}`, `${tip}^{commit}`]);
      const lines = both.stdout.trim().split(/\r?\n/);
      if (both.code === 0 && lines.length === 2) [baseSha = null, tipSha = null] = lines;
      else if (/not a git repository|ENOENT|cannot find the path|No such file/i.test(both.stderr)) {
        return { kind: "unavailable", reason: `Git can't read the repository at ${repo}.` };
      }
    }
    baseSha ??= await this.resolve(repo, base);
    tipSha ??= await this.resolve(repo, tip);
    if (baseSha === null || tipSha === null) {
      const missing = [baseSha === null ? base : null, tipSha === null ? tip : null].filter((r) => r !== null);
      const inRepo = (await run(repo, ["rev-parse", "--git-dir"])).code === 0;
      return {
        kind: "unavailable",
        reason: inRepo ? `The repository has no ${missing.map((r) => `"${r}"`).join(" or ")}.` : `Git can't read the repository at ${repo}.`,
      };
    }
    let mergeBase: string | null;
    try {
      mergeBase = await this.mergeBase(repo, baseSha, tipSha);
    } catch {
      return { kind: "unavailable", reason: `Git couldn't compare "${base}" and "${tip}".` };
    }
    if (mergeBase === null) return { kind: "unavailable", reason: `"${base}" and "${tip}" share no history.` };
    return { kind: "ok", baseSha, tipSha, mergeBase };
  }

  /** Every file that differs between two commits, by path, with renames followed. */
  changes(repo: string, from: string, to: string): Promise<readonly FileChange[]> {
    const key = `${repo}\0${from}\0${to}`;
    return memo(this.#changes, key, async () => {
      const [numstat, nameStatus] = await Promise.all([
        run(repo, ["diff", "--numstat", "-z", ...DRAWN, "-M", from, to]),
        run(repo, ["diff", "--raw", "-z", "-M", from, to, "--"]),
      ]);
      if (numstat.code !== 0 || nameStatus.code !== 0) throw new Error(firstLine(numstat.stderr || nameStatus.stderr) || "git diff failed");
      const statuses = parseRawStatus(nameStatus.stdout);
      return [...parseNumstat(numstat.stdout)]
        .map(([path, s]): FileChange => {
          const details = statuses.get(path);
          if (!details) throw new Error("Git omitted the file type for a change. Please refresh the comparison.");
          return { path, added: s.added, removed: s.removed, ...details, binary: s.binary, from: s.from };
        })
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    });
  }

  /**
   * Every commit `to` has that `from` lacks and that carries a `Review-Comment` trailer, newest first, with each
   * trailer's value and the paths the commit changed. Git finds the trailers, so the words only count in the message's
   * last paragraph. The grep only spares git the files of commits that never name the key. A rename gives both its
   * paths, since an item may list either. A `git log` that fails gives none, and that answer is kept for those commits
   * like any other, so a read that timed out isn't waited on again for each item.
   */
  trailedCommits(repo: string, from: string, to: string): Promise<readonly TrailedCommit[]> {
    const key = `${repo}\0${from}\0${to}`;
    return memo(this.#trailed, key, async () => {
      const format = `--format=%x1e%H%x1f%(trailers:key=${COMMENT_TRAILER},valueonly,unfold,separator=%x1f)%x1d`;
      const out = await run(repo, ["log", "-z", "--name-only", "--no-renames", "--regexp-ignore-case", `--grep=${COMMENT_TRAILER}`, format, `${from}..${to}`, "--"]);
      return out.code === 0 ? parseTrailedLog(out.stdout) : [];
    });
  }

  /** One file's unified diff between two commits, or null when it is binary or only renamed. It is drawn as `DRAWN` says. */
  diff(repo: string, from: string, to: string, path: string, renamedFrom: string | null, full = false): Promise<string | null> {
    const key = `${repo}\0${from}\0${to}\0${full}\0${path}`;
    return memo(this.#diffs, key, async () => {
      const out = await run(repo, [...BLANKS, "--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", ...DRAWN, "-M", `--unified=${full ? MAX_BUFFER : 3}`, from, to, "--", ...(renamedFrom === null ? [] : [renamedFrom]), path]);
      if (out.code !== 0) throw new Error(firstLine(out.stderr) || "git diff failed");
      return /^@@ /m.test(out.stdout) ? out.stdout : null;
    });
  }

  /** Prime a group of ordinary text comparisons. Fall back to the individual reader for
   * quoted paths, renames, mode changes, large responses and anything Git can't confirm.
   * A line of source always has a context/add/delete prefix, even if it looks like a header. */
  async diffBatch(
    repo: string, from: string, to: string, files: readonly FileChange[],
    before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>,
  ): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    const paths = files.filter(f => !f.from && !f.binary && f.oldMode === undefined && f.newMode === undefined
      && !/[\x00-\x1f\x7f"\\]/.test(f.path)).map(f => f.path);
    if (paths.length < 2) return texts;
    const out = await run(repo, [...BLANKS, "--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", ...DRAWN,
      "--no-renames", "--full-index", "--unified=" + MAX_BUFFER,
      from, to, "--", ...paths], 8 * 1024 * 1024);
    if (out.code !== 0) return texts;
    const headers = new Map(paths.map(p => ["diff --git a/" + p + " b/" + p, p]));
    const same = (raw: string, oid: string | undefined) => oid === undefined ? /^0+$/.test(raw) : raw === oid;
    for (const patch of out.stdout.split(/(?<=\n)(?=diff --git )/)) {
      const header = patch.slice(0, patch.indexOf("\n"));
      const path = headers.get(header);
      if (path === undefined) continue;
      const index = /\nindex ([a-f0-9]+)\.\.([a-f0-9]+)(?: \d+)?\n/.exec(patch);
      if (!index || !same(index[1]!, before.get(path)) || !same(index[2]!, after.get(path))) continue;
      if (patch.includes("\n@@ ")) texts.set(path, patch);
    }
    return texts;
  }

  /** Inspect a committed file without materialising a binary, following a symlink or reading the checkout. */
  async fileObject(repo: string, commit: string, path: string): Promise<FileObject | null> {
    const out = await run(repo, ["--literal-pathspecs", "ls-tree", "-z", "--long", commit, "--", path]);
    if (out.code !== 0) throw new Error(firstLine(out.stderr) || "git ls-tree failed");
    const row = /^([0-7]+) (blob|tree|commit) ([0-9a-f]+) +(-|\d+)\t([\s\S]*)\0$/.exec(out.stdout);
    if (!out.stdout || row?.[2] === "tree") return null;
    if (!row || row[5] !== path) throw new Error("Couldn't verify the committed file.");
    return { mode: row[1]!, oid: row[3]!, bytes: row[4] === "-" ? null : Number(row[4]) };
  }

  /** Every file at a commit and its blob, which is what a fingerprint is made from. */
  async blobs(repo: string, commit: string): Promise<ReadonlyMap<string, string>> {
    return (await this.tree(repo, commit)).blobs;
  }

  /** Preserve links and submodules for coverage, but never treat their values as source files. */
  tree(repo: string, commit: string) {
    const key = `${repo}\0${commit}`;
    return memo(this.#trees, key, async () => {
      const out = await run(repo, ["ls-tree", "-r", "-z", commit]);
      if (out.code !== 0) throw new Error(firstLine(out.stderr) || "git ls-tree failed");
      const blobs = new Map<string, string>();
      const special = new Set<string>();
      for (const record of out.stdout.split("\0")) {
        const tab = record.indexOf("\t");
        if (tab < 0) continue;
        const [mode, , sha] = record.slice(0, tab).split(" ");
        if (sha === undefined) continue;
        const path = record.slice(tab + 1);
        blobs.set(path, sha);
        if (mode !== "100644" && mode !== "100755") special.add(path);
      }
      return { blobs, special };
    });
  }

  /**
   * A blob's content as text, which is how a dive's snippet is checked against its file. Null for a blob over 1 MB, for
   * one that holds a NUL character and so is not text, and for one git can't print. An answer is cached by the blob's
   * id, and a failure is asked again.
   */
  async text(repo: string, blob: string): Promise<string | null> {
    // The id goes on a command line, so anything that isn't an object id is refused here.
    if (!/^[0-9a-f]{40,64}$/.test(blob)) return null;
    const read = memo(this.#texts, `${repo}\0${blob}`, async () => {
      const out = await run(repo, ["cat-file", "blob", blob]);
      if (out.code !== 0) throw new Error(firstLine(out.stderr) || "git cat-file failed");
      return Buffer.byteLength(out.stdout) > TEXT_MAX_BYTES || out.stdout.includes("\0") ? null : out.stdout;
    });
    return read.catch(() => null);
  }

  /** Every local branch and the commit it is at. Never cached: a branch moves with each commit. */
  async heads(repo: string): Promise<ReadonlyMap<string, string>> {
    const out = await run(repo, ["for-each-ref", "--format=%(objectname) %(refname:short)", "refs/heads"]);
    const map = new Map<string, string>();
    if (out.code !== 0) return map;
    for (const line of out.stdout.split(/\r?\n/)) {
      const space = line.indexOf(" ");
      if (space > 0) map.set(line.slice(space + 1), line.slice(0, space));
    }
    return map;
  }

  /**
   * The commit a local branch was made at: the oldest entry of its reflog. Where git keeps no reflog for the branch, as a
   * bare repo may not, it is the commit the branch is at now. Null when git has no such branch.
   */
  async branchStart(repo: string, branch: string): Promise<string | null> {
    const log = await run(repo, ["reflog", "show", "--format=%H", `refs/heads/${branch}`]);
    const oldest = log.code === 0 ? log.stdout.trim().split(/\r?\n/).at(-1) : undefined;
    return oldest || ((await this.heads(repo)).get(branch) ?? null);
  }

  /** How many commits `branch` has that `tip` lacks. */
  ahead(repo: string, tip: string, branch: string): Promise<number> {
    const key = `${repo}\0${tip}\0${branch}`;
    return memo(this.#ahead, key, async () => {
      const out = await run(repo, ["rev-list", "--count", `${tip}..${branch}`]);
      if (out.code !== 0) throw new Error(firstLine(out.stderr) || "git rev-list failed");
      return Number(firstLine(out.stdout)) || 0;
    });
  }

  async worktrees(repo: string): Promise<readonly Worktree[]> {
    const out = await run(repo, ["worktree", "list", "--porcelain"]);
    if (out.code !== 0) return [];
    const trees: Worktree[] = [];
    for (const block of out.stdout.split(/\r?\n\r?\n/)) {
      const lines = block.split(/\r?\n/);
      const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
      if (path === undefined) continue;
      const branch = lines.find((l) => l.startsWith("branch refs/heads/"))?.slice(18) ?? null;
      trees.push({ path: resolve(path), head: lines.find((l) => l.startsWith("HEAD "))?.slice(5) ?? null, branch });
    }
    return trees;
  }

  /** The checkout that has `branch` out, or null when none does, or when the name isn't a local branch. */
  async checkoutOf(repo: string, branch: string): Promise<string | null> {
    return (await this.worktrees(repo)).find((w) => w.branch === branch)?.path ?? null;
  }

  /** What the New review dialog shows for a folder, or null when it isn't in a repo. */
  async info(path: string): Promise<RepoInfo | null> {
    const repo = await this.repoOf(path);
    if (repo === null) return null;
    const [refs, head] = await Promise.all([
      run(repo.root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"]),
      run(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    ]);
    const branches = refs.code === 0 ? refs.stdout.split(/\r?\n/).filter((b) => b !== "") : [];
    return {
      root: repo.root,
      name: repo.name,
      branches,
      current: head.code === 0 && firstLine(head.stdout) !== "" ? firstLine(head.stdout) : null,
      defaultBase: branches.includes("main") ? "main" : branches.includes("master") ? "master" : null,
    };
  }
}
