import { localSignature } from "../src/server/authoring";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, expect } from "vitest";
import { Git, type Repo, type Worktree } from "../src/core/git";
import { dbFile, readApi } from "../src/server/appData";
import type { OpenEditor } from "../src/server/editor";
import { startServer, type RunningServer } from "../src/server/index";
import type {
  AgentContext,
  CommitResult,
  FileChange,
  GitState,
  ItemView,
  NewReviewResult,
  RepoInfo,
  Result,
  ReviewId,
  ReviewView,
  UserAction,
  ThreadId,
  ThreadMode,
  ThreadN,
  ThreadScope,
  TrailedCommit,
  WireFile,
} from "../src/core/types";
import { threadBranch, threadTitle } from "../src/core/machines";
import { FakeRuntime } from "./fakeRuntime";
import { disposeTemps, git, makeReviewedRepo, sha256, tempDir, type TestRepo } from "./helpers";

/** `logged` takes each line the service logs. */
export type Ctx = { repo: TestRepo; home: string; bridge: FakeRuntime; logged: string[]; server: RunningServer; agentToken: string; url: string };

/** What the window asked VS Code to open, in order. A test that runs no editor never starts one. */
export const edited: { folder: string; files: readonly string[] }[] = [];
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
export function gate(): Held & { readonly wait: () => Promise<void> } {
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
export class TestGit extends Git {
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

  /**
   * Runs `move` at the end of the `nth` look, counted from now, that resolves the comparison and looks the checkout up at
   * the same time. Git has answered both by then, as things were before the move, and the second answer is held until the
   * move is made. `moved` says whether that has happened.
   */
  moveAtEndOf(nth: number, move: () => void): { readonly moved: boolean } {
    const [state, worktrees] = [this.state.bind(this), this.worktrees.bind(this)];
    const seen = { moved: false };
    const resolved = gate();
    let states = 0;
    let lookups = 0;
    this.state = async (...args) => {
      const turn = ++states;
      const read = await state(...args);
      if (turn === nth) resolved.letGo();
      return read;
    };
    this.worktrees = async (...args) => {
      const turn = ++lookups;
      const read = await worktrees(...args);
      if (turn === nth) {
        await resolved.wait();
        move();
        seen.moved = true;
      }
      return read;
    };
    return seen;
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

export async function setup(reader?: Git, bridge = new FakeRuntime(), sharedCase = false, advisory?: import("../src/core/review/context").AdvisoryFactory): Promise<Ctx> {
  const repo = makeReviewedRepo();
  const home = tempDir("review-home-");
  // T3 makes a worktree's branch when it starts the thread; the fake does the same so git has something to read.
  bridge.onStart = (input) => {
    if (input.worktree !== null) git(input.cwd, "branch", input.worktree.branch, input.worktree.base);
  };
  const logged: string[] = [];
  return { repo, home, bridge, logged, ...(await serve(home, bridge, logged, reader, sharedCase, advisory)) };
}

/** With no `logged`, the server is given no log and keeps its own, as the app does. */
export async function serve(home: string, bridge: FakeRuntime, logged: string[] | null, reader?: Git, sharedCase = false, advisory?: import("../src/core/review/context").AdvisoryFactory): Promise<Pick<Ctx, "server" | "agentToken" | "url">> {
  const server = await startServer({ home, bridge, git: reader, sharedCase, advisory, trackerMs: 0, openEditor: editor, log: logged === null ? undefined : (line) => logged.push(line) });
  open.push(server);
  const api = readApi(home);
  if (api === null) throw new Error("the server wrote no api.json");
  return { server, agentToken: api.agentToken, url: `http://127.0.0.1:${server.port}` };
}

export async function stopServer(ctx: Ctx) {
  // A context stopped before is no longer listed. splice(-1) would drop a server that is still open, and nothing would
  // close it or release its home's lock.
  const at = open.indexOf(ctx.server);
  if (at !== -1) open.splice(at, 1);
  await ctx.server.close();
}

/** The app closed and started again on the same data, with nothing read yet. */
export async function restarted(ctx: Ctx): Promise<Ctx> {
  await stopServer(ctx);
  return { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
}

export async function call<T>(ctx: Ctx, token: string, method: "GET" | "POST" | "DELETE", path: string, body?: unknown, proof?: string): Promise<{ status: number; result: Result<T> }> {
  // Each call has a connection of its own. The fixtures run git synchronously, which holds up the server too, since it is
  // in this process. After six seconds of that, Node 24 sends the next call on a connection the server then closes as idle.
  const res = await fetch(`${ctx.url}${path}`, {
    method,
    headers: { connection: "close", authorization: `Bearer ${token}`, ...(proof && { "x-review-grant": proof }), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}
/** Existing single-operation fixtures pull just before writing. Race tests supply their own
 * captured basis. Use call() for raw wire / missing grant / old client tests. */
export async function agent<T>(ctx: Ctx, method: "GET" | "POST", path: string, body?: unknown) {
  if (method === "GET") return call<T>(ctx, ctx.agentToken, method, path);
  const match = /^\/v1\/agent\/reviews\/([^/]+)\/(commit|validate|remove)$/.exec(path);
  if (match && body && typeof body === "object" && !("basis" in body)) {
    const pull = await ctx.server.service.pull(match[1] as ReviewId, []);
    if (pull.ok) body = { ...body, basis: pull.data.basis };
  }
  const thread = (body as { thread?: ThreadId })?.thread;
  const grant = thread && ctx.bridge.grant(thread);
  const proof = grant ? "fake-" + grant.run : localSignature(ctx.home, path, body);
  return call<T>(ctx, ctx.agentToken, method, path, body, proof);
}
export const ui = <T>(ctx: Ctx, method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => call<T>(ctx, ctx.server.uiToken, method, path, body);

export async function good<T>(pending: Promise<{ status: number; result: Result<T> }>): Promise<T> {
  const { result } = await pending;
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}${"issues" in result.error ? `\n${result.error.issues.map((i) => `${i.file}: ${i.message}`).join("\n")}` : ""}`);
  return result.data;
}
export async function bad(pending: Promise<{ status: number; result: Result<unknown> }>): Promise<{ status: number; code: string; message: string }> {
  const { status, result } = await pending;
  if (result.ok) throw new Error("expected the request to be refused");
  return { status, code: result.error.code, message: result.error.message };
}

/** `review context` from a thread. */
export const contextOf = (ctx: Ctx, id: ReviewId, thread: ThreadId) => good(agent<AgentContext>(ctx, "GET", `/v1/agent/reviews/${id}/context?thread=${thread}`));
export async function displayed(ctx: Ctx, id: ReviewId, chain: number) {
  const current = await view(ctx, id);
  const expected = [...current.chains, ...current.itemChains].find(c => c.n === chain)?.expected;
  if (!expected) throw new Error("Missing conversation " + chain);
  return expected;
}

export async function act(ctx: Ctx, id: ReviewId, action: UserAction) {
  if (action.kind === "retry_round" && !action.expected) {
    const round = action.round;
    action = { ...action, expected: (await view(ctx,id)).coordination?.assignments.filter(a => a.round === round).flatMap(a => a.expected ?? []) };
  }
  if ((action.kind === "approve" || action.kind === "unapprove") && action.expected === undefined) {
    const idOfItem = action.item;
    const row = (await view(ctx, id)).items.find(item => item.id === idOfItem);
    action = { ...action, expected: row?.decisionToken, ...(action.kind === "approve" && { confirmed: row?.reviewCheck?.token }) };
  }
  return good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action));
}
export const view = (ctx: Ctx, id: ReviewId) => good(ui<ReviewView>(ctx, "GET", `/v1/ui/reviews/${id}`));
export const itemView = (ctx: Ctx, id: ReviewId, item: string) => good(ui<ItemView>(ctx, "GET", `/v1/ui/reviews/${id}/items/${item}`));
/** What the window is told when it posts an action the service refuses. */
export const refused = (ctx: Ctx, id: ReviewId, action: Record<string, unknown>) => bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action));
/** Rows read straight from the database, where what no route answers can be seen. */
export function rows(ctx: Ctx, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(dbFile(ctx.home), { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
/** Looks at git now, as the tracker's tick and the window's check do. */
export async function refresh(ctx: Ctx, id: ReviewId): Promise<ReviewView> {
  await ctx.server.service.tick();
  return act(ctx, id, { kind: "check" });
}

/**
 * A thread as an earlier version started it from the overview, an item or Update all, which nothing in the window
 * starts now. Seed its recorded state without starting a session.
 */
export async function oldThread(ctx: Ctx, id: ReviewId, thread: { readonly scope: ThreadScope; readonly message: string; readonly mode: ThreadMode; readonly settles?: boolean }): Promise<ReviewView> {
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

export async function uploadImage(ctx: Ctx, bytes: Buffer, mime = "image/png"): Promise<string> {
  const hash = sha256(bytes);
  const res = await fetch(`${ctx.url}/v1/agent/blobs/${hash}`, { method: "POST", headers: { authorization: `Bearer ${ctx.agentToken}`, "content-type": mime, "x-review-grant": localSignature(ctx.home, "/v1/agent/blobs/" + hash, bytes) }, body: new Uint8Array(bytes) });
  expect(((await res.json()) as Result<unknown>).ok).toBe(true);
  return hash;
}

export const manifest = (
  id: string,
  chapters = [{ n: 1, title: "Core", blurb: "The app's own code." }, { n: 2, title: "Docs", blurb: "What is written down." }],
  items: string[] = [],
  extra: Record<string, unknown> = {},
): WireFile => ({
  text: JSON.stringify({ format: 1, review: id, chapters, items, ...extra }),
});
/** An item as an agent writes one, with a why and a line on why nothing shows it, unless `fields` say otherwise. */
export const itemJson = (fields: Record<string, unknown>): WireFile => ({ text: JSON.stringify({ chapter: 1, summary: "What changed.", why: "It is the smallest change that does it.", noEvidence: "A test fixture has nothing to show.", ...fields }) });

/** The PR description a seeded review's agent writes. */
export const PR = { title: "Grow the constants and rename the helper", body: "The app gains a fourth constant, and the helper's file has a clearer name.\n\nChecked with `npm test`." };

/** What a commit or an import of a review with items and no PR description warns, as `[code, severity, file, pointer, message]`. */
export const NO_PR = ["no_pr_description", "warning", "review.json", "/pr", "the review has items and no PR description; write review.json's pr last, from what the items say"];

export const CONSTANTS = { title: "Constants grow a fourth", files: ["src/app.ts", "src/added.ts"], visible: true, steps: { setup: null, do: ["Open the settings page."], see: "Four constants." } };
export const RENAME = { title: "The helper's file is renamed", files: ["src/new-name.ts"] };

/** A review of `feature` against `main` with two items, written by an agent with no thread. */
export async function writerReview(ctx: Ctx, running = false) {
  const result = await ctx.server.service.createReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: ctx.repo.root });
  if (!result.ok) throw new Error(result.error.message);
  await ctx.server.service.idle();
  const thread = ctx.bridge.started.at(-1)!.thread;
  if (running) return { id: result.data.review, thread };
  ctx.bridge.finish(thread);
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
  return { id: result.data.review, thread };
}
export async function seeded(ctx: Ctx, thread: ThreadId | null = null): Promise<ReviewId> {
  const id = thread ? (await writerReview(ctx, true)).id :
    (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
  await good(
    agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread,
      files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }), "items/app-constants/item.json": itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
    }),
  );
  if (thread) {
    ctx.bridge.finish(thread);
    await ctx.server.service.pollAsks();
    await ctx.server.service.idle();
  }
  return id;
}
