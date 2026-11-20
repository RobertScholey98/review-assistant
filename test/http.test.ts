import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { readApi } from "../src/server/appData";
import { startServer, type RunningServer } from "../src/server/index";
import type {
  AgentContext,
  CommitResult,
  FileDiff,
  ImportResult,
  ItemView,
  NewReviewResult,
  PullResult,
  RepoInfo,
  Result,
  ReviewId,
  ReviewListing,
  ReviewView,
  RobAction,
  ThreadId,
  WireFile,
} from "../src/core/types";
import type { UiPrefs } from "../src/core/prefs";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeReviewedRepo, png, sha256, tempDir, until, type TestRepo } from "./helpers";

type Ctx = { repo: TestRepo; bridge: FakeBridge; server: RunningServer; agentToken: string; url: string };

const open: RunningServer[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
});
afterAll(disposeTemps);

async function setup(): Promise<Ctx> {
  const repo = makeReviewedRepo();
  const home = tempDir("review-home-");
  const bridge = new FakeBridge();
  // T3 makes a worktree's branch when it starts the thread; the fake does the same so git has something to read.
  bridge.onStart = (input) => {
    if (input.worktree !== null) git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
  };
  const server = await startServer({ home, bridge, trackerMs: 0 });
  open.push(server);
  const api = readApi(home);
  if (api === null) throw new Error("the server wrote no api.json");
  return { repo, bridge, server, agentToken: api.agentToken, url: `http://127.0.0.1:${server.port}` };
}

async function call<T>(ctx: Ctx, token: string, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; result: Result<T> }> {
  const res = await fetch(`${ctx.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}
const agent = <T>(ctx: Ctx, method: "GET" | "POST", path: string, body?: unknown) => call<T>(ctx, ctx.agentToken, method, path, body);
const ui = <T>(ctx: Ctx, method: "GET" | "POST", path: string, body?: unknown) => call<T>(ctx, ctx.server.uiToken, method, path, body);

async function good<T>(pending: Promise<{ status: number; result: Result<T> }>): Promise<T> {
  const { result } = await pending;
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}${"issues" in result.error ? `\n${result.error.issues.map((i) => `${i.file}: ${i.message}`).join("\n")}` : ""}`);
  return result.data;
}
async function bad(pending: Promise<{ status: number; result: Result<unknown> }>): Promise<{ status: number; code: string; message: string }> {
  const { status, result } = await pending;
  if (result.ok) throw new Error("expected the request to be refused");
  return { status, code: result.error.code, message: result.error.message };
}

const act = (ctx: Ctx, id: ReviewId, action: RobAction) => good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action));
const view = (ctx: Ctx, id: ReviewId) => good(ui<ReviewView>(ctx, "GET", `/v1/ui/reviews/${id}`));
const itemView = (ctx: Ctx, id: ReviewId, item: string) => good(ui<ItemView>(ctx, "GET", `/v1/ui/reviews/${id}/items/${item}`));
/** Looks at T3 and git now, as the tracker's tick and the window's check do. */
async function refresh(ctx: Ctx, id: ReviewId): Promise<ReviewView> {
  await ctx.server.service.tick();
  return act(ctx, id, { kind: "check" });
}

async function uploadImage(ctx: Ctx, bytes: Buffer, mime = "image/png"): Promise<string> {
  const hash = sha256(bytes);
  const res = await fetch(`${ctx.url}/v1/agent/blobs/${hash}`, { method: "POST", headers: { authorization: `Bearer ${ctx.agentToken}`, "content-type": mime }, body: new Uint8Array(bytes) });
  expect(((await res.json()) as Result<unknown>).ok).toBe(true);
  return hash;
}

const manifest = (id: string, chapters = [{ n: 1, title: "Core", blurb: "The app's own code." }, { n: 2, title: "Docs", blurb: "What is written down." }], items: string[] = []): WireFile => ({
  text: JSON.stringify({ format: 1, review: id, chapters, items }),
});
const itemJson = (fields: Record<string, unknown>): WireFile => ({ text: JSON.stringify({ chapter: 1, summary: "What changed.", ...fields }) });

const CONSTANTS = { title: "Constants grow a fourth", files: ["src/app.ts", "src/added.ts"], visible: true };
const RENAME = { title: "The helper's file is renamed", files: ["src/new-name.ts"] };

/** A review of `feature` against `main` with two items, written by an agent with no thread. */
async function seeded(ctx: Ctx, thread: ThreadId | null = null): Promise<ReviewId> {
  const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread, path: ctx.repo.root }));
  const id = made.review.id;
  await good(
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread,
      files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
    }),
  );
  return id;
}

describe("the server's guards", () => {
  it("answers health to anyone, and keeps agent and window routes behind their own tokens", async () => {
    const ctx = await setup();
    const health = (await (await fetch(`${ctx.url}/health`)).json()) as Result<{ pid: number }>;
    expect(health.ok && health.data.pid).toBe(process.pid);
    expect(await bad(call(ctx, "wrong", "GET", "/v1/agent/reviews"))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(await bad(call(ctx, ctx.server.uiToken, "GET", "/v1/agent/reviews"))).toMatchObject({ status: 401 });
    expect(await bad(call(ctx, ctx.agentToken, "GET", "/v1/ui/reviews"))).toMatchObject({ status: 401 });
    expect(await bad(ui(ctx, "GET", "/v1/ui/nope"))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "GET", "/v1/ui/reviews/not-an-id"))).toMatchObject({ status: 404, code: "not_found" });
    expect(await bad(ui(ctx, "GET", "/v1/ui/reviews/r_missing1"))).toMatchObject({ status: 404, code: "not_found" });
  });

  it("refuses another Host and another Origin", async () => {
    const ctx = await setup();
    const withHeaders = (headers: Record<string, string>) =>
      new Promise<number>((done, reject) => {
        const req = request({ host: "127.0.0.1", port: ctx.server.port, path: "/health", headers }, (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
    expect(await withHeaders({ host: "evil.example" })).toBe(401);
    expect(await withHeaders({ host: `127.0.0.1:${ctx.server.port}`, origin: "http://evil.example" })).toBe(401);
    expect(await withHeaders({ host: `localhost:${ctx.server.port}`, origin: `http://localhost:${ctx.server.port}` })).toBe(200);
  });
});

describe("an agent writes a review and the window reads it", () => {
  it("goes from an empty review to chapters, items, files and images", async () => {
    const ctx = await setup();
    const thread = ctx.bridge.add("5a000000-0000-4000-8000-0000000000aa", { title: "Review the feature branch" });
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: " Feature work ", base: "main", tip: "feature", thread, path: `${ctx.repo.root}/src` }));
    const id = made.review.id;
    expect(made.review).toMatchObject({ title: "Feature work", base: "main", tip: "feature", archivedAt: null });
    expect(made.thread).toBe(1);

    const empty = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
    expect(Object.keys(empty.files).sort()).toEqual([".gitignore", "GUIDE.md", "review.json"]);
    expect(empty.items).toEqual([]);

    // An image is posted to its own hash, and nothing else is taken under that name.
    const shot = png(8, 6, [20, 120, 110]);
    const wrong = await fetch(`${ctx.url}/v1/agent/blobs/${"0".repeat(64)}`, { method: "POST", headers: { authorization: `Bearer ${ctx.agentToken}`, "content-type": "image/png" }, body: new Uint8Array(shot) });
    expect(wrong.status).toBe(400);
    const hash = sha256(shot);
    expect(await good(agent<{ missing: string[] }>(ctx, "POST", "/v1/agent/blobs/missing", { hashes: [hash] }))).toEqual({ missing: [hash] });

    const files: Record<string, WireFile> = {
      "review.json": manifest(id, undefined, ["rename-helper", "app-constants"]),
      "items/app-constants/item.json": itemJson({ ...CONSTANTS, shots: [{ label: "The settings page", after: "after.png" }], pros: ["One more constant."], tests: [{ file: "src/app.test.ts", name: "exports d", proves: "d is there." }] }),
      "items/app-constants/after.png": { blob: hash as never },
      "items/rename-helper/item.json": itemJson(RENAME),
    };
    // Named but not uploaded yet: the commit says so, and writes nothing.
    const early = await agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files });
    expect(early.status).toBe(422);
    expect(!early.result.ok && early.result.error.code === "validation_failed" && early.result.error.issues.map((i) => i.code)).toEqual(["missing_image"]);
    await uploadImage(ctx, shot);
    expect(await good(agent<{ missing: string[] }>(ctx, "POST", "/v1/agent/blobs/missing", { hashes: [hash] }))).toEqual({ missing: [] });

    const dry = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread, files }));
    expect(dry).toMatchObject({ created: ["app-constants", "rename-helper"], changed: [], unchanged: 0, chapters: true });
    expect((await view(ctx, id)).items).toEqual([]);
    const committed = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files, note: "First chapter" }));
    expect(committed).toMatchObject({ created: ["app-constants", "rename-helper"], changed: [], unchanged: 0, chapters: true, warnings: [] });
    const again = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files }));
    expect(again).toMatchObject({ created: [], changed: [], unchanged: 2, chapters: false });

    const v = await view(ctx, id);
    expect(v.git).toEqual({ kind: "ok", baseSha: ctx.repo.sha("main"), tipSha: ctx.repo.sha("feature"), mergeBase: ctx.repo.sha("main") });
    expect(v.project.name).toBe(ctx.repo.root.split(/[\\/]/).pop());
    expect(v.chapters).toEqual([
      { n: 1, title: "Core", blurb: "The app's own code.", ready: true, files: 3 },
      { n: 2, title: "Docs", blurb: "What is written down.", ready: false, files: 0 },
    ]);
    // review.json's order, not the folders'.
    expect(v.items.map((i) => i.id)).toEqual(["rename-helper", "app-constants"]);
    expect(v.items[1]).toMatchObject({ chapter: 1, title: "Constants grow a fourth", visible: true, ruling: "not-ruled", approval: { state: "none" }, freshness: "current", threads: [], status: "none", files: 2 });
    expect(v.files.map((f) => [f.path, f.status, f.items])).toEqual([
      ["legacy.txt", "deleted", []],
      ["src/added.ts", "added", ["app-constants"]],
      ["src/app.ts", "modified", ["app-constants"]],
      ["src/new-name.ts", "renamed", ["rename-helper"]],
    ]);
    expect(v.tally).toEqual({ total: 2, approved: 0, stale: 0, inThread: 0, none: 2 });
    expect(v.tipCheckout?.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
    expect(v.threads.map((t) => [t.n, t.scope, t.message, t.title, t.revisions])).toEqual([[1, { kind: "review", purpose: "generate" }, null, "Review the feature branch", 2]]);

    const item = await itemView(ctx, id, "app-constants");
    expect(item.content.shots).toEqual([{ label: "The settings page", before: null, after: { blob: hash, name: "after.png" }, same: false, note: null }]);
    expect(item.revision).toMatchObject({ n: 1, thread: 1, note: "First chapter" });
    expect(item.history).toEqual([]);
    expect(item.files).toEqual([
      { path: "src/app.ts", change: { path: "src/app.ts", added: 2, removed: 1, status: "modified", binary: false, from: null } },
      { path: "src/added.ts", change: { path: "src/added.ts", added: 1, removed: 0, status: "added", binary: false, from: null } },
    ]);
    expect(item.draft).toBe("");

    const image = await fetch(`${ctx.url}/v1/ui/blobs/${hash}`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` } });
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer()).equals(shot)).toBe(true);
    expect((await fetch(`${ctx.url}/v1/ui/blobs/${hash}`)).status).toBe(401);

    const diff = await good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/app.ts")}`));
    expect(diff).toMatchObject({ path: "src/app.ts", from: "main", to: "feature" });
    expect(diff.text).toContain("+export const d = 4;");
    expect((await good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/new-name.ts")}`))).text).toBeNull();
    expect(await bad(ui(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=README.md`))).toMatchObject({ status: 404 });

    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${thread}`));
    expect(context.thread).toEqual({ n: 1, scope: { kind: "review", purpose: "generate" }, mode: "tip", branch: "feature", message: null });
    expect(context.uncovered).toEqual(["legacy.txt"]);
    expect(context.items.map((i) => i.id)).toEqual(["rename-helper", "app-constants"]);
    expect(context.item).toBeNull();
    expect(context.next).toEqual([`review note ${id} "<what you are doing>"`, `review pull ${id}`, `review commit ${id} --note "<what you wrote>"`]);

    // One item pulled, rewritten and committed leaves the other alone.
    const one = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    expect(one.items).toEqual(["rename-helper"]);
    expect(Object.keys(one.files).filter((p) => p.startsWith("items/"))).toEqual(["items/rename-helper/item.json"]);
    const rewritten = { ...one.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name.", files: ["src/new-name.ts", "README.md"] }) };
    const second = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: rewritten }));
    expect(second).toMatchObject({ created: [], changed: ["rename-helper"], unchanged: 0, chapters: false });
    expect(second.warnings.map((w) => [w.code, w.file])).toEqual([["file_not_in_diff", "items/rename-helper/item.json"]]);
    const renamed = await itemView(ctx, id, "rename-helper");
    expect(renamed.content.summary).toBe("The helper moved to a clearer name.");
    expect(renamed.revision).toMatchObject({ n: 2, thread: null });
    expect(renamed.history.map((r) => r.n)).toEqual([1]);
    expect(renamed.files[1]).toEqual({ path: "README.md", change: null });

    // A chapter can't go while an item is in it, and an item can be removed.
    const dropped = await agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, [{ n: 2, title: "Docs", blurb: "" }]) } });
    expect(dropped.status).toBe(422);
    expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }))).toEqual({ removed: ["rename-helper"] });
    expect((await view(ctx, id)).items.map((i) => i.id)).toEqual(["app-constants"]);
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }))).toMatchObject({ status: 404 });

    const listed = await good(agent<ReviewListing[]>(ctx, "GET", `/v1/agent/reviews?path=${encodeURIComponent(ctx.repo.root)}`));
    expect(listed.map((r) => [r.id, r.tally.total, r.generating])).toEqual([[id, 1, false]]);
  });

  it("refuses a review of something that isn't there", async () => {
    const ctx = await setup();
    const body = { title: "T", base: "main", tip: "feature", thread: null, path: ctx.repo.root };
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, tip: "no-such-branch" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, base: "--all" }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, path: tempDir("review-plain-") }))).toMatchObject({ status: 404, code: "not_found" });
    expect(await bad(agent(ctx, "POST", "/v1/agent/reviews", { ...body, title: "  " }))).toMatchObject({ status: 400 });
  });
});

describe("Rob's verdicts follow the code", () => {
  it("turns an approval stale and an item's words behind when its files change", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const approved = await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    expect(approved.items.map((i) => [i.id, i.approval.state, i.status])).toEqual([
      ["app-constants", "approved", "approved"],
      ["rename-helper", "none", "none"],
    ]);
    expect(approved.tally).toMatchObject({ approved: 1, none: 1 });

    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");
    const moved = await refresh(ctx, id);
    expect(moved.items.map((i) => [i.id, i.approval.state, i.freshness, i.status])).toEqual([
      ["app-constants", "stale", "behind", "stale"],
      ["rename-helper", "none", "current", "none"],
    ]);
    expect(moved.tally).toMatchObject({ approved: 0, stale: 1, none: 1 });

    expect((await act(ctx, id, { kind: "approve", item: "app-constants" as never })).items[0]?.approval.state).toBe("approved");
    expect((await act(ctx, id, { kind: "unapprove", item: "app-constants" as never })).items[0]?.approval.state).toBe("none");
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "approve", item: "no-such-item" }))).toMatchObject({ status: 404 });
  });

  it("keeps a draft, renames, re-points and archives a review", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await act(ctx, id, { kind: "set_draft", item: "app-constants" as never, text: "Why 20?" });
    expect((await itemView(ctx, id, "app-constants")).draft).toBe("Why 20?");
    expect((await act(ctx, id, { kind: "rename", title: "Feature, take two" })).review.title).toBe("Feature, take two");
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "set_refs", base: "main", tip: "gone" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    git(ctx.repo.root, "branch", "feature-2", "feature");
    const repointed = await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
    expect(repointed.review.tip).toBe("feature-2");
    expect(repointed.tipCheckout).toBeNull();
    expect((await act(ctx, id, { kind: "archive", archived: true })).review.archivedAt).not.toBeNull();
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.archivedAt).not.toBeNull();
    expect((await act(ctx, id, { kind: "archive", archived: false })).review.archivedAt).toBeNull();
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "explode" }))).toMatchObject({ status: 400, code: "usage" });
  });
});

describe("a thread from an item", () => {
  it("runs in its own worktree from start to merge, and the item shows it live", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const starting = await act(ctx, id, { kind: "start_thread", scope: { kind: "item", item: "app-constants" as never }, message: "  Why is b 20? Make it 42.  ", mode: "worktree" });
    expect(starting.threads).toHaveLength(1);
    await ctx.server.service.idle();

    const branch = `review/${id}/app-constants-1`;
    const [start] = ctx.bridge.started;
    expect(start?.cwd.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
    expect(start?.worktree).toEqual({ base: "feature", branch });
    expect(start?.title).toBe("Constants grow a fourth");
    expect(start?.message.split("\n").slice(0, 4)).toEqual([`[review] review ${id} · thread 1 · item app-constants`, "Why is b 20? Make it 42.", "", `Handle with the use-review skill: run \`review context ${id}\`.`]);
    expect(start?.message).toContain("If `review` is not on your PATH");
    expect(start?.message).toContain("Set REVIEW_HOME=");
    const t3 = start!.thread;

    let v = await view(ctx, id);
    expect(v.threads[0]).toMatchObject({ n: 1, scope: { kind: "item", item: "app-constants" }, thread: t3, message: "Why is b 20? Make it 42.", mode: "worktree", branch, phase: { kind: "queued" }, open: true, revisions: 0 });
    expect(v.threads[0]?.work).toEqual({ branch, state: "empty", ahead: 0, files: [] });
    expect(v.items[0]).toMatchObject({ id: "app-constants", threads: [{ n: 1, phase: "queued" }], status: "working" });
    expect(v.tally).toMatchObject({ inThread: 1, none: 1 });
    expect(v.defaultMode).toBe("worktree");

    ctx.bridge.startRun(t3, "run:1");
    v = await refresh(ctx, id);
    expect(v.threads[0]?.phase).toEqual({ kind: "working" });
    ctx.bridge.ask(t3);
    v = await refresh(ctx, id);
    expect(v.threads[0]?.phase).toEqual({ kind: "asking" });
    expect(v.items[0]?.status).toBe("asking");

    // The agent says what it is doing, changes the code on its branch, and rewrites the item's words.
    const note = await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/notes`, { thread: t3, item: null, text: "  Running the\nunit tests " }));
    expect(note).toMatchObject({ seq: 1, text: "Running the unit tests" });
    expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/notes`, { thread: null, item: null, text: "x" }))).toMatchObject({ status: 400 });
    const tree = ctx.repo.worktree(branch);
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 42;\nexport const c = 3;\nexport const d = 4;\n", tree);
    ctx.repo.commit("b is 42", tree);

    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${t3}`));
    expect(context.thread).toEqual({ n: 1, scope: { kind: "item", item: "app-constants" }, mode: "worktree", branch, message: "Why is b 20? Make it 42." });
    expect(context.item).toMatchObject({ id: "app-constants", chapter: 1, freshness: "current" });
    expect(context.next).toEqual([`review note ${id} "<what you are doing>"`, `review pull ${id} --item app-constants`, `review commit ${id} --note "<what changed>"`]);

    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=app-constants`));
    const rewrite = await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: t3,
        note: "b is 42",
        files: { ...pulled.files, "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "b is 42 now, the answer." }), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "Also touched." }) },
      }),
    );
    expect(rewrite.changed).toEqual(["app-constants", "rename-helper"]);
    expect(rewrite.warnings.map((w) => [w.code, w.file])).toEqual([["out_of_scope", "items/rename-helper/item.json"]]);

    ctx.bridge.reply(t3, "b is 42 on my branch, and the item says so.");
    ctx.bridge.endRun(t3);
    v = await refresh(ctx, id);
    const live = v.threads[0]!;
    expect(live.phase).toEqual({ kind: "replied" });
    expect(live.messages).toEqual([
      { role: "user", text: "Why is b 20? Make it 42.", truncated: false },
      { role: "assistant", text: "b is 42 on my branch, and the item says so.", truncated: false },
    ]);
    expect(live.notes.map((n) => n.text)).toEqual(["Running the unit tests"]);
    expect(live.revisions).toBe(2);
    expect(live.work).toMatchObject({ branch, state: "ahead", ahead: 1 });
    expect(live.work?.files).toEqual([{ path: "src/app.ts", added: 1, removed: 1, status: "modified", binary: false, from: null }]);
    // Its words describe the branch, which the tip doesn't have yet.
    expect(v.items.map((i) => [i.id, i.freshness, i.status])).toEqual([
      ["app-constants", "pending", "replied"],
      ["rename-helper", "current", "none"],
    ]);
    const item = await itemView(ctx, id, "app-constants");
    expect(item.revision).toMatchObject({ n: 2, thread: 1, note: "b is 42" });
    expect(item.threads.map((t) => t.n)).toEqual([1]);

    const pending = await good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/app.ts")}&thread=1`));
    expect(pending).toMatchObject({ from: "feature", to: branch });
    expect(pending.text).toContain("+export const b = 42;");
    expect(pending.text).toContain("-export const b = 20;");

    // A follow-up waits as the thread's next turn.
    v = await act(ctx, id, { kind: "send", thread: 1 as never, message: "Now merge it." });
    expect(ctx.bridge.sent).toEqual([{ thread: t3, message: "Now merge it." }]);
    expect(v.threads[0]?.phase).toEqual({ kind: "queued" });
    ctx.bridge.startRun(t3, "run:2");
    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
    ctx.bridge.reply(t3, "Merged.");
    ctx.bridge.endRun(t3);
    v = await refresh(ctx, id);
    expect(v.threads[0]?.work).toEqual({ branch, state: "merged", ahead: 0, files: [] });
    expect(v.items[0]).toMatchObject({ id: "app-constants", freshness: "current", status: "replied" });

    // Approving is Rob saying he is done with it: the thread that has replied closes.
    v = await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    expect(v.threads[0]).toMatchObject({ open: false, phase: { kind: "closed" } });
    expect(v.items[0]).toMatchObject({ approval: { state: "approved" }, threads: [], status: "approved" });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "send", thread: 1, message: "more" }))).toMatchObject({ status: 409, code: "invalid_action" });
    v = await act(ctx, id, { kind: "reopen_thread", thread: 1 as never });
    expect(v.threads[0]).toMatchObject({ open: true, phase: { kind: "replied" } });
    v = await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    expect(v.threads[0]?.closedAt).not.toBeNull();
  });

  it("says its words still hold when the agent commits its own item unchanged", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write("src/added.ts", "export const added = 'yes';\n");
    ctx.repo.commit("added says yes");
    expect((await refresh(ctx, id)).items[0]?.freshness).toBe("behind");
    await act(ctx, id, { kind: "start_thread", scope: { kind: "item", item: "app-constants" as never }, message: "Is this still right?", mode: "tip" });
    await ctx.server.service.idle();
    const t3 = ctx.bridge.started[0]!.thread;
    expect(ctx.bridge.started[0]?.worktree).toBeNull();
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=app-constants`));
    // Another thread's commit of the same unchanged item proves nothing about it.
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: pulled.files }));
    expect((await refresh(ctx, id)).items[0]?.freshness).toBe("behind");
    const same = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: t3, files: pulled.files }));
    expect(same).toMatchObject({ changed: [], unchanged: 1 });
    const v = await refresh(ctx, id);
    expect(v.items[0]?.freshness).toBe("current");
    expect(v.threads[0]).toMatchObject({ mode: "tip", branch: "feature", work: null });
    expect((await itemView(ctx, id, "app-constants")).revision.n).toBe(1);
  });

  it("shows a start that failed, a thread that is busy when Rob approves, and one T3 lost", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const item = { kind: "item", item: "rename-helper" } as const;
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "start_thread", scope: item, message: "   ", mode: "worktree" }))).toMatchObject({ status: 400 });

    ctx.bridge.startMode = "fail";
    await act(ctx, id, { kind: "start_thread", scope: item as never, message: "Rename it back.", mode: "worktree" });
    await ctx.server.service.idle();
    let v = await view(ctx, id);
    expect(v.threads[0]).toMatchObject({ thread: null, phase: { kind: "start_failed", error: "t3 did not answer within 15 s" }, work: null });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", status: "failed" });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "send", thread: 1, message: "hello" }))).toMatchObject({ status: 409 });

    ctx.bridge.startMode = "deliver";
    await act(ctx, id, { kind: "retry_start", thread: 1 as never });
    await ctx.server.service.idle();
    v = await view(ctx, id);
    expect(v.threads[0]?.phase).toEqual({ kind: "queued" });
    const t3 = ctx.bridge.started[0]!.thread;

    // A thread mid-run stays open through an approval.
    ctx.bridge.startRun(t3, "run:1");
    await refresh(ctx, id);
    v = await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
    expect(v.threads[0]).toMatchObject({ open: true, phase: { kind: "working" } });
    expect(v.items[1]).toMatchObject({ approval: { state: "approved" }, status: "working" });

    ctx.bridge.thread(t3).missing = true;
    v = await refresh(ctx, id);
    expect(v.threads[0]?.phase).toEqual({ kind: "lost" });
    ctx.bridge.thread(t3).missing = false;
    ctx.bridge.snapshotFails = true;
    v = await refresh(ctx, id);
    // T3 not answering is not the thread being gone: the last phase seen stands, with the reason beside it.
    expect(v.threads[0]).toMatchObject({ phase: { kind: "lost" }, checkError: "t3 did not answer within 15 s" });
    ctx.bridge.snapshotFails = false;
    v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "working" }, checkError: null });
  });

  it("offers the tip branch only when a checkout has it out", async () => {
    const ctx = await setup();
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Backwards", base: "feature", tip: "main", thread: null, path: ctx.repo.root }));
    const v = await view(ctx, made.review.id);
    expect(v.tipCheckout).toBeNull();
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${made.review.id}/actions`, { kind: "start_thread", scope: { kind: "review", purpose: "general" }, message: "Look at this.", mode: "tip" }))).toMatchObject({
      status: 409,
      code: "invalid_action",
    });
    await act(ctx, made.review.id, { kind: "start_thread", scope: { kind: "review", purpose: "cover" }, message: "", mode: "worktree" });
    await ctx.server.service.idle();
    expect(ctx.bridge.started[0]?.worktree).toEqual({ base: "main", branch: `review/${made.review.id}/cover-1` });
    expect(ctx.bridge.started[0]?.title).toBe("Cover new changes: Backwards");
  });

  it("starts from a checkout T3 knows when the repo is bare with its worktrees beside it", async () => {
    const ctx = await setup();
    // The layout: project/.bare holds the repo, project/.git points at it, and each branch is a folder beside it.
    const project = join(tempDir("review-bare-"), "shop");
    mkdirSync(project);
    git(project, "clone", "-q", "--bare", ctx.repo.root, ".bare");
    writeFileSync(join(project, ".git"), "gitdir: ./.bare\n");
    git(project, "worktree", "add", "-q", "main", "main");
    git(project, "worktree", "add", "-q", "feature", "feature");
    // T3 has the main checkout as its project, and has never heard of the bare folder.
    ctx.bridge.projects = [join(project, "main")];

    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Bare", base: "main", tip: "feature", thread: null, path: join(project, "feature") }));
    const v = await view(ctx, made.review.id);
    expect(v.project.name).toBe("shop");
    expect(v.git.kind).toBe("ok");
    expect(v.files.map((f) => f.path)).toContain("src/added.ts");
    expect(v.tipCheckout).toBe(join(project, "feature"));

    await act(ctx, made.review.id, { kind: "start_thread", scope: { kind: "review", purpose: "general" }, message: "Look at this.", mode: "worktree" });
    await ctx.server.service.idle();
    expect(ctx.bridge.tried).toEqual([join(project, ".bare"), join(project, "main")]);
    expect(ctx.bridge.started[0]?.cwd).toBe(join(project, "main"));
    expect((await view(ctx, made.review.id)).threads[0]?.phase.kind).toBe("queued");

    // The next start goes straight to the folder that worked.
    await act(ctx, made.review.id, { kind: "start_thread", scope: { kind: "review", purpose: "general" }, message: "And this.", mode: "worktree" });
    await ctx.server.service.idle();
    expect(ctx.bridge.tried.slice(2)).toEqual([join(project, "main")]);

    // With no folder T3 knows, the start fails and says what to do.
    ctx.bridge.projects = [];
    const fresh = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Unknown", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    await act(ctx, fresh.review.id, { kind: "start_thread", scope: { kind: "review", purpose: "general" }, message: "Hello.", mode: "worktree" });
    await ctx.server.service.idle();
    const phase = (await view(ctx, fresh.review.id)).threads[0]?.phase;
    expect(phase?.kind).toBe("start_failed");
    expect(phase?.kind === "start_failed" ? phase.error : "").toMatch(/^T3 has no project for .+\. Add one of its folders, such as .+, as a project in T3 Code\.$/);
  });
});

describe("the window's own routes", () => {
  it("starts the thread that writes a new review", async () => {
    const ctx = await setup();
    const info = await good(ui<RepoInfo>(ctx, "GET", `/v1/ui/repo?path=${encodeURIComponent(`${ctx.repo.root}/src`)}`));
    expect(info).toMatchObject({ current: "feature", defaultBase: "main" });
    expect(info.root.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
    expect(await bad(ui(ctx, "GET", `/v1/ui/repo?path=${encodeURIComponent(tempDir("review-plain-"))}`))).toMatchObject({ status: 404 });

    const input = { path: ctx.repo.root, title: "Feature work", base: "main", tip: "feature", instructions: "Mind the rename." };
    expect(await bad(ui(ctx, "POST", "/v1/ui/reviews", { ...input, tip: "gone" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    const { review } = await good(ui<{ review: ReviewId }>(ctx, "POST", "/v1/ui/reviews", input));
    await ctx.server.service.idle();
    const [start] = ctx.bridge.started;
    // The project folder has the tip out, so the thread that only writes words runs there.
    expect(start?.worktree).toBeNull();
    expect(start?.title).toBe("Write the review: Feature work");
    expect(start?.message.split("\n").slice(0, 2)).toEqual([`[review] review ${review} · thread 1 · generate`, "Mind the rename."]);
    const [listing] = await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"));
    expect(listing).toMatchObject({ id: review, title: "Feature work", generating: true, threads: { working: 1, attention: 0 } });
    expect(listing?.projectName).toBe(ctx.repo.root.split(/[\\/]/).pop());
    expect(await bad(ui(ctx, "POST", "/v1/ui/pick-folder"))).toMatchObject({ status: 503, code: "unavailable" });
  });

  it("imports a published guide as a new review, with its verdicts", async () => {
    const ctx = await setup();
    const result = await good(
      agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
        path: ctx.repo.root,
        title: "Feature Review Guide",
        base: "main",
        tip: "feature",
        // The guide was written against an older commit than the tip has now.
        describedAt: ctx.repo.sha("main"),
        files: {
          "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["notes", "app-constants"]),
          "items/app-constants/item.json": itemJson(CONSTANTS),
          "items/notes/item.json": itemJson({ title: "The notes stay", files: ["docs/notes.md"] }),
        },
        verdicts: [
          { item: "app-constants", state: "approved", note: "" },
          { item: "notes", state: "changes", note: "Say more here." },
          { item: "not-in-the-guide", state: "approved", note: "" },
        ],
      }),
    );
    expect(result).toMatchObject({ items: 2, approved: 1, drafts: 1 });
    const v = await view(ctx, result.review.id);
    expect(v.items.map((i) => [i.id, i.approval.state, i.freshness])).toEqual([
      ["notes", "none", "current"],
      // Approved in the guide, and its files have changed since the commit the guide described.
      ["app-constants", "stale", "behind"],
    ]);
    expect((await itemView(ctx, result.review.id, "notes")).draft).toBe("Say more here.");
    expect((await itemView(ctx, result.review.id, "app-constants")).revision).toMatchObject({ n: 1, thread: null, note: "Imported from the published guide" });
  });

  it("remembers preferences, and the composer's mode once a thread has started", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect(await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"))).toMatchObject({ panes: { sidebar: null, viewer: null }, threadMode: "worktree", settings: { theme: "system" } });
    const saved = await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 }, diff: { layout: "unified", wrap: true }, settings: { theme: "dark" } }));
    expect(saved).toMatchObject({ panes: { sidebar: null, viewer: 640 }, diff: { layout: "unified", wrap: true }, settings: { theme: "dark", skillUpdate: true } });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: "wide" } }))).toMatchObject({ status: 400 });
    await act(ctx, id, { kind: "start_thread", scope: { kind: "review", purpose: "general" }, message: "A word about the whole thing.", mode: "tip" });
    await ctx.server.service.idle();
    expect((await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"))).threadMode).toBe("tip");
    expect((await view(ctx, id)).defaultMode).toBe("tip");
    expect((await good(ui<{ version: string; cli: string; skill: unknown }>(ctx, "GET", "/v1/ui/about"))).skill).toBeNull();
  });

  it("notices a commit on the tip of a review the window has open, without being asked", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const heard: string[] = [];
    ctx.server.service.subscribe((event) => heard.push(event.kind === "review" ? event.review : "reviews"));
    const settle = () => new Promise((r) => setTimeout(r, 0));
    // Only the clock is faked: the tracker looks for a moved branch at most every few seconds.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await view(ctx, id);
      await ctx.server.service.tick();
      await settle();
      heard.length = 0;
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      await settle();
      expect(heard).toEqual([]);

      ctx.repo.write("src/added.ts", "export const added = 'moved';\n");
      ctx.repo.commit("the tip moves");
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      await settle();
      expect(heard).toContain(id);
    } finally {
      vi.useRealTimers();
    }
    expect((await view(ctx, id)).items[0]?.freshness).toBe("behind");
  });

  it("tells the window when a review changes", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const abort = new AbortController();
    const res = await fetch(`${ctx.url}/v1/ui/events`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` }, signal: abort.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let heard = "";
    const listen = (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) return;
        heard += decoder.decode(value, { stream: true });
      }
    })();
    await until(() => heard.includes(": connected"), "the stream to open");
    await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    await until(() => heard.includes("event: reviews") && heard.includes(`event: review\ndata: ${JSON.stringify({ review: id })}`), "the review's event");
    abort.abort();
    await listen;
    expect((await fetch(`${ctx.url}/v1/ui/events`)).status).toBe(401);
  });
});
