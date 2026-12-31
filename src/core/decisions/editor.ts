import { checkoutGit as git, advanceCheckout } from "./checkout";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { digest, fileIdentity, type Comparison } from "./ranges";

/** `fingerprint` and `comparison` say which content `text` is and which commits it was read at, as the `diff` route does. */
export type Source = { text: string; revision: string; tip?: string; fingerprint: string; comparison: Extract<Comparison["git"], { kind: "ok" }> };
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
  const comparison = target.live.git;
  // reviewFile refuses a comparison git couldn't read, so the second test only tells the compiler so.
  if (reviewFile(target).fingerprint !== expected || comparison.kind !== "ok") throw new Error(CHECK);
  const { text, revision, head, fingerprint } = await inspect(target);
  return { text, revision, tip: head, fingerprint, comparison };
}

/** Use an isolated index to build a commit from the exact tip plus one file. No unrelated working
 * or staged file can enter the commit. Git's two-tree update refuses to trample local changes.
 * Moving the named ref is a compare-and-swap. Never reset a checkout we no longer recognise. */
export async function commitSource(target: Target, revision: string, text: string, current: () => Promise<boolean>, subject?: string, proposed?:(sha:string,parent:string)=>void): Promise<{ sha: string }> {
  const { folder, path, branch, review } = target;
  if (subject !== undefined && (!subject.trim() || subject.length > 72 || /[\x00-\x1f\x7f\u2028\u2029]/.test(subject)))
    throw new Error("Use one line of up to 72 characters for the commit title.");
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
    const title = subject?.trim() ?? "Review edit in " + path.replace(/[\x00-\x1f]/g, " ");
    const sha = await write(["commit-tree", tree, "-p", file.head, "-m", title, "-m", "Review-Edit: " + review]);
    if (!await current() || (await inspect(target)).revision !== revision) throw new Error(CHECK);
    proposed?.(sha,file.head);
    await advanceCheckout(folder, branch, title, file.head, sha);
    return { sha };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
