import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { digest, fileIdentity, type Comparison } from "./ranges";

export type Source = { text: string; revision: string };
type Target = {
  folder: string;
  branch: string;
  path: string;
  live: Comparison;
  review: string;
};

const LIMIT = 1024 * 1024;
const CHECK = "The checkout changed. Keep your draft and reload the file before saving.";
const DIRTY = "This file has local changes. Commit or put them aside before editing it here.";

function git(cwd: string, args: string[], stdin?: string, index?: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  for (const key of ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"]) delete env[key];
  if (index) env.GIT_INDEX_FILE = index;
  return new Promise((done, fail) => {
    const child = execFile("git", ["--literal-pathspecs", ...args], {
      cwd, encoding: "utf8", env, timeout: 15_000, maxBuffer: 4 * LIMIT, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) fail(new Error(stderr.trim().split("\n")[0] || "Git couldn't verify the edit."));
      else done(stdout.trimEnd());
    });
    child.stdin?.on("error", () => {}); // A refused git command can close the pipe first.
    child.stdin?.end(stdin);
  });
}

function reviewFile({ live, path }: Target) {
  const file = live.files.find((f) => f.path === path);
  const blob = live.tipBlobs?.get(path);
  if (live.git.kind !== "ok" || !file || file.binary || !blob || !path ||
    path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
    throw new Error("Only an existing text file in this comparison can be edited.");
  }
  return { head: live.git.tipSha, blob, fingerprint: fileIdentity(file, live) };
}

/** The displayed Git version, index entry and actual bytes must agree. A symlink anywhere in the
 * resolved path, an unmerged stage, an active merge, or an unrecognised encoding is a hard stop. */
async function inspect(target: Target) {
  const { folder, path, branch, review, live } = target;
  const { head, blob, fingerprint } = reviewFile(target);
  const root = await realpath(folder);
  const source = resolve(root, path);
  if (await realpath(source) !== source) throw new Error("A symbolic link can't be edited here.");
  const stat = await lstat(source);
  if (!stat.isFile() || stat.size > LIMIT) throw new Error("Use your editor for files over 1 MB or special files.");
  const [sym, sha, entry, index, bytes, gitDir] = await Promise.all([
    git(folder, ["symbolic-ref", "-q", "HEAD"]),
    git(folder, ["rev-parse", "--verify", "HEAD"]),
    git(folder, ["ls-tree", "-z", head, "--", path]),
    git(folder, ["ls-files", "--stage", "-z", "--", path]),
    readFile(source),
    git(folder, ["rev-parse", "--absolute-git-dir"]),
  ]);
  if (sym !== "refs/heads/" + branch || sha !== head) throw new Error(CHECK);
  const mode = entry.split(" ")[0];
  if ((mode !== "100644" && mode !== "100755") || entry !== mode + " blob " + blob + "\t" + path + "\0") {
    throw new Error("Only a regular tracked file can be edited here.");
  }
  if (index !== mode + " " + blob + " 0\t" + path + "\0") throw new Error(DIRTY);
  for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "index.lock"]) {
    if (await lstat(join(gitDir, marker)).then(() => true, (err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
      return false;
    })) throw new Error("Finish the active Git operation before editing here.");
  }
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes) || text.includes("\0")) throw new Error("Use your editor for this file's encoding.");
  if (await git(folder, ["hash-object", "--stdin"], text) !== blob) throw new Error(DIRTY);
  const revision = digest([review, root, branch, live.git, fingerprint]);
  return { text, revision, mode, head, fingerprint, blob };
}

export async function openSource(target: Target, expected: string): Promise<Source> {
  if (reviewFile(target).fingerprint !== expected) throw new Error(CHECK);
  const { text, revision } = await inspect(target);
  return { text, revision };
}

/** Use an isolated index to build a commit from the exact tip plus one file. No unrelated working
 * or staged file can enter the commit. Git's two-tree update refuses to trample local changes.
 * Moving the named ref is a compare-and-swap. Never reset a checkout we no longer recognise. */
export async function commitSource(target: Target, revision: string, text: string, current: () => Promise<boolean>): Promise<{ sha: string }> {
  const { folder, path, branch, review } = target;
  if (Buffer.byteLength(text) > LIMIT || text.includes("\0") || Buffer.from(text).toString("utf8") !== text)
    throw new Error("Save a UTF-8 text file up to 1 MB.");
  const file = await inspect(target);
  if (file.revision !== revision) throw new Error(CHECK);
  if (text === file.text) throw new Error("There are no changes to commit.");
  const scratch = await mkdtemp(join(tmpdir(), "review-commit-"));
  try {
    const index = join(scratch, "index");
    const write = (args: string[], stdin?: string) => git(folder, args, stdin, index);
    const object = await write(["hash-object", "-w", "--stdin"], text);
    await write(["read-tree", file.head]);
    await write(["update-index", "--cacheinfo", file.mode + "," + object + "," + path]);
    const tree = await write(["write-tree"]);
    const title = "Review edit in " + path.replace(/[\x00-\x1f]/g, " ");
    const sha = await write(["commit-tree", tree, "-p", file.head, "-m", title, "-m", "Review-Edit: " + review]);
    if (!await current() || (await inspect(target)).revision !== revision) throw new Error(CHECK);
    await git(folder, ["read-tree", "-m", "-u", file.head, sha]);
    try {
      if (await git(folder, ["symbolic-ref", "-q", "HEAD"]) !== "refs/heads/" + branch) throw new Error(CHECK);
      await git(folder, ["update-ref", "-m", title, "refs/heads/" + branch, sha, file.head]);
    } catch {
      throw new Error("The branch moved before Git could commit. Inspect the staged edit in your checkout before continuing.");
    }
    return { sha };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
