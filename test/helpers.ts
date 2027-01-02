import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Build a commit without a checkout or index. Git for Windows also checks
 * fast-import paths against NTFS rules, so write the tree objects directly. */
export function commitFiles(repo: TestRepo, branch: string, parent: string | null, files: Record<string, string | Buffer | null>): void {
  const write = (args: string[], input: string | Buffer) =>
    execFileSync("git", args, { cwd: repo.root, input, encoding: "utf8" }).trim();
  const entries = new Map<string, string>();
  if (parent !== null) {
    for (const row of git(repo.root, "ls-tree", "-r", "-z", parent).split("\0")) {
      if (!row) continue;
      const tab = row.indexOf("\t");
      entries.set(row.slice(tab + 1), row.slice(0, tab));
    }
  }
  for (const [path, content] of Object.entries(files)) {
    if (content === null) entries.delete(path);
    else entries.set(path, "100644 blob " + write(["hash-object", "-w", "--stdin"], content));
  }

  // mktree accepts one directory at a time. NUL separators preserve tabs and newlines.
  function tree(prefix: string): string {
    const children = new Map<string, string>();
    for (const [path, entry] of entries) {
      if (!path.startsWith(prefix)) continue;
      const [name = "", rest] = path.slice(prefix.length).split("/", 2);
      if (children.has(name)) continue;
      children.set(name, rest === undefined ? entry : "040000 tree " + tree(prefix + name + "/"));
    }
    return write(["mktree", "-z"], Array.from(children, ([name, entry]) => entry + "\t" + name + "\0").join(""));
  }

  const commit = git(repo.root, "commit-tree", tree(""), "-m", "fixture", ...(parent === null ? [] : ["-p", parent]));
  git(repo.root, "update-ref", "refs/heads/" + branch, commit);
}

export type TestRepo = {
  readonly root: string;
  write(path: string, text: string, cwd?: string): void;
  commit(message: string, cwd?: string): string;
  sha(ref: string): string;
  /** A second checkout of `branch` in a temp folder, as a T3 worktree would be. */
  worktree(branch: string): string;
  dispose(): void;
};

const temps: string[] = [];

/** A temp folder, with symlinks and Windows short names resolved so it compares equal to what git prints. */
export function tempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

export function disposeTemps(): void {
  for (const dir of temps.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // A file Windows still holds is left for the OS to clear.
    }
  }
}

/** An empty repo on `main` whose commits need no global git identity and never sign. `init` is passed to `git init`, for a repository of another kind. */
export function makeRepo(...init: string[]): TestRepo {
  const root = tempDir("review-repo-");
  git(root, "init", "-q", "-b", "main", ...init);
  return testRepo(root);
}

/** A repository that is already there, set up so that its commits need no global git identity and never sign. */
export function testRepo(root: string): TestRepo {
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "core.autocrlf", "false");
  // Git packs a repository in the background after some commands. That moves a fixture's objects while a test reads them.
  git(root, "config", "maintenance.auto", "false");
  const repo: TestRepo = {
    root,
    write(path, text, cwd = root) {
      const file = join(cwd, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
    commit(message, cwd = root) {
      git(cwd, "add", "-A");
      git(cwd, "commit", "-q", "-m", message);
      return git(cwd, "rev-parse", "HEAD");
    },
    sha: (ref) => git(root, "rev-parse", ref),
    worktree(branch) {
      const dir = join(tempDir("review-worktree-"), "tree");
      git(root, "worktree", "add", "-q", dir, branch);
      return dir;
    },
    dispose() {},
  };
  return repo;
}

/**
 * The repo most tests review: `main` with four files, and `feature` (checked out) that modifies one, adds one, deletes
 * one and renames one. `init` is passed to `git init`.
 */
export function makeReviewedRepo(...init: string[]): TestRepo {
  return reviewedIn(makeRepo(...init));
}

/** Commits what `makeReviewedRepo` holds to a repository on `main`, which may have commits already. */
export function reviewedIn(repo: TestRepo): TestRepo {
  repo.write("src/app.ts", "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
  repo.write("src/old-name.ts", "export function helper() {\n  return 'help';\n}\n// one\n// two\n// three\n");
  repo.write("docs/notes.md", "# Notes\n");
  repo.write("legacy.txt", "going away\n");
  repo.commit("base");
  git(repo.root, "checkout", "-q", "-b", "feature");
  repo.write("src/app.ts", "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n");
  repo.write("src/added.ts", "export const added = true;\n");
  git(repo.root, "rm", "-q", "legacy.txt");
  git(repo.root, "mv", "src/old-name.ts", "src/new-name.ts");
  repo.commit("feature work");
  return repo;
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return (bytes: Buffer): number => {
    let crc = 0xffffffff;
    for (const b of bytes) crc = (table[(crc ^ b) & 0xff] ?? 0) ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
})();

/** A real PNG of one flat colour, small enough to write by hand. */
export function png(width: number, height: number, [r, g, b]: readonly [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(CRC(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).fill(Buffer.from([r, g, b]))]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Waits for `check` to hold, since a thread start and the tracker run off the request that asked for them. */
export async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}
