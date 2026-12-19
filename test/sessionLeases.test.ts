import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { WriterModel } from "../src/core/bridge/models";
import { ReviewSessions } from "../src/core/bridge/registry";
import { createTables } from "../src/core/coordination/schema";
import { Reviews } from "../src/core/reviews";
import { Store } from "../src/core/store";
import { fail, ok, type AgentChoice, type ProjectId, type Result, type ReviewId, type SendResult, type StartInput, type StartResult, type StatusResult, type ThreadId } from "../src/core/types";
import type { RunAnswer, SessionControl } from "../src/core/bridge/session";
import { QUIET_POLLS } from "../src/core/machines";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeRepo, tempDir, until, type TestRepo } from "./helpers";

const R = "r1" as ReviewId;
const ask: AgentChoice = { provider: "codex", model: "example", effort: "low", access: "ask" };

/** A private runtime that names the run of each start and send, and answers for one run at a time, as the real one does. */
class PrivateBridge extends FakeBridge {
  override readonly runtimeKind = "private";
  readonly over = new Set<string>();
  namesRuns = true;
  refusal: string | null = null;
  latest(thread: ThreadId): string | null {
    const read = this.statuses.get(thread);
    return read?.kind === "ok" ? read.status.latestRunId : null;
  }
  set(thread: ThreadId, change: object): void {
    const read = this.statuses.get(thread);
    if (read?.kind === "ok") this.statuses.set(thread, { kind: "ok", status: { ...read.status, ...change } });
  }
  override async start(input: StartInput): Promise<StartResult> {
    if (this.refusal !== null) return { kind: "failed", error: this.refusal };
    const done = await super.start(input);
    if (done.kind === "started" && input.title === "Plan change requests") this.finish(done.thread);
    return done.kind === "started" && this.namesRuns ? { ...done, run: this.latest(done.thread)! } : done;
  }
  override async send(thread: ThreadId, message: string): Promise<SendResult> {
    const done = await super.send(thread, message);
    return done.kind === "sent" && this.namesRuns ? { ...done, run: this.latest(thread)! } : done;
  }
  override finish(thread: ThreadId, failed = false): void {
    const read = this.statuses.get(thread);
    if (read?.kind === "ok" && read.status.activeRunId !== null) this.over.add(read.status.activeRunId);
    super.finish(thread, failed);
  }
  /** What the runtime says of any run, in place of how it really came out. */
  told: Result<RunAnswer | null> | null = null;
  async answer(_thread: ThreadId, run: string): Promise<Result<RunAnswer | null>> {
    if (this.started.some(s => s.thread === _thread && s.title === "Plan change requests") && this.over.has(run))
      return ok({ kind: "text", text: JSON.stringify({ groups: [["1.1"]], conflicts: [] }) });
    if (this.told !== null) return this.told;
    return ok(this.over.has(run) ? { kind: "text", text: "Done" } : null);
  }
}

class App {
  readonly repo: TestRepo;
  readonly bridge: PrivateBridge;
  readonly path: string;
  readonly store: Store;
  readonly sessions: ReviewSessions;
  #closed = false;
  agent: AgentChoice = ask;
  allowed: WriterModel[] = [];

  constructor(from?: App) {
    this.repo = from?.repo ?? makeRepo();
    this.bridge = from?.bridge ?? new PrivateBridge();
    this.path = from?.path ?? join(tempDir("review-leases-"), "reviews.db");
    if (!from) {
      this.repo.write("a.ts", "export const a = 1;\n");
      this.repo.commit("base");
      git(this.repo.root, "checkout", "-q", "-b", "feature");
    }
    this.store = new Store(this.path);
    if (!from) {
      const at = new Date().toISOString();
      const project = { id: "p1" as ProjectId, repoGit: join(this.repo.root, ".git"), repoPath: this.repo.root, name: "scratch" };
      this.store.upsertProject(project, at);
      this.store.insertReview({ id: R, projectId: project.id, title: "Review", base: "main", tip: "feature", createdAt: at, settledAt: null });
    }
    this.sessions = new ReviewSessions({
      writerSettings: () => ({ allowedWriters: this.allowed }),
      bridge: this.bridge, store: this.store, closed: () => this.#closed, changed: () => undefined, agent: () => ok(this.agent), at: () => new Date().toISOString(),
    });
    open.push(this);
  }
  get root() { return this.repo.root; }
  get book() { return this.store.coordination; }
  get lease() { return this.book.lease(this.root); }
  start(access: AgentChoice["access"] = "ask", more: Partial<StartInput> = {}) {
    return this.sessions.start(R, { cwd: this.root, title: "Write", message: "Write it", worktree: null, agent: { ...ask, access }, source: { role: "writer" }, ...more });
  }
  async started(...args: Parameters<App["start"]>): Promise<ThreadId> {
    const done = await this.start(...args);
    if (done.kind !== "started") throw new Error(done.error);
    return done.thread;
  }
  async poll(times: number) { for (let i = 0; i < times; i++) await this.sessions.poll(); }
  row(thread: ThreadId) { return this.sessions.list(R).find((s) => s.key === this.sessions.key(R, thread))!; }
  send(thread: ThreadId) { return this.sessions.send(R, thread, "More"); }
  /** A fix queued for the same checkout, as a round's requests are. */
  queueFix() {
    this.book.enrol({
      review: R, round: 1 as never, checkout: this.root, branch: "feature", head: this.repo.sha("HEAD"), versions: {},
      requests: [{ review: R, chain: 1 as never, seq: 1, anchor: { kind: "review" }, files: null, text: "Fix it", requestedAt: new Date().toISOString(), basis: { head: this.repo.sha("HEAD"), versions: {}, exact: true } }],
    });
  }
  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.store.close();
  }
  restart() { this.close(); return new App(this); }
}
const open: App[] = [];
afterEach(() => { for (const app of open.splice(0)) app.close(); });
afterAll(disposeTemps);

const failure = (done: StartResult | SendResult) => "error" in done ? done.error : done.kind;

describe("a private session that may write", () => {
  it.each(["ask", "write", undefined] as const)("with %s access keeps the fix, the editor, the tests, a revert and other sessions out until its run ends", async (access) => {
    const app = new App();
    const thread = await app.started(access);
    expect(app.lease).toMatchObject({ state: "active", session: R, holder: { kind: "operation" } });
    app.queueFix();
    expect(app.book.take(app.root)).toBeNull();
    for (const reason of ["Edit a.ts", "Revert abc"]) await expect(app.book.withCheckout(app.root, reason, async () => undefined)).rejects.toThrow("is being written by a session of review r1");
    expect(app.book.claimTests(app.root)).toBeNull();
    expect(failure(await app.start())).toContain("Wait for it to finish");
    expect(app.bridge.started).toHaveLength(1);

    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();
    expect(app.book.take(app.root)?.state).toBe("preparing");
  });

  it("is refused while a fix, an edit or the tests have the checkout, and nothing leaves the app", async () => {
    const app = new App();
    const release = app.book.claimTests(app.root)!;
    expect(failure(await app.start())).toContain("Run project tests");
    release();
    await app.book.withCheckout(app.root, "Edit a.ts", async () => expect(failure(await app.start())).toContain("Edit a.ts"));
    app.queueFix();
    const fix = app.book.take(app.root)!;
    expect(failure(await app.start())).toContain(`assignment ${fix.id}`);
    expect(app.bridge.started).toEqual([]);
  });

  it("lets one of two starts at once through", async () => {
    const app = new App();
    const done = await Promise.all([app.start(), app.start()]);
    expect(done.map((d) => d.kind).sort()).toEqual(["failed", "started"]);
    expect(app.bridge.started).toHaveLength(1);
  });

  it("holds the folder's checkout, whatever path named it, and no other checkout", async () => {
    const app = new App();
    mkdirSync(join(app.root, "deep"));
    await app.started("ask", { cwd: join(app.root, "deep") });
    expect(app.lease?.state).toBe("active");
    git(app.root, "branch", "side");
    expect((await app.start("ask", { cwd: app.repo.worktree("side") })).kind).toBe("started");
  });

  it("needs no lease when it is read-only, beside any writer", async () => {
    const app = new App();
    const reader = await app.started("read-only");
    expect(app.lease).toBeNull();
    await app.started();
    const lease = app.lease;
    expect((await app.send(reader)).kind).toBe("sent");
    expect((await app.start("read-only")).kind).toBe("started");
    expect(app.lease).toEqual(lease);
  });

  it("writes a fix under its assignment's lease alone, and takes its own for anything else it is sent", async () => {
    const app = new App();
    app.queueFix();
    const fix = app.book.take(app.root)!;
    const done = await app.sessions.start(R, { cwd: app.root, title: "Fix", message: "Fix it", worktree: null, source: { role: "fix" } }, fix);
    if (done.kind !== "started") throw new Error(done.error);
    expect((await app.sessions.send(R, done.thread, "Again", fix)).kind).toBe("sent");
    expect(app.lease?.holder).toEqual({ kind: "assignment", id: fix.id });
    expect(app.book.sessions()).toEqual([]);
    // The rounds send Sync and Tighten to the review's author, which a fix becomes.
    expect(failure(await app.send(done.thread))).toContain(`assignment ${fix.id}`);
    app.book.close(fix.id);
    expect((await app.send(done.thread)).kind).toBe("sent");
    expect(app.lease).toMatchObject({ session: R });
  });
});

describe("sending more to a session", () => {
  it("takes the lease again for the new run, and an earlier run's end doesn't give it back", async () => {
    const app = new App();
    const thread = await app.started();
    expect((await app.send(thread)).kind).toBe("sent");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();

    expect((await app.send(thread)).kind).toBe("sent");
    expect(app.lease?.state).toBe("active");
    // A reading from before the send says the thread is idle on the run before it.
    app.bridge.set(thread, { status: "completed", activeRunId: null, latestRunId: [...app.bridge.over].at(-1) });
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
  });

  it("is refused while another session writes", async () => {
    const app = new App();
    const first = await app.started();
    app.bridge.finish(first);
    await app.sessions.poll();
    await app.started();
    expect(failure(await app.send(first))).toContain("is being written by");
    expect(app.bridge.sent).toEqual([]);
  });

  it("ignores a slow reading that a send overtook", async () => {
    const app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    app.bridge.statusHangs = true;
    const polling = app.sessions.poll();
    await until(() => app.bridge.held === 1, "the reading");
    app.bridge.statusHangs = false;
    expect((await app.send(thread)).kind).toBe("sent");
    app.bridge.release();
    await polling;
    expect(app.lease?.state).toBe("active");
  });

  it("sends nothing and frees the checkout when the session can't be read first", async () => {
    const app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    await app.sessions.poll();
    app.bridge.unreachable(thread);
    expect(failure(await app.send(thread))).toContain("nothing was sent");
    expect([app.bridge.sent, app.lease]).toEqual([[], null]);
    app.bridge.gone(thread);
    expect((await app.send(thread)).kind).toBe("gone");
    expect(app.lease).toBeNull();
  });

  it("finds the run when the reply named none or was lost", async () => {
    const app = new App();
    app.bridge.namesRuns = false;
    const thread = await app.started();
    await app.sessions.poll();
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();
    const send = app.bridge.send.bind(app.bridge);
    app.bridge.send = async (...args) => { await send(...args); return { kind: "failed", error: "t3 did not answer within 30 s" }; };
    expect(await app.send(thread)).toEqual({ kind: "sent", run: app.bridge.latest(thread) });
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();
  });
});

describe("a lease whose session can't be told to have stopped", () => {
  it("is freed at once by a refusal, and kept after a start that timed out until the user says so", async () => {
    const app = new App();
    app.bridge.refusal = "Model example is not advertised by provider codex. Choose another.";
    await app.start();
    expect(app.lease).toBeNull();
    app.bridge.refusal = null;
    app.bridge.startMode = "deliver_then_fail";
    expect((await app.start()).kind).toBe("failed");
    await app.sessions.poll();
    expect(app.lease?.state).toBe("unknown");
    expect(failure(await app.start())).toContain("may still have a writer");
    expect((await app.sessions.release(app.lease!.holder.id)).ok).toBe(true);
    expect(app.lease).toBeNull();
    expect((await app.sessions.release(1)).ok).toBe(false);
  });

  it.each([
    ["waits on the user", { pending: 1, activeRunId: null, status: "completed" }],
    ["still has work in the background", { status: "waiting", activeRunId: null }],
    ["reports a background task after completion", { status: "completed", activeRunId: null, background: 1 }],
    ["has a word the app doesn't know", { status: "compacting", activeRunId: null }],
  ])("is kept while the session %s, and can't be released", async (_, change) => {
    const app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    app.bridge.set(thread, change);
    await app.sessions.poll();
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    expect(await app.sessions.release(app.lease!.holder.id)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(app.lease).not.toBeNull();
  });

  it("is kept when the provider loses the session or doesn't answer", async () => {
    const app = new App();
    const thread = await app.started();
    const working = app.bridge.statuses.get(thread) as StatusResult;
    app.bridge.unreachable(thread);
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.gone(thread);
    await app.sessions.poll();
    expect(app.lease?.state).toBe("unknown");
    // It may come back, and then its run's end counts.
    app.bridge.statuses.set(thread, working);
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();
  });

  it("outlives its review", async () => {
    const app = new App();
    const thread = await app.started();
    app.store.deleteReview(R);
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.finish(thread);
    await app.sessions.poll();
    await app.sessions.poll();
    expect(app.lease).toBeNull();
  });
});

describe("a restart", () => {
  it("keeps a working session's lease and ends it with the run", async () => {
    let app = new App();
    const thread = await app.started();
    app = app.restart();
    await app.book.recoverOperations();
    expect(app.lease?.state).toBe("active");
    await expect(app.book.withCheckout(app.root, "Edit", async () => undefined)).rejects.toThrow("is being written by");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();
  });

  it("in the middle of a start keeps the checkout for the user", async () => {
    let app = new App();
    app.bridge.startMode = "hang";
    const starting = app.start();
    await until(() => app.bridge.held === 1, "the start");
    app = app.restart();
    app.bridge.release();
    await starting;
    await app.sessions.poll();
    expect(app.lease?.state).toBe("unknown");
  });

  it("in the middle of a send finds the run it made, and frees what never left", async () => {
    let app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    await app.sessions.poll();
    app.bridge.sendMode = "hang";
    const sending = app.send(thread);
    await until(() => app.bridge.held === 1, "the send");
    app = app.restart();
    app.bridge.sendMode = "deliver";
    await app.sessions.poll();
    expect(app.lease?.state).toBe("unknown");
    app.bridge.release();
    await sending;
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();

    app.bridge.statusHangs = true;
    const reading = app.send(thread);
    await until(() => app.bridge.held === 1, "the reading before the send");
    expect(app.lease).not.toBeNull();
    app = app.restart();
    app.bridge.statusHangs = false;
    app.bridge.release();
    await reading;
    expect([app.lease, app.bridge.sent.length]).toEqual([null, 1]);
  });
});

describe("a session that stopped without a result", () => {
  const missing = fail("not_found", "This session has no such recent run.");
  const release = (app: App) => app.sessions.release(app.lease!.holder.id);

  it.each([
    ["no longer knows the run", missing],
    ["can't be asked", fail("unavailable", "Unable to read session activity.")],
    ["says it is still under way", ok(null)],
    ["may still carry it on", ok({ kind: "failed", error: "The agent failed before it answered.", mayResume: true } as const)],
  ])("keeps its checkout and waits for the user when the runtime %s", async (_, told) => {
    let app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    app.bridge.told = told;
    await app.poll(QUIET_POLLS - 1);
    expect([app.lease?.state, app.row(thread).status]).toEqual(["active", "running"]);
    expect(await release(app)).toMatchObject({ ok: false, error: { code: "invalid_action" } });

    await app.poll(1);
    const stuck = () => {
      expect(app.lease).toMatchObject({ state: "unknown", session: R });
      expect(app.row(thread)).toMatchObject({ status: "unreachable", error: expect.stringContaining("release it in Activity") });
    };
    stuck();
    expect(failure(await app.start())).toContain("may still have a writer");
    await app.poll(100);
    app = app.restart();
    await app.poll(QUIET_POLLS + 1);
    stuck();

    expect((await release(app)).ok).toBe(true);
    expect(app.lease).toBeNull();
    expect(app.row(thread)).toMatchObject({ status: "unknown" });
    expect(app.row(thread).error).toBeUndefined();
    expect((await app.start()).kind).toBe("started");
  });

  it("gives its checkout back by itself once its result is found", async () => {
    const app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    app.bridge.told = missing;
    await app.poll(QUIET_POLLS);
    expect(app.lease?.state).toBe("unknown");
    app.bridge.told = null;
    await app.poll(2);
    expect([app.lease, app.row(thread).status]).toEqual([null, "idle"]);
  });

  it("counts only readings in a row, and can't be released once it is at work again", async () => {
    const app = new App();
    const thread = await app.started();
    const run = app.bridge.latest(thread)!;
    app.bridge.finish(thread);
    app.bridge.told = missing;
    await app.poll(QUIET_POLLS - 1);
    app.bridge.set(thread, { status: "running", activeRunId: run });
    await app.poll(1);
    app.bridge.set(thread, { status: "completed", activeRunId: null });
    await app.poll(QUIET_POLLS - 1);
    expect(app.lease?.state).toBe("active");
    await app.poll(1);
    const id = app.lease!.holder.id;
    expect(app.lease?.state).toBe("unknown");
    app.bridge.set(thread, { status: "running", activeRunId: "carried-on", latestRunId: "carried-on" });
    expect(await app.sessions.release(id)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    await app.poll(2);
    expect([app.lease?.state, app.row(thread).status]).toEqual(["active", "running"]);
  });

  it("is told apart from a message that no run took", async () => {
    const app = new App();
    const thread = await app.started();
    app.bridge.finish(thread);
    await app.poll(1);
    app.bridge.send = async () => ({ kind: "sent" });
    expect((await app.send(thread)).kind).toBe("sent");
    await app.poll(QUIET_POLLS);
    expect(app.lease?.state).toBe("unknown");
    expect(app.row(thread).error).toContain("took its last message");
  });

  it("holds nothing when it only reads, but says that its result is lost", async () => {
    const app = new App();
    const thread = await app.started("read-only");
    app.bridge.finish(thread);
    app.bridge.told = missing;
    await app.poll(1);
    expect(app.row(thread).status).toBe("idle");
    expect(await app.sessions.result(R, thread)).toEqual({ kind: "failed", error: "The session stopped, and the runtime no longer has its answer. Ask again." });
    expect(app.row(thread)).toMatchObject({ status: "unknown", error: expect.stringContaining("can't say how its last run ended") });
    expect(app.lease).toBeNull();
    app.bridge.told = null;
    expect(await app.sessions.result(R, thread)).toEqual({ kind: "text", text: "Done" });
    expect([app.row(thread).status, app.row(thread).error]).toEqual(["idle", undefined]);
  });

  it("isn't over while a restart may have handed its work to another run", async () => {
    const app = new App();
    const thread = await app.started("read-only");
    app.bridge.set(thread, { status: "cancelled", activeRunId: null });
    app.bridge.told = ok(null);
    await app.poll(1);
    expect(app.row(thread).status).toBe("running");
    expect(await app.sessions.result(R, thread)).toBeNull();
    app.bridge.told = ok({ kind: "failed", error: "The session ended before it answered." });
    await app.poll(1);
    expect(app.row(thread).status).toBe("cancelled");
    app.bridge.told = missing;
    expect((await app.send(thread)).kind).toBe("sent");
    app.bridge.set(thread, { status: "failed", activeRunId: null });
    await app.poll(QUIET_POLLS);
    expect(app.row(thread)).toMatchObject({ status: "unknown", error: expect.stringContaining("can't say how") });
  });
});

describe("controlling a session", () => {
  it("follows the run that the answer to a question starts after the turn that asked has ended", async () => {
    const app = new App();
    const thread = await app.started();
    const asked = app.bridge.latest(thread)!;
    app.bridge.finish(thread);
    app.bridge.set(thread, { pending: 1 });
    await app.poll(QUIET_POLLS + 1);
    expect([app.lease?.state, app.row(thread)]).toEqual(["active", expect.objectContaining({ status: "blocked", pending: 1 })]);
    Object.assign(app.bridge, { control: async (_: ThreadId, input: SessionControl) => {
      app.bridge.set(thread, { pending: 0, status: "running", activeRunId: "next", latestRunId: "next" });
      return ok({ action: input.action, request: "q", status: "recorded" });
    } });
    const key = app.sessions.key(R, thread);
    expect((await app.sessions.control(R, key, { action: "answer", request: "q", answers: { a: "Blue" } })).ok).toBe(true);
    expect(app.bridge.over).toEqual(new Set([asked]));
    // The first run's answer is known, and is not the end of the one at work.
    app.bridge.set(thread, { status: "completed", activeRunId: null });
    await app.poll(1);
    expect(app.lease?.state).toBe("active");
    app.bridge.over.add("next");
    await app.poll(1);
    expect([app.lease, app.row(thread).status]).toEqual([null, "idle"]);
  });

  it("stops the run that carried on after a restart", async () => {
    const app = new App();
    const thread = await app.started();
    const run = app.bridge.latest(thread)!;
    const stopped: SessionControl[] = [];
    const entry = { reroutedTo: null, answer: null };
    Object.assign(app.bridge, {
      activity: async () => ok({ session: { runs: [{ id: "next", status: "running", ...entry }, { id: run, status: "cancelled", ...entry }] } }),
      control: async (_: ThreadId, input: SessionControl) => { stopped.push(input); return ok({ action: "interrupt", run: "next", status: "stopped" }); },
    });
    await app.sessions.stop(R, thread);
    expect(stopped).toEqual([{ action: "interrupt", run: "next" }]);
  });
});

describe("a review whose agent changed", () => {
  it("resumes only the assigned model, level and access and rejects removed options before delivery", async () => {
    const app = new App();
    const model = { provider: "claudeAgent", model: "other", effort: "high" } as const;
    const fix = { checkout: app.root, writerModel: model };
    const input = { cwd: app.root, title: "Fix", message: "Update", worktree: null, agent: { ...ask, access: "write" as const } };
    expect((await app.sessions.start(R, input, fix)).kind).toBe("failed");
    expect(app.bridge.started).toHaveLength(0);
    app.allowed = [model, { ...model, effort: "low" }];
    const started = await app.sessions.start(R, input, fix);
    if (started.kind !== "started") throw new Error(started.error);
    expect(app.bridge.started[0]?.agent).toEqual({ ...model, access: "ask" });
    const send = (writerModel: WriterModel) => app.sessions.send(R, started.thread, "More", { ...fix, writerModel });
    expect((await send({ ...model, effort: "low" })).kind).toBe("gone");
    app.allowed = [{ ...model, effort: "low" }];
    expect((await send(model)).kind).toBe("failed");
    expect(app.bridge.sent).toHaveLength(0);
    app.allowed = [model];
    expect((await send(model)).kind).toBe("sent");
  });

  it.each([
    ["provider", { provider: "claudeAgent" }], ["model", { model: "other" }], ["effort", { effort: "high" }], ["access", { access: "write" }],
  ] as const)("sends nothing more to a session that may write with the old %s, and asks for a new one", async (_, change) => {
    const app = new App();
    const reader = await app.started("read-only");
    const writer = await app.started();
    app.bridge.finish(writer);
    await app.poll(1);
    app.agent = { ...ask, ...change };
    expect(await app.send(writer)).toEqual({ kind: "gone", error: expect.stringContaining("changed since this session started") });
    expect(await app.sessions.send(R, writer, "Fix it", { checkout: app.root })).toMatchObject({ kind: "gone" });
    expect([app.bridge.sent, app.lease]).toEqual([[], null]);
    expect((await app.send(reader)).kind).toBe("sent");
    const { access: _access, ...unstated } = ask;
    app.agent = unstated;
    expect((await app.send(writer)).kind).toBe("sent");
  });
});

describe("a session with no known checkout", () => {
  it("from an earlier version holds the tip's checkout while it works, and is sent nothing more", async () => {
    let app = new App();
    const thread = await app.started();
    const key = app.sessions.key(R, thread);
    app.book.endSession(app.book.sessions()[0]!.id);
    const { checkout: _, ...old } = app.store.local<{ checkout?: string }>(R, "sessions", key)!;
    app.store.setLocal(R, "sessions", key, old);
    app = app.restart();
    expect(failure(await app.send(thread))).toContain("still at work");
    await app.sessions.poll();
    expect(app.lease?.state).toBe("active");
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.lease).toBeNull();
    expect((await app.send(thread)).kind).toBe("gone");
  });

  it("in a worktree of its own holds that one once the runtime says where it is", async () => {
    const app = new App();
    const thread = await app.started("ask", { worktree: { base: "feature", branch: "own" } });
    await app.sessions.poll();
    expect(app.book.sessions()).toEqual([]);
    git(app.root, "branch", "own");
    const tree = app.repo.worktree("own");
    app.bridge.set(thread, { worktreePath: tree });
    await app.sessions.poll();
    expect([app.book.lease(tree)?.state, app.lease]).toEqual(["active", null]);
    app.bridge.finish(thread);
    await app.sessions.poll();
    expect(app.book.lease(tree)).toBeNull();
    expect((await app.send(thread)).kind).toBe("sent");
    expect(app.book.lease(tree)?.state).toBe("active");
  });
});

it("adds sessions to a journal an earlier version wrote, and keeps its leases", () => {
  const db = new DatabaseSync(join(tempDir("review-journal-"), "reviews.db"));
  createTables(db);
  for (const column of ["session_state", "review_id", "thread_id", "run_id", "known_run"]) db.exec(`ALTER TABLE coordination_operation DROP COLUMN ${column}`);
  db.exec("UPDATE coordination_version SET version = 1");
  db.exec("INSERT INTO coordination_operation(checkout, reason, token, pid, state, started_at) VALUES ('/x', 'Edit', 't', 1, 'running', 'now')");
  db.exec("INSERT INTO coordination_lease(checkout, operation_id, reason, since) VALUES ('/x', 1, 'Edit', 'now')");
  createTables(db);
  expect(db.prepare("SELECT l.checkout, o.session_state FROM coordination_lease l JOIN coordination_operation o ON o.id = l.operation_id").get()).toEqual({ checkout: "/x", session_state: null });
  db.close();
});

describe("the whole service", () => {
  it.each([false, true])("lets the writer publish, then checks queued fixes when it releases the checkout (revoked: %s)", async revoked => {
    const { repo } = new App();
    repo.write("a.ts", "export const a = 2;\n");
    repo.commit("feature work");
    const home = tempDir("review-service-");
    const bridge = new PrivateBridge();
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
    const good = <T>(done: Result<T>): T => { if (!done.ok) throw new Error(JSON.stringify(done.error)); return done.data; };
    try {
      const { review } = good(await service.createReview({ path: repo.root, title: "Scratch", base: "main", tip: "feature", instructions: "" }));
      await until(() => bridge.started.length === 1, "the writer");
      await service.idle();
      const writer = bridge.started[0]!.thread;
      const published = good(await service.commit(review, {
        thread: writer, note: null,
        files: {
          "review.json": { text: JSON.stringify({ format: 1, review, chapters: [{ n: 1, title: "One", blurb: "" }], items: ["a-item"] }) },
          "items/a-item/item.json": { text: JSON.stringify({ chapter: 1, title: "The constant is 2", summary: "It was 1.", files: ["a.ts"], noEvidence: "One number changed." }) },
        },
      }));
      expect(published.created).toEqual(["a-item"]);
      const { chain } = good(await service.startChain(review, { about: { kind: "review" }, text: "Rename the constant" }, "request"));
      expect(chain).toBe(1);
      const model = { provider: "claudeAgent", model: "other", effort: "max" } as const;
      if (revoked) good(service.setPrefs({ settings: { allowedWriters: [model] } }));
      good(await service.act(review, { kind: "send_round" }));
      await service.idle();
      const before = good(await service.view(review));
      expect(bridge.started).toHaveLength(2);
      expect(bridge.started[1]).toMatchObject({ title: "Plan change requests", agent: { access: "read-only" } });
      expect(before.coordination?.leases).toMatchObject([{ session: review, state: "active" }]);
      expect(before.coordination?.assignments.map((a) => a.state)).toEqual(["queued"]);
      if (revoked) {
        expect(before.coordination?.assignments[0]?.writerModel).toEqual(model);
        good(service.setPrefs({ settings: { allowedWriters: [{ ...model, effort: "high" }] } }));
      }
      bridge.finish(writer);
      await service.pollAsks();
      await service.pollRounds();
      await service.idle();
      if (revoked) {
        expect(bridge.started).toHaveLength(2);
        const blocked = good(await service.view(review)).coordination!;
        expect(blocked.assignments[0]).toMatchObject({ state: "unsent", problem: expect.stringContaining("no longer allowed") });
        expect(blocked.leases).toHaveLength(0);
        good(service.setPrefs({ settings: { allowedWriters: [model] } }));
        good(await service.act(review, { kind: "retry_round", round: blocked.assignments[0]!.round }));
        await service.idle();
        expect(bridge.started[2]?.agent).toMatchObject(model);
      }
      expect(bridge.started).toHaveLength(3);
      expect(good(await service.view(review)).coordination?.leases).toMatchObject([{ holder: { kind: "assignment" } }]);
    } finally {
      await service.close();
    }
  });

  it("asks for attention when a writer's result is lost, and starts the next one once the user releases it", async () => {
    const { repo } = new App();
    const home = tempDir("review-receipt-service-");
    const bridge = new PrivateBridge();
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
    const good = <T>(done: Result<T>): T => { if (!done.ok) throw new Error(JSON.stringify(done.error)); return done.data; };
    try {
      const { review } = good(await service.createReview({ path: repo.root, title: "Scratch", base: "main", tip: "feature", instructions: "" }));
      await service.idle();
      bridge.finish(bridge.started[0]!.thread);
      bridge.told = fail("not_found", "This session has no such recent run.");
      for (let i = 0; i < QUIET_POLLS; i++) await service.pollAsks();
      const stuck = good(await service.view(review));
      const held = stuck.coordination!.leases[0]!;
      expect(held).toMatchObject({ session: review, state: "unknown" });
      expect(stuck.attention).toContainEqual(expect.objectContaining({
        id: "release/" + held.holder.id, title: "Check this session", detail: expect.stringContaining("release it in Activity"),
      }));
      expect(stuck.attention?.filter(a => a.id.startsWith("session/"))).toEqual([]);
      const action = { kind: "release_session", operation: held.holder.id, confirmedStopped: true } as const;
      good(await service.coordinate(review, action));
      const freed = good(await service.view(review));
      expect([freed.coordination?.leases, (freed.attention ?? []).filter((a) => a.id.startsWith("session/"))]).toEqual([[], []]);
      expect(await service.coordinate(review, action)).toMatchObject({ ok: false, error: { code: "not_found" } });
      good(await service.startChain(review, { about: { kind: "review" }, text: "Rename the constant" }, "request"));
      good(await service.act(review, { kind: "send_round" }));
      await service.idle();
      await service.pollRounds();
      await service.idle();
      expect(good(await service.view(review)).coordination?.leases).toMatchObject([{ holder: { kind: "assignment" } }]);
      expect(bridge.started.length + bridge.sent.length).toBe(3);
    } finally {
      await service.close();
    }
  });

  it("releases only a confirmed missing writer in its own review and blocks archiving until then", async () => {
    const { repo } = new App();
    const second = new App().repo;
    const home = tempDir("review-lost-service-");
    const bridge = new PrivateBridge();
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
    const good = <T>(done: Result<T>): T => { if (!done.ok) throw new Error(JSON.stringify(done.error)); return done.data; };
    try {
      const create = async (path: string) => good(await service.createReview({ path, title: "Scratch", base: "main", tip: "feature", instructions: "" })).review;
      const review = await create(repo.root);
      await service.idle();
      const writer = bridge.started[0]!.thread;
      const other = await create(second.root);
      await service.idle();
      const held = async () => good(await service.view(review)).coordination?.leases[0];
      const action = { kind: "release_session", operation: (await held())!.holder.id, confirmedStopped: true } as const;
      expect(await service.coordinate(review, action)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
      bridge.gone(writer);
      await service.pollAsks();
      expect(await held()).toMatchObject({ session: review, state: "unknown" });
      expect(await service.coordinate(other, action)).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await service.act(review, { kind: "settle", settled: true })).toMatchObject({ ok: false });
      good(await service.coordinate(review, action));
      expect(await held()).toBeUndefined();
      expect(await service.coordinate(review, action)).toMatchObject({ ok: false, error: { code: "not_found" } });
      good(await service.act(review, { kind: "settle", settled: true }));
    } finally {
      await service.close();
    }
  });

  it("takes no lease with external T3", async () => {
    const { repo } = new App();
    const home = tempDir("review-service-");
    const bridge = new FakeBridge();
    const service = Reviews.open({ dbPath: join(home, "reviews.db"), blobsDir: join(home, "images"), bridge, log: () => undefined });
    try {
      for (const title of ["One", "Two"]) expect((await service.createReview({ path: repo.root, title, base: "main", tip: "feature", instructions: "" })).ok).toBe(true);
      await service.idle();
      expect(bridge.started).toHaveLength(2);
    } finally {
      await service.close();
    }
    const db = new DatabaseSync(join(home, "reviews.db"));
    expect(db.prepare("SELECT count(*) AS n FROM coordination_operation").get()).toEqual({ n: 0 });
    db.close();
  });
});
