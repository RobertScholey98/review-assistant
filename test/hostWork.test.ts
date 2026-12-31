import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { AdvisoryService } from "../src/core/assessment/advisoryTypes";
import { ReviewSessions } from "../src/core/bridge/registry";
import { HOST_LOCK_FILE } from "../src/core/hostLockFile";
import { ReviewContext } from "../src/core/review/context";
import { Reviews } from "../src/core/reviews";
import { Store } from "../src/core/store";
import { ok, type AgentChoice, type NewReviewResult, type ProjectId, type Result, type ReviewId } from "../src/core/types";
import type { VerificationAction } from "../src/core/verification";
import { readCheckout as readForWrites } from "../src/core/coordination/checkout";
import { readCheckout as readForTests } from "../src/core/verification/checkout";
import { dbFile } from "../src/server/appData";
import { FakeRuntime } from "./fakeRuntime";
import { git, makeRepo, tempDir, until } from "./helpers";
import { agent, good, restarted, rows, seeded, serve, setup, stopServer, TestGit, ui, writerReview, type Ctx } from "./httpHarness";

/** A command that runs until it is stopped, written so that both `sh` and `cmd` take it. */
const FOREVER = 'node -e "setInterval(function(){}, 1000)"';
const FIVE_MINUTES = 5 * 60_000;

/** The services a test opened without the harness, which closes its own. */
const services = new Set<Reviews>();
afterEach(async () => {
  for (const service of services) await service.close();
  services.clear();
});

function read<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

const leases = (ctx: Ctx) => rows(ctx, "SELECT assignment_id, operation_id FROM coordination_lease");

/** A request for a change to the whole review, sent as the window sends it. The planner is left running. */
async function sendFix(ctx: Ctx, id: ReviewId): Promise<void> {
  const { service } = ctx.server;
  read(await service.startChain(id, { about: { kind: "review" }, text: "Rename the constant" }, "request"));
  read(await service.act(id, { kind: "send_round", operation: randomUUID(), batchToken: read(await service.view(id)).batchToken }));
}

/** The planner answers with the one request in a group of its own, and the service reads the answer. */
async function planned(ctx: Ctx): Promise<void> {
  const planner = ctx.bridge.started.findLast((start) => start.title === "Plan change requests");
  if (planner === undefined) throw new Error("no planner was started");
  ctx.bridge.finish(planner.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
}

/** A promise a test ends when it chooses. */
function held(): { readonly work: Promise<void>; readonly end: () => void } {
  let end = (): void => {};
  return { work: new Promise<void>((resolve) => (end = resolve)), end };
}

/** A registry on a store of its own with one review, and a read-only session in it that has finished. */
async function finishedReader(closed: () => boolean = () => false) {
  const store = new Store(join(tempDir("host-work-"), "reviews.db"));
  onTestFinished(() => store.close());
  const bridge = new FakeRuntime();
  const id = "r1" as ReviewId;
  const at = new Date().toISOString();
  const folder = tempDir("host-work-folder-");
  store.upsertProject({ id: "p1" as ProjectId, repoGit: join(folder, ".git"), repoPath: folder, name: "scratch" }, at);
  store.insertReview({ id, projectId: "p1" as ProjectId, title: "Review", base: "main", tip: "feature", createdAt: at, settledAt: null });
  const reader: AgentChoice = { provider: "codex", model: "example", effort: "low", access: "read-only" };
  const sessions = new ReviewSessions({ bridge, store, closed, changed: () => undefined, agent: () => ok(reader), at: () => new Date().toISOString() });
  const start = () => sessions.start(id, { agent: reader, cwd: folder, worktree: null, title: "Read", message: "Read the change." });
  const started = await start();
  if (started.kind !== "started") throw new Error(started.error);
  bridge.finish(started.thread);
  await sessions.poll();
  expect(sessions.active()).toBe(false);
  return { store, bridge, sessions, id, thread: started.thread, start };
}

/**
 * What SQLite answers in another process that asks for the lock on `file`: its error code, or "free". A connection in
 * this process would prove nothing, since SQLite keeps track of the locks its own process holds.
 */
function askedElsewhere(file: string): string {
  const script = 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1], { timeout: 0 });'
    + ' try { db.exec("BEGIN EXCLUSIVE"); console.log("free"); } catch (e) { console.log(e.errcode); } finally { db.close(); }';
  return execFileSync(process.execPath, ["-e", script, file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

describe("whether any work is active", () => {
  it("is false with nothing started, once everything has finished, and after the service has closed", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    await service.idle();
    expect(service.active()).toBe(false);

    const first = await writerReview(ctx, true);
    expect(service.active()).toBe(true);
    ctx.bridge.finish(first.thread);
    await service.pollAsks();
    await service.idle();
    expect(service.active()).toBe(false);

    await writerReview(ctx, true);
    expect(service.active()).toBe(true);
    await stopServer(ctx);
    expect(service.active()).toBe(false);
  });

  it("is true for a writer from the answer to New Review until its run has ended and been read", async () => {
    const ctx = await setup();
    const { bridge } = ctx;
    const { service } = ctx.server;
    onTestFinished(() => bridge.release());
    await service.idle();
    // Every change the service tells of is a moment where one thing that showed the work has handed over to the next.
    const told: boolean[] = [];
    const quiet = service.subscribe(() => told.push(service.active()));

    bridge.startMode = "hang";
    await good(ui(ctx, "POST", "/v1/ui/reviews", { path: ctx.repo.root, title: "Feature work", base: "main", tip: "feature", instructions: "" }));
    expect(service.active()).toBe(true);
    await until(() => bridge.held === 1, "the start to reach the runtime");
    expect(service.active()).toBe(true);

    bridge.startMode = "deliver";
    bridge.release();
    await service.idle();
    const { thread } = bridge.started[0]!;
    expect(service.active()).toBe(true);
    bridge.run(thread);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    bridge.request(thread, 1);
    await service.pollAsks();
    expect(read(await service.view(read(await service.list())[0]!.id)).sessions?.[0]).toMatchObject({ status: "blocked" });
    expect(service.active()).toBe(true);

    bridge.request(thread, 0);
    bridge.finish(thread);
    // The run has ended, and nothing here knows until it is read.
    expect(service.active()).toBe(true);
    quiet();
    expect(told.length).toBeGreaterThan(0);
    expect(told).not.toContain(false);
    await service.pollAsks();
    await service.idle();
    expect(leases(ctx)).toEqual([]);
    expect(service.active()).toBe(false);
  });

  it("is true for a round of fixes from Send until its writer has stopped", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const id = await seeded(ctx);
    expect(service.active()).toBe(false);

    await sendFix(ctx, id);
    expect(service.active()).toBe(true);
    await service.idle();
    expect(service.active()).toBe(true);
    await planned(ctx);
    const view = read(await service.view(id));
    expect(view.coordination?.assignments.map((a) => a.state)).toEqual(["working"]);
    expect(view.coordination?.leases).toMatchObject([{ holder: { kind: "assignment" }, state: "active" }]);
    expect(service.active()).toBe(true);

    ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread);
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
    expect(leases(ctx)).toEqual([]);
    expect(service.active()).toBe(false);
  });

  it("is false for an assignment that is held", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const id = await seeded(ctx);
    // A staged change keeps a writer out of the checkout, so the assignment waits for the user.
    ctx.repo.write("src/staged.ts", "export const staged = true;\n");
    git(ctx.repo.root, "add", "src/staged.ts");

    await sendFix(ctx, id);
    await service.idle();
    await planned(ctx);
    expect(read(await service.view(id)).coordination?.assignments.map((a) => a.state)).toEqual(["held"]);
    expect(leases(ctx)).toEqual([]);
    expect(service.active()).toBe(false);
  });

  it("is true for a read-only Ask, which holds no checkout", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const id = await seeded(ctx);

    read(await service.startChain(id, { about: { kind: "review" }, text: "Why is b 20 now?" }, "ask"));
    expect(service.active()).toBe(true);
    await service.idle();
    const asked = ctx.bridge.started.at(-1)!;
    expect(asked.agent?.access).toBe("read-only");
    expect(leases(ctx)).toEqual([]);
    expect(service.active()).toBe(true);

    ctx.bridge.finish(asked.thread, false, "The feature needs twenty of them.");
    await service.pollAsks();
    await service.idle();
    expect(service.active()).toBe(false);
  });

  it("is true for a writer whose state reads unknown, until the user says it stopped", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const { id, thread } = await writerReview(ctx, true);
    ctx.bridge.gone(thread);
    await service.pollAsks();
    await service.idle();
    const [held] = read(await service.view(id)).coordination!.leases;
    expect(held).toMatchObject({ session: id, state: "unknown" });
    expect(service.active()).toBe(true);

    read(await service.coordinate(id, { kind: "release_session", operation: held!.holder.id, confirmedStopped: true }));
    expect(service.active()).toBe(false);
  });

  it("is true for a running test, and false for a running application", { timeout: 60_000 }, async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    ctx.repo.write("package.json", JSON.stringify({ scripts: { test: FOREVER, dev: FOREVER } }));
    ctx.repo.commit("scripts");
    const { review } = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Scripts", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const verify = async (action?: VerificationAction) => read(await service.verify(review.id, action)).verification!;
    const plan = async (purpose: "test" | "service") => (await verify()).plans.find((p) => p.purpose === purpose)!;

    const dev = await plan("service");
    const started = await verify({ kind: "start_service", plan: dev.id, token: dev.token! });
    expect(started.service).toMatchObject({ state: { kind: "starting" } });
    expect(leases(ctx)).toEqual([]);
    expect(service.active()).toBe(false);

    const test = await plan("test");
    const running = await verify({ kind: "run_tests", plan: test.id, token: test.token! });
    const run = running.tests.find((t) => t.plan === test.id)!.run!;
    expect(run.outcome).toBe("running");
    expect(service.active()).toBe(true);

    await verify({ kind: "stop_tests", run: run.id });
    expect(service.active()).toBe(false);
    await verify({ kind: "stop_service", run: started.service!.run });
    expect(service.active()).toBe(false);
  });

  it("is true for a setup suggestion, and false once it is past its limit", async () => {
    const repo = makeRepo();
    repo.write("package.json", JSON.stringify({ scripts: { dev: "vite" } }));
    repo.commit("initialise");
    const home = tempDir("host-work-");
    const bridge = new FakeRuntime();
    let time = Date.now();
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined, now: () => new Date(time) });
    services.add(service);
    await service.idle();
    expect(service.active()).toBe(false);

    expect(read(await service.suggestSetup(repo.root)).state).toEqual({ kind: "working" });
    expect(service.active()).toBe(true);
    await service.idle();
    expect(bridge.started).toHaveLength(1);
    expect(service.active()).toBe(true);
    time += FIVE_MINUTES;
    expect(service.active()).toBe(true);
    // Nothing has asked for its answer, so nothing has stopped it. It is over all the same.
    time += 1;
    expect(service.active()).toBe(false);
  });

  it("is false for an app write an earlier process left behind, though its pid is a living process's", async () => {
    const ctx = await setup();
    await stopServer(ctx);
    // This process's parent stands in for whatever the system gave the old pid to.
    expect(() => process.kill(process.ppid, 0)).not.toThrow();
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      const at = new Date().toISOString();
      const reason = "Edit src/app.ts";
      const { lastInsertRowid } = db.prepare("INSERT INTO coordination_operation(checkout, reason, token, pid, state, started_at) VALUES (?, ?, ?, ?, 'running', ?)").run(ctx.repo.root, reason, randomUUID(), process.ppid, at);
      db.prepare("INSERT INTO coordination_lease(checkout, operation_id, reason, since) VALUES (?, ?, ?, ?)").run(ctx.repo.root, lastInsertRowid, reason, at);
    } finally {
      db.close();
    }
    const again = { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
    await again.server.service.idle();
    // The start-up check frees a write whose process is gone, so one that is still here was taken for a living writer's.
    expect(leases(again)).toHaveLength(1);
    expect(again.server.service.active()).toBe(false);
  });

  it("is true for a read-only session while a start or a message is on its way to the runtime", async () => {
    const store = new Store(join(tempDir("host-work-"), "reviews.db"));
    onTestFinished(() => store.close());
    const bridge = new FakeRuntime();
    onTestFinished(() => bridge.release());
    const id = "r1" as ReviewId;
    const at = new Date().toISOString();
    const folder = tempDir("host-work-folder-");
    store.upsertProject({ id: "p1" as ProjectId, repoGit: join(folder, ".git"), repoPath: folder, name: "scratch" }, at);
    store.insertReview({ id, projectId: "p1" as ProjectId, title: "Review", base: "main", tip: "feature", createdAt: at, settledAt: null });
    const reader: AgentChoice = { provider: "codex", model: "example", effort: "low", access: "read-only" };
    // Nothing tracks these calls, as nothing tracks a reader that the poller starts again.
    const sessions = new ReviewSessions({ bridge, store, closed: () => false, changed: () => undefined, agent: () => ok(reader), at: () => new Date().toISOString() });
    expect(sessions.active()).toBe(false);

    bridge.startMode = "hang";
    const starting = sessions.start(id, { agent: reader, cwd: folder, worktree: null, title: "Read", message: "Read the change." });
    await until(() => bridge.held === 1, "the start to reach the runtime");
    expect(sessions.list(id)).toEqual([]);
    expect(sessions.active()).toBe(true);
    bridge.startMode = "deliver";
    bridge.release();
    const started = await starting;
    if (started.kind !== "started") throw new Error(started.error);
    expect(sessions.active()).toBe(true);
    bridge.finish(started.thread);
    await sessions.poll();
    expect(sessions.active()).toBe(false);

    bridge.sendMode = "hang";
    const sending = sessions.send(id, started.thread, "And the tests?");
    await until(() => bridge.held === 1, "the message to reach the runtime");
    expect(sessions.active()).toBe(true);
    bridge.sendMode = "deliver";
    bridge.release();
    expect((await sending).kind).toBe("sent");
    expect(sessions.active()).toBe(true);
    bridge.finish(started.thread);
    await sessions.poll();
    expect(store.coordination.leases()).toEqual([]);
    expect(sessions.active()).toBe(false);
  });

  it("is false while the start-up sweep of old source copies is still under way", async () => {
    const home = tempDir("host-work-");
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge: new FakeRuntime(), log: () => undefined });
    services.add(service);
    let idle = false;
    const rested = service.idle().then(() => {
      idle = true;
    });
    // The sweep reads a folder, which can't answer before the event loop turns. Everything else a start tracks is over
    // within these microtasks.
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    expect([service.active(), idle]).toEqual([false, false]);
    await rested;
    expect(service.active()).toBe(false);
  });

  it("waits for upkeep before it reads idle, and never counts it as work", async () => {
    const ctx = new ReviewContext({ dbPath: join(tempDir("host-work-"), "reviews.db") });
    onTestFinished(() => {
      ctx.close();
      ctx.store.close();
    });
    const held = (): { readonly work: Promise<void>; readonly end: () => void } => {
      let end = (): void => {};
      return { work: new Promise<void>((resolve) => (end = resolve)), end };
    };
    let idle = false;
    const rested = async (): Promise<void> => {
      idle = false;
      await ctx.idle();
      idle = true;
    };

    const sweep = held();
    ctx.track(sweep.work, true);
    const afterSweep = rested();
    await new Promise((resolve) => setImmediate(resolve));
    expect([ctx.working, idle]).toEqual([false, false]);
    sweep.end();
    await afterSweep;

    const launch = held();
    ctx.track(launch.work);
    const afterLaunch = rested();
    await new Promise((resolve) => setImmediate(resolve));
    expect([ctx.working, idle]).toEqual([true, false]);
    launch.end();
    await afterLaunch;
    expect(ctx.working).toBe(false);
  });
});

describe("a close in the middle of work", () => {
  /** The stored work is taken up by the next start, which sends its writer. */
  async function goesOn(ctx: Ctx, id: ReviewId, sessions: number): Promise<void> {
    const again = await restarted(ctx);
    await again.server.service.pollAsks();
    await again.server.service.idle();
    expect(read(await again.server.service.view(id)).coordination?.assignments.map((a) => a.state)).toEqual(["working"]);
    expect(ctx.bridge.started).toHaveLength(sessions + 1);
  }

  it("starts no session for an answer that arrives after it, and the stored work goes on when the service opens again", async () => {
    const ctx = await setup();
    const { bridge } = ctx;
    const { service } = ctx.server;
    const id = await seeded(ctx);
    await sendFix(ctx, id);
    await service.idle();
    const planner = bridge.started.at(-1)!;
    expect(planner.title).toBe("Plan change requests");
    bridge.finish(planner.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
    const sessions = bridge.started.length;

    // The planner's run has ended, and its answer is on the way when the host decides to stop.
    const answer = bridge.answer.bind(bridge);
    const paused = held();
    let asked = 0;
    bridge.answer = async (thread, run) => {
      asked += 1;
      await paused.work;
      return answer(thread, run);
    };
    const reading = service.pollAsks();
    await until(() => asked === 1, "the planner's answer to be asked for");
    const closing = service.close();
    expect(service.active()).toBe(false);
    paused.end();
    await reading;
    await service.idle();
    await closing;
    expect(bridge.started).toHaveLength(sessions);
    expect(leases(ctx)).toEqual([]);

    bridge.answer = answer;
    await goesOn(ctx, id, sessions);
  });

  it("doesn't fail a send whose writer it kept from starting, which goes on when the service opens again", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const { bridge } = ctx;
    const { service } = ctx.server;
    const id = await seeded(ctx);
    await sendFix(ctx, id);
    await service.idle();
    bridge.finish(bridge.started.at(-1)!.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
    const sessions = bridge.started.length;

    // The planner's answer is stored, and git is asked about the checkout its writer would get.
    const paused = reader.holdNext();
    const reading = service.pollAsks();
    await paused.asked;
    expect(rows(ctx, "SELECT state FROM reader_job")).toEqual([{ state: "answered" }]);
    expect(service.active()).toBe(false);
    const closing = service.close();
    paused.letGo();
    await reading;
    await closing;
    expect(bridge.started).toHaveLength(sessions);
    expect(rows(ctx, "SELECT state, problem FROM accepted_send")).toEqual([{ state: "planning", problem: null }]);

    await goesOn(ctx, id, sessions);
  });

  it("runs no test whose checkout was still being read", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const { service } = ctx.server;
    ctx.repo.write("package.json", JSON.stringify({ scripts: { test: "echo ran > ran.txt" } }));
    ctx.repo.commit("scripts");
    const { review } = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Scripts", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const plan = read(await service.verify(review.id)).verification!.plans.find((p) => p.purpose === "test")!;

    const paused = reader.holdNext();
    const running = service.verify(review.id, { kind: "run_tests", plan: plan.id, token: plan.token! }).then(() => undefined, () => undefined);
    await paused.asked;
    const closing = service.close();
    paused.letGo();
    await running;
    await closing;
    // A run is written down before its command starts, and the close waits for one that did.
    expect(rows(ctx, "SELECT id FROM verification_run")).toEqual([]);
    expect(existsSync(join(ctx.repo.root, "ran.txt"))).toBe(false);
  });

  it("keeps a start and a message from the runtime, and says that the app is closing", async () => {
    let closed = false;
    const { bridge, sessions, id, thread, start } = await finishedReader(() => closed);
    const tried = bridge.tried.length;
    closed = true;
    expect(await start()).toEqual({ kind: "failed", error: "revdoc is closing." });
    expect(bridge.tried).toHaveLength(tried);
    expect(await sessions.send(id, thread, "And the tests?")).toEqual({ kind: "failed", error: "revdoc is closing." });
    expect(bridge.sent).toEqual([]);
    expect(sessions.active()).toBe(false);
  });
});

describe("closing the service", () => {
  /** SQLite removes a database's write-ahead log when its last connection closes. */
  const open = (db: string): boolean => existsSync(`${db}-wal`);
  const advisory = (close: () => void): AdvisoryService => ({ handle: async () => ok({}), close });

  it("leaves no store open when the advisory service can't be made", () => {
    const home = tempDir("host-work-");
    const db = join(home, "reviews.db");
    const options = { dbPath: db, blobsDir: join(home, "images"), bridge: new FakeRuntime(), log: () => undefined };
    const service = Reviews.open(options);
    expect(open(db)).toBe(true);
    void service.close();
    expect(open(db)).toBe(false);

    expect(() => Reviews.open({ ...options, advisory: () => { throw new Error("no advisory"); } })).toThrow("no advisory");
    expect(open(db)).toBe(false);
  });

  it("leaves no store open when the service is built and then can't take up what the last run left", async () => {
    const ctx = await setup();
    onTestFinished(() => ctx.bridge.release());
    // A thread the app closed on while it was starting, which the next start writes down as failed.
    ctx.bridge.startMode = "hang";
    read(await ctx.server.service.createReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: ctx.repo.root }));
    await until(() => ctx.bridge.held === 1, "the start to reach the runtime");
    await stopServer(ctx);
    const db = dbFile(ctx.home);
    const edit = new DatabaseSync(db);
    try {
      edit.exec("CREATE TRIGGER refused BEFORE UPDATE ON thread BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    } finally {
      edit.close();
    }
    expect(open(db)).toBe(false);

    expect(() => Reviews.open({ dbPath: db, blobsDir: join(ctx.home, "images"), bridge: ctx.bridge, log: () => undefined })).toThrow("the disk is full");
    expect(open(db)).toBe(false);
  });

  it("leaves no store open when the service can't be built on what the last run left", async () => {
    const ctx = await setup();
    await stopServer(ctx);
    const db = dbFile(ctx.home);
    const edit = new DatabaseSync(db);
    try {
      // A session whose start was under way when the app closed, which building the service writes down as unknown.
      const { lastInsertRowid } = edit.prepare("INSERT INTO coordination_operation(checkout, reason, token, pid, state, started_at, session_state, review_id) VALUES (?, 'session', ?, 1, 'running', ?, 'sending', 'r1')").run(ctx.repo.root, randomUUID(), new Date().toISOString());
      edit.prepare("INSERT INTO coordination_lease(checkout, operation_id, reason, since) VALUES (?, ?, 'session', ?)").run(ctx.repo.root, lastInsertRowid, new Date().toISOString());
      edit.exec("CREATE TRIGGER refused BEFORE UPDATE ON coordination_operation BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    } finally {
      edit.close();
    }
    expect(open(db)).toBe(false);
    const options = { dbPath: db, blobsDir: join(ctx.home, "images"), bridge: ctx.bridge, log: () => undefined };
    expect(() => Reviews.open(options)).toThrow("the disk is full");
    expect(open(db)).toBe(false);
    expect(() => Reviews.open({ ...options, advisory: () => advisory(() => { throw new Error("the advisory service broke"); }) })).toThrow("the disk is full");
    expect(open(db)).toBe(false);
  });

  it("closes the rest and the store when the advisory service's close throws, and rejects with its error", async () => {
    const home = tempDir("host-work-");
    const db = join(home, "reviews.db");
    let closes = 0;
    const service = Reviews.open({
      dbPath: db, blobsDir: join(home, "images"), bridge: new FakeRuntime(), log: () => undefined,
      advisory: () => advisory(() => {
        closes += 1;
        throw new Error("the advisory service broke");
      }),
    });
    await service.idle();
    expect(open(db)).toBe(true);

    const closing = service.close();
    expect(service.close()).toBe(closing);
    // The store is closed by the time the call returns, as it always was.
    expect(open(db)).toBe(false);
    await expect(closing).rejects.toThrow("the advisory service broke");
    expect(service.close()).toBe(closing);
    expect(closes).toBe(1);
    expect(service.active()).toBe(false);
  });

  it("marks the context closed and drops its listeners though the advisory service's close throws", async () => {
    const db = join(tempDir("host-work-"), "reviews.db");
    const ctx = new ReviewContext({ dbPath: db, advisory: () => advisory(() => { throw new Error("the advisory service broke"); }) });
    onTestFinished(() => ctx.store.close());
    let heard = 0;
    ctx.subscribe(() => (heard += 1));
    ctx.emit({ kind: "reviews" });
    await Promise.resolve();
    expect(heard).toBe(1);

    expect(() => ctx.close()).toThrow("the advisory service broke");
    expect(ctx.closed).toBe(true);
    ctx.emit({ kind: "reviews" });
    await Promise.resolve();
    expect(heard).toBe(1);
  });
});

describe("a review home inside a checkout the app reads", () => {
  it("keeps its lock through both scans of the checkout", async () => {
    const repo = makeRepo();
    repo.write("README.md", "# scratch\n");
    repo.commit("initialise");
    const home = join(repo.root, "home");
    mkdirSync(home);
    const file = join(home, HOST_LOCK_FILE);
    const lock = new DatabaseSync(file, { timeout: 0 });
    onTestFinished(() => lock.close());
    lock.exec("BEGIN EXCLUSIVE");
    expect(askedElsewhere(file)).toBe("5");

    // Each scan does meet the file, as one that nothing tracks. One reads for the tests, the other for the app's writes.
    const name = `home/${HOST_LOCK_FILE}`;
    expect([...(await readForTests(repo.root)).changed]).toContain(name);
    expect(askedElsewhere(file)).toBe("5");
    expect(Object.keys((await readForWrites(repo.root)).dirty)).toContain(name);
    expect(askedElsewhere(file)).toBe("5");
  });

  it("still reads a file of the project's own that has the lock's name", async () => {
    const repo = makeRepo();
    repo.write("README.md", "# scratch\n");
    repo.commit("initialise");
    mkdirSync(join(repo.root, "fixtures"));
    const seen = new Set<string>();
    for (const text of ["", "one", "two"]) {
      writeFileSync(join(repo.root, "fixtures", HOST_LOCK_FILE), text);
      seen.add((await readForTests(repo.root)).revision.inputs);
    }
    expect(seen.size).toBe(3);
  });
});
