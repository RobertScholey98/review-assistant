import { expect, it } from "vitest";
import type { ItemId, ReviewId } from "../src/core/types";
import { git } from "./helpers";
import { oldThread, refresh, seeded, setup, type Ctx } from "./httpHarness";

/**
 * What the host says of a writer's own branch. The window keeps the branch's diff by the commit the branch is at, so
 * the review names that commit. The count of commits ahead of the tip cannot stand for it.
 */
const ITEM = "rename-helper" as ItemId;

/** Starts a thread on an item in its own worktree, as an earlier version did, and puts one commit on its branch. */
async function worktreeThread(ctx: Ctx, id: ReviewId): Promise<{ branch: string; tree: string }> {
  await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Look again.", mode: "worktree" });
  await ctx.server.service.idle();
  const branch = `review/${id}/${ITEM}-1`;
  const tree = ctx.repo.worktree(branch);
  ctx.repo.write("notes/helper.md", "The first wording.\n", tree);
  ctx.repo.commit("thread 1", tree);
  return { branch, tree };
}

it("names the commit a writer's branch is at, which changes when the commit is amended and the count ahead does not", async () => {
  const ctx = await setup();
  const id = await seeded(ctx);
  const { branch, tree } = await worktreeThread(ctx, id);
  const first = (await refresh(ctx, id)).threads[0]!.work!;
  expect(first).toMatchObject({ branch, state: "ahead", ahead: 1, head: ctx.repo.sha(branch) });

  ctx.repo.write("notes/helper.md", "The second wording.\n", tree);
  git(tree, "commit", "-q", "-a", "--amend", "-m", "thread 1, amended");
  const second = (await refresh(ctx, id)).threads[0]!.work!;
  expect(second).toMatchObject({ branch, state: "ahead", ahead: 1, head: ctx.repo.sha(branch) });
  expect(second.head).not.toBe(first.head);
  expect(second.files).toEqual(first.files);
});

it("names the commit of a branch with no commit of its own, and none for a branch git no longer has", async () => {
  const ctx = await setup();
  const id = await seeded(ctx);
  await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Look again.", mode: "worktree" });
  const branch = `review/${id}/${ITEM}-1`;
  expect((await refresh(ctx, id)).threads[0]!.work).toMatchObject({ state: "empty", ahead: 0, head: ctx.repo.sha("feature") });
  git(ctx.repo.root, "branch", "-D", branch);
  expect((await refresh(ctx, id)).threads[0]!.work).toMatchObject({ state: "missing", ahead: 0, head: null });
});
