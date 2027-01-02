import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fingerprint, Git } from "../src/core/git";
import { disposeTemps, git as run, makeRepo, makeReviewedRepo, png, tempDir, type TestRepo } from "./helpers";

let repo: TestRepo;
const git = new Git();

beforeAll(() => {
  repo = makeReviewedRepo();
});
afterAll(disposeTemps);

describe("Git", () => {
  it("finds a folder's repo, from its main checkout or a worktree, and none outside one", async () => {
    const found = await git.repoOf(`${repo.root}/src`);
    expect(found?.root.toLowerCase()).toBe(repo.root.toLowerCase());
    expect(found?.name).toBe(repo.root.split(/[\\/]/).pop());
    run(repo.root, "branch", "side", "main");
    const tree = repo.worktree("side");
    expect((await git.repoOf(tree))?.gitDir.toLowerCase()).toBe(found?.gitDir.toLowerCase());
    expect(await git.repoOf(tempDir("review-plain-"))).toBeNull();
  });

  it("resolves both refs and where they part", async () => {
    const state = await git.state(repo.root, "main", "feature");
    expect(state).toEqual({ kind: "ok", baseSha: repo.sha("main"), tipSha: repo.sha("feature"), mergeBase: repo.sha("main") });
  });

  it("says which ref is missing, and refuses a name that isn't a ref", async () => {
    const state = await git.state(repo.root, "main", "no-such-branch");
    expect(state).toEqual({ kind: "unavailable", reason: 'The repository has no "no-such-branch".' });
    expect(await git.resolve(repo.root, "--upload-pack=x")).toBeNull();
    expect(await git.resolve(repo.root, "main")).toBe(repo.sha("main"));
  });

  it("says git can't read a folder that isn't a repo", async () => {
    const state = await git.state(tempDir("review-plain-"), "main", "feature");
    expect(state.kind).toBe("unavailable");
    expect(state.kind === "unavailable" && state.reason).toMatch(/Git can't read the repository/);
  });

  it("lists what changed with line counts, statuses and renames", async () => {
    const changes = await git.changes(repo.root, repo.sha("main"), repo.sha("feature"));
    expect(changes).toEqual([
      { path: "legacy.txt", added: 0, removed: 1, status: "deleted", binary: false, from: null },
      { path: "src/added.ts", added: 1, removed: 0, status: "added", binary: false, from: null },
      { path: "src/app.ts", added: 2, removed: 1, status: "modified", binary: false, from: null },
      { path: "src/new-name.ts", added: 0, removed: 0, status: "renamed", binary: false, from: "src/old-name.ts" },
    ]);
  });

  it("marks a binary file and gives it no text diff", async () => {
    const before = repo.sha("feature");
    repo.write("docs/shot.png", "");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${repo.root}/docs/shot.png`, png(4, 4, [200, 30, 30]));
    const after = repo.commit("a picture");
    const changes = await git.changes(repo.root, before, after);
    expect(changes).toEqual([{ path: "docs/shot.png", added: 0, removed: 0, status: "added", binary: true, from: null }]);
    expect(await git.diff(repo.root, before, after, "docs/shot.png", null)).toBeNull();
    run(repo.root, "reset", "-q", "--hard", before);
  });

  it("keeps full file context separate from compact diffs and takes filenames literally", async () => {
    const repo = makeRepo();
    const name = "item[1].ts";
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    repo.write(name, lines.join("\n"));
    repo.write("item1.ts", "other");
    const from = repo.commit("Before");
    lines[50] = "changed";
    repo.write(name, lines.join("\n"));
    repo.write("item1.ts", "unrelated");
    const to = repo.commit("After");
    const compact = await git.diff(repo.root, from, to, name, null);
    const full = await git.diff(repo.root, from, to, name, null, true);
    expect(compact).not.toContain("line 99");
    expect(full).toContain("line 0\n");
    expect(full).toContain("line 99");
    expect(full).not.toContain("unrelated");
    expect(await git.diff(repo.root, from, to, name, null)).toBe(compact);
  });

  it("gives one file's unified diff, and null for a pure rename", async () => {
    const [from, to] = [repo.sha("main"), repo.sha("feature")];
    const diff = await git.diff(repo.root, from, to, "src/app.ts", null);
    expect(diff).toContain("@@ -1,3 +1,4 @@");
    expect(diff).toContain("-export const b = 2;");
    expect(diff).toContain("+export const b = 20;");
    expect(await git.diff(repo.root, from, to, "src/new-name.ts", "src/old-name.ts")).toBeNull();
  });

  it("draws a file's patch the same way whatever the user's Git settings say, one file at a time and in a batch", async () => {
    const own = makeRepo();
    const before = "A\nB\nB\nC\n\nD\nE\n";
    own.write("order.txt", before);
    own.write("other.txt", before);
    own.commit("before");
    own.write("order.txt", "B\nB\nA\nC\n\nD\nF\n");
    own.write("other.txt", "B\nB\nA\nC\n\nD\nF\n");
    own.commit("after");
    const [from, to] = [own.sha("main~1"), own.sha("main")];
    const drawn = async () => {
      // A new reader each time, so nothing is kept from the settings before.
      const reader = new Git();
      const files = await reader.changes(own.root, from, to);
      const batch = await reader.diffBatch(own.root, from, to, files, await reader.blobs(own.root, from), await reader.blobs(own.root, to));
      return [files, await reader.diff(own.root, from, to, "order.txt", null), await reader.diff(own.root, from, to, "order.txt", null, true), batch];
    };
    const plain = await drawn();
    for (const [name, value] of [["diff.algorithm", "patience"], ["diff.algorithm", "minimal"], ["diff.indentHeuristic", "false"], ["diff.suppressBlankEmpty", "true"], ["diff.interHunkContext", "9"], ["diff.context", "1"]] as const) {
      run(own.root, "config", name, value);
      expect(await drawn(), `${name}=${value}`).toEqual(plain);
      run(own.root, "config", "--unset", name);
    }
    // A driver named in the repository's attributes can choose an algorithm of its own.
    own.write(".git/info/attributes", "*.txt diff=words\n");
    run(own.root, "config", "diff.words.algorithm", "patience");
    expect(await drawn(), "diff.words.algorithm=patience").toEqual(plain);
  });

  it("matches batched file evidence to exact paths and object ids, never to output order", async () => {
    const repo = makeReviewedRepo();
    const from = repo.sha("main");
    repo.write("src/with space.ts", "diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n\n");
    repo.write("src/with[1].ts", "a\r\ndiff --git a/legacy.txt b/legacy.txt");
    repo.write("src/x", "literal\n");
    const to = repo.commit("more changes");
    const before = await git.blobs(repo.root, from);
    const after = await git.blobs(repo.root, to);
    const files = [...await git.changes(repo.root, from, to)].reverse();
    const texts = await git.diffBatch(repo.root, from, to, files, before, after);
    expect([...texts.keys()].sort()).toEqual(["legacy.txt", "src/added.ts", "src/app.ts", "src/with space.ts", "src/with[1].ts", "src/x"]);
    for (const [path, text] of texts) {
      const single = await git.diff(repo.root, from, to, path, null, true);
      expect(text.slice(text.indexOf("@@ "))).toBe(single?.slice(single.indexOf("@@ ")));
    }
    const wrong = new Map(after).set("src/app.ts", "wrong");
    const partial = await git.diffBatch(repo.root, from, to, files, before, wrong);
    expect(partial.has("src/app.ts")).toBe(false);
    expect(partial.size).toEqual(texts.size - 1);
  });

  it("fingerprints an item's files by content, whatever order they are listed in", async () => {
    const [base, tip] = await Promise.all([git.blobs(repo.root, repo.sha("main")), git.blobs(repo.root, repo.sha("feature"))]);
    expect(tip.has("src/added.ts")).toBe(true);
    expect(base.has("src/added.ts")).toBe(false);
    expect(fingerprint(["src/app.ts", "docs/notes.md"], tip)).toBe(fingerprint(["docs/notes.md", "src/app.ts", "src/app.ts"], tip));
    expect(fingerprint(["src/app.ts"], tip)).not.toBe(fingerprint(["src/app.ts"], base));
    expect(fingerprint(["docs/notes.md"], tip)).toBe(fingerprint(["docs/notes.md"], base));
    // A file that isn't there fingerprints too, so adding it later reads as a change.
    expect(fingerprint(["src/added.ts"], base)).not.toBe(fingerprint(["src/added.ts"], tip));
  });

  it("reads a file's text as a commit has it, and gives none for a blob it can't show as text", async () => {
    const [base, tip] = await Promise.all([git.blobs(repo.root, repo.sha("main")), git.blobs(repo.root, repo.sha("feature"))]);
    expect(await git.text(repo.root, tip.get("src/app.ts") ?? "")).toBe("export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n");
    expect(await git.text(repo.root, base.get("src/app.ts") ?? "")).toBe("export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    // An id no object of the repo has, and one that is no object id at all.
    expect(await git.text(repo.root, "0123456789abcdef0123456789abcdef01234567")).toBeNull();
    expect(await git.text(repo.root, "--batch")).toBeNull();
    // A blob with a NUL character in it is binary. One over 1 MB is too long to check a snippet against.
    const folder = tempDir("review-blobs-");
    const blobOf = (name: string, bytes: string): string => {
      writeFileSync(`${folder}/${name}`, bytes);
      return run(repo.root, "hash-object", "-w", `${folder}/${name}`);
    };
    expect(await git.text(repo.root, blobOf("raw.bin", "a\0b"))).toBeNull();
    expect(await git.text(repo.root, blobOf("long.txt", "x".repeat(1024 * 1024 + 1)))).toBeNull();
    expect(await git.text(repo.root, blobOf("fits.txt", "x".repeat(1024 * 1024)))).toHaveLength(1024 * 1024);
  });

  it("finds the checkout that has a branch out, and counts a branch's commits ahead of the tip", async () => {
    expect((await git.checkoutOf(repo.root, "feature"))?.toLowerCase()).toBe(repo.root.toLowerCase());
    expect(await git.checkoutOf(repo.root, "main")).toBeNull();
    run(repo.root, "branch", "thread-work", "feature");
    const tree = repo.worktree("thread-work");
    expect((await git.checkoutOf(repo.root, "thread-work"))?.toLowerCase()).toBe(tree.toLowerCase());
    repo.write("src/app.ts", "export const a = 100;\n", tree);
    const head = repo.commit("thread work", tree);
    expect((await git.heads(repo.root)).get("thread-work")).toBe(head);
    expect(await git.ahead(repo.root, repo.sha("feature"), head)).toBe(1);
    expect(await git.ahead(repo.root, head, repo.sha("feature"))).toBe(0);
  });

  it("finds the commit a branch was made at, from its reflog or else from where it stands", async () => {
    run(repo.root, "branch", "cut-here", "feature");
    const tree = repo.worktree("cut-here");
    repo.write("src/app.ts", "export const a = 7;\n", tree);
    const head = repo.commit("work after the cut", tree);
    expect(await git.branchStart(repo.root, "cut-here")).toBe(repo.sha("feature"));
    // Without a reflog, which a bare repo may not keep, where the branch stands is all git can say.
    run(repo.root, "reflog", "expire", "--expire=all", "refs/heads/cut-here");
    expect(await git.branchStart(repo.root, "cut-here")).toBe(head);
    expect(await git.branchStart(repo.root, "no-such-branch")).toBeNull();
  });

  it("asks again for a merge base git couldn't read, and gives none for commits that share no history", async () => {
    // A commit made in another repo is one git can't read here until it is fetched.
    const elsewhere = makeRepo();
    run(elsewhere.root, "fetch", "-q", repo.root, "main");
    run(elsewhere.root, "reset", "-q", "--hard", "FETCH_HEAD");
    elsewhere.write("docs/notes.md", "# Notes\n\nFrom elsewhere.\n");
    const far = elsewhere.commit("made elsewhere");
    const main = repo.sha("main");
    await expect(git.mergeBase(repo.root, main, far)).rejects.toThrow();
    run(repo.root, "fetch", "-q", elsewhere.root, "main");
    expect(await git.mergeBase(repo.root, main, far)).toBe(main);

    const orphan = run(repo.root, "commit-tree", `${main}^{tree}`, "-m", "no parent");
    expect(await git.mergeBase(repo.root, main, orphan)).toBeNull();
  });

  it("reads the Review-Comment trailers of the tip's commits the base lacks, with the files each changed", async () => {
    const trailed = makeRepo();
    trailed.write("src/app.ts", "export const a = 1;\n");
    trailed.write("src/old.ts", "export const old = 1;\n");
    const base = trailed.commit("base\n\nReview-Comment: r_abc/9");
    run(trailed.root, "checkout", "-q", "-b", "tip");
    trailed.write("src/app.ts", "export const a = 2;\n");
    trailed.commit("Name the reason in the banner\n\nReview-Comment: r_abc/1");
    trailed.write("src/app.ts", "export const a = 3;\n");
    trailed.write("docs/notes.md", "# Notes\n");
    trailed.commit("Answer two chains at once\n\nReview-Comment: r_abc/2\nReview-Comment: r_abc/3");
    trailed.write("README.md", "# Readme\n");
    trailed.commit("No trailer here");
    trailed.write("src/app.ts", "export const a = 4;\n");
    trailed.commit("Another review's chain\n\nReview-Comment: r_other/1");
    run(trailed.root, "mv", "src/old.ts", "src/new.ts");
    trailed.commit("A chain that is no number\n\nReview-Comment: r_abc/first");
    trailed.write("docs/notes.md", "# Notes\n\nMore.\n");
    trailed.commit("Mention the words in the body\n\nReview-Comment: r_abc/4 is what the skill writes.\n\nSigned-off-by: Test <test@example.invalid>");
    trailed.write("README.md", "# Readme\n\nLower case.\n");
    trailed.commit("Git reads a trailer's key in any case\n\nreview-comment: r_abc/5");
    trailed.write("src/forged.ts", "export const forged = 1;\n");
    trailed.commit(`A value that holds the separators\n\nReview-Comment: r_abc/6\x1e${"f".repeat(40)}x\x1fr_abc/7\x1d`);
    expect(await git.trailedCommits(trailed.root, base, trailed.sha("tip"))).toEqual([
      { trailers: ["r_abc/5"], files: ["README.md"] },
      { trailers: ["r_abc/first"], files: ["src/new.ts", "src/old.ts"] },
      { trailers: ["r_other/1"], files: ["src/app.ts"] },
      { trailers: ["r_abc/2", "r_abc/3"], files: ["docs/notes.md", "src/app.ts"] },
      { trailers: ["r_abc/1"], files: ["src/app.ts"] },
    ]);
  });

  it("keeps a trailers read git couldn't answer for those commits, so it isn't asked again", async () => {
    const elsewhere = makeRepo();
    run(elsewhere.root, "fetch", "-q", repo.root, "main");
    run(elsewhere.root, "reset", "-q", "--hard", "FETCH_HEAD");
    elsewhere.write("docs/notes.md", "# Notes\n\nTrailed.\n");
    const far = elsewhere.commit("Trailed elsewhere\n\nReview-Comment: r_abc/1");
    const main = repo.sha("main");
    expect(await git.trailedCommits(repo.root, main, far)).toEqual([]);
    run(repo.root, "fetch", "-q", elsewhere.root, "main");
    expect(await git.trailedCommits(repo.root, main, far)).toEqual([]);
    expect(await new Git().trailedCommits(repo.root, main, far)).toEqual([{ trailers: ["r_abc/1"], files: ["docs/notes.md"] }]);
  });

  it("describes a folder for the New review dialog", async () => {
    const info = await git.info(repo.root);
    expect(info?.current).toBe("feature");
    expect(info?.defaultBase).toBe("main");
    expect(info?.branches).toEqual(expect.arrayContaining(["main", "feature"]));
    expect(await git.info(tempDir("review-plain-"))).toBeNull();
  });
});
