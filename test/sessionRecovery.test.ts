import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ReviewSessions } from "../src/core/bridge/registry";
import { withCurrentWriters } from "../src/core/bridge/choices";
import type { AssignmentView } from "../src/core/coordination/types";
import { readAnswer, type ControlAck, type ControllableActivity, type RunAnswer, type SessionControl, type SessionRun } from "../src/core/bridge/session";
import { Store } from "../src/core/store";
import { fail, ok, type AgentChoice, type ProjectId, type Result, type ReviewId, type SendResult, type StartInput, type StartResult, type ThreadId, type ThreadN } from "../src/core/types";
import { FakeBridge } from "./fakeBridge";
import { disposeTemps, git, makeRepo, tempDir, type TestRepo } from "./helpers";

const R = "r1" as ReviewId;
const ask: AgentChoice = { provider: "codex", model: "example", effort: "low", access: "ask" };
const LOST = "t3 did not answer within 30 s";

/** A runtime of which one connection can be cut, or one reply lost after the runtime did what it was asked. */
class Runtime extends FakeBridge {
  override readonly runtimeKind = "private";
  cut = false;
  /** Loses the reply to the next send or control. */
  loses = false;
  supportsActivity = true;
  runs: SessionRun[] = [];
  requests: string[] = [];
  /** What an answer starts: a run of its own, or none when the run that asked goes on. */
  answerRun: string | null = null;
  readonly controls: SessionControl[] = [];

  now(thread: ThreadId) {
    const read = this.statuses.get(thread);
    if (read?.kind !== "ok") throw new Error("no session");
    return read.status;
  }
  set(thread: ThreadId, change: object) {
    this.statuses.set(thread, { kind: "ok", status: { ...this.now(thread), ...change } });
  }
  begin(thread: ThreadId, id: string) {
    this.runs.unshift({ id, status: "running", reroutedTo: null, answer: null });
    this.set(thread, { status: "running", activeRunId: id, latestRunId: id, pending: 0 });
  }
  end(thread: ThreadId, word = "completed", answer: string | null = "Done") {
    const id = this.now(thread).activeRunId;
    this.runs = this.runs.map((r) => (r.id === id ? { ...r, status: word, answer: word === "completed" ? answer : null } : r));
    this.set(thread, { status: word, activeRunId: null });
  }
  #reply<T>(value: T, lost: T): T {
    if (!this.loses) return value;
    this.loses = false;
    return lost;
  }
  override async start(input: StartInput): Promise<StartResult> {
    const done = await super.start(input);
    if (done.kind !== "started") return done;
    this.begin(done.thread, "run-1");
    return { ...done, run: "run-1" };
  }
  override async send(thread: ThreadId, message: string): Promise<SendResult> {
    if (this.cut) return { kind: "failed", error: LOST };
    this.sent.push({ thread, message });
    const run = `run-${this.runs.length + 1}`;
    this.begin(thread, run);
    return this.#reply<SendResult>({ kind: "sent", run }, { kind: "failed", error: LOST });
  }
  override async status(thread: ThreadId) {
    return this.cut ? { kind: "unreachable" as const, error: LOST } : super.status(thread);
  }
  async activity(thread: ThreadId): Promise<Result<ControllableActivity>> {
    if (this.cut || !this.supportsActivity) return fail("unavailable", "Unable to read session activity.");
    const { status, activeRunId, pending } = this.now(thread);
    return ok({
      thread: { status, model: "example", providerInstanceId: "codex", pendingRequestCount: pending }, messages: [{ role: "assistant", text: "private words" }], error: null,
      session: {
        agent: { provider: "codex", model: "example", effort: "low", access: "ask", runtimeMode: "approval-required" }, activeRun: activeRunId, runs: this.runs,
        requests: this.requests.map((id) => ({ id, run: activeRunId, kind: "command", at: "", answerable: true, summary: "rm private", reason: null, questions: [] })),
        events: this.runs.toReversed().map((r, position) => ({ id: `item-${position}`, position, run: r.id, kind: "command", status: r.status, at: "2026-12-16T10:00:00.000Z" })),
      },
    });
  }
  async answer(thread: ThreadId, run: string): Promise<Result<RunAnswer | null>> {
    const read = await this.activity(thread);
    return read.ok ? readAnswer(read.data, run) : read;
  }
  async control(thread: ThreadId, input: SessionControl): Promise<Result<ControlAck>> {
    const lost = fail("unavailable", "The session did not confirm in time. Check its state before trying again.");
    if (this.cut) return lost;
    this.controls.push(input);
    if (input.action === "interrupt") {
      this.end(thread, "interrupted");
      return this.#reply<Result<ControlAck>>(ok({ action: "interrupt", run: input.run, status: "stopped" }), lost);
    }
    if (!this.requests.includes(input.request)) return fail("invalid_action", "That request was already decided.");
    this.requests = this.requests.filter(request => request !== input.request);
    this.set(thread, { pending: this.requests.length });
    if (this.answerRun) this.begin(thread, this.answerRun);
    return this.#reply<Result<ControlAck>>(ok({ action: input.action, request: input.request, status: "recorded" }), lost);
  }
}

class App {
  readonly repo: TestRepo;
  readonly runtime: Runtime;
  readonly path: string;
  readonly store: Store;
  readonly sessions: ReviewSessions;
  #closed = false;
  #tick: number;
  constructor(from?: App) {
    this.repo = from?.repo ?? makeRepo();
    this.runtime = from?.runtime ?? new Runtime();
    this.path = from?.path ?? join(tempDir("review-recovery-"), "reviews.db");
    this.#tick = from ? from.#tick + 1000 : 0;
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
      bridge: this.runtime, store: this.store, closed: () => this.#closed, changed: () => undefined, agent: () => ok(ask),
      // A clock of its own, so each reading has a time that tells it from the one before.
      at: () => new Date(Date.UTC(2026, 11, 16) + 1000 * ++this.#tick).toISOString(),
    });
    open.push(this);
  }
  get lease() { return this.store.coordination.lease(this.repo.root); }
  async started(access: AgentChoice["access"] = "read-only"): Promise<ThreadId> {
    const done = await this.sessions.start(R, { cwd: this.repo.root, title: "Look", message: "Look", worktree: null, agent: { ...ask, access }, source: { role: "question" } });
    if (done.kind !== "started") throw new Error(done.error);
    return done.thread;
  }
  async poll(times = 1) { for (let i = 0; i < times; i++) await this.sessions.poll(); }
  get row() { return this.sessions.list(R)[0]!; }
  control(thread: ThreadId, action: SessionControl) { return this.sessions.control(R, this.sessions.key(R, thread), action); }
  final(thread: ThreadId) { return this.sessions.final(R, thread, this.runtime.now(thread)); }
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

describe("what a session last did", () => {
  it("is told apart from whether it can be reached, also after a restart", async () => {
    let app = new App();
    const thread = await app.started();
    expect(app.row.last).toMatchObject({ connection: "unread", state: "working", activity: "unread", run: { id: "run-1", outcome: "open" } });
    await app.poll();
    const { at } = app.row.last!;
    app.runtime.cut = true;
    await app.poll();
    expect(app.row).toMatchObject({ status: "unreachable", last: { at, connection: "offline", state: "working", run: { id: "run-1" } } });
    app.runtime.cut = false;
    await app.poll();
    expect(app.row).toMatchObject({ status: "running", last: { connection: "connected", state: "working" } });

    app.runtime.end(thread);
    await app.poll();
    const finished = { state: "finished", activity: "full", run: { id: "run-1", status: "completed", outcome: "completed", answered: true }, events: [{ position: 0, kind: "command", status: "completed" }] };
    expect(app.row.last).toMatchObject({ connection: "connected", ...finished });

    app = app.restart();
    app.runtime.cut = true;
    const asked = app.runtime.asked.length;
    expect(app.row.last).toMatchObject({ connection: "unread", ...finished });
    expect(app.runtime.asked).toHaveLength(asked);
    expect((await app.sessions.activity(R, app.row.key)).ok).toBe(false);
    expect(app.row).toMatchObject({ status: "idle", last: { connection: "offline", ...finished } });
    for (const file of [app.path, `${app.path}-wal`]) expect(readFileSync(file, "latin1")).not.toMatch(/private words|rm private|item-0/);
  });

  it("names a runtime that has no activity to give, and is not offline", async () => {
    const app = new App();
    const thread = await app.started();
    app.runtime.supportsActivity = false;
    app.runtime.end(thread);
    await app.poll();
    expect(app.row.last).toMatchObject({ connection: "connected", state: "finished", activity: "unsupported", run: { outcome: "completed" } });
  });

  it("says nothing of a message sent since", async () => {
    const app = new App();
    const thread = await app.started();
    app.runtime.end(thread, "failed");
    await app.poll();
    expect(app.row.last).toMatchObject({ state: "finished", run: { outcome: "failed" } });
    await app.sessions.send(R, thread, "More");
    expect(app.row.last).toMatchObject({ state: "working", run: { id: "run-2", outcome: "open" }, error: null, events: [] });
    // A version that knows no records sends again, and leaves the old one behind.
    const saved = app.store.local<object>(R, "sessions", app.row.key)!;
    app.store.setLocal(R, "sessions", app.row.key, { ...saved, run: "run-3" });
    expect(app.row.last).toBeUndefined();
  });

  it("asks for nothing over a permission from before the app opened until a reading finds it again", async () => {
    let app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["ask-1"];
    app.runtime.set(thread, { pending: 1 });
    await app.poll();
    expect(app.row).toMatchObject({ status: "blocked", pending: 1 });
    app = app.restart();
    expect(app.row).toMatchObject({ status: "blocked", pending: 0, last: { state: "waiting", pending: 1 } });
    expect(JSON.stringify(app.row)).not.toContain("ask-1");
    await app.poll();
    expect(app.row.pending).toBe(1);
  });
});

describe("a reply that was lost", () => {
  it("finds the run a question started, and sends it once", async () => {
    const app = new App();
    const thread = await app.started();
    app.runtime.end(thread);
    await app.poll();
    app.runtime.loses = true;
    expect(await app.sessions.send(R, thread, "More")).toEqual({ kind: "sent", run: "run-2" });
    expect(app.runtime.sent).toHaveLength(1);
    app.runtime.end(thread, "completed", "Second");
    await app.poll();
    expect(await app.final(thread)).toEqual({ kind: "text", text: "Second" });
  });

  it("doesn't take a run it can't tell for its own", async () => {
    const app = new App();
    const thread = await app.started();
    app.runtime.end(thread);
    await app.poll();
    // The first message arrived and nothing could say so. Its run must not pass for the second message's.
    const { activity } = app.runtime;
    app.runtime.loses = true;
    app.runtime.activity = async () => fail("unavailable", "Unable to read session activity.");
    expect(await app.sessions.send(R, thread, "First")).toMatchObject({ kind: "failed", error: expect.stringContaining("may still have the message") });
    app.runtime.activity = activity;
    app.runtime.cut = true;
    const second = app.sessions.send(R, thread, "Second");
    app.runtime.cut = false;
    expect(await second).toMatchObject({ kind: "failed" });
    expect(app.row.last?.run?.id).toBe("run-1");
    expect(await app.sessions.send(R, thread, "Third")).toEqual({ kind: "sent", run: "run-3" });
  });

  it("retires the answered permission immediately and keeps a simultaneous request and the checkout", async () => {
    const app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["first", "second"];
    app.runtime.set(thread, { pending: 2 });
    await app.poll();
    await app.sessions.activity(R, app.row.key);
    expect(app.row).toMatchObject({ status: "blocked", pending: 2 });
    app.runtime.statusHangs = true;
    const previous = app.poll();
    expect(app.runtime.held).toBe(1);
    expect((await app.control(thread, { action: "approve_once", request: "first" })).ok).toBe(true);
    expect(app.row).toMatchObject({ status: "blocked", pending: 1 });
    app.runtime.statusHangs = false;
    app.runtime.release();
    await previous;
    expect(app.row).toMatchObject({ status: "blocked", pending: 1 });
    expect((await app.control(thread, { action: "deny", request: "first" })).ok).toBe(false);
    expect(app.row.pending).toBe(1);
    expect((await app.control(thread, { action: "deny", request: "second" })).ok).toBe(true);
    expect(app.row).toMatchObject({ status: "running", pending: 0 });
    expect(app.lease).not.toBeNull();
    const slot = 4 as ThreadN;
    const assignment = (run: string) => ({ id: 1, state: "working", attempts: [{ thread: slot, run }] } as unknown as AssignmentView);
    const reading = (run: string, row = app.row) => withCurrentWriters(
      { assignments: [assignment(run)], writers: { 1: "blocked" }, leases: [] }, [{ ...row, thread: slot }])!.writers[1];
    expect(reading("run-1")).toBe("working");
    expect(reading("other")).toBe("blocked");
    expect(reading("run-1", { ...app.row, controls: [] })).toBe("blocked");
    app.runtime.requests = ["third"];
    app.runtime.set(thread, { pending: 1 });
    await app.sessions.activity(R, app.row.key);
    expect(app.row).toMatchObject({ status: "blocked", pending: 1 });
    expect(reading("run-1")).toBe("blocked");
    expect(app.runtime.controls).toHaveLength(2);
    app.runtime.cut = true;
    expect((await app.control(thread, { action: "deny", request: "third" })).ok).toBe(false);
    expect(app.row.pending).toBe(1);
    expect(app.lease).not.toBeNull();
  });

  it("reads a stop as done, and a decision as perhaps made, without sending either again", async () => {
    const app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["ask-1"];
    app.runtime.loses = true;
    expect(await app.control(thread, { action: "approve_once", request: "ask-1" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("may have been recorded") } });
    expect(await app.control(thread, { action: "approve_once", request: "ask-1" })).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    app.runtime.loses = true;
    expect(await app.control(thread, { action: "interrupt", run: "run-1" })).toEqual(ok({ action: "interrupt", run: "run-1", status: "stopped" }));
    expect(app.runtime.controls.map((c) => c.action)).toEqual(["approve_once", "approve_once", "interrupt"]);
    await app.poll();
    expect([app.lease, app.row.last?.run?.outcome]).toEqual([null, "stopped"]);
  });

  it.each(["the next reading", "a restart"])("follows the run an answer started, found at %s, and never gives the result of the run that asked", async (when) => {
    let app = new App();
    const thread = await app.started("ask");
    app.runtime.end(thread, "completed", "Which one?");
    app.runtime.requests = ["ask-1"];
    app.runtime.set(thread, { pending: 1 });
    await app.poll();
    app.runtime.answerRun = "run-2";
    const { status } = app.runtime;
    app.runtime.loses = true;
    app.runtime.status = async () => ({ kind: "unreachable", error: LOST });
    expect((await app.control(thread, { action: "answer", request: "ask-1", answers: { a: "b" } })).ok).toBe(false);
    app.runtime.status = status;
    expect(await app.final(thread)).toBeNull();
    if (when === "a restart") app = app.restart();
    app.runtime.end(thread, "completed", "Chosen");
    await app.poll(2);
    expect(await app.final(thread)).toEqual({ kind: "text", text: "Chosen" });
    expect([app.lease, app.row.last?.run?.id, app.runtime.controls.length]).toEqual([null, "run-2", 1]);
  });
});

it("names the run of a message that answered a question, which the reply leaves out", async () => {
  const app = new App();
  const thread = await app.started();
  const { send } = app.runtime;
  app.runtime.send = async (...args) => { await send.call(app.runtime, ...args); return { kind: "sent" }; };
  app.runtime.end(thread, "completed", "Which one?");
  expect(await app.sessions.send(R, thread, "Blue")).toEqual({ kind: "sent" });
  app.runtime.end(thread, "completed", "Blue it is");
  await app.poll();
  expect(await app.final(thread)).toEqual({ kind: "text", text: "Blue it is" });
});

it("stops the run that carries on when the restart hasn't started it yet", async () => {
  const app = new App();
  const thread = await app.started();
  app.runtime.end(thread, "cancelled");
  const { answer } = app.runtime;
  app.runtime.answer = async (...args) => { app.runtime.begin(thread, "run-2"); return answer.apply(app.runtime, args); };
  await app.sessions.stop(R, thread);
  expect(app.runtime.controls).toEqual([{ action: "interrupt", run: "run-2" }]);
});

describe("session decisions", () => {
  it("keeps a response with the run that asked, even after an answer starts another run", async () => {
    let app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["private-grant"];
    await app.sessions.activity(R, app.row.key);
    expect((await app.control(thread, { action: "approve_once", request: "private-grant" })).ok).toBe(true);
    app.runtime.requests = ["private-denial"];
    await app.sessions.activity(R, app.row.key);
    expect((await app.control(thread, { action: "deny", request: "private-denial" })).ok).toBe(true);
    app.runtime.requests = ["private-question"];
    await app.sessions.activity(R, app.row.key);
    app.runtime.answerRun = "run-2";
    expect((await app.control(thread, { action: "answer", request: "private-question", answers: { colour: "private-value" } })).ok).toBe(true);
    expect((await app.control(thread, { action: "interrupt", run: "run-2" })).ok).toBe(true);
    app = app.restart();
    expect(app.row.controls).toMatchObject([
      { action: "interrupt", run: "run-2", outcome: "stopped" },
      { action: "answer", run: "run-1", outcome: "recorded" },
      { action: "deny", kind: "command", run: "run-1", outcome: "recorded" },
      { action: "approve_once", kind: "command", run: "run-1", outcome: "recorded" },
    ]);
    expect(JSON.stringify(app.row.controls)).not.toContain("private");
    expect(JSON.stringify(app.store.local(R, "session_controls", app.row.key))).not.toContain("private");
    expect(app.runtime.controls).toHaveLength(4);
    // A second review can't read the record, and other sessions in the same review start empty.
    expect(app.sessions.list("other" as ReviewId)).toEqual([]);
    const other = await app.started();
    expect(app.sessions.list(R).find(row => row.key === app.sessions.key(R, other))?.controls).toBeUndefined();
  });

  it("sends at most one response from two windows and refuses a replay after restart", async () => {
    let app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["which"];
    const input = { action: "answer" as const, request: "which", answers: { a: "mine" } };
    const [one, two] = await Promise.all([app.control(thread, input), app.control(thread, input)]);
    expect(one.ok).toBe(true);
    expect(two).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    app = app.restart();
    expect((await app.control(thread, input)).ok).toBe(false);
    expect(app.runtime.controls).toHaveLength(1);
    expect(app.row.controls).toMatchObject([{ outcome: "recorded", run: null }]);
  });

  it("distinguishes a lost acknowledgement from a refusal and never invents the run", async () => {
    let app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["lost"];
    app.runtime.loses = true;
    await app.control(thread, { action: "deny", request: "lost" });
    await app.control(thread, { action: "approve_once", request: "old" });
    app = app.restart();
    expect(app.row.controls).toMatchObject([
      { action: "approve_once", outcome: "refused", run: null },
      { action: "deny", outcome: "unconfirmed", run: null },
    ]);
  });

  it("keeps only an unconfirmed attempt across shutdown mid-response, with no resend", async () => {
    let app = new App();
    const thread = await app.started("ask");
    app.runtime.requests = ["awaiting"];
    const response = app.control(thread, { action: "deny", request: "awaiting" });
    app = app.restart();
    await response;
    await app.poll();
    expect(app.row.controls).toMatchObject([{ action: "deny", outcome: "unconfirmed" }]);
    expect(app.runtime.controls).toHaveLength(1);
  });
});
