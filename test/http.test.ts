import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Git, type Repo, type Worktree } from "../src/core/git";
import { Coverage } from "../src/core/coverage";
import { cliPath, dbFile, readApi } from "../src/server/appData";
import type { OpenEditor } from "../src/server/editor";
import { startServer, type RunningServer } from "../src/server/index";
import type {
  AgentContext,
  AskResult,
  ChainAnchor,
  ChainEntry,
  ChainN,
  CommitResult,
  DiveFrom,
  DiveSpot,
  DiveResult,
  DiveView,
  FileChange,
  FileDiff,
  GitState,
  ImportResult,
  ItemId,
  ItemView,
  NewReviewResult,
  PullResult,
  ReplyResult,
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
const act = (ctx: Ctx, id: ReviewId, action: UserAction) => good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action));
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
 * starts now. It is stored as a start that failed, and Retry starts it by the path every thread takes.
 */
async function oldThread(ctx: Ctx, id: ReviewId, thread: { readonly scope: ThreadScope; readonly message: string; readonly mode: ThreadMode; readonly settles?: boolean }): Promise<ReviewView> {
  const { scope, mode } = thread;
  const before = await view(ctx, id);
  const n = (Math.max(0, ...before.threads.map((t) => t.n)) + 1) as ThreadN;
  const itemTitle = scope.kind === "item" ? (before.items.find((i) => i.id === scope.item)?.title ?? null) : null;
  const at = new Date().toISOString();
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare(
      `INSERT INTO thread(review_id, n, item_id, purpose, title, message, mode, branch, state, error, settles, created_at, active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'start_failed', 'Review Assistant closed before T3 answered.', ?, ?, ?)`,
    ).run(
      id,
      n,
      scope.kind === "item" ? scope.item : null,
      scope.kind === "review" ? scope.purpose : null,
      threadTitle(scope, itemTitle, before.review.title),
      thread.message.trim(),
      mode,
      mode === "worktree" ? threadBranch(id, scope, n) : null,
      thread.settles === true ? 1 : 0,
      at,
      at,
    );
  } finally {
    db.close();
  }
  return act(ctx, id, { kind: "retry_start", thread: n });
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
async function seeded(ctx: Ctx, thread: ThreadId | null = null): Promise<ReviewId> {
  const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread, path: ctx.repo.root }));
  const id = made.review.id;
  await good(
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread,
      files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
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
    const thread = "5a000000-0000-4000-8000-0000000000aa" as ThreadId;
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: " Feature work ", base: "main", tip: "feature", thread, path: `${ctx.repo.root}/src` }));
    const id = made.review.id;
    expect(made.review).toMatchObject({ title: "Feature work", base: "main", tip: "feature", settledAt: null });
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
      [1, { kind: "review", purpose: "generate" }, thread, "Write the review: Feature work", `https://app.t3.codes/threads/fake/${thread}`, "started"],
    ]);
    expect(ctx.bridge.linked).toEqual([thread]);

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
    expect(context.thread).toEqual({ n: 1, scope: { kind: "review", purpose: "generate" }, mode: "tip", branch: "feature", message: null, closed: false, settles: false, roundsSent: false, author: true });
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
    await good(ui(ctx, "POST", url, file));
    expect(await good(ui(ctx, "GET", url))).toEqual(expect.arrayContaining([note, file]));
    ctx.repo.write("unrelated.ts", "export const a = 1;");
    ctx.repo.commit("Unrelated change");
    await good(ui(ctx, "POST", url, file));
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

  it("leaves an item behind the code when an old tighten thread rewrites its words, where any other thread's rewrite brings it up to date", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");
    expect((await refresh(ctx, id)).items.map((i) => [i.id, i.freshness])).toEqual([
      ["app-constants", "behind"],
      ["rename-helper", "current"],
    ]);
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "tighten" }, message: "Tighten this review.", mode: "tip" });
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Bring it up to date.", mode: "tip" });
    await ctx.server.service.idle();
    const [tighten, general] = ctx.bridge.started;
    const by = (thread: string | undefined, summary: string, files = CONSTANTS.files) =>
      good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary, files }) } }));

    // New words, the same files: the tighten thread read no code, so the words are no nearer to it.
    expect(await by(tighten?.thread, "The constants grew.")).toMatchObject({ changed: ["app-constants"] });
    expect([(await itemView(ctx, id, "app-constants")).content.summary, (await itemView(ctx, id, "app-constants")).freshness]).toEqual(["The constants grew.", "behind"]);
    // A current item it rewrites stays current.
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: tighten?.thread, files: { "review.json": manifest(id), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper has a new file." }) } }));
    expect((await itemView(ctx, id, "rename-helper")).freshness).toBe("current");
    // Once it changes the item's files it is saying what the item covers, and the words are stamped as any commit's are.
    expect(await by(tighten?.thread, "The constants grew.", ["src/app.ts"])).toMatchObject({ changed: ["app-constants"] });
    expect((await itemView(ctx, id, "app-constants")).freshness).toBe("current");

    // Any other thread that rewrites the words is taken to have read the code.
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 22;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 22 now");
    expect((await refresh(ctx, id)).items.find((i) => i.id === "app-constants")?.freshness).toBe("behind");
    expect(await by(general?.thread, "b is 22, and the rest are as they were.", ["src/app.ts"])).toMatchObject({ changed: ["app-constants"] });
    expect((await itemView(ctx, id, "app-constants")).freshness).toBe("current");
  });

  it("starts an old thread to tighten it again, with its own title and scope, which an agent then reads", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const started = await oldThread(ctx, id, { scope: { kind: "review", purpose: "tighten" }, message: "Tighten this review.", mode: "tip" });
    await ctx.server.service.idle();
    const [start] = ctx.bridge.started;
    // It was started on the tip, so T3 is asked for no worktree.
    expect(start?.worktree).toBeNull();
    expect(start?.title).toBe("Tighten the review: Feature work");
    expect(start?.message.split("\n").slice(0, 2)).toEqual([`[review] review ${id} · thread 1 · tighten`, "Tighten this review."]);
    expect(started.threads.map((t) => [t.n, t.scope, t.title])).toEqual([[1, { kind: "review", purpose: "tighten" }, "Tighten the review: Feature work"]]);
    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${start?.thread}`));
    expect(context.thread).toEqual({ n: 1, scope: { kind: "review", purpose: "tighten" }, mode: "tip", branch: "feature", message: "Tighten this review.", closed: false, settles: false, roundsSent: false, author: false });
    expect(context.next).toEqual([`review pull ${id}`, `review commit ${id} --note "<what you wrote>"`]);
  });

  it("closes an old Update all thread once its commit lands", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");
    await refresh(ctx, id);

    const started = await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "Rewrite this item's words to match the code.", mode: "tip", settles: true });
    await ctx.server.service.idle();
    const [start] = ctx.bridge.started;
    expect(started.threads.map((t) => [t.n, t.scope, t.mode, t.settles])).toEqual([[1, { kind: "item", item: "app-constants" }, "tip", true]]);
    expect((await view(ctx, id)).items.map((i) => [i.id, i.status])).toEqual([
      ["app-constants", "thread"],
      ["rename-helper", "none"],
    ]);

    const context = () => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${start?.thread}`));
    expect((await context()).thread).toMatchObject({ n: 1, mode: "tip", closed: false, settles: true });
    // The words still hold, so the agent commits the item unchanged. That brings it up to date and ends the thread.
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: start?.thread, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson(CONSTANTS) } }));
    const after = await view(ctx, id);
    expect(after.items.map((i) => [i.id, i.freshness, i.status])).toEqual([
      ["app-constants", "current", "none"],
      ["rename-helper", "current", "none"],
    ]);
    expect(after.threads.map((t) => [t.n, t.phase.kind])).toEqual([[1, "closed"]]);
    expect((await context()).thread).toMatchObject({ closed: true, settles: true });
  });

  it("closes no old thread that does not settle itself when its agent commits the item", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "Rewrite this item's words to match the code.", mode: "tip" });
    await ctx.server.service.idle();
    const [start] = ctx.bridge.started;
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: start?.thread, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "New words." }) } }));
    expect((await view(ctx, id)).threads.map((t) => [t.n, t.settles, t.phase.kind])).toEqual([[1, false, "started"]]);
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

describe("a thread from an item", () => {
  it("runs in its own worktree from start to merge, and reads merged, and no longer open, once the tip has its branch", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const starting = await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "  Why is b 20? Make it 42.  ", mode: "worktree" });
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
    expect(v.threads[0]).toMatchObject({
      n: 1,
      scope: { kind: "item", item: "app-constants" },
      thread: t3,
      title: "Constants grow a fourth",
      link: `https://app.t3.codes/threads/fake/${t3}`,
      mode: "worktree",
      branch,
      phase: { kind: "started" },
    });
    expect(v.threads[0]?.work).toEqual({ branch, state: "empty", ahead: 0, files: [] });
    expect(v.items[0]).toMatchObject({ id: "app-constants", threads: [{ n: 1, phase: "started" }], status: "thread" });
    expect(v.tally).toMatchObject({ inThread: 1, none: 1 });

    // The agent changes the code on its branch, and rewrites the item's words.
    const tree = ctx.repo.worktree(branch);
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 42;\nexport const c = 3;\nexport const d = 4;\n", tree);
    ctx.repo.commit("b is 42", tree);

    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${t3}`));
    expect(context.thread).toEqual({ n: 1, scope: { kind: "item", item: "app-constants" }, mode: "worktree", branch, message: "Why is b 20? Make it 42.", closed: false, settles: false, roundsSent: false, author: false });
    expect(context.item).toMatchObject({ id: "app-constants", chapter: 1, freshness: "current" });
    expect(context.next).toEqual([`review pull ${id} --item app-constants`, `review commit ${id} --note "<what changed>"`]);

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

    v = await refresh(ctx, id);
    expect(v.threads[0]?.phase).toEqual({ kind: "started" });
    expect(v.threads[0]?.work).toEqual({ branch, state: "ahead", ahead: 1, files: [{ path: "src/app.ts", added: 1, removed: 1, status: "modified", binary: false, from: null }] });
    // Its words describe the branch, which the tip doesn't have yet.
    expect(v.items.map((i) => [i.id, i.freshness, i.status])).toEqual([
      ["app-constants", "pending", "thread"],
      ["rename-helper", "current", "none"],
    ]);
    const item = await itemView(ctx, id, "app-constants");
    expect(item.revision).toMatchObject({ n: 2, thread: 1, note: "b is 42" });
    expect(item.threads.map((t) => t.n)).toEqual([1]);

    const pending = await good(ui<FileDiff>(ctx, "GET", `/v1/ui/reviews/${id}/diff?path=${encodeURIComponent("src/app.ts")}&thread=1`));
    expect(pending).toMatchObject({ from: "feature", to: branch });
    expect(pending.text).toContain("+export const b = 42;");
    expect(pending.text).toContain("-export const b = 20;");

    // Once the tip has the branch, the thread has nothing left to hold.
    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
    v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "merged" }, work: { branch, state: "merged", ahead: 0, files: [] } });
    expect(v.items[0]).toMatchObject({ id: "app-constants", freshness: "current", threads: [], status: "none" });
    expect(v.tally).toMatchObject({ inThread: 0, none: 2 });
  });

  it("reads words as behind once the tip's code moves, though another item's branch still has the code they describe", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await ctx.server.service.idle();
    ctx.repo.write("src/added.ts", "export const added = 'moved';\n");
    ctx.repo.commit("added moves on the tip");
    const v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "started" }, work: { state: "empty" } });
    expect(v.items.map((i) => [i.id, i.freshness, i.status])).toEqual([
      ["app-constants", "behind", "behind"],
      ["rename-helper", "current", "thread"],
    ]);
  });

  it("reads words as behind once the tip's code moves, though the thread that wrote them changed no code on its branch", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "Say it more plainly.", mode: "worktree" });
    await ctx.server.service.idle();
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=app-constants`));
    const files = { ...pulled.files, "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "Four constants, where there were three." }) };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: ctx.bridge.started[0]!.thread, note: "plainer", files }));
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "current", status: "thread" });

    ctx.repo.write("src/added.ts", "export const added = 'moved';\n");
    ctx.repo.commit("added moves on the tip");
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "behind", status: "thread" });
  });

  it("reads words as pending when the item's own worktree thread changed its code and committed it unchanged, and as current once that is merged", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Make it say more.", mode: "worktree" });
    await ctx.server.service.idle();
    const branch = `review/${id}/rename-helper-1`;
    const tree = ctx.repo.worktree(branch);
    ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n", tree);
    ctx.repo.commit("helped", tree);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const same = await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: ctx.bridge.started[0]!.thread, files: pulled.files }));
    expect(same).toMatchObject({ changed: [], unchanged: 1 });
    expect((await refresh(ctx, id)).items[1]).toMatchObject({ id: "rename-helper", freshness: "pending", status: "thread" });
    // No thread wrote these words. The item's own thread only said they hold for its branch.
    expect((await itemView(ctx, id, "rename-helper")).revision).toMatchObject({ n: 1, thread: null });

    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
    const after = await refresh(ctx, id);
    expect(after.threads[0]).toMatchObject({ phase: { kind: "merged" }, work: { state: "merged" } });
    expect(after.items[1]).toMatchObject({ id: "rename-helper", freshness: "current", threads: [] });
  });

  it("reads words as pending from the branch of another item's thread that wrote them, and as behind once the user closes it, though a third branch took in the same code", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Change what the other item adds too.", mode: "worktree" });
    await ctx.server.service.idle();
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Build on that.", mode: "worktree" });
    await ctx.server.service.idle();
    const writers = `review/${id}/rename-helper-1`;
    const tree = ctx.repo.worktree(writers);
    ctx.repo.write("src/added.ts", "export const added = 'changed';\n", tree);
    ctx.repo.commit("added changes", tree);
    git(ctx.repo.worktree(`review/${id}/rename-helper-2`), "merge", "-q", "--ff-only", writers);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=app-constants`));
    const files = { ...pulled.files, "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "What it adds has changed." }) };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: ctx.bridge.started[0]!.thread, note: "changed", files }));
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "pending", threads: [] });

    await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "behind" });
  });

  it("keeps words pending on the branch of the thread that wrote them after a tighten thread rewrites them", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Change what the other item adds too.", mode: "worktree" });
    await ctx.server.service.idle();
    const tree = ctx.repo.worktree(`review/${id}/rename-helper-1`);
    ctx.repo.write("src/added.ts", "export const added = 'changed';\n", tree);
    ctx.repo.commit("added changes", tree);
    const reworded = (thread: string, summary: string) =>
      good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary }) } }));
    await reworded(ctx.bridge.started[0]!.thread, "What it adds has changed.");
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "pending" });

    // Two tighten threads in turn reword the item. Neither read code, so the words still describe the first thread's branch.
    for (const summary of ["It adds a changed value.", "The value it adds changed."]) {
      await oldThread(ctx, id, { scope: { kind: "review", purpose: "tighten" }, message: "Tighten this review.", mode: "tip" });
      await ctx.server.service.idle();
      expect(await reworded(ctx.bridge.started.at(-1)!.thread, summary)).toMatchObject({ changed: ["app-constants"] });
    }
    const tightened = await itemView(ctx, id, "app-constants");
    expect([tightened.content.summary, tightened.revision.thread, tightened.freshness]).toEqual(["The value it adds changed.", 3, "pending"]);

    // The branch they describe is the first thread's, so closing that thread leaves them behind the code.
    await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "behind" });
  });

  it("starts a tighten thread in its own worktree when the user chose one, and its rewrite still leaves an item behind the code", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");
    await refresh(ctx, id);
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "tighten" }, message: "Tighten this review.", mode: "worktree" });
    await ctx.server.service.idle();
    const [start] = ctx.bridge.started;
    expect(start?.worktree).toEqual({ base: "feature", branch: `review/${id}/tighten-1` });
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: start?.thread, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "The constants grew." }) } }));
    const after = await itemView(ctx, id, "app-constants");
    expect([after.content.summary, after.revision.thread, after.freshness]).toEqual(["The constants grew.", 1, "behind"]);
  });

  it("stops counting the writer before a tighten thread once that thread changed the item's files", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Change what the other item adds too.", mode: "worktree" });
    await ctx.server.service.idle();
    const branch = `review/${id}/rename-helper-1`;
    const tree = ctx.repo.worktree(branch);
    ctx.repo.write("src/added.ts", "export const added = 'changed';\n", tree);
    ctx.repo.commit("added changes", tree);
    const reworded = (thread: string, summary: string, files: readonly string[]) =>
      good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: { "review.json": manifest(id), "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary, files }) } }));
    await reworded(ctx.bridge.started[0]!.thread, "What it adds has changed.", CONSTANTS.files);
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "pending" });

    // The tip takes the same change in a commit of its own, which is no merge, so the branch still differs from where it left the tip.
    ctx.repo.write("src/added.ts", "export const added = 'changed';\n");
    ctx.repo.commit("the tip takes the same change");
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "current" });
    // A tighten thread narrows the item to the one file, so its words are stamped with the tip's code, which the branch also holds.
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "tighten" }, message: "Tighten this review.", mode: "tip" });
    await ctx.server.service.idle();
    await reworded(ctx.bridge.started.at(-1)!.thread, "It adds a changed value.", ["src/added.ts"]);
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "current" });

    // The tip moves on. The words were stamped by the tighten thread, on the tip, so no branch stands behind them.
    ctx.repo.write("src/added.ts", "export const added = 'changed again';\n");
    ctx.repo.commit("added changes again");
    expect((await refresh(ctx, id)).items[0]).toMatchObject({ id: "app-constants", freshness: "behind" });
  });

  /** A review whose `rename-helper` item has a started worktree thread with one commit on its branch. */
  async function ahead(ctx: Ctx): Promise<{ id: ReviewId; branch: string; tree: string }> {
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await ctx.server.service.idle();
    const branch = `review/${id}/rename-helper-1`;
    const tree = ctx.repo.worktree(branch);
    ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n", tree);
    ctx.repo.commit("helped", tree);
    return { id, branch, tree };
  }

  /** The same, with the branch merged into the tip and nobody having looked since. */
  async function merged(ctx: Ctx): Promise<{ id: ReviewId; branch: string; tree: string }> {
    const made = await ahead(ctx);
    git(ctx.repo.root, "merge", "-q", "--ff-only", made.branch);
    return made;
  }

  /** One more commit on the thread's branch, which the tip doesn't have. */
  function helpMore(ctx: Ctx, tree: string): void {
    ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped more';\n}\n", tree);
    ctx.repo.commit("helped more", tree);
  }

  const listed = async (ctx: Ctx) => (await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0];

  it("reads a thread as merged once the tip has its branch, for an agent and in the list, before anyone opens the review", async () => {
    const ctx = await setup();
    const { id, branch } = await ahead(ctx);
    expect(await listed(ctx)).toMatchObject({ threads: { open: 1, failed: 0 }, tally: { inThread: 1, none: 1 } });
    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);

    // An agent's context asks git, and the list reads what git said. Nobody opens the review in between.
    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context`));
    expect(context.items.map((i) => [i.id, i.freshness])).toEqual([
      ["app-constants", "current"],
      ["rename-helper", "behind"],
    ]);
    expect(await listed(ctx)).toMatchObject({ threads: { open: 0, failed: 0 }, tally: { inThread: 0, none: 2 } });

    const v = await view(ctx, id);
    expect(v.threads[0]).toMatchObject({ n: 1, phase: { kind: "merged" }, work: { branch, state: "merged", ahead: 0, files: [] } });
    // Nobody rewrote the item, so its words are behind the code the merge brought in.
    expect(v.items[1]).toMatchObject({ id: "rename-helper", freshness: "behind", threads: [], status: "behind" });
    expect(v.tally).toMatchObject({ inThread: 0, none: 2 });
    const item = await itemView(ctx, id, "rename-helper");
    expect(item.threads.map((t) => [t.n, t.phase.kind, t.work?.state])).toEqual([[1, "merged", "merged"]]);
    expect(item.status).toBe("behind");
  });

  it("tells an agent each item's freshness without asking git how far a thread's branch is ahead", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const { id, branch } = await ahead(ctx);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const files = { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "It says what it helps with." }) };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: ctx.bridge.started[0]!.thread, note: "helps", files }));

    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context`));
    expect(context.items.map((i) => [i.id, i.freshness])).toEqual([
      ["app-constants", "current"],
      ["rename-helper", "pending"],
    ]);
    expect(reader.counted).toEqual([]);
    // The window does ask, since it shows how far ahead the branch is.
    expect((await view(ctx, id)).threads[0]?.work).toMatchObject({ branch, state: "ahead", ahead: 1 });
    expect(reader.counted).toEqual([ctx.repo.sha(branch)]);
  });

  it("tells the window when a thread's branch merges, and again when the branch moves ahead", async () => {
    const ctx = await setup();
    const { id, branch, tree } = await ahead(ctx);
    const heard: string[] = [];
    ctx.server.service.subscribe((event) => heard.push(event.kind === "review" ? event.review : "reviews"));
    // Only the clock is faked, so each look by the tracker reads git again.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Its first look can't tell what moved before it, so it says so once.
      await ctx.server.service.tick();
      expect(heard).toEqual([id, "reviews"]);
      heard.length = 0;
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      expect(heard).toEqual([]);

      git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      expect(heard).toEqual([id, "reviews"]);
      expect((await listed(ctx))?.threads).toEqual({ open: 0, failed: 0 });

      heard.length = 0;
      helpMore(ctx, tree);
      vi.setSystemTime(Date.now() + 6000);
      await ctx.server.service.tick();
      expect(heard).toEqual([id, "reviews"]);
      expect((await listed(ctx))?.threads).toEqual({ open: 1, failed: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a merged thread as open again once its branch gains a commit, and the item rewritten from it as pending, on a review the window hasn't opened", async () => {
    let ctx = await setup();
    const { id, branch, tree } = await merged(ctx);
    expect((await view(ctx, id)).threads[0]?.phase).toEqual({ kind: "merged" });
    helpMore(ctx, tree);

    // The app starts again, and the window doesn't open the review. The agent rewrites the item and reads its context.
    ctx = await restarted(ctx);
    const t3 = ctx.bridge.started[0]!.thread;
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const files = { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "It helps more now." }) };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: t3, note: "helps more", files }));
    const context = await good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${t3}`));
    expect(context.item).toMatchObject({ id: "rename-helper", freshness: "pending" });
    expect(await listed(ctx)).toMatchObject({ threads: { open: 1, failed: 0 }, tally: { inThread: 1, none: 1 } });

    const v = await view(ctx, id);
    expect(v.threads[0]).toMatchObject({ n: 1, phase: { kind: "started" }, work: { branch, state: "ahead", ahead: 1 } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", freshness: "pending", threads: [{ n: 1, phase: "started" }], status: "thread" });
  });

  it("reads a thread the user reopens as merged when the tip already has its branch, and as open once the branch moves ahead", async () => {
    const ctx = await setup();
    const { id, branch, tree } = await ahead(ctx);
    await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
    expect((await refresh(ctx, id)).threads[0]).toMatchObject({ phase: { kind: "closed" }, work: { branch, state: "merged" } });

    await act(ctx, id, { kind: "reopen_thread", thread: 1 as never });
    let v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "merged" }, work: { branch, state: "merged" } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", threads: [], status: "behind" });
    helpMore(ctx, tree);
    v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "started" }, work: { state: "ahead", ahead: 1 } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", threads: [{ n: 1, phase: "started" }], status: "thread" });
  });

  it("leaves closed a thread the user closed, when its branch gains a commit", async () => {
    const ctx = await setup();
    const { id, tree } = await ahead(ctx);
    expect((await act(ctx, id, { kind: "close_thread", thread: 1 as never })).threads[0]?.phase).toEqual({ kind: "closed" });
    helpMore(ctx, tree);
    const v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ n: 1, phase: { kind: "closed" }, work: { state: "ahead", ahead: 2 } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", threads: [], status: "none" });
  });

  /** A thread that reads merged, which `end` closes before its branch gains a commit. */
  async function endedWhileMerged(end: (ctx: Ctx, id: ReviewId) => Promise<unknown>): Promise<ReviewView> {
    const ctx = await setup();
    const { id, tree } = await merged(ctx);
    expect((await view(ctx, id)).threads[0]?.phase).toEqual({ kind: "merged" });
    await end(ctx, id);
    expect((await view(ctx, id)).threads[0]?.phase).toEqual({ kind: "closed" });
    helpMore(ctx, tree);
    return refresh(ctx, id);
  }

  it("closes a merged thread for good when the user approves its item", async () => {
    const v = await endedWhileMerged((ctx, id) => act(ctx, id, { kind: "approve", item: "rename-helper" as never }));
    expect(v.threads[0]).toMatchObject({ n: 1, phase: { kind: "closed" }, work: { state: "ahead", ahead: 1 } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", approval: { state: "approved" }, threads: [], status: "approved" });
  });

  it("closes a merged thread for good when its item is removed", async () => {
    const v = await endedWhileMerged((ctx, id) => good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] })));
    expect(v.threads[0]).toMatchObject({ n: 1, scope: { kind: "item", item: "rename-helper" }, phase: { kind: "closed" }, work: { state: "ahead", ahead: 1 } });
    expect(v.items.map((i) => i.id)).toEqual(["app-constants"]);
  });

  it("refuses to reopen a thread whose item was removed, and leaves it closed", async () => {
    const ctx = await setup();
    const { id } = await ahead(ctx);
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "reopen_thread", thread: 1 }))).toEqual({
      status: 409,
      code: "invalid_action",
      message: "Thread 1's item was removed, so it can't be reopened.",
    });
    expect((await view(ctx, id)).threads.map((t) => [t.n, t.scope, t.phase.kind])).toEqual([[1, { kind: "item", item: "rename-helper" }, "closed"]]);
  });

  it("gives a thread whose item was removed its context with no item and nothing to run, on a review that is open and on one that is settled", async () => {
    const ctx = await setup();
    const { id, branch } = await ahead(ctx);
    const t3 = ctx.bridge.started[0]!.thread;
    const context = () => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${t3}`));
    const before = await context();
    expect([before.item?.id, before.next]).toEqual(["rename-helper", [`review pull ${id} --item rename-helper`, `review commit ${id} --note "<what changed>"`]]);

    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    const closed = { n: 1, scope: { kind: "item", item: "rename-helper" }, mode: "worktree", branch, message: "Say what it helps with.", closed: true, settles: false, roundsSent: false, author: false };
    const gone = await context();
    expect([gone.thread, gone.item, gone.next]).toEqual([closed, null, []]);
    expect(gone.items.map((i) => i.id)).toEqual(["app-constants"]);
    // An item named outright that the review doesn't have is still not found.
    expect(await bad(agent(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${t3}&item=rename-helper`))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item rename-helper` });

    await act(ctx, id, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    const settled = await context();
    expect([settled.git, settled.thread, settled.item, settled.next]).toEqual([{ kind: "unavailable", reason: "settled" }, closed, null, []]);
  });

  it("runs the user's actions on a review in the order they arrive, so a reopen sent while an approval waits on git ends with the thread open", async () => {
    const ctx = await setup();
    const { id } = await ahead(ctx);
    await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    // The approval asks git for the item's fingerprint before it writes, and the reopen asks nothing. Out of order, the
    // reopen would write first and the approval would then close the thread it had just reopened.
    const approving = ctx.server.service.act(id, { kind: "approve", item: "rename-helper" as never });
    const reopening = ctx.server.service.act(id, { kind: "reopen_thread", thread: 1 as never });
    await Promise.all([approving, reopening]);
    const v = await view(ctx, id);
    expect(v.threads[0]).toMatchObject({ n: 1, phase: { kind: "started" } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", approval: { state: "approved" }, threads: [{ n: 1, phase: "started" }], status: "thread" });
  });

  it("answers a close, and closes the thread, while a check still waits on git", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const { id } = await ahead(ctx);
    // Only the clock is faked. A close that never answered would leave the test hung, where a `finally` doesn't run.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const held = slow.holdNext();
    const checking = ctx.server.service.act(id, { kind: "check" });
    await held.asked;
    // The close's answer reads git as well, and takes a reading of its own once the check's is too old to share.
    vi.setSystemTime(Date.now() + 2000);
    const closed = await good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "close_thread", thread: 1 }));
    held.letGo();
    const checked = await checking;
    expect(closed.threads.map((t) => [t.n, t.phase.kind])).toEqual([[1, "closed"]]);
    expect(checked.ok && checked.data.threads.map((t) => [t.n, t.phase.kind])).toEqual([[1, "closed"]]);
  });

  it("runs the action that waits behind one that threw", async () => {
    const broken = new TestGit();
    const ctx = await setup(broken);
    const id = await seeded(ctx);
    // Re-pointing a review asks git for its refs, and nothing there catches a git that falls over.
    broken.failNext("git fell over");
    const repointing = ctx.server.service.act(id, { kind: "set_refs", base: "main", tip: "feature" });
    const renaming = ctx.server.service.act(id, { kind: "rename", title: "Feature, take two" });
    await expect(repointing).rejects.toThrow("git fell over");
    const renamed = await renaming;
    expect(renamed.ok && renamed.data.review.title).toBe("Feature, take two");
  });

  it("measures a branch from the commit T3 cut it from, and says when the branch is gone", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    // The tip moves between the user asking for the thread and T3 making its branch.
    ctx.bridge.onStart = (input) => {
      ctx.repo.write("docs/notes.md", "# Notes\n\nMore.\n");
      ctx.repo.commit("the tip moves");
      if (input.worktree !== null) git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
    };
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await ctx.server.service.idle();
    const branch = `review/${id}/rename-helper-1`;
    let v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "started" }, work: { branch, state: "empty", ahead: 0, files: [] } });

    git(ctx.repo.root, "branch", "-D", branch);
    v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "started" }, work: { branch, state: "missing", ahead: 0, files: [] } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", threads: [{ n: 1, phase: "started" }], status: "thread" });
  });

  it("reads as merged a thread whose agent committed before the start answered, once that commit is in the tip", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.onStart = (input) => {
      if (input.worktree === null) return;
      git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
      const tree = ctx.repo.worktree(input.worktree.branch);
      ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n", tree);
      ctx.repo.commit("helped", tree);
    };
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await ctx.server.service.idle();
    const branch = `review/${id}/rename-helper-1`;
    let v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "started" }, work: { branch, state: "ahead", ahead: 1 } });

    git(ctx.repo.root, "merge", "-q", "--ff-only", branch);
    v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ phase: { kind: "merged" }, work: { branch, state: "merged", ahead: 0 } });
  });

  it("starts a thread whose page T3 won't give, and doesn't ask again while the app runs", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.linkAnswers = false;
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await ctx.server.service.idle();
    const t3 = ctx.bridge.started[0]!.thread;
    ctx.bridge.linkAnswers = true;
    const v = await refresh(ctx, id);
    expect(v.threads[0]).toMatchObject({ thread: t3, link: null, phase: { kind: "started" }, work: { state: "empty" } });
    expect(ctx.bridge.linked).toEqual([t3]);
  });

  /** The ids the fake T3 gives the first three threads it starts, and the page it gives for the first. */
  const FIRST = "f0000000-0000-4000-8000-000000000001";
  const SECOND = "f0000000-0000-4000-8000-000000000002";
  const THIRD = "f0000000-0000-4000-8000-000000000003";
  const FIRST_PAGE = "https://app.t3.codes/threads/fake/f0000000-0000-4000-8000-000000000001";
  /** Each thread of a review with its T3 id, its page and its phase, newest first. */
  const pages = async (ctx: Ctx, id: ReviewId) => (await view(ctx, id)).threads.map((t) => [t.n, t.thread, t.link, t.phase.kind]);

  it("reads a thread as started, with the id T3 gave, while git has yet to say where its branch was cut, and measures the branch from that commit once git has", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const id = await seeded(ctx);
    // T3 answers before it has made the branch.
    ctx.bridge.onStart = null;
    const held = slow.holdNextCut();
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await held.asked;
    expect(await pages(ctx, id)).toEqual([[1, FIRST, null, "started"]]);

    // The tip moves, and T3 cuts the branch from where the tip is now.
    const branch = `review/${id}/rename-helper-1`;
    ctx.repo.write("docs/notes.md", "# Notes\n\nMore.\n");
    ctx.repo.commit("the tip moves");
    git(ctx.repo.root, "branch", branch, "feature");
    held.letGo();
    await ctx.server.service.idle();
    // Measured from the tip as it was when the user asked, a branch with no commits of its own would read merged.
    expect((await refresh(ctx, id)).threads[0]).toMatchObject({ n: 1, thread: FIRST, link: FIRST_PAGE, phase: { kind: "started" }, work: { branch, state: "empty", ahead: 0, files: [] } });
  });

  it("keeps a thread as started, with the id T3 gave, when the app quits before git says where its branch was cut", async () => {
    const slow = new TestGit();
    let ctx = await setup(slow);
    const id = await seeded(ctx);
    const held = slow.holdNextCut();
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "worktree" });
    await held.asked;
    const quit = ctx.server.service;
    ctx = await restarted(ctx);
    held.letGo();
    await quit.idle();
    await ctx.server.service.idle();

    expect(await pages(ctx, id)).toEqual([[1, FIRST, FIRST_PAGE, "started"]]);
    // T3 started one thread, and the app offers no second start of it.
    expect(ctx.bridge.started.map((start) => start.thread)).toEqual([FIRST]);
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "retry_start", thread: 1 }))).toEqual({
      status: 409,
      code: "invalid_action",
      message: "Only a thread that failed to start can be started again.",
    });
  });

  it("notes on a thread the user closed while it was starting that the app quit before T3 answered, and shows the note once they reopen it", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.startMode = "hang";
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "tip" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    const quit = ctx.server.service;
    ctx = await restarted(ctx);
    // It stays closed, and a closed thread's line says nothing of its start.
    expect((await view(ctx, id)).threads.map((t) => [t.n, t.thread, t.phase])).toEqual([[1, null, { kind: "closed" }]]);

    const reopened = await act(ctx, id, { kind: "reopen_thread", thread: 1 as never });
    expect(reopened.threads.map((t) => [t.n, t.thread, t.phase])).toEqual([
      [1, null, { kind: "start_failed", error: "Review Assistant closed before it could confirm the session started. Check Activity before retrying." }],
    ]);
    expect(reopened.items[1]).toMatchObject({ id: "rename-helper", status: "failed" });

    // T3 answers the run that quit, which writes nothing down any more.
    ctx.bridge.startMode = "deliver";
    ctx.bridge.release();
    await quit.idle();
    expect(await pages(ctx, id)).toEqual([[1, null, null, "start_failed"]]);
  });

  it("reads a thread the user closed and reopened while its start waited on T3 as starting, with no second start, and as started once T3 answers", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.startMode = "hang";
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "tip" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    await act(ctx, id, { kind: "close_thread", thread: 1 as never });

    const reopened = await act(ctx, id, { kind: "reopen_thread", thread: 1 as never });
    expect(reopened.threads.map((t) => [t.n, t.thread, t.phase])).toEqual([[1, null, { kind: "starting" }]]);
    expect(reopened.items[1]).toMatchObject({ id: "rename-helper", status: "thread" });
    // The start is still waiting on T3, so there is nothing to start again.
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "retry_start", thread: 1 }))).toEqual({
      status: 409,
      code: "invalid_action",
      message: "Only a thread that failed to start can be started again.",
    });
    expect(ctx.bridge.held).toBe(1);

    // T3 answers the one start it was asked for.
    ctx.bridge.startMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(await pages(ctx, id)).toEqual([[1, FIRST, FIRST_PAGE, "started"]]);
    expect(ctx.bridge.started.map((start) => start.thread)).toEqual([FIRST]);
  });

  it("reads a start that broke as failed, with its reason, when the user closed and reopened the thread while it waited on T3", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.startMode = "hang";
    ctx.bridge.onStart = () => {
      throw new Error("t3 fell over");
    };
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Say what it helps with.", mode: "tip" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    expect((await act(ctx, id, { kind: "reopen_thread", thread: 1 as never })).threads.map((t) => [t.n, t.thread, t.phase])).toEqual([[1, null, { kind: "starting" }]]);

    ctx.bridge.release();
    await ctx.server.service.idle();
    const failed = await view(ctx, id);
    expect(failed.threads.map((t) => [t.n, t.thread, t.phase])).toEqual([[1, null, { kind: "start_failed", error: "t3 fell over" }]]);
    expect(failed.items[1]).toMatchObject({ id: "rename-helper", status: "failed" });

    // That start is over, so Retry asks T3 again.
    ctx.bridge.startMode = "deliver";
    ctx.bridge.onStart = null;
    await act(ctx, id, { kind: "retry_start", thread: 1 as never });
    await ctx.server.service.idle();
    expect(await pages(ctx, id)).toEqual([[1, FIRST, FIRST_PAGE, "started"]]);
  });

  it("answers `review new --thread` while T3 has yet to say where the thread's page is, and stores the page once it does", async () => {
    const ctx = await setup();
    const thread = "5a000000-0000-4000-8000-0000000000aa" as ThreadId;
    ctx.bridge.linkHangs = true;
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread, path: ctx.repo.root }));
    expect(made.thread).toBe(1);
    expect(ctx.bridge.linked).toEqual([thread]);
    expect(await pages(ctx, made.review.id)).toEqual([[1, thread, null, "started"]]);

    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(await pages(ctx, made.review.id)).toEqual([[1, thread, "https://app.t3.codes/threads/fake/5a000000-0000-4000-8000-0000000000aa", "started"]]);
  });

  it("asks T3 again, when the app next starts, for the page of a started thread it has none for", async () => {
    let ctx = await setup();
    ctx.bridge.linkAnswers = false;
    const { id } = await ahead(ctx);
    expect(await pages(ctx, id)).toEqual([[1, FIRST, null, "started"]]);

    ctx.bridge.linkAnswers = true;
    ctx = await restarted(ctx);
    await ctx.server.service.idle();
    expect(await pages(ctx, id)).toEqual([[1, FIRST, FIRST_PAGE, "started"]]);
    expect(ctx.bridge.linked).toEqual([FIRST, FIRST]);
  });

  it("leaves a thread as it was when T3 still won't give its page as the app starts", async () => {
    let ctx = await setup();
    ctx.bridge.linkAnswers = false;
    const { id } = await ahead(ctx);
    ctx = await restarted(ctx);
    await ctx.server.service.idle();
    expect(ctx.bridge.linked).toEqual([FIRST, FIRST]);
    expect(await pages(ctx, id)).toEqual([[1, FIRST, null, "started"]]);
  });

  it("asks T3 nothing, when the app next starts, about a thread whose page it has, one stored as closed or one of a settled review", async () => {
    let ctx = await setup();
    const { id } = await ahead(ctx);
    ctx.bridge.linkAnswers = false;
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Look at the whole of it.", mode: "tip" });
    await ctx.server.service.idle();
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "close_thread", thread: 2 }));
    const shelved = await seeded(ctx);
    await oldThread(ctx, shelved, { scope: { kind: "review", purpose: "general" }, message: "And of this one.", mode: "tip" });
    await ctx.server.service.idle();
    await act(ctx, shelved, { kind: "settle", settled: true });
    await ctx.server.service.idle();

    ctx.bridge.linkAnswers = true;
    ctx = await restarted(ctx);
    await ctx.server.service.idle();
    // Each was asked about once, when it started, and T3 would now say where the two without a page are.
    expect(ctx.bridge.linked).toEqual([FIRST, SECOND, THIRD]);
    expect(await pages(ctx, id)).toEqual([
      [2, SECOND, null, "closed"],
      [1, FIRST, FIRST_PAGE, "started"],
    ]);
    expect(await pages(ctx, shelved)).toEqual([[1, THIRD, null, "closed"]]);
  });

  it("closes every open thread of an item when the user approves it, and leaves the other items' threads", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const start = (item: string, message: string) => oldThread(ctx, id, { scope: { kind: "item", item: item as never }, message, mode: "worktree" });
    await start("app-constants", "Make b 42.");
    await ctx.server.service.idle();
    ctx.bridge.startMode = "fail";
    await start("app-constants", "And c 7.");
    await ctx.server.service.idle();
    ctx.bridge.startMode = "deliver";
    await start("rename-helper", "Rename it back.");
    await ctx.server.service.idle();
    // The fourth is still on its way to T3 when the user approves.
    ctx.bridge.startMode = "hang";
    let v = await start("app-constants", "And d 9.");
    expect(v.threads.map((t) => [t.n, t.phase.kind])).toEqual([
      [4, "starting"],
      [3, "started"],
      [2, "start_failed"],
      [1, "started"],
    ]);
    expect(v.items.map((i) => [i.id, i.status])).toEqual([
      ["app-constants", "failed"],
      ["rename-helper", "thread"],
    ]);

    v = await act(ctx, id, { kind: "approve", item: "app-constants" as never });
    expect(v.threads.map((t) => [t.n, t.phase.kind])).toEqual([
      [4, "closed"],
      [3, "started"],
      [2, "closed"],
      [1, "closed"],
    ]);
    expect(v.items[0]).toMatchObject({ id: "app-constants", approval: { state: "approved" }, threads: [], status: "approved" });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", threads: [{ n: 3, phase: "started" }], status: "thread" });

    // T3 answering late doesn't bring the closed thread back, and the thread it made is kept.
    ctx.bridge.release();
    await ctx.server.service.idle();
    v = await view(ctx, id);
    const late = ctx.bridge.started[2]!.thread;
    expect(v.threads[0]).toMatchObject({ n: 4, phase: { kind: "closed" }, thread: late, link: `https://app.t3.codes/threads/fake/${late}` });

    // A thread an approval closed comes back as what it was.
    v = await act(ctx, id, { kind: "reopen_thread", thread: 1 as never });
    expect(v.threads[3]).toMatchObject({ n: 1, phase: { kind: "started" } });
    v = await act(ctx, id, { kind: "reopen_thread", thread: 2 as never });
    expect(v.threads[2]).toMatchObject({ n: 2, phase: { kind: "start_failed", error: "t3 did not answer within 15 s" } });
    v = await act(ctx, id, { kind: "close_thread", thread: 1 as never });
    expect(v.threads[3]).toMatchObject({ n: 1, phase: { kind: "closed" } });
  });

  it("tells an agent its thread is closed once the user approves the item, where the item it then commits reads behind", async () => {
    const ctx = await setup();
    const { id, branch, tree } = await ahead(ctx);
    const t3 = ctx.bridge.started[0]!.thread;
    const context = () => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${t3}`));
    expect((await context()).thread).toEqual({ n: 1, scope: { kind: "item", item: "rename-helper" }, mode: "worktree", branch, message: "Say what it helps with.", closed: false, settles: false, roundsSent: false, author: false });

    // The user approves while the agent is still at work. It commits its code, and then the item.
    await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
    helpMore(ctx, tree);
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=rename-helper`));
    const files = { ...pulled.files, "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "It helps more now." }) };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: t3, note: "helps more", files }));

    const after = await context();
    expect(after.thread).toEqual({ n: 1, scope: { kind: "item", item: "rename-helper" }, mode: "worktree", branch, message: "Say what it helps with.", closed: true, settles: false, roundsSent: false, author: false });
    expect(after.item).toMatchObject({ id: "rename-helper", freshness: "behind" });
  });

  it("says its words still hold when the agent commits its own item unchanged", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.repo.write("src/added.ts", "export const added = 'yes';\n");
    ctx.repo.commit("added says yes");
    expect((await refresh(ctx, id)).items[0]?.freshness).toBe("behind");
    await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "Is this still right?", mode: "tip" });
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

  it("shows a start that failed, and starts it again when the user retries", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const item = { kind: "item", item: "rename-helper" } as const;
    ctx.bridge.startMode = "fail";
    await oldThread(ctx, id, { scope: item as never, message: "Rename it back.", mode: "worktree" });
    await ctx.server.service.idle();
    let v = await view(ctx, id);
    expect(v.threads[0]).toMatchObject({ thread: null, link: null, phase: { kind: "start_failed", error: "t3 did not answer within 15 s" }, work: null });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", status: "failed" });
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.threads).toEqual({ open: 0, failed: 1 });

    ctx.bridge.startMode = "deliver";
    await act(ctx, id, { kind: "retry_start", thread: 1 as never });
    await ctx.server.service.idle();
    v = await view(ctx, id);
    const t3 = ctx.bridge.started[0]!.thread;
    expect(v.threads[0]).toMatchObject({ thread: t3, link: `https://app.t3.codes/threads/fake/${t3}`, phase: { kind: "started" }, work: { state: "empty", ahead: 0 } });
    expect(v.items[1]).toMatchObject({ id: "rename-helper", status: "thread" });
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.threads).toEqual({ open: 1, failed: 0 });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "retry_start", thread: 1 }))).toMatchObject({ status: 409, code: "invalid_action" });
  });

  it("says no checkout has the tip out, and still starts an old thread in its own worktree", async () => {
    const ctx = await setup();
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Backwards", base: "feature", tip: "main", thread: null, path: ctx.repo.root }));
    const v = await view(ctx, made.review.id);
    expect(v.tipCheckout).toBeNull();
    await oldThread(ctx, made.review.id, { scope: { kind: "review", purpose: "cover" }, message: "", mode: "worktree" });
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

    await oldThread(ctx, made.review.id, { scope: { kind: "review", purpose: "general" }, message: "Look at this.", mode: "worktree" });
    await ctx.server.service.idle();
    expect(ctx.bridge.tried).toEqual([join(project, ".bare"), join(project, "main")]);
    expect(ctx.bridge.started[0]?.cwd).toBe(join(project, "main"));
    expect((await view(ctx, made.review.id)).threads[0]?.phase.kind).toBe("started");

    // The next start goes straight to the folder that worked.
    await oldThread(ctx, made.review.id, { scope: { kind: "review", purpose: "general" }, message: "And this.", mode: "worktree" });
    await ctx.server.service.idle();
    expect(ctx.bridge.tried.slice(2)).toEqual([join(project, "main")]);

    // With no folder T3 knows, the start fails and says what to do.
    ctx.bridge.projects = [];
    const fresh = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Unknown", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    await oldThread(ctx, fresh.review.id, { scope: { kind: "review", purpose: "general" }, message: "Hello.", mode: "worktree" });
    await ctx.server.service.idle();
    const phase = (await view(ctx, fresh.review.id)).threads[0]?.phase;
    expect(phase?.kind).toBe("start_failed");
    expect(phase?.kind === "start_failed" ? phase.error : "").toMatch(/^T3 has no project for .+\. Add one of its folders, such as .+, as a project in T3 Code\.$/);
  });
});

describe("settling a review", () => {
  /** The ids the fake T3 gives the first four threads it starts. */
  const FIRST = "f0000000-0000-4000-8000-000000000001";
  const SECOND = "f0000000-0000-4000-8000-000000000002";
  const THIRD = "f0000000-0000-4000-8000-000000000003";
  const FOURTH = "f0000000-0000-4000-8000-000000000004";
  /** The one message a thread gets when its review is settled. */
  const settledMessage = (id: ReviewId, n: number): string =>
    `[review] review ${id} · thread ${n} · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;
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

  it("closes every thread that isn't closed, and tells each of those T3 has, once, that the review is settled", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    // Thread 1 is open, with a branch ahead of the tip. The user closes thread 2. Thread 3 never started. Thread 4 reads
    // merged. Thread 5 is still starting when the user settles.
    await worktreeThread(ctx, id, "rename-helper", 1);
    await general(ctx, id, "Look at the whole of it.");
    await ctx.server.service.idle();
    await act(ctx, id, { kind: "close_thread", thread: 2 as never });
    ctx.bridge.startMode = "fail";
    await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "Why 20?", mode: "tip" });
    await ctx.server.service.idle();
    ctx.bridge.startMode = "deliver";
    const held = await worktreeThread(ctx, id, "app-constants", 4);
    git(ctx.repo.root, "merge", "-q", "--ff-only", held.branch);
    ctx.bridge.startMode = "hang";
    await general(ctx, id, "One more thing.");
    expect(phases(await refresh(ctx, id))).toEqual([
      [5, null, "starting"],
      [4, THIRD, "merged"],
      [3, null, "start_failed"],
      [2, SECOND, "closed"],
      [1, FIRST, "started"],
    ]);

    const settled = await settle(ctx, id);
    expect(settled.review.settledAt).not.toBeNull();
    expect(settled.git).toEqual(FROZEN);
    expect(phases(settled)).toEqual([
      [5, null, "closed"],
      [4, THIRD, "closed"],
      [3, null, "closed"],
      [2, SECOND, "closed"],
      [1, FIRST, "closed"],
    ]);
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([
      { thread: FIRST, message: settledMessage(id, 1) },
      { thread: THIRD, message: settledMessage(id, 4) },
    ]);
    // T3 answered thread 5's start after the settle. It keeps the id T3 gave it, stays closed, and is told nothing.
    expect(phases(await view(ctx, id))).toEqual([
      [5, FOURTH, "closed"],
      [4, THIRD, "closed"],
      [3, null, "closed"],
      [2, SECOND, "closed"],
      [1, FIRST, "closed"],
    ]);
    expect(await listing(ctx, id)).toMatchObject({ settledAt: settled.review.settledAt, threads: { open: 0, failed: 0 } });
    expect(ctx.logged).toEqual([]);

    // Settling it again changes nothing and sends nothing.
    expect((await settle(ctx, id)).review.settledAt).toBe(settled.review.settledAt);
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toHaveLength(2);
  });

  /** A review with two started threads about the whole of it, which the fake T3 knows as FIRST and SECOND. */
  async function twoThreads(ctx: Ctx): Promise<ReviewId> {
    const id = await seeded(ctx);
    for (const message of ["Look at the whole of it.", "And at its tests."]) {
      await general(ctx, id, message);
      await ctx.server.service.idle();
    }
    return id;
  }

  it("asks git nothing when T3 answers a worktree start after the review was settled, and keeps the thread closed with the id T3 gave", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    ctx.bridge.startMode = "hang";
    await oldThread(ctx, id, { scope: { kind: "item", item: "rename-helper" as never }, message: "Look again.", mode: "worktree" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    expect(phases(await settle(ctx, id))).toEqual([[1, null, "closed"]]);

    const asked = reader.asked;
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(reader.asked).toBe(asked);
    // The thread keeps the id T3 gave and stays closed, and T3 was still asked where its page is.
    expect((await view(ctx, id)).threads.map((t) => [t.n, t.thread, t.link, t.phase.kind])).toEqual([[1, FIRST, `https://app.t3.codes/threads/fake/${FIRST}`, "closed"]]);
    expect(ctx.bridge.linked).toEqual([FIRST]);
    expect(ctx.bridge.sent).toEqual([]);

    // Brought back, git is read again. The branch is measured from the tip's commit when the user asked for the thread.
    const back = await bringBack(ctx, id);
    expect(reader.asked).toBeGreaterThan(asked);
    expect(back.threads.map((t) => [t.n, t.phase.kind, t.work])).toEqual([[1, "closed", { branch: `review/${id}/rename-helper-1`, state: "empty", ahead: 0, files: [] }]]);
  });

  /** The line the log keeps for a thread that a settle had yet to tell when the user brought the review back. */
  const broughtBackFirst = (id: ReviewId, n: number): string => `couldn't tell thread ${n} of review ${id} that the review is settled: the user brought the review back first`;

  it("tells no thread still waiting once the user has brought the review back, and logs each of them, when T3 was slow to take the first message", async () => {
    const ctx = await setup();
    const id = await twoThreads(ctx);
    ctx.bridge.sendMode = "hang";
    expect(phases(await settle(ctx, id))).toEqual([
      [2, SECOND, "closed"],
      [1, FIRST, "closed"],
    ]);
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    await bringBack(ctx, id);
    // The first thread's message is already with T3. The second thread's never goes, and the log says so.
    expect(ctx.logged).toEqual([broughtBackFirst(id, 2)]);

    // T3 takes the first message at last. The second thread is sent nothing, though it is still stored as closed.
    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: settledMessage(id, 1) }]);
    expect(ctx.logged).toEqual([broughtBackFirst(id, 2)]);
  });

  it("logs a thread that a bring back left untold once, and not again as lost to a quit when the app then closes", async () => {
    const ctx = await setup();
    const id = await twoThreads(ctx);
    ctx.bridge.sendMode = "hang";
    await settle(ctx, id);
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    await bringBack(ctx, id);
    expect(ctx.logged).toEqual([broughtBackFirst(id, 2)]);

    // The app closes while T3 still holds the first message.
    open.splice(open.indexOf(ctx.server), 1);
    await ctx.server.close();
    expect(ctx.logged).toEqual([broughtBackFirst(id, 2)]);
    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: settledMessage(id, 1) }]);
  });

  it("tells nothing to a thread that a bring back left untold when the user settles the review again while T3 still holds the first message", async () => {
    const ctx = await setup();
    const id = await twoThreads(ctx);
    ctx.bridge.sendMode = "hang";
    await settle(ctx, id);
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    await bringBack(ctx, id);
    // Both threads are stored as closed, so the second settle has no thread to tell.
    expect(phases(await settle(ctx, id))).toEqual([
      [2, SECOND, "closed"],
      [1, FIRST, "closed"],
    ]);

    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    // The log said the second thread was never told, and that holds. The first settle's sends don't pick it up again.
    expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: settledMessage(id, 1) }]);
    expect(ctx.logged).toEqual([broughtBackFirst(id, 2)]);
  });

  it("still tells each thread of a review the user deleted while T3 was slow to take the first message", async () => {
    const ctx = await setup();
    const id = await twoThreads(ctx);
    ctx.bridge.sendMode = "hang";
    await settle(ctx, id);
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    expect(await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`))).toEqual({ deleted: id });

    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([
      { thread: FIRST, message: settledMessage(id, 1) },
      { thread: SECOND, message: settledMessage(id, 2) },
    ]);
  });

  it("logs each thread a settle had yet to tell when the app closes, and sends it nothing afterwards", async () => {
    const ctx = await setup();
    const id = await twoThreads(ctx);
    ctx.bridge.sendMode = "hang";
    await settle(ctx, id);
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    open.splice(open.indexOf(ctx.server), 1);
    await ctx.server.close();
    expect(ctx.logged).toEqual([`couldn't tell thread 2 of review ${id} that the review is settled: Review Assistant closed first`]);

    // T3 takes the message it was already being sent. The one that waited behind it never goes.
    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: settledMessage(id, 1) }]);
    expect(ctx.logged).toHaveLength(1);
  });

  it("leaves a thread closed when its start throws after the review was settled", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.startMode = "hang";
    ctx.bridge.onStart = () => {
      throw new Error("t3 fell over");
    };
    await general(ctx, id, "Look at the whole of it.");
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1));
    expect(phases(await settle(ctx, id))).toEqual([[1, null, "closed"]]);
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(phases(await view(ctx, id))).toEqual([[1, null, "closed"]]);
    expect(await listing(ctx, id)).toMatchObject({ threads: { open: 0, failed: 0 } });
    // The reason is kept, so the thread says why it has no T3 thread once the user brings the review back and reopens it.
    await bringBack(ctx, id);
    const reopened = await act(ctx, id, { kind: "reopen_thread", thread: 1 as never });
    expect(reopened.threads.map((t) => [t.n, t.thread, t.phase])).toEqual([[1, null, { kind: "start_failed", error: "t3 fell over" }]]);
  });

  it("settles a review though T3 takes no message, logs the one it dropped, and never sends it again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await general(ctx, id, "Look at the whole of it.");
    await ctx.server.service.idle();
    ctx.bridge.sendMode = "fail";
    const settled = await settle(ctx, id);
    expect(settled.review.settledAt).not.toBeNull();
    expect(phases(settled)).toEqual([[1, FIRST, "closed"]]);
    await ctx.server.service.idle();
    expect(ctx.logged).toEqual([`couldn't tell thread 1 of review ${id} that the review is settled: t3 did not answer within 15 s`]);
    expect((await listing(ctx, id))?.settledAt).toBe(settled.review.settledAt);

    // T3 answers again. Settling the review once more, and settling it afresh after bringing it back, finds no thread to tell.
    ctx.bridge.sendMode = "deliver";
    await settle(ctx, id);
    await bringBack(ctx, id);
    await settle(ctx, id);
    await ctx.server.service.idle();
    expect(ctx.bridge.sent).toEqual([]);
    expect(ctx.logged).toHaveLength(1);
  });

  it("keeps what the service logs in the home's server.log when the app is started with no log of its own", async () => {
    const home = tempDir("review-home-");
    const bridge = new FakeBridge();
    const ctx: Ctx = { repo: makeReviewedRepo(), home, bridge, logged: [], ...(await serve(home, bridge, null)) };
    const id = await seeded(ctx);
    await general(ctx, id, "Look at the whole of it.");
    await ctx.server.service.idle();
    ctx.bridge.sendMode = "fail";
    await settle(ctx, id);
    await ctx.server.service.idle();
    expect(readFileSync(join(home, "server.log"), "utf8")).toBe(`couldn't tell thread 1 of review ${id} that the review is settled: t3 did not answer within 15 s\n`);
  });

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
    expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: settledMessage(id, 1) }]);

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
    expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: settledMessage(id, 1) }]);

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
    expect(ctx.bridge.started).toHaveLength(1);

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
    expect(ctx.bridge.started).toHaveLength(1);
    expect(ctx.bridge.sent.map((m) => m.thread)).toEqual(["f0000000-0000-4000-8000-000000000001"]);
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

describe("dive deeper", () => {
  /** The id the fake T3 gives the nth thread it starts. */
  const T = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}` as ThreadId;
  const [FIRST, SECOND, THIRD] = [T(1), T(2), T(3)];
  const linkOf = (thread: ThreadId) => `https://app.t3.codes/threads/fake/${thread}`;
  const T3_ERROR = "t3 did not answer within 15 s";
  /** The first item's costs, which What it costs shows. */
  const RISK = "Nothing checks that b fits.";
  const COSTS = [RISK, "The fourth constant has no reader.", "A third cost the page folds away."];
  const QUESTION = { question: "Which part?", options: ["The fourth constant", "The new value of b"] };
  /** That question as the dive's first turn. */
  const ASKED = { seq: 1, number: 1, text: "Which part?", options: ["The fourth constant", "The new value of b"] };
  /** A `dive.json` inside every limit, whose snippet is a whole line of the tip's `src/app.ts`. */
  const DIVE = {
    topic: "The new value of b",
    answer: "b is 20 because the form shows twenty rows. Nothing else reads it.",
    detail: null,
    snippets: [{ file: "src/app.ts", caption: "Where b is set", code: "export const b = 20;" }],
  };
  const SETTLED_TO_DIVE = { status: 409, code: "invalid_action", message: "This review is settled, so its dives take nothing more. Settle this T3 thread and stop." };
  const DROPPED_TO_DIVE = { status: 409, code: "invalid_action", message: "The user dropped this dive. Settle this T3 thread and stop." };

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

  const underRisk = (quote = RISK): DiveFrom => ({ kind: "section", item: "app-constants" as never, section: "risk", quote });
  const startDive = (ctx: Ctx, id: ReviewId, from: DiveFrom = underRisk()) => ui<{ dive: number }>(ctx, "POST", `/v1/ui/reviews/${id}/dives`, from);
  /** Starts a dive, and waits for T3's answer and for the reading made at once. */
  async function started(ctx: Ctx, id: ReviewId, from: DiveFrom = underRisk()): Promise<number> {
    const { dive } = await good(startDive(ctx, id, from));
    await ctx.server.service.idle();
    return dive;
  }
  const divesOf = async (ctx: Ctx, id: ReviewId): Promise<readonly DiveView[]> => (await itemView(ctx, id, "app-constants")).dives;
  async function diveOf(ctx: Ctx, id: ReviewId, n = 1): Promise<DiveView> {
    const dive = (await divesOf(ctx, id)).find((d) => d.n === n);
    if (dive === undefined) throw new Error(`dive ${n} is not on the item's page`);
    return dive;
  }
  /** A dive's phase as the window reads it. A landed dive has none, so it reads as its state. */
  const phaseOf = async (ctx: Ctx, id: ReviewId, n = 1) => {
    const dive = await diveOf(ctx, id, n);
    return dive.state === "open" ? dive.phase : { kind: dive.state };
  };
  const turnsOf = async (ctx: Ctx, id: ReviewId, n = 1) => {
    const dive = await diveOf(ctx, id, n);
    return dive.state === "open" ? dive.turns : [];
  };
  /** The mark the sidebar shows on the first item. */
  const markOf = async (ctx: Ctx, id: ReviewId) => (await view(ctx, id)).items[0]?.dive;
  const poll = (ctx: Ctx) => ctx.server.service.pollDives();
  const polls = async (ctx: Ctx, count: number) => {
    for (let i = 0; i < count; i += 1) await poll(ctx);
  };
  /** Waits until the fake T3 holds `count` calls. A start reaches it only after git has been read, which a busy machine can take seconds over. */
  const holds = (ctx: Ctx, count: number) => vi.waitFor(() => expect(ctx.bridge.held).toBe(count), 10_000);
  const ask = (ctx: Ctx, id: ReviewId, thread: ThreadId | null, body: { question: string; options: string[] } = QUESTION) =>
    agent<AskResult>(ctx, "POST", `/v1/agent/reviews/${id}/ask`, { thread, ...body });
  const land = (ctx: Ctx, id: ReviewId, thread: ThreadId | null, dive: Record<string, unknown> = DIVE) =>
    agent<DiveResult>(ctx, "POST", `/v1/agent/reviews/${id}/dive`, { thread, text: JSON.stringify(dive) });
  const say = (ctx: Ctx, id: ReviewId, text: string, key: string, replyTo: number | null = null, dive = 1) =>
    act(ctx, id, { kind: "answer_dive", dive: dive as never, key, text, replyTo });
  const retry = (ctx: Ctx, id: ReviewId, key: string, dive = 1) => act(ctx, id, { kind: "retry_dive", dive: dive as never, key });
  const drop = (ctx: Ctx, id: ReviewId, dive = 1) => act(ctx, id, { kind: "drop_dive", dive: dive as never });
  /** What a refused landing says: its status and code, and each issue as the agent reads it. */
  async function landingIssues(pending: ReturnType<typeof land>) {
    const { status, result } = await pending;
    if (result.ok) throw new Error("expected the landing to be refused");
    return [status, result.error.code, "issues" in result.error ? result.error.issues.map((i) => [i.code, i.file, i.pointer, i.message]) : result.error.message];
  }
  /** The two lines every first message of a thread ends with here, since the tests run on a home of their own. */
  const ending = (ctx: Ctx) => `\nIf \`review\` is not on your PATH, run it as \`node "${cliPath()}"\`.\nSet REVIEW_HOME=${resolve(ctx.home)} on every review command.`;
  const firstMessage = (ctx: Ctx, id: ReviewId, n: number, quote = RISK, asks = 'The user selected this under "What it costs" and wants to dive deeper:') =>
    `[review] review ${id} · dive ${n} · dive item app-constants\n${asks}\n\n> ${quote}\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
  /** One of the user's messages after the first: `answer 1` for a reply to question 1, and `words` for anything else. */
  const reply = (id: ReviewId, n: number, kind: string, text: string) =>
    `[review] review ${id} · dive ${n} · ${kind}\n${text}\n\nHandle with the use-review skill: ask again with \`review ask\`, or land the dive with \`review dive\`.`;
  const retryMessage = (id: ReviewId, n: number) =>
    `[review] review ${id} · dive ${n} · retry\nYour last turn left no question for the user and no dive.\n\nHandle with the use-review skill: run \`review context ${id}\`, then ask with \`review ask\` or land the dive with \`review dive\`.`;
  const droppedMessage = (id: ReviewId, n: number) =>
    `[review] review ${id} · dive ${n} · dropped\nThe user dropped this dive. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;

  describe("starting a dive", () => {
    it("starts a T3 thread of its own with no worktree, titled by chapter and item, and reads at once what T3 says of it", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.startMode = "hang";
      expect(await good(startDive(ctx, id))).toEqual({ dive: 1 });
      await holds(ctx, 1);
      // The row is there before T3 answers.
      const starting = await diveOf(ctx, id);
      expect(starting).toEqual({ n: 1, section: "risk", parent: null, quote: RISK, diff: null, againOf: null, link: null, createdAt: starting.createdAt, state: "open", phase: { kind: "starting" }, turns: [], since: starting.createdAt });
      ctx.bridge.startMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();

      const [start] = ctx.bridge.started;
      expect(start?.cwd.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
      expect([start?.title, start?.message, start?.worktree, start?.thread]).toEqual(["DEEP_DIVE_Core - app-constants", firstMessage(ctx, id, 1), null, FIRST]);
      // No poll has ticked. The one reading made as the start answered says the run is preparing, and gave the link.
      expect(await diveOf(ctx, id)).toMatchObject({ link: linkOf(FIRST), phase: { kind: "working", step: "preparing" }, turns: [] });
      expect([ctx.bridge.asked, ctx.bridge.linked, ctx.bridge.sent]).toEqual([[FIRST], [], []]);

      // The item's second dive is numbered in its title.
      expect(await started(ctx, id, underRisk("  The fourth constant has no reader.\n"))).toBe(2);
      expect([ctx.bridge.started[1]?.title, ctx.bridge.started[1]?.message]).toEqual(["DEEP_DIVE_Core - app-constants 2", firstMessage(ctx, id, 2, "The fourth constant has no reader.")]);
      expect((await divesOf(ctx, id)).map((d) => [d.n, d.quote, d.link])).toEqual([
        [1, RISK, linkOf(FIRST)],
        [2, "The fourth constant has no reader.", linkOf(SECOND)],
      ]);
      // Another item's first dive is not.
      await good(startDive(ctx, id, { kind: "section", item: "rename-helper" as never, section: "summary", quote: "What changed." }));
      await ctx.server.service.idle();
      expect(ctx.bridge.started[2]?.title).toBe("DEEP_DIVE_Core - rename-helper");
      expect(ctx.bridge.started[2]?.message.split("\n").slice(0, 4)).toEqual([`[review] review ${id} · dive 3 · dive item rename-helper`, 'The user selected this under "What it does" and wants to dive deeper:', "", "> What changed."]);
      expect((await itemView(ctx, id, "rename-helper")).dives.map((d) => [d.n, d.section])).toEqual([[3, "summary"]]);
    });

    it("is never a thread of the review, so the item's threads, status and counts stay as they were", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      const page = await itemView(ctx, id, "app-constants");
      expect([page.threads, page.status, page.dives.length]).toEqual([[], "none", 1]);
      const v = await view(ctx, id);
      expect([v.threads, v.tally.inThread]).toEqual([[], 0]);
      expect(v.items.map((i) => [i.id, i.status, i.threads, i.dive])).toEqual([
        ["app-constants", "none", [], null],
        ["rename-helper", "none", [], null],
      ]);
      expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.threads).toEqual({ open: 0, failed: 0 });
    });

    it("starts from the folders a thread on the tip branch starts from, in the same order", async () => {
      const ctx = await setup();
      // The layout: project/.bare holds the repo, project/.git points at it, and each branch is a folder beside it.
      const project = join(tempDir("review-bare-"), "shop");
      mkdirSync(project);
      git(project, "clone", "-q", "--bare", ctx.repo.root, ".bare");
      writeFileSync(join(project, ".git"), "gitdir: ./.bare\n");
      git(project, "worktree", "add", "-q", "main", "main");
      git(project, "worktree", "add", "-q", "feature", "feature");
      // T3 has the main checkout as its project, so it refuses the first folder tried.
      ctx.bridge.projects = [join(project, "main")];
      const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Bare", base: "main", tip: "feature", thread: null, path: join(project, "feature") }));
      const id = made.review.id;
      await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, ["app-constants"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) } }));

      await started(ctx, id);
      expect(ctx.bridge.tried).toEqual([join(project, ".bare"), join(project, "main")]);
      // The thread runs where T3 has the project, with the base branch out. A dive gets no worktree of the tip all the same.
      expect([ctx.bridge.started[0]?.cwd, ctx.bridge.started[0]?.worktree]).toEqual([join(project, "main"), null]);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "preparing" });

      // With no folder T3 knows, the start fails and says what to do, as a thread's does.
      ctx.bridge.projects = [];
      const fresh = await reviewed(ctx);
      await started(ctx, fresh);
      const phase = await phaseOf(ctx, fresh);
      expect(phase.kind === "start_failed" ? phase.error : "").toMatch(/^T3 has no project for .+\. Add one of its folders, such as .+, as a project in T3 Code\.$/);
    });

    it("gets no worktree when no checkout has the tip out", async () => {
      const ctx = await setup();
      // The repo has feature out, so nothing has main, which is this review's tip.
      const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Backwards", base: "feature", tip: "main", thread: null, path: ctx.repo.root }));
      const id = made.review.id;
      await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, ["app-constants"]), "items/app-constants/item.json": itemJson({ title: "Constants as they were", files: ["src/app.ts"], cons: COSTS }) } }));
      expect((await view(ctx, id)).tipCheckout).toBeNull();
      await started(ctx, id);
      expect(ctx.bridge.started[0]?.cwd.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
      expect([ctx.bridge.started[0]?.worktree, ctx.bridge.started[0]?.title]).toEqual([null, "DEEP_DIVE_Core - app-constants"]);
      // Its agent is told to read the tip through git, by the tip's full sha.
      expect((await contextOf(ctx, id, FIRST)).dive?.readIn).toEqual({ kind: "git", tipSha: ctx.repo.sha("main") });
    });

    it("sends the words the user typed while it was starting as soon as T3 answers, and waits for no reading first", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.startMode = "hang";
      await good(startDive(ctx, id));
      await holds(ctx, 1);
      await say(ctx, id, "  Early  ", "k1");
      expect([await phaseOf(ctx, id), await turnsOf(ctx, id)]).toEqual([{ kind: "starting" }, [{ kind: "words", seq: 1, text: "Early", replyTo: null, delivery: { state: "waiting" } }]]);

      // T3 answers the start, and every reading of the thread's status hangs from here.
      ctx.bridge.statusHangs = true;
      ctx.bridge.release();
      await vi.waitFor(() => expect(ctx.bridge.sent).toHaveLength(1));
      await holds(ctx, 2);
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Early") }]);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "unread" });
      const [sent] = await turnsOf(ctx, id);
      expect(sent).toMatchObject({ kind: "words", text: "Early", delivery: { state: "sent" } });

      ctx.bridge.statusHangs = false;
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "preparing" });
      // The wait the user is in began when their words were sent.
      const dive = await diveOf(ctx, id);
      const sentAt = sent?.kind === "words" && sent.delivery.state === "sent" ? sent.delivery.at : null;
      expect(sentAt).not.toBeNull();
      expect(dive.state === "open" ? dive.since : null).toBe(sentAt);
    });

    it("keeps the link from a reading it throws away", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.statusHangs = true;
      await good(startDive(ctx, id));
      await holds(ctx, 1);
      // The agent asks while the reading made at once is still out, so that reading is of a dive since written to.
      expect(await good(ask(ctx, id, FIRST))).toEqual({ dive: 1, question: 1, repeated: false });
      expect((await diveOf(ctx, id)).link).toBeNull();
      ctx.bridge.statusHangs = false;
      ctx.bridge.release();
      await ctx.server.service.idle();
      // The held reading said the run was preparing. Had it counted, the question would read busy.
      expect(await diveOf(ctx, id)).toMatchObject({ link: linkOf(FIRST), phase: { kind: "asked", question: ASKED, busy: false } });
    });

    it("says why a start failed, takes no words meanwhile, and starts again when the user retries", async () => {
      // Only the clock is faked, so the Retry comes a minute after the dive was made.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const ctx = await setup();
        const id = await reviewed(ctx);
        ctx.bridge.startMode = "fail";
        await started(ctx, id);
        expect(await diveOf(ctx, id)).toMatchObject({ link: null, phase: { kind: "start_failed", error: T3_ERROR } });
        expect(await markOf(ctx, id)).toBe("trouble");
        expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "k1", text: "Hello", replyTo: null })).toEqual({ status: 409, code: "invalid_action", message: "This dive's thread never started. Retry it first." });

        ctx.bridge.startMode = "deliver";
        vi.setSystemTime(Date.now() + 60_000);
        const retriedAt = new Date().toISOString();
        await retry(ctx, id, "r1");
        await ctx.server.service.idle();
        const dive = await diveOf(ctx, id);
        expect(dive).toMatchObject({ link: linkOf(FIRST), phase: { kind: "working", step: "preparing" } });
        // The row's clock runs from the Retry, not from when the dive was made.
        expect(dive.state === "open" ? [dive.since, dive.createdAt < retriedAt] : null).toEqual([retriedAt, true]);
        expect(ctx.bridge.started.map((s) => [s.title, s.message])).toEqual([["DEEP_DIVE_Core - app-constants", firstMessage(ctx, id, 1)]]);
        expect(await markOf(ctx, id)).toBeNull();
        // A second Retry finds nothing to retry.
        await retry(ctx, id, "r2");
        await ctx.server.service.idle();
        expect([ctx.bridge.started.length, ctx.bridge.sent]).toEqual([1, []]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("stores a start that throws as the reason it failed", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.onStart = () => {
        throw new Error("t3 fell over");
      };
      await started(ctx, id);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "start_failed", error: "t3 fell over" });
    });

    it("refuses a start that names nothing it can hang a dive on, and writes no row", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await reviewed(ctx);
      expect(await bad(startDive(ctx, id, { kind: "section", item: "no-such-item" as never, section: "risk", quote: RISK }))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item no-such-item` });
      expect(await bad(startDive(ctx, id, underRisk("  \n ")))).toEqual({ status: 400, code: "usage", message: "a dive's selection is 1 to 2,000 characters" });
      expect(await bad(startDive(ctx, id, underRisk("x".repeat(2001))))).toEqual({ status: 400, code: "usage", message: "a dive's selection is 1 to 2,000 characters" });
      expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/dives`, { kind: "section", item: "app-constants", section: "threads", quote: RISK }))).toMatchObject({ status: 400, code: "usage" });
      expect(await bad(startDive(ctx, id, { kind: "dive", parent: 9 as never, quote: RISK }))).toEqual({ status: 409, code: "invalid_action", message: "Dive 9 is not a landed dive on the page, so no dive can be nested in it." });
      expect(await bad(startDive(ctx, id, { kind: "again", dive: 9 as never }))).toEqual({ status: 409, code: "invalid_action", message: "Dive 9 is not a landed dive on the page, so it can't be asked again." });
      expect(await bad(ui(ctx, "POST", "/v1/ui/reviews/r_missing1/dives", underRisk()))).toMatchObject({ status: 404, code: "not_found" });
      // The agent could not read the tip, and the dive could not land, so git must answer.
      reader.failNext("git is busy");
      expect(await bad(startDive(ctx, id))).toMatchObject({ status: 409, code: "git_unavailable" });
      expect([await divesOf(ctx, id), ctx.bridge.started, rows(ctx, "SELECT n FROM dive")]).toEqual([[], [], []]);
      // A selection of exactly 2,000 characters is taken.
      expect(await good(startDive(ctx, id, underRisk("x".repeat(2000))))).toEqual({ dive: 1 });
      // A dive can't be nested in one that hasn't landed.
      await ctx.server.service.idle();
      expect(await bad(startDive(ctx, id, { kind: "dive", parent: 1 as never, quote: RISK }))).toMatchObject({ status: 409, code: "invalid_action" });
    });

    describe("from a selection in the review's diff", () => {
      /** Line 2 of the tip's `src/new-name.ts`, a file the review renames and the first item doesn't list. */
      const HELPER = { file: "src/new-name.ts", lines: { side: "after" as const, from: 2, to: 2 } };
      const inDiff = (diff: DiveSpot = HELPER, quote = "return 'help';"): DiveFrom => ({ kind: "diff", item: "app-constants" as never, diff, quote });

      it("lands under The files, and tells its thread the file and the lines", async () => {
        const ctx = await setup();
        const id = await reviewed(ctx);
        expect(await started(ctx, id, inDiff())).toBe(1);
        expect(ctx.bridge.started[0]?.message.split("\n").slice(0, 4)).toEqual([
          `[review] review ${id} · dive 1 · dive item app-constants`,
          "The user selected this in the diff of `src/new-name.ts`, line 2 as the tip has it, and wants to dive deeper:",
          "",
          "> return 'help';",
        ]);
        expect(await diveOf(ctx, id)).toMatchObject({ n: 1, section: "files", parent: null, quote: "return 'help';", diff: HELPER, state: "open" });
        const context = await contextOf(ctx, id, FIRST);
        expect([context.dive?.section, context.dive?.sectionHeading, context.dive?.diff, context.dive?.quote]).toEqual(["files", "The files", HELPER, "return 'help';"]);
        // Lines only the merge base had, and a selection that held no numbered line, are told as they are.
        await started(ctx, id, inDiff({ file: "src/app.ts", lines: { side: "before", from: 2, to: 2 } }, "export const b = 2;"));
        await started(ctx, id, inDiff({ file: "src/app.ts", lines: null }, "export const"));
        expect(ctx.bridge.started.slice(1).map((start) => start.message.split("\n")[1])).toEqual([
          "The user selected this in the diff of `src/app.ts`, line 2 as the merge base had it, and wants to dive deeper:",
          "The user selected this in the diff of `src/app.ts`, and wants to dive deeper:",
        ]);
        // A dive nested in a diff's dive is the dive's, as any nested dive is.
        await good(land(ctx, id, FIRST, { ...DIVE, snippets: [] }));
        await started(ctx, id, { kind: "dive", parent: 1 as never, quote: "twenty rows" });
        expect(await diveOf(ctx, id, 4)).toMatchObject({ section: "files", parent: 1, diff: null });
      });

      it("refuses a file the review's diff doesn't change, and lines that run backwards", async () => {
        const ctx = await setup();
        const id = await reviewed(ctx);
        expect(await bad(startDive(ctx, id, inDiff({ file: "docs/notes.md", lines: null })))).toEqual({
          status: 409,
          code: "invalid_action",
          message: "The review's diff no longer changes docs/notes.md, so no dive can start from it.",
        });
        expect(await bad(startDive(ctx, id, inDiff({ file: "src/app.ts", lines: { side: "after", from: 4, to: 2 } })))).toEqual({
          status: 400,
          code: "usage",
          message: "a dive's lines run from the first to the last, and 4 is after 2",
        });
        expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/dives`, { ...inDiff(), diff: { file: "src/app.ts", lines: { side: "middle", from: 1, to: 1 } } }))).toMatchObject({ status: 400, code: "usage" });
        expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/dives`, { ...inDiff(), diff: { file: "", lines: null } }))).toMatchObject({ status: 400, code: "usage" });
        expect([await divesOf(ctx, id), ctx.bridge.started, rows(ctx, "SELECT n FROM dive")]).toEqual([[], [], []]);
      });

      it("is written against the diff's file, and Ask again keeps where it was selected", async () => {
        const ctx = await setup();
        const id = await reviewed(ctx);
        await started(ctx, id, inDiff());
        await good(land(ctx, id, FIRST, { ...DIVE, snippets: [] }));
        expect(rows(ctx, "SELECT landed_files_json, diff_json FROM dive")).toEqual([{ landed_files_json: '["src/app.ts","src/added.ts","src/new-name.ts"]', diff_json: JSON.stringify(HELPER) }]);
        const stale = async () => {
          await refresh(ctx, id);
          return (await divesOf(ctx, id)).map((d) => d.state === "landed" && d.stale);
        };
        expect(await stale()).toEqual([false]);
        // A commit to the diff's file, which the item never listed.
        ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n");
        ctx.repo.commit("helped");
        expect(await stale()).toEqual([true]);
        expect(await started(ctx, id, { kind: "again", dive: 1 as never })).toBe(2);
        expect(await diveOf(ctx, id, 2)).toMatchObject({ section: "files", quote: "return 'help';", diff: HELPER, againOf: 1 });
        expect((await contextOf(ctx, id, SECOND)).dive?.diff).toEqual(HELPER);
      });
    });
  });

  describe("a dive's conversation", () => {
    it("holds the agent's question, sends the user's answer as a reply to it, and reads the run that answer started with no poll", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.run(FIRST);
      expect(await good(ask(ctx, id, FIRST))).toEqual({ dive: 1, question: 1, repeated: false });
      expect([await phaseOf(ctx, id), await turnsOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "asked", question: ASKED, busy: false }, [{ kind: "question", ...ASKED }], "asking"]);
      // The same question again writes nothing.
      expect(await good(ask(ctx, id, FIRST))).toEqual({ dive: 1, question: 1, repeated: true });
      expect(await turnsOf(ctx, id)).toHaveLength(1);

      // Nothing reads the thread's status before the send.
      ctx.bridge.sendMode = "hang";
      const asked = ctx.bridge.asked.length;
      await say(ctx, id, "The fourth constant", "k1", 1);
      await holds(ctx, 1);
      expect(ctx.bridge.asked).toHaveLength(asked);
      expect([await phaseOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "working", step: "sending" }, null]);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "answer 1", "The fourth constant") }]);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "running" });

      // T3 queued the answer behind the run that asked. That run ends and the queued one takes over.
      ctx.bridge.finish(FIRST);
      await polls(ctx, 2);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "running" });
      // The second run ends with no question and no dive. One idle reading is not enough to say so.
      ctx.bridge.finish(FIRST);
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "between" });
      await poll(ctx);
      expect([await phaseOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "stopped" }, "trouble"]);
    });

    it("appends a different question while one waits, and the last one is the one that waits", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      expect(await good(ask(ctx, id, FIRST, { question: "  Or the whole file?  ", options: [] }))).toEqual({ dive: 1, question: 2, repeated: false });
      expect(await phaseOf(ctx, id)).toMatchObject({ kind: "asked", question: { seq: 2, number: 2, text: "Or the whole file?", options: [] } });
      // The first question again is a new question now, since it is no longer the last turn.
      expect(await good(ask(ctx, id, FIRST))).toEqual({ dive: 1, question: 3, repeated: false });
      expect((await turnsOf(ctx, id)).map((t) => [t.seq, t.kind])).toEqual([
        [1, "question"],
        [2, "question"],
        [3, "question"],
      ]);
    });

    it("sends words the user types before the agent asks as words, and reads the question as busy while T3 runs them", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.run(FIRST);
      await say(ctx, id, "Look at b first.", "k1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Look at b first.") }]);
      await good(ask(ctx, id, FIRST));
      // Words then question: the question shows. A reading from before it is forgotten, so it is not yet busy.
      expect(await phaseOf(ctx, id)).toEqual({ kind: "asked", question: { ...ASKED, seq: 2 }, busy: false });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "asked", question: { ...ASKED, seq: 2 }, busy: true });
      expect(await markOf(ctx, id)).toBe("asking");
      // T3 no longer has the thread: lost, whatever question waits.
      ctx.bridge.gone(FIRST);
      await poll(ctx);
      expect([await phaseOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "lost" }, "trouble"]);
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "k2", text: "Hello", replyTo: null })).toEqual({
        status: 409,
        code: "invalid_action",
        message: "T3 no longer has this dive's thread. Discard it and ask again.",
      });
    });

    it("reads the user's words, not the question, once they have answered while the agent asks again", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      // Question then words: the dive waits on its agent, and their words go as the answer to question 1.
      await say(ctx, id, "The new value of b", "k1", 1);
      await ctx.server.service.idle();
      expect([await phaseOf(ctx, id), ctx.bridge.sent.map((s) => s.message)]).toEqual([{ kind: "working", step: "preparing" }, [reply(id, 1, "answer 1", "The new value of b")]]);
      // The agent asks again after them: asked, with the new question.
      await good(ask(ctx, id, FIRST, { question: "For the form or the list?", options: ["The form", "The list"] }));
      expect(await phaseOf(ctx, id)).toEqual({ kind: "asked", question: { seq: 3, number: 2, text: "For the form or the list?", options: ["The form", "The list"] }, busy: false });
      expect((await turnsOf(ctx, id)).map((t) => [t.seq, t.kind, t.kind === "words" ? t.replyTo : null])).toEqual([
        [1, "question", null],
        [2, "words", 1],
        [3, "question", null],
      ]);
    });

    it("sends the user's answer as the reply to the question they answered, though the agent's next question landed before it", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      // The agent asks again before the user's click arrives. Their answer names the first question, which they had in front of them.
      expect(await good(ask(ctx, id, FIRST, { question: "For the form or the list?", options: ["The form", "The list"] }))).toEqual({ dive: 1, question: 2, repeated: false });
      await say(ctx, id, "The new value of b", "k1", 1);
      await ctx.server.service.idle();
      expect(await turnsOf(ctx, id)).toEqual([
        { kind: "question", ...ASKED },
        { kind: "question", seq: 2, number: 2, text: "For the form or the list?", options: ["The form", "The list"] },
        { kind: "words", seq: 3, text: "The new value of b", replyTo: 1, delivery: { state: "sent", at: expect.any(String) } },
      ]);
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "answer 1", "The new value of b") }]);
      // Their words are the last turn, so the dive waits on its agent and the second question does not show.
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "preparing" });
    });

    it("writes one turn for one click posted twice, and sends later words to an answered question as plain words", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      await say(ctx, id, "The fourth constant", "k1", 1);
      await say(ctx, id, "The fourth constant", "k1", 1);
      expect(await turnsOf(ctx, id)).toHaveLength(2);
      // Another click on the same question, and words that name a question the dive doesn't have: both are kept and sent.
      await say(ctx, id, "And the third.", "k2", 1);
      await say(ctx, id, "And the rest.", "k3", 7);
      await ctx.server.service.idle();
      expect((await turnsOf(ctx, id)).map((t) => [t.seq, t.kind, t.kind === "words" ? t.replyTo : null, t.kind === "words" ? t.delivery.state : null])).toEqual([
        [1, "question", null, null],
        [2, "words", 1, "sent"],
        [3, "words", null, "sent"],
        [4, "words", null, "sent"],
      ]);
      expect(ctx.bridge.sent).toEqual([
        { thread: FIRST, message: reply(id, 1, "answer 1", "The fourth constant") },
        { thread: FIRST, message: reply(id, 1, "words", "And the third.") },
        { thread: FIRST, message: reply(id, 1, "words", "And the rest.") },
      ]);
    });

    it("refuses words that are empty or too long, and a dive the review lacks", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      const words = { status: 400, code: "usage", message: "a message to a dive is 1 to 4,000 characters" };
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "k1", text: " \n ", replyTo: null })).toEqual(words);
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "k1", text: "x".repeat(4001), replyTo: null })).toEqual(words);
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 9, key: "k1", text: "Hello", replyTo: null })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no dive 9` });
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "", text: "Hello", replyTo: null })).toMatchObject({ status: 400, code: "usage" });
      expect(await refused(ctx, id, { kind: "retry_dive", dive: 1 })).toMatchObject({ status: 400, code: "usage" });
      expect(await turnsOf(ctx, id)).toEqual([]);
      await say(ctx, id, "x".repeat(4000), "k1");
      expect(await turnsOf(ctx, id)).toHaveLength(1);
    });
  });

  describe("the delivery chain", () => {
    it("reads unsent when T3 refuses the send, and sends the turn when the user retries", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "fail";
      await say(ctx, id, "Look at b first.", "k1");
      await ctx.server.service.idle();
      expect([await phaseOf(ctx, id), await markOf(ctx, id), ctx.bridge.sent]).toEqual([{ kind: "unsent", error: T3_ERROR }, "trouble", []]);
      expect(await turnsOf(ctx, id)).toEqual([{ kind: "words", seq: 1, text: "Look at b first.", replyTo: null, delivery: { state: "failed", error: T3_ERROR } }]);
      // A Retry that fails again reads the same.
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(await phaseOf(ctx, id)).toEqual({ kind: "unsent", error: T3_ERROR });

      ctx.bridge.sendMode = "deliver";
      await retry(ctx, id, "r2");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Look at b first.") }]);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "preparing" });
    });

    it("sends two answers in the order the user wrote them, and keeps none of their other actions waiting on T3", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "One", "k1");
      await say(ctx, id, "Two", "k2");
      await holds(ctx, 1);
      // The send hangs. An approval of another item on the same review answers all the same.
      const approved = await act(ctx, id, { kind: "approve", item: "rename-helper" as never });
      expect(approved.items[1]?.approval.state).toBe("approved");
      expect([await phaseOf(ctx, id), (await turnsOf(ctx, id)).map((t) => (t.kind === "words" ? [t.text, t.delivery.state] : null)), ctx.bridge.sent]).toEqual([
        { kind: "working", step: "sending" },
        [
          ["One", "waiting"],
          ["Two", "waiting"],
        ],
        [],
      ]);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([
        { thread: FIRST, message: reply(id, 1, "words", "One") },
        { thread: FIRST, message: reply(id, 1, "words", "Two") },
      ]);
    });

    it("sends nothing past a failed turn until the user retries, then both in the order they wrote them", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "fail";
      await say(ctx, id, "A", "k1");
      await ctx.server.service.idle();
      expect(await phaseOf(ctx, id)).toEqual({ kind: "unsent", error: T3_ERROR });
      ctx.bridge.sendMode = "deliver";
      await say(ctx, id, "B", "k2");
      await ctx.server.service.idle();
      expect([ctx.bridge.sent, await phaseOf(ctx, id)]).toEqual([[], { kind: "unsent", error: T3_ERROR }]);
      expect((await turnsOf(ctx, id)).map((t) => (t.kind === "words" ? [t.text, t.delivery.state] : null))).toEqual([
        ["A", "failed"],
        ["B", "waiting"],
      ]);

      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([
        { thread: FIRST, message: reply(id, 1, "words", "A") },
        { thread: FIRST, message: reply(id, 1, "words", "B") },
      ]);
      expect((await phaseOf(ctx, id)).kind).toBe("working");
    });

    it("keeps unsent words in front of a question the agent asks after them", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      ctx.bridge.sendMode = "fail";
      await say(ctx, id, "Early", "k1");
      await ctx.server.service.idle();
      await good(ask(ctx, id, FIRST));
      expect(await phaseOf(ctx, id)).toEqual({ kind: "unsent", error: T3_ERROR });
      expect((await turnsOf(ctx, id))[0]).toEqual({ kind: "words", seq: 1, text: "Early", replyTo: null, delivery: { state: "failed", error: T3_ERROR } });
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.sendStartsRun = false;
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Early") }]);
      // Once T3 has the words, the question that came after them is the one that waits.
      expect(await phaseOf(ctx, id)).toEqual({ kind: "asked", question: { ...ASKED, seq: 2 }, busy: false });
    });

    it("reads sending, not asked, while words the agent asked after are still on their way", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "Early", "k1");
      await holds(ctx, 1);
      await good(ask(ctx, id, FIRST));
      expect([await phaseOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "working", step: "sending" }, null]);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      // T3 queued the words behind the run that asked, so the question reads busy.
      expect(await phaseOf(ctx, id)).toEqual({ kind: "asked", question: { ...ASKED, seq: 2 }, busy: true });
    });

    it("still sends an answer while T3 doesn't answer for the thread's status, and never reads stopped then", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      ctx.bridge.unreachable(FIRST);
      await polls(ctx, 3);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "unreachable" });
      await say(ctx, id, "Look at b first.", "k1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Look at b first.") }]);
      await polls(ctx, 3);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "unreachable" });
      // A question still shows, since the app holds it.
      await good(ask(ctx, id, FIRST));
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "asked", question: { ...ASKED, seq: 2 }, busy: false });
    });

    it("gives each dive a chain of its own, so one dive's slow send holds no other dive's", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "To the first.", "k1", null, 1);
      await say(ctx, id, "To the second.", "k1", null, 2);
      // Both sends are out at once.
      await holds(ctx, 2);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect([...ctx.bridge.sent].sort((a, b) => a.thread.localeCompare(b.thread))).toEqual([
        { thread: FIRST, message: reply(id, 1, "words", "To the first.") },
        { thread: SECOND, message: reply(id, 2, "words", "To the second.") },
      ]);
    });

    it("takes nothing from a send to a lost thread that answers after Retry started another, and sends the user's words to the new thread", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "Look at b first.", "k1");
      await holds(ctx, 1);
      // T3 loses the thread while the send to it is out, and one poll reads that.
      ctx.bridge.gone(FIRST);
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "lost" });
      await retry(ctx, id, "r1");
      // The second thread has started and been read once. The user's words wait behind the send that is still out.
      await until(() => ctx.bridge.asked.includes(SECOND), "the second thread's first reading");
      expect([ctx.bridge.started.map((s) => s.thread), ctx.bridge.sent]).toEqual([[FIRST, SECOND], []]);

      // T3 refuses the send that was out, since it no longer has the first thread. That says nothing of the second.
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: SECOND, message: reply(id, 1, "words", "Look at b first.") }]);
      expect(await turnsOf(ctx, id)).toEqual([{ kind: "words", seq: 1, text: "Look at b first.", replyTo: null, delivery: { state: "sent", at: expect.any(String) } }]);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "preparing" });
    });

    it("counts no send that T3 took for a lost thread after Retry started another, and sends the user's words to the new thread too", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "Look at b first.", "k1");
      await holds(ctx, 1);
      ctx.bridge.gone(FIRST);
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "lost" });
      await retry(ctx, id, "r1");
      await until(() => ctx.bridge.asked.includes(SECOND), "the second thread's first reading");

      // This time T3 takes the send that was out. The first thread's status still reads gone, since it has no entry.
      ctx.bridge.statuses.delete(FIRST);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      // The words reached the first thread, which says nothing of the second, so the second gets them as well.
      const words = reply(id, 1, "words", "Look at b first.");
      expect(ctx.bridge.sent).toEqual([
        { thread: FIRST, message: words },
        { thread: SECOND, message: words },
      ]);
      expect(await turnsOf(ctx, id)).toEqual([{ kind: "words", seq: 1, text: "Look at b first.", replyTo: null, delivery: { state: "sent", at: expect.any(String) } }]);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "preparing" });
    });
  });

  describe("retrying and discarding a dive", () => {
    /** A dive whose run ended with no question and no dive, as two polls then read it. */
    async function stopped(ctx: Ctx): Promise<ReviewId> {
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      await polls(ctx, 2);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "stopped" });
      return id;
    }

    it("asks the agent to carry on after a run that left nothing, once", async () => {
      const ctx = await setup();
      const id = await stopped(ctx);
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: retryMessage(id, 1) }]);
      expect([await phaseOf(ctx, id), await turnsOf(ctx, id)]).toEqual([{ kind: "working", step: "running" }, [{ kind: "retry", seq: 1, delivery: { state: "sent", at: expect.any(String) } }]]);
      // The first Retry moved the dive on, so a second finds nothing to retry.
      await retry(ctx, id, "r2");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toHaveLength(1);
    });

    it("retries a run that failed the same way, after one idle reading that is not enough to say so", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST, true);
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "between" });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "run_failed" });
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: retryMessage(id, 1) }]);
    });

    it("does nothing for a Retry that arrives after the agent landed", async () => {
      const ctx = await setup();
      const id = await stopped(ctx);
      await good(land(ctx, id, FIRST));
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect([ctx.bridge.sent, await phaseOf(ctx, id)]).toEqual([[], { kind: "landed" }]);
    });

    it("drops a dive at once, tells its thread behind any answer on its way, and refuses its agent from then on", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "Look at b first.", "k1");
      await holds(ctx, 1);
      await drop(ctx, id);
      // The row is gone and the agent is refused, whether or not the message has reached it.
      expect([await divesOf(ctx, id), await markOf(ctx, id)]).toEqual([[], null]);
      expect(await bad(ask(ctx, id, FIRST))).toEqual(DROPPED_TO_DIVE);
      expect(await bad(land(ctx, id, FIRST))).toEqual(DROPPED_TO_DIVE);
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "k2", text: "Hello", replyTo: null })).toEqual({ status: 409, code: "invalid_action", message: "This dive was dropped." });

      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([
        { thread: FIRST, message: reply(id, 1, "words", "Look at b first.") },
        { thread: FIRST, message: droppedMessage(id, 1) },
      ]);
      expect(rows(ctx, "SELECT count(*) AS n FROM dive_turn")).toEqual([{ n: 0 }]);
      // A second Discard, and a Retry, change nothing and send nothing.
      await drop(ctx, id);
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toHaveLength(2);
      expect((await contextOf(ctx, id, FIRST)).dive).toMatchObject({ n: 1, state: "dropped", question: null });
      expect((await contextOf(ctx, id, FIRST)).next).toEqual([]);
      // No poll asks about it again.
      ctx.bridge.asked.length = 0;
      await poll(ctx);
      expect(ctx.bridge.asked).toEqual([]);
    });

    it("tells the thread of a dive discarded while it was starting, once T3 answers the start", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.startMode = "hang";
      await good(startDive(ctx, id));
      await holds(ctx, 1);
      await drop(ctx, id);
      expect([await divesOf(ctx, id), ctx.bridge.sent]).toEqual([[], []]);
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: droppedMessage(id, 1) }]);
      expect(rows(ctx, "SELECT thread_id, dropped_at IS NOT NULL AS dropped FROM dive")).toEqual([{ thread_id: FIRST, dropped: 1 }]);
      expect(await bad(ask(ctx, id, FIRST))).toEqual(DROPPED_TO_DIVE);
    });

    it("tells the thread of a dive whose review was settled and deleted while it was starting, once T3 answers the start", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.startMode = "hang";
      await good(startDive(ctx, id));
      await holds(ctx, 1);
      await act(ctx, id, { kind: "settle", settled: true });
      expect(await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`))).toEqual({ deleted: id });
      expect([rows(ctx, "SELECT count(*) AS n FROM dive"), ctx.bridge.sent]).toEqual([[{ n: 0 }], []]);
      ctx.bridge.release();
      await ctx.server.service.idle();
      // The dive's row went with its review, so the thread T3 started is all there is left to tell.
      expect([ctx.bridge.started.map((s) => s.thread), ctx.bridge.sent, ctx.logged]).toEqual([[FIRST], [{ thread: FIRST, message: droppedMessage(id, 1) }], []]);
    });

    it("leaves a landed dive alone when the user discards it, and logs a dropped message T3 would not take", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(land(ctx, id, FIRST));
      await drop(ctx, id);
      await ctx.server.service.idle();
      expect([await phaseOf(ctx, id), ctx.bridge.sent]).toEqual([{ kind: "landed" }, []]);

      await started(ctx, id);
      ctx.bridge.sendMode = "fail";
      await drop(ctx, id, 2);
      await ctx.server.service.idle();
      expect(ctx.logged).toEqual([`couldn't tell dive 2 of review ${id} that it was dropped: ${T3_ERROR}`]);
      expect((await divesOf(ctx, id)).map((d) => d.n)).toEqual([1]);
    });

    it("logs each dropped dive it had yet to tell when the app closes, and sends it nothing afterwards", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "Look at b first.", "k1");
      await holds(ctx, 1);
      await drop(ctx, id);
      open.splice(open.indexOf(ctx.server), 1);
      await ctx.server.close();
      expect(ctx.logged).toEqual([`couldn't tell dive 1 of review ${id} that it was dropped: Review Assistant closed first`]);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      // T3 takes the words it was already being sent. The dropped message that waited behind them never goes.
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Look at b first.") }]);
      expect(ctx.logged).toHaveLength(1);
    });

    it("logs each start still out when the app closes whose dive was dropped or went with its review, and none for a dive still starting", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      const deleted = await reviewed(ctx);
      const kept = await reviewed(ctx);
      // Three starts are out. The user discards the first dive, settles and deletes the second's review, and leaves the third.
      ctx.bridge.startMode = "hang";
      await good(startDive(ctx, id));
      await holds(ctx, 1);
      await good(startDive(ctx, deleted));
      await holds(ctx, 2);
      await good(startDive(ctx, kept));
      await holds(ctx, 3);
      await drop(ctx, id);
      await act(ctx, deleted, { kind: "settle", settled: true });
      expect(await good(ui(ctx, "DELETE", `/v1/ui/reviews/${deleted}`))).toEqual({ deleted });
      open.splice(open.indexOf(ctx.server), 1);
      await ctx.server.close();
      // T3 may have started either thread, and nothing told it that its dive was dropped. The third dive is not dropped, so the log has no line for it.
      const untold = "Review Assistant closed before T3 answered its start, so its thread may have started in T3 and was told nothing";
      expect(ctx.logged).toEqual([`couldn't tell dive 1 of review ${id} that it was dropped: ${untold}`, `couldn't tell dive 1 of review ${deleted} that it was dropped: ${untold}`]);
      // T3 answers all three once the app has gone. Nothing is sent, and nothing more is logged.
      ctx.bridge.release();
      await ctx.server.service.idle();
      expect([ctx.bridge.started.length, ctx.bridge.sent, ctx.logged.length]).toEqual([3, [], 2]);
    });
  });

  describe("the dives' poller", () => {
    it("asks T3 about a dive only while it is in progress, has a thread and its review is not settled", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await poll(ctx);
      expect(ctx.bridge.asked).toEqual([]);
      // One dive landed, one dropped, one that never got a thread, and one in a review the user then settled.
      await started(ctx, id);
      await started(ctx, id);
      await good(land(ctx, id, T(1)));
      await drop(ctx, id, 2);
      ctx.bridge.startMode = "fail";
      await started(ctx, id);
      ctx.bridge.startMode = "deliver";
      const settled = await reviewed(ctx);
      await started(ctx, settled);
      await act(ctx, settled, { kind: "settle", settled: true });
      await ctx.server.service.idle();
      ctx.bridge.asked.length = 0;
      await polls(ctx, 2);
      expect(ctx.bridge.asked).toEqual([]);

      // It asks once for a dive that holds a question, once for one that reads stopped, and once for one in a review
      // no route has read.
      await started(ctx, id);
      await good(ask(ctx, id, T(4)));
      await started(ctx, id);
      ctx.bridge.finish(T(5));
      await polls(ctx, 2);
      const unread = await reviewed(ctx);
      await good(startDive(ctx, unread));
      await ctx.server.service.idle();
      expect([(await phaseOf(ctx, id, 4)).kind, (await phaseOf(ctx, id, 5)).kind]).toEqual(["asked", "stopped"]);
      ctx.bridge.asked.length = 0;
      await poll(ctx);
      expect([...ctx.bridge.asked].sort()).toEqual([T(4), T(5), T(6)]);
    });

    it("leaves a dive alone once twenty readings in a row say it waits on the user, and asks again once it is written to", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      for (let n = 1; n <= 7; n += 1) await started(ctx, id);
      // Dive 1 asks with its thread idle. Dive 2's run ended with nothing. Dive 3's words were refused. Dive 4 waits on a
      // request in T3. Dive 5's thread is gone. Dive 6 is running. Dive 7 asks while its run goes on.
      ctx.bridge.finish(T(1));
      await good(ask(ctx, id, T(1)));
      ctx.bridge.finish(T(2));
      ctx.bridge.sendMode = "fail";
      await say(ctx, id, "Hello", "k1", null, 3);
      await ctx.server.service.idle();
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.request(T(4), 1);
      ctx.bridge.gone(T(5));
      ctx.bridge.run(T(6));
      ctx.bridge.run(T(7));
      await good(ask(ctx, id, T(7)));

      ctx.bridge.asked.length = 0;
      await polls(ctx, 25);
      const asks = [1, 2, 3, 4, 5, 6, 7].map((n) => ctx.bridge.asked.filter((thread) => thread === T(n)).length);
      // Dive 2 read between on its first poll, so its twenty readings as stopped end one poll later. Dive 4 waits on the user
      // in T3, where what they do writes nothing to the dive, so it never rests.
      expect(asks).toEqual([20, 21, 20, 25, 20, 25, 25]);
      expect((await divesOf(ctx, id)).map((d) => (d.state === "open" ? [d.phase.kind, d.phase.kind === "asked" ? d.phase.busy : d.phase.kind === "working" ? d.phase.step : null] : null))).toEqual([
        ["asked", false],
        ["stopped", null],
        ["unsent", null],
        ["blocked", null],
        ["lost", null],
        ["working", "running"],
        ["asked", true],
      ]);

      // The user answers the request in T3 and the run ends with nothing. The row says so.
      ctx.bridge.request(T(4), 0);
      ctx.bridge.finish(T(4));
      await polls(ctx, 2);
      expect(await phaseOf(ctx, id, 4)).toEqual({ kind: "stopped" });

      // An answer wakes a dive at rest. So does a Retry, and so does a question from its agent. Nothing else does.
      await say(ctx, id, "The fourth constant", "k2", 1, 1);
      await retry(ctx, id, "r1", 2);
      await good(ask(ctx, id, T(4)));
      await ctx.server.service.idle();
      ctx.bridge.asked.length = 0;
      await poll(ctx);
      expect([...ctx.bridge.asked].sort()).toEqual([T(1), T(2), T(4), T(6), T(7)]);

      // The app starting again wakes every dive, since nothing of a reading is stored.
      const again = await restarted(ctx);
      ctx.bridge.asked.length = 0;
      await poll(again);
      expect([...ctx.bridge.asked].sort()).toEqual([T(1), T(2), T(3), T(4), T(5), T(6), T(7)]);
    });

    it("shows nothing of a thread deleted while its dive rested until the user acts, then reads lost and starts again on Retry", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      await good(ask(ctx, id, FIRST));
      await polls(ctx, 20);
      ctx.bridge.gone(FIRST);
      ctx.bridge.asked.length = 0;
      await poll(ctx);
      expect([ctx.bridge.asked, await phaseOf(ctx, id)]).toEqual([[], { kind: "asked", question: ASKED, busy: false }]);

      // Their answer wakes the dive. T3 refuses the send, in the words it has for a thread it lacks.
      await say(ctx, id, "The fourth constant", "k1", 1);
      await ctx.server.service.idle();
      expect(await phaseOf(ctx, id)).toEqual({ kind: "unsent", error: `Thread ${FIRST} was not found.` });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "lost" });
      // The same click posted again is answered as the first was, though a lost thread takes no new words.
      await say(ctx, id, "The fourth constant", "k1", 1);
      expect((await turnsOf(ctx, id)).filter((turn) => turn.kind === "words")).toHaveLength(1);

      // Retry starts a new thread for the same selection, and their words go to it again as plain words.
      await retry(ctx, id, "r1");
      await ctx.server.service.idle();
      expect(ctx.bridge.started.map((s) => [s.thread, s.title, s.message])).toEqual([
        [FIRST, "DEEP_DIVE_Core - app-constants", firstMessage(ctx, id, 1)],
        [SECOND, "DEEP_DIVE_Core - app-constants", firstMessage(ctx, id, 1)],
      ]);
      expect(ctx.bridge.sent).toEqual([{ thread: SECOND, message: reply(id, 1, "words", "The fourth constant") }]);
      expect(await diveOf(ctx, id)).toMatchObject({ link: linkOf(SECOND), phase: { kind: "working", step: "preparing" } });
      // The question went with the thread that asked it.
      expect((await turnsOf(ctx, id)).map((t) => [t.kind, t.kind === "words" ? t.replyTo : null])).toEqual([["words", null]]);
    });

    it("tells the window once when a reading changes a dive's phase, writes nothing but the link, and never holds the tracker up", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      const heard: string[] = [];
      ctx.server.service.subscribe((event) => heard.push(event.kind === "review" ? event.review : "reviews"));
      const flushed = () => new Promise((r) => setTimeout(r, 0));
      await flushed();
      heard.length = 0;
      // A reading that says what the last one said tells the window nothing.
      await poll(ctx);
      await flushed();
      expect(heard).toEqual([]);
      ctx.bridge.run(FIRST);
      await poll(ctx);
      await flushed();
      // No list shows a dive, so the lists are told nothing.
      expect(heard).toEqual([id]);
      await poll(ctx);
      await flushed();
      expect(heard).toEqual([id]);

      // A poll T3 doesn't answer changes no row.
      const stored = rows(ctx, "SELECT * FROM dive");
      expect(stored.map((d) => [d.thread_id, d.link])).toEqual([[FIRST, linkOf(FIRST)]]);
      ctx.bridge.unreachable(FIRST);
      await poll(ctx);
      await flushed();
      expect([await phaseOf(ctx, id), heard]).toEqual([{ kind: "working", step: "unreachable" }, [id, id]]);
      expect(rows(ctx, "SELECT * FROM dive")).toEqual(stored);
      // The link is written once. A later reading that names another page changes nothing.
      ctx.bridge.statuses.set(FIRST, { kind: "ok", status: { status: "running", activeRunId: "run:9", latestRunId: "run:9", pending: 0, link: "https://app.t3.codes/threads/fake/elsewhere", worktreePath: null } });
      await poll(ctx);
      expect((await diveOf(ctx, id)).link).toBe(linkOf(FIRST));
      expect(rows(ctx, "SELECT * FROM dive")).toEqual(stored);

      // A show that hangs keeps the tracker waiting for nothing, and a poll that finds it still out asks nothing more.
      ctx.bridge.statusHangs = true;
      const asked = ctx.bridge.asked.length;
      const polling = poll(ctx);
      await holds(ctx, 1);
      await ctx.server.service.tick();
      await poll(ctx);
      expect(ctx.bridge.asked).toHaveLength(asked + 1);
      ctx.bridge.statusHangs = false;
      ctx.bridge.release();
      await polling;
    });

    it("throws away a reading that was asked for before the user's answer was sent", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      await good(ask(ctx, id, FIRST));
      // A poll asks while the thread is idle, and T3 is slow to answer it.
      ctx.bridge.statusHangs = true;
      const polling = poll(ctx);
      await holds(ctx, 1);
      ctx.bridge.statusHangs = false;
      await say(ctx, id, "The fourth constant", "k1", 1);
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toHaveLength(1);
      // The idle answer arrives after the send. It says nothing of the run their answer started.
      ctx.bridge.release();
      await polling;
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "running" });
      await polls(ctx, 2);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "running" });
    });

    it("counts no reading made at once toward a run's end", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      await good(ask(ctx, id, FIRST));
      // T3 takes the answer and starts no run, as it would not in life. The reading made at once is idle.
      ctx.bridge.sendStartsRun = false;
      await say(ctx, id, "The fourth constant", "k1", 1);
      await ctx.server.service.idle();
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "between" });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "between" });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "stopped" });
    });

    it("counts idle readings from one again when the thread is idle on a newer run", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.finish(FIRST);
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "between" });
      // T3 ran a second run to its end between two polls, and the app wrote nothing to the dive meanwhile.
      ctx.bridge.statuses.set(FIRST, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: `run:${FIRST}:ordinal:2`, pending: 0, link: linkOf(FIRST), worktreePath: null } });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "working", step: "between" });
      await poll(ctx);
      expect(await phaseOf(ctx, id)).toEqual({ kind: "stopped" });
    });

    it("asks T3 about four dives at once, and about the fifth once one of the four has answered", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      for (let n = 1; n <= 5; n += 1) await started(ctx, id);
      ctx.bridge.asked.length = 0;
      ctx.bridge.statusHangs = true;
      const polling = poll(ctx);
      await until(() => ctx.bridge.held >= 4, "the poll's status calls");
      // A read of the page gives a fifth call every chance to go out.
      expect(await divesOf(ctx, id)).toHaveLength(5);
      expect([ctx.bridge.held, ctx.bridge.asked]).toEqual([4, [T(1), T(2), T(3), T(4)]]);
      ctx.bridge.statusHangs = false;
      ctx.bridge.release();
      await polling;
      expect(ctx.bridge.asked).toEqual([T(1), T(2), T(3), T(4), T(5)]);
    });

    it("throws away what T3 says of a thread that Retry replaced while the poll asking about it was held up", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      for (let n = 1; n <= 5; n += 1) await started(ctx, id);
      // T3 has lost the fifth dive's thread, and one poll has read that.
      ctx.bridge.gone(T(5));
      await poll(ctx);
      expect(await phaseOf(ctx, id, 5)).toEqual({ kind: "lost" });

      // The next poll takes its five rows and asks about four. All four calls hang, so it has yet to reach the fifth row.
      ctx.bridge.asked.length = 0;
      ctx.bridge.statusHangs = true;
      const polling = poll(ctx);
      await until(() => ctx.bridge.held >= 4, "the poll's status calls");
      ctx.bridge.statusHangs = false;
      // The user retries the fifth dive meanwhile. Its new thread starts, and the reading made at once says it is preparing.
      await retry(ctx, id, "r1", 5);
      await ctx.server.service.idle();
      expect(await diveOf(ctx, id, 5)).toMatchObject({ link: linkOf(T(6)), phase: { kind: "working", step: "preparing" } });

      // The four calls answer. The poll goes on to the row it took of the fifth dive, and asks about the thread T3 lost.
      ctx.bridge.release();
      await polling;
      expect(ctx.bridge.asked).toEqual([T(1), T(2), T(3), T(4), T(6), T(5)]);
      expect(await diveOf(ctx, id, 5)).toMatchObject({ link: linkOf(T(6)), phase: { kind: "working", step: "preparing" } });
    });

    it("reads blocked while the agent waits on a request of its own in T3, and still takes the user's words", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.run(FIRST);
      ctx.bridge.request(FIRST, 1);
      await poll(ctx);
      expect([await phaseOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "blocked" }, "trouble"]);
      await say(ctx, id, "Go on.", "k1");
      await ctx.server.service.idle();
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "Go on.") }]);
      ctx.bridge.request(FIRST, 0);
      await poll(ctx);
      expect([await phaseOf(ctx, id), await markOf(ctx, id)]).toEqual([{ kind: "working", step: "running" }, null]);
    });

    it("marks an item for a dive that asks before one that is in trouble", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      ctx.bridge.startMode = "fail";
      await started(ctx, id);
      ctx.bridge.startMode = "deliver";
      expect(await markOf(ctx, id)).toBe("trouble");
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      const v = await view(ctx, id);
      expect(v.items.map((i) => [i.id, i.dive, i.status])).toEqual([
        ["app-constants", "asking", "none"],
        ["rename-helper", null, "none"],
      ]);
      expect((await itemView(ctx, id, "app-constants")).dives.map((d) => [d.n, d.state === "open" ? d.phase.kind : d.state])).toEqual([
        [1, "start_failed"],
        [2, "asked"],
      ]);
      // Home's list shows no dive.
      expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.tally).toEqual({ total: 2, approved: 0, stale: 0, inThread: 0, commented: 0, none: 2 });
    });

    it("keeps an item marked for a dive that asks when a later dive of the item is in trouble", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      expect(await markOf(ctx, id)).toBe("asking");
      ctx.bridge.startMode = "fail";
      await started(ctx, id);
      expect((await itemView(ctx, id, "app-constants")).dives.map((d) => [d.n, d.state === "open" ? d.phase.kind : d.state])).toEqual([
        [1, "asked"],
        [2, "start_failed"],
      ]);
      expect(await markOf(ctx, id)).toBe("asking");
    });
  });

  describe("a dive's agent", () => {
    const snippet = (file: string, code: string) => ({ file, caption: "Where it is", code });

    it("lands its answer under the section, once for the same words and again for new ones", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(ask(ctx, id, FIRST));
      await say(ctx, id, "The new value of b", "k1", 1);
      await ctx.server.service.idle();
      const long = { ...DIVE, answer: "b is 20. The form shows twenty rows. Nothing else reads it." };
      // Only the clock is faked, so a second landing a minute later would show in the time it landed.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        expect(await good(land(ctx, id, FIRST))).toEqual({ dive: 1, item: "app-constants", section: "risk", sectionHeading: "What it costs", topic: "The new value of b", landed: "new", warnings: [] });
        const landed = await diveOf(ctx, id);
        const landedAt = landed.state === "landed" ? landed.landedAt : "";
        expect(landed).toEqual({
          n: 1,
          section: "risk",
          parent: null,
          quote: RISK,
          diff: null,
          againOf: null,
          link: linkOf(FIRST),
          createdAt: landed.createdAt,
          state: "landed",
          topic: "The new value of b",
          answer: "b is 20 because the form shows twenty rows. Nothing else reads it.",
          detail: null,
          snippets: [{ file: "src/app.ts", caption: "Where b is set", code: "export const b = 20;" }],
          stale: false,
          landedAt,
        });
        expect(landedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        // The questions and answers are not kept, and the snippet's file was read once.
        expect(rows(ctx, "SELECT count(*) AS n FROM dive_turn")).toEqual([{ n: 0 }]);
        expect(reader.shown).toHaveLength(1);

        vi.setSystemTime(Date.now() + 60_000);
        expect(await good(land(ctx, id, FIRST))).toEqual({ dive: 1, item: "app-constants", section: "risk", sectionHeading: "What it costs", topic: "The new value of b", landed: "unchanged", warnings: [] });
        expect(await diveOf(ctx, id)).toEqual(landed);

        // New words replace the old ones. A warning never blocks.
        expect(await good(land(ctx, id, FIRST, long))).toEqual({
          dive: 1,
          item: "app-constants",
          section: "risk",
          sectionHeading: "What it costs",
          topic: "The new value of b",
          landed: "replaced",
          warnings: [{ code: "over_limit", severity: "warning", message: "the answer is 3 sentences; a dive's answer is at most 2", file: "dive.json", pointer: "/answer" }],
        });
        const replaced = await diveOf(ctx, id);
        expect(replaced.state === "landed" && [replaced.answer, replaced.landedAt > landedAt]).toEqual(["b is 20. The form shows twenty rows. Nothing else reads it.", true]);
      } finally {
        vi.useRealTimers();
      }

      // A landed dive asks nothing more and takes no more of the user's words, and no poll asks about it.
      expect(await bad(ask(ctx, id, FIRST))).toEqual({ status: 409, code: "invalid_action", message: "This dive has landed. Settle this T3 thread and stop." });
      expect(await refused(ctx, id, { kind: "answer_dive", dive: 1, key: "k2", text: "And c?", replyTo: null })).toEqual({ status: 409, code: "invalid_action", message: "This dive landed before your words were sent." });
      const context = await contextOf(ctx, id, FIRST);
      expect([context.dive?.state, context.dive?.topic, context.next]).toEqual(["landed", "The new value of b", []]);
      ctx.bridge.asked.length = 0;
      await poll(ctx);
      expect([ctx.bridge.asked, await markOf(ctx, id)]).toEqual([[], null]);
    });

    it("lands while the user's words are on their way, and sends none that waited behind them", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "One", "k1");
      await say(ctx, id, "Two", "k2");
      await holds(ctx, 1);
      expect(await good(land(ctx, id, FIRST))).toMatchObject({ landed: "new" });
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      await ctx.server.service.idle();
      // The send already out reached the thread. The landing ended the conversation, so nothing followed it.
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: reply(id, 1, "words", "One") }]);
      expect([await phaseOf(ctx, id), rows(ctx, "SELECT count(*) AS n FROM dive_turn")]).toEqual([{ kind: "landed" }, [{ n: 0 }]]);
    });

    it("lands though a turn of the user's never reached T3, and the turn goes with the rest", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      ctx.bridge.sendMode = "fail";
      await say(ctx, id, "And c?", "k1");
      await ctx.server.service.idle();
      expect((await phaseOf(ctx, id)).kind).toBe("unsent");
      expect(await good(land(ctx, id, FIRST))).toMatchObject({ landed: "new" });
      expect([await phaseOf(ctx, id), rows(ctx, "SELECT count(*) AS n FROM dive_turn")]).toEqual([{ kind: "landed" }, [{ n: 0 }]]);
    });

    it("checks each snippet against the tip as it lands, and refuses one the tip doesn't have as written", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await reviewed(ctx);
      await started(ctx, id);
      const tip = () => ctx.repo.sha("feature").slice(0, 8);
      const notNextToEachOther = `these lines are not next to each other in src/app.ts at the tip (${tip()}). Copy whole lines from the file as it is, with no ellipsis.`;

      expect(
        await landingIssues(
          land(ctx, id, FIRST, {
            ...DIVE,
            snippets: [snippet("src/missing.ts", "export const b = 20;"), snippet("src/app.ts", "export const b = 2;"), snippet("src/app.ts", "export const a = 1;\nexport const c = 3;"), snippet("src/app.ts", "export const a = 1;\n…\nexport const c = 3;")],
          }),
        ),
      ).toEqual([
        422,
        "validation_failed",
        [
          ["invalid_dive", "dive.json", "/snippets/0/file", `src/missing.ts is not a file at the tip (${tip()})`],
          ["invalid_dive", "dive.json", "/snippets/1/code", notNextToEachOther],
          ["invalid_dive", "dive.json", "/snippets/2/code", notNextToEachOther],
          ["invalid_dive", "dive.json", "/snippets/3/code", notNextToEachOther],
        ],
      ]);
      // The file's own faults come back before git is read.
      const asked = reader.asked;
      expect(await landingIssues(land(ctx, id, FIRST, { topic: "The new value of b" }))).toEqual([422, "validation_failed", [["invalid_dive", "dive.json", "/answer", 'missing "answer"']]]);
      expect(await landingIssues(agent<DiveResult>(ctx, "POST", `/v1/agent/reviews/${id}/dive`, { thread: FIRST, text: "{ topic" }))).toEqual([422, "validation_failed", [["invalid_json", "dive.json", null, expect.stringMatching(/^not valid JSON/)]]]);
      expect(reader.asked).toBe(asked);
      // With git unable to answer, nothing lands.
      reader.failNext("git is busy");
      expect(await bad(land(ctx, id, FIRST))).toEqual({ status: 409, code: "git_unavailable", message: "git can't read the tip now, so the dive can't be checked. Run this again." });
      expect((await phaseOf(ctx, id)).kind).toBe("working");

      // The tip moves mid-dive. The landing checks against the tip as it is then.
      ctx.repo.write("src/deep.ts", "export function deep(n: number): number {\n  if (n > 2) {\n    const half = n / 2;\n    return deep(half);\n  }\n  return n;\n}\n");
      writeFileSync(join(ctx.repo.root, "docs", "shot.png"), png(4, 4, [200, 30, 30]));
      ctx.repo.commit("deeper");
      expect(await landingIssues(land(ctx, id, FIRST, { ...DIVE, snippets: [snippet("docs/shot.png", "PNG")] }))).toEqual([
        422,
        "validation_failed",
        [["invalid_dive", "dive.json", "/snippets/0/file", `docs/shot.png can't be read as text at the tip (${tip()}), so its code can't be checked. Leave this snippet out.`]],
      ]);
      // Lines copied with the indentation they share taken off are the file's lines.
      const landed = await good(land(ctx, id, FIRST, { ...DIVE, snippets: [snippet("src/deep.ts", "const half = n / 2;\nreturn deep(half);")] }));
      expect([landed.landed, landed.warnings]).toEqual(["new", []]);
      expect(rows(ctx, "SELECT landed_files_json FROM dive")).toEqual([{ landed_files_json: '["src/app.ts","src/added.ts","src/deep.ts"]' }]);
    });

    it("reads a landed dive as written before the code changed once a file it was written against changes at the tip", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await reviewed(ctx);
      await started(ctx, id);
      await started(ctx, id);
      // The first is written against the item's files alone. The second quotes a file outside the item's list.
      await good(land(ctx, id, FIRST, { ...DIVE, snippets: [] }));
      await good(land(ctx, id, SECOND, { ...DIVE, topic: "The helper's lines", snippets: [snippet("src/new-name.ts", "// one\n// two")] }));
      const stale = async () => {
        await refresh(ctx, id);
        return (await divesOf(ctx, id)).map((d) => d.state === "landed" && d.stale);
      };
      expect(await stale()).toEqual([false, false]);
      const stored = rows(ctx, "SELECT * FROM dive ORDER BY n");
      expect(stored.map((d) => d.landed_files_json)).toEqual(['["src/app.ts","src/added.ts"]', '["src/app.ts","src/added.ts","src/new-name.ts"]']);

      // A commit to a file in neither list.
      ctx.repo.write("docs/notes.md", "# Notes\n\nMore of them.\n");
      ctx.repo.commit("notes");
      expect(await stale()).toEqual([false, false]);
      // A rewrite of the item that changes its list of files touches no dive.
      await good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread: null,
          files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS, files: ["docs/notes.md"] }) },
        }),
      );
      expect(await stale()).toEqual([false, false]);
      expect(rows(ctx, "SELECT * FROM dive ORDER BY n")).toEqual(stored);
      // A commit to the snippet's file, which the item never listed.
      ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n");
      ctx.repo.commit("helped");
      expect(await stale()).toEqual([false, true]);
      // A commit to a file the item listed when the dives landed.
      ctx.repo.write("src/added.ts", "export const added = false;\n");
      ctx.repo.commit("flipped");
      expect(await stale()).toEqual([true, true]);
      // No read of the item read a file's text. The one snippet was checked once, as it landed.
      expect(reader.shown).toHaveLength(1);
      // A settled review is not read through git, so nothing in it reads stale.
      await act(ctx, id, { kind: "settle", settled: true });
      expect((await divesOf(ctx, id)).map((d) => d.state === "landed" && d.stale)).toEqual([false, false]);
    });

    it("hides a binned dive with the dive nested in it, brings both back on Undo, and drops the nested one once Undo has passed", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      expect((await itemView(ctx, id, "app-constants")).lastDive).toBe(null);
      await started(ctx, id);
      await good(land(ctx, id, FIRST));
      expect(await good(startDive(ctx, id, { kind: "dive", parent: 1 as never, quote: "twenty rows" }))).toEqual({ dive: 2 });
      await ctx.server.service.idle();
      expect(ctx.bridge.started[1]?.message).toBe(firstMessage(ctx, id, 2, "twenty rows", 'The user selected this inside the dive "The new value of b", under "What it costs", and wants to dive deeper:'));
      ctx.bridge.finish(SECOND);
      await good(ask(ctx, id, SECOND));
      const shown = async () => (await divesOf(ctx, id)).map((d) => [d.n, d.parent, d.section, d.state === "open" ? d.phase.kind : d.state]);
      expect([await shown(), await markOf(ctx, id)]).toEqual([
        [
          [1, null, "risk", "landed"],
          [2, 1, "risk", "asked"],
        ],
        "asking",
      ]);
      // The nested dive waits on the user for a minute, so no poll asks about it any more.
      await polls(ctx, 20);

      // A dive in progress is discarded, not binned.
      expect(await refused(ctx, id, { kind: "remove_dive", dive: 2 })).toEqual({ status: 409, code: "invalid_action", message: "Discard it instead." });
      expect(await refused(ctx, id, { kind: "restore_dive", dive: 2 })).toEqual({ status: 409, code: "invalid_action", message: "Discard it instead." });

      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        await act(ctx, id, { kind: "remove_dive", dive: 1 as never });
        expect([await shown(), await markOf(ctx, id), ctx.bridge.sent]).toEqual([[], null, []]);
        // The page still names the last dive, so the window can tell one hidden here from one still starting.
        expect((await itemView(ctx, id, "app-constants")).lastDive).toBe(2);
        // Nothing can be nested in a dive that is off the page, or asked of it again.
        expect(await bad(startDive(ctx, id, { kind: "dive", parent: 1 as never, quote: "twenty rows" }))).toMatchObject({ status: 409, code: "invalid_action" });
        expect(await bad(startDive(ctx, id, { kind: "again", dive: 1 as never }))).toMatchObject({ status: 409, code: "invalid_action" });
        await act(ctx, id, { kind: "restore_dive", dive: 1 as never });
        expect(await shown()).toEqual([
          [1, null, "risk", "landed"],
          [2, 1, "risk", "asked"],
        ]);

        // Binned again. Within the time Undo is offered, a poll drops nothing.
        await act(ctx, id, { kind: "remove_dive", dive: 1 as never });
        vi.setSystemTime(Date.now() + 9_000);
        ctx.bridge.asked.length = 0;
        await poll(ctx);
        await ctx.server.service.idle();
        expect([ctx.bridge.sent, ctx.bridge.asked]).toEqual([[], []]);
        // After it, the next poll drops the nested dive and tells its thread, though it asks T3 about no dive.
        vi.setSystemTime(Date.now() + 2_000);
        await poll(ctx);
        await ctx.server.service.idle();
        expect([ctx.bridge.sent, ctx.bridge.asked]).toEqual([[{ thread: SECOND, message: droppedMessage(id, 2) }], []]);
        expect(await bad(ask(ctx, id, SECOND))).toEqual(DROPPED_TO_DIVE);
        // Undo now brings back the landed dive alone.
        await act(ctx, id, { kind: "restore_dive", dive: 1 as never });
        expect(await shown()).toEqual([[1, null, "risk", "landed"]]);
        // Binning twice, and restoring twice, change nothing.
        await act(ctx, id, { kind: "restore_dive", dive: 1 as never });
        await poll(ctx);
        await ctx.server.service.idle();
        expect(ctx.bridge.sent).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("puts no binned dive back once its item was removed, so a later item of the same id starts with none", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(land(ctx, id, FIRST));
      await act(ctx, id, { kind: "remove_dive", dive: 1 as never });
      expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["app-constants"] }))).toEqual({ removed: ["app-constants"] });
      // Undo arrives after the item went. It answers, and the dive stays binned.
      await act(ctx, id, { kind: "restore_dive", dive: 1 as never });
      expect(rows(ctx, "SELECT n, removed_at IS NOT NULL AS removed, item_gone_at IS NOT NULL AS gone FROM dive")).toEqual([{ n: 1, removed: 1, gone: 1 }]);
      await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) } }));
      expect([await divesOf(ctx, id), await markOf(ctx, id)]).toEqual([[], null]);
      // Undo that arrives after the same id was written again changes nothing either, and the old thread can't land on the new item.
      await act(ctx, id, { kind: "restore_dive", dive: 1 as never });
      expect(await divesOf(ctx, id)).toEqual([]);
      expect(await bad(land(ctx, id, FIRST, { ...DIVE, answer: "b is 20 for the form alone." }))).toEqual({
        status: 409,
        code: "invalid_action",
        message: "This dive's item was removed from the review, so there is nothing to write. Say so in your reply.",
      });
      expect(rows(ctx, "SELECT n, removed_at IS NOT NULL AS removed, item_gone_at IS NOT NULL AS gone FROM dive")).toEqual([{ n: 1, removed: 1, gone: 1 }]);
    });

    it("asks a landed dive again as a new dive beside it, once for two clicks", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(land(ctx, id, FIRST));
      expect(await good(startDive(ctx, id, { kind: "again", dive: 1 as never }))).toEqual({ dive: 2 });
      // A second click while the first is in progress starts nothing.
      expect(await good(startDive(ctx, id, { kind: "again", dive: 1 as never }))).toEqual({ dive: 2 });
      await ctx.server.service.idle();
      expect(ctx.bridge.started.map((s) => s.title)).toEqual(["DEEP_DIVE_Core - app-constants", "DEEP_DIVE_Core - app-constants 2"]);
      expect(ctx.bridge.started[1]?.message).toBe(firstMessage(ctx, id, 2, RISK, 'The user asked this before as dive 1, "The new value of b". The code has changed since. Answer it again for the code as it is now:'));
      expect((await divesOf(ctx, id)).map((d) => [d.n, d.state, d.section, d.parent, d.quote, d.againOf])).toEqual([
        [1, "landed", "risk", null, RISK, null],
        [2, "open", "risk", null, RISK, 1],
      ]);
      expect((await contextOf(ctx, id, SECOND)).dive?.previous).toEqual({ n: 1, topic: "The new value of b", answer: "b is 20 because the form shows twenty rows. Nothing else reads it." });

      // The old dive is still there once the new one lands, and Ask again then starts another.
      await good(land(ctx, id, SECOND, { ...DIVE, answer: "b is 20 for the form alone." }));
      expect((await divesOf(ctx, id)).map((d) => [d.n, d.state])).toEqual([
        [1, "landed"],
        [2, "landed"],
      ]);
      expect(await good(startDive(ctx, id, { kind: "again", dive: 1 as never }))).toEqual({ dive: 3 });
      await ctx.server.service.idle();
      // A dive that hasn't landed can't be asked again.
      expect(await bad(startDive(ctx, id, { kind: "again", dive: 3 as never }))).toEqual({ status: 409, code: "invalid_action", message: "Dive 3 is not a landed dive on the page, so it can't be asked again." });
    });

    it("reads what an app that closed mid-dive left behind, and sends nothing a second time by itself", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      // Dive 1 has words on their way. Dive 2 is mid-run. Dive 3's start is still out.
      await started(ctx, id);
      await started(ctx, id);
      ctx.bridge.run(SECOND);
      ctx.bridge.sendMode = "hang";
      await say(ctx, id, "Hello", "k1", null, 1);
      await holds(ctx, 1);
      ctx.bridge.startMode = "hang";
      await good(startDive(ctx, id));
      await holds(ctx, 2);

      const again = await restarted(ctx);
      const sendNote = "Review Assistant closed while sending this. The message may have arrived. Check Activity before retrying.";
      expect((await divesOf(again, id)).map((d) => (d.state === "open" ? d.phase : null))).toEqual([
        { kind: "unsent", error: sendNote },
        { kind: "working", step: "unread" },
        { kind: "start_failed", error: "Review Assistant closed before it could confirm the session started. Check Activity before retrying." },
      ]);
      expect(await turnsOf(again, id, 1)).toEqual([{ kind: "words", seq: 1, text: "Hello", replyTo: null, delivery: { state: "failed", error: sendNote } }]);

      // T3 did take both. The app that asked is gone, and the one running now sends neither again.
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.startMode = "deliver";
      ctx.bridge.release();
      await again.server.service.idle();
      await poll(again);
      expect([ctx.bridge.sent, ctx.bridge.started.length]).toEqual([[{ thread: FIRST, message: reply(id, 1, "words", "Hello") }], 3]);
      expect((await divesOf(again, id)).map((d) => (d.state === "open" ? d.phase.kind : null))).toEqual(["unsent", "working", "start_failed"]);
      expect(await phaseOf(again, id, 2)).toEqual({ kind: "working", step: "running" });
      // The user looked in T3 and retries both.
      await retry(again, id, "r1", 1);
      await retry(again, id, "r2", 3);
      await again.server.service.idle();
      expect([ctx.bridge.sent.length, ctx.bridge.started.length]).toEqual([2, 4]);
      expect((await divesOf(again, id)).map((d) => (d.state === "open" ? d.phase.kind : null))).toEqual(["working", "working", "working"]);
    });

    it("asks T3 again, when the app next starts, for the page of a dive it has none for", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      // No reading of the thread answers, so the dive never learns where its page is.
      ctx.bridge.statusHangs = true;
      await good(startDive(ctx, id));
      await holds(ctx, 1);
      expect((await diveOf(ctx, id)).link).toBeNull();
      const again = await restarted(ctx);
      await again.server.service.idle();
      expect([ctx.bridge.linked, (await diveOf(again, id)).link]).toEqual([[FIRST], linkOf(FIRST)]);
      ctx.bridge.statusHangs = false;
      ctx.bridge.release();
    });

    it("tells a dive's thread the item, the section, the selection and every dive it is nested in", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      const INNER = { topic: "Twenty rows", answer: "The form shows twenty rows at once.", detail: "It reads `b` once.", snippets: [] };
      await started(ctx, id);
      await good(land(ctx, id, FIRST));
      await started(ctx, id, { kind: "dive", parent: 1 as never, quote: "twenty rows" });
      await good(land(ctx, id, SECOND, INNER));
      await started(ctx, id, { kind: "dive", parent: 2 as never, quote: "at once" });
      await good(ask(ctx, id, THIRD));

      const context = await contextOf(ctx, id, THIRD);
      expect(context.thread).toBeNull();
      expect(context.item).toMatchObject({ id: "app-constants", title: "Constants grow a fourth", chapter: 1 });
      expect(context.tipCheckout?.toLowerCase()).toBe(ctx.repo.root.toLowerCase());
      expect(context.dive).toEqual({
        n: 3,
        state: "open",
        item: "app-constants",
        section: "risk",
        sectionHeading: "What it costs",
        // What it costs shows every cost, so those are the section's words.
        sectionText: COSTS,
        quote: "at once",
        diff: null,
        chain: [
          { n: 1, quote: RISK, content: DIVE },
          { n: 2, quote: "twenty rows", content: INNER },
        ],
        previous: null,
        question: ASKED,
        heard: false,
        topic: null,
        readIn: { kind: "checkout", path: context.tipCheckout },
      });
      // The file's name holds the review and the dive, so no two dives in progress share one.
      expect(context.next).toEqual([`review ask ${id} "<question>" --option "<a>" --option "<b>"`, `review dive ${id} --from <temp folder>/dive-${id}-3.json`]);
      // The third dive's first message names the dive it is nested in.
      expect(ctx.bridge.started[2]?.message.split("\n")[1]).toBe('The user selected this inside the dive "Twenty rows", under "What it costs", and wants to dive deeper:');

      // Once the user has sent anything after it, no question waits, and the dive has heard from them.
      await say(ctx, id, "The fourth constant", "k1", 1, 3);
      expect((await contextOf(ctx, id, THIRD)).dive).toMatchObject({ question: null, heard: true });
      // A thread of the review that is no dive sees none, and a thread the review doesn't know sees neither.
      await oldThread(ctx, id, { scope: { kind: "item", item: "app-constants" as never }, message: "Why 20?", mode: "tip" });
      await ctx.server.service.idle();
      const item = await contextOf(ctx, id, T(4));
      expect([item.thread?.n, item.dive, item.next]).toEqual([1, null, [`review pull ${id} --item app-constants`, `review commit ${id} --note "<what changed>"`]]);
      const stranger = await contextOf(ctx, id, T(9));
      expect([stranger.thread, stranger.dive, stranger.item]).toEqual([null, null, null]);
    });

    it("refuses a dive's thread a commit and a remove, and each agent call that names no dive", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      const NO_ITEM = { status: 409, code: "invalid_action", message: "A dive's thread answers a question. It writes no item." };
      const files = { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/rename-helper/item.json": itemJson({ ...RENAME, summary: "The helper moved to a clearer name." }) };
      expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: FIRST, files }))).toEqual(NO_ITEM);
      expect(await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: FIRST, items: ["rename-helper"] }))).toEqual(NO_ITEM);
      expect((await itemView(ctx, id, "rename-helper")).content.summary).toBe("What changed.");
      // A validate writes nothing, so it still answers.
      expect((await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/validate`, { thread: FIRST, files }))).changed).toEqual(["rename-helper"]);

      const outside = (command: string) => ({ status: 400, code: "usage", message: `${command} runs inside a dive's T3 thread. $T3CODE_THREAD_ID is not set, so pass --thread <id>` });
      expect(await bad(ask(ctx, id, null))).toEqual(outside("review ask"));
      expect(await bad(land(ctx, id, null))).toEqual(outside("review dive"));
      const stranger = { status: 404, code: "not_found", message: `this thread is no dive of review ${id}` };
      expect(await bad(ask(ctx, id, T(9)))).toEqual(stranger);
      expect(await bad(land(ctx, id, T(9)))).toEqual(stranger);
      expect(await bad(ask(ctx, "r_missing1" as ReviewId, FIRST))).toEqual({ status: 404, code: "not_found", message: "there is no review r_missing1" });
      expect(await bad(land(ctx, "r_missing1" as ReviewId, FIRST))).toEqual({ status: 404, code: "not_found", message: "there is no review r_missing1" });

      const question = { status: 400, code: "usage", message: "a question is 1 to 300 characters" };
      const options = { status: 400, code: "usage", message: "a question takes 0 to 4 options, each 1 to 80 characters, and no two alike" };
      expect(await bad(ask(ctx, id, FIRST, { question: "  ", options: [] }))).toEqual(question);
      expect(await bad(ask(ctx, id, FIRST, { question: "x".repeat(301), options: [] }))).toEqual(question);
      expect(await bad(ask(ctx, id, FIRST, { question: "Which?", options: ["a", "b", "c", "d", "e"] }))).toEqual(options);
      expect(await bad(ask(ctx, id, FIRST, { question: "Which?", options: ["a", " a "] }))).toEqual(options);
      expect(await bad(ask(ctx, id, FIRST, { question: "Which?", options: ["a", " "] }))).toEqual(options);
      expect(await bad(ask(ctx, id, FIRST, { question: "Which?", options: ["x".repeat(81)] }))).toEqual(options);
      expect(await turnsOf(ctx, id)).toEqual([]);
      // At each limit it is taken.
      expect(await good(ask(ctx, id, FIRST, { question: "x".repeat(300), options: ["a", "b", "c", "x".repeat(80)] }))).toEqual({ dive: 1, question: 1, repeated: false });
    });

    it("answers a dive's thread when its item was removed, with nothing to write, and takes no landing from it", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      await started(ctx, id);
      await good(land(ctx, id, FIRST));
      await started(ctx, id);
      await good(ask(ctx, id, SECOND));
      expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["app-constants"] }))).toEqual({ removed: ["app-constants"] });
      await ctx.server.service.idle();
      // The dive in progress is dropped and its thread told. The landed one goes with its item, which is not the user's bin.
      expect(ctx.bridge.sent).toEqual([{ thread: SECOND, message: droppedMessage(id, 2) }]);
      expect(rows(ctx, "SELECT n, dropped_at IS NOT NULL AS dropped, removed_at IS NOT NULL AS removed, item_gone_at IS NOT NULL AS gone FROM dive ORDER BY n")).toEqual([
        { n: 1, dropped: 0, removed: 0, gone: 1 },
        { n: 2, dropped: 1, removed: 0, gone: 0 },
      ]);
      const gone = { status: 409, code: "invalid_action", message: "This dive's item was removed from the review, so there is nothing to write. Say so in your reply." };
      expect(await bad(land(ctx, id, FIRST, { ...DIVE, answer: "b is 20 for the form alone." }))).toEqual(gone);
      expect(await bad(land(ctx, id, SECOND))).toEqual(gone);
      const context = await contextOf(ctx, id, FIRST);
      expect([context.item, context.next, context.dive?.state, context.dive?.sectionHeading, context.dive?.sectionText, context.dive?.quote]).toEqual([null, [], "landed", "What it costs", [], RISK]);
      expect((await contextOf(ctx, id, SECOND)).dive).toMatchObject({ n: 2, state: "dropped", sectionText: [] });

      // A new item of the same id starts with no dive.
      await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) } }));
      expect([await divesOf(ctx, id), await markOf(ctx, id)]).toEqual([[], null]);
    });
  });

  describe("a settled review's dives", () => {
    const REFUSED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };
    const settle = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "settle", settled: true });
    const bringBack = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "settle", settled: false });

    it("drops every dive in progress when the user settles, tells each one's thread that, and restores none when they bring the review back", async () => {
      const ctx = await setup();
      const id = await reviewed(ctx);
      // A thread of the review, a landed dive, a dive that asks, and a dive whose start is still out.
      await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Look at the whole of it.", mode: "tip" });
      await ctx.server.service.idle();
      await started(ctx, id);
      await good(land(ctx, id, T(2)));
      await started(ctx, id);
      await good(ask(ctx, id, T(3)));
      ctx.bridge.startMode = "hang";
      await good(startDive(ctx, id));
      await holds(ctx, 1);

      await settle(ctx, id);
      ctx.bridge.release();
      await ctx.server.service.idle();
      // The review's thread is told the review is settled. A dive's thread is told its dive was dropped, and no more.
      expect([...ctx.bridge.sent].sort((a, b) => a.thread.localeCompare(b.thread))).toEqual([
        { thread: T(1), message: `[review] review ${id} · thread 1 · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.` },
        { thread: T(3), message: droppedMessage(id, 2) },
        { thread: T(4), message: droppedMessage(id, 3) },
      ]);
      expect((await divesOf(ctx, id)).map((d) => [d.n, d.state])).toEqual([[1, "landed"]]);
      expect(rows(ctx, "SELECT n, dropped_at IS NOT NULL AS dropped FROM dive ORDER BY n")).toEqual([
        { n: 1, dropped: 0 },
        { n: 2, dropped: 1 },
        { n: 3, dropped: 1 },
      ]);

      // Every dive action is refused, and so is a new dive.
      for (const action of [
        { kind: "answer_dive", dive: 1, key: "k1", text: "Hello", replyTo: null },
        { kind: "retry_dive", dive: 1, key: "r1" },
        { kind: "drop_dive", dive: 1 },
        { kind: "remove_dive", dive: 1 },
        { kind: "restore_dive", dive: 1 },
      ]) {
        expect(await refused(ctx, id, action), action.kind).toEqual(REFUSED);
      }
      expect(await bad(startDive(ctx, id))).toEqual(REFUSED);
      expect(await bad(startDive(ctx, id, { kind: "again", dive: 1 as never }))).toEqual(REFUSED);

      await bringBack(ctx, id);
      ctx.bridge.asked.length = 0;
      await poll(ctx);
      expect([(await divesOf(ctx, id)).map((d) => [d.n, d.state]), ctx.bridge.asked]).toEqual([[[1, "landed"]], []]);
    });

    it("takes nothing from a dive's agent, whatever state its dive is in, and reads no git to say so", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await reviewed(ctx);
      await started(ctx, id);
      const long = { ...DIVE, answer: "b is 20. The form shows twenty rows. Nothing else reads it." };
      expect((await good(land(ctx, id, FIRST, long))).warnings.map((w) => w.code)).toEqual(["over_limit"]);
      await started(ctx, id);
      const landed = await diveOf(ctx, id);
      await settle(ctx, id);
      await ctx.server.service.idle();

      const asked = reader.asked;
      // The corrected file, from the landed dive's own thread.
      expect(await bad(land(ctx, id, FIRST))).toEqual(SETTLED_TO_DIVE);
      expect(await bad(ask(ctx, id, FIRST))).toEqual(SETTLED_TO_DIVE);
      // And from the thread of a dive the settle dropped.
      expect(await bad(land(ctx, id, SECOND))).toEqual(SETTLED_TO_DIVE);
      expect(await bad(ask(ctx, id, SECOND))).toEqual(SETTLED_TO_DIVE);
      expect(reader.asked).toBe(asked);
      expect(await diveOf(ctx, id)).toEqual(landed);

      // Its context is a known thread's: nothing to run, and git is not read for where to read.
      const context = await contextOf(ctx, id, FIRST);
      expect([context.git, context.next, context.dive?.state, context.dive?.topic, context.dive?.readIn]).toEqual([{ kind: "unavailable", reason: "settled" }, [], "landed", "The new value of b", { kind: "unknown", reason: "settled" }]);
      expect((await contextOf(ctx, id, SECOND)).dive).toMatchObject({ n: 2, state: "dropped", readIn: { kind: "unknown", reason: "settled" } });
      expect(reader.asked).toBe(asked);

      // Brought back, the landed dive's thread may land again. The dropped one stays dropped.
      await bringBack(ctx, id);
      expect(await good(land(ctx, id, FIRST))).toMatchObject({ landed: "replaced", warnings: [] });
      expect(await bad(land(ctx, id, SECOND))).toEqual(DROPPED_TO_DIVE);
      const replaced = await diveOf(ctx, id);
      expect(replaced.state === "landed" && replaced.answer).toBe("b is 20 because the form shows twenty rows. Nothing else reads it.");
    });

    it("refuses a landing that was waiting on git when the user settled the review, and drops the dive", async () => {
      const slow = new TestGit();
      const ctx = await setup(slow);
      const id = await reviewed(ctx);
      await started(ctx, id);
      const held = slow.holdNext();
      const landing = land(ctx, id, FIRST);
      await held.asked;
      await settle(ctx, id);
      held.letGo();
      expect(await bad(landing)).toEqual(SETTLED_TO_DIVE);
      await ctx.server.service.idle();
      expect([await divesOf(ctx, id), rows(ctx, "SELECT landed_at, dropped_at IS NOT NULL AS dropped FROM dive")]).toEqual([[], [{ landed_at: null, dropped: 1 }]]);
      expect(ctx.bridge.sent).toEqual([{ thread: FIRST, message: droppedMessage(id, 1) }]);
    });

    it("refuses a landing that was waiting on git when the user discarded the dive", async () => {
      const slow = new TestGit();
      const ctx = await setup(slow);
      const id = await reviewed(ctx);
      await started(ctx, id);
      const held = slow.holdNext();
      const landing = land(ctx, id, FIRST);
      await held.asked;
      // The answer to the Discard reads the review, which waits on the same reading of git. The drop itself does not.
      const dropping = drop(ctx, id);
      await vi.waitFor(() => expect(rows(ctx, "SELECT dropped_at IS NOT NULL AS dropped FROM dive")).toEqual([{ dropped: 1 }]));
      held.letGo();
      await dropping;
      expect(await bad(landing)).toEqual(DROPPED_TO_DIVE);
      expect(rows(ctx, "SELECT landed_at FROM dive")).toEqual([{ landed_at: null }]);
    });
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

  it("stores a comment and a dive on a section the agent added under page: and its key, and refuses a key the agent could not have written", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const change: ChainAnchor = { kind: "section", item: ITEM, section: "page:change", quote: "A banner." };
    expect(await good(startChain(ctx, id, change, "Show the banner's words."))).toEqual({ chain: 1 });
    expect(await good(ui<{ dive: number }>(ctx, "POST", `/v1/ui/reviews/${id}/dives`, change))).toEqual({ dive: 1 });
    await ctx.server.service.idle();
    expect([rows(ctx, "SELECT section FROM chain"), rows(ctx, "SELECT section FROM dive")]).toEqual([[{ section: "page:change" }], [{ section: "page:change" }]]);
    expect((await chainsOf(ctx, id)).map(([n, about]) => [n, about])).toEqual([[1, change]]);
    for (const section of ["page:Bad Key", "page:", "page:change:2"]) {
      const about = { ...change, section };
      expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about, text: "Why?" })), section).toMatchObject({ status: 400, code: "usage" });
      expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/dives`, about)), section).toMatchObject({ status: 400, code: "usage" });
    }
    expect([rows(ctx, "SELECT n FROM chain"), rows(ctx, "SELECT n FROM dive")]).toEqual([[{ n: 1 }], [{ n: 1 }]]);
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
    await act(ctx, id, { kind: "approve", item: ITEM });
    expect(await reviewedOf()).toEqual([
      [
        [ITEM, true],
        ["rename-helper", false],
      ],
      { total: 2, approved: 1, stale: 0, inThread: 0, commented: 0, none: 1 },
    ]);

    // A removed item's chains stay on the list, marked, and comment on no later item of the same id.
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect(await listedOf()).toEqual([
      [1, "section", ITEM, "open", false, ["Say what b must fit."]],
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
  const AUTHOR = "5a000000-0000-4000-8000-0000000000aa" as ThreadId;
  /** The first thread the fake T3 starts. */
  const STARTED = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const SETTLED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };
  const CLOSED_MID_SEND = "Review Assistant closed while sending this. The message may have arrived. Check Activity before retrying.";
  const T3_ERROR = "t3 did not answer within 15 s";

  /** `seeded` with the author attached, which T3 has, idle. */
  async function authored(ctx: Ctx): Promise<ReviewId> {
    ctx.bridge.statuses.set(AUTHOR, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
    return seeded(ctx, AUTHOR);
  }
  const startChain = (ctx: Ctx, id: ReviewId, about: ChainAnchor, text: string) => good(ui<{ chain: number }>(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about, text }));
  /** Two chains in the open round: one on the first item with two requests, and one about the whole review. */
  async function twoChains(ctx: Ctx, id: ReviewId): Promise<void> {
    await startChain(ctx, id, { kind: "item", item: ITEM }, "Name the reason in the banner.");
    await startChain(ctx, id, { kind: "review" }, "Order the chapters\nby risk.");
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "And say what b must fit." });
  }
  const send = async (ctx: Ctx, id: ReviewId) => {
    await act(ctx, id, { kind: "send_round" });
    await ctx.server.service.idle();
  };
  const retry = async (ctx: Ctx, id: ReviewId, round: number) => {
    await act(ctx, id, { kind: "retry_round", round: round as RoundN });
    await ctx.server.service.idle();
  };
  const roundsOf = async (ctx: Ctx, id: ReviewId) => (await view(ctx, id)).rounds;
  const statusOf = async (ctx: Ctx, id: ReviewId) => (await roundsOf(ctx, id)).underway.map((r) => [r.n, r.status]);
  const chainStates = async (ctx: Ctx, id: ReviewId) => (await itemView(ctx, id, ITEM)).chains.map((c) => [c.n, c.state, c.round]);
  const poll = (ctx: Ctx) => ctx.server.service.pollRounds();
  const polls = async (ctx: Ctx, count: number) => {
    for (let i = 0; i < count; i += 1) await poll(ctx);
  };
  /** `review reply` from a thread, the author unless another is named. */
  const replyFrom = (ctx: Ctx, id: ReviewId, chain: number, text: string, thread: ThreadId | null = AUTHOR) =>
    agent<ReplyResult>(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread, chain, text });
  const reply = (ctx: Ctx, id: ReviewId, chain: number) => good(replyFrom(ctx, id, chain, "Done in a1b2c3d."));
  /** A chain's log as the author reads it, without the times. */
  const logOf = (entries: readonly ChainEntry[]) =>
    entries.map((entry) => [entry.kind, entry.text, entry.kind === "request" ? entry.round : entry.kind === "reply" && entry.by.kind === "author" ? entry.by.thread : null]);
  const ending = (ctx: Ctx) => `\nIf \`review\` is not on your PATH, run it as \`node "${cliPath()}"\`.\nSet REVIEW_HOME=${resolve(ctx.home)} on every review command.`;
  const message = (ctx: Ctx, id: ReviewId, round: number, chains: string) =>
    `[review] review ${id} · round ${round}\nThe user asks for changes in ${chains}.\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
  const ROW_1 = { chain: 1, item: { id: ITEM, title: "Constants grow a fourth" }, words: "And say what b must fit." };
  const ROW_2 = { chain: 2, item: null, words: "Order the chapters by risk." };

  it("lists the open round, sends it to the author as one message, and reads the chains it took as working", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    expect(await roundsOf(ctx, id)).toEqual({ open: [{ ...ROW_1, state: "open", owed: false }, { ...ROW_2, state: "open", owed: false }], underway: [] });

    await send(ctx, id);
    expect(ctx.bridge.sent).toEqual([{ thread: AUTHOR, message: message(ctx, id, 1, "2 comment chains") }]);
    expect(await roundsOf(ctx, id)).toEqual({ open: [], underway: [{ n: 1, status: { kind: "working" }, chains: [{ ...ROW_1, state: "working", owed: true }, { ...ROW_2, state: "working", owed: true }] }] });
    expect(await chainStates(ctx, id)).toEqual([[1, "working", { n: 1, status: { kind: "working" } }]]);
    expect(rows(ctx, "SELECT n, author_n, sent_at IS NOT NULL AS sent, send_error FROM round")).toEqual([{ n: 1, author_n: 1, sent: 1, send_error: null }]);
    expect(rows(ctx, "SELECT chain_n, seq, kind, round_n FROM chain_entry ORDER BY chain_n, seq")).toEqual([
      { chain_n: 1, seq: 1, kind: "request", round_n: 1 },
      { chain_n: 1, seq: 2, kind: "request", round_n: 1 },
      { chain_n: 2, seq: 1, kind: "request", round_n: 1 },
    ]);
    // The author was asked at once how its run stands, and no thread started.
    expect([ctx.bridge.asked, ctx.bridge.started, rows(ctx, `SELECT author_n FROM review WHERE id = '${id}'`)]).toEqual([[AUTHOR], [], [{ author_n: 1 }]]);
  });

  it("starts an author with the round as its first message when the review has none, and asks for its link", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await twoChains(ctx, id);
    await send(ctx, id);
    expect(ctx.bridge.started.map((s) => [s.title, s.message, s.worktree])).toEqual([["Make the requested changes: Feature work", message(ctx, id, 1, "2 comment chains"), null]]);
    expect(ctx.bridge.sent).toEqual([]);
    const v = await view(ctx, id);
    expect(v.threads.map((t) => [t.n, t.scope, t.thread, t.title, t.link, t.mode, t.phase.kind])).toEqual([
      [1, { kind: "review", purpose: "rounds" }, STARTED, "Make the requested changes: Feature work", `https://app.t3.codes/threads/fake/${STARTED}`, "tip", "started"],
    ]);
    expect(v.rounds.underway.map((r) => [r.n, r.status])).toEqual([[1, { kind: "working" }]]);
    expect([rows(ctx, `SELECT author_n FROM review WHERE id = '${id}'`), rows(ctx, "SELECT n, author_n FROM round"), ctx.bridge.linked.at(-1)]).toEqual([[{ author_n: 1 }], [{ n: 1, author_n: 1 }], STARTED]);

    // The next round goes to the author the first one started.
    await act(ctx, id, { kind: "request_chain", chain: 2 as ChainN, text: "Put Docs last." });
    await send(ctx, id);
    expect([ctx.bridge.started.length, ctx.bridge.sent]).toEqual([1, [{ thread: STARTED, message: message(ctx, id, 2, "1 comment chain") }]]);
  });

  it("starts a new author when T3 no longer has the old one, and the round goes to it", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    ctx.bridge.gone(AUTHOR);
    await send(ctx, id);
    expect([ctx.bridge.sent, ctx.bridge.started.map((s) => [s.title, s.message, s.worktree])]).toEqual([[], [["Make the requested changes: Feature work", message(ctx, id, 1, "2 comment chains"), null]]]);
    expect([rows(ctx, `SELECT author_n FROM review WHERE id = '${id}'`), rows(ctx, "SELECT n, author_n, send_error FROM round")]).toEqual([[{ author_n: 2 }], [{ n: 1, author_n: 2, send_error: null }]]);
    expect((await view(ctx, id)).threads.map((t) => [t.n, t.scope, t.thread])).toEqual([
      [2, { kind: "review", purpose: "rounds" }, STARTED],
      [1, { kind: "review", purpose: "generate" }, AUTHOR],
    ]);
    expect(await statusOf(ctx, id)).toEqual([[1, { kind: "working" }]]);
  });

  it("refuses a settled review, an empty round, a tip no checkout has out, and a round not at rest, and writes no round", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    expect(await refused(ctx, id, { kind: "send_round" })).toEqual({ status: 409, code: "invalid_action", message: "The open round has no requests to send." });
    expect(await refused(ctx, id, { kind: "retry_round", round: 9 })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no round 9` });
    expect(await refused(ctx, id, { kind: "retry_round", round: 0 })).toMatchObject({ status: 400, code: "usage" });
    await twoChains(ctx, id);
    git(ctx.repo.root, "branch", "feature-2", "feature");
    await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
    expect(await refused(ctx, id, { kind: "send_round" })).toEqual({
      status: 409,
      code: "invalid_action",
      message: "No checkout has feature-2 out, so the author has nowhere to work on it. Check it out, then send the round again.",
    });
    expect(rows(ctx, "SELECT n FROM round")).toEqual([]);
    await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature" });
    await send(ctx, id);
    expect(await refused(ctx, id, { kind: "retry_round", round: 1 })).toEqual({
      status: 409,
      code: "invalid_action",
      message: "Only a round that was not sent, or that stopped, failed or was lost, can be sent again.",
    });
    expect(await refused(ctx, id, { kind: "withdraw_chain", chain: 1 })).toEqual({ status: 409, code: "invalid_action", message: "Chain 1 has no request in the open round." });

    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "One more." });
    await act(ctx, id, { kind: "settle", settled: true });
    for (const action of [{ kind: "send_round" }, { kind: "retry_round", round: 1 }, { kind: "withdraw_chain", chain: 1 }]) expect(await refused(ctx, id, action)).toEqual(SETTLED);
    expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent.filter((s) => s.message.includes("· round")).length]).toEqual([[{ n: 1 }], 1]);
  });

  it("puts a request made after a send in the next round, which goes while the first is underway", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    await send(ctx, id);
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "Also the toast." });
    expect(await roundsOf(ctx, id)).toEqual({
      open: [{ ...ROW_1, words: "Also the toast.", state: "open", owed: false }],
      underway: [{ n: 1, status: { kind: "working" }, chains: [{ ...ROW_1, state: "open", owed: true }, { ...ROW_2, state: "working", owed: true }] }],
    });

    await send(ctx, id);
    // T3 queues it behind the run the first round started.
    expect(ctx.bridge.sent).toEqual([
      { thread: AUTHOR, message: message(ctx, id, 1, "2 comment chains") },
      { thread: AUTHOR, message: message(ctx, id, 2, "1 comment chain") },
    ]);
    expect(await roundsOf(ctx, id)).toEqual({
      open: [],
      underway: [
        { n: 1, status: { kind: "working" }, chains: [{ ...ROW_1, state: "working", owed: true }, { ...ROW_2, state: "working", owed: true }] },
        { n: 2, status: { kind: "working" }, chains: [{ ...ROW_1, words: "Also the toast.", state: "working", owed: true }] },
      ],
    });
    expect(await chainStates(ctx, id)).toEqual([[1, "working", { n: 2, status: { kind: "working" } }]]);
  });

  it("takes a chain out of the open round: its requests there become comments, and the chain stays", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    await act(ctx, id, { kind: "withdraw_chain", chain: 1 as ChainN });
    expect((await roundsOf(ctx, id)).open).toEqual([{ ...ROW_2, state: "open", owed: false }]);
    expect((await itemView(ctx, id, ITEM)).chains.map((c) => [c.n, c.state, c.round, c.entries.map((e) => [e.seq, e.kind, e.text])])).toEqual([
      [
        1,
        "open",
        null,
        [
          [1, "comment", "Name the reason in the banner."],
          [2, "comment", "And say what b must fit."],
        ],
      ],
    ]);
    await send(ctx, id);
    expect(ctx.bridge.sent).toEqual([{ thread: AUTHOR, message: message(ctx, id, 1, "1 comment chain") }]);
    expect(rows(ctx, "SELECT chain_n, seq, kind, round_n FROM chain_entry ORDER BY chain_n, seq")).toEqual([
      { chain_n: 1, seq: 1, kind: "comment", round_n: null },
      { chain_n: 1, seq: 2, kind: "comment", round_n: null },
      { chain_n: 2, seq: 1, kind: "request", round_n: 1 },
    ]);
  });

  it("keeps T3's words on a round it refused, opens its chains again, and sends it on Retry", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    ctx.bridge.sendMode = "fail";
    await send(ctx, id);
    const unsent = { kind: "unsent", error: T3_ERROR };
    expect(await statusOf(ctx, id)).toEqual([[1, unsent]]);
    expect(await chainStates(ctx, id)).toEqual([[1, "open", { n: 1, status: unsent }]]);
    expect(rows(ctx, "SELECT n, author_n, sent_at, send_error FROM round")).toEqual([{ n: 1, author_n: null, sent_at: null, send_error: T3_ERROR }]);

    ctx.bridge.sendMode = "deliver";
    await retry(ctx, id, 1);
    expect([ctx.bridge.sent, await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([
      [{ thread: AUTHOR, message: message(ctx, id, 1, "2 comment chains") }],
      [[1, { kind: "working" }]],
      [[1, "working", { n: 1, status: { kind: "working" } }]],
    ]);
  });

  it("reads a round whose send threw as not sent, with a note to look in T3 first, and sends it on Retry", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    const deliver = ctx.bridge.send.bind(ctx.bridge);
    ctx.bridge.send = () => {
      throw new Error("the bridge broke");
    };
    await send(ctx, id);
    const unsent = { kind: "unsent", error: "Review Assistant couldn't finish sending this (the bridge broke). The message may have arrived. Check Activity before retrying." };
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, unsent]], [[1, "open", { n: 1, status: unsent }]]]);

    ctx.bridge.send = deliver;
    await retry(ctx, id, 1);
    expect([ctx.bridge.sent, await statusOf(ctx, id)]).toEqual([[{ thread: AUTHOR, message: message(ctx, id, 1, "2 comment chains") }], [[1, { kind: "working" }]]]);
  });

  it("reads a round the app closed while sending as not sent, with a note to look in T3 first", async () => {
    let ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    ctx.bridge.sendMode = "hang";
    await act(ctx, id, { kind: "send_round" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, { kind: "sending" }]], [[1, "working", { n: 1, status: { kind: "sending" } }]]]);

    ctx = await restarted(ctx);
    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    const unsent = { kind: "unsent", error: CLOSED_MID_SEND };
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, unsent]], [[1, "open", { n: 1, status: unsent }]]]);
  });

  it("polls the author while a round owes replies: stopped and failed rest with Retry, and an answered round leaves the list", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    await send(ctx, id);
    await polls(ctx, 2);
    expect(await statusOf(ctx, id)).toEqual([[1, { kind: "working" }]]);

    // The run ends with requests unanswered. Two idle readings in a row say so.
    ctx.bridge.finish(AUTHOR);
    await poll(ctx);
    expect(await statusOf(ctx, id)).toEqual([[1, { kind: "working" }]]);
    await poll(ctx);
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, { kind: "stopped" }]], [[1, "open", { n: 1, status: { kind: "stopped" } }]]]);
    // A round at rest is not polled.
    const asked = ctx.bridge.asked.length;
    await polls(ctx, 3);
    expect(ctx.bridge.asked.length).toBe(asked);

    await retry(ctx, id, 1);
    expect([ctx.bridge.sent.length, await statusOf(ctx, id)]).toEqual([2, [[1, { kind: "working" }]]]);
    ctx.bridge.finish(AUTHOR, true);
    await polls(ctx, 2);
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, { kind: "failed" }]], [[1, "open", { n: 1, status: { kind: "failed" } }]]]);

    // One reply answers chain 1's two requests, and the round is answered once chain 2 has one too.
    await retry(ctx, id, 1);
    await reply(ctx, id, 1);
    expect(await statusOf(ctx, id)).toEqual([[1, { kind: "working" }]]);
    await reply(ctx, id, 2);
    expect([await roundsOf(ctx, id), await chainStates(ctx, id)]).toEqual([{ open: [], underway: [] }, [[1, "waiting", { n: 1, status: { kind: "answered" } }]]]);
    const before = ctx.bridge.asked.length;
    await polls(ctx, 2);
    expect(ctx.bridge.asked.length).toBe(before);
  });

  it("reads a lost author, starts a new one on Retry, and polls no settled review", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    await send(ctx, id);
    ctx.bridge.gone(AUTHOR);
    await poll(ctx);
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, { kind: "lost" }]], [[1, "open", { n: 1, status: { kind: "lost" } }]]]);

    await retry(ctx, id, 1);
    expect([ctx.bridge.started.map((s) => s.message), rows(ctx, "SELECT n, author_n FROM round"), await statusOf(ctx, id)]).toEqual([
      [message(ctx, id, 1, "2 comment chains")],
      [{ n: 1, author_n: 2 }],
      [[1, { kind: "working" }]],
    ]);

    await act(ctx, id, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    const asked = ctx.bridge.asked.length;
    await polls(ctx, 2);
    expect(ctx.bridge.asked.length).toBe(asked);
    // Nothing reads a settled review's author, so a round that still owes replies has stopped, and its chains are open.
    expect([await statusOf(ctx, id), await chainStates(ctx, id)]).toEqual([[[1, { kind: "stopped" }]], [[1, "open", { n: 1, status: { kind: "stopped" } }]]]);
  });
  it("gives the author each chain a round sent it, the chains still owed and the items behind, then each item behind alone, and reads as before once none is", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    const quoted = { kind: "section", item: ITEM, section: "summary", quote: "What changed." } as const;
    const inDiff = { kind: "diff", item: ITEM, diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 3 } }, quote: "export const b = 20;\nexport const c = 3;" } as const;
    await startChain(ctx, id, quoted, "Say what changed.");
    await startChain(ctx, id, inDiff, "Why 20?");
    await startChain(ctx, id, { kind: "item", item: ITEM }, "Name the reason in the banner.");
    await startChain(ctx, id, { kind: "review" }, "Order the chapters by risk.");
    // A comment the user kept out of the round stays in its chain, and the author reads it there.
    await act(ctx, id, { kind: "withdraw_chain", chain: 3 as ChainN });
    await act(ctx, id, { kind: "request_chain", chain: 3 as ChainN, text: "And keep it short." });
    await send(ctx, id);
    // Chain 4 is approved after the send, so it owes no reply. A chain no round sent is not the author's to read.
    await act(ctx, id, { kind: "approve_chain", chain: 4 as ChainN });
    await startChain(ctx, id, { kind: "item", item: ITEM }, "Not sent yet.");
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 21 now");

    const context = await contextOf(ctx, id, AUTHOR);
    expect(context.rounds?.rounds).toEqual([1]);
    expect(context.rounds?.chains.map((c) => [c.n, c.about, c.itemTitle, c.reply, c.trailer, logOf(c.entries)])).toEqual([
      [1, quoted, "Constants grow a fourth", "owed", `Review-Comment: ${id}/1`, [["request", "Say what changed.", 1]]],
      [2, inDiff, "Constants grow a fourth", "owed", `Review-Comment: ${id}/2`, [["request", "Why 20?", 1]]],
      [3, { kind: "item", item: ITEM }, "Constants grow a fourth", "owed", `Review-Comment: ${id}/3`, [["comment", "Name the reason in the banner.", null], ["request", "And keep it short.", 1]]],
      [4, { kind: "review" }, null, "approved", `Review-Comment: ${id}/4`, [["request", "Order the chapters by risk.", 1]]],
    ]);
    expect(context.items.map((i) => [i.id, i.freshness])).toEqual([
      ["app-constants", "behind"],
      ["rename-helper", "current"],
    ]);
    expect(context.next).toEqual([
      `review pull ${id}`,
      `review commit ${id} --note "<what changed>"`,
      `review reply ${id} 1 -- "<what changed and why>"`,
      `review reply ${id} 2 -- "<what changed and why>"`,
      `review reply ${id} 3 -- "<what changed and why>"`,
    ]);
    expect(context.tipCheckout).toBe(ctx.repo.root);

    expect(await good(replyFrom(ctx, id, 2, "I've left 20, since the form shows twenty rows."))).toEqual({ chain: 2, warnings: [], left: { kind: "owed", chains: [1, 3] } });
    const after = await contextOf(ctx, id, AUTHOR);
    expect(after.rounds?.chains.map((c) => [c.n, c.reply])).toEqual([
      [1, "owed"],
      [2, "replied"],
      [3, "owed"],
      [4, "approved"],
    ]);
    expect(logOf(after.rounds?.chains[1]?.entries ?? [])).toEqual([
      ["request", "Why 20?", 1],
      ["reply", "I've left 20, since the form shows twenty rows.", 1],
    ]);

    await reply(ctx, id, 1);
    expect(await good(replyFrom(ctx, id, 3, "Not changed. The banner has no room."))).toEqual({ chain: 3, warnings: [], left: { kind: "behind", items: ["app-constants"] } });
    // Every chain has a reply, but an item is still behind. The thread was sent a round, so it still works on the tip.
    const done = await contextOf(ctx, id, AUTHOR);
    expect([done.rounds, done.thread?.roundsSent, done.items.map((i) => [i.id, i.freshness]), done.tipCheckout, done.next]).toEqual([
      null,
      true,
      [
        ["app-constants", "behind"],
        ["rename-helper", "current"],
      ],
      ctx.repo.root,
      [`review pull ${id} --item app-constants`, `review commit ${id} --note "<what changed>"`],
    ]);
    // No round owes anything now. The context says what review reply said: bring the item behind up to date alone.
    expect(done.todo).toEqual([
      "1 item reads behind the code.",
      `Work on ${done.review.tip}. One item at a time: pull it with review pull --item, read its files as the tip has them now, rewrite what no longer holds or leave it as it is, and commit it. A commit of one item says its words match the code.`,
    ]);
    // The author commits the item alone and unchanged, owing no round: its words match the code, and nothing is waiting.
    const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=app-constants`));
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: AUTHOR, files: pulled.files }));
    const current = await contextOf(ctx, id, AUTHOR);
    expect([current.items.map((i) => i.freshness), current.todo, current.next]).toEqual([["current", "current"], [NOTHING_WAITING], []]);
    // A thread no round was sent reads as it always has.
    await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Look at b.", mode: "worktree" });
    await ctx.server.service.idle();
    expect((await contextOf(ctx, id, STARTED)).thread).toMatchObject({ mode: "worktree", roundsSent: false });
  });

  it("takes a reply that leaves its chain waiting on the user, and reads the round answered once every chain has one", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    await send(ctx, id);

    expect(await good(replyFrom(ctx, id, 1, "I've named the limit in the banner, so b reads as a choice."))).toEqual({ chain: 1, warnings: [], left: { kind: "owed", chains: [2] } });
    expect([await roundsOf(ctx, id), await chainStates(ctx, id)]).toEqual([
      { open: [], underway: [{ n: 1, status: { kind: "working" }, chains: [{ ...ROW_1, state: "waiting", owed: false }, { ...ROW_2, state: "working", owed: true }] }] },
      [[1, "waiting", { n: 1, status: { kind: "working" } }]],
    ]);

    // A second reply to a chain adds an entry, and a style warning is printed but never stops one.
    expect(await good(replyFrom(ctx, id, 1, "Also in the toast."))).toEqual({ chain: 1, warnings: [], left: { kind: "owed", chains: [2] } });
    expect(await good(replyFrom(ctx, id, 2, "I've put the risky chapters first \u2014 Core leads now."))).toEqual({
      chain: 2,
      warnings: [{ code: "style", severity: "warning", message: "an em dash (\u2014); use a full stop or a comma", file: "reply", pointer: null }],
      left: { kind: "finished" },
    });
    expect(rows(ctx, "SELECT chain_n, seq, who, kind, text, round_n, thread_n FROM chain_entry WHERE kind = 'reply' ORDER BY chain_n, seq")).toEqual([
      { chain_n: 1, seq: 3, who: "agent", kind: "reply", text: "I've named the limit in the banner, so b reads as a choice.", round_n: null, thread_n: 1 },
      { chain_n: 1, seq: 4, who: "agent", kind: "reply", text: "Also in the toast.", round_n: null, thread_n: 1 },
      { chain_n: 2, seq: 2, who: "agent", kind: "reply", text: "I've put the risky chapters first \u2014 Core leads now.", round_n: null, thread_n: 1 },
    ]);
    expect([await roundsOf(ctx, id), await chainStates(ctx, id)]).toEqual([{ open: [], underway: [] }, [[1, "waiting", { n: 1, status: { kind: "answered" } }]]]);
  });

  it("refuses a reply from a thread that is not the author, on a chain it doesn't have or no round sent the caller, with no words or too many, and on a settled review", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    await twoChains(ctx, id);
    await send(ctx, id);
    await startChain(ctx, id, { kind: "item", item: ITEM }, "Not sent yet.");
    await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Look at b.", mode: "tip" });
    await ctx.server.service.idle();

    expect(await bad(replyFrom(ctx, id, 1, "Done.", null))).toEqual({
      status: 400,
      code: "usage",
      message: "review reply runs inside the review's author thread. $T3CODE_THREAD_ID is not set, so pass --thread <id>",
    });
    const notAuthor = { status: 404, code: "not_found", message: `this thread is not the author of review ${id}` };
    expect(await bad(replyFrom(ctx, id, 1, "Done.", STARTED))).toEqual(notAuthor);
    expect(await bad(replyFrom(ctx, id, 1, "Done.", "5a000000-0000-4000-8000-0000000000bb" as ThreadId))).toEqual(notAuthor);
    expect(await bad(replyFrom(ctx, id, 9, "Done."))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await bad(replyFrom(ctx, id, 3, "Done."))).toEqual({ status: 409, code: "invalid_action", message: "No round sent to this thread asks about chain 3, so it takes no reply from here." });
    const usage = { status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" };
    expect(await bad(replyFrom(ctx, id, 1, "  \n "))).toEqual(usage);
    expect(await bad(replyFrom(ctx, id, 1, "x".repeat(4001)))).toEqual(usage);
    expect(await good(replyFrom(ctx, id, 1, `  ${"x".repeat(4000)}\n`))).toMatchObject({ chain: 1, left: { kind: "owed", chains: [2] } });

    await act(ctx, id, { kind: "settle", settled: true });
    expect(await bad(replyFrom(ctx, id, 2, "Done."))).toEqual({ status: 409, code: "invalid_action", message: "This review is settled, so it takes no reply. Settle this T3 thread and stop." });
    expect(rows(ctx, "SELECT chain_n, length(text) AS length FROM chain_entry WHERE kind = 'reply'")).toEqual([{ chain_n: 1, length: 4000 }]);
  });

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
      expect(ctx.bridge.started).toEqual([]);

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

    it("sends a sync behind a changes round to the same author, in order, and a run that ends rests the one and ends the other", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await twoChains(ctx, id);
      await send(ctx, id);
      await sendChore(ctx, id, "send_sync");
      expect(ctx.bridge.sent).toEqual([
        { thread: AUTHOR, message: message(ctx, id, 1, "2 comment chains") },
        { thread: AUTHOR, message: syncMessage(ctx, id, 2, ONLY_LEGACY) },
      ]);
      expect([await statusOf(ctx, id), (await chores(ctx, id)).sync.round]).toEqual([[[1, { kind: "working" }]], { n: 2, status: { kind: "working" } }]);
      const context = await contextOf(ctx, id, AUTHOR);
      expect([context.rounds?.rounds, context.rounds?.sync?.rounds]).toEqual([[1], [2]]);

      // The run the changes round started ends, and T3 starts the one the sync queued behind it. Both are at work.
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect([await statusOf(ctx, id), (await chores(ctx, id)).sync.round]).toEqual([[[1, { kind: "working" }]], { n: 2, status: { kind: "working" } }]);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      // The changes round still owes replies, so it stopped. The sync waits on none, so it is over.
      expect([await statusOf(ctx, id), (await chores(ctx, id)).sync.round, rows(ctx, "SELECT n, kind, over_at IS NOT NULL AS over FROM round ORDER BY n")]).toEqual([
        [[1, { kind: "stopped" }]],
        null,
        [
          { n: 1, kind: "changes", over: 0 },
          { n: 2, kind: "sync", over: 1 },
        ],
      ]);
    });

    it("refuses a sync with nothing to sync, a tighten with nothing to tighten, and either on a review with no items, and writes no round", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await commitAll(ctx, id, null, true, { path: IN_ORDER });
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 0, uncovered: 0, round: null }, tighten: null });
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "send_tighten" })]).toEqual([NOTHING_TO_SYNC, NOTHING_TO_TIGHTEN]);
      expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent, ctx.bridge.started]).toEqual([[], [], []]);
      // A review with no items is still being written, so each changed file reads as one with no item, and the agent
      // writing it covers them. It has nothing to sync, and nothing to tighten.
      const empty = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Empty", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
      expect((await chores(ctx, empty)).sync.uncovered).toBeGreaterThan(0);
      expect([await refused(ctx, empty, { kind: "send_sync" }), await refused(ctx, empty, { kind: "send_tighten" })]).toEqual([
        { status: 409, code: "invalid_action", message: "This review has no items yet, so there is nothing to sync. The agent that writes it covers every changed file." },
        NOTHING_TO_TIGHTEN,
      ]);
      expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent, ctx.bridge.started]).toEqual([[], [], []]);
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

      await act(ctx, id, { kind: "settle", settled: true });
      await ctx.server.service.idle();
      for (const action of [{ kind: "send_sync" }, { kind: "send_tighten" }, { kind: "retry_round", round: 1 }]) expect(await refused(ctx, id, action)).toEqual(SETTLED);
      const asked = ctx.bridge.asked.length;
      await polls(ctx, 2);
      // Nothing reads a settled review's author, so neither round can be over, and both stopped. Nor does it read git, so Sync counts nothing.
      expect([await chores(ctx, id), ctx.bridge.asked.length, rows(ctx, "SELECT n, over_at FROM round ORDER BY n")]).toEqual([
        { sync: { behind: 0, uncovered: 0, round: { n: 1, status: { kind: "stopped" } } }, tighten: { n: 2, status: { kind: "stopped" } } },
        asked,
        [
          { n: 1, over_at: null },
          { n: 2, over_at: null },
        ],
      ]);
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
      await poll(ctx);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "lost" } });
      await retry(ctx, id, 1);
      expect([ctx.bridge.started.map((s) => s.message), rows(ctx, "SELECT n, author_n FROM round"), (await chores(ctx, id)).sync.round]).toEqual([
        [sent.message],
        [{ n: 1, author_n: 2 }],
        { n: 1, status: { kind: "working" } },
      ]);
      ctx.bridge.finish(STARTED);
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
        expect(rows(ctx, SEEN)).toEqual([startsRun ? { prior_known: 1, prior_run: `run:${AUTHOR}:ordinal:1`, ran: 1 } : { prior_known: 1, prior_run: null, ran: 0 }]);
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

describe("Asks", () => {
  const ITEM = "app-constants" as ItemId;
  /** The threads the fake T3 starts, in order. */
  const STARTED = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const SECOND = "f0000000-0000-4000-8000-000000000002" as ThreadId;
  const LINK = (thread: ThreadId) => `https://app.t3.codes/threads/fake/${thread}`;
  const SETTLED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };
  const NOT_AT_REST = { status: 409, code: "invalid_action", message: "Only an Ask that was not sent, or that stopped, failed or was lost, can be sent again." };
  const ASK_WRITES_NO_ITEM = { status: 409, code: "invalid_action", message: "An Ask's thread answers a question in its chain with review reply. It changes no code and writes no item." };
  const T3_ERROR = "t3 did not answer within 15 s";
  const ABOUT: ChainAnchor = { kind: "section", item: ITEM, section: "summary", quote: "What changed." };
  const UNDER_SUMMARY = 'The user selected this under "What it does" in item app-constants:\n\n> What changed.\n\nThey ask:';

  const startAsk = (ctx: Ctx, id: ReviewId, text = "Why does b grow?", about: ChainAnchor = ABOUT) => ui<{ chain: number }>(ctx, "POST", `/v1/ui/reviews/${id}/asks`, { about, text });
  /** The user's first Ask in a new chain, once T3 has answered. */
  const asked = async (ctx: Ctx, id: ReviewId, text?: string, about?: ChainAnchor) => {
    const started = await good(startAsk(ctx, id, text, about));
    await ctx.server.service.idle();
    return started;
  };
  const askAgain = async (ctx: Ctx, id: ReviewId, chain: number, text: string) => {
    await act(ctx, id, { kind: "ask_chain", chain: chain as ChainN, text });
    await ctx.server.service.idle();
  };
  const retry = async (ctx: Ctx, id: ReviewId, chain = 1) => {
    await act(ctx, id, { kind: "retry_ask", chain: chain as ChainN });
    await ctx.server.service.idle();
  };
  /** A chain's state and its Ask as the item's page draws them. */
  const askOf = async (ctx: Ctx, id: ReviewId, chain = 1) => {
    const c = (await itemView(ctx, id, ITEM)).chains.find((one) => one.n === chain);
    return [c?.state, c?.ask];
  };
  const poll = (ctx: Ctx) => ctx.server.service.pollAsks();
  const polls = async (ctx: Ctx, count: number) => {
    for (let i = 0; i < count; i += 1) await poll(ctx);
  };
  /** `review reply` from a thread, the chain's Ask thread unless another is named. */
  const replyFrom = (ctx: Ctx, id: ReviewId, chain: number, text: string, thread: ThreadId = STARTED) =>
    agent<ReplyResult>(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread, chain, text });
  const ending = (ctx: Ctx) => `\nIf \`review\` is not on your PATH, run it as \`node "${cliPath()}"\`.\nSet REVIEW_HOME=${resolve(ctx.home)} on every review command.`;
  const message = (ctx: Ctx, id: ReviewId, chain: number, question: string, where = UNDER_SUMMARY) =>
    `[review] review ${id} · chain ${chain} · ask\n${where}\n\n> ${question}\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
  const entriesOf = (ctx: Ctx) => rows(ctx, "SELECT chain_n, seq, kind, text, thread_n, sent_at IS NOT NULL AS sent, send_error FROM chain_entry ORDER BY chain_n, seq");
  const working = (thread: ThreadId = STARTED) => ["working", { status: { kind: "working" }, link: LINK(thread) }];
  const answered = (thread: ThreadId = STARTED) => ["waiting", { status: { kind: "answered" }, link: LINK(thread) }];

  it("starts the chain's own thread with the first Ask as its first message, titled COMM and the user's words, with no worktree", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect(await asked(ctx, id, "  Why does b\ngrow?  ")).toEqual({ chain: 1 });

    expect(ctx.bridge.started.map((s) => [s.title, s.message, s.worktree])).toEqual([["COMM - Why does b grow?", message(ctx, id, 1, "Why does b\n> grow?"), null]]);
    expect(ctx.bridge.sent).toEqual([]);
    expect(await askOf(ctx, id)).toEqual(working());
    expect(rows(ctx, "SELECT n, item_id, section, quote, ask_thread_id, ask_link, ask_start_error FROM chain")).toEqual([
      { n: 1, item_id: ITEM, section: "summary", quote: "What changed.", ask_thread_id: STARTED, ask_link: LINK(STARTED), ask_start_error: null },
    ]);
    expect(entriesOf(ctx)).toEqual([{ chain_n: 1, seq: 1, kind: "ask", text: "Why does b\ngrow?", thread_n: null, sent: 1, send_error: null }]);
    // The thread was read at once. It is no thread of the review, and its chain is in no round.
    const v = await view(ctx, id);
    expect([ctx.bridge.asked, v.threads, v.rounds]).toEqual([[STARTED], [], { open: [], underway: [] }]);
  });

  it("says what an Ask about the whole item, or a line of the diff, is about", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id, "What is this item for?", { kind: "item", item: ITEM });
    await asked(ctx, id, "Why export it?", { kind: "diff", item: ITEM, diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 2 } }, quote: "export const b = 20;" });
    expect(ctx.bridge.started.map((s) => [s.title, s.message])).toEqual([
      ["COMM - What is this item for?", message(ctx, id, 1, "What is this item for?", "The user asks about item app-constants as a whole:")],
      [
        "COMM - Why export it?",
        message(ctx, id, 2, "Why export it?", "The user selected this in the diff of `src/app.ts`, line 2 as the tip has it, in item app-constants:\n\n> export const b = 20;\n\nThey ask:"),
      ],
    ]);
  });

  it("sends each later Ask to the same thread as its next turn, one at a time and in order", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    await good(replyFrom(ctx, id, 1, "It holds the API's page size."));
    ctx.bridge.sendMode = "hang";
    await act(ctx, id, { kind: "ask_chain", chain: 1 as ChainN, text: "And why 20?" });
    await act(ctx, id, { kind: "ask_chain", chain: 1 as ChainN, text: "Not 25?" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
    expect(await askOf(ctx, id)).toEqual(["working", { status: { kind: "sending" }, link: LINK(STARTED) }]);

    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect([ctx.bridge.started.length, ctx.bridge.sent]).toEqual([
      1,
      [
        { thread: STARTED, message: message(ctx, id, 1, "And why 20?") },
        { thread: STARTED, message: message(ctx, id, 1, "Not 25?") },
      ],
    ]);
    expect(entriesOf(ctx)).toEqual([
      { chain_n: 1, seq: 1, kind: "ask", text: "Why does b grow?", thread_n: null, sent: 1, send_error: null },
      { chain_n: 1, seq: 2, kind: "reply", text: "It holds the API's page size.", thread_n: null, sent: 0, send_error: null },
      { chain_n: 1, seq: 3, kind: "ask", text: "And why 20?", thread_n: null, sent: 1, send_error: null },
      { chain_n: 1, seq: 4, kind: "ask", text: "Not 25?", thread_n: null, sent: 1, send_error: null },
    ]);
    expect(await askOf(ctx, id)).toEqual(working());
  });

  it("takes an Ask in a chain that has requests, clears its approval, and leaves the requests in the open round", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    await askAgain(ctx, id, 1, "Why 20?");

    expect(ctx.bridge.started.map((s) => [s.title, s.message, s.worktree])).toEqual([["COMM - Why 20?", message(ctx, id, 1, "Why 20?"), null]]);
    expect(rows(ctx, "SELECT approved_at FROM chain")).toEqual([{ approved_at: null }]);
    expect(await askOf(ctx, id)).toEqual(working());
    expect((await view(ctx, id)).rounds).toEqual({ open: [{ chain: 1, item: { id: ITEM, title: "Constants grow a fourth" }, words: "Name the limit.", state: "working", owed: false }], underway: [] });

    // The answer is last, so the chain waits on the user, though its request still waits in the open round. A request after it reads open.
    await good(replyFrom(ctx, id, 1, "It is the API's page size."));
    expect(await askOf(ctx, id)).toEqual(["waiting", { status: { kind: "answered" }, link: LINK(STARTED) }]);
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "Say so in a comment." });
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "answered" }, link: LINK(STARTED) }]);
  });

  it("owes every Ask since the thread's last answer, gives the thread them all oldest first, and takes one reply for them all", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    // A second Ask while the thread is still on the first.
    await askAgain(ctx, id, 1, "Why 20?");
    expect([ctx.bridge.sent, await askOf(ctx, id)]).toEqual([[{ thread: STARTED, message: message(ctx, id, 1, "Why 20?") }], working()]);
    const context = await contextOf(ctx, id, STARTED);
    expect([context.ask?.questions, context.next]).toEqual([["Why does b grow?", "Why 20?"], [`review reply ${id} 1 -- "<your answer>"`]]);

    await good(replyFrom(ctx, id, 1, "b holds the API's page size, which the API sets at 20."));
    const after = await contextOf(ctx, id, STARTED);
    expect([after.ask?.questions, after.next, await askOf(ctx, id)]).toEqual([[], [], answered()]);
  });

  it("gives the thread every Ask still owed when the user asks again after it stopped, or was lost, with no answer", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    ctx.bridge.finish(STARTED);
    await polls(ctx, 2);
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "stopped" }, link: LINK(STARTED) }]);
    await askAgain(ctx, id, 1, "Why 20?");
    expect([ctx.bridge.sent, (await contextOf(ctx, id, STARTED)).ask?.questions, await askOf(ctx, id)]).toEqual([
      [{ thread: STARTED, message: message(ctx, id, 1, "Why 20?") }],
      ["Why does b grow?", "Why 20?"],
      working(),
    ]);

    ctx.bridge.gone(STARTED);
    await poll(ctx);
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "lost" }, link: LINK(STARTED) }]);
    await askAgain(ctx, id, 1, "Not 25?");
    expect([ctx.bridge.started.map((s) => [s.thread, s.message]).at(-1), (await contextOf(ctx, id, SECOND)).ask?.questions, await askOf(ctx, id)]).toEqual([
      [SECOND, message(ctx, id, 1, "Not 25?")],
      ["Why does b grow?", "Why 20?", "Not 25?"],
      working(SECOND),
    ]);
  });

  it("waits on the author for a request and on the Ask thread for an Ask in one chain, whichever answers first", async () => {
    const AUTHOR = "5a000000-0000-4000-8000-0000000000aa" as ThreadId;
    for (const first of ["author", "ask"] as const) {
      const ctx = await setup();
      ctx.bridge.statuses.set(AUTHOR, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
      const id = await seeded(ctx, AUTHOR);
      await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
      await act(ctx, id, { kind: "send_round" });
      await askAgain(ctx, id, 1, "Why 20?");
      expect(await askOf(ctx, id), first).toEqual(working());
      const underway = async () => (await view(ctx, id)).rounds.underway.map((round) => [round.status, round.chains.map((chain) => [chain.state, chain.owed])]);
      const fromAuthor = () => good(replyFrom(ctx, id, 1, "Named it PAGE_SIZE.", AUTHOR));
      const fromAsk = () => good(replyFrom(ctx, id, 1, "It is the API's page size."));
      if (first === "author") {
        // The author's reply answers the request and not the Ask. It is last, so the chain waits on the user, and the Ask thread is still at work.
        expect((await fromAuthor()).left).toEqual({ kind: "finished" });
        expect([await askOf(ctx, id), await underway()], first).toEqual([["waiting", { status: { kind: "working" }, link: LINK(STARTED) }], []]);
        expect((await fromAsk()).left).toEqual({ kind: "ask" });
      } else {
        // The Ask thread's reply answers the Ask and not the request. The chain reads waiting, and the round still owes it.
        expect((await fromAsk()).left).toEqual({ kind: "ask" });
        expect([await askOf(ctx, id), await underway()], first).toEqual([answered(), [[{ kind: "working" }, [["waiting", true]]]]]);
        expect((await fromAuthor()).left).toEqual({ kind: "finished" });
      }
      expect([await askOf(ctx, id), await underway()], first).toEqual([answered(), []]);
      expect(rows(ctx, "SELECT seq, kind, thread_n FROM chain_entry WHERE kind = 'reply' ORDER BY seq"), first).toEqual(
        first === "author"
          ? [
              { seq: 3, kind: "reply", thread_n: 1 },
              { seq: 4, kind: "reply", thread_n: null },
            ]
          : [
              { seq: 3, kind: "reply", thread_n: null },
              { seq: 4, kind: "reply", thread_n: 1 },
            ],
      );
    }
  });

  it("reads an Ask whose send threw as not sent, with a note to look in T3 first, and sends it on Retry", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    await good(replyFrom(ctx, id, 1, "It holds the page size."));
    const deliver = ctx.bridge.send.bind(ctx.bridge);
    ctx.bridge.send = () => {
      throw new Error("the bridge broke");
    };
    await askAgain(ctx, id, 1, "Why 20?");
    const unsent = { kind: "unsent", error: "Review Assistant couldn't finish sending this (the bridge broke). The message may have arrived. Check Activity before retrying." };
    expect([await askOf(ctx, id), ctx.logged]).toEqual([["open", { status: unsent, link: LINK(STARTED) }], [`an Ask in chain 1 of review ${id} was not sent: the bridge broke`]]);

    ctx.bridge.send = deliver;
    await retry(ctx, id);
    expect([ctx.bridge.sent, await askOf(ctx, id)]).toEqual([[{ thread: STARTED, message: message(ctx, id, 1, "Why 20?") }], working()]);
  });

  it("refuses an Ask with no words, on a chain the review doesn't have, on a removed item, and on a settled review, and Retry on a chain with no Ask or an Ask not at rest", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const usage = { status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" };
    expect(await bad(startAsk(ctx, id, "  \n "))).toEqual(usage);
    expect(await bad(startAsk(ctx, id, "x".repeat(4001)))).toEqual(usage);
    expect(await bad(startAsk(ctx, id, "Why?", { kind: "item", item: "no-such-item" as ItemId }))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item no-such-item` });
    expect(await refused(ctx, id, { kind: "ask_chain", chain: 9, text: "Why?" })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await refused(ctx, id, { kind: "retry_ask", chain: 9 })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await refused(ctx, id, { kind: "ask_chain", chain: 1 })).toMatchObject({ status: 400, code: "usage" });

    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
    expect(await refused(ctx, id, { kind: "retry_ask", chain: 1 })).toEqual({ status: 409, code: "invalid_action", message: "Chain 1 has no Ask." });
    expect(await refused(ctx, id, { kind: "ask_chain", chain: 1, text: " " })).toEqual(usage);
    await askAgain(ctx, id, 1, "Why 20?");
    expect(await refused(ctx, id, { kind: "retry_ask", chain: 1 })).toEqual(NOT_AT_REST);

    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: "rename-helper" }, text: "Keep the old name." }));
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect(await refused(ctx, id, { kind: "ask_chain", chain: 2, text: "Why?" })).toEqual({
      status: 409,
      code: "invalid_action",
      message: "This chain's item was removed from the review, so the chain takes no more words.",
    });

    await act(ctx, id, { kind: "settle", settled: true });
    expect([await bad(startAsk(ctx, id)), await refused(ctx, id, { kind: "ask_chain", chain: 1, text: "Why?" }), await refused(ctx, id, { kind: "retry_ask", chain: 1 })]).toEqual([SETTLED, SETTLED, SETTLED]);
    expect([ctx.bridge.started.length, rows(ctx, "SELECT count(*) AS n FROM chain_entry WHERE kind = 'ask'")]).toEqual([1, [{ n: 1 }]]);
  });

  it("reads the chain waiting on the user once the Ask thread answers, and reads the thread no more", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    await polls(ctx, 2);
    expect(await askOf(ctx, id)).toEqual(working());

    expect(await good(replyFrom(ctx, id, 1, "It holds the API's **page size**."))).toEqual({ chain: 1, warnings: [], left: { kind: "ask" } });
    expect(await askOf(ctx, id)).toEqual(["waiting", { status: { kind: "answered" }, link: LINK(STARTED) }]);
    expect(entriesOf(ctx).at(-1)).toEqual({ chain_n: 1, seq: 2, kind: "reply", text: "It holds the API's **page size**.", thread_n: null, sent: 0, send_error: null });
    const asked2 = ctx.bridge.asked.length;
    await polls(ctx, 3);
    expect(ctx.bridge.asked.length).toBe(asked2);
    // An answered Ask is not retried, and a second reply waits on no question.
    expect(await refused(ctx, id, { kind: "retry_ask", chain: 1 })).toEqual(NOT_AT_REST);
  });

  it("retries an Ask whose start failed, and one T3 refused, and sends the Ask again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.startMode = "fail";
    await asked(ctx, id);
    const unsent = ["open", { status: { kind: "unsent", error: T3_ERROR }, link: null }];
    expect([await askOf(ctx, id), rows(ctx, "SELECT ask_thread_id, ask_start_error FROM chain")]).toEqual([unsent, [{ ask_thread_id: null, ask_start_error: T3_ERROR }]]);
    // A later Ask waits behind the failed start rather than starting a second thread.
    ctx.bridge.startMode = "deliver";
    await retry(ctx, id);
    expect([ctx.bridge.started.map((s) => [s.thread, s.title]), await askOf(ctx, id), rows(ctx, "SELECT ask_thread_id, ask_start_error FROM chain")]).toEqual([
      [[STARTED, "COMM - Why does b grow?"]],
      working(),
      [{ ask_thread_id: STARTED, ask_start_error: null }],
    ]);

    await good(replyFrom(ctx, id, 1, "It holds the page size."));
    ctx.bridge.sendMode = "fail";
    await askAgain(ctx, id, 1, "Why 20?");
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "unsent", error: T3_ERROR }, link: LINK(STARTED) }]);
    expect(entriesOf(ctx).at(-1)).toMatchObject({ seq: 3, kind: "ask", sent: 0, send_error: T3_ERROR });
    ctx.bridge.sendMode = "deliver";
    await retry(ctx, id);
    expect([ctx.bridge.sent, await askOf(ctx, id), entriesOf(ctx).at(-1)]).toEqual([
      [{ thread: STARTED, message: message(ctx, id, 1, "Why 20?") }],
      working(),
      { chain_n: 1, seq: 3, kind: "ask", text: "Why 20?", thread_n: null, sent: 1, send_error: null },
    ]);
  });

  it("reads an Ask whose run ended with no reply stopped or failed, and Retry sends the latest Ask to the thread again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    ctx.bridge.finish(STARTED);
    await poll(ctx);
    expect(await askOf(ctx, id)).toEqual(working());
    await poll(ctx);
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "stopped" }, link: LINK(STARTED) }]);
    // A stopped Ask rests: it is read no more until it is sent again.
    const read = ctx.bridge.asked.length;
    await polls(ctx, 2);
    expect(ctx.bridge.asked.length).toBe(read);

    await retry(ctx, id);
    expect([ctx.bridge.sent, await askOf(ctx, id)]).toEqual([[{ thread: STARTED, message: message(ctx, id, 1, "Why does b grow?") }], working()]);

    ctx.bridge.finish(STARTED, true);
    await polls(ctx, 2);
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "failed" }, link: LINK(STARTED) }]);
    await retry(ctx, id);
    expect([ctx.bridge.sent.length, ctx.bridge.started.length, await askOf(ctx, id)]).toEqual([2, 1, working()]);
  });

  it("reads an Ask thread that waits on the user in T3 as blocked, with its link, and one T3 no longer has as lost, which Retry starts again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    ctx.bridge.request(STARTED, 1);
    await poll(ctx);
    expect(await askOf(ctx, id)).toEqual(["working", { status: { kind: "blocked" }, link: LINK(STARTED) }]);
    expect(await refused(ctx, id, { kind: "retry_ask", chain: 1 })).toEqual(NOT_AT_REST);

    ctx.bridge.gone(STARTED);
    await poll(ctx);
    expect(await askOf(ctx, id)).toEqual(["open", { status: { kind: "lost" }, link: LINK(STARTED) }]);
    await retry(ctx, id);
    expect([ctx.bridge.started.map((s) => [s.thread, s.title, s.message, s.worktree]), ctx.bridge.sent, await askOf(ctx, id)]).toEqual([
      [
        [STARTED, "COMM - Why does b grow?", message(ctx, id, 1, "Why does b grow?"), null],
        [SECOND, "COMM - Why does b grow?", message(ctx, id, 1, "Why does b grow?"), null],
      ],
      [],
      working(SECOND),
    ]);
    expect(rows(ctx, "SELECT ask_thread_id, ask_link FROM chain")).toEqual([{ ask_thread_id: SECOND, ask_link: LINK(SECOND) }]);
    // The lost thread no longer answers for the chain.
    expect(await bad(replyFrom(ctx, id, 1, "Late.", STARTED))).toEqual({ status: 404, code: "not_found", message: `this thread is not the author of review ${id}` });
  });

  it("starts another thread when a later Ask finds T3 no longer has the chain's", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    await good(replyFrom(ctx, id, 1, "It holds the page size."));
    ctx.bridge.gone(STARTED);
    await askAgain(ctx, id, 1, "Why 20?");
    expect([ctx.bridge.sent, ctx.bridge.started.map((s) => [s.thread, s.title, s.message]), await askOf(ctx, id)]).toEqual([
      [],
      [
        [STARTED, "COMM - Why does b grow?", message(ctx, id, 1, "Why does b grow?")],
        [SECOND, "COMM - Why 20?", message(ctx, id, 1, "Why 20?")],
      ],
      working(SECOND),
    ]);
  });

  it("tells each Ask thread still owing an answer that the review is settled, the one whose start was out included, and reads its Ask stopped", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    // Chain 2's Ask has its answer, so its thread is told nothing.
    await asked(ctx, id, "What is this item for?", { kind: "item", item: ITEM });
    await good(replyFrom(ctx, id, 2, "It adds a constant.", SECOND));
    ctx.bridge.startMode = "hang";
    await good(startAsk(ctx, id, "Why export it?", { kind: "item", item: ITEM }));
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);

    await act(ctx, id, { kind: "settle", settled: true });
    ctx.bridge.startMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    const settled = (chain: number) =>
      `[review] review ${id} · chain ${chain} · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;
    const third = "f0000000-0000-4000-8000-000000000003" as ThreadId;
    expect(ctx.bridge.sent).toEqual([
      { thread: STARTED, message: settled(1) },
      { thread: third, message: settled(3) },
    ]);
    expect([await askOf(ctx, id, 1), await askOf(ctx, id, 2), await askOf(ctx, id, 3)]).toEqual([
      ["open", { status: { kind: "stopped" }, link: LINK(STARTED) }],
      ["waiting", { status: { kind: "answered" }, link: LINK(SECOND) }],
      ["open", { status: { kind: "stopped" }, link: LINK(third) }],
    ]);
    // A settled review's Ask threads are polled no more, and one takes no reply.
    const read = ctx.bridge.asked.length;
    await polls(ctx, 2);
    expect(ctx.bridge.asked.length).toBe(read);
    expect(await bad(replyFrom(ctx, id, 1, "Late."))).toEqual({ status: 409, code: "invalid_action", message: "This review is settled, so it takes no reply. Settle this T3 thread and stop." });
  });

  it("tells an Ask thread nothing when the user brings the review back before its settled message went", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    // The settled message waits behind the second Ask on its way to the thread.
    ctx.bridge.sendMode = "hang";
    await act(ctx, id, { kind: "ask_chain", chain: 1 as ChainN, text: "Why 20?" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
    await act(ctx, id, { kind: "settle", settled: true });
    await act(ctx, id, { kind: "settle", settled: false });
    ctx.bridge.sendMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect([ctx.bridge.sent, ctx.logged]).toEqual([
      [{ thread: STARTED, message: message(ctx, id, 1, "Why 20?") }],
      [`couldn't tell the Ask thread of chain 1 of review ${id} that the review is settled: the user brought the review back first`],
    ]);
  });

  it("reads an Ask the app closed while starting or sending as not sent, with a note to look in T3 first, and sends neither again", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    await asked(ctx, id);
    await good(replyFrom(ctx, id, 1, "It holds the page size."));
    ctx.bridge.sendMode = "hang";
    await act(ctx, id, { kind: "ask_chain", chain: 1 as ChainN, text: "Why 20?" });
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
    ctx.bridge.startMode = "hang";
    await good(startAsk(ctx, id, "What is this item for?", { kind: "item", item: ITEM }));
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(2), 10_000);
    expect([await askOf(ctx, id, 1), await askOf(ctx, id, 2)]).toEqual([
      ["working", { status: { kind: "sending" }, link: LINK(STARTED) }],
      ["working", { status: { kind: "sending" }, link: null }],
    ]);

    ctx = await restarted(ctx);
    ctx.bridge.sendMode = "deliver";
    ctx.bridge.startMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect([await askOf(ctx, id, 1), await askOf(ctx, id, 2)]).toEqual([
      ["open", { status: { kind: "unsent", error: "Review Assistant closed while sending this. The message may have arrived. Check Activity before retrying." }, link: LINK(STARTED) }],
      ["open", { status: { kind: "unsent", error: "Review Assistant closed before it could confirm the session started. Check Activity before retrying." }, link: null }],
    ]);
    // T3 did take both. The app that asked is gone, and the one running now sends neither again.
    expect([ctx.bridge.sent.length, ctx.bridge.started.length]).toEqual([1, 2]);
    expect(rows(ctx, "SELECT n, ask_thread_id FROM chain ORDER BY n")).toEqual([
      { n: 1, ask_thread_id: STARTED },
      { n: 2, ask_thread_id: null },
    ]);
  });

  describe("an Ask's thread", () => {
    it("is given its chain by review context: what it is about, the entries oldest first, the question, where to read the code, and the reply command", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
      await askAgain(ctx, id, 1, "Why 20?");
      const context = await contextOf(ctx, id, STARTED);
      expect([context.thread, context.dive, context.rounds, context.item?.id, context.next]).toEqual([null, null, null, ITEM, [`review reply ${id} 1 -- "<your answer>"`]]);
      expect(context.ask).toEqual({
        n: 1,
        about: ABOUT,
        itemTitle: "Constants grow a fourth",
        sectionHeading: "What it does",
        entries: [
          { kind: "request", seq: 1, text: "Name the limit.", round: null, at: expect.any(String) },
          { kind: "ask", seq: 2, text: "Why 20?", at: expect.any(String), delivery: { state: "sent", at: expect.any(String) } },
        ],
        questions: ["Why 20?"],
        gone: false,
        readIn: { kind: "checkout", path: context.tipCheckout },
      });

      await good(replyFrom(ctx, id, 1, "It is the API's page size."));
      const after = await contextOf(ctx, id, STARTED);
      expect([after.ask?.questions, after.next]).toEqual([[], []]);
    });

    it("replies on its own chain only, keeping the limits and the style warnings", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: "Name the limit." }));
      await asked(ctx, id);
      // Chain 2 is this thread's. Chain 1 has no Ask.
      expect(await bad(replyFrom(ctx, id, 1, "Done."))).toEqual({ status: 409, code: "invalid_action", message: "This thread answers the Asks of chain 2, so it takes no reply on chain 1." });
      expect(await bad(replyFrom(ctx, id, 9, "Done."))).toEqual({ status: 409, code: "invalid_action", message: "This thread answers the Asks of chain 2, so it takes no reply on chain 9." });
      const usage = { status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" };
      expect([await bad(replyFrom(ctx, id, 2, " \n")), await bad(replyFrom(ctx, id, 2, "x".repeat(4001)))]).toEqual([usage, usage]);
      expect(await good(replyFrom(ctx, id, 2, "I've checked — it's the page size."))).toEqual({
        chain: 2,
        warnings: [{ code: "style", severity: "warning", message: "an em dash (—); use a full stop or a comma", file: "reply", pointer: null }],
        left: { kind: "ask" },
      });
      expect(rows(ctx, "SELECT chain_n, kind, thread_n FROM chain_entry WHERE kind = 'reply'")).toEqual([{ chain_n: 2, kind: "reply", thread_n: null }]);
    });

    it("is refused review commit and review remove, and pulls as any thread does", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await asked(ctx, id);
      const commit = await bad(
        agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: STARTED, files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]) } }),
      );
      expect([
        commit,
        await bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: STARTED, items: ["rename-helper"] })),
      ]).toEqual([ASK_WRITES_NO_ITEM, ASK_WRITES_NO_ITEM]);
      expect((await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`))).items).toEqual(["app-constants", "rename-helper"]);
    });
  });
});

describe("disposable threads", () => {
  const ITEM = "app-constants" as ItemId;
  /** The threads the fake T3 starts, in order. */
  const STARTED = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const SECOND = "f0000000-0000-4000-8000-000000000002" as ThreadId;
  const LINK = (thread: ThreadId) => `https://app.t3.codes/threads/fake/${thread}`;
  const ABOUT: ChainAnchor = { kind: "section", item: ITEM, section: "summary", quote: "What changed." };
  const SETTLED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };
  const TALK = { status: 409, code: "invalid_action", message: "This thread is for talk, so it writes nothing to the review: the user asks for a change by writing a request in Review Assistant." };
  const CLOSED = "Review Assistant closed before it could confirm the session started. Check Activity before retrying.";
  const STARTING = { status: 409, code: "invalid_action", message: "A thread is still starting in T3 for this chain. Press again once it has started or failed." };

  const startDiscuss = (ctx: Ctx, id: ReviewId, text = "Is 20 the right limit?", about: ChainAnchor = ABOUT) => ui<{ chain: number }>(ctx, "POST", `/v1/ui/reviews/${id}/discuss`, { about, text });
  /** The user's Discuss in T3 in a new chain, once T3 has answered. */
  const discussed = async (ctx: Ctx, id: ReviewId, text?: string, about?: ChainAnchor) => {
    const started = await good(startDiscuss(ctx, id, text, about));
    await ctx.server.service.idle();
    return started;
  };
  const discuss = async (ctx: Ctx, id: ReviewId, chain: number, text = "") => {
    await act(ctx, id, { kind: "discuss_chain", chain: chain as ChainN, text });
    await ctx.server.service.idle();
  };
  /** A chain's state, its disposable thread and its entries' kinds, as the item's page draws them. */
  const chainOf = async (ctx: Ctx, id: ReviewId, chain = 1) => {
    const c = (await itemView(ctx, id, ITEM)).chains.find((one) => one.n === chain);
    return [c?.state, c?.discuss, c?.entries.map((entry) => entry.kind)];
  };
  const ending = (ctx: Ctx) => `\nIf \`review\` is not on your PATH, run it as \`node "${cliPath()}"\`.\nSet REVIEW_HOME=${resolve(ctx.home)} on every review command.`;
  const rules = (id: ReviewId) =>
    [
      "This thread is for talk. Change no code, and write nothing to the review.",
      "What the user decides reaches the code through a request they write in Review Assistant.",
      "The user settles this thread themselves, so leave it open.",
      `\`review context ${id}\` reads the chain again.`,
    ].join("\n");

  it("starts a new chain with the words as a comment, and a thread titled DISP with no worktree whose first message carries the chain", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect(await discussed(ctx, id, "  Is 20 the right\nlimit?  ")).toEqual({ chain: 1 });

    const tip = (await view(ctx, id)).tipCheckout;
    expect(ctx.bridge.started.map((s) => [s.title, s.worktree])).toEqual([["DISP - Is 20 the right limit?", null]]);
    expect(ctx.bridge.started[0]?.message).toBe(
      [
        `[review] review ${id} · chain 1 · discuss`,
        "The user wants to talk this chain through with you before they decide what to ask for.",
        "",
        'The chain is about item app-constants, "Constants grow a fourth".',
        'The user selected this under "What it does" in item app-constants:',
        "",
        "> What changed.",
        "",
        "The chain so far, oldest first:",
        "",
        "The user commented:",
        "",
        "> Is 20 the right",
        "> limit?",
        "",
        `Read in ${tip}, which has feature out. Change no file.`,
        "",
        rules(id),
        "",
        "Handle with the use-review skill: talk with the user in this thread.",
      ].join("\n") + ending(ctx),
    );
    // A chain started by Discuss reads Open. Its thread is no thread of the review, its chain is in no round, and T3 is
    // asked for its link and nothing else, now or on a poll.
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "started", link: LINK(STARTED) }, ["comment"]]);
    await ctx.server.service.pollAsks();
    await ctx.server.service.pollRounds();
    const v = await view(ctx, id);
    expect([ctx.bridge.linked, ctx.bridge.asked, ctx.bridge.sent, v.threads, v.rounds]).toEqual([[STARTED], [], [], [], { open: [], underway: [] }]);
    expect(rows(ctx, "SELECT chain_n, n, thread_id, link, error FROM disposable")).toEqual([{ chain_n: 1, n: 1, thread_id: STARTED, link: LINK(STARTED), error: null }]);
  });

  it("says what a chain about the whole item or the review is about, and who wrote each entry", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: "Name the limit." }));
    await discussed(ctx, id, "Talk about the review.", { kind: "review" });
    await discuss(ctx, id, 1);
    const [review, item] = ctx.bridge.started.map((s) => s.message.split("\n"));
    expect(review?.slice(3, 9)).toEqual(["The chain is about the review as a whole.", "", "The chain so far, oldest first:", "", "The user commented:", ""]);
    expect(item?.slice(3, 9)).toEqual(['The chain is about item app-constants, "Constants grow a fourth" as a whole.', "", "The chain so far, oldest first:", "", "The user asked for a change:", ""]);
    expect(ctx.bridge.started.map((s) => s.title)).toEqual(["DISP - Talk about the review.", "DISP - Name the limit."]);
  });

  it("starts one on the chain so far with no words, keeping its approval, and one with words that go in as a comment and clear it, which the chain shows", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN });
    await discuss(ctx, id, 1, "  ");
    expect(await chainOf(ctx, id)).toEqual(["approved", { kind: "started", link: LINK(STARTED) }, ["request"]]);
    expect(ctx.bridge.started[0]?.message).toContain("The chain so far, oldest first:\n\nThe user asked for a change:\n\n> Name the limit.\n");

    await discuss(ctx, id, 1, "Why 20?");
    // The request stays in the open round. Starting a thread moves no chain's state.
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "started", link: LINK(SECOND) }, ["request", "comment"]]);
    expect(ctx.bridge.started[1]?.message).toContain("The user asked for a change:\n\n> Name the limit.\n\nThe user commented:\n\n> Why 20?\n");
    expect((await view(ctx, id)).rounds.open.map((row) => row.chain)).toEqual([1]);
    // The earlier thread stays in T3, and the app still knows it as the chain's.
    expect([(await contextOf(ctx, id, STARTED)).discuss?.n, (await contextOf(ctx, id, SECOND)).discuss?.n]).toEqual([1, 1]);
    expect(rows(ctx, "SELECT n, thread_id FROM disposable ORDER BY n")).toEqual([
      { n: 1, thread_id: STARTED },
      { n: 2, thread_id: SECOND },
    ]);
  });

  it("quotes the newest entries that fit in its first message, and says how many earlier ones review context has", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "a".repeat(4000) }));
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "b".repeat(4000) });
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "c".repeat(4000) });
    await discuss(ctx, id, 1, "Short.");
    const message = ctx.bridge.started[0]?.message ?? "";
    expect([message.includes("a".repeat(4000)), message.includes("b".repeat(4000)), message.includes("c".repeat(4000)), message.includes("> Short.")]).toEqual([false, false, true, true]);
    expect(message).toContain(`The chain so far, oldest first:\n\n2 earlier entries are left out here. \`review context ${id}\` prints the whole chain.\n\nThe user asked for a change:\n\n> ccc`);
  });

  it("reads starting while T3 answers, refusing another press, failed with T3's reason, and starts again on Retry with the chain so far", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.startMode = "hang";
    await good(startDiscuss(ctx, id));
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "starting" }, ["comment"]]);
    // A second start would leave the first with no row to answer, so the press waits, and its words go nowhere.
    expect([await refused(ctx, id, { kind: "discuss_chain", chain: 1, text: "" }), await refused(ctx, id, { kind: "discuss_chain", chain: 1, text: "And?" })]).toEqual([STARTING, STARTING]);
    expect(rows(ctx, "SELECT count(*) AS n FROM chain_entry")).toEqual([{ n: 1 }]);
    ctx.bridge.startMode = "fail";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "failed", error: "t3 did not answer within 15 s" }, ["comment"]]);

    ctx.bridge.startMode = "deliver";
    await discuss(ctx, id, 1);
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "started", link: LINK(STARTED) }, ["comment"]]);
    expect(ctx.bridge.started.map((s) => s.title)).toEqual(["DISP - Is 20 the right limit?"]);
  });

  it("reads a start the app closed during as failed, with a note to look in T3 first, and asks T3 for a missing link as the app starts", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    ctx.bridge.linkAnswers = false;
    await discussed(ctx, id);
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "started", link: null }, ["comment"]]);
    ctx.bridge.startMode = "hang";
    await good(startDiscuss(ctx, id, "Another one."));
    await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);

    ctx.bridge.linkAnswers = true;
    ctx = await restarted(ctx);
    ctx.bridge.startMode = "deliver";
    ctx.bridge.release();
    await ctx.server.service.idle();
    expect([await chainOf(ctx, id, 1), await chainOf(ctx, id, 2)]).toEqual([
      ["open", { kind: "started", link: LINK(STARTED) }, ["comment"]],
      ["open", { kind: "failed", error: CLOSED }, ["comment"]],
    ]);
    // T3 did start the second. The app that asked is gone, and the one running now stores nothing of it.
    expect(rows(ctx, "SELECT chain_n, thread_id, error FROM disposable ORDER BY chain_n")).toEqual([
      { chain_n: 1, thread_id: STARTED, error: null },
      { chain_n: 2, thread_id: null, error: CLOSED },
    ]);
  });

  it("starts no thread for a review settled while git was read for it, and says so", async () => {
    const slow = new TestGit();
    const ctx = await setup(slow);
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
    // Only the clock is faked, so the press takes a reading of its own rather than the one the chain's start left.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(Date.now() + 2000);
    const held = slow.holdNext();
    const pressing = ctx.server.service.act(id, { kind: "discuss_chain", chain: 1 as ChainN, text: "" });
    await held.asked;
    vi.setSystemTime(Date.now() + 2000);
    await act(ctx, id, { kind: "settle", settled: true });
    held.letGo();
    await pressing;
    await ctx.server.service.idle();
    expect([ctx.bridge.started, await chainOf(ctx, id)]).toEqual([[], ["open", { kind: "failed", error: "The review was settled before the thread started." }, ["request"]]]);
  });

  it("refuses Discuss on a chain the review lacks, on a removed item's chain, with words too long or a new chain with none, and on a settled review", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await discussed(ctx, id);
    const usage = { status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" };
    expect([
      await refused(ctx, id, { kind: "discuss_chain", chain: 9, text: "" }),
      await refused(ctx, id, { kind: "discuss_chain", chain: 1, text: "x".repeat(4001) }),
      await bad(startDiscuss(ctx, id, " ")),
    ]).toEqual([{ status: 404, code: "not_found", message: `review ${id} has no chain 9` }, usage, usage]);

    await act(ctx, id, { kind: "settle", settled: true });
    expect([await refused(ctx, id, { kind: "discuss_chain", chain: 1, text: "" }), await bad(startDiscuss(ctx, id))]).toEqual([SETTLED, SETTLED]);
    await act(ctx, id, { kind: "settle", settled: false });

    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: [ITEM] }));
    const gone = { status: 409, code: "invalid_action", message: "This chain's item was removed from the review, so the chain takes no more words." };
    expect([await refused(ctx, id, { kind: "discuss_chain", chain: 1, text: "" }), await refused(ctx, id, { kind: "discuss_chain", chain: 1, text: "Still?" })]).toEqual([gone, gone]);
    expect(ctx.bridge.started.length).toBe(1);
  });

  it("sends a disposable thread nothing when the review is settled or brought back, and keeps its line and link", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await discussed(ctx, id);
    await act(ctx, id, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    expect(await chainOf(ctx, id)).toEqual(["open", { kind: "started", link: LINK(STARTED) }, ["comment"]]);
    await act(ctx, id, { kind: "settle", settled: false });
    await ctx.server.service.idle();
    expect([ctx.bridge.sent, ctx.logged, await chainOf(ctx, id)]).toEqual([[], [], ["open", { kind: "started", link: LINK(STARTED) }, ["comment"]]]);
  });

  describe("a disposable thread", () => {
    it("is given its chain by review context, with a next that says to answer the user in the thread", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await discussed(ctx, id);
      const context = await contextOf(ctx, id, STARTED);
      expect([context.thread, context.dive, context.rounds, context.ask, context.item?.id, context.next]).toEqual([null, null, null, null, ITEM, ["Answer the user in this T3 thread."]]);
      expect(context.discuss).toEqual({
        n: 1,
        about: ABOUT,
        itemTitle: "Constants grow a fourth",
        sectionHeading: "What it does",
        entries: [{ kind: "comment", seq: 1, text: "Is 20 the right limit?", at: expect.any(String) }],
        gone: false,
        readIn: { kind: "checkout", path: context.tipCheckout },
      });
      await act(ctx, id, { kind: "settle", settled: true });
      const settled = await contextOf(ctx, id, STARTED);
      expect([settled.discuss?.n, settled.next]).toEqual([1, []]);
    });

    it("is refused every command that writes, settled or not, and pulls as any thread does", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await discussed(ctx, id);
      const writes = () =>
        Promise.all([
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread: STARTED, chain: 1, text: "Done." })),
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: STARTED, files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]) } })),
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: STARTED, items: ["rename-helper"] })),
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/ask`, { thread: STARTED, question: "Which?", options: [] })),
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/dive`, { thread: STARTED, text: "{}" })),
        ]);
      expect(await writes()).toEqual([TALK, TALK, TALK, TALK, TALK]);
      expect((await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull`))).items).toEqual(["app-constants", "rename-helper"]);
      await act(ctx, id, { kind: "settle", settled: true });
      expect(await writes()).toEqual([TALK, TALK, TALK, TALK, TALK]);
      expect(rows(ctx, "SELECT kind FROM chain_entry")).toEqual([{ kind: "comment" }]);
    });

    it("is still one after a later press starts another: context serves it its chain, and reply, commit and remove refuse it", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await discussed(ctx, id);
      await discuss(ctx, id, 1, "Why 20?");
      const replaced = await contextOf(ctx, id, STARTED);
      expect([replaced.thread, replaced.discuss?.n, replaced.discuss?.entries.map((entry) => entry.text), replaced.next]).toEqual([
        null,
        1,
        ["Is 20 the right limit?", "Why 20?"],
        ["Answer the user in this T3 thread."],
      ]);
      expect(
        await Promise.all([
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread: STARTED, chain: 1, text: "Done." })),
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: STARTED, files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]) } })),
          bad(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: STARTED, items: ["rename-helper"] })),
        ]),
      ).toEqual([TALK, TALK, TALK]);
      expect([rows(ctx, "SELECT kind FROM chain_entry"), (await view(ctx, id)).items.map((item) => item.id)]).toEqual([[{ kind: "comment" }, { kind: "comment" }], ["app-constants", "rename-helper"]]);
    });
  });
});

describe("a thread T3 gave a worktree it did not ask for", () => {
  const ITEM = "app-constants" as ItemId;
  const ABOUT: ChainAnchor = { kind: "section", item: ITEM, section: "summary", quote: "What changed." };
  /** The thread `review new --thread` attached, which is the review's author. */
  const AUTHOR = "5a000000-0000-4000-8000-0000000000aa" as ThreadId;
  /** Lets the service's events of this microtask reach their listeners. */
  const flushed = () => new Promise((r) => setTimeout(r, 0));
  /** Every worktree notice the window is told of, from now on. */
  const heardBy = (ctx: Ctx) => {
    const heard: string[] = [];
    ctx.server.service.subscribe((event) => event.kind === "worktree" && heard.push(event.thread));
    return heard;
  };
  const ask = (ctx: Ctx, id: ReviewId) => good(ui(ctx, "POST", `/v1/ui/reviews/${id}/asks`, { about: ABOUT, text: "Why does b grow?" }));
  const discuss = (ctx: Ctx, id: ReviewId) => good(ui(ctx, "POST", `/v1/ui/reviews/${id}/discuss`, { about: ABOUT, text: "Is 20 the right limit?" }));
  const dive = (ctx: Ctx, id: ReviewId) => good(ui(ctx, "POST", `/v1/ui/reviews/${id}/dives`, { kind: "section", item: ITEM, section: "summary", quote: "What changed." }));
  const starts = { ask, disposable: discuss, dive } as const;

  for (const [thread, start] of Object.entries(starts)) {
    it(`says once that T3 gave ${thread === "ask" ? "an Ask's" : thread === "dive" ? "a dive's" : "a disposable"} thread a worktree, however many read so`, async () => {
      const ctx = await setup();
      ctx.bridge.everyThreadWorktree = true;
      const id = await seeded(ctx);
      const heard = heardBy(ctx);
      await start(ctx, id);
      await ctx.server.service.idle();
      await flushed();
      expect(heard).toEqual([thread]);
      // A second thread of the same kind, and every reading after, say nothing more.
      await start(ctx, id);
      await ctx.server.service.idle();
      await ctx.server.service.pollAsks();
      await ctx.server.service.pollDives();
      await flushed();
      expect([heard, ctx.bridge.started.map((s) => s.worktree)]).toEqual([[thread], [null, null]]);
    });
  }

  it("says nothing of an attached author's worktree or of a thread started with one, and still checks an Ask after them", async () => {
    const ctx = await setup();
    ctx.bridge.everyThreadWorktree = true;
    ctx.bridge.statuses.set(AUTHOR, { kind: "ok", status: { status: "running", activeRunId: "run:1", latestRunId: "run:1", pending: 0, link: null, worktreePath: "/fake/worktrees/author" } });
    const id = await seeded(ctx, AUTHOR);
    const heard = heardBy(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Make b 42.", mode: "worktree" });
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
    await act(ctx, id, { kind: "send_round" });
    await ctx.server.service.idle();
    await ctx.server.service.pollRounds();
    await flushed();
    expect([heard, ctx.bridge.asked, ctx.bridge.linked]).toEqual([[], [AUTHOR, AUTHOR], [AUTHOR, ctx.bridge.started[0]?.thread]]);

    await ask(ctx, id);
    await ctx.server.service.idle();
    await flushed();
    expect(heard).toEqual(["ask"]);
  });

  it("warns once that T3 gave the author a round started a worktree", async () => {
    const ctx = await setup();
    ctx.bridge.everyThreadWorktree = true;
    const id = await seeded(ctx);
    const heard = heardBy(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: ABOUT, text: "Name the limit." }));
    await act(ctx, id, { kind: "send_round" });
    await ctx.server.service.idle();
    await ctx.server.service.pollRounds();
    await flushed();
    expect([heard, ctx.bridge.started.map((s) => s.worktree)]).toEqual([["author"], [null]]);
  });

  it("warns that T3 gave the author a sync started a worktree, and one a tighten started", async () => {
    for (const kind of ["send_sync", "send_tighten"] as const) {
      const ctx = await setup();
      ctx.bridge.everyThreadWorktree = true;
      const id = await seeded(ctx);
      const heard = heardBy(ctx);
      await act(ctx, id, { kind });
      await ctx.server.service.idle();
      await ctx.server.service.pollRounds();
      await flushed();
      expect([heard, ctx.bridge.started.map((s) => s.worktree)]).toEqual([["author"], [null]]);
    }
  });

  it("warns once that T3 gave a thread on the tip a worktree, and says nothing of one started with a worktree", async () => {
    const ctx = await setup();
    ctx.bridge.everyThreadWorktree = true;
    const id = await seeded(ctx);
    const heard = heardBy(ctx);
    await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Make b 42.", mode: "worktree" });
    await ctx.server.service.idle();
    await flushed();
    expect(heard).toEqual([]);
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Bring it up to date.", mode: "tip" });
    await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Make b 43.", mode: "tip" });
    await ctx.server.service.idle();
    await flushed();
    expect([heard, ctx.bridge.started.map((s) => s.worktree === null)]).toEqual([["tip"], [false, true, true]]);
  });

  it("tells one finding of each class, so a thread on the tip does not hide a thread that only talks", async () => {
    const ctx = await setup();
    ctx.bridge.everyThreadWorktree = true;
    const id = await seeded(ctx);
    const heard = heardBy(ctx);
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Bring it up to date.", mode: "tip" });
    await ctx.server.service.idle();
    await ask(ctx, id);
    await ctx.server.service.idle();
    await flushed();
    expect(heard).toEqual(["tip", "ask"]);
    await dive(ctx, id);
    await oldThread(ctx, id, { scope: { kind: "item", item: ITEM }, message: "Make b 43.", mode: "tip" });
    await ctx.server.service.idle();
    await flushed();
    expect(heard).toEqual(["tip", "ask"]);
  });

  it("tells a window of both classes when one of each was found in the same moment", async () => {
    const ctx = await setup();
    ctx.bridge.everyThreadWorktree = true;
    const id = await seeded(ctx);
    await oldThread(ctx, id, { scope: { kind: "review", purpose: "general" }, message: "Bring it up to date.", mode: "tip" });
    await discuss(ctx, id);
    await ctx.server.service.idle();
    await flushed();
    const heard = heardBy(ctx);
    await flushed();
    expect(heard.sort()).toEqual(["disposable", "tip"]);
  });

  it("keeps a finding no window heard for the first window that listens, and tells no window after it", async () => {
    const ctx = await setup();
    ctx.bridge.everyThreadWorktree = true;
    const id = await seeded(ctx);
    await ask(ctx, id);
    await ctx.server.service.idle();
    await flushed();
    const first = heardBy(ctx);
    await flushed();
    const second = heardBy(ctx);
    await discuss(ctx, id);
    await ctx.server.service.idle();
    await flushed();
    expect([first, second]).toEqual([["ask"], []]);
  });

  it("says nothing while T3 runs every such thread in the project folder", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const heard = heardBy(ctx);
    for (const start of Object.values(starts)) await start(ctx, id);
    await ctx.server.service.idle();
    await flushed();
    expect([heard, ctx.bridge.started.length]).toEqual([[], 3]);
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
    await good(ui(ctx, "POST", base + "/workspace", { kind: "file", path, value: "all", fingerprint }));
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
    const author = "5a000000-0000-4000-8000-0000000000aa" as ThreadId;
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
    await good(ui(ctx, "POST", base(id) + "/workspace", { kind: "file", path, value: "all", fingerprint }));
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
  override readonly runtimeKind = "private";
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
    for (const file of state.files) await mark({ kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all" });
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
    for (const endpoint of ["chains", "discuss"]) {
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
    const external = await setup();
    const other = await seeded(external);
    expect((await bad(ui(external, "POST", "/v1/ui/reviews/" + other + "/imports", body))).message).toContain("private review");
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
