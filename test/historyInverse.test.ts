/** Undoing a fix that later commits were made on top of, in real checkouts. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { Git } from "../src/core/git";
import { changesSinceApproval, inspectHistory, reverseChange, type Inspection } from "../src/core/history/inspection";
import { Store } from "../src/core/store";
import type { ItemId, ProjectId, ReviewId } from "../src/core/types";
import { disposeTemps, git, makeRepo, tempDir } from "./helpers";

afterAll(disposeTemps);
const id = "abcd1234" as ReviewId;
type Files = Readonly<Record<string, string | null>>;

const START: Files = {
  "src/hook.ts": "export const limit = 10;\nexport const name = 'a';\n",
  "src/page.ts": "export const title = 'Page';\n",
  "src/uses.ts": 'import { limit } from "./hook";\nexport const twice = limit * 2;\n',
  "docs/guide.md": "# Guide\n",
};
const FIX: Files = { "src/hook.ts": "export const limit = 20;\nexport const name = 'a';\n" };

async function reviewed(start: Files = {}) {
  const repo = makeRepo();
  const reader = new Git();
  const store = new Store(join(tempDir("review-inverse-db-"), "review.db"));
  onTestFinished(() => store.close());
  const commit = (message: string, files: Files) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) git(repo.root, "rm", "-q", path);
      else repo.write(path, text);
    }
    return repo.commit(message);
  };
  const review = { id, projectId: "p" as ProjectId, title: "Limits", base: "main", tip: "feature", createdAt: "start", settledAt: null };
  store.upsertProject({ id: review.projectId, repoGit: join(repo.root, ".git"), repoPath: repo.root, name: "p" }, "start");
  store.insertReview(review);
  commit("base", { ...START, ...start });
  git(repo.root, "checkout", "-q", "-b", "feature");
  const context = async (): Promise<Inspection> => {
    const state = await reader.state(repo.root, "main", "feature");
    if (state.kind !== "ok") throw new Error(state.reason);
    const { mergeBase, tipSha } = state;
    return {
      db: store, git: reader, review, repo: repo.root,
      live: { git: state, files: await reader.changes(repo.root, mergeBase, tipSha), baseBlobs: await reader.blobs(repo.root, mergeBase), tipBlobs: await reader.blobs(repo.root, tipSha), tipCheckout: repo.root },
    };
  };
  return {
    repo, store, commit, context,
    /** A commit the app recorded as its own, which is the only kind it may undo. */
    fix(files: Files = FIX) {
      const sha = commit("Raise the limit", files);
      store.records.set(id, "edits", sha, { kind: "editor", paths: Object.keys(files), parent: git(repo.root, "rev-parse", sha + "^") });
      return sha;
    },
    preview: async (sha: string, path = "src/hook.ts") => inspectHistory(await context(), { path, commit: sha, reverse: true }),
    async revert(sha: string, token: string, path = "src/hook.ts", current = async () => true) {
      return reverseChange(await context(), { path, commit: sha, token }, current);
    },
    file: (path: string) => readFileSync(join(repo.root, path), "utf8"),
    head: () => repo.sha("HEAD"),
  };
}
type Rig = Awaited<ReturnType<typeof reviewed>>;
const tokenOf = (p: Awaited<ReturnType<Rig["preview"]>>) => {
  if (!p.revert || !("token" in p.revert)) throw new Error("Refused: " + JSON.stringify(p.revert));
  return p.revert;
};
const refusal = async (r: Rig, sha: string, why: RegExp, path?: string) => {
  const head = r.head();
  const { revert } = await r.preview(sha, path);
  expect(revert).toEqual({ reason: expect.stringMatching(why) });
  await expect(r.revert(sha, "a".repeat(64), path)).rejects.toThrow(why);
  expect(r.head()).toBe(head);
  expect(git(r.repo.root, "status", "--porcelain")).toBe("");
};

describe("revisiting an item", () => {
  async function approved() {
    const r = await reviewed();
    const sha = r.fix();
    const ctx = await r.context();
    const state = ctx.live.git;
    if (state.kind !== "ok") throw new Error(state.reason);
    const item = "hook" as ItemId;
    const path = "src/hook.ts";
    ctx.db.decisions.record(id, state, "then", {
      kind: "item", item, revision: 1, approved: true, bindings: [{ path, fingerprint: "old", anchors: [] }],
    }, { read: { comparison: state, revision: 1, hash: item, token: item }, origin: undefined });
    return { r, ctx, path, sha, decision: ctx.db.decisions.item(id, item)! };
  }

  it("uses the original path for a renamed file and keeps its current name for inspection", async () => {
    const { r, path, sha, decision } = await approved();
    const name = "src/cap.ts";
    r.commit("Move hook", { [path]: null, [name]: FIX[path]! });
    const ctx = await r.context();
    const delta = await changesSinceApproval(ctx.git, ctx.repo, ctx.live, decision, [name]);
    expect(delta).toMatchObject({ since: sha, introduced: [name], excluded: [path],
      files: [{ path, change: { path: name, status: "renamed", from: path } }] });
    const history = await inspectHistory(ctx, { path, since: sha });
    expect(history.files).toEqual([delta!.files[0]!.change]);
    expect(history.diff?.path).toBe(name);
  });

  it("still shows a deleted file even when the revised item excludes it", async () => {
    const { r, path, sha, decision } = await approved();
    r.commit("Delete hook", { [path]: null });
    const ctx = await r.context();
    const delta = await changesSinceApproval(ctx.git, ctx.repo, ctx.live, decision, []);
    expect(delta).toMatchObject({ excluded: [path], files: [{ path, change: { status: "deleted" } }] });
    expect((await inspectHistory(ctx, { path, since: sha })).diff?.text).toContain("limit = 20");
  });

  it("distinguishes a new comparison base, a missing commit and a revoked decision", async () => {
    const { ctx, path, decision } = await approved();
    const { git, repo, live } = ctx;
    const prior = { ...decision, comparison: { ...decision.comparison, mergeBase: "0".repeat(40) } };
    expect(await changesSinceApproval(git, repo, live, prior, [path])).toMatchObject({ baseChanged: true, files: [] });
    const lost = { ...decision, comparison: { ...decision.comparison, tipSha: "0".repeat(40) } };
    expect(await changesSinceApproval(git, repo, live, lost, [path])).toMatchObject({ unavailable: true, files: [] });
    expect(await changesSinceApproval(git, repo, live, { ...decision, approved: false }, [path])).toBeUndefined();
  });
});

describe("undoing an earlier fix", () => {
  it("can inspect the inverse even when it restored the base and there was no approval", async () => {
    const r = await reviewed();
    const fix = r.fix();
    const reverted = await r.revert(fix, tokenOf(await r.preview(fix)).token);
    expect(r.file("src/hook.ts")).toBe(START["src/hook.ts"]);
    const again = await r.preview(reverted.sha);
    expect(again.commits.map(c => c.origin)).toEqual(["revert", "editor"]);
    await r.revert(reverted.sha, tokenOf(again).token);
    expect(r.file("src/hook.ts")).toBe(FIX["src/hook.ts"]);
  });

  it("puts back only its files and keeps unrelated later work, in one new commit", async () => {
    const r = await reviewed({ "src/hook.ts": "export const limit = 5;\n" });
    r.commit("Feature work", { "src/hook.ts": START["src/hook.ts"]! });
    const fix = r.fix();
    const first = r.commit("Rename the page", { "src/page.ts": "export const title = 'New';\n" });
    const second = r.commit("Explain it", { "docs/guide.md": "# Guide\nMore\n", "src/added.ts": "export const added = 1;\n" });
    const objects = git(r.repo.root, "count-objects");
    const preview = await r.preview(fix);
    expect(git(r.repo.root, "count-objects")).toBe(objects);
    expect(r.head()).toBe(second);
    const { token, later } = tokenOf(preview);
    expect(later).toEqual([{ sha: second, subject: "Explain it" }, { sha: first, subject: "Rename the page" }]);
    expect(preview.files.map((f) => f.path)).toEqual(["src/hook.ts"]);
    expect(preview.diff?.text).toMatch(/^-.*limit = 20/m);
    const { sha } = await r.revert(fix, token);
    expect([r.head(), r.repo.sha("HEAD^")]).toEqual([sha, second]);
    expect(git(r.repo.root, "diff", "--name-only", second, sha)).toBe("src/hook.ts");
    expect(r.file("src/hook.ts")).toBe(START["src/hook.ts"]);
    expect(r.file("src/page.ts")).toContain("New");
    expect(git(r.repo.root, "status", "--porcelain")).toBe("");
    expect(git(r.repo.root, "log", "-1", "--format=%B")).toContain("Reverts " + fix);
    // The revert is recorded work of its own, so undoing it brings the fix back. The fix itself is now overlapped.
    await refusal(r, fix, /changed again/);
    await r.revert(sha, tokenOf(await r.preview(sha)).token);
    expect(r.file("src/hook.ts")).toBe(FIX["src/hook.ts"]);
  });

  it("restores a deleted, an added and a renamed file and an executable bit", async () => {
    const r = await reviewed({ "src/gone.ts": "export const gone = 1;\n", "src/old.ts": "export const moved = 1;\n// a\n// b\n// c\n", "run.ts": "export const run = 1;\n" });
    git(r.repo.root, "update-index", "--chmod=+x", "run.ts");
    git(r.repo.root, "checkout", "--", "run.ts");
    git(r.repo.root, "commit", "-q", "-m", "Make it run");
    const before = r.repo.sha("HEAD^{tree}");
    const fix = r.fix({ "src/gone.ts": null, "src/old.ts": null, "src/new.ts": "export const moved = 1;\n// a\n// b\n// c\n", "src/extra.ts": "export const extra = 1;\n", "run.ts": "export const run = 2;\n" });
    const later = r.commit("Rename the page", { "src/page.ts": "export const title = 'New';\n" });
    await r.revert(fix, tokenOf(await r.preview(fix, "src/extra.ts")).token, "src/extra.ts");
    expect(git(r.repo.root, "diff", "--name-only", before, "HEAD")).toBe("src/page.ts");
    expect(r.repo.sha("HEAD^")).toBe(later);
    expect(existsSync(join(r.repo.root, "src/extra.ts"))).toBe(false);
  });

  it("still undoes the latest commit, a rename included, without overwriting an ignored file at the old name", async () => {
    const r = await reviewed();
    const before = r.repo.sha("HEAD^{tree}");
    const fix = r.fix({ "src/hook.ts": null, "src/limit.ts": START["src/hook.ts"]! });
    writeFileSync(join(r.repo.root, ".git", "info", "exclude"), "src/hook.ts\n");
    r.repo.write("src/hook.ts", "private\n");
    await refusal(r, fix, /would be overwritten/, "src/limit.ts");
    expect(r.file("src/hook.ts")).toBe("private\n");
    rmSync(join(r.repo.root, "src/hook.ts"));
    const { token, later } = tokenOf(await r.preview(fix, "src/limit.ts"));
    expect(later).toBeUndefined();
    await r.revert(fix, token, "src/limit.ts");
    expect(r.repo.sha("HEAD^{tree}")).toBe(before);
  });

  it("reports the exact binary objects in an inverse without exposing the file as text", async () => {
    const r = await reviewed({ "resource.bin": "a\0b" });
    const before = r.repo.sha("HEAD:resource.bin");
    const fix = r.fix({ "resource.bin": "b\0a" });
    const after = r.repo.sha("HEAD:resource.bin");
    const preview = await r.preview(fix, "resource.bin");
    expect(preview.diff).toMatchObject({ path: "resource.bin", text: null });
    expect(preview.diff?.objects?.before).toMatchObject({ oid: after, bytes: 3 });
    expect(preview.diff?.objects?.after).toMatchObject({ oid: before, bytes: 3 });
    expect(preview.subsequent).toEqual([]);
  });

  it("accepts documentation without reading code, whatever the code imports", async () => {
    const r = await reviewed();
    const fix = r.fix({ "src/hook.ts": "export const limit = (n: string) => import(n);\n" });
    r.commit("Explain it", { "docs/guide.md": "# Guide\nMore\n" });
    expect(tokenOf(await r.preview(fix)).later).toHaveLength(1);
  });
});

describe("refusing to undo an earlier fix", () => {
  it("names the later commit that changed the same file, even one that changed it back", async () => {
    const r = await reviewed();
    const fix = r.fix();
    const changed = r.commit("Try more", { "src/hook.ts": "export const limit = 30;\n" });
    const reverted = r.commit("Go back", FIX);
    expect((await r.preview(fix)).subsequent).toEqual([
      { sha: reverted, subject: "Go back", overlap: ["src/hook.ts"] },
      { sha: changed, subject: "Try more", overlap: ["src/hook.ts"] },
    ]);
    await refusal(r, fix, /^src\/hook\.ts changed again in [0-9a-f]{9} \(Go back\), which may depend .*follow-up fix/);
  });

  it("refuses when later work imports the fix, directly or through an unchanged file", async () => {
    const direct = await reviewed();
    const one = direct.fix();
    direct.commit("Use it", { "src/page.ts": 'import type { limit } from "./hook";\nexport let title: typeof limit;\n' });
    await refusal(direct, one, /^src\/page\.ts changed later and may depend on src\/hook\.ts/);
    const through = await reviewed();
    const two = through.fix();
    through.commit("Use it", { "src/page.ts": 'import { twice } from "./uses";\nexport const title = twice;\n' });
    await refusal(through, two, /^src\/page\.ts changed later and may depend on src\/hook\.ts/);
  });

  it("refuses when the version it would restore imports something that has changed or gone since", async () => {
    const start = { "src/helper.ts": "export const help = 1;\n", "src/hook.ts": 'import { help } from "./helper";\nexport const limit = help;\n' };
    const changed = await reviewed(start);
    const one = changed.fix({ "src/hook.ts": "export const limit = 2;\n" });
    changed.commit("Change the helper", { "src/helper.ts": "export const help = 'text';\n" });
    await refusal(changed, one, /^src\/hook\.ts may depend on src\/helper\.ts, which changed later/);
    const gone = await reviewed(start);
    const two = gone.fix({ "src/hook.ts": "export const limit = 2;\n" });
    gone.commit("Drop the helper", { "src/helper.ts": null });
    await refusal(gone, two, /Can’t tell .*src\/hook\.ts/);
  });

  it("refuses what imports can’t show", async () => {
    const computed = await reviewed();
    const one = computed.fix();
    computed.commit("Load by name", { "src/page.ts": "export const load = (n: string) => import(n);\n" });
    await refusal(computed, one, /Can’t tell .*only decided when the code runs\. Check src\/page\.ts/);
    const opaque = await reviewed();
    const two = opaque.fix();
    opaque.commit("Change the build", { "package.json": "{}\n" });
    await refusal(opaque, two, /package\.json isn’t linked/);
  });

  it("refuses a later merge and a link", async () => {
    const merged = await reviewed();
    const one = merged.fix();
    git(merged.repo.root, "checkout", "-q", "main");
    merged.commit("On main", { "src/page.ts": "export const title = 'Main';\n" });
    git(merged.repo.root, "checkout", "-q", "feature");
    git(merged.repo.root, "merge", "-q", "--no-ff", "-m", "Merge main", "main");
    merged.commit("More", { "docs/guide.md": "more\n" });
    // The fix is still part of the comparison, so only the merge stands in the way.
    await refusal(merged, one, /later merge/);
    const linked = await reviewed();
    const blob = git(linked.repo.root, "rev-parse", "HEAD:docs/guide.md");
    git(linked.repo.root, "config", "core.symlinks", "false");
    git(linked.repo.root, "update-index", "--add", "--cacheinfo", "120000," + blob + ",link");
    writeFileSync(join(linked.repo.root, "link"), "# Guide\n");
    const two = linked.fix();
    linked.commit("Explain it", { "docs/guide.md": "more\n" });
    await refusal(linked, two, /link or a submodule/);
  });

  it("refuses a restored name that a later file or folder has taken", async () => {
    const r = await reviewed({ "src/Old.ts": "export const old = 1;\n" });
    const fix = r.fix({ "src/Old.ts": null, "src/hook.ts": FIX["src/hook.ts"]! });
    r.commit("Reuse the name", { "src/old.ts/inner.ts": "export const inner = 1;\n" });
    expect((await r.preview(fix)).revert).toMatchObject({ reason: expect.stringMatching(/shares its name|would be overwritten/) });
  });

  it("refuses a dirty, unfinished, moved or missing checkout and an unrecorded commit", async () => {
    const r = await reviewed();
    const fix = r.fix();
    const later = r.commit("Rename the page", { "src/page.ts": "export const title = 'New';\n" });
    const { token } = tokenOf(await r.preview(fix));
    expect((await r.preview(later, "src/page.ts")).revert).toEqual({ reason: expect.stringMatching(/recorded/) });
    r.repo.write("draft.md", "mine\n");
    await expect(r.revert(fix, token)).rejects.toThrow(/local work/);
    git(r.repo.root, "clean", "-fdq");
    writeFileSync(join(r.repo.root, ".git", "MERGE_HEAD"), later + "\n");
    await expect(r.revert(fix, token)).rejects.toThrow(/a merge/);
    rmSync(join(r.repo.root, ".git", "MERGE_HEAD"));
    git(r.repo.root, "checkout", "-q", "main");
    await expect(r.revert(fix, token)).rejects.toThrow(/moved/);
    git(r.repo.root, "checkout", "-q", "feature");
    await expect(r.revert(fix, token, undefined, async () => false)).rejects.toThrow(/moved/);
    expect([r.head(), r.file("src/hook.ts")]).toEqual([later, FIX["src/hook.ts"]]);
    // Another commit expires the confirmation, even one that would be safe to keep.
    const newest = r.commit("Explain it", { "docs/guide.md": "more\n" });
    await expect(r.revert(fix, token)).rejects.toThrow(/expired/);
    expect(r.head()).toBe(newest);
    expect(git(r.repo.root, "status", "--porcelain")).toBe("");
  });

  it("never replaces an ignored local file that has the restored name", async () => {
    const r = await reviewed({ "src/gone.ts": "export const gone = 1;\n" });
    const fix = r.fix({ "src/gone.ts": null });
    r.commit("Explain it", { "docs/guide.md": "more\n" });
    writeFileSync(join(r.repo.root, ".git", "info", "exclude"), "src/gone.ts\n");
    r.repo.write("src/gone.ts", "private\n");
    await refusal(r, fix, /would be overwritten/, "src/gone.ts");
    expect(r.file("src/gone.ts")).toBe("private\n");
  });
});
