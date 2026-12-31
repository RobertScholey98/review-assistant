import { describe, expect, it } from "vitest";
import type { Source } from "../src/core/decisions/editor";
import type { FileDiff, ItemId, ReviewId } from "../src/core/types";
import { commitFiles, git } from "./helpers";
import { type Ctx, good, oldThread, refresh, seeded, setup, ui, view } from "./httpHarness";

const path = "src/app.ts";
const shared = "docs/notes.md";
const HASH = /^[a-f0-9]{64}$/;
const diff = (ctx: Ctx, id: ReviewId, file: string, more = "") =>
  good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent(file)}${more}`));
/** What a client that kept nothing but the names of the review's two refs would work out from git. */
const between = (ctx: Ctx, base: string, tip: string) =>
  ({ kind: "ok", baseSha: ctx.repo.sha(base), mergeBase: git(ctx.repo.root, "merge-base", base, tip), tipSha: ctx.repo.sha(tip) });
/** A commit on the checked-out tip, which the review then reads. */
async function commit(ctx: Ctx, id: ReviewId, file: string, text: string) {
  ctx.repo.write(file, text);
  ctx.repo.commit("Change " + file);
  return refresh(ctx, id);
}

describe("what a read says it shows", () => {
  it("names a changed file's content and the commits it was read at", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const first = await diff(ctx, id, path);
    expect(first.comparison).toEqual((await view(ctx, id)).git);
    expect(first.comparison).toEqual(between(ctx, "main", "feature"));
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, { kind: "file", path, fingerprint: first.fingerprint, value: "all", previous: [] }));

    const elsewhere = await commit(ctx, id, "unrelated.ts", "export const u = 1;\n");
    const second = await diff(ctx, id, path);
    expect(second.comparison).toEqual(elsewhere.git);
    expect(second.comparison).toEqual({ ...first.comparison, tipSha: ctx.repo.sha("feature") });
    expect(second.comparison?.tipSha).not.toBe(first.comparison?.tipSha);
    expect(second.fingerprint).toBe(first.fingerprint);

    const here = await commit(ctx, id, path, "export const a = 77;\n");
    const third = await diff(ctx, id, path);
    expect(third.comparison).toEqual(here.git);
    expect(third.comparison?.tipSha).not.toBe(second.comparison?.tipSha);
    expect(third.fingerprint).toMatch(HASH);
    expect(third.fingerprint).not.toBe(first.fingerprint);
  });

  it("tells the base from the merge base when the base has moved on", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const parted = ctx.repo.sha("main");
    commitFiles(ctx.repo, "main", parted, { "docs/later.md": "# Later\n" });
    await refresh(ctx, id);
    const { comparison } = await diff(ctx, id, path);
    expect(comparison).toEqual({ kind: "ok", baseSha: ctx.repo.sha("main"), mergeBase: parted, tipSha: ctx.repo.sha("feature") });
    expect(comparison?.baseSha).not.toBe(parted);
  });

  it("names an unchanged file's content apart from the commits, and offers no decision on it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const first = await diff(ctx, id, shared, "&context=file");
    expect(first.plain?.fingerprint).toMatch(HASH);
    expect(first.comparison).toEqual(between(ctx, "main", "feature"));
    expect(first).not.toHaveProperty("fingerprint");

    await commit(ctx, id, "unrelated.ts", "export const u = 1;\n");
    const second = await diff(ctx, id, shared, "&context=file");
    expect(second.comparison).toEqual({ ...first.comparison, tipSha: ctx.repo.sha("feature") });
    expect(second.comparison?.tipSha).not.toBe(first.comparison?.tipSha);
    expect(second.plain?.fingerprint).toBe(first.plain?.fingerprint);

    // The same edit reaches both sides, so the file is still unchanged between them and is another file.
    commitFiles(ctx.repo, "main", ctx.repo.sha("main"), { [shared]: "# Notes\n\nMore.\n" });
    git(ctx.repo.root, "merge", "-q", "--no-edit", "main");
    await refresh(ctx, id);
    const third = await diff(ctx, id, shared, "&context=file");
    expect(third.plain?.text).toBe("# Notes\n\nMore.\n");
    expect(third.comparison).toEqual(between(ctx, "main", "feature"));
    expect(third.comparison?.mergeBase).not.toBe(first.comparison?.mergeBase);
    expect(third.plain?.fingerprint).toMatch(HASH);
    expect(third.plain?.fingerprint).not.toBe(first.plain?.fingerprint);

    // Changed on the tip alone, it is a changed file, with the fingerprint a decision is made with.
    await commit(ctx, id, shared, "# Notes\n\nMore, and more.\n");
    const fourth = await diff(ctx, id, shared, "&context=file");
    expect(fourth.plain).toBeUndefined();
    expect(fourth.fingerprint).toMatch(HASH);
    expect(fourth.fingerprint).not.toBe(third.plain?.fingerprint);
  });

  it("names the commits of a thread's diff after the review's tip has moved on, with no fingerprint", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const began = ctx.repo.sha("feature");
    const started = await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as ItemId }, message: "Raise the limit", mode: "worktree" });
    const { n, branch } = started.threads[0]!;
    if (branch === null) throw new Error("the thread has no branch");
    commitFiles(ctx.repo, branch, began, { [path]: "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n" });
    const moved = await commit(ctx, id, "unrelated.ts", "export const u = 1;\n");

    const answer = await diff(ctx, id, path, "&thread=" + n);
    expect(answer).toMatchObject({ path, from: "feature", to: branch });
    expect(answer.text).toContain("+export const b = 21;");
    expect(answer.comparison).toEqual({ kind: "ok", baseSha: ctx.repo.sha("feature"), mergeBase: began, tipSha: ctx.repo.sha(branch) });
    expect(answer.comparison).not.toEqual(moved.git);
    expect(answer).not.toHaveProperty("fingerprint");
  });

  it("gives an opened source the fingerprint and the commits its diff has", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const open = async () => {
      const token = (await view(ctx, id)).files.find((file) => file.path === path)!.fingerprint;
      return good(ui<Source>(ctx, "POST", `/v1/ui/reviews/${id}/source`, { path, fingerprint: token }));
    };
    const shown = await diff(ctx, id, path);
    const source = await open();
    expect(source.fingerprint).toMatch(HASH);
    expect(source.fingerprint).toBe(shown.fingerprint);
    expect(source.comparison).toEqual(shown.comparison);
    expect(source.comparison).toEqual(between(ctx, "main", "feature"));

    await commit(ctx, id, "unrelated.ts", "export const u = 1;\n");
    const later = await open();
    expect(later.fingerprint).toBe(source.fingerprint);
    expect(later.comparison).toEqual(between(ctx, "main", "feature"));
    expect(later.comparison.tipSha).not.toBe(source.comparison.tipSha);

    await commit(ctx, id, path, "export const a = 77;\n");
    const edited = await open();
    expect(edited.fingerprint).not.toBe(source.fingerprint);
    expect(edited.fingerprint).toBe((await diff(ctx, id, path)).fingerprint);
  });
});
