import { describe, expect, it } from "vitest";
import type { CommitResult, ItemId, PullResult, ReviewId, ThreadId } from "../src/core/types";
import { commitFiles, git } from "./helpers";
import { agent, bad, CONSTANTS, good, itemJson, manifest, oldThread, PR, RENAME, rows, setup, writerReview, type Ctx } from "./httpHarness";

/** A review whose writer is still at work and has published two items. */
async function written(ctx: Ctx): Promise<{ id: ReviewId; thread: ThreadId }> {
  const { id, thread } = await writerReview(ctx, true);
  await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
    thread,
    files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
  }));
  return { id, thread };
}

/**
 * Runs `move` once T3 has answered the `nth` asking about a session from now on, and before the host hears the answer.
 * `asked` counts every asking, so a test can say that the one it moved at was the last.
 */
function moveAtSessionCheck(ctx: Ctx, nth: number, move: () => void): { readonly asked: number } {
  const status = ctx.bridge.status.bind(ctx.bridge);
  const seen = { asked: 0 };
  ctx.bridge.status = async (thread) => {
    const answer = await status(thread);
    if (++seen.asked === nth) move();
    return answer;
  };
  return seen;
}

const MOVES = [
  ["the reviewed branch gains a commit", (ctx: Ctx) => {
    ctx.repo.write("docs/later.md", "Later.\n");
    ctx.repo.commit("Later");
  }],
  ["the base gains a commit", (ctx: Ctx) => commitFiles(ctx.repo, "main", "main", { "docs/later.md": "Later.\n" })],
  ["the base moves to the reviewed branch", (ctx: Ctx) => void git(ctx.repo.root, "branch", "-f", "main", "feature")],
] as const;

/** The branch of a thread that works on an item in a worktree of its own. What it holds says whether the item's words are behind. */
async function branchOfWork(ctx: Ctx, id: ReviewId): Promise<string> {
  const { threads } = await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as ItemId }, message: "Look at this.", mode: "worktree" });
  return threads.find((one) => one.work)!.work!.branch;
}

describe("a writer's publication", () => {
  // The listener asks T3 about the writer's session once, and the publication asks before and after its look at git.
  const LAST = 3;

  it.each(MOVES)("stores nothing when %s while its session is asked about for the last time", async (_, move) => {
    const ctx = await setup();
    const { id, thread } = await written(ctx);
    const root = `/v1/agent/reviews/${id}`;
    const kept = () => rows(ctx, "SELECT item_id, n, described_rev FROM item_revision ORDER BY item_id, n");
    const before = kept();
    const { basis, files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=rename-helper`));
    const session = moveAtSessionCheck(ctx, LAST, () => move(ctx));
    const sent = { thread, basis, files: { ...files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "Said otherwise." }) } };
    expect(await bad(agent(ctx, "POST", `${root}/commit`, sent))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(session.asked).toBe(LAST);
    expect(kept()).toEqual(before);
  });

  it("stores nothing when a branch that carries work on an item gains a commit while its session is asked about for the last time", async () => {
    const ctx = await setup();
    const { id, thread } = await written(ctx);
    const branch = await branchOfWork(ctx, id);
    const root = `/v1/agent/reviews/${id}`;
    const kept = () => rows(ctx, "SELECT item_id, n, described_rev FROM item_revision ORDER BY item_id, n");
    const before = kept();
    const { basis, files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=app-constants`));
    const session = moveAtSessionCheck(ctx, LAST, () => commitFiles(ctx.repo, branch, branch, { "src/app.ts": "export const b = 99;\n" }));
    const sent = { thread, basis, files: { ...files, "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "Said otherwise." }) } };
    expect(await bad(agent(ctx, "POST", `${root}/commit`, sent))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(session.asked).toBe(LAST);
    expect(kept()).toEqual(before);
  });

  it("is stored when nothing moves, after the same three askings", async () => {
    const ctx = await setup();
    const { id, thread } = await written(ctx);
    const root = `/v1/agent/reviews/${id}`;
    const { basis, files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=rename-helper`));
    const session = moveAtSessionCheck(ctx, LAST, () => {});
    const sent = { thread, basis, files: { ...files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "Said otherwise." }) } };
    expect((await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, sent))).changed).toEqual(["rename-helper"]);
    expect(session.asked).toBe(LAST);
  });
});

describe("a writer's removal of an item", () => {
  it.each(MOVES)("removes nothing when %s while its session is asked about for the last time", async (_, move) => {
    const ctx = await setup();
    const { id, thread } = await written(ctx);
    const root = `/v1/agent/reviews/${id}`;
    const kept = () => rows(ctx, "SELECT id FROM item ORDER BY id");
    const before = kept();
    const { basis } = await good(agent<PullResult>(ctx, "GET", `${root}/pull`));
    const session = moveAtSessionCheck(ctx, 3, () => move(ctx));
    expect(await bad(agent(ctx, "POST", `${root}/remove`, { thread, basis, items: ["rename-helper"] }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(session.asked).toBe(3);
    expect(kept()).toEqual(before);
  });

  it("removes nothing when a branch that carries work on an item gains a commit while its session is asked about for the last time", async () => {
    const ctx = await setup();
    const { id, thread } = await written(ctx);
    const branch = await branchOfWork(ctx, id);
    const root = `/v1/agent/reviews/${id}`;
    const { basis } = await good(agent<PullResult>(ctx, "GET", `${root}/pull`));
    const session = moveAtSessionCheck(ctx, 3, () => commitFiles(ctx.repo, branch, branch, { "src/app.ts": "export const b = 99;\n" }));
    expect(await bad(agent(ctx, "POST", `${root}/remove`, { thread, basis, items: ["rename-helper"] }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(session.asked).toBe(3);
    expect(rows(ctx, "SELECT id FROM item ORDER BY id").map((row) => row.id)).toEqual(["app-constants", "rename-helper"]);
  });
});
