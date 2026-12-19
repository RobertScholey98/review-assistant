import { execFile } from "node:child_process";

export function checkoutGit(cwd: string, args: string[], stdin?: string, index?: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  for (const key of ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"]) delete env[key];
  if (index) env.GIT_INDEX_FILE = index;
  return new Promise((done, fail) => {
    const child = execFile("git", ["--literal-pathspecs", ...args], {
      cwd, encoding: "utf8", env, timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) fail(new Error(stderr.trim().split("\n")[0] || "Git couldn't verify the edit."));
      else done(stdout.trimEnd());
    });
    child.stdin?.on("error", () => {}); // A refused git command can close the pipe first.
    child.stdin?.end(stdin);
  });
}

/** Install the prepared commit as a fast forward on exactly the reviewed branch. Never force a reset. */
export async function advanceCheckout(folder: string, branch: string, title: string, head: string, sha: string) {
  const ref = "refs/heads/" + branch;
  if (await checkoutGit(folder, ["symbolic-ref", "-q", "HEAD"]) !== ref ||
    await checkoutGit(folder, ["rev-parse", "--verify", ref]) !== head)
    throw new Error("The checkout moved. Reload the file before saving.");
  await checkoutGit(folder, ["read-tree", "-m", "-u", head, sha]);
  try {
    if (await checkoutGit(folder, ["symbolic-ref", "-q", "HEAD"]) !== ref) throw new Error("Branch changed.");
    await checkoutGit(folder, ["update-ref", "-m", title, ref, sha, head]);
  } catch {
    throw new Error("The branch moved before Git could commit. Inspect the staged edit in your checkout before continuing.");
  }
}
