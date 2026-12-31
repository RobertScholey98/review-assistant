import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createPrivateRuntime } from "../src/core/bridge/private";
import { ReviewSessions } from "../src/core/bridge/registry";
import { QUIET_POLLS } from "../src/core/machines";
import { Reviews } from "../src/core/reviews";
import { Store } from "../src/core/store";
import { ok, type AgentChoice, type ProjectId, type Result, type ReviewId, type SendResult, type ThreadId } from "../src/core/types";
import { FakeRuntime } from "./fakeRuntime";
import { git, makeRepo, tempDir, until } from "./helpers";
import { rows, setup, writerReview, type Ctx } from "./httpHarness";

const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;
/** Longer than any time the app ever counted a session for without asking after it. */
const LONG = 3 * 60 * MINUTE;
/** An error the runtime gives before anything is sent, so no session can have begun. */
const NEVER_SENT = "Private runtime is unavailable";
/** What a call says whose reply was lost, which may have got through all the same. */
const LOST_REPLY = "t3 did not answer within 15 s";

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

/**
 * Moves `performance.now()` on, which is the clock a session in doubt is timed on. The real time still passes under it,
 * so a test steps to either side of a limit and never onto it.
 */
function clock(): { readonly pass: (ms: number) => void } {
  const real = performance.now.bind(performance);
  let ahead = 0;
  const spy = vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
  onTestFinished(() => spy.mockRestore());
  return { pass: (ms) => void (ahead += ms) };
}

/** The reviewed repo with its tip checked out nowhere, so a writer gets a worktree of its own and holds no checkout. */
function tipNowhere(ctx: Ctx): void {
  git(ctx.repo.root, "checkout", "-q", "main");
}

const newReview = (ctx: Ctx) => ctx.server.service.createReview({ title: "Feature work", base: "main", tip: "feature", instructions: "", path: ctx.repo.root });

/** A registry on a store of its own with one review, and a read-only session in it. Its first run has completed unless `end` says otherwise. */
async function reader(end: (bridge: FakeRuntime, thread: ThreadId) => void = (bridge, thread) => bridge.finish(thread)) {
  const store = new Store(join(tempDir("host-doubt-"), "reviews.db"));
  onTestFinished(() => store.close());
  const bridge = new FakeRuntime();
  const id = "r1" as ReviewId;
  const at = new Date().toISOString();
  const folder = tempDir("host-doubt-folder-");
  store.upsertProject({ id: "p1" as ProjectId, repoGit: join(folder, ".git"), repoPath: folder, name: "scratch" }, at);
  store.insertReview({ id, projectId: "p1" as ProjectId, title: "Review", base: "main", tip: "feature", createdAt: at, settledAt: null });
  const agent: AgentChoice = { provider: "codex", model: "example", effort: "low", access: "read-only" };
  const sessions = new ReviewSessions({ bridge, store, closed: () => false, changed: () => undefined, agent: () => ok(agent), at: () => new Date().toISOString() });
  const started = await sessions.start(id, { agent, cwd: folder, worktree: null, title: "Read", message: "Read the change." });
  if (started.kind !== "started" || !started.run) throw new Error(started.kind === "failed" ? started.error : "The start named no run.");
  end(bridge, started.thread);
  return { bridge, sessions, id, thread: started.thread, run: started.run };
}

/**
 * A writer with a worktree of its own, so no lease, that the readings have just given up on: the runtime cancelled its
 * run to start again, and the first try at carrying on failed. The runtime tries again by itself.
 */
async function givenUp(ctx: Ctx) {
  const { bridge } = ctx;
  const { service } = ctx.server;
  tipNowhere(ctx);
  const { id, thread } = await writerReview(ctx, true);
  const session = async () => read(await service.view(id)).sessions?.[0];
  const first = bridge.grant(thread)!.run;
  bridge.end(thread, "cancelled", null, true);
  bridge.begin(thread, "continuation", first);
  bridge.end(thread, "failed", null, true);
  for (let reading = 1; reading < QUIET_POLLS; reading += 1) await service.pollAsks();
  await service.idle();
  expect(await session()).toMatchObject({ status: "running" });
  await service.pollAsks();
  await service.idle();
  // No reading of its row goes on, and it holds no checkout that would speak for it.
  expect(await session()).toMatchObject({ status: "unknown" });
  expect(leases(ctx)).toEqual([]);
  expect(service.active()).toBe(true);
  return { thread, session };
}

describe("a writer whose start lost its reply, with no checkout held for it", () => {
  /** Leaves a review whose writer's start reported a failure, and no thread, row or lease here to say that it runs. */
  async function lostStart(ctx: Ctx, mode: FakeRuntime["startMode"]): Promise<void> {
    const { service } = ctx.server;
    await service.idle();
    tipNowhere(ctx);
    ctx.bridge.startMode = mode;
    read(await newReview(ctx));
    await service.idle();
    expect(leases(ctx)).toEqual([]);
    expect(read(await service.view(read(await service.list())[0]!.id)).sessions ?? []).toEqual([]);
  }

  it("counts for as long as the writer runs once a poll has found it, and no longer", async () => {
    const ctx = await setup();
    const { bridge } = ctx;
    const { service } = ctx.server;
    const time = clock();
    await lostStart(ctx, "deliver_then_fail");
    expect(bridge.started).toHaveLength(1);
    const { thread } = bridge.started[0]!;
    expect(bridge.started[0]!.worktree).not.toBeNull();
    expect(service.active()).toBe(true);

    await service.pollAsks();
    time.pass(11 * MINUTE);
    expect(service.active()).toBe(true);
    time.pass(LONG);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    bridge.request(thread, 1);
    await service.pollAsks();
    expect(service.active()).toBe(true);

    bridge.request(thread, 0);
    bridge.finish(thread);
    // It has ended, and nothing here knows until it is asked after.
    expect(service.active()).toBe(true);
    await service.pollAsks();
    expect(service.active()).toBe(false);
    expect(bridge.started).toHaveLength(1);
  });

  it("counts for the ten minutes alone when the writer the poll found ended within them", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const time = clock();
    await lostStart(ctx, "deliver_then_fail");
    await service.pollAsks();
    ctx.bridge.finish(ctx.bridge.started[0]!.thread);
    await service.pollAsks();
    // Another start may be the one in doubt, so the time still counts.
    expect(service.active()).toBe(true);
    time.pass(9 * MINUTE);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    time.pass(MINUTE);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("finds the writer though the first poll comes after the ten minutes", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const time = clock();
    await lostStart(ctx, "deliver_then_fail");
    time.pass(LONG);
    // The time is over, and nothing has looked for the writer yet. A stop that comes now would cut it off.
    expect(service.active()).toBe(true);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    ctx.bridge.finish(ctx.bridge.started[0]!.thread);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("counts for ten minutes when the start never began a session", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const time = clock();
    // The runtime doesn't answer, which says nothing of whether it took the start.
    await lostStart(ctx, "fail");
    expect(ctx.bridge.started).toEqual([]);
    expect(service.active()).toBe(true);
    await service.pollAsks();
    time.pass(9 * MINUTE);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    time.pass(MINUTE);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("doesn't count after a start that was never sent", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    // The runtime knows no project here, and refuses before it makes a thread.
    ctx.bridge.projects = [];
    await lostStart(ctx, "deliver");
    expect(ctx.bridge.tried).toHaveLength(1);
    expect(ctx.bridge.started).toEqual([]);
    expect(service.active()).toBe(false);
  });
});

describe("a stopped session the readings gave up on, with no checkout held for it", () => {
  it("counts while the runtime may carry it on and while it does, and stops counting once that has ended", async () => {
    const ctx = await setup();
    const { bridge } = ctx;
    const { service } = ctx.server;
    const time = clock();
    const { thread, session } = await givenUp(ctx);

    time.pass(LONG);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    bridge.begin(thread, "third", "continuation");
    await service.pollAsks();
    expect(service.active()).toBe(true);
    time.pass(LONG);
    await service.pollAsks();
    expect(service.active()).toBe(true);

    bridge.finish(thread);
    await service.pollAsks();
    expect(service.active()).toBe(false);
    // What the window shows of it is as it was.
    expect(await session()).toMatchObject({ status: "unknown" });
  });

  it("stops counting as soon as the run that carried on has ended, with no time to wait out", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const { thread } = await givenUp(ctx);
    ctx.bridge.begin(thread, "third", "continuation");
    await service.pollAsks();
    expect(service.active()).toBe(true);
    ctx.bridge.finish(thread);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("stops counting as soon as the runtime decides against carrying it on", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const { thread } = await givenUp(ctx);
    await service.pollAsks();
    expect(service.active()).toBe(true);
    ctx.bridge.abandon(thread);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("counts for as long as the runtime can't be reached", async () => {
    const ctx = await setup();
    const { bridge } = ctx;
    const { service } = ctx.server;
    const time = clock();
    const { thread } = await givenUp(ctx);
    const reading = bridge.statuses.get(thread)!;
    bridge.unreachable(thread);
    time.pass(LONG);
    await service.pollAsks();
    expect(service.active()).toBe(true);

    bridge.statuses.set(thread, reading);
    bridge.abandon(thread);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("stops counting when the runtime no longer has the thread", async () => {
    const ctx = await setup();
    const { service } = ctx.server;
    const { thread } = await givenUp(ctx);
    ctx.bridge.gone(thread);
    await service.pollAsks();
    expect(service.active()).toBe(false);
  });

  it("doesn't count for ever when the runtime no longer lists its run", async () => {
    // The session stopped without an answer, and ten newer runs have since pushed its run off the runtime's list.
    const { bridge, sessions, id, thread, run } = await reader((runtime, started) => {
      runtime.end(started, "failed", null);
      for (let later = 1; later <= 10; later += 1) {
        runtime.begin(started, `later-${later}`);
        runtime.end(started, "interrupted", null);
      }
    });
    expect(await bridge.answer(thread, run)).toMatchObject({ ok: false, error: { code: "not_found" } });
    for (let reading = 1; reading < QUIET_POLLS; reading += 1) await sessions.poll();
    expect(sessions.list(id)[0]).toMatchObject({ status: "running" });
    expect(sessions.active()).toBe(true);
    await sessions.poll();
    expect(sessions.list(id)[0]).toMatchObject({ status: "unknown" });
    await sessions.poll();
    expect(sessions.active()).toBe(false);
  });
});

describe("a read-only session whose message lost its reply", () => {
  const lose = (bridge: FakeRuntime) => {
    bridge.send = async (): Promise<SendResult> => ({ kind: "failed", error: LOST_REPLY });
  };
  const MAY_HAVE = { kind: "failed", error: expect.stringContaining("may still have the message") };

  it("counts until the run that took the message has shown and ended, and not after one never sent", async () => {
    const { bridge, sessions, id, thread } = await reader();
    await sessions.poll();
    expect(sessions.active()).toBe(false);
    const time = clock();
    // The message as it reaches the runtime, late, after the call that sent it has given up.
    const arrive = bridge.send.bind(bridge);

    bridge.send = async (): Promise<SendResult> => ({ kind: "failed", error: NEVER_SENT });
    expect(await sessions.send(id, thread, "And the tests?")).toEqual({ kind: "failed", error: NEVER_SENT });
    expect(sessions.active()).toBe(false);

    lose(bridge);
    expect(await sessions.send(id, thread, "And the tests?")).toMatchObject(MAY_HAVE);
    expect(sessions.active()).toBe(true);
    await sessions.poll();
    expect(sessions.active()).toBe(true);
    await arrive(thread, "And the tests?");
    await sessions.poll();
    expect(sessions.active()).toBe(true);
    bridge.finish(thread);
    await sessions.poll();
    // Its run is known by now, so there is no time to wait out.
    expect(sessions.active()).toBe(false);

    // A second message in doubt can't be told from the first by the run that shows, so only its status and the time speak for it.
    expect(await sessions.send(id, thread, "And the docs?")).toMatchObject(MAY_HAVE);
    await arrive(thread, "And the docs?");
    time.pass(LONG);
    await sessions.poll();
    expect(sessions.active()).toBe(true);
    bridge.finish(thread);
    await sessions.poll();
    expect(sessions.active()).toBe(false);
  });

  it("counts for ten minutes when no run shows", async () => {
    const { bridge, sessions, id, thread } = await reader();
    await sessions.poll();
    const time = clock();
    lose(bridge);
    expect(await sessions.send(id, thread, "And the tests?")).toMatchObject(MAY_HAVE);
    await sessions.poll();
    expect(sessions.active()).toBe(true);
    time.pass(9 * MINUTE);
    await sessions.poll();
    expect(sessions.active()).toBe(true);
    time.pass(MINUTE);
    await sessions.poll();
    expect(sessions.active()).toBe(false);
  });
});

describe("a setup suggestion that failed here while its run may go on", () => {
  /** A service on a home of its own whose clock the test moves, and a repo to suggest a setup for. */
  async function suggesting() {
    const repo = makeRepo();
    repo.write("package.json", JSON.stringify({ scripts: { dev: "vite" } }));
    repo.commit("initialise");
    const home = tempDir("host-doubt-");
    const bridge = new FakeRuntime();
    const time = { now: Date.now() };
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined, now: () => new Date(time.now) });
    services.add(service);
    await service.idle();
    /** The suggestion counts to the end of its five minutes, and not past them. */
    const untilItsLimit = () => {
      expect(service.active()).toBe(true);
      time.now += FIVE_MINUTES;
      expect(service.active()).toBe(true);
      time.now += 1;
      expect(service.active()).toBe(false);
    };
    return { repo, bridge, service, untilItsLimit };
  }

  it("counts for its five minutes after its start lost its reply, and not after one never sent", async () => {
    const { repo, bridge, service, untilItsLimit } = await suggesting();
    bridge.projects = [];
    const refused = read(await service.suggestSetup(repo.root));
    await service.idle();
    expect(read(await service.readSetup(refused.key)).state.kind).toBe("failed");
    expect(service.active()).toBe(false);

    bridge.projects = null;
    bridge.startMode = "deliver_then_fail";
    const lost = read(await service.suggestSetup(repo.root));
    await service.idle();
    expect(bridge.started).toHaveLength(1);
    expect(read(await service.readSetup(lost.key)).state.kind).toBe("failed");
    expect(service.active()).toBe(true);
    // The window lets go of a suggestion that failed. The run it may have started goes on all the same.
    read(service.cancelSetup(lost.key));
    untilItsLimit();
  });

  it("counts for its five minutes when the runtime started it without naming its run", async () => {
    const { repo, bridge, service, untilItsLimit } = await suggesting();
    bridge.namesRuns = false;
    const unnamed = read(await service.suggestSetup(repo.root));
    await service.idle();
    expect(bridge.started).toHaveLength(1);
    expect(read(await service.readSetup(unnamed.key)).state).toMatchObject({ kind: "failed", error: expect.stringContaining("didn't name its run") });
    // It runs, and nothing here has a run to stop.
    expect(bridge.grant(bridge.started[0]!.thread)).toBeDefined();
    read(service.cancelSetup(unnamed.key));
    untilItsLimit();
  });

  it("counts for its five minutes when its run failed and the runtime may start it again", async () => {
    const { repo, bridge, service, untilItsLimit } = await suggesting();
    const asked = read(await service.suggestSetup(repo.root));
    await service.idle();
    const { thread } = bridge.started[0]!;
    const first = bridge.grant(thread)!.run;
    bridge.end(thread, "cancelled", null, true);
    bridge.begin(thread, "continuation", first);
    bridge.end(thread, "failed", null, true);
    expect(read(await service.readSetup(asked.key)).state.kind).toBe("failed");
    bridge.begin(thread, "third", "continuation");
    untilItsLimit();
  });

  it("doesn't count after its run failed for good", async () => {
    const { repo, bridge, service } = await suggesting();
    const asked = read(await service.suggestSetup(repo.root));
    await service.idle();
    bridge.finish(bridge.started[0]!.thread, true);
    expect(read(await service.readSetup(asked.key)).state.kind).toBe("failed");
    expect(service.active()).toBe(false);
  });
});

describe("the writers the private runtime names", () => {
  const THREAD = "12222222-1111-4444-8888-000000000000";

  it("names a thread once the runtime has said that it gave its writer a credential, and none once the runtime is gone", async () => {
    const home = tempDir("host doubt ");
    const entry = join(home, "cli.mjs");
    const state = join(home, "runtime", "userdata", "server-runtime.json");
    const flag = join(home, "turn");
    mkdirSync(dirname(state), { recursive: true });
    // A real child process stands in for the runtime. It says what the runtime says as a writer's turn begins, once for each line of the flag.
    writeFileSync(entry, `
      import { createHash } from "node:crypto";
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      if (process.argv[2] === "serve") {
        writeFileSync(${JSON.stringify(state)}, JSON.stringify({ pid: process.pid, origin: "http://127.0.0.1:1234" }));
        let said = 0;
        setInterval(() => {
          const runs = existsSync(process.env.TURN_FLAG) ? readFileSync(process.env.TURN_FLAG, "utf8").split("\\n").filter(Boolean) : [];
          for (const run of runs.slice(said)) process.send({ kind: "review:writer", thread: ${JSON.stringify(THREAD)}, run, hash: createHash("sha256").update(run).digest("hex") });
          said = runs.length;
        }, 20);
      }
    `);
    const runtime = createPrivateRuntime({ home, entry, startupMs: 5000, env: { SystemRoot: process.env.SystemRoot, TURN_FLAG: flag } });
    onTestFinished(() => runtime.close());
    const { bridge } = runtime;
    expect(bridge.writerThreads()).toEqual([]);
    await runtime.ready();
    expect(bridge.writerThreads()).toEqual([]);

    writeFileSync(flag, "one\n");
    await until(() => bridge.writerThreads().length > 0, "the runtime to name its writer");
    expect(bridge.writerThreads()).toEqual([THREAD]);
    // The child gives each turn its run's name as its credential. A second turn in the same thread is still one writer.
    writeFileSync(flag, "one\ntwo\n");
    await until(() => bridge.writerGrant("two") !== null, "the second turn's credential");
    expect(bridge.writerThreads()).toEqual([THREAD]);

    await runtime.close();
    expect(bridge.writerThreads()).toEqual([]);
  });
});
