import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { dbFile } from "../src/server/appData";
import type {
  AgentContext,
  CommitResult,
  GitState,
  ImportResult,
  NewReviewResult,
  PullResult,
  ReviewId,
  ReviewListing,
  ReviewView,
  UserAction,
  WireFile,
} from "../src/core/types";
import { git, png } from "./helpers";
import {
  type Ctx,
  TestGit,
  setup,
  call,
  agent,
  ui,
  good,
  bad,
  act,
  view,
  itemView,
  refresh,
  oldThread,
  uploadImage,
  manifest,
  itemJson,
  seeded,
  CONSTANTS,
  RENAME,
} from "./httpHarness";

describe("settling a review", () => {
  /** The ids the fake T3 gives the first four threads it starts. */
  const FIRST = "f0000000-0000-4000-8000-000000000001";
  /** The one message a thread gets when its review is settled. */
  /** What a settled review says of git, which is never asked about it. */
  const FROZEN: GitState = { kind: "unavailable", reason: "settled" };
  const REFUSED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };
  /** What an agent is told when it would change a settled review. */
  const SETTLED_TO_AGENT = { status: 409, code: "invalid_action", message: "This review is settled. The user brings it back before anything more is committed to it." };

  const settle = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "settle", settled: true });
  const bringBack = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "settle", settled: false });
  const listing = async (ctx: Ctx, id: ReviewId) => (await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"))).find((r) => r.id === id);
  /** Each thread with its T3 id and its phase, newest first. */
  const phases = (v: ReviewView) => v.threads.map((t) => [t.n, t.thread, t.phase.kind]);
  const general = (ctx: Ctx, id: ReviewId, message: string) => oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message, mode: "tip" });

  /** Starts thread `n` on an item in its own worktree, and puts one commit on its branch. */
  async function worktreeThread(ctx: Ctx, id: ReviewId, item: "app-constants" | "rename-helper", n: number): Promise<{ branch: string; tree: string }> {
    await oldThread(ctx, id, { scope: { kind: "item", item: item as never }, message: "Look again.", mode: "worktree" });
    await ctx.server.service.idle();
    const branch = `review/${id}/${item}-${n}`;
    const tree = ctx.repo.worktree(branch);
    ctx.repo.write(`notes/${item}.md`, `Thread ${n} was here.\n`, tree);
    ctx.repo.commit(`thread ${n}`, tree);
    return { branch, tree };
  }

  it("brings a review back as it was, reads git for it again, sends nothing and reopens no thread", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    // Bringing back a review that isn't settled changes nothing.
    expect((await bringBack(ctx, id)).review.settledAt).toBeNull();
    const { branch } = await worktreeThread(ctx, id, "rename-helper", 1);
    await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    await settle(ctx, id);
    await ctx.server.service.idle();

    const back = await bringBack(ctx, id);
    expect(back.review.settledAt).toBeNull();
    expect(back.git).toEqual({ kind: "ok", baseSha: ctx.repo.sha("main"), tipSha: ctx.repo.sha("feature"), mergeBase: ctx.repo.sha("main") });
    expect(back.threads.map((t) => [t.n, t.phase.kind, t.work?.state])).toEqual([[1, "closed", "ahead"]]);
    expect(back.items.map((i) => [i.id, i.approval.state, i.freshness, i.status])).toEqual([
      ["app-constants", "approved", "current", "approved"],
      ["rename-helper", "none", "current", "none"],
    ]);
    expect(await listing(ctx, id)).toMatchObject({ settledAt: null, threads: { open: 0, failed: 0 }, tally: { approved: 1, none: 1 } });
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([]);

    // The user's actions work on it again.
    expect((await act(ctx, id, { kind: "reopen_thread", thread: 1 as never })).threads[0]).toMatchObject({ n: 1, phase: { kind: "started" }, work: { branch, state: "ahead", ahead: 1 } });
  });

  it("asks git nothing about a settled review, whoever reads it, and tells the window nothing when its branches move", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    const { branch } = await worktreeThread(ctx, id, "rename-helper", 1);
    // The window has it open and the tracker has looked at it once, so both would notice a branch that moved.
    await refresh(ctx, id);
    await settle(ctx, id);
    await ctx.server.service.idle();

    const heard: string[] = [];
    ctx.server.service.subscribe((event) => heard.push(event.kind === "review" ? event.review : "reviews"));
    const asked = reader.asked;
    // The approved item's file changes on the tip, and the tip takes in the thread's branch.
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");
    git(ctx.repo.root, "merge", "-q", "--no-edit", branch);
    // Only the clock is faked: the tracker looks for a moved branch at most every few seconds.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      vi.useRealTimers();
    }

    const frozen = await act(ctx, id, { kind: "check" });
    expect(frozen.git).toEqual(FROZEN);
    expect(frozen.files).toEqual([]);
    expect(frozen.tipCheckout).toBeNull();
    // The approval stands though its file changed, nothing says whether the words still hold, and the thread whose
    // branch the tip now holds reads closed, as it is stored.
    expect(frozen.items.map((i) => [i.id, i.approval.state, i.freshness, i.status])).toEqual([
      ["app-constants", "approved", "unknown", "approved"],
      ["rename-helper", "none", "unknown", "none"],
    ]);
    expect(frozen.threads.map((t) => [t.n, t.phase.kind, t.work])).toEqual([[1, "closed", null]]);
    expect((await view(ctx, id)).git).toEqual(FROZEN);
    expect((await itemView(ctx, id, "app-constants")).files).toEqual([
      { path: "src/app.ts", change: null },
      { path: "src/added.ts", change: null },
    ]);
    expect(await listing(ctx, id)).toMatchObject({ tally: { approved: 1, stale: 0, none: 1 }, threads: { open: 0, failed: 0 }, merged: false });
    expect(await bad(ui(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/app.ts")}`))).toEqual({
      status: 409,
      code: "invalid_action",
      message: "This review is settled, so its diffs are not read. Bring it back first.",
    });
    expect(reader.asked).toBe(asked);
    expect(heard).toEqual([]);

    // Brought back, it reads git again: the approval is stale, and the thread stays closed though the tip holds its branch.
    const back = await bringBack(ctx, id);
    expect(reader.asked).toBeGreaterThan(asked);
    expect(back.items[0]).toMatchObject({ id: "app-constants", approval: { state: "stale" }, status: "stale" });
    expect(back.threads.map((t) => [t.n, t.phase.kind, t.work?.state])).toEqual([[1, "closed", "merged"]]);
  });

  it("closes for good a thread that read merged, which stays closed once the review is back though its branch has moved ahead", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { branch, tree } = await worktreeThread(ctx, id, "rename-helper", 1);
    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
    expect((await refresh(ctx, id)).threads[0]?.phase).toEqual({ kind: "merged" });
    await settle(ctx, id);
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([]);

    ctx.repo.write("notes/rename-helper.md", "Thread 1 was here again.\n", tree);
    ctx.repo.commit("thread 1 again", tree);
    expect((await refresh(ctx, id)).threads.map((t) => [t.n, t.phase.kind, t.work])).toEqual([[1, "closed", null]]);
    expect((await bringBack(ctx, id)).threads.map((t) => [t.n, t.phase.kind, t.work?.state, t.work?.ahead])).toEqual([[1, "closed", "ahead", 1]]);
  });

  it("refuses, until it is brought back, each action that would change an item, a thread or the branches", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    await general(ctx, id, "Look at the whole of it.");
    await ctx.server.service.idle();
    await settle(ctx, id);
    await ctx.server.service.idle();

    const actions: UserAction[] = [
      { kind: "approve", item: "rename-helper" as never },
      { kind: "unapprove", item: "app-constants" as never },
      { kind: "retry_start", thread: 1 as never },
      { kind: "close_thread", thread: 1 as never },
      { kind: "reopen_thread", thread: 1 as never },
      { kind: "set_refs", base: "main", tip: "feature" },
    ];
    for (const action of actions) expect([action.kind, await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action))]).toEqual([action.kind, REFUSED]);
    // Nothing they asked for happened.
    const v = await view(ctx, id);
    expect(v.items.map((i) => [i.id, i.approval.state])).toEqual([
      ["app-constants", "approved"],
      ["rename-helper", "none"],
    ]);
    expect(phases(v)).toEqual([[1, FIRST, "closed"]]);
    expect(ctx.bridge.started).toHaveLength(0);

    // It can still be renamed and checked.
    expect((await act(ctx, id, { kind: "rename", title: "Feature work, done" })).review.title).toBe("Feature work, done");
    expect((await act(ctx, id, { kind: "check" })).git).toEqual(FROZEN);
  });

  it("refuses an agent's validate, commit and remove on a settled review, reads no git for its context, and needs fresh authority and a new pull once it is back", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    // An agent is still at work in thread 1 when the user settles.
    const { branch } = await worktreeThread(ctx, id, "rename-helper", 1);
    const before = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const settled = await settle(ctx, id);
    await ctx.server.service.idle();
    const asked = reader.asked;

    // A pull only reads what the app stores, so it still answers.
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    expect(pulled.items).toEqual(["rename-helper"]);
    expect(Object.keys(pulled.files).filter((p) => p.startsWith("items/"))).toEqual(["items/rename-helper/item.json"]);

    const rewrite = { thread: FIRST, basis: pulled.basis, files: { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) }, note: "A clearer name" };
    const removal = { thread: FIRST, basis: pulled.basis, items: ["rename-helper"] };
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/validate`, rewrite))).toEqual(SETTLED_TO_AGENT);
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, rewrite))).toEqual(SETTLED_TO_AGENT);
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, removal))).toEqual(SETTLED_TO_AGENT);
    // Nothing they asked for happened. The item is there, with its one revision and the words it had.
    const kept = await itemView(ctx, id, "rename-helper");
    expect([kept.content.summary, kept.revision.n, kept.history]).toEqual(["What changed.", 1, []]);
    expect((await view(ctx, id)).items.map((i) => i.id)).toEqual(["app-constants", "rename-helper"]);

    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${FIRST}`));
    expect(context.review.settledAt).toBe(settled.review.settledAt);
    expect(context.git).toEqual(FROZEN);
    expect(context.thread).toEqual({ n: 1, scope: { kind: "item", item: "rename-helper" }, mode: "worktree", branch, message: "Look again.", closed: true, settles: false, roundsSent: false, author: false });
    expect(context.items.map((i) => [i.id, i.freshness])).toEqual([
      ["app-constants", "unknown"],
      ["rename-helper", "unknown"],
    ]);
    expect(context.item).toEqual({ id: "rename-helper", title: "The helper's file is renamed", chapter: 1, freshness: "unknown", files: [{ path: "src/new-name.ts", change: null }] });
    expect([context.uncovered, context.tipCheckout, context.next]).toEqual([[], null, []]);
    expect(reader.asked).toBe(asked);

    // Reads survive bringing the review back. Previous authority does not.
    await bringBack(ctx, id);
    const live = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${FIRST}`));
    expect(reader.asked).toBeGreaterThan(asked);
    expect(live.git).toEqual({ kind: "ok", baseSha: ctx.repo.sha("main"), tipSha: ctx.repo.sha("feature"), mergeBase: ctx.repo.sha("main") });
    expect(live.thread).toMatchObject({ n: 1, closed: true });
    expect(live.items.map((i) => [i.id, i.freshness])).toEqual([
      ["app-constants", "current"],
      ["rename-helper", "current"],
    ]);
    expect([live.uncovered, live.next]).toEqual([["legacy.txt"], [`review pull ${id} --item rename-helper`, `review commit ${id} --note "<what changed>"`]]);
    expect((await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`))).items).toEqual(["rename-helper"]);
    for (const operation of ["validate", "commit", "remove"]) {
      await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/${operation}`, operation === "remove" ? removal : rewrite));
    }
    const fresh = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const local = { ...rewrite, thread: null, basis: fresh.basis };
    await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { ...local, basis: before.basis }));
    await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { ...local, thread: FIRST }));
    const wouldChange = { created: [], changed: ["rename-helper"], unchanged: 0, chapters: false, path: false, pr: false, warnings: [], sync: null };
    expect(await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, local))).toMatchObject(wouldChange);
    expect((await itemView(ctx, id, "rename-helper")).revision.n).toBe(1);
    expect(await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, local))).toMatchObject(wouldChange);
    const rewritten = await itemView(ctx, id, "rename-helper");
    expect([rewritten.content.summary, rewritten.revision.n, rewritten.revision.thread, rewritten.revision.note, rewritten.history.map((r) => r.n)]).toEqual(["The helper moved to a clearer name.", 2, null, "A clearer name", [1]]);
    expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: removal.items }))).toMatchObject({ removed: ["rename-helper"] });
    expect((await view(ctx, id)).items.map((i) => i.id)).toEqual(["app-constants"]);
  });

  it("refuses a commit that was waiting on git when the user settled the review, and writes nothing", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const id = await seeded(ctx);
    const files = { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) };
    const { basis } = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
    const held = slow.holdNext();
    const committing = agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files, basis });
    await held.asked;
    await settle(ctx, id);
    held.letGo();
    expect(await bad(committing)).toEqual(SETTLED_TO_AGENT);
    const kept = await itemView(ctx, id, "rename-helper");
    expect([kept.content.summary, kept.revision.n, kept.history]).toEqual(["What changed.", 1, []]);
  });

  it("is suggested in the list only while the base holds the tip, every item is approved and the review isn't settled", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const empty = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Nothing written", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
    /** What the list says once git has been looked at afresh. */
    const merged = async (review: ReviewId) => {
      await refresh(ctx, review);
      return (await listing(ctx, review))?.merged;
    };
    await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
    // Every item is approved, and main doesn't have feature's commits yet.
    expect(await merged(id)).toBe(false);

    const main = ctx.repo.worktree("main");
    git(main, "merge", "-q", "--no-ff", "--no-edit", "feature");
    expect(await merged(id)).toBe(true);
    // The same branches, with no item to approve.
    expect(await merged(empty)).toBe(false);

    await act(ctx, id, { kind: "unapprove", item: "rename-helper" as never });
    expect(await merged(id)).toBe(false);
    await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
    expect(await merged(id)).toBe(true);

    // The tip gains a commit main lacks, in a file no item covers, so both approvals stand.
    ctx.repo.write("docs/notes.md", "# Notes\n\nOne more.\n");
    ctx.repo.commit("one more note");
    expect(await merged(id)).toBe(false);
    expect((await view(ctx, id)).tally).toMatchObject({ total: 2, approved: 2 });
    git(main, "merge", "-q", "--no-ff", "--no-edit", "feature");
    expect(await merged(id)).toBe(true);

    // Git can't read the tip while its branch has another name.
    git(ctx.repo.root, "branch", "-m", "feature", "feature-renamed");
    expect(await merged(id)).toBe(false);
    expect((await view(ctx, id)).git.kind).toBe("unavailable");
    git(ctx.repo.root, "branch", "-m", "feature-renamed", "feature");
    expect(await merged(id)).toBe(true);

    await settle(ctx, id);
    expect((await listing(ctx, id))?.merged).toBe(false);
    expect(await merged(id)).toBe(false);
    await bringBack(ctx, id);
    expect(await merged(id)).toBe(true);
  });
});

describe("deleting a review", () => {
  const remove = (ctx: Ctx, id: ReviewId) => ui<{ deleted: ReviewId }>(ctx, "DELETE", `/v1/ui/reviews/${id}`);

  /** One number read straight from the database, where a deleted review's rows would be left behind. */
  function counted(ctx: Ctx, sql: string, ...params: string[]): number {
    const db = new DatabaseSync(dbFile(ctx.home), { readOnly: true });
    try {
      return Number(db.prepare(sql).get(...params)?.n);
    } finally {
      db.close();
    }
  }
  /** How many rows each table holds for a review. */
  const rows = (ctx: Ctx, id: ReviewId): Record<string, number> => ({
    review: counted(ctx, "SELECT count(*) AS n FROM review WHERE id = ?", id),
    chapter: counted(ctx, "SELECT count(*) AS n FROM chapter WHERE review_id = ?", id),
    item: counted(ctx, "SELECT count(*) AS n FROM item WHERE review_id = ?", id),
    item_revision: counted(ctx, "SELECT count(*) AS n FROM item_revision WHERE review_id = ?", id),
    verdict: counted(ctx, "SELECT count(*) AS n FROM verdict WHERE review_id = ?", id),
    chain: counted(ctx, "SELECT count(*) AS n FROM chain WHERE review_id = ?", id),
    thread: counted(ctx, "SELECT count(*) AS n FROM thread WHERE review_id = ?", id),
  });

  /** A review with one item, whose screenshots are the images named, each by the hash it was uploaded under. */
  async function pictured(ctx: Ctx, images: Record<string, string>): Promise<ReviewId> {
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const id = made.review.id;
    const files: Record<string, WireFile> = {
      "review.json": manifest(id, undefined, ["app-constants"]),
      "items/app-constants/item.json": itemJson({ ...CONSTANTS, shots: Object.keys(images).map((name) => ({ label: name, after: name })) }),
    };
    for (const [name, hash] of Object.entries(images)) files[`items/app-constants/${name}`] = { blob: hash as never };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));
    return id;
  }

  it("refuses one that isn't settled, then removes every row it has and each image only it used, and finds nothing the second time", async () => {
    const ctx = await setup();
    const own = png(8, 6, [20, 120, 110]);
    const shared = png(8, 6, [200, 40, 40]);
    const ownHash = await uploadImage(ctx, own);
    const sharedHash = await uploadImage(ctx, shared);
    const doomed = await pictured(ctx, { "own.png": ownHash, "shared.png": sharedHash });
    const kept = await pictured(ctx, { "shared.png": sharedHash });
    await act(ctx, doomed, { kind: "approve", item: "app-constants" as never });
    await oldThread(ctx, doomed, { scope: { kind: "item", item: "app-constants" as never }, message: "Why 20?", mode: "worktree" });
    await ctx.server.service.idle();
    await good(ui(ctx, "POST", `/v1/ui/reviews/${doomed}/chains`, { about: { kind: "item", item: "app-constants" }, text: "And why not 21?" }));
    const branch = `review/${doomed}/app-constants-1`;
    const before = { review: 1, chapter: 2, item: 1, item_revision: 1, verdict: 1, chain: 1, thread: 1 };
    expect(rows(ctx, doomed)).toEqual(before);
    expect(counted(ctx, "SELECT count(*) AS n FROM blob")).toBe(2);
    expect(existsSync(join(ctx.home, "blobs", ownHash))).toBe(true);

    expect(await bad(remove(ctx, doomed))).toEqual({ status: 409, code: "invalid_action", message: "Only a settled review can be deleted. Settle it first." });
    expect(rows(ctx, doomed)).toEqual(before);

    await act(ctx, doomed, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    const heard: string[] = [];
    ctx.server.service.subscribe((event) => heard.push(event.kind));
    expect(await good(remove(ctx, doomed))).toEqual({ deleted: doomed });
    expect(heard).toEqual(["reviews"]);
    expect(rows(ctx, doomed)).toEqual({ review: 0, chapter: 0, item: 0, item_revision: 0, verdict: 0, chain: 0, thread: 0 });
    expect(rows(ctx, kept)).toEqual({ review: 1, chapter: 2, item: 1, item_revision: 1, verdict: 0, chain: 0, thread: 0 });
    expect(counted(ctx, "SELECT count(*) AS n FROM project")).toBe(1);
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"))).map((r) => r.id)).toEqual([kept]);
    expect(await bad(ui(ctx, "GET", `/v1/ui/reviews/${doomed}`))).toMatchObject({ status: 404, code: "not_found" });

    // The image only it used is gone, as a row and as a file. The one the other review shows is still served.
    const blob = (hash: string) => fetch(`${ctx.url}/v1/ui/blobs/${hash}`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` } });
    expect(counted(ctx, "SELECT count(*) AS n FROM blob WHERE hash = ?", ownHash)).toBe(0);
    expect(counted(ctx, "SELECT count(*) AS n FROM blob WHERE hash = ?", sharedHash)).toBe(1);
    expect(existsSync(join(ctx.home, "blobs", ownHash))).toBe(false);
    expect((await blob(ownHash)).status).toBe(404);
    const still = await blob(sharedHash);
    expect(still.status).toBe(200);
    expect(Buffer.from(await still.arrayBuffer()).equals(shared)).toBe(true);
    expect((await itemView(ctx, kept, "app-constants")).content.shots.map((s) => s.after)).toEqual([{ blob: sharedHash, name: "shared.png" }]);

    // Git and T3 are as they were: the thread's branch is there, and nothing was started or sent for the delete.
    expect(ctx.repo.sha(branch)).toBe(ctx.repo.sha("feature"));
    expect(ctx.bridge.started).toHaveLength(0);
    expect(ctx.bridge.sent).toEqual([]);
    expect(ctx.logged).toEqual([]);

    expect(await bad(remove(ctx, doomed))).toMatchObject({ status: 404, code: "not_found" });
  });

  const GONE = { review: 0, chapter: 0, item: 0, item_revision: 0, verdict: 0, chain: 0, thread: 0 };
  /** How many rows an image has, then whether its file is there. A stored image reads `[1, true]`. */
  const stored = (ctx: Ctx, hash: string): [number, boolean] => [counted(ctx, "SELECT count(*) AS n FROM blob WHERE hash = ?", hash), existsSync(join(ctx.home, "blobs", hash))];
  async function settled(ctx: Ctx, id: ReviewId): Promise<void> {
    await act(ctx, id, { kind: "settle", settled: true });
    await ctx.server.service.idle();
  }

  it("refuses the agent's token and leaves every row of the review, which the window's token then deletes", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await settled(ctx, id);
    const before = { review: 1, chapter: 2, item: 2, item_revision: 2, verdict: 0, chain: 0, thread: 0 };
    expect(rows(ctx, id)).toEqual(before);

    expect(await bad(call(ctx, ctx.agentToken, "DELETE", `/v1/ui/reviews/${id}`))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(rows(ctx, id)).toEqual(before);
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"))).map((r) => r.id)).toEqual([id]);

    expect(await good(remove(ctx, id))).toEqual({ deleted: id });
    expect(rows(ctx, id)).toEqual(GONE);
  });

  it("removes an image only an older revision of the deleted review names, and keeps one that only an older revision of another review names", async () => {
    const ctx = await setup();
    const own = await uploadImage(ctx, png(8, 6, [20, 120, 110]));
    const shared = await uploadImage(ctx, png(8, 6, [200, 40, 40]));
    const doomed = await pictured(ctx, { "own.png": own, "shared.png": shared });
    const kept = await pictured(ctx, { "shared.png": shared });
    // Each review's item is rewritten without its pictures, so only its first revision names them.
    for (const id of [doomed, kept]) {
      const files = { "review.json": manifest(id, undefined, ["app-constants"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "The pictures are gone." }) };
      expect(await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }))).toMatchObject({ created: [], changed: ["app-constants"] });
      const item = await itemView(ctx, id, "app-constants");
      expect([item.revision.n, item.content.shots, item.history.map((r) => r.n)]).toEqual([2, [], [1]]);
    }
    expect([stored(ctx, own), stored(ctx, shared)]).toEqual([
      [1, true],
      [1, true],
    ]);

    await settled(ctx, doomed);
    expect(await good(remove(ctx, doomed))).toEqual({ deleted: doomed });
    expect([stored(ctx, own), stored(ctx, shared)]).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(ctx.logged).toEqual([]);
  });

  it("logs an image file it can't remove, and deletes the review all the same", async () => {
    const ctx = await setup();
    const own = await uploadImage(ctx, png(8, 6, [20, 120, 110]));
    const doomed = await pictured(ctx, { "own.png": own });
    await settled(ctx, doomed);
    // A folder stands where the image's file was, which can't be removed as a file.
    const file = join(ctx.home, "blobs", own);
    rmSync(file);
    mkdirSync(file);

    expect(await good(remove(ctx, doomed))).toEqual({ deleted: doomed });
    expect(rows(ctx, doomed)).toEqual(GONE);
    expect(stored(ctx, own)).toEqual([0, true]);
    // The reason after the colon is the platform's own words.
    const said = `couldn't remove the image file ${own} of the deleted review ${doomed}: `;
    expect(ctx.logged.map((line) => line.slice(0, said.length))).toEqual([said]);
  });

  it("waits its turn behind a settle sent just before it and not awaited, and then deletes the review", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect(rows(ctx, id)).toEqual({ review: 1, chapter: 2, item: 2, item_revision: 2, verdict: 0, chain: 0, thread: 0 });
    const settling = ctx.server.service.act(id, { kind: "settle", settled: true });
    const deleting = ctx.server.service.deleteReview(id);
    expect(await deleting).toEqual({ ok: true, data: { deleted: id } });
    await settling;
    expect(rows(ctx, id)).toEqual(GONE);
  });

  it("answers not_found to a commit that waited on git while the user settled the review and deleted it, and writes nothing", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const id = await seeded(ctx);
    const files = { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) };
    const { basis } = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
    const held = slow.holdNext();
    const committing = agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files, basis });
    await held.asked;
    await settled(ctx, id);
    expect(await good(remove(ctx, id))).toEqual({ deleted: id });
    held.letGo();
    expect(await bad(committing)).toEqual({ status: 404, code: "not_found", message: `there is no review ${id}` });
    expect(rows(ctx, id)).toEqual(GONE);
  });

  it("refuses a commit that names an image a delete removed while the commit waited on git, and takes it once the image is uploaded again", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const shot = png(8, 6, [20, 120, 110]);
    const hash = await uploadImage(ctx, shot);
    // Only the settled review's words name the image.
    const doomed = await pictured(ctx, { "shot.png": hash });
    await settled(ctx, doomed);
    const other = await seeded(ctx);
    const files: Record<string, WireFile> = {
      "review.json": manifest(other, undefined, ["app-constants", "rename-helper"]),
      "items/app-constants/item.json": itemJson({ ...CONSTANTS, shots: [{ label: "The settings page", after: "shot.png" }] }),
      "items/app-constants/shot.png": { blob: hash as never },
    };
    const commit = () => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${other}/commit`, { thread: null, files });

    const held = slow.holdNext();
    const committing = commit();
    await held.asked;
    expect(await good(remove(ctx, doomed))).toEqual({ deleted: doomed });
    held.letGo();
    const refused = await committing;
    expect(refused.status).toBe(422);
    expect(!refused.result.ok && refused.result.error.code === "validation_failed" && refused.result.error.issues.map((i) => [i.code, i.message])).toEqual([
      ["missing_image", `image ${hash} was named but never uploaded; run the commit again`],
    ]);
    const unwritten = await itemView(ctx, other, "app-constants");
    expect([unwritten.revision.n, unwritten.content.shots, unwritten.history]).toEqual([1, [], []]);

    // The agent's next commit finds the image missing, uploads it again and is taken.
    expect(await good(agent<{ missing: string[] }>(ctx, "POST", "/v1/agent/blobs/missing", { hashes: [hash] }))).toEqual({ missing: [hash] });
    await uploadImage(ctx, shot);
    expect(await good(commit())).toMatchObject({ created: [], changed: ["app-constants"], unchanged: 0 });
    const written = await itemView(ctx, other, "app-constants");
    expect([written.revision.n, written.content.shots]).toEqual([2, [{ label: "The settings page", before: null, after: { blob: hash, name: "shot.png" }, same: false, note: null }]]);
    expect(stored(ctx, hash)).toEqual([1, true]);
  });

  it("refuses an import that names an image a delete removed while the import waited on git, makes no review, and takes it once the image is uploaded again", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const shot = png(8, 6, [20, 120, 110]);
    const hash = await uploadImage(ctx, shot);
    // Only the settled review's words name the image.
    const doomed = await pictured(ctx, { "shot.png": hash });
    await settled(ctx, doomed);
    const guide = {
      path: ctx.repo.root,
      title: "Feature Review Guide",
      base: "main",
      tip: "feature",
      files: {
        "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["app-constants"]),
        "items/app-constants/item.json": itemJson({ ...CONSTANTS, shots: [{ label: "The settings page", after: "shot.png" }] }),
        "items/app-constants/shot.png": { blob: hash },
      },
    };
    const importing = () => agent<ImportResult>(ctx, "POST", "/v1/agent/import", guide);
    const reviews = async () => (await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"))).map((r) => r.id);

    const held = slow.holdNextResolve();
    const waiting = importing();
    await held.asked;
    expect(await good(remove(ctx, doomed))).toEqual({ deleted: doomed });
    held.letGo();
    const refused = await waiting;
    expect(refused.status).toBe(422);
    expect(!refused.result.ok && refused.result.error.code === "validation_failed" && refused.result.error.issues.map((i) => [i.code, i.message])).toEqual([
      ["missing_image", `image ${hash} was named but never uploaded; run the commit again`],
    ]);
    expect(await reviews()).toEqual([]);
    expect(stored(ctx, hash)).toEqual([0, false]);

    // The image is uploaded again, and the same guide comes in as a review.
    await uploadImage(ctx, shot);
    const imported = await good(importing());
    expect(imported).toMatchObject({ items: 1, approved: 0, requests: 0, comments: 0 });
    expect(await reviews()).toEqual([imported.review.id]);
    expect((await itemView(ctx, imported.review.id, "app-constants")).content.shots).toEqual([{ label: "The settings page", before: null, after: { blob: hash, name: "shot.png" }, same: false, note: null }]);
    expect(stored(ctx, hash)).toEqual([1, true]);
  });
});
