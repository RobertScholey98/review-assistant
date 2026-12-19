import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Git, type Repo, type Worktree } from "../src/core/git";
import { Coverage } from "../src/core/coverage";
import { cliPath, dbFile, readApi } from "../src/server/appData";
import type { OpenEditor } from "../src/server/editor";
import { startServer, type RunningServer } from "../src/server/index";
import type {
  AgentContext,
  ChainAnchor,
  ChainN,
  CommitResult,
  FileChange,
  FileDiff,
  GitState,
  ImportResult,
  ItemId,
  ItemView,
  NewReviewResult,
  PullResult,
  RepoInfo,
  Result,
  ReviewId,
  ReviewListing,
  ReviewView,
  RoundN,
  UserAction,
  ThreadId,
  ThreadMode,
  ThreadN,
  ThreadScope,
  TrailedCommit,
  WireFile,
} from "../src/core/types";
import { NOTHING_WAITING, QUIET_POLLS, threadBranch, threadTitle } from "../src/core/machines";
import type { UiPrefs } from "../src/core/prefs";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeReviewedRepo, png, sha256, tempDir, until, type TestRepo } from "./helpers";

/** `logged` takes each line the service logs. */
type Ctx = { repo: TestRepo; home: string; bridge: FakeBridge; logged: string[]; server: RunningServer; agentToken: string; url: string };

/** What the window asked VS Code to open, in order. A test that runs no editor never starts one. */
const edited: { folder: string; files: readonly string[] }[] = [];
const editor: OpenEditor = async (folder, files) => {
  edited.push({ folder, files });
  return { ok: true, data: null };
};

const open: RunningServer[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
});
afterAll(disposeTemps);

/** A reading held back. `asked` resolves once git has been asked for it, and `letGo` lets it through. */
type Held = { readonly asked: Promise<void>; readonly letGo: () => void };

/** A held reading and what it waits on: `wait` says git was asked, and resolves at `letGo`. */
function gate(): Held & { readonly wait: () => Promise<void> } {
  let letGo = (): void => {};
  let wasAsked = (): void => {};
  const open = new Promise<void>((resolve) => (letGo = resolve));
  const asked = new Promise<void>((resolve) => (wasAsked = resolve));
  return {
    asked,
    letGo,
    wait: () => {
      wasAsked();
      return open;
    },
  };
}

/**
 * The real `Git`, whose next reading of a review's refs a test holds back or fails, as a slow or a broken git would. It
 * holds back the next reading of where a branch was cut and the next resolving of a ref the same way, records each
 * count of a branch's commits and each file it was asked to show as text, and counts every call that reads git.
 */
class TestGit extends Git {
  /** How many times git was asked anything at all. Every method `Git` has adds to it, so a test can say git was left alone. */
  asked = 0;
  #next: ((read: () => Promise<GitState>) => Promise<GitState>) | null = null;
  #nextCut: (() => Promise<void>) | null = null;
  #nextResolve: (() => Promise<void>) | null = null;
  /** The commit of each branch git was asked to count ahead of a tip, in order. */
  readonly counted: string[] = [];
  /** The blob of each file git was asked to show as text, in order. */
  readonly shown: string[] = [];

  /** Holds the next reading back until `letGo`. `asked` resolves once git has been asked for it. */
  holdNext(): Held {
    const { asked, letGo, wait } = gate();
    this.#next = async (read) => {
      await wait();
      return read();
    };
    return { asked, letGo };
  }

  /** Fails the next reading with `message`. */
  failNext(message: string): void {
    this.#next = () => Promise.reject(new Error(message));
  }

  /** Holds the next reading of where a branch was cut back until `letGo`. */
  holdNextCut(): Held {
    const { asked, letGo, wait } = gate();
    this.#nextCut = wait;
    return { asked, letGo };
  }

  /** Holds the next resolving of a ref back until `letGo`. */
  holdNextResolve(): Held {
    const { asked, letGo, wait } = gate();
    this.#nextResolve = wait;
    return { asked, letGo };
  }

  override state(repo: string, base: string, tip: string): Promise<GitState> {
    this.asked += 1;
    const next = this.#next;
    this.#next = null;
    const read = (): Promise<GitState> => super.state(repo, base, tip);
    return next === null ? read() : next(read);
  }

  override async branchStart(repo: string, branch: string): Promise<string | null> {
    this.asked += 1;
    const wait = this.#nextCut;
    this.#nextCut = null;
    if (wait !== null) await wait();
    return super.branchStart(repo, branch);
  }

  override ahead(repo: string, tip: string, branch: string): Promise<number> {
    this.asked += 1;
    this.counted.push(branch);
    return super.ahead(repo, tip, branch);
  }

  override repoOf(path: string): Promise<Repo | null> {
    this.asked += 1;
    return super.repoOf(path);
  }
  override async resolve(repo: string, ref: string): Promise<string | null> {
    this.asked += 1;
    const wait = this.#nextResolve;
    this.#nextResolve = null;
    if (wait !== null) await wait();
    return super.resolve(repo, ref);
  }
  override mergeBase(repo: string, a: string, b: string): Promise<string | null> {
    this.asked += 1;
    return super.mergeBase(repo, a, b);
  }
  override changes(repo: string, from: string, to: string): Promise<readonly FileChange[]> {
    this.asked += 1;
    return super.changes(repo, from, to);
  }
  override diff(repo: string, from: string, to: string, path: string, renamedFrom: string | null): Promise<string | null> {
    this.asked += 1;
    return super.diff(repo, from, to, path, renamedFrom);
  }
  override blobs(repo: string, commit: string): Promise<ReadonlyMap<string, string>> {
    this.asked += 1;
    return super.blobs(repo, commit);
  }
  override heads(repo: string): Promise<ReadonlyMap<string, string>> {
    this.asked += 1;
    return super.heads(repo);
  }
  override worktrees(repo: string): Promise<readonly Worktree[]> {
    this.asked += 1;
    return super.worktrees(repo);
  }
  override checkoutOf(repo: string, branch: string): Promise<string | null> {
    this.asked += 1;
    return super.checkoutOf(repo, branch);
  }
  override info(path: string): Promise<RepoInfo | null> {
    this.asked += 1;
    return super.info(path);
  }
  override text(repo: string, blob: string): Promise<string | null> {
    this.asked += 1;
    this.shown.push(blob);
    return super.text(repo, blob);
  }
  override trailedCommits(repo: string, from: string, to: string): Promise<readonly TrailedCommit[]> {
    this.asked += 1;
    this.trailed += 1;
    return super.trailedCommits(repo, from, to);
  }
  /** How many times the commits' trailers were asked for. */
  trailed = 0;
}

async function setup(reader?: Git, bridge = new FakeBridge()): Promise<Ctx> {
  const repo = makeReviewedRepo();
  const home = tempDir("review-home-");
  // T3 makes a worktree's branch when it starts the thread; the fake does the same so git has something to read.
  bridge.onStart = (input) => {
    if (input.worktree !== null) git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
  };
  const logged: string[] = [];
  return { repo, home, bridge, logged, ...(await serve(home, bridge, logged, reader)) };
}

/** With no `logged`, the server is given no log and keeps its own, as the app does. */
async function serve(home: string, bridge: FakeBridge, logged: string[] | null, reader?: Git): Promise<Pick<Ctx, "server" | "agentToken" | "url">> {
  const server = await startServer({ home, bridge, git: reader, trackerMs: 0, openEditor: editor, log: logged === null ? undefined : (line) => logged.push(line) });
  open.push(server);
  const api = readApi(home);
  if (api === null) throw new Error("the server wrote no api.json");
  return { server, agentToken: api.agentToken, url: `http://127.0.0.1:${server.port}` };
}

/** The app closed and started again on the same data, with nothing read yet. */
async function restarted(ctx: Ctx): Promise<Ctx> {
  open.splice(open.indexOf(ctx.server), 1);
  await ctx.server.close();
  return { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
}

async function call<T>(ctx: Ctx, token: string, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<{ status: number; result: Result<T> }> {
  const res = await fetch(`${ctx.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}
const agent = <T>(ctx: Ctx, method: "GET" | "POST", path: string, body?: unknown) => call<T>(ctx, ctx.agentToken, method, path, body);
const ui = <T>(ctx: Ctx, method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => call<T>(ctx, ctx.server.uiToken, method, path, body);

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

/** `review context` from a thread. */
const contextOf = (ctx: Ctx, id: ReviewId, thread: ThreadId) => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${thread}`));
async function act(ctx: Ctx, id: ReviewId, action: UserAction) {
  if ((action.kind === "approve" || action.kind === "unapprove") && action.expected === undefined) {
    const idOfItem = action.item;
    const row = (await view(ctx, id)).items.find(item => item.id === idOfItem);
    action = { ...action, expected: row?.decisionToken, ...(action.kind === "approve" && { confirmed: row?.reviewCheck?.token }) };
  }
  return good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action));
}
const view = (ctx: Ctx, id: ReviewId) => good(ui<ReviewView>(ctx, "GET", `/v1/ui/reviews/${id}`));
const itemView = (ctx: Ctx, id: ReviewId, item: string) => good(ui<ItemView>(ctx, "GET", `/v1/ui/reviews/${id}/items/${item}`));
/** What the window is told when it posts an action the service refuses. */
const refused = (ctx: Ctx, id: ReviewId, action: Record<string, unknown>) => bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action));
/** Rows read straight from the database, where what no route answers can be seen. */
function rows(ctx: Ctx, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(dbFile(ctx.home), { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
/** Looks at git now, as the tracker's tick and the window's check do. */
async function refresh(ctx: Ctx, id: ReviewId): Promise<ReviewView> {
  await ctx.server.service.tick();
  return act(ctx, id, { kind: "check" });
}

/**
 * A thread as an earlier version started it from the overview, an item or Update all, which nothing in the window
 * starts now. Seed its recorded state without starting a session.
 */
async function oldThread(ctx: Ctx, id: ReviewId, thread: { readonly scope: ThreadScope; readonly message: string; readonly mode: ThreadMode; readonly settles?: boolean }): Promise<ReviewView> {
  const { scope, mode } = thread;
  const before = await view(ctx, id);
  const n = (Math.max(0, ...before.threads.map((t) => t.n)) + 1) as ThreadN;
  const itemTitle = scope.kind === "item" ? (before.items.find((i) => i.id === scope.item)?.title ?? null) : null;
  const at = new Date().toISOString();
  const db = new DatabaseSync(dbFile(ctx.home));
  const branch = mode === "worktree" ? threadBranch(id, scope, n) : null;
  if (branch) git(ctx.repo.root, "branch", branch, before.review.tip);
  try {
    db.prepare(
      `INSERT INTO thread(review_id, n, item_id, purpose, title, message, mode, branch, start_sha, state, thread_id, settles, created_at, active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'started', ?, ?, ?, ?)`,
    ).run(
      id,
      n,
      scope.kind === "item" ? scope.item : null,
      scope.kind === "review" ? scope.purpose : null,
      threadTitle(scope, itemTitle, before.review.title),
      thread.message.trim(),
      mode,
      branch,
      ctx.repo.sha(before.review.tip),
      `f0000000-0000-4000-8000-${String(n).padStart(12,"0")}`,
      thread.settles === true ? 1 : 0,
      at,
      at,
    );
  } finally {
    db.close();
  }
  return refresh(ctx, id);
}

async function uploadImage(ctx: Ctx, bytes: Buffer, mime = "image/png"): Promise<string> {
  const hash = sha256(bytes);
  const res = await fetch(`${ctx.url}/v1/agent/blobs/${hash}`, { method: "POST", headers: { authorization: `Bearer ${ctx.agentToken}`, "content-type": mime }, body: new Uint8Array(bytes) });
  expect(((await res.json()) as Result<unknown>).ok).toBe(true);
  return hash;
}

const manifest = (
  id: string,
  chapters = [{ n: 1, title: "Core", blurb: "The app's own code." }, { n: 2, title: "Docs", blurb: "What is written down." }],
  items: string[] = [],
  extra: Record<string, unknown> = {},
): WireFile => ({
  text: JSON.stringify({ format: 1, review: id, chapters, items, ...extra }),
});
/** An item as an agent writes one, with a why and a line on why nothing shows it, unless `fields` say otherwise. */
const itemJson = (fields: Record<string, unknown>): WireFile => ({ text: JSON.stringify({ chapter: 1, summary: "What changed.", why: "It is the smallest change that does it.", noEvidence: "A test fixture has nothing to show.", ...fields }) });

/** The PR description a seeded review's agent writes. */
const PR = { title: "Grow the constants and rename the helper", body: "The app gains a fourth constant, and the helper's file has a clearer name.\n\nChecked with `npm test`." };

/** What a commit or an import of a review with items and no PR description warns, as `[code, severity, file, pointer, message]`. */
const NO_PR = ["no_pr_description", "warning", "review.json", "/pr", "the review has items and no PR description; write review.json's pr last, from what the items say"];

const CONSTANTS = { title: "Constants grow a fourth", files: ["src/app.ts", "src/added.ts"], visible: true, steps: { setup: null, do: ["Open the settings page."], see: "Four constants." } };
const RENAME = { title: "The helper's file is renamed", files: ["src/new-name.ts"] };

/** A review of `feature` against `main` with two items, written by an agent with no thread. */
async function writerReview(ctx: Ctx) {
  const result = await ctx.server.service.createReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: ctx.repo.root });
  if (!result.ok) throw new Error(result.error.message);
  await ctx.server.service.idle();
  const thread = ctx.bridge.started.at(-1)!.thread;
  ctx.bridge.finish(thread);
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
  return { id: result.data.review, thread };
}
async function seeded(ctx: Ctx, thread: ThreadId | null = null): Promise<ReviewId> {
  const id = thread ? (await writerReview(ctx)).id :
    (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
  await good(
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread,
      files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
    }),
  );
  return id;
}

describe("the server's guards", () => {
  it("keeps retired Dive and Discuss callers from acting as standalone writers", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const dive = "f0000000-0000-4000-8000-000000000002";
    const discuss = "f0000000-0000-4000-8000-000000000003";
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      const at = new Date().toISOString();
      db.prepare("INSERT INTO dive(review_id, n, item_id, section, quote, thread_id, created_at) VALUES (?, 1, 'rename-helper', 'why', 'rename', ?, ?)").run(id, dive, at);
      db.prepare("INSERT INTO chain(review_id, n, created_at) VALUES (?, 1, ?)").run(id, at);
      db.prepare("INSERT INTO disposable(review_id, chain_n, n, thread_id, created_at) VALUES (?, 1, 1, ?, ?)").run(id, discuss, at);
    } finally {
      db.close();
    }
    const path = `/v1/agent/reviews/${id}`;
    const denied = { status: 409, code: "invalid_action", message: "This conversation has been retired." };
    const files = { "review.json": manifest(id, undefined, ["rename-helper", "app-constants"], { pr: PR }) };
    for (const thread of [dive, discuss]) {
      expect(await bad(agent(ctx, "GET", `${path}/context?thread=${thread}`))).toMatchObject(denied);
      for (const command of ["validate", "commit"]) {
        expect(await bad(agent(ctx, "POST", `${path}/${command}`, { thread, files }))).toMatchObject(denied);
      }
      expect(await bad(agent(ctx, "POST", `${path}/reply`, { thread, chain: 1, text: "Closed." }))).toMatchObject(denied);
      expect(await bad(agent(ctx, "POST", `${path}/remove`, { thread, items: ["rename-helper"] }))).toMatchObject(denied);
    }
    expect((await view(ctx, id)).items).toHaveLength(2);
  });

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

  it("serves the empty page a window of panes loads, under the app's own policy, with nothing in it to run or to find", async () => {
    const ctx = await setup();
    const [page, app] = await Promise.all([fetch(`${ctx.url}/pane`), fetch(`${ctx.url}/`)]);
    expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"]);
    expect(page.headers.get("content-security-policy")).toBe(app.headers.get("content-security-policy"));
    const body = await page.text();
    expect(body).toMatch(/^<!doctype html>/i);
    expect(body).not.toMatch(/<script|<link|<iframe/i);
    for (const secret of [ctx.server.uiToken, ctx.agentToken]) expect(body).not.toContain(secret);
    expect((await fetch(`${ctx.url}/pane`, { method: "POST" })).ok).toBe(false);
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

  it("drops a WebSocket handshake without answering it", async () => {
    const ctx = await setup();
    const outcome = await new Promise<string>((done) => {
      const req = request({
        host: "127.0.0.1", port: ctx.server.port, path: "/v1/ui/reviews",
        headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", authorization: `Bearer ${ctx.server.uiToken}` },
      });
      req.on("upgrade", () => done("upgraded"));
      req.on("response", (res) => { res.resume(); done("answered " + res.statusCode); });
      req.on("error", () => done("dropped"));
      req.end();
    });
    expect(outcome).toBe("dropped");
  });
});

describe("an agent writes a review and the window reads it", () => {
  it("goes from an empty review to chapters, items, files and images", async () => {
    const ctx = await setup();
    const { id, thread } = await writerReview(ctx);
    expect((await view(ctx, id)).review).toMatchObject({ title: "Feature work", base: "main", tip: "feature", settledAt: null });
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
    // The first chapter comes before the PR description, which the agent writes last, so the commit warns of that alone.
    expect(committed).toMatchObject({ created: ["app-constants", "rename-helper"], changed: [], unchanged: 0, chapters: true, pr: false });
    expect(committed.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message])).toEqual([NO_PR]);
    const again = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files }));
    expect(again).toMatchObject({ created: [], changed: [], unchanged: 2, chapters: false });
    // Last, the PR description, which the window then reads.
    const described = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: { "review.json": manifest(id, undefined, ["rename-helper", "app-constants"], { pr: PR }) } }));
    expect(described).toMatchObject({ created: [], changed: [], pr: true, warnings: [] });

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
    expect(v.tally).toEqual({ total: 2, approved: 0, stale: 0, inThread: 0, commented: 0, none: 2 });
    expect(v.pr).toEqual(PR);
    expect(v.tipCheckout?.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
    // The agent's own thread comes with its id alone: the app gives it a title, and asks T3 once where its page is.
    expect(v.threads.map((t) => [t.n, t.scope, t.thread, t.title, t.link, t.phase.kind])).toEqual([
      [1, { kind: "review", purpose: "generate" }, thread, "Write the review: Feature work", null, "started"],
    ]);
    expect(ctx.bridge.linked).toEqual([]);

    const item = await itemView(ctx, id, "app-constants");
    expect(item.content.shots).toEqual([{ label: "The settings page", before: null, after: { blob: hash, name: "after.png" }, same: false, note: null }]);
    expect(item.revision).toMatchObject({ n: 1, thread: 1, note: "First chapter" });
    expect(item.history).toEqual([]);
    expect(item.files).toEqual([
      { path: "src/app.ts", change: { path: "src/app.ts", added: 2, removed: 1, status: "modified", binary: false, from: null } },
      { path: "src/added.ts", change: { path: "src/added.ts", added: 1, removed: 0, status: "added", binary: false, from: null } },
    ]);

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
    expect(context.thread).toEqual({ n: 1, scope: { kind: "review", purpose: "generate" }, mode: "tip", branch: "feature", message: "", closed: false, settles: false, roundsSent: false, author: true });
    expect(context.uncovered).toEqual(["legacy.txt"]);
    expect(context.items.map((i) => i.id)).toEqual(["rename-helper", "app-constants"]);
    expect(context.item).toBeNull();
    expect(context.next).toEqual([`review pull ${id}`, `review commit ${id} --note "<what you wrote>"`]);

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

  it("warns about an item that runs long or reads like a machine, and commits it all the same", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const questions = ["Keep the old name as an alias?", "Rename the tests too?", "Move the docs?", "Tell the other teams?"];
    const files = { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, title: `The helper's file is renamed${", and renamed again".repeat(4)}`, summary: "We delve into the helper.", open: questions }) };
    const warnings = [
      ["over_limit", "warning", "items/rename-helper/item.json", "/title", "the title is 104 characters, over the limit of 90; cut it"],
      ["over_limit", "warning", "items/rename-helper/item.json", "/open", "the item asks 4 open questions, over the limit of 3; keep the ones the user must answer, or split the item"],
      ["style", "warning", "items/rename-helper/item.json", "/summary", '"delve" is a banned word; use a plain one'],
    ];
    const lines = (result: CommitResult) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);

    const dry = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files }));
    expect(dry.changed).toEqual(["rename-helper"]);
    expect(lines(dry)).toEqual(warnings);
    expect((await itemView(ctx, id, "rename-helper")).content.open).toEqual([]);

    const committed = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));
    expect(committed.changed).toEqual(["rename-helper"]);
    expect(lines(committed)).toEqual(warnings);
    const stored = await itemView(ctx, id, "rename-helper");
    expect(stored.content.open).toEqual(questions);
    expect(stored.revision.n).toBe(2);
  });

  it("warns about a chapter whose title or blurb reads like a machine, and commits the chapters all the same", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const files = { "review.json": manifest(id, [{ n: 1, title: "The pivotal core", blurb: "The app's own code \u2014 and its constants." }, { n: 2, title: "Docs", blurb: "What is written down." }], ["app-constants", "rename-helper"]) };
    const warnings = [
      ["style", "warning", "review.json", "/chapters/0/title", '"pivotal" is a banned word; use a plain one'],
      ["style", "warning", "review.json", "/chapters/0/blurb", "an em dash (\u2014); use a full stop or a comma"],
    ];
    const lines = (result: CommitResult) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);
    const chapters = async () => (await view(ctx, id)).chapters.map((c) => [c.n, c.title, c.blurb]);

    const dry = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files }));
    expect(lines(dry)).toEqual(warnings);
    expect(await chapters()).toEqual([[1, "Core", "The app's own code."], [2, "Docs", "What is written down."]]);

    const committed = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));
    expect(committed).toMatchObject({ created: [], changed: [], chapters: true });
    expect(lines(committed)).toEqual(warnings);
    expect(await chapters()).toEqual([[1, "The pivotal core", "The app's own code \u2014 and its constants."], [2, "Docs", "What is written down."]]);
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

describe("an item's why and its evidence", () => {
  const send = (ctx: Ctx, id: ReviewId, route: "validate" | "commit", items: Record<string, WireFile>) =>
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/${route}`, { thread: null, files: { "review.json": manifest(id), ...items } });
  const refusedFor = async (pending: ReturnType<typeof send>) => {
    const { result } = await pending;
    return !result.ok && result.error.code === "validation_failed" ? result.error.issues.map((i) => [i.code, i.severity, i.file, i.pointer]) : result;
  };
  const warned = (result: CommitResult) => result.warnings.map((w) => [w.code, w.file, w.pointer, w.message]);
  const NEW = "items/new-one/item.json";

  it("accepts an evidenced change whose purpose fits in its summary", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const item = { [NEW]: itemJson({ title: "Enable the new screen", summary: "The screen is available in settings.", files: ["src/added.ts"], why: null, noEvidence: null,
      excerpts: [{ file: "src/added.ts", before: null, after: "export const added = true;", caption: "The flag is enabled." }] }) };
    expect(warned(await good(send(ctx, id, "validate", item)))).toEqual([]);
    expect((await good(send(ctx, id, "commit", item))).created).toEqual(["new-one"]);
    expect((await itemView(ctx, id, "new-one")).content.why).toBeNull();
  });

  it("keeps a concise rewrite without generating a warning or a Tighten request", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(send(ctx, id, "commit", { "items/rename-helper/item.json": itemJson({ ...RENAME, title: "The helper is renamed", why: null }) }));
    expect(done.changed).toEqual(["rename-helper"]);
    expect(warned(done)).toEqual([]);
    expect((await itemView(ctx, id, "rename-helper")).content.why).toBeNull();
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("refuses a new item that nothing shows and no noEvidence explains, takes it with one, and only warns once the review has it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const bare = { title: "A new one", files: ["src/added.ts"], noEvidence: null };
    expect(await refusedFor(send(ctx, id, "commit", { [NEW]: itemJson(bare) }))).toEqual([["no_evidence", "error", NEW, "/noEvidence"]]);
    const said = await good(send(ctx, id, "commit", { [NEW]: itemJson({ ...bare, noEvidence: "A flag nothing reads yet has nothing to show." }) }));
    expect([said.created, warned(said)]).toEqual([["new-one"], []]);
    const rewritten = await good(send(ctx, id, "commit", { [NEW]: itemJson({ ...bare, title: "A new one, renamed" }) }));
    expect([rewritten.changed, warned(rewritten).map(([code]) => code)]).toEqual([["new-one"], ["no_evidence", "file_without_evidence"]]);
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("warns only of the items a commit creates or changes, so an item left as it was draws nothing", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const OLD = "items/rename-helper/item.json";
    const old = { [OLD]: itemJson({ ...RENAME, visible: true, why: null, noEvidence: null }) };
    const first = await good(send(ctx, id, "commit", old));
    expect(warned(first).map(([code, file]) => [code, file])).toEqual([
      ["no_evidence", OLD],
      ["no_steps", OLD],
      ["file_without_evidence", OLD],
    ]);
    const constants = itemJson({ ...CONSTANTS, summary: "Four constants now.", noEvidence: null, excerpts: [{ file: "src/app.ts", caption: "d is new.", before: null, after: "export const d = 4;" }] });
    const done = await good(send(ctx, id, "commit", { ...old, "items/app-constants/item.json": constants }));
    expect([done.changed, done.unchanged, warned(done).map(([code, file]) => [code, file])]).toEqual([["app-constants"], 1, [["file_without_evidence", "items/app-constants/item.json"]]]);
  });

  it("takes a why set back to null as a new revision, and a pull and a commit after it write nothing", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const cleared = await good(send(ctx, id, "commit", { "items/rename-helper/item.json": itemJson({ ...RENAME, why: null }) }));
    expect([cleared.changed, (await itemView(ctx, id, "rename-helper")).revision.n]).toEqual([["rename-helper"], 2]);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
    const again = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: pulled.files }));
    expect([again.created, again.changed, again.unchanged, again.warnings]).toEqual([[], [], 2, []]);
    expect((await itemView(ctx, id, "rename-helper")).revision.n).toBe(2);
  });

  it("warns of a visible item with no steps, commits it, and doesn't count it toward Tighten", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(send(ctx, id, "commit", { [NEW]: itemJson({ title: "A new one", files: ["src/added.ts"], visible: true }) }));
    expect([done.created, warned(done)]).toEqual([["new-one"], [["no_steps", NEW, "/steps", "a user would see this change, and the item gives no steps to see it; write steps a person can follow from a clean checkout, or leave this warning when the change can't be run from one"]]]);
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("warns of each file that no excerpt and no test names, and doesn't count it toward Tighten", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(
      send(ctx, id, "commit", {
        [NEW]: itemJson({
          title: "A new one",
          files: ["src/app.ts", "src/added.ts", "src/new-name.ts"],
          noEvidence: null,
          excerpts: [{ file: "src/app.ts", caption: "b moves.", before: "b = 2", after: "b = 20" }],
          tests: [{ file: "src/new-name.ts", name: "helps", proves: "The helper still helps." }],
        }),
      }),
    );
    expect([done.created, warned(done)]).toEqual([["new-one"], [["file_without_evidence", NEW, "/files", "no excerpt or test names src/added.ts; show what changed in each with an excerpt or a test"]]]);
    expect((await view(ctx, id)).needsTightening).toBe(0);
  });

  it("counts a why that says again a sentence of the summary toward Tighten", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(send(ctx, id, "commit", { "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name.", why: "The helper moved to a clearer name." }) }));
    expect(warned(done).map(([code, , pointer]) => [code, pointer])).toEqual([["style", "/why"]]);
    expect((await view(ctx, id)).needsTightening).toBe(1);
  });
});

describe("a review's reading order", () => {
  const TWO = [
    { why: "The helper moves", items: ["rename-helper"] },
    { why: "Constants grow", items: ["app-constants"] },
  ];
  type Files = Record<string, WireFile>;
  const pathed = (id: string, path: unknown): WireFile => manifest(id, undefined, [], { path });
  const commit = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files });
  const validate = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files });
  const pull = (ctx: Ctx, id: ReviewId) => good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
  const context = (ctx: Ctx, id: ReviewId) => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context`));
  /** What a pulled `review.json` holds. */
  const manifestOf = (pulled: PullResult): Record<string, unknown> => {
    const file = pulled.files["review.json"];
    return file !== undefined && "text" in file ? (JSON.parse(file.text) as Record<string, unknown>) : {};
  };
  const refusal = async (pending: Promise<{ status: number; result: Result<unknown> }>) => {
    const { status, result } = await pending;
    return { status, issues: !result.ok && result.error.code === "validation_failed" ? result.error.issues.map((i) => [i.code, i.file, i.pointer, i.message]) : [] };
  };
  const warned = (result: { readonly warnings: CommitResult["warnings"] }) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);
  const unplaced = (item: string) => ["unplaced_item", "warning", "review.json", "/path", `no group of the reading order names ${item}; add it to a group of review.json's path`];
  const NOTES = { "items/notes/item.json": itemJson({ title: "The notes stay", chapter: 2, files: ["src/added.ts"] }) };

  it("is stored as the agent wrote it, read by the window and an agent, and written back by a pull", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await view(ctx, id)).path).toBeNull();
    expect((await context(ctx, id)).path).toBeNull();
    expect("path" in manifestOf(await pull(ctx, id))).toBe(false);

    // Validating says the order would change, and changes nothing.
    expect(await good(validate(ctx, id, { "review.json": pathed(id, TWO) }))).toMatchObject({ created: [], changed: [], path: true, warnings: [] });
    expect((await view(ctx, id)).path).toBeNull();

    expect(await good(commit(ctx, id, { "review.json": pathed(id, TWO) }))).toMatchObject({ created: [], changed: [], unchanged: 0, chapters: false, path: true, warnings: [] });
    const after = await view(ctx, id);
    expect(after.path).toEqual({ groups: TWO, unplaced: [] });
    // The review's own order is as it was.
    expect(after.items.map((i) => i.id)).toEqual(["app-constants", "rename-helper"]);
    expect((await context(ctx, id)).path).toEqual({ groups: TWO, unplaced: [] });

    const pulled = await pull(ctx, id);
    expect(manifestOf(pulled).path).toEqual(TWO);
    // What a pull wrote commits as nothing changed.
    expect(await good(commit(ctx, id, pulled.files))).toMatchObject({ created: [], changed: [], unchanged: 2, chapters: false, path: false, warnings: [] });
  });

  it("keeps its reading order through a commit that leaves path out, and has none after one that gives an empty path", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(commit(ctx, id, { "review.json": pathed(id, TWO) }));
    const rewritten = await good(commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) }));
    expect(rewritten).toMatchObject({ changed: ["rename-helper"], path: false, warnings: [] });
    expect((await view(ctx, id)).path).toEqual({ groups: TWO, unplaced: [] });

    expect(await good(commit(ctx, id, { "review.json": pathed(id, []) }))).toMatchObject({ created: [], changed: [], path: true, warnings: [] });
    expect((await view(ctx, id)).path).toBeNull();
    expect("path" in manifestOf(await pull(ctx, id))).toBe(false);
    // With none stored, an empty path changes nothing.
    expect((await good(commit(ctx, id, { "review.json": pathed(id, []) }))).path).toBe(false);
  });

  it("refuses a group that names an item the review won't have, and takes one the same commit adds", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const groups = [
      { why: "The helper moves", items: ["rename-helper", "notes"] },
      { why: "Constants grow", items: ["app-constants"] },
    ];
    const wrong = { "review.json": pathed(id, groups) };
    const issues = [["invalid_path", "review.json", "/path/0/items/1", "the review has no item notes, and this working copy adds none; name an item the review has, or take it out"]];
    expect(await refusal(validate(ctx, id, wrong))).toEqual({ status: 422, issues });
    expect(await refusal(commit(ctx, id, wrong))).toEqual({ status: 422, issues });
    expect((await view(ctx, id)).path).toBeNull();

    expect(await good(commit(ctx, id, { ...wrong, ...NOTES }))).toMatchObject({ created: ["notes"], path: true, warnings: [] });
    expect((await view(ctx, id)).path).toEqual({ groups, unplaced: [] });
  });

  it("refuses a group that breaks a rule of its own, each with a pointer to the place", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const broken = {
      "review.json": pathed(id, [
        { why: "Why the helper has a new name", items: ["rename-helper", "rename-helper"] },
        { why: "", items: [] },
        { why: "Constants grow", items: ["rename-helper"] },
      ]),
    };
    const issues = [
      ["invalid_path", "review.json", "/path/0/why", "the why is 7 words, over the limit of 5; cut it"],
      ["invalid_path", "review.json", "/path/0/items/1", "rename-helper is named twice in this group; name it once"],
      ["invalid_path", "review.json", "/path/1/why", "this group has no why; say in at most 5 words why its items belong together"],
      ["invalid_path", "review.json", "/path/1/items", "this group has no items; name at least one, or delete the group"],
      ["invalid_path", "review.json", "/path/2/items/0", "rename-helper is already in the group at /path/0; an item belongs in one group"],
    ];
    expect(await refusal(validate(ctx, id, broken))).toEqual({ status: 422, issues });
    expect(await refusal(commit(ctx, id, broken))).toEqual({ status: 422, issues });
    expect((await view(ctx, id)).path).toBeNull();
  });

  it("warns about each item no group names, once the review has a reading order or the commit gives one", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    // The review has no reading order yet, so an item added without one draws nothing.
    expect(warned(await good(commit(ctx, id, { "review.json": manifest(id), ...NOTES })))).toEqual([]);

    const partial = { "review.json": pathed(id, [{ why: "The helper moves", items: ["rename-helper"] }]) };
    expect(warned(await good(validate(ctx, id, partial)))).toEqual([unplaced("app-constants"), unplaced("notes")]);
    expect(warned(await good(commit(ctx, id, partial)))).toEqual([unplaced("app-constants"), unplaced("notes")]);
    expect((await view(ctx, id)).path).toEqual({ groups: [{ why: "The helper moves", items: ["rename-helper"] }], unplaced: ["app-constants", "notes"] });

    // It has one now, so a commit that leaves path out is warned about every item still unplaced, the new one too.
    const later = await good(commit(ctx, id, { "review.json": manifest(id), "items/late/item.json": itemJson({ title: "A late addition", files: ["src/app.ts"] }) }));
    expect(warned(later)).toEqual([unplaced("app-constants"), unplaced("notes"), unplaced("late")]);
    // An agent reads them in the review's own order.
    expect((await context(ctx, id)).path?.unplaced).toEqual(["app-constants", "late", "notes"]);
  });

  it("checks a why against the voice rules", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const done = await good(commit(ctx, id, { "review.json": pathed(id, [{ why: "We leverage the rename", items: ["rename-helper", "app-constants"] }]) }));
    expect(warned(done)).toEqual([["style", "warning", "review.json", "/path/0/why", '"leverage" is a banned word; use a plain one']]);
    expect(done.path).toBe(true);
  });

  it("keeps the stored order when an item is removed, which is left out of what is read until it is written again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(commit(ctx, id, { "review.json": pathed(id, TWO) }));
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    // Its group emptied, so the group is not read either.
    const left = [{ why: "Constants grow", items: ["app-constants"] }];
    expect((await view(ctx, id)).path).toEqual({ groups: left, unplaced: [] });
    expect((await context(ctx, id)).path).toEqual({ groups: left, unplaced: [] });
    // A pull writes the groups as they read, so the copy it wrote still commits.
    expect(manifestOf(await pull(ctx, id)).path).toEqual(left);

    // A commit of what that pull wrote is no change to the order, whatever else it carries, and the stored one stays whole.
    const reworded = await good(commit(ctx, id, { "review.json": pathed(id, left), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "The constants grew by one." }) }));
    expect(reworded).toMatchObject({ changed: ["app-constants"], path: false, warnings: [] });

    // The stored order still names the removed item: written again, it is back in its group. The copy was pulled
    // before, so its path is the one that left the item out.
    const back = await good(commit(ctx, id, { "review.json": pathed(id, left), "items/rename-helper/item.json": itemJson(RENAME) }));
    expect(back).toMatchObject({ created: ["rename-helper"], path: false, warnings: [] });
    expect((await view(ctx, id)).path).toEqual({ groups: TWO, unplaced: [] });
  });

  it("reads as having no reading order once every item its groups name is removed, to the window, an agent and a pull", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(commit(ctx, id, { "review.json": pathed(id, [{ why: "The helper moves", items: ["rename-helper"] }]) }));
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect((await view(ctx, id)).path).toBeNull();
    expect((await context(ctx, id)).path).toBeNull();
    const pulled = await pull(ctx, id);
    expect("path" in manifestOf(pulled)).toBe(false);
    // The copy that pull wrote commits as no change, with no warning that an item is unplaced.
    expect(await good(commit(ctx, id, { "review.json": manifest(id) }))).toMatchObject({ path: false, warnings: [] });
    // Written again, the item brings its group back.
    await good(commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson(RENAME) }));
    expect((await view(ctx, id)).path).toEqual({ groups: [{ why: "The helper moves", items: ["rename-helper"] }], unplaced: ["app-constants"] });
  });

  it("comes in with an imported guide, which is warned about an item it doesn't place and refused an item it doesn't have", async () => {
    const ctx = await setup();
    const guide = (path: unknown) => ({
      path: ctx.repo.root,
      title: "Feature Review Guide",
      base: "main",
      tip: "feature",
      describedAt: ctx.repo.sha("feature"),
      files: {
        "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["notes", "app-constants"], { path }),
        "items/app-constants/item.json": itemJson(CONSTANTS),
        "items/notes/item.json": itemJson({ title: "The notes stay", files: ["docs/notes.md"] }),
      },
      verdicts: [],
    });
    expect(await refusal(agent(ctx, "POST", "/v1/agent/import", guide([{ why: "Constants grow", items: ["app-constants", "gone"] }])))).toEqual({
      status: 422,
      issues: [["invalid_path", "review.json", "/path/0/items/1", "the review has no item gone, and this working copy adds none; name an item the review has, or take it out"]],
    });
    const result = await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", guide([{ why: "Constants grow", items: ["app-constants"] }])));
    expect(warned(result)).toEqual([unplaced("notes"), NO_PR]);
    expect((await view(ctx, result.review.id)).path).toEqual({ groups: [{ why: "Constants grow", items: ["app-constants"] }], unplaced: ["notes"] });
  });
});

describe("a review's PR description", () => {
  type Files = Record<string, WireFile>;
  const commit = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files });
  const validate = (ctx: Ctx, id: ReviewId, files: Files) => agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: null, files });
  const pull = (ctx: Ctx, id: ReviewId) => good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`));
  const manifestOf = (pulled: PullResult): Record<string, unknown> => {
    const file = pulled.files["review.json"];
    return file !== undefined && "text" in file ? (JSON.parse(file.text) as Record<string, unknown>) : {};
  };
  const warned = (result: { readonly warnings: CommitResult["warnings"] }) => result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message]);
  const described = (id: string, pr: unknown): WireFile => manifest(id, undefined, [], { pr });
  const REWRITTEN = { title: "Grow the constants by one", body: "The app gains a fourth constant.\n\n- Checked with `npm test`.\n- Read by hand." };
  /** A review of `feature` with the same two items as `seeded`, written with no PR description. */
  const undescribed = async (ctx: Ctx): Promise<ReviewId> => {
    const id = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
    await good(commit(ctx, id, { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) }));
    return id;
  };

  it("is stored as the agent wrote it, read by the window, written back by a pull, and kept by a commit that leaves it out", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await view(ctx, id)).pr).toEqual(PR);
    expect(manifestOf(await pull(ctx, id)).pr).toEqual(PR);

    // Validating says the description would change, and changes nothing.
    expect(await good(validate(ctx, id, { "review.json": described(id, REWRITTEN) }))).toMatchObject({ created: [], changed: [], path: false, pr: true, warnings: [] });
    expect((await view(ctx, id)).pr).toEqual(PR);
    expect(await good(commit(ctx, id, { "review.json": described(id, REWRITTEN) }))).toMatchObject({ created: [], changed: [], pr: true, warnings: [] });
    expect((await view(ctx, id)).pr).toEqual(REWRITTEN);

    // A commit that leaves pr out keeps it, and so does one that gives it back as a pull wrote it.
    const kept = await good(commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) }));
    expect(kept).toMatchObject({ changed: ["rename-helper"], pr: false, warnings: [] });
    expect(await good(commit(ctx, id, (await pull(ctx, id)).files))).toMatchObject({ changed: [], pr: false, warnings: [] });
    expect((await view(ctx, id)).pr).toEqual(REWRITTEN);
  });

  it("warns a review with items and none, by validate and commit alike, and never refuses the commit", async () => {
    const ctx = await setup();
    const id = await undescribed(ctx);
    expect((await view(ctx, id)).pr).toBeNull();
    expect("pr" in manifestOf(await pull(ctx, id))).toBe(false);
    expect(warned(await good(validate(ctx, id, { "review.json": manifest(id) })))).toEqual([NO_PR]);
    expect(warned(await good(commit(ctx, id, { "review.json": manifest(id) })))).toEqual([NO_PR]);
    // A review with no items yet has nothing to describe, so the one warning is that it is empty.
    const empty = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Empty", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
    expect(warned(await good(commit(ctx, empty, { "review.json": manifest(empty) }))).map(([code]) => code)).toEqual(["empty_review"]);
    // Written, the warning is gone.
    expect(warned(await good(commit(ctx, id, { "review.json": described(id, PR) })))).toEqual([]);
    expect((await view(ctx, id)).pr).toEqual(PR);
  });

  it("warns a description over either limit and stores it, and refuses a title with a line break", async () => {
    const ctx = await setup();
    const id = await undescribed(ctx);
    const long = { title: "t".repeat(73), body: Array.from({ length: 200 }, () => "word").join(" ") };
    expect(warned(await good(commit(ctx, id, { "review.json": described(id, long) })))).toEqual([
      ["over_limit", "warning", "review.json", "/pr/title", "the PR title is 73 characters, over the limit of 72; cut it"],
      ["over_limit", "warning", "review.json", "/pr/body", "the PR body is 200 words, over the limit of 150; say what the branch does and why, then how it was checked"],
    ]);
    expect((await view(ctx, id)).pr).toEqual(long);
    const broken = await commit(ctx, id, { "review.json": described(id, { ...PR, title: "Two\nlines" }) });
    expect([broken.status, !broken.result.ok && broken.result.error.code === "validation_failed" && broken.result.error.issues.map((i) => [i.code, i.pointer, i.message])]).toEqual([
      422,
      [["invalid_manifest", "/pr/title", "the title is one line; put the rest in body"]],
    ]);
    expect((await view(ctx, id)).pr).toEqual(long);
  });
});

describe("a review whose words need tightening", () => {
  const commit = (ctx: Ctx, id: ReviewId, files: Record<string, WireFile>) => good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));

  it("counts the items whose words draw a length or voice warning, and no others", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await view(ctx, id)).needsTightening).toBe(0);
    const done = await commit(ctx, id, {
      "review.json": manifest(id),
      "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "We delve into the helper." }),
      "items/notes/item.json": itemJson({ title: "The notes stay", files: ["src/added.ts"], open: ["Keep them?", "Move them?", "Date them?", "Sign them?"] }),
      // A warning that isn't about the item's words doesn't count.
      "items/loose/item.json": itemJson({ title: "Nothing to point at", files: [] }),
    });
    expect(done.warnings.map((w) => [w.code, w.file])).toEqual([
      ["no_files", "items/loose/item.json"],
      ["over_limit", "items/notes/item.json"],
      ["style", "items/rename-helper/item.json"],
    ]);
    expect((await view(ctx, id)).needsTightening).toBe(2);

    await commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper has a new file." }) });
    expect((await view(ctx, id)).needsTightening).toBe(1);
  });

  it("preserves each note’s exact origin, refuses cross-item or stale edits and never stores previous drafts", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const url = `/v1/ui/reviews/${id}/workspace`;
    const current = await view(ctx, id);
    if (current.git.kind !== "ok") throw new Error("Expected git evidence");
    const seen = { tip: current.git.tipSha, base: current.git.baseSha };
    const item = "app-constants";
    const diff = { file: "src/app.ts", lines: { side: "after", from: 1, to: 2 } };
    const about = { kind: "diff", item, diff, quote: "quoted range" };
    const notes = [{ about, seen, text: "Check the threshold" }, { about: { kind: "item", item }, seen, text: "Ask first" }];
    const saved = { kind: "note", item, notes, value: "Check the threshold\n\nAsk first" };
    await good(ui(ctx, "POST", url, { ...saved, previous: "" }));
    expect(await good(ui(ctx, "GET", url))).toContainEqual(saved);
    expect(JSON.stringify(await view(ctx, id))).not.toContain(notes[0]!.text);
    const edit = { kind: "note", item, notes: [], value: "" };
    await bad(ui(ctx, "POST", url, { ...edit, previous: "a different window" }));
    await bad(ui(ctx, "POST", url, { ...saved, value: "Unrelated text" }));
    await bad(ui(ctx, "POST", url, { ...saved, notes: [{ about: { ...about, item: "other" }, text: "Wrong item" }] }));
    await bad(ui(ctx, "POST", url, { ...saved, notes: [{ about, seen: { tip: "HEAD", base: null }, text: "Invalid revision" }] }));
    await bad(ui(ctx, "POST", url, { ...saved, notes: [{ about: { ...about, diff: { ...diff, lines: { side: "after", from: 2, to: 1 } } }, text: "Reversed" }] }));
    expect(await good(ui(ctx, "GET", url))).toContainEqual(saved);
    await good(ui(ctx, "POST", url, { ...edit, previous: saved.value }));
    expect(await good(ui(ctx, "GET", url))).not.toContainEqual(saved);
  });

  it("keeps reading marks private, refuses stale file decisions and preserves unrelated approvals", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const url = `/v1/ui/reviews/${id}/workspace`;
    const note = { kind: "note", item: "app-constants", value: "Only for the reviewer" };
    await good(ui(ctx, "POST", url, note));
    expect((await bad(agent(ctx, "GET", url))).status).toBe(401);
    expect(JSON.stringify(await view(ctx, id))).not.toContain(note.value);
    const park = { kind: "park", item: note.item, value: true, reminder: { reason: "ask", text: "Check a customer report before approving" } };
    await good(ui(ctx, "POST", url, park));
    expect(await good(ui(ctx, "GET", url))).toEqual(expect.arrayContaining([park]));
    expect(JSON.stringify(await view(ctx, id))).not.toContain(park.reminder.text);
    await bad(agent(ctx, "POST", url, park));
    await bad(ui(ctx, "POST", url, { ...park, reminder: { ...park.reminder, text: "a".repeat(2001) } }));
    await bad(ui(ctx, "POST", url, { ...park, reminder: { ...park.reminder, chain: 12 } }));
    await bad(ui(ctx, "POST", url, { ...park, reminder: { ...park.reminder, reason: "feedback", chain: 12 } }));
    await good(ui(ctx, "POST", url, { kind: "park", item: note.item, value: false }));
    expect((await bad(ui(ctx, "POST", url, { ...note, item: "absent" }))).status).toBe(404);
    const read = () => good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=src%2Fapp.ts&context=file`));
    const before = await read();
    expect(before.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const file = { kind: "file", path: before.path, fingerprint: before.fingerprint, value: "all" };
    await good(ui(ctx, "POST", url, { ...file, previous: [] }));
    expect(await good(ui(ctx, "GET", url))).toEqual(expect.arrayContaining([note, file]));
    ctx.repo.write("unrelated.ts", "export const a = 1;");
    ctx.repo.commit("Unrelated change");
    await good(ui(ctx, "POST", url, { ...file, previous: "all" }));
    ctx.repo.write("src/app.ts", "export const a = 77;");
    ctx.repo.commit("Change the approved file");
    expect((await bad(ui(ctx, "POST", url, file))).code).toBe("invalid_action");
    expect((await read()).fingerprint).not.toBe(file.fingerprint);
    await good(ui(ctx, "POST", url, { ...note, value: "" }));
    expect(await good(ui(ctx, "GET", url))).toEqual([file]);
  });

  it("keeps the user's approval of an item rewritten in new words with the same files", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
    const done = await commit(ctx, id, { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, title: "The helper has a clearer name", summary: "Its file is src/new-name.ts now." }) });
    expect(done).toMatchObject({ created: [], changed: ["rename-helper"] });
    const after = await itemView(ctx, id, "rename-helper");
    expect([after.content.title, after.revision.n, after.approval.state, after.freshness]).toEqual(["The helper has a clearer name", 2, "approved", "current"]);
    expect((await view(ctx, id)).tally).toMatchObject({ total: 2, approved: 1, stale: 0 });
  });

});

describe("The user's verdicts follow the code", () => {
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

  it("renames and re-points a review", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await act(ctx, id, { kind: "rename", title: "Feature, take two" })).review.title).toBe("Feature, take two");
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "set_refs", base: "main", tip: "gone" }))).toMatchObject({ status: 409, code: "git_unavailable" });
    git(ctx.repo.root, "branch", "feature-2", "feature");
    const repointed = await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
    expect(repointed.review.tip).toBe("feature-2");
    expect(repointed.tipCheckout).toBeNull();
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "explode" }))).toMatchObject({ status: 400, code: "usage" });
  });
});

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

  it("refuses an agent's validate, commit and remove on a settled review, reads no git for its context, and takes them again once it is back", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    // An agent is still at work in thread 1 when the user settles.
    const { branch } = await worktreeThread(ctx, id, "rename-helper", 1);
    const settled = await settle(ctx, id);
    await ctx.server.service.idle();
    const asked = reader.asked;

    // A pull only reads what the app stores, so it still answers.
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    expect(pulled.items).toEqual(["rename-helper"]);
    expect(Object.keys(pulled.files).filter((p) => p.startsWith("items/"))).toEqual(["items/rename-helper/item.json"]);

    const rewrite = { thread: FIRST, files: { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) }, note: "A clearer name" };
    const removal = { thread: FIRST, items: ["rename-helper"] };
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

    // Brought back, it reads git for an agent again and takes what it refused. The thread stays closed.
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
    const wouldChange = { created: [], changed: ["rename-helper"], unchanged: 0, chapters: false, path: false, pr: false, warnings: [], sync: null };
    expect(await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, rewrite))).toEqual(wouldChange);
    expect((await itemView(ctx, id, "rename-helper")).revision.n).toBe(1);
    expect(await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, rewrite))).toEqual(wouldChange);
    const rewritten = await itemView(ctx, id, "rename-helper");
    expect([rewritten.content.summary, rewritten.revision.n, rewritten.revision.thread, rewritten.revision.note, rewritten.history.map((r) => r.n)]).toEqual(["The helper moved to a clearer name.", 2, 1, "A clearer name", [1]]);
    expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, removal))).toEqual({ removed: ["rename-helper"] });
    expect((await view(ctx, id)).items.map((i) => i.id)).toEqual(["app-constants"]);
  });

  it("refuses a commit that was waiting on git when the user settled the review, and writes nothing", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const id = await seeded(ctx);
    const files = { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) };
    const held = slow.holdNext();
    const committing = agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files });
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
    const held = slow.holdNext();
    const committing = agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files });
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

describe("the window's own routes", () => {
  it("opens an item's files in VS Code from the checkout that has the tip out", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const open = (item: string) => ui<null>(ctx, "POST", `/v1/ui/reviews/${id}/items/${item}/open-editor`);
    edited.length = 0;
    await good(open("app-constants"));
    const root = (await view(ctx, id)).tipCheckout ?? "";
    expect(edited).toEqual([{ folder: root, files: [join(root, "src", "app.ts"), join(root, "src", "added.ts")] }]);

    // An item written before the rename names the old path, and the tip's deleted file isn't there to open.
    await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: null,
        files: {
          "review.json": manifest(id, undefined, ["app-constants", "rename-helper", "old-names"]),
          "items/app-constants/item.json": itemJson(CONSTANTS),
          "items/rename-helper/item.json": itemJson(RENAME),
          "items/old-names/item.json": itemJson({ title: "Old names", files: ["src/old-name.ts", "legacy.txt"] }),
        },
      }),
    );
    await good(open("old-names"));
    expect(edited.at(-1)?.files).toEqual([join(root, "src", "new-name.ts")]);

    expect(await bad(open("nope"))).toMatchObject({ status: 404, code: "not_found" });
    git(ctx.repo.root, "branch", "feature-2", "feature");
    await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
    expect(await bad(open("app-constants"))).toMatchObject({ status: 409, code: "invalid_action", message: "No checkout has feature-2 out, so the tip's files aren't on disk to open." });
    await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature" });
    await act(ctx, id, { kind: "settle", settled: true });
    expect(await bad(open("app-constants"))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(edited).toHaveLength(2);
  });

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
    expect(listing).toMatchObject({ id: review, title: "Feature work", generating: true, threads: { open: 1, failed: 0 } });
    expect(listing?.projectName).toBe(ctx.repo.root.split(/[\\/]/).pop());

    // A thread that couldn't start is writing nothing.
    ctx.bridge.startMode = "fail";
    const second = await good(ui<{ review: ReviewId }>(ctx, "POST", "/v1/ui/reviews", { ...input, title: "Again" }));
    await ctx.server.service.idle();
    const listings = await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"));
    expect(listings.find((r) => r.id === second.review)).toMatchObject({ title: "Again", generating: false, threads: { open: 0, failed: 1 } });
    expect(await bad(ui(ctx, "POST", "/v1/ui/pick-folder"))).toMatchObject({ status: 503, code: "unavailable" });
  });

  it("imports a published guide as a new review, with its verdicts", async () => {
    const ctx = await setup();
    const questions = ["Keep the notes?", "Move them?", "Date them?", "Sign them?"];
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
          "items/notes/item.json": itemJson({ title: "The notes stay", summary: "The notes showcase the old layout.", open: questions, files: ["docs/notes.md"] }),
        },
        verdicts: [
          { item: "app-constants", state: "approved", note: "Keep 20 for now. " },
          { item: "notes", state: "changes", note: "  Say more here.  " },
          { item: "not-in-the-guide", state: "changes", note: "Gone from the guide." },
        ],
      }),
    );
    expect(result).toMatchObject({ items: 2, approved: 1, requests: 1, comments: 1 });
    // An imported item is held to the same length and voice as a committed one, and comes over all the same.
    expect(result.warnings.map((w) => [w.code, w.severity, w.file, w.pointer, w.message])).toEqual([
      ["over_limit", "warning", "items/notes/item.json", "/open", "the item asks 4 open questions, over the limit of 3; keep the ones the user must answer, or split the item"],
      ["style", "warning", "items/notes/item.json", "/summary", '"showcase" is a banned word; use a plain one'],
      NO_PR,
    ]);
    expect((await itemView(ctx, result.review.id, "notes")).content.open).toEqual(questions);
    const v = await view(ctx, result.review.id);
    expect(v.items.map((i) => [i.id, i.approval.state, i.freshness])).toEqual([
      ["notes", "none", "current"],
      // Approved in the guide, and its files have changed since the commit the guide described.
      ["app-constants", "stale", "behind"],
    ]);
    // The Needs change note is a request about the whole item, in the open round, which the header counts. The note on
    // the approved item is a plain comment about it, outside any round, and left open.
    expect([v.rounds.open.map((row) => [row.chain, row.item?.id]), v.rounds.underway]).toEqual([[[2, "notes"]], []]);
    expect((await itemView(ctx, result.review.id, "notes")).chains.map((c) => [c.n, c.anchor, c.state, c.round, c.entries])).toEqual([
      [2, { kind: "item", item: "notes" }, "open", null, [{ kind: "request", seq: 1, text: "Say more here.", round: null, at: expect.any(String) }]],
    ]);
    expect((await itemView(ctx, result.review.id, "app-constants")).chains.map((c) => [c.n, c.anchor, c.state, c.round, c.entries])).toEqual([
      [1, { kind: "item", item: "app-constants" }, "open", null, [{ kind: "comment", seq: 1, text: "Keep 20 for now.", at: expect.any(String) }]],
    ]);
    expect((await itemView(ctx, result.review.id, "app-constants")).revision).toMatchObject({ n: 1, thread: null, note: "Imported from the published guide" });
  });

  it("refuses a guide whose note is longer than a request or a comment, naming the item, and makes no review", async () => {
    const ctx = await setup();
    const importing = (note: string, state: "changes" | "none" = "changes") =>
      agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
        path: ctx.repo.root,
        title: "Feature Review Guide",
        base: "main",
        tip: "feature",
        describedAt: null,
        files: { "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], ["app-constants"]), "items/app-constants/item.json": itemJson(CONSTANTS) },
        verdicts: [{ item: "app-constants", state, note }],
      });
    expect(await bad(importing(` ${"x".repeat(4001)} `))).toEqual({
      status: 400,
      code: "usage",
      message: "the Needs change note on item app-constants is 4,001 characters, and a request is at most 4,000",
    });
    expect(await bad(importing("x".repeat(4001), "none"))).toEqual({
      status: 400,
      code: "usage",
      message: "the note on item app-constants is 4,001 characters, and a comment is at most 4,000",
    });
    expect(await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews"))).toEqual([]);
    expect(await good(importing("x".repeat(4000)))).toMatchObject({ requests: 1, comments: 0 });
    expect(await good(importing("x".repeat(4000), "none"))).toMatchObject({ requests: 0, comments: 1 });
  });

  it("remembers preferences, and passes over one an earlier version kept that nothing reads now", async () => {
    const ctx = await setup();
    // An earlier version kept the mode the user last started a thread in.
    const db = new DatabaseSync(dbFile(ctx.home));
    db.prepare("INSERT INTO ui_pref(key, value_json) VALUES ('thread.mode', ?)").run(JSON.stringify("tip"));
    db.prepare("INSERT INTO ui_pref(key, value_json) VALUES ('setting.skillUpdate', 'true')").run();
    db.close();
    const prefs = await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"));
    expect(prefs).toMatchObject({ panes: { sidebar: null, viewer: null }, settings: { theme: "system" } });
    expect(prefs).not.toHaveProperty("threadMode");
    const saved = await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 }, diff: { layout: "unified", wrap: true }, settings: { theme: "dark" } }));
    expect(saved).toMatchObject({ panes: { sidebar: null, viewer: 640 }, diff: { layout: "unified", wrap: true }, settings: { theme: "dark" } });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: "wide" } }))).toMatchObject({ status: 400 });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { threadMode: "tip" }))).toMatchObject({ status: 400 });
    expect(saved.settings).not.toHaveProperty("skillUpdate");
    expect(await good(ui(ctx, "GET", "/v1/ui/about"))).not.toHaveProperty("skill");
    expect(await bad(ui(ctx, "POST", "/v1/ui/skill/install", {}))).toEqual({
      status: 400, code: "usage", message: "no route POST /v1/ui/skill/install",
    });
  });

  it("rejects retired external review routes without starting a session", async () => {
    const ctx = await setup();
    for (const action of ["dives", "discuss"]) {
      const path = `/v1/ui/reviews/r_01234567/${action}`;
      expect(await bad(ui(ctx, "POST", path, {}))).toEqual({ status: 400, code: "usage", message: `no route POST ${path}` });
    }
    expect(ctx.bridge.started).toEqual([]);
  });

  it("remembers whether the user reads in order, through a patch of another preference and a restart", async () => {
    let ctx = await setup();
    const inOrder = async () => (await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"))).inOrder;
    expect(await inOrder()).toBe(false);
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { inOrder: true }))).inOrder).toBe(true);
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { inOrder: "yes" }))).toMatchObject({ status: 400, code: "usage" });
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 } }))).inOrder).toBe(true);
    ctx = await restarted(ctx);
    expect(await inOrder()).toBe(true);
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { inOrder: false }))).inOrder).toBe(false);
    ctx = await restarted(ctx);
    expect(await inOrder()).toBe(false);
  });

  it("remembers which folds of an item page are open, and drops a stored id it doesn't know", async () => {
    let ctx = await setup();
    const folds = async () => (await good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"))).folds;
    expect(await folds()).toEqual([]);
    // The list comes back in page order, each fold once.
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { folds: ["history", "ruling", "history"] }))).folds).toEqual(["ruling", "history"]);
    expect(await folds()).toEqual(["ruling", "history"]);
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { folds: ["history", "tests"] }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "POST", "/v1/ui/prefs", { folds: "history" }))).toMatchObject({ status: 400, code: "usage" });
    // A patch of another preference leaves the list as it was, and a patch of the list replaces it.
    await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { panes: { viewer: 640 } }));
    expect(await folds()).toEqual(["ruling", "history"]);
    expect((await good(ui<UiPrefs>(ctx, "POST", "/v1/ui/prefs", { folds: ["arch"] }))).folds).toEqual(["arch"]);

    // Another build stored a list with an id this one doesn't know, and then a row that is no list at all.
    const stored = async (value: unknown): Promise<UiPrefs> => {
      open.splice(open.indexOf(ctx.server), 1);
      await ctx.server.close();
      const db = new DatabaseSync(dbFile(ctx.home));
      try {
        db.prepare("UPDATE ui_pref SET value_json = ? WHERE key = 'folds'").run(JSON.stringify(value));
      } finally {
        db.close();
      }
      ctx = { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
      return good(ui<UiPrefs>(ctx, "GET", "/v1/ui/prefs"));
    };
    // The fold ids of the page before Also on file, such as tests and files, are dropped the same way.
    expect(await stored(["history", "tests", 7, "arch", "files"])).toMatchObject({ folds: ["history", "arch"], panes: { viewer: 640 } });
    expect(await stored({ open: ["history"] })).toMatchObject({ folds: [], panes: { viewer: 640 } });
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

describe("comment chains", () => {
  const RISK = "Nothing checks that b fits.";
  const COSTS = [RISK, "The fourth constant has no reader."];
  /** Line 2 of the tip's `src/new-name.ts`, a file the review renames and the first item doesn't list. */
  const HELPER = { file: "src/new-name.ts", lines: { side: "after" as const, from: 2, to: 2 } };
  const ITEM = "app-constants" as ItemId;
  const SETTLED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };

  /** `seeded`, with costs on the first item so that it has a Risk to select in. */
  async function reviewed(ctx: Ctx): Promise<ReviewId> {
    const id = await seeded(ctx);
    await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: null,
        files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) },
      }),
    );
    return id;
  }
  const underRisk = (quote = RISK): ChainAnchor => ({ kind: "section", item: ITEM, section: "risk", quote });
  const inDiff: ChainAnchor = { kind: "diff", item: ITEM, diff: HELPER, quote: "return 'help';" };
  const startChain = (ctx: Ctx, id: ReviewId, about: ChainAnchor = underRisk(), text = "Say what b must fit.") => ui<{ chain: number }>(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about, text });
  /** The item's chains, each as its number, what it is about, its state, and its entries' seq, kind, words and round. */
  const chainsOf = async (ctx: Ctx, id: ReviewId, item: string = ITEM) =>
    (await itemView(ctx, id, item)).chains.map((c) => [c.n, c.anchor, c.state, c.entries.map((e) => [e.seq, e.kind, e.text, e.kind === "request" ? e.round : null])]);
  const statesOf = async (ctx: Ctx, id: ReviewId) => (await itemView(ctx, id, ITEM)).chains.map((c) => [c.n, c.state]);

  it("starts from a selection in a section, a selection in the diff, the whole item or the whole review, and starts nothing in T3", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    expect(await good(startChain(ctx, id, underRisk(`  ${RISK}\n`)))).toEqual({ chain: 1 });
    expect(await good(startChain(ctx, id, inDiff, "  Why keep the old name?  "))).toEqual({ chain: 2 });
    expect(await good(startChain(ctx, id, { kind: "item", item: ITEM }, "Split this item in two."))).toEqual({ chain: 3 });
    expect(await good(startChain(ctx, id, { kind: "review" }, "Order the chapters by risk."))).toEqual({ chain: 4 });

    expect(await chainsOf(ctx, id)).toEqual([
      [1, { kind: "section", item: ITEM, section: "risk", quote: RISK }, "open", [[1, "request", "Say what b must fit.", null]]],
      [2, { kind: "diff", item: ITEM, diff: HELPER, quote: "return 'help';" }, "open", [[1, "request", "Why keep the old name?", null]]],
      [3, { kind: "item", item: ITEM }, "open", [[1, "request", "Split this item in two.", null]]],
    ]);
    expect(await chainsOf(ctx, id, "rename-helper")).toEqual([]);
    // The review's view carries the chain about the whole of it, which no item's page has.
    expect((await view(ctx, id)).chains.map((c) => [c.n, c.anchor, c.state, c.entries.map((e) => [e.seq, e.kind, e.text])])).toEqual([[4, { kind: "review" }, "open", [[1, "request", "Order the chapters by risk."]]]]);
    // A selection in the diff is stored under Files, and a chain about the whole review names no item.
    expect(rows(ctx, "SELECT n, item_id, section, quote, diff_json FROM chain ORDER BY n")).toEqual([
      { n: 1, item_id: ITEM, section: "risk", quote: RISK, diff_json: null },
      { n: 2, item_id: ITEM, section: "files", quote: "return 'help';", diff_json: JSON.stringify(HELPER) },
      { n: 3, item_id: ITEM, section: null, quote: null, diff_json: null },
      { n: 4, item_id: null, section: null, quote: null, diff_json: null },
    ]);
    expect(rows(ctx, "SELECT chain_n, seq, who, kind, text, round_n, thread_n FROM chain_entry WHERE chain_n = 4")).toEqual([
      { chain_n: 4, seq: 1, who: "user", kind: "request", text: "Order the chapters by risk.", round_n: null, thread_n: null },
    ]);
    // A chain is no thread of the review. Its item reads as commented on until the user approves the chain.
    const v = await view(ctx, id);
    expect([ctx.bridge.started, ctx.bridge.sent, v.threads, v.items.map((i) => i.status)]).toEqual([[], [], [], ["commented", "none"]]);
  });

  it("refuses a start that names nothing it can hang a chain on, or has no words, and writes no row", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await reviewed(ctx);
    expect(await bad(startChain(ctx, id, { kind: "item", item: "no-such-item" as ItemId }))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item no-such-item` });
    expect(await bad(startChain(ctx, id, underRisk(), "  \n "))).toEqual({ status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" });
    expect(await bad(startChain(ctx, id, underRisk(), "x".repeat(4001)))).toEqual({ status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" });
    expect(await bad(startChain(ctx, id, underRisk(" ")))).toEqual({ status: 400, code: "usage", message: "a chain's selection is 1 to 2,000 characters" });
    expect(await bad(startChain(ctx, id, { kind: "diff", item: ITEM, diff: { file: "docs/notes.md", lines: null }, quote: "notes" }))).toEqual({
      status: 409,
      code: "invalid_action",
      message: "The review's diff no longer changes docs/notes.md, so no chain can start from it.",
    });
    expect(await bad(startChain(ctx, id, { kind: "diff", item: ITEM, diff: { file: "src/app.ts", lines: { side: "after", from: 4, to: 2 } }, quote: "b" }))).toEqual({
      status: 400,
      code: "usage",
      message: "a chain's lines run from the first to the last, and 4 is after 2",
    });
    reader.failNext("git is busy");
    expect(await bad(startChain(ctx, id, inDiff))).toMatchObject({ status: 409, code: "git_unavailable" });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "section", item: ITEM, section: "threads", quote: RISK }, text: "Why?" }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "review" } }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "POST", "/v1/ui/reviews/r_missing1/chains", { about: { kind: "review" }, text: "Why?" }))).toMatchObject({ status: 404, code: "not_found" });
    expect([await chainsOf(ctx, id), rows(ctx, "SELECT n FROM chain"), rows(ctx, "SELECT seq FROM chain_entry")]).toEqual([[], [], []]);
  });

  it("stores a comment on a section the agent added under page: and its key, and refuses a key the agent could not have written", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const change: ChainAnchor = { kind: "section", item: ITEM, section: "page:change", quote: "A banner." };
    expect(await good(startChain(ctx, id, change, "Show the banner's words."))).toEqual({ chain: 1 });
    expect((await chainsOf(ctx, id)).map(([n, about]) => [n, about])).toEqual([[1, change]]);
    for (const section of ["page:Bad Key", "page:", "page:change:2"]) {
      const about = { ...change, section };
      expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about, text: "Why?" })), section).toMatchObject({ status: 400, code: "usage" });
    }
  });

  it("takes a later request, waits on the user after a reply, and clears an approval at the user's next words", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await good(startChain(ctx, id));
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: " And name the limit in the error. " });
    expect(await chainsOf(ctx, id)).toEqual([
      [
        1,
        underRisk(),
        "open",
        [
          [1, "request", "Say what b must fit.", null],
          [2, "request", "And name the limit in the error.", null],
        ],
      ],
    ]);
    // `review reply` takes a reply only on a chain a round sent, and no round is sent here, so one is written as it writes them.
    const db = new DatabaseSync(dbFile(ctx.home));
    db.prepare("INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, thread_n, created_at) VALUES (?, 1, 3, 'agent', 'reply', 'Done in a1b2c3d.', 1, ?)").run(id, new Date().toISOString());
    db.close();
    expect(await statesOf(ctx, id)).toEqual([[1, "waiting"]]);

    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    expect(await statesOf(ctx, id)).toEqual([[1, "approved"]]);
    const [approved] = rows(ctx, "SELECT approved_at FROM chain");
    // Approving it again changes nothing.
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    expect(rows(ctx, "SELECT approved_at FROM chain")).toEqual([approved]);

    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "One more: log it." });
    expect(await statesOf(ctx, id)).toEqual([[1, "open"]]);
    expect([rows(ctx, "SELECT approved_at FROM chain"), rows(ctx, "SELECT seq, who, kind FROM chain_entry ORDER BY seq")]).toEqual([
      [{ approved_at: null }],
      [
        { seq: 1, who: "user", kind: "request" },
        { seq: 2, who: "user", kind: "request" },
        { seq: 3, who: "agent", kind: "reply" },
        { seq: 4, who: "user", kind: "request" },
      ],
    ]);

    expect(await refused(ctx, id, { kind: "request_chain", chain: 9, text: "Why?" })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await refused(ctx, id, { kind: "approve_chain", chain: 9 })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await refused(ctx, id, { kind: "request_chain", chain: 1, text: " " })).toEqual({ status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" });
    expect(await refused(ctx, id, { kind: "approve_chain", chain: 0 })).toMatchObject({ status: 400, code: "usage" });
    expect(rows(ctx, "SELECT count(*) AS n FROM chain_entry")).toEqual([{ n: 4 }]);
  });

  it("takes nothing on a settled review, still shows its chains, and takes them again once it is back", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await good(startChain(ctx, id));
    await act(ctx, id, { kind: "settle", settled: true });
    for (const about of [underRisk(), inDiff, { kind: "item", item: ITEM }, { kind: "review" }] as const) expect(await bad(startChain(ctx, id, about)), about.kind).toEqual(SETTLED);
    expect(await refused(ctx, id, { kind: "request_chain", chain: 1, text: "Why?" })).toEqual(SETTLED);
    expect(await refused(ctx, id, { kind: "approve_chain", chain: 1 })).toEqual(SETTLED);
    expect(await chainsOf(ctx, id)).toEqual([[1, underRisk(), "open", [[1, "request", "Say what b must fit.", null]]]]);
    expect(rows(ctx, "SELECT count(*) AS n FROM chain_entry")).toEqual([{ n: 1 }]);

    await act(ctx, id, { kind: "settle", settled: false });
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    expect(await good(startChain(ctx, id, { kind: "review" }))).toEqual({ chain: 2 });
    expect(await statesOf(ctx, id)).toEqual([[1, "approved"]]);
  });

  it("names on an item each chain whose commits changed its files, lists those items on the chain, whole review's chains too, and shows neither on a settled review or asks git with no chain", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await reviewed(ctx);
    expect([(await itemView(ctx, id, ITEM)).changedFor, reader.trailed]).toEqual([[], 0]);
    await good(startChain(ctx, id));
    await good(startChain(ctx, id, { kind: "review" }, "Order the chapters by risk."));
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n");
    ctx.repo.commit(`Say what b must fit\n\nReview-Comment: ${id}/1`);
    ctx.repo.write("src/added.ts", "export const added = false;\n");
    ctx.repo.commit(`Order the chapters by risk\n\nReview-Comment: ${id}/2\nReview-Comment: ${id}/9`);
    await refresh(ctx, id);
    const lines = async () => {
      const [constants, helper] = [await itemView(ctx, id, ITEM), await itemView(ctx, id, "rename-helper")];
      const whole = (await view(ctx, id)).chains;
      return [constants.changedFor, helper.changedFor, constants.chains.map((c) => [c.n, c.alsoChanged]), whole.map((c) => [c.n, c.alsoChanged])];
    };
    expect(await lines()).toEqual([
      [{ chain: 2, item: null }],
      [{ chain: 1, item: { id: ITEM, title: "Constants grow a fourth" } }],
      [[1, [{ id: "rename-helper", title: "The helper's file is renamed" }]]],
      [[2, [{ id: ITEM, title: "Constants grow a fourth" }]]],
    ]);

    await act(ctx, id, { kind: "settle", settled: true });
    expect(await lines()).toEqual([[], [], [[1, []]], [[2, []]]]);
  });

  it("keeps a removed item's chains, stamped, and shows none of them on a later item of the same id", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await good(startChain(ctx, id));
    await good(startChain(ctx, id, { kind: "item", item: "rename-helper" as ItemId }, "Keep the old name."));
    expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: [ITEM] }))).toEqual({ removed: [ITEM] });
    expect(rows(ctx, "SELECT n, item_gone_at IS NOT NULL AS gone FROM chain ORDER BY n")).toEqual([
      { n: 1, gone: 1 },
      { n: 2, gone: 0 },
    ]);
    expect(await refused(ctx, id, { kind: "request_chain", chain: 1, text: "Why?" })).toEqual({
      status: 409,
      code: "invalid_action",
      message: "This chain's item was removed from the review, so the chain takes no more words.",
    });
    // It can still be resolved.
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    expect(rows(ctx, "SELECT n, approved_at IS NOT NULL AS approved FROM chain WHERE n = 1")).toEqual([{ n: 1, approved: 1 }]);
    expect(await bad(startChain(ctx, id))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item ${ITEM}` });

    await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: null,
        files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) },
      }),
    );
    expect(await chainsOf(ctx, id)).toEqual([]);
    expect((await chainsOf(ctx, id, "rename-helper")).map(([n, , state]) => [n, state])).toEqual([[2, "open"]]);
    expect(await good(startChain(ctx, id))).toEqual({ chain: 3 });
    expect(await statesOf(ctx, id)).toEqual([[3, "open"]]);
  });

  it("lists every item's chains on the review's view, a removed item's among them, and counts an item with a chain the user hasn't approved as commented on", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const listedOf = async () => (await view(ctx, id)).itemChains.map((c) => [c.n, c.anchor.kind, c.anchor.kind === "review" ? null : c.anchor.item, c.state, c.gone, c.entries.map((e) => e.text)]);
    const reviewedOf = async () => {
      const v = await view(ctx, id);
      return [v.items.map((i) => [i.id, i.commented]), v.tally];
    };
    expect(await listedOf()).toEqual([]);
    await good(startChain(ctx, id));
    await good(startChain(ctx, id, { kind: "review" }, "Order the chapters by risk."));
    await good(startChain(ctx, id, { kind: "item", item: "rename-helper" as ItemId }, "Keep the old name."));
    // The chain about the whole review is the overview's, in `chains`, and the list holds the items' chains.
    expect(await listedOf()).toEqual([
      [1, "section", ITEM, "open", false, ["Say what b must fit."]],
      [3, "item", "rename-helper", "open", false, ["Keep the old name."]],
    ]);
    expect((await view(ctx, id)).chains.map((c) => c.n)).toEqual([2]);
    expect(await reviewedOf()).toEqual([
      [
        [ITEM, true],
        ["rename-helper", true],
      ],
      { total: 2, approved: 0, stale: 0, inThread: 0, commented: 2, none: 0 },
    ]);
    // The list counts the same, so Home agrees with the open review.
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.tally).toEqual({ total: 2, approved: 0, stale: 0, inThread: 0, commented: 2, none: 0 });

    // An item whose every chain is approved waits on the user's verdict again, and the item reads its approval first.
    await act(ctx, id, { kind: "approve_chain", chain: 3 as ChainN });
    expect(await refused(ctx, id, { kind: "approve", item: ITEM, expected: (await view(ctx, id)).items.find(i => i.id === ITEM)?.decisionToken })).toMatchObject({ code: "invalid_action" });
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    await act(ctx, id, { kind: "approve", item: ITEM });
    expect(await reviewedOf()).toEqual([
      [
        [ITEM, false],
        ["rename-helper", false],
      ],
      { total: 2, approved: 1, stale: 0, inThread: 0, commented: 0, none: 1 },
    ]);

    // A removed item's chains stay on the list, marked, and comment on no later item of the same id.
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect(await listedOf()).toEqual([
      [1, "section", ITEM, "approved", false, ["Say what b must fit."]],
      [3, "item", "rename-helper", "approved", true, ["Keep the old name."]],
    ]);
  });

  it("goes with its review when the review is deleted, and leaves another review's", async () => {
    const ctx = await setup();
    const doomed = await reviewed(ctx);
    const kept = await reviewed(ctx);
    await good(startChain(ctx, doomed));
    await good(startChain(ctx, doomed, { kind: "review" }, "Order the chapters by risk."));
    await act(ctx, doomed, { kind: "request_chain", chain: 1 as ChainN, text: "And name the limit." });
    await good(startChain(ctx, kept));
    await act(ctx, doomed, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    expect(await good(ui<{ deleted: ReviewId }>(ctx, "DELETE", `/v1/ui/reviews/${doomed}`))).toEqual({ deleted: doomed });
    expect(rows(ctx, "SELECT review_id, n FROM chain")).toEqual([{ review_id: kept, n: 1 }]);
    expect(rows(ctx, "SELECT review_id, chain_n, seq FROM chain_entry")).toEqual([{ review_id: kept, chain_n: 1, seq: 1 }]);
    expect(await bad(startChain(ctx, doomed))).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("rounds", () => {
  const ITEM = "app-constants" as ItemId;
  /** The thread `review new --thread` attached, which writes the review and so is its author. */
  const AUTHOR = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  /** The first thread the fake T3 starts. */
  const STARTED = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const CLOSED_MID_SEND = "Review Assistant closed while sending this. The message may have arrived. Check Activity before retrying.";
  const T3_ERROR = "t3 did not answer within 15 s";

  /** `seeded` with the author attached, which T3 has, idle. */
  async function authored(ctx: Ctx): Promise<ReviewId> {
    ctx.bridge.statuses.set(AUTHOR, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
    return seeded(ctx, AUTHOR);
  }
  /** Two chains in the open round: one on the first item with two requests, and one about the whole review. */
  const retry = async (ctx: Ctx, id: ReviewId, round: number) => {
    await act(ctx, id, { kind: "retry_round", round: round as RoundN });
    await ctx.server.service.idle();
  };
  const roundsOf = async (ctx: Ctx, id: ReviewId) => (await view(ctx, id)).rounds;
  const poll = (ctx: Ctx) => ctx.server.service.pollRounds();
  const polls = async (ctx: Ctx, count: number) => {
    for (let i = 0; i < count; i += 1) await poll(ctx);
  };
  /** `review reply` from a thread, the author unless another is named. */
  /** A chain's log as the author reads it, without the times. */
  const ending = (ctx: Ctx) => `\nIf \`review\` is not on your PATH, run it as \`node "${cliPath()}"\`.\nSet REVIEW_HOME=${resolve(ctx.home)} on every review command.`;

  describe("a sync or a tighten", () => {
    const NOTHING_TO_SYNC = { status: 409, code: "invalid_action", message: "Every item matches the code, and every changed file has an item, so there is nothing to sync." };
    const NOTHING_TO_TIGHTEN = { status: 409, code: "invalid_action", message: "No item's words draw a warning, the review has a reading order, and its PR description is written and draws none, so there is nothing to tighten." };
    const SYNC_UNDERWAY = { status: 409, code: "invalid_action", message: "A sync round is still being sent or worked on. Send another once the author has finished." };
    const TIGHTEN_UNDERWAY = { status: 409, code: "invalid_action", message: "A tighten round is still being sent or worked on. Send another once the author has finished." };
    const IN_ORDER = [
      { why: "The helper moves", items: ["rename-helper"] },
      { why: "Constants grow", items: ["app-constants"] },
    ];
    const syncMessage = (ctx: Ctx, id: ReviewId, round: number, counts: string) =>
      `[review] review ${id} · round ${round} · sync\nThe tip's code moved since the review last matched it. ${counts}\nBring each item up to date with the code, and cover each file with an item. Change no code.\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
    const NO_ORDER = "This review has no reading order.\nTighten this review: write the reading order. Change no code.";
    const tightenMessage = (ctx: Ctx, id: ReviewId, round: number) =>
      `[review] review ${id} · round ${round} · tighten\n${NO_ORDER}\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
    const ONLY_LEGACY = "No item reads behind the code, and 1 changed file has no item.";
    const sendChore = async (ctx: Ctx, id: ReviewId, kind: "send_sync" | "send_tighten") => {
      await act(ctx, id, { kind });
      await ctx.server.service.idle();
    };
    const chores = async (ctx: Ctx, id: ReviewId) => {
      const v = await view(ctx, id);
      return { sync: v.sync, tighten: v.tighten };
    };
    /** Moves the tip on, so the first item reads behind the code. */
    const moveTip = (ctx: Ctx) => {
      ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
      ctx.repo.commit("b is 21 now");
    };
    /** Commits both items as they are, or with the renamed helper's item listing the deleted legacy.txt too, and `extra` in review.json. */
    const commitAll = (ctx: Ctx, id: ReviewId, thread: ThreadId | null, cover: boolean, extra: Record<string, unknown> = {}) =>
      good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], extra),
            "items/app-constants/item.json": itemJson(CONSTANTS),
            "items/rename-helper/item.json": itemJson(cover ? { ...RENAME, files: [...RENAME.files, "legacy.txt"] } : RENAME),
          },
        }),
      );
    /** Pulls one item as `review pull --item` does and commits the copy as it came. */
    const commitPulled = async (ctx: Ctx, id: ReviewId, thread: ThreadId, item: string) => {
      const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=${item}`));
      return good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: pulled.files }));
    };
    const running = (ctx: Ctx, thread: ThreadId) =>
      ctx.bridge.statuses.set(thread, { kind: "ok", status: { status: "running", activeRunId: "run:9", latestRunId: "run:9", pending: 0, link: null, worktreePath: null } });

    it("sends a sync to the author at rest, gives it the work, says what is left after each commit, and reads the round over once the author rests", async () => {
      let ctx = await setup();
      const id = await authored(ctx);
      moveTip(ctx);
      await refresh(ctx, id);
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 1, uncovered: 1, round: null }, tighten: null });

      await sendChore(ctx, id, "send_sync");
      expect(ctx.bridge.sent).toEqual([{ thread: AUTHOR, message: syncMessage(ctx, id, 1, "1 item reads behind the code, and 1 changed file has no item.") }]);
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 1, uncovered: 1, round: { n: 1, status: { kind: "working" } } }, tighten: null });
      // A sync is no changes round, so the window's list of rounds is as it was.
      expect(await roundsOf(ctx, id)).toEqual({ open: [], underway: [] });
      expect(rows(ctx, "SELECT n, kind, author_n, sent_at IS NOT NULL AS sent, over_at FROM round")).toEqual([{ n: 1, kind: "sync", author_n: 1, sent: 1, over_at: null }]);
      expect(ctx.bridge.started).toHaveLength(1);

      const context = await contextOf(ctx, id, AUTHOR);
      expect([context.rounds, context.thread?.author, context.next]).toEqual([
        { rounds: [], chains: [], sync: { behind: [ITEM], uncovered: ["legacy.txt"], unread: null, rounds: [1] }, tighten: null },
        true,
        [`review pull ${id} --item ${ITEM}`, `review pull ${id}`, `review commit ${id} --note "<what changed>"`],
      ]);

      // Each commit from the author says what the sync still asks for. A whole copy committed unchanged says nothing of
      // an item's words, so the item still reads behind. The item pulled alone and committed unchanged says they still
      // hold. A commit from no thread says nothing of the sync.
      expect((await commitAll(ctx, id, AUTHOR, false)).sync).toEqual({ behind: [ITEM], uncovered: ["legacy.txt"], unread: null });
      expect((await commitPulled(ctx, id, AUTHOR, ITEM)).sync).toEqual({ behind: [], uncovered: ["legacy.txt"], unread: null });
      expect((await commitAll(ctx, id, null, true)).sync).toBeNull();
      expect((await commitAll(ctx, id, AUTHOR, true)).sync).toEqual({ behind: [], uncovered: [], unread: null });
      expect(await refused(ctx, id, { kind: "send_sync" })).toEqual(SYNC_UNDERWAY);

      // The author's run comes to rest. Two idle readings say so, and the round is over.
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 0, uncovered: 0, round: null }, tighten: null });
      const [over] = rows(ctx, "SELECT over_at FROM round WHERE n = 1");
      expect(typeof over?.over_at).toBe("string");
      const rested = await contextOf(ctx, id, AUTHOR);
      expect([rested.rounds, rested.todo, rested.next]).toEqual([null, [NOTHING_WAITING], []]);
      expect(await refused(ctx, id, { kind: "send_sync" })).toEqual(NOTHING_TO_SYNC);

      // The author runs again, for the user in T3, and the app restarts. The round stays over, and nothing reads the author for it.
      running(ctx, AUTHOR);
      const asked = ctx.bridge.asked.length;
      await polls(ctx, 2);
      ctx = await restarted(ctx);
      await polls(ctx, 2);
      expect([await chores(ctx, id), ctx.bridge.asked.length, rows(ctx, "SELECT over_at FROM round WHERE n = 1")]).toEqual([
        { sync: { behind: 0, uncovered: 0, round: null }, tighten: null },
        asked,
        [over],
      ]);
    });

    it("starts an author with the sync as its first message when the review has none", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await sendChore(ctx, id, "send_sync");
      expect(ctx.bridge.started.map((s) => [s.title, s.message, s.worktree])).toEqual([["Make the requested changes: Feature work", syncMessage(ctx, id, 1, ONLY_LEGACY), null]]);
      expect([ctx.bridge.sent, rows(ctx, `SELECT author_n FROM review WHERE id = '${id}'`), rows(ctx, "SELECT n, kind, author_n FROM round")]).toEqual([
        [],
        [{ author_n: 1 }],
        [{ n: 1, kind: "sync", author_n: 1 }],
      ]);
      expect((await view(ctx, id)).threads.map((t) => [t.n, t.scope, t.thread])).toEqual([[1, { kind: "review", purpose: "rounds" }, STARTED]]);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
      expect((await contextOf(ctx, id, STARTED)).rounds?.sync).toEqual({ behind: [], uncovered: ["legacy.txt"], unread: null, rounds: [1] });
      // The send started the author, so the round stores that it knew the author had no run before it.
      expect(rows(ctx, "SELECT prior_known, prior_run FROM round")).toEqual([{ prior_known: 1, prior_run: null }]);
    });

    it("refuses a sync with nothing to sync, a tighten with nothing to tighten, and either on a review with no items, and writes no round", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await commitAll(ctx, id, null, true, { path: IN_ORDER });
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 0, uncovered: 0, round: null }, tighten: null });
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "send_tighten" })]).toEqual([NOTHING_TO_SYNC, NOTHING_TO_TIGHTEN]);
      expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent, ctx.bridge.started.length]).toEqual([[], [], 1]);
      // A review with no items is still being written, so each changed file reads as one with no item, and the agent
      // writing it covers them. It has nothing to sync, and nothing to tighten.
      const empty = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Empty", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
      expect((await chores(ctx, empty)).sync.uncovered).toBeGreaterThan(0);
      expect([await refused(ctx, empty, { kind: "send_sync" }), await refused(ctx, empty, { kind: "send_tighten" })]).toEqual([
        { status: 409, code: "invalid_action", message: "This review has no items yet, so there is nothing to sync. The agent that writes it covers every changed file." },
        NOTHING_TO_TIGHTEN,
      ]);
      expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent, ctx.bridge.started.length]).toEqual([[], [], 1]);
    });

    it("refuses a sync while git can't be read", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await authored(ctx);
      reader.failNext("git broke");
      expect(await refused(ctx, id, { kind: "send_sync" })).toMatchObject({ status: 409, code: "git_unavailable" });
      expect(rows(ctx, "SELECT n FROM round")).toEqual([]);
    });

    it("refuses a second sync or tighten while one is underway, and both on a settled review, with the rounds still out read as stopped", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await sendChore(ctx, id, "send_sync");
      await sendChore(ctx, id, "send_tighten");
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "send_tighten" })]).toEqual([SYNC_UNDERWAY, TIGHTEN_UNDERWAY]);
      expect(rows(ctx, "SELECT n, kind FROM round ORDER BY n")).toEqual([
        { n: 1, kind: "sync" },
        { n: 2, kind: "tighten" },
      ]);
      expect((await refused(ctx, id, {kind: "settle", settled: true})).message).toMatch(/session/);
    });

    it("keeps T3's words on a sync it refused, sends it on Retry, and retries a run that failed and an author T3 lost", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendMode = "fail";
      await sendChore(ctx, id, "send_sync");
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT n, author_n, sent_at, send_error FROM round")]).toEqual([
        { n: 1, status: { kind: "unsent", error: T3_ERROR } },
        [{ n: 1, author_n: null, sent_at: null, send_error: T3_ERROR }],
      ]);
      ctx.bridge.sendMode = "deliver";
      await retry(ctx, id, 1);
      const sent = { thread: AUTHOR, message: syncMessage(ctx, id, 1, ONLY_LEGACY) };
      expect([ctx.bridge.sent, (await chores(ctx, id)).sync.round]).toEqual([[sent], { n: 1, status: { kind: "working" } }]);

      ctx.bridge.finish(AUTHOR, true);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at FROM round")]).toEqual([{ n: 1, status: { kind: "failed" } }, [{ over_at: null }]]);
      await retry(ctx, id, 1);
      expect([ctx.bridge.sent, (await chores(ctx, id)).sync.round]).toEqual([[sent, sent], { n: 1, status: { kind: "working" } }]);

      ctx.bridge.gone(AUTHOR);
      await ctx.server.service.pollAsks();
      await poll(ctx);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "lost" } });
      await retry(ctx, id, 1);
      expect((await chores(ctx, id)).sync.round?.status).toMatchObject({ kind: "unsent", error: expect.stringContaining("release") });
      expect(ctx.bridge.started).toHaveLength(1);
      const lease = (await view(ctx, id)).coordination!.leases[0]!;
      expect(await ctx.server.service.coordinate(id, { kind: "release_session", operation: lease.holder.id, confirmedStopped: true })).toMatchObject({ ok: true });
      await retry(ctx, id, 1);
      expect([ctx.bridge.started.slice(1).map((s) => s.message), rows(ctx, "SELECT n, author_n FROM round"), (await chores(ctx, id)).sync.round]).toEqual([
        [sent.message],
        [{ n: 1, author_n: 2 }],
        { n: 1, status: { kind: "working" } },
      ]);
      ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
    });

    it("sends a tighten to the author, gives it the work and validate, and reads the round over once the author rests, after a restart too", async () => {
      let ctx = await setup();
      const id = await authored(ctx);
      await sendChore(ctx, id, "send_tighten");
      expect(ctx.bridge.sent).toEqual([{ thread: AUTHOR, message: tightenMessage(ctx, id, 1) }]);
      expect([(await chores(ctx, id)).tighten, await roundsOf(ctx, id), rows(ctx, "SELECT n, kind, author_n FROM round")]).toEqual([
        { n: 1, status: { kind: "working" } },
        { open: [], underway: [] },
        [{ n: 1, kind: "tighten", author_n: 1 }],
      ]);
      const context = await contextOf(ctx, id, AUTHOR);
      expect([context.rounds, context.next]).toEqual([
        { rounds: [], chains: [], sync: null, tighten: { items: [], hasPath: false, pr: "ok", rounds: [1] } },
        [`review pull ${id}`, `review validate ${id}`, `review commit ${id} --note "<what changed>"`],
      ]);

      // The tip moves while the tighten is out. An author owing a tighten alone reads no code, so an item it rewords
      // with the same files still reads behind the code.
      moveTip(ctx);
      const reworded = await good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread: AUTHOR,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
            "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "The constants grow by one." }),
            "items/rename-helper/item.json": itemJson(RENAME),
          },
        }),
      );
      expect([reworded.changed, (await contextOf(ctx, id, AUTHOR)).items.map((i) => [i.id, i.freshness])]).toEqual([
        ["app-constants"],
        [
          ["app-constants", "behind"],
          ["rename-helper", "current"],
        ],
      ]);

      // The author writes the reading order. Its commit says nothing of a sync, since no sync round is out.
      expect((await commitAll(ctx, id, AUTHOR, false, { path: IN_ORDER })).sync).toBeNull();
      expect(await refused(ctx, id, { kind: "send_tighten" })).toEqual(TIGHTEN_UNDERWAY);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).tighten, (await contextOf(ctx, id, AUTHOR)).rounds]).toEqual([null, null]);
      expect(await refused(ctx, id, { kind: "send_tighten" })).toEqual(NOTHING_TO_TIGHTEN);

      running(ctx, AUTHOR);
      const asked = ctx.bridge.asked.length;
      ctx = await restarted(ctx);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).tighten, ctx.bridge.asked.length, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, asked, [{ over: 1 }]]);
    });

    it("asks for the PR description beside the reading order when the review has none, and has nothing to tighten once the author writes it", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      // The author's commit leaves pr out, which keeps the stored one, so the description is taken off in the store.
      const db = new DatabaseSync(dbFile(ctx.home));
      db.prepare("UPDATE review SET pr_json = NULL WHERE id = ?").run(id);
      db.close();
      await commitAll(ctx, id, null, false, { path: IN_ORDER });
      expect([(await view(ctx, id)).pr, (await view(ctx, id)).needsTightening]).toEqual([null, 0]);
      await sendChore(ctx, id, "send_tighten");
      expect(ctx.bridge.sent.map((s) => s.message.split("\n").slice(0, 3))).toEqual([
        [
          `[review] review ${id} · round 1 · tighten`,
          "This review has no PR description.",
          "Tighten this review: keep the reading order, and place any item it leaves out. Last, write the PR description in review.json's pr, from what the items say. Change no code.",
        ],
      ]);
      expect((await contextOf(ctx, id, AUTHOR)).rounds?.tighten).toEqual({ items: [], hasPath: true, pr: "missing", rounds: [1] });
      // The author writes it, reading no code, and once it rests there is nothing left to tighten.
      expect(await commitAll(ctx, id, AUTHOR, false, { pr: PR })).toMatchObject({ pr: true, warnings: [] });
      expect((await view(ctx, id)).pr).toEqual(PR);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect(await refused(ctx, id, { kind: "send_tighten" })).toEqual(NOTHING_TO_TIGHTEN);
    });

    it("stamps under a sync only an item the author's commit says it read: one it rewrote, or one it committed alone", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      moveTip(ctx);
      ctx.repo.write("src/new-name.ts", "export const renamed = 2;\n");
      ctx.repo.commit("the helper changes");
      await sendChore(ctx, id, "send_sync");
      expect((await contextOf(ctx, id, AUTHOR)).rounds?.sync?.behind).toEqual(["app-constants", "rename-helper"]);
      // A whole copy with one item rewritten: that item is stamped, and the one committed as it was still reads behind.
      const whole = await good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread: AUTHOR,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
            "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "b is 21 now." }),
            "items/rename-helper/item.json": itemJson(RENAME),
          },
        }),
      );
      expect([whole.changed, whole.unchanged, whole.sync?.behind]).toEqual([["app-constants"], 1, ["rename-helper"]]);
      // That item pulled alone and committed unchanged says its words still hold.
      const alone = await commitPulled(ctx, id, AUTHOR, "rename-helper");
      expect([alone.changed, alone.unchanged, alone.sync?.behind]).toEqual([[], 1, []]);
    });

    it("stops a sync whose author shows no run after it, without ending it, and sends it again on Retry", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendStartsRun = false;
      await sendChore(ctx, id, "send_sync");
      await polls(ctx, QUIET_POLLS - 1);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
      await poll(ctx);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at FROM round")]).toEqual([{ n: 1, status: { kind: "stopped" } }, [{ over_at: null }]]);
      // The round is not over, so the author still owes its work.
      expect((await contextOf(ctx, id, AUTHOR)).rounds?.sync?.rounds).toEqual([1]);
      ctx.bridge.sendStartsRun = true;
      await retry(ctx, id, 1);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
    });

    it("refuses Retry of a sync a newer sync replaced, and sends the newer one again", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      moveTip(ctx);
      ctx.bridge.sendMode = "fail";
      await sendChore(ctx, id, "send_sync");
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.sendStartsRun = false;
      await sendChore(ctx, id, "send_sync");
      expect(rows(ctx, "SELECT n, kind, sent_at IS NOT NULL AS sent FROM round")).toEqual([
        { n: 1, kind: "sync", sent: 0 },
        { n: 2, kind: "sync", sent: 1 },
      ]);
      expect(await refused(ctx, id, { kind: "retry_round", round: 1 as RoundN })).toEqual({
        status: 409,
        code: "invalid_action",
        message: "A newer sync round was sent after this one and asks for all it did, so only the newer one can be sent again.",
      });
      await polls(ctx, QUIET_POLLS);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 2, status: { kind: "stopped" } });
      ctx.bridge.sendStartsRun = true;
      await retry(ctx, id, 2);
      expect([ctx.bridge.sent.length, (await chores(ctx, id)).sync.round]).toEqual([2, { n: 2, status: { kind: "working" } }]);
    });

    describe("across a restart, from the author's runs the round stored", () => {
      const SEEN = "SELECT prior_known, prior_run, ran_at IS NOT NULL AS ran FROM round";
      /**
       * A sync sent to the author, read once as the send leaves it, and the app restarted. The watch knew nothing of the
       * author before the send, so that reading is what the round stores: the run it shows, and whether it shows one going.
       */
      const sentThenRestarted = async (startsRun: boolean) => {
        let ctx = await setup();
        const id = await authored(ctx);
        moveTip(ctx);
        ctx.bridge.sendStartsRun = startsRun;
        await sendChore(ctx, id, "send_sync");
        expect(rows(ctx, SEEN)).toEqual([startsRun ? { prior_known: 1, prior_run: `run:${AUTHOR}:ordinal:2`, ran: 1 } : { prior_known: 1, prior_run: `run:${AUTHOR}:ordinal:1`, ran: 0 }]);
        ctx = await restarted(ctx);
        return { ctx, id };
      };

      it("reads a sync over whose run ended while the app was closed", async () => {
        const { ctx, id } = await sentThenRestarted(true);
        ctx.bridge.finish(AUTHOR);
        await polls(ctx, 2);
        expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
      });

      it("reads a sync working whose run is still going, then over once it ends", async () => {
        const { ctx, id } = await sentThenRestarted(true);
        await poll(ctx);
        expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
        ctx.bridge.finish(AUTHOR);
        await polls(ctx, 2);
        expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
      });

      it("stops a sync whose author shows no run at all, without ending it", async () => {
        const { ctx, id } = await sentThenRestarted(false);
        await polls(ctx, QUIET_POLLS - 1);
        expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
        await poll(ctx);
        expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at FROM round")]).toEqual([{ n: 1, status: { kind: "stopped" } }, [{ over_at: null }]]);
      });
    });

    it("tells the author of a sync that git can't be read, in its context and after a commit, never that nothing is left", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await authored(ctx);
      moveTip(ctx);
      await sendChore(ctx, id, "send_sync");
      reader.failNext("git broke");
      const sync = (await contextOf(ctx, id, AUTHOR)).rounds?.sync;
      expect([sync?.behind, sync?.uncovered, sync?.unread]).toEqual([[], [], expect.stringContaining("git broke")]);
      reader.failNext("git broke");
      const committed = (await commitAll(ctx, id, AUTHOR, false)).sync;
      expect([committed?.behind, committed?.uncovered, committed?.unread]).toEqual([[], [], expect.stringContaining("git broke")]);
    });

    it("refuses a sync, and its Retry, while no checkout has the tip out, and sends a tighten all the same", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendMode = "fail";
      await sendChore(ctx, id, "send_sync");
      ctx.bridge.sendMode = "deliver";
      git(ctx.repo.root, "branch", "feature-2", "feature");
      await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
      const NO_CHECKOUT = { status: 409, code: "invalid_action", message: "No checkout has feature-2 out, so the author has nowhere to work on it. Check it out, then send the round again." };
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "retry_round", round: 1 })]).toEqual([NO_CHECKOUT, NO_CHECKOUT]);
      await sendChore(ctx, id, "send_tighten");
      expect(rows(ctx, "SELECT n, kind, sent_at IS NOT NULL AS sent FROM round ORDER BY n")).toEqual([
        { n: 1, kind: "sync", sent: 0 },
        { n: 2, kind: "tighten", sent: 1 },
      ]);
    });

    it("asks only for the latest sync: one sent after the last failed takes its place, and only it ends", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await sendChore(ctx, id, "send_sync");
      ctx.bridge.finish(AUTHOR, true);
      await polls(ctx, 2);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "failed" } });
      await sendChore(ctx, id, "send_sync");
      expect([(await contextOf(ctx, id, AUTHOR)).rounds?.sync?.rounds, (await chores(ctx, id)).sync.round]).toEqual([[2], { n: 2, status: { kind: "working" } }]);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect(rows(ctx, "SELECT n, over_at IS NOT NULL AS over FROM round ORDER BY n")).toEqual([
        { n: 1, over: 0 },
        { n: 2, over: 1 },
      ]);
      // Nothing is owed now, so the author is not read again.
      const asked = ctx.bridge.asked.length;
      await polls(ctx, 2);
      expect(ctx.bridge.asked.length).toBe(asked);
    });

    it("reads a tighten the app closed while sending as not sent, and sends it on Retry", async () => {
      let ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendMode = "hang";
      await act(ctx, id, { kind: "send_tighten" });
      await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
      expect((await chores(ctx, id)).tighten).toEqual({ n: 1, status: { kind: "sending" } });
      ctx = await restarted(ctx);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      expect((await chores(ctx, id)).tighten).toEqual({ n: 1, status: { kind: "unsent", error: CLOSED_MID_SEND } });
      await retry(ctx, id, 1);
      expect([ctx.bridge.sent.at(-1), (await chores(ctx, id)).tighten]).toEqual([{ thread: AUTHOR, message: tightenMessage(ctx, id, 1) }, { n: 1, status: { kind: "working" } }]);
    });
  });
});

describe("versioned review decisions", () => {
  const path = "src/app.ts";

  it("publishes the guide and items together even when coverage started on an empty review", async () => {
    const ctx = await setup();
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Opening", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const id = made.review.id;
    let release!: () => void, started!: () => void;
    const held = new Promise<void>(done => { release = done; });
    const reading = new Promise<void>(done => { started = done; });
    const files = Coverage.prototype.files;
    const spy = vi.spyOn(Coverage.prototype, "files").mockImplementationOnce(async function(this: Coverage, ...args) {
      started();
      await held;
      return files.apply(this, args);
    });
    const pending = view(ctx, id);
    try {
      await reading;
      await good(agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        thread: null, files: {
          "review.json": manifest(id, undefined, ["app-constants"], { guide: { purpose: "Review the new constants" } }),
          "items/app-constants/item.json": itemJson(CONSTANTS),
        },
      }));
    } finally {
      release();
      spy.mockRestore();
    }
    const published = await pending;
    expect(published.guide?.purpose).toBe("Review the new constants");
    expect(published.items.map(i => i.id)).toEqual(["app-constants"]);
    expect(published.chapters[0]?.ready).toBe(true);
    expect(published.files.find(f => f.path === path)?.items).toEqual(["app-constants"]);
  });

  it("identifies the actual Git objects behind a binary addition and a pure rename", async () => {
    const ctx = await setup();
    const name = "src/icon[1].bin";
    ctx.repo.write(name, "a\0b");
    ctx.repo.commit("Add a three-byte icon");
    const id = await seeded(ctx);
    const open = (path: string) => good(ui<FileDiff>(ctx, "GET", "/v1/ui/reviews/" + id + "/diff?context=file&path=" + encodeURIComponent(path)));
    const binary = await open(name);
    expect(binary.text).toBeNull();
    expect(binary.objects).toEqual({
      before: null, after: { mode: "100644", oid: ctx.repo.sha("HEAD:" + name), bytes: 3 },
    });
    const rename = await open("src/new-name.ts");
    expect(rename.objects?.before?.oid).toBe(ctx.repo.sha("main:src/old-name.ts"));
    expect(rename.objects?.after).toEqual(rename.objects?.before);
    expect((await open(path)).objects).toBeUndefined();
  });

  it("merges independent block decisions from two windows without reapproving a withdrawn range", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const route = "/v1/ui/reviews/" + id + "/workspace";
    const file = (await view(ctx, id)).files.find((f) => f.path === path)!;
    const mark = { kind: "file", path, fingerprint: file.fingerprint };
    const save = (data: object) => ui(ctx, "POST", route, { ...mark, ...data });
    await good(save({ block: 0, previous: [], value: [0] }));
    // Both windows see block 0 checked. A unchecks it while B checks 1.
    await good(save({ block: 0, previous: [0], value: [] }));
    expect(await good(save({ block: 1, previous: [0], value: "all" }))).toEqual({ ...mark, value: [1] });
    expect(await good(ui(ctx, "GET", route))).toContainEqual({ ...mark, value: [1] });
    // A stale undo would silently withdraw someone else's work. File-wide decisions compare all ranges.
    expect((await bad(save({ block: 0, previous: [0], value: [] }))).code).toBe("invalid_action");
    expect((await bad(save({ previous: [], value: "all" }))).code).toBe("invalid_action");
    expect((await bad(save({ previous: [1], block: 0, value: [] }))).code).toBe("invalid_action");
    expect((await bad(save({ previous: [1], block: 2, value: "all" }))).code).toBe("invalid_action");
    expect((await bad(save({ block: 0, value: "all" }))).code).toBe("invalid_action");
    expect((await good(save({ previous: [1], block: 0, value: "all" })))).toEqual({ ...mark, value: "all" });
    expect(await good(save({ previous: "all", block: 1, value: [0] }))).toEqual({ ...mark, value: [0] });
    expect((await view(ctx, id)).files.find(f => f.path === path)?.coverage).toMatchObject({ selection: [0], approved: false });
    expect((await itemView(ctx, id, "app-constants")).approval.state).toBe("none");
  });

  it("cannot replay a decision after another window undoes and reapproves the same item on unchanged code", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const before = await itemView(ctx, id, "app-constants");
    const item = before.id;
    const press = async (kind: "approve" | "unapprove", expected?: string) =>
      (await act(ctx, id, { kind, item, expected })).items.find(i => i.id === item)!;
    const first = await press("approve", before.decisionToken);
    const opened = await press("unapprove", first.decisionToken);
    expect(opened.approval.state).toBe("none");
    expect((await refused(ctx, id, { kind: "approve", item, expected: before.decisionToken })).code).toBe("invalid_action");
    const later = await press("approve", opened.decisionToken);
    expect(later.decisionToken).not.toEqual(first.decisionToken);
    expect((await refused(ctx, id, { kind: "unapprove", item, expected: first.decisionToken })).code).toBe("invalid_action");
    expect((await itemView(ctx, id, item)).approval).toEqual(later.approval);
    expect((await press("unapprove", later.decisionToken)).approval.state).toBe("none");
  });

  it("refuses a click for obsolete code, including before a UI refresh", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const item = await itemView(ctx, id, "app-constants");
    const file = (await view(ctx, id)).files.find((file) => file.path === path)!;
    expect(item.decisionToken).toMatch(/^[a-f0-9]{64}$/);
    ctx.repo.write(path, "export const b = 77;\n");
    ctx.repo.commit("someone edited the displayed code");
    expect((await refused(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken })).message).toMatch(/changed/i);
    expect((await bad(ui(ctx, "POST", "/v1/ui/reviews/" + id + "/workspace", { kind: "file", path, value: "all", fingerprint: file.fingerprint }))).message).toMatch(/changed/i);
    expect((await itemView(ctx, id, item.id)).approval.state).toBe("none");
    expect(rows(ctx, "SELECT * FROM review_decision")).toEqual([]);
  });

  it("commits just the inspected file, retains unrelated staged work and revokes affected approvals", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const base = "/v1/ui/reviews/" + id;
    const item = await itemView(ctx, id, "app-constants");
    const accepted = await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    const file = accepted.files.find((file) => file.path === path)!;
    expect(file.coverage).toMatchObject({ approved: false, unmapped: true }); // Named without line evidence.
    const fingerprint = file.fingerprint;
    await good(ui(ctx, "POST", base + "/workspace", { kind: "file", path, value: "all", fingerprint, previous: [] }));
    const { text, revision } = await good(ui<{ text: string; revision: string }>(ctx, "POST", base + "/source", { path, fingerprint }));
    const root = ctx.repo.root;
    ctx.repo.write("docs/notes.md", "Local staged note\n");
    git(root, "add", "--", "docs/notes.md");
    ctx.repo.write("other.md", "Untracked\n");
    const edited = text.replace("b = 20", "b = 21");
    const subject = "Adjust the upper limit after review";
    await bad(ui(ctx, "POST", base + "/source/commit", { path, revision, text: edited, subject: subject + "\nInvalid trailer" }));
    const { sha } = await good(ui<{ sha: string }>(ctx, "POST", base + "/source/commit", { path, revision, text: edited, subject }));
    expect(sha).toEqual(ctx.repo.sha("HEAD"));
    expect(git(root, "log", "-1", "--format=%s")).toBe(subject);
    expect(git(root, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")).toEqual(path);
    expect(git(root, "diff", "--cached", "--name-only")).toEqual("docs/notes.md");
    expect(readFileSync(join(root, "other.md"), "utf8")).toEqual("Untracked\n");
    expect(readFileSync(join(root, path), "utf8")).toBe(edited);
    const after = await view(ctx, id);
    expect(after.items.find((i) => i.id === item.id)?.approval.state).toBe("stale");
    expect(after.files.find((file) => file.path === path)?.coverage).toMatchObject({ approved: false, changed: true, covered: 1 });
    expect((await bad(ui(ctx, "POST", base + "/source/commit", { path, revision, text }))).message).toMatch(/changed/);
    expect(ctx.repo.sha("HEAD")).toBe(sha);
  });

  it("denies the agent token, out of scope paths and dirty or intervening writes", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const endpoint = "/v1/ui/reviews/" + id + "/source";
    const fingerprint = (await view(ctx, id)).files.find((file) => file.path === path)!.fingerprint;
    expect((await bad(agent(ctx, "POST", endpoint, { path, fingerprint }))).status).toBeGreaterThanOrEqual(400);
    for (const name of ["../.git/config", "docs/notes.md", "legacy.txt", ":(glob)**"]) {
      expect((await bad(ui(ctx, "POST", endpoint, { path: name, fingerprint }))).code).toBe("invalid_action");
    }
    const { revision } = await good(ui<{ revision: string }>(ctx, "POST", endpoint, { path, fingerprint }));
    const before = ctx.repo.sha("HEAD");
    ctx.repo.write(path, "external edit\n");
    const save = () => ui(ctx, "POST", endpoint + "/commit", { path, text: "my edit\n", revision });
    expect((await bad(save())).message).toMatch(/local changes/);
    expect(ctx.repo.sha("HEAD")).toEqual(before);
    expect(readFileSync(join(ctx.repo.root, path), "utf8")).toEqual("external edit\n");
    const head = ctx.repo.commit("external edit");
    expect((await bad(save())).message).toMatch(/changed/);
    expect(ctx.repo.sha("HEAD")).toEqual(head);
  });

  it("saves private state field by field and ignores stale keepalive values from another window", async () => {
    const ctx = await setup();
    const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
    const id = await seeded(ctx, author);
    const other = await seeded(ctx);
    const endpoint = (review: ReviewId) => "/v1/ui/reviews/" + review + "/navigation";
    await good(ui(ctx, "POST", endpoint(id), { _writtenAt: 40, page: "new", draft: "PRIVATE READING DRAFT" }));
    await good(ui(ctx, "POST", endpoint(id), { _writtenAt: 20, page: "old", editor: "src/app.ts" }));
    expect(await good(ui(ctx, "GET", endpoint(id)))).toEqual({ page: "new", draft: "PRIVATE READING DRAFT", editor: "src/app.ts" });
    expect(await good(ui(ctx, "GET", endpoint(other)))).toEqual({});
    expect((await bad(agent(ctx, "GET", endpoint(id)))).status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await contextOf(ctx, id, author))).not.toContain("PRIVATE READING DRAFT");
    expect((await bad(ui(ctx, "POST", endpoint(id), { _writtenAt: 9999999999999999, page: "bad" }))).code).toBe("usage");
  });
});

describe("history and dependency decisions", () => {
  const path = "src/app.ts";
  const base = (id: ReviewId) => "/v1/ui/reviews/" + id;
  const inspect = (ctx: Ctx, id: ReviewId, extra = {}) =>
    good(ui<import("../src/core/history/types").ChangeHistory>(ctx, "POST", base(id) + "/history", { path, ...extra }));
  async function edit(ctx: Ctx, id: ReviewId, from: number, to: number) {
    const fingerprint = (await view(ctx, id)).files.find((f) => f.path === path)!.fingerprint;
    const source = await good(ui<{ text: string; revision: string }>(ctx, "POST", base(id) + "/source", { path, fingerprint }));
    const text = source.text.replace("b = " + from, "b = " + to);
    const { sha } = await good(ui<{ sha: string }>(ctx, "POST", base(id) + "/source/commit", { path, revision: source.revision, text }));
    return sha;
  }

  it("separates the total change from each fix, refuses undo over a newer fix, and commits the confirmed inverse only", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const original = ctx.repo.sha("HEAD");
    const route = base(id) + "/history/revert";
    const fingerprint = (await view(ctx, id)).files.find((f) => f.path === path)!.fingerprint;
    await good(ui(ctx, "POST", base(id) + "/workspace", { kind: "file", path, value: "all", fingerprint, previous: [] }));
    const first = await edit(ctx, id, 20, 99);
    const stale = await inspect(ctx, id, { commit: first, reverse: true });
    expect(stale.revert).toHaveProperty("token");
    const second = await edit(ctx, id, 99, 123);
    const history = await inspect(ctx, id);
    expect(history).toMatchObject({ from: original, to: second, points: [{ kind: "file", sha: original }] });
    expect(history.commits.slice(0, 2).map((c) => [c.sha, c.origin])).toEqual([[second, "editor"], [first, "editor"]]);
    expect(history.diff?.text).toContain("b = 123");
    expect(history.diff?.text).toContain("b = 20");
    expect(history.diff?.text).not.toContain("b = 99");
    const single = await inspect(ctx, id, { commit: second });
    expect(single.diff?.text).toContain("b = 99");
    expect(single.diff?.text).not.toContain("b = 20");
    expect(single.from).toBe(first);
    expect((await inspect(ctx, id, { commit: first, reverse: true })).revert).toMatchObject({ reason: expect.stringContaining("depend") });
    await bad(ui(ctx, "POST", route, { path, commit: first, ...stale.revert }));
    expect(ctx.repo.sha("HEAD")).toBe(second);
    const reverse = await inspect(ctx, id, { commit: second, reverse: true });
    expect(reverse).toMatchObject({ from: second, to: first, revert: { token: expect.any(String) } });
    expect(reverse.diff?.text).toMatch(/^\+.*b = 99/m);
    const request = { path, commit: second, ...reverse.revert };
    await bad(agent(ctx, "POST", route, request));
    await bad(ui(ctx, "POST", route, { ...request, token: "a".repeat(64) }));
    ctx.repo.write("untracked.md", "draft");
    expect((await bad(ui(ctx, "POST", route, request))).message).toMatch(/local work/);
    expect(readFileSync(join(ctx.repo.root, "untracked.md"), "utf8")).toBe("draft");
    rmSync(join(ctx.repo.root, "untracked.md"));
    const reverted = await good(ui<{ sha: string }>(ctx, "POST", route, request));
    expect(ctx.repo.sha("HEAD")).toBe(reverted.sha);
    expect(ctx.repo.sha("HEAD^")).toBe(second);
    expect(git(ctx.repo.root, "rev-parse", "HEAD^{tree}")).toBe(git(ctx.repo.root, "rev-parse", first + "^{tree}"));
    expect((await inspect(ctx, id)).commits[0]?.origin).toBe("revert");
    await bad(ui(ctx, "POST", route, request));
    expect(ctx.repo.sha("HEAD")).toBe(reverted.sha);
  });

  it("disallows arbitrary history queries and unrecorded commits claiming an editor or agent trailer", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write(path, "unattributed");
    const commit = ctx.repo.commit("Review edit in " + path + "\n\nReview-Comment: " + id + "/1");
    const r = await inspect(ctx, id, { commit, reverse: true });
    expect(r.revert).toMatchObject({ reason: expect.stringMatching(/recorded/) });
    expect(r.commits[0]?.origin).toBe("other");
    for (const extra of [{ path: "outside.txt" }, { since: "a".repeat(40) }, { commit: "main" }, { commit: ctx.repo.sha("main") }, { file: "other.md" }]) {
      await bad(ui(ctx, "POST", base(id) + "/history", { path, ...extra }));
    }
  });

  it("groups unchanged consumers, reopens only my choices and remembers the rest across unrelated commits", async () => {
    const ctx = await setup();
    const consumers = ["one", "two", "three"];
    for (const name of consumers) ctx.repo.write("pages/" + name + ".tsx", 'import { b } from "../src/app.js";\nexport const value = b * 2;\n');
    ctx.repo.commit("Three consumers");
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Use b", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const id = made.review.id;
    const files = Object.fromEntries(consumers.map((name) => ["items/" + name + "/item.json", itemJson({ title: name, files: ["pages/" + name + ".tsx"] })]));
    await good(agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
      thread: null, files: { ...files, "review.json": manifest(id, undefined, consumers, { pr: PR }) },
    }));
    for (const name of consumers) {
      const item = await itemView(ctx, id, name);
      await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    }
    await edit(ctx, id, 20, 47);
    const changed = await view(ctx, id);
    expect(changed.items.every((i) => i.approval.state === "approved")).toBe(true);
    expect(changed.impacts).toHaveLength(1);
    const impact = changed.impacts![0]!;
    expect(impact.path).toBe(path);
    expect(impact.groups).toHaveLength(1);
    expect(impact.groups[0]?.reason).toBe("Imports b");
    expect(impact.groups[0]?.items.map((item) => item.id)).toEqual(["one", "three", "two"]);
    const route = base(id) + "/impacts";
    await bad(ui(ctx, "POST", route, { token: impact.token, reopen: ["unknown"] }));
    await good(ui(ctx, "POST", route, { token: impact.token, reopen: ["two"] }));
    expect((await view(ctx, id)).items.map((i) => i.approval.state)).toEqual(["approved", "none", "approved"]);
    ctx.repo.write("extra.md", "same behaviour");
    ctx.repo.commit("Unrelated");
    expect((await refresh(ctx, id)).impacts).toBeUndefined();
    await edit(ctx, id, 47, 48);
    const next = await view(ctx, id);
    expect(next.impacts?.[0]?.groups[0]?.items.map((i) => i.id)).toEqual(["one", "three"]);
    await bad(ui(ctx, "POST", route, { token: impact.token, reopen: [] }));
    await good(ui(ctx, "POST", route, { token: next.impacts![0]!.token, reopen: [] }));
    expect((await view(ctx, id)).impacts).toBeUndefined();
  });
});

class PrivateBridge extends FakeBridge {
}

describe("private learning and completion through the window", () => {
  it("reads a saved model list without starting a provider and requires an explicit UI request for discovery", async () => {
    const ctx = await setup(undefined, new PrivateBridge());
    const models = vi.fn(async ({ start }: { start: boolean }) => ({ providers: [], problem: start ? null : "No saved list" }));
    Object.assign(ctx.bridge, { models });
    const app = await restarted(ctx);
    const url = "/v1/ui/models";
    expect(models).not.toHaveBeenCalled();
    expect(await good(ui(app, "GET", url))).toEqual({ providers: [], problem: "No saved list" });
    await bad(agent(app, "POST", url, { start: true }));
    await bad(ui(app, "POST", url, { start: true, model: "anything" }));
    await bad(ui(app, "POST", url, {}));
    expect(models.mock.calls).toEqual([[{ start: false }]]);
    expect(await good(ui(app, "POST", url, { start: true }))).toEqual({ providers: [], problem: null });
    expect(models.mock.calls).toEqual([[{ start: false }], [{ start: true }]]);
    expect(app.bridge.started).toHaveLength(0);
  });
  async function privateExample() {
    const ctx = await setup(undefined, new PrivateBridge());
    const id = await seeded(ctx);
    const answers = new Map<ThreadId, string>();
    Object.assign(ctx.bridge, {
      final: async (thread: ThreadId) => answers.has(thread) ? { kind: "text", text: answers.get(thread)! } : null,
    });
    const isolated = await restarted(ctx);
    const respond = async (text: string) => {
      const bridge = isolated.bridge;
      await isolated.server.service.idle();
      const session = bridge.started.at(-1)!;
      expect(session).toMatchObject({ agent: { access: "read-only" }, worktree: null });
      expect(session.message).not.toContain("my private reminder");
      answers.set(session.thread, text);
      bridge.finish(session.thread);
      for (let n = 0; n < QUIET_POLLS + 1; ++n) {
        await isolated.server.service.pollAsks();
        await isolated.server.service.idle();
      }
    };
    const url = "/v1/ui/reviews/" + id;
    await good(ui(isolated, "POST", url + "/workspace", { kind: "note", item: "app-constants", value: "my private reminder" }));
    const about = { kind: "diff", item: "app-constants", diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 2 } }, quote: "export const b = 20;" };
    const seen = { tip: ctx.repo.sha("feature"), base: ctx.repo.sha("main") };
    return { id, ctx: isolated, respond, url, seen, about };
  }

  it("revisits all files changed since the item decision even after a later file approval", async () => {
    const { id, ctx, url, about, seen } = await privateExample();
    const item = await itemView(ctx, id, about.item);
    await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    const path = "src/app.ts";
    const update = (b: number) => {
      ctx.repo.write(path, "export const a = 1;\nexport const b = " + b + ";\nexport const c = 3;\nexport const d = 4;\n");
      ctx.repo.commit("Set b to " + b);
      return ctx.repo.sha("feature");
    };
    const middle = update(21);
    const file = (await refresh(ctx, id)).files.find(f => f.path === path)!;
    await good(ui(ctx, "POST", url + "/workspace", {
      kind: "file", path, fingerprint: file.fingerprint, value: "all", previous: file.coverage?.selection ?? [],
    }));
    ctx.repo.write("src/added.ts", "export const added = false;\n");
    ctx.repo.write("src/unrelated.ts", "export const c = 5;\n");
    const head = update(22);
    await refresh(ctx, id);
    const stale = await itemView(ctx, id, about.item);
    expect(stale.approval.state).toBe("stale");
    const changes = stale.sinceApproval;
    expect(changes).toMatchObject({ since: seen.tip, head, baseChanged: false });
    expect(changes!.files.map(f => f.path).sort()).toEqual(["src/added.ts", path]);
    const inspect = (since?: string) =>
      good(ui<import("../src/core/history/types").ChangeHistory>(ctx, "POST", url + "/history", { path, since }));
    expect((await inspect()).from).toBe(middle);
    const total = await inspect(changes!.since);
    expect(total.from).toBe(seen.tip);
    expect(total.to).toBe(head);
    expect(total.diff?.text).toContain("b = 20");
    expect(total.diff?.text).toContain("b = 22");
    expect(total.diff?.text).not.toContain("b = 21");
    expect((await itemView(ctx, id, about.item)).approval.state).toBe("stale");
  });

  it("can reverse an approval shortcut once, including its automatic question resolution", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    await good(ui(ctx, "POST", url + "/conversation", { about, seen, text: "What does b contain?", access: "read-only" }));
    await respond("The constant b is now 20.");
    const before = await itemView(ctx, id, about.item);
    const approval = { kind: "approve", item: before.id, expected: before.decisionToken, advance: true } as const;
    const approved = await act(ctx, id, approval);
    expect(approved.itemChains[0]?.state).toBe("approved");
    expect(approved.justApproved?.item).toBe(before.id);
    expect((await view(ctx, id)).justApproved).toBeUndefined();
    const reverse = { kind: "unapprove", ...approved.justApproved!, restore: true } as const;
    const restored = await act(ctx, id, reverse);
    expect(restored.items.find(i => i.id === before.id)?.approval.state).toBe("none");
    expect(restored.itemChains[0]?.state).toBe(before.chains[0]?.state);
    expect((await refused(ctx, id, reverse)).code).toBe("invalid_action");
    expect((await itemView(ctx, id, about.item)).chains[0]?.entries).toEqual(before.chains[0]?.entries);
  });

  it("won't reverse the approval after a new message in the conversation it settled", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", url + "/conversation", { about, seen, text: "What is b?", access: "read-only" }));
    await respond("20");
    const before = await itemView(ctx, id, about.item);
    const approved = await act(ctx, id, { kind: "approve", item: before.id, expected: before.decisionToken, advance: true });
    await good(ui(ctx, "POST", url + "/conversation", { chain, text: "And the other exports?", access: "read-only" }));
    expect((await refused(ctx, id, { kind: "unapprove", ...approved.justApproved, restore: true })).code).toBe("invalid_action");
    const result = await itemView(ctx, id, about.item);
    expect(result.approval.state).toBe("approved");
    expect(result.chains[0]?.entries.at(-1)?.text).toBe("And the other exports?");
  });

  it("keeps a clarification open across approval, finish and restart until explicitly dismissed", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<import("../src/core/learning/conversation").Said>(ctx, "POST", url + "/conversation", {
      about, seen, text: "Change b to 42. What are the effects?", access: "auto",
    }));
    await respond("Do you want to change the export?\n[needs decision]");
    const check = async (active: Ctx) => {
      const item = await itemView(active, id, about.item);
      const approval = { kind: "approve", item: item.id, expected: item.decisionToken } as const;
      expect(item.chains[0]?.ask?.clarification).toEqual({ question: 1, reply: 2 });
      expect((await refused(active, id, approval)).message).toMatch(/clarification/);
      expect((await view(active, id)).attention).toContainEqual(expect.objectContaining({ kind: "question", chain, item: about.item }));
      const result = await good(ui<import("../src/core/verification/types").Completion>(active, "POST", url + "/verify", { kind: "check" }));
      const issues = result.readiness.blockers.filter(b => b.chain === chain || /clarification/i.test(b.message));
      expect(issues).toEqual([expect.objectContaining({ chain, item: about.item, message: expect.stringMatching(/clarification/i) })]);
      return approval;
    };
    await check(ctx);
    const fresh = await restarted(ctx);
    const approval = await check(fresh);
    await act(fresh, id, { kind: "approve_chain", chain });
    const approved = await act(fresh, id, approval);
    expect(approved.itemChains[0]?.state).toBe("approved");
    expect(approved.items.find(i => i.id === about.item)?.approval.state).toBe("approved");
    expect((approved.attention ?? []).some(a => a.kind === "question")).toBe(false);
  });

  it("only an ordinary answered question can be resolved by approving its item", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    await good(ui(ctx, "POST", url + "/conversation", { about, seen, text: "What is b?", access: "read-only" }));
    const item = await itemView(ctx, id, about.item);
    const approval = { kind: "approve", item: item.id, expected: item.decisionToken } as const;
    expect((await refused(ctx, id, approval)).message).toMatch(/waiting for an answer/);
    await respond("The constant b is now 20.");
    const approved = await act(ctx, id, approval);
    expect(approved.itemChains[0]?.state).toBe("approved");
  });

  it("does not treat the last reply as an answer to a question queued during that run", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const { chain } = await good(ui<import("../src/core/learning/conversation").Said>(ctx, "POST", url + "/conversation", {
      about, seen, text: "What is b?", access: "read-only",
    }));
    await ctx.server.service.idle();
    await good(ui(ctx, "POST", url + "/conversation", { chain, text: "What else uses it?", access: "read-only" }));
    await respond("The constant b is now 20.");
    const item = await itemView(ctx, id, about.item);
    expect(item.chains[0]?.entries.map(e => e.kind)).toEqual(["ask", "ask", "reply"]);
    expect((await refused(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken })).message).toMatch(/waiting for an answer/);
    expect((await view(ctx, id)).itemChains[0]?.state).not.toBe("approved");
  });

  it("associates a private read-only answer and later pending request with the same exact selection", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const boundary = url + "/conversation";
    const call = (words: object) => good(ui<import("../src/core/learning/conversation").Said>(ctx, "POST", boundary, words));
    const from = { about, seen, text: "Change b to 42. What are the effects?", access: "auto" };
    await bad(agent(ctx, "POST", boundary, from));
    const conversation = await call(from);
    expect(conversation.route.kind).toBe("clarify");
    await respond("Does b need to be 42 or are you checking the effect?");
    const chain = conversation.chain;
    const question = await call({ chain, text: "Change the value to 90.", access: "read-only" });
    expect(question.route.kind).toBe("investigate");
    await respond("That would change the exported constant. Nothing has been edited.");
    const change = await call({ chain, text: "Please change b to 42.", access: "auto" });
    expect(change.route.kind).toBe("change");
    expect(ctx.repo.sha("feature")).toBe(seen.tip);
    const item = await itemView(ctx, id, about.item);
    expect(item.chains).toHaveLength(1);
    const first = item.chains[0]!;
    expect(first.entries.map((e) => e.kind)).toEqual(["ask", "reply", "ask", "reply", "request"]);
    expect(first.origin).toMatchObject({ ...seen, exact: true, excerpt: about.quote });
    expect(first.ask?.answers).toBeDefined();
    expect((await view(ctx, id)).itemChains[0]?.origin).toEqual(first.origin);
    expect(first.state).toBe("open");
  });

  it("keeps the explainer, suggestions and cited revision through undo and a restart, outside agent context", async () => {
    const { id, ctx, respond, url, about, seen } = await privateExample();
    const endpoint = url + "/learn";
    await bad(agent(ctx, "POST", endpoint, { about }));
    const { learn } = await good(ui<{ learn: number }>(ctx, "POST", endpoint, { about, seen }));
    const call = (action?: object) => good(ui<import("../src/core/learning/types").LearnView>(ctx, action ? "POST" : "GET", endpoint + "/" + learn, action));
    await respond(JSON.stringify({ questions: ["What is a constant?", "Where does b come from?"] }));
    expect((await call()).suggestions.kind).toBe("ready");
    await call({ kind: "ask", text: "" });
    await respond(JSON.stringify({ title: "An exported constant", passages: [{ text: "The binding cannot be reassigned." }] }));
    const first = (await call()).current!;
    expect(first.document.passages[0]?.text).toContain("binding");
    const passage = first.document.passages[0]!.id;
    await call({ kind: "ask", text: "How does this apply here?", quotes: [{ passage, quote: "binding", comment: "Clarify this name." }] });
    await respond(JSON.stringify({ edits: [{ op: "replace", passage, with: { text: "The binding b cannot be reassigned after initialisation." } }] }));
    const expanded = await call();
    const second = expanded.current!;
    expect(expanded.previous).toEqual(first);
    expect((await view(ctx, id)).learning?.[0]?.previous).toBeUndefined();
    expect(second.n).toBeGreaterThan(first.n);
    expect(second.replaced).toEqual([passage]);
    await call({ kind: "undo" });
    const after = await restarted(ctx);
    const restored = (await view(after, id)).learning?.[0];
    expect(restored?.revisions).toHaveLength(2);
    expect(restored?.current).toEqual(first);
    const reopen = await good(ui<import("../src/core/learning/types").LearnView>(after, "POST", endpoint + "/" + learn, { kind: "restore", revision: second.n }));
    expect(reopen.current).toEqual(second);
    expect(reopen.previous).toEqual(first);
    await bad(agent(after, "GET", endpoint));
    expect(JSON.stringify(await contextOf(after, id, after.bridge.started[0]!.thread))).not.toMatch(/binding|Clarify this name|my private reminder/);
  });

  it("keeps archive and completion separate, blocks every missing decision and expires a receipt after a commit", async () => {
    const ctx = await setup();
    ctx.repo.write("package.json", JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
    ctx.repo.write("check.cjs", "require('assert').ok(require('fs').existsSync('src/app.ts'));\n");
    ctx.repo.commit("Add a real test command");
    const id = await seeded(ctx);
    const root = "/v1/ui/reviews/" + id;
    const verify = (action: object = { kind: "check" }) => good(ui<import("../src/core/verification/types").Completion>(ctx, "POST", root + "/verify", action));
    const finish = (token: string) => ui<import("../src/core/verification/types").Completion>(ctx, "POST", root + "/finish", { token });
    const first = await verify();
    expect(first.readiness.blockers.map((b) => b.code)).toEqual(expect.arrayContaining(["item_unapproved", "file_unapproved", "tests_not_run"]));
    await bad(finish("a".repeat(64)));
    await bad(agent(ctx, "POST", root + "/verify", { kind: "check" }));
    const plan = first.verification!.plans.find((p) => p.purpose === "test")!;
    await bad(ui(ctx, "POST", root + "/verify", { kind: "run_tests", plan: plan.id, token: "wrong" }));
    await verify({ kind: "run_tests", plan: plan.id, token: plan.token });
    await vi.waitFor(async () => expect((await verify()).verification?.tests[0]?.run?.outcome).toBe("passed"), { timeout: 10000 });
    const state = await view(ctx, id);
    const mark = (request: object) => good(ui(ctx, "POST", root + "/workspace", request));
    await mark({ kind: "note", item: "app-constants", value: "my private reminder" });
    for (const item of state.items) await act(ctx, id, { kind: "approve", item: item.id, expected: item.decisionToken });
    for (const file of state.files) await mark({ kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all", previous: file.coverage?.selection ?? [] });
    await mark({ kind: "park", item: "app-constants", value: true });
    expect((await verify()).readiness.blockers.map((b) => b.code)).toEqual(["item_parked"]);
    await mark({ kind: "park", item: "app-constants", value: false });
    const clean = await verify();
    expect(clean.readiness.ready).toBe(true);
    expect(clean.draft?.body).toContain("Verified");
    expect(clean.draft?.body).not.toContain("my private reminder");
    const done = await good(finish(clean.token!));
    expect(done.completedAt).toBeTruthy();
    expect((await verify()).completedAt).toBe(done.completedAt);
    ctx.repo.write("docs/more.md", "More to read");
    ctx.repo.commit("New work after completion");
    await bad(finish(clean.token!));
    expect(await verify()).toMatchObject({ completedAt: null, token: null, draft: null, readiness: { ready: false } });
    expect((await view(ctx, id)).review.settledAt).toBeNull();
  }, 30000);
});

describe("private planning, session ownership and review guides", () => {
  async function isolated() {
    const ctx = await setup(undefined, new PrivateBridge());
    const original = ctx.bridge.start.bind(ctx.bridge);
    const send = ctx.bridge.send.bind(ctx.bridge);
    const controls: unknown[] = [];
    const answers: string[] = [];
    Object.assign(ctx.bridge, {
      start: async (input: import("../src/core/types").StartInput) => {
        const start = await original(input);
        return start.kind === "started" ? { ...start, run: "acknowledged-one" } : start;
      },
      send: async (thread: ThreadId, message: string) => {
        const sent = await send(thread, message);
        return sent.kind === "sent" ? { ...sent, run: "acknowledged-next" } : sent;
      },
      activity: async () => ({ ok: true, data: { thread: { status: "running", model: "example", pendingRequestCount: 0 }, messages: [], error: null } }),
      control: async (thread: ThreadId, input: object) => {
        controls.push({ thread, input });
        return { ok: true, data: { ...input, status: "recorded" } };
      },
      answer: async (_thread: ThreadId, run: string) => {
        answers.push(run);
        return { ok: true, data: { kind: "text", text: "Answer from " + run } };
      },
    });
    return { ctx: await restarted(ctx), controls, answers };
  }

  it("inspects again when creating, persists the selected writer and refuses stale or untrusted plans", async () => {
    const { ctx } = await isolated();
    const input = { path: ctx.repo.root, base: "main", tip: "feature" };
    const endpoint = "/v1/ui/plans";
    const inspect = () => good(ui<import("../src/core/planning").Plan>(ctx, "POST", endpoint, input));
    await bad(agent(ctx, "POST", endpoint, input));
    const plan = await inspect();
    const chosen = { provider: "claudeAgent", model: "claude-sonnet-5-5", effort: "low", access: "ask" };
    const create = (patch: object = {}) => ui<{ review: ReviewId }>(ctx, "POST", endpoint + "/create", {
      input, token: plan.token, choice: { kind: "skip", instructions: "Look at the fourth constant." },
      title: "My review", ownership: "peer", agent: chosen, ...patch,
    });
    await bad(create({ agent: { ...chosen, access: "write" } }));
    await bad(create({ agent: { ...chosen, model: "--other" } }));
    await bad(create({ plan }));
    await bad(create({ choice: { kind: "revise", chapters: [{ title: "New", key: null, files: ["unrelated.mjs"] }] } }));
    ctx.repo.write("later.ts", "export const later = 1;\n");
    ctx.repo.commit("Feature changed after preview");
    expect((await bad(create())).code).toBe("invalid_action");
    expect(ctx.bridge.started).toHaveLength(0);
    const updated = await inspect();
    expect(updated.token).not.toEqual(plan.token);
    const { review: id } = await good(create({ token: updated.token }));
    await ctx.server.service.idle();
    expect(ctx.bridge.started).toHaveLength(1);
    expect(ctx.bridge.started[0]).toMatchObject({ agent: chosen, worktree: null });
    expect(ctx.bridge.started[0]?.message).toContain("Look at the fourth constant.");
    const after = await restarted(ctx);
    expect(await view(after, id)).toMatchObject({ ownership: "peer", agent: chosen, sessions: [{ role: "writer", agent: chosen, thread: 1 }] });
    expect((await refused(after, id, { kind: "send_round" })).code).toBe("invalid_action");
    for (const endpoint of ["chains"]) {
      const attempt = ui(after, "POST", "/v1/ui/reviews/" + id + "/" + endpoint, { about: { kind: "review" }, text: "Edit the branch" });
      expect((await bad(attempt)).code).toBe("invalid_action");
    }
    expect((await refused(after, id, { kind: "request_chain", chain: 1, text: "Make the change" })).code).toBe("invalid_action");
    expect((await refused(after, id, { kind: "settle", settled: true })).message).toMatch(/session/i);
    after.bridge.finish(ctx.bridge.started[0]!.thread);
    await after.server.service.pollAsks();
    await after.server.service.idle();
    await act(after, id, { kind: "settle", settled: true });
    await after.server.service.idle();
    expect(after.bridge.sent).toEqual([]);
    expect(after.bridge.started).toHaveLength(1);
  });

  it("pages the journal from the newest event without losing earlier requests as work arrives", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id + "/journal";
    type Page = { events: { seq: number; review: string }[]; older?: number };
    const read = (before?: number) => good(ui<Page>(ctx, "GET", url + (before === undefined ? "" : "?before=" + before)));
    const db = new DatabaseSync(dbFile(ctx.home));
    const insert = db.prepare("INSERT INTO coordination_event(at, kind, review_id, detail_json) VALUES(?,?,?,?)");
    const add = (review: string) => Number(insert.run("2026-06-01T00:00:00.000Z", "queued", review, "{}").lastInsertRowid);
    const seen: number[] = [];
    try {
      db.exec("BEGIN");
      for (let n = 0; n < 503; n++) {
        if (n % 10 === 1) add("other-review");
        seen.push(add(id));
      }
      db.exec("COMMIT");
      let page = await read();
      expect(page.events[0]?.seq).toBe(seen.at(-1));
      expect(page.events.length).toBe(100);
      const latest = add(id);
      const rows = [...page.events];
      while (page.older && rows.length <= seen.length) {
        expect(page.older).toBe(rows.at(-1)!.seq);
        page = await read(page.older);
        rows.push(...page.events);
      }
      expect(rows.every(e => e.review === id)).toBe(true);
      expect(rows.map(e => e.seq)).toEqual(seen.toReversed());
      expect((await read()).events[0]?.seq).toBe(latest);
      for (const raw of ["0", "-1", "9.5", "1e3", "9007199254740992", "2&before=3"]) {
        expect((await bad(ui(ctx, "GET", url + "?before=" + raw))).status).toBe(400);
      }
      await bad(agent(ctx, "GET", url));
    } finally {
      db.close();
    }
  });

  it("follows named imports only from the selected revision and only for a private review UI", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id + "/imports";
    const path = "src/chart.ts";
    ctx.repo.write(path, 'import { b as count } from "./app";');
    ctx.repo.commit("Show the current count");
    const revision = ctx.repo.sha("feature");
    const body = { path, revision };
    const read = () => ui<import("../src/core/history/types").ImportIndex>(ctx, "POST", url, body);
    await bad(agent(ctx, "POST", url, body));
    for (const packet of [{ path }, { path, revision: "HEAD" }, { ...body, repo: ctx.repo.root }]) {
      expect((await bad(ui(ctx, "POST", url, packet))).status).toBe(400);
    }
    await bad(ui(ctx, "POST", url, { ...body, path: "../chart.ts" }));
    ctx.repo.write(path, 'import { hidden } from "./unstaged";');
    expect((await good(read())).imports).toEqual([
      { local: "count", line: 1, imported: "b", from: "./app", target: { path: "src/app.ts", line: 2, via: [] } },
    ]);
    ctx.repo.commit("The uncommitted edit becomes current");
    expect((await bad(read())).message).toMatch(/earlier revision/);
  });

  it("opens a shared file only at the reviewed tip and locates unambiguous excerpts", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id;
    const read = (path: string) => ui<FileDiff>(ctx, "GET", url + "/diff?context=file&path=" + encodeURIComponent(path));
    ctx.repo.write("docs/notes.md", "These uncommitted words are private.");
    ctx.repo.write("untracked.md", "Untracked.");
    const snapshot = await good(read("docs/notes.md"));
    const comparison = (await view(ctx, id)).git;
    expect(comparison.kind).toBe("ok");
    expect((await good(read("src/app.ts"))).revision).toBe(comparison.kind === "ok" ? comparison.tipSha : null);
    expect(snapshot).toEqual({
      path: "docs/notes.md", text: null, from: "main", to: "feature",
      plain: { revision: comparison.kind === "ok" ? comparison.tipSha : null, text: "# Notes\n" },
    });
    await bad(agent(ctx, "GET", url + "/diff?context=file&path=docs%2Fnotes.md"));
    for (const badPath of ["untracked.md", "../notes.md", ".git/config", "HEAD:docs/notes.md"]) await bad(read(badPath));
    await bad(ui(ctx, "GET", url + "/diff?path=docs%2Fnotes.md"));
    const file = "src/app.ts";
    const data = { ...CONSTANTS, noEvidence: null, excerpts: [
      { file, caption: "More b.", before: "export const b = 2;", after: "export const b = 20;" },
      { file, caption: "A final constant.", before: null, after: "export const d = 4;" },
    ] };
    await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
      thread: null, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson(data) },
    }));
    expect((await itemView(ctx, id, "app-constants")).locations).toMatchObject({
      revision: snapshot.plain?.revision, lines: [2, 4], available: ["src/app.ts", "src/added.ts"],
    });
  });

  it("keeps guide references and in-app routes in a partial working copy and checks them on validate and save", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const route = "/settings/:id?tab=limits";
    const excerpt = { id: "constants", title: "Constants", summary: "Shared exports", body: "Exports live here.", files: ["src/app.ts"], items: ["app-constants"] };
    const guide = { purpose: "Show how constants work.", explainers: [excerpt] };
    const save = (which: string, what: object) => agent<CommitResult>(ctx, "POST", "/v1/agent/reviews/" + id + "/" + which, {
      thread: null, files: { "review.json": manifest(id, undefined, [], { guide: what }), "items/app-constants/item.json": itemJson({ ...CONSTANTS, route }) },
    });
    for (const which of ["validate", "commit"]) {
      const invalid = { ...guide, explainers: [{ ...excerpt, items: ["missing"] }] };
      expect((await bad(save(which, invalid))).code).toBe("validation_failed");
      await good(save(which, guide));
    }
    expect((await view(ctx, id)).guide).toEqual(guide);
    expect((await itemView(ctx, id, "app-constants")).content.route).toBe(route);
    const original = await good(agent<PullResult>(ctx, "GET", "/v1/agent/reviews/" + id + "/pull"));
    const saved = original.files["review.json"]!;
    if (!("text" in saved)) throw new Error("The review manifest is missing");
    expect(JSON.parse(saved.text).guide).toEqual(guide);
    await good(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", { thread: null, files: { "review.json": manifest(id) } }));
    expect((await view(await restarted(ctx), id)).guide).toEqual(guide);
  });

  it("scopes activity and commands to the owning review and displays answers only from acknowledged runs", async () => {
    const { ctx, controls, answers } = await isolated();
    const id = await seeded(ctx);
    const other = await seeded(ctx);
    const url = "/v1/ui/reviews/" + id;
    const ask = (input: object) => good(ui<{ chain: ChainN }>(ctx, "POST", url + "/conversation", { access: "read-only", ...input }));
    const { chain } = await ask({ about: { kind: "item", item: "app-constants" }, text: "What does b do?" });
    await ctx.server.service.idle();
    const record = (await view(ctx, id)).sessions![0]!;
    expect(record).toMatchObject({ role: "question", chain, agent: { access: "read-only" } });
    const thread = ctx.bridge.started[0]!.thread;
    const endpoint = url + "/session/" + record.key;
    const command = { action: "deny", request: "owned" };
    await bad(agent(ctx, "GET", endpoint));
    await bad(ui(ctx, "GET", endpoint.replace(id, other)));
    await bad(ui(ctx, "POST", endpoint.replace(id, other) + "/control", command));
    await bad(ui(ctx, "POST", endpoint + "/control", { ...command, thread }));
    expect(controls).toHaveLength(0);
    expect(await good(ui(ctx, "GET", endpoint))).toMatchObject({ thread: { model: "example" } });
    await good(ui(ctx, "POST", endpoint + "/control", command));
    expect(controls).toEqual([{ thread, input: command }]);
    for (let i = 0; i < 2; i++) {
      if (i) await ask({ chain, text: "Explain it one more time." });
      await ctx.server.service.idle();
      ctx.bridge.finish(thread);
      for (let pass = 0; pass <= QUIET_POLLS; ++pass) {
        await ctx.server.service.pollAsks();
        await ctx.server.service.idle();
      }
    }
    expect(answers).toEqual(["acknowledged-one", "acknowledged-next"]);
    const result = (await view(ctx, id)).itemChains[0]!;
    expect(result.entries.filter(e => e.kind === "reply").map(e => e.text)).toEqual(answers.map(run => "Answer from " + run));
    const after = await restarted(ctx);
    await good(ui(after, "GET", endpoint));
    expect((await view(after, id)).sessions).toMatchObject([{ key: record.key, role: "question", status: "idle" }]);
    await bad(agent(after, "GET", url + "/journal"));
    expect(await good(ui(after, "GET", url + "/journal"))).toEqual({ effects: [], events: [] });
  });

  it("keeps both requests pending when another window adds words before Send now", async () => {
    const { ctx } = await isolated();
    const id = await seeded(ctx);
    const say = (text: string, target: object) => good(ui<{ chain: ChainN }>(ctx, "POST", "/v1/ui/reviews/" + id + "/conversation", { text, access: "change", ...target }));
    const { chain } = await say("Please add a limit.", { about: { kind: "item", item: "app-constants" } });
    const before = await view(ctx, id);
    const seq = before.itemChains[0]!.entries[0]!.seq;
    expect(before.batchToken).toMatch(/^[0-9a-f]{64}$/);
    await say("Also change the default.", { chain });
    const batch = await refused(ctx, id, { kind: "send_round", batchToken: before.batchToken });
    expect(batch.message).toContain("pending requests changed");
    const failed = await refused(ctx, id, { kind: "send_round", only: { chain, seq } });
    expect(failed.message).toContain("pending requests changed");
    expect((await view(ctx, id)).itemChains[0]?.entries.filter(entry => entry.kind === "request" && entry.round === null)).toHaveLength(2);
    expect(ctx.bridge.started).toHaveLength(0);
  });
});
