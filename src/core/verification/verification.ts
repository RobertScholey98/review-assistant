/**
 * Runs a project's own tests and application in the checkout under review, when the user asks for a command they were
 * shown. Test results are stored with the exact code they ran on. The application is not: its process ends with the app.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fail, ok, reason, type Result, type ReviewId } from "../types";
import { readCheckout, realFolder, type Checkout } from "./checkout";
import { Group, type Ended } from "./group";
import { RunHistory, type Finish, type StoredRun } from "./history";
import { chooseAddress, freePort, listenersOf, probe } from "./listen";
import { Log, secretsOf } from "./log";
import { commandDigest, environment, inherited, plansOf, settings, type Plan } from "./plans";
import { resolveRoute } from "./routes";
import type {
  CheckoutView,
  PlanStep,
  Purpose,
  Revision,
  RunPlan,
  ServiceState,
  ServiceView,
  StaleReason,
  TestRun,
  TestStanding,
  VerificationAction,
  VerificationTarget,
  VerificationView,
} from "./types";

const CLOSING = "Review Assistant is closing.";
/** How much of a test run's log is stored, and how long output waits before the window is told of it. */
const STORED_LOG_CHARS = 32 * 1024;
const LOG_TELL_MS = 500;
const POLL_MS = 150;

export type VerificationOptions = {
  /** The environment scripts get their share of, and whose secrets the log hides. The app's own by default. */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Takes the checkout for a test run, so nothing the app controls writes to it meanwhile, and answers what gives it
   * back. Null when something else has it, and then the tests don't start.
   */
  readonly claim?: (folder: string) => (() => void) | null;
  readonly startupMs?: number;
  readonly testMs?: number;
  /** How long processes get to end by themselves before they are killed. */
  readonly graceMs?: number;
};

type ActiveTest = {
  readonly id: string;
  readonly review: ReviewId;
  readonly log: Log;
  readonly group: Group;
  /** Why the run was ended, when it didn't end by itself. */
  cut: "stopped" | "timed_out" | null;
  done: Promise<void>;
};

type Service = {
  readonly run: string;
  readonly review: ReviewId;
  readonly plan: Plan;
  readonly revision: Revision;
  readonly startedAt: string;
  readonly log: Log;
  readonly group: Group;
  readonly port: number;
  /** Addresses on this machine the application printed, newest last. */
  readonly printed: URL[];
  /** Aborted once the application ends or is asked to, which ends the wait for it to answer. */
  readonly over: AbortController;
  state: ServiceState;
  done: Promise<void>;
};

type Ready = { readonly plan: Plan; readonly revision: Revision };
const now = (): string => new Date().toISOString();
const live = (service: Service): boolean => service.state.kind !== "stopped" && service.state.kind !== "failed";
const short = (sha: string): string => sha.slice(0, 10);

/** What differs between the code a run started from and the code there now. */
function staleness(ran: Revision, current: Revision | null, sameCommand: boolean): StaleReason[] {
  const command: StaleReason[] = sameCommand ? [] : ["command"];
  if (current === null) return ["unreadable", ...command];
  return [
    ...(ran.head === current.head ? [] : (["commit"] as const)),
    ...(ran.branch === current.branch ? [] : (["branch"] as const)),
    ...(ran.folder === current.folder ? [] : (["checkout"] as const)),
    ...(ran.inputs === current.inputs ? [] : (["files"] as const)),
    ...command,
  ];
}

/** Why nothing may run: what ran would not be what the review shows. */
function mismatch(target: VerificationTarget, revision: Revision): string | null {
  if (revision.head !== target.head) return `The checkout is at ${short(revision.head)}, and the review shows ${short(target.head)}.`;
  if (revision.branch !== target.branch) return `The checkout has ${revision.branch} out, and the review's branch is ${target.branch}.`;
  return null;
}

function failure(end: Ended): string {
  const what = end.step === null ? "The command" : `"${end.step}"`;
  if (end.error !== null) return `${what} couldn't run: ${end.error}`;
  if (end.code === 127) return `${what} exited with code 127: a command in it wasn't found.`;
  return end.code === null ? `${what} was ended by ${end.signal ?? "a signal"}.` : `${what} exited with code ${end.code}.`;
}

export class Verification {
  readonly #history: RunHistory;
  readonly #tell: (id: ReviewId) => void;
  readonly #env: NodeJS.ProcessEnv;
  readonly #claim: (folder: string) => (() => void) | null;
  readonly #startupMs: number;
  readonly #testMs: number;
  readonly #graceMs: number;
  /** Signs each plan shown, so only one this process showed, and whose facts still hold, can run. */
  readonly #key = randomBytes(32);
  readonly #tests = new Map<string, ActiveTest>();
  readonly #services = new Map<ReviewId, Service>();
  /** One test run and one application for each checkout, taken before anything is awaited. */
  readonly #taken = new Set<string>();
  readonly #restarting = new Set<ReviewId>();
  readonly #tells = new Map<ReviewId, NodeJS.Timeout>();
  #closing: Promise<void> | null = null;

  constructor(db: DatabaseSync, changed: (id: ReviewId) => void, options: VerificationOptions = {}) {
    this.#history = new RunHistory(db);
    this.#tell = changed;
    this.#env = options.env ?? process.env;
    this.#claim = options.claim ?? (() => () => {});
    this.#startupMs = options.startupMs ?? 60_000;
    this.#testMs = options.testMs ?? 20 * 60_000;
    this.#graceMs = options.graceMs ?? 5000;
  }

  /** When a checkout moves or disappears the reviewer can still stop an active process. */
  hasRuns(id: ReviewId): boolean {
    return this.#services.has(id) || this.#history.runs(id).length > 0;
  }

  async stopFor(id: ReviewId): Promise<void> {
    const service = this.#services.get(id);
    if (service) await this.#end(service);
    for (const test of this.#tests.values()) if (test.review === id) {
      this.#cut(test, "stopped");
      await test.done;
    }
  }

  // ---- what the window reads ----

  async view(target: VerificationTarget): Promise<VerificationView> {
    this.#mustBeOpen();
    let found: Checkout | null = null;
    let checkout: CheckoutView;
    try {
      found = await readCheckout(target.folder);
      checkout = { kind: "ok", revision: found.revision, reason: mismatch(target, found.revision) };
    } catch (e) {
      checkout = { kind: "unavailable", reason: reason(e) };
    }
    // The app may have closed, and its database with it, while git was read.
    this.#mustBeOpen();
    const { plans, problem } = found === null ? { plans: [], problem: null } : plansOf(found);
    const revision = found?.revision ?? null;
    const runnable = checkout.kind === "ok" && checkout.reason === null;
    return {
      target,
      checkout,
      plans: plans.map((plan): RunPlan => ({
        id: plan.id,
        purpose: plan.purpose,
        primary: plan.primary,
        steps: plan.steps,
        source: plan.source,
        folder: revision?.folder ?? target.folder,
        sets: { ...plan.package, ...settings(plan.purpose, "<dynamic>") },
        inherits: inherited(this.#env),
        token: revision !== null && runnable ? this.#sign(target, revision, plan) : null,
      })),
      planProblem: problem,
      tests: this.#standings(target.id, revision, plans),
      service: this.#serviceView(target.id, revision, plans),
    };
  }

  #standings(id: ReviewId, current: Revision | null, plans: readonly Plan[]): TestStanding[] {
    const runs = this.#history.runs(id);
    const offered = plans.filter((plan) => plan.purpose === "test");
    const commands = new Map(offered.map((plan) => [plan.id, commandDigest(plan)]));
    const names = [...new Set([...commands.keys(), ...runs.map((run) => run.plan)])];
    return names.map((name): TestStanding => {
      const read = runs
        .filter((run) => run.plan === name)
        .map((run) => {
          const stale = staleness(run.revision, current, commands.get(name) === run.command);
          if (run.changedDuringRun) stale.push("changed_during_run");
          return { run, stale };
        });
      // Rows come newest first, so a slow run on older code never hides the result for the code as it is.
      const best = read.find((r) => r.stale.length === 0) ?? read[0];
      return {
        plan: name,
        offered: commands.has(name),
        required: offered.some((plan) => plan.id === name && plan.primary),
        run: best === undefined ? null : this.#shown(best.run),
        stale: best?.stale ?? [],
      };
    });
  }

  #shown({ command: _, ...run }: StoredRun): TestRun {
    return { ...run, log: this.#tests.get(run.id)?.log.text() ?? this.#history.log(run.id) };
  }

  #serviceView(id: ReviewId, current: Revision | null, plans: readonly Plan[]): ServiceView | null {
    const service = this.#services.get(id);
    if (service === undefined) return null;
    const offered = plans.find((plan) => plan.id === service.plan.id);
    let state = service.state;
    if (state.kind === "ready") {
      const { origin, port } = state;
      const page = service.printed.findLast((url) => url.port === String(port) && url.pathname !== "/") ?? service.printed.findLast((url) => url.port === String(port));
      const link = page === undefined ? null : resolveRoute(origin, page.pathname + page.search + page.hash);
      state = { ...state, printed: link?.kind === "ok" ? link.url : null };
    }
    return {
      run: service.run,
      plan: service.plan.id,
      steps: service.plan.steps,
      revision: service.revision,
      state,
      startedAt: service.startedAt,
      stale: staleness(service.revision, current, offered !== undefined && commandDigest(offered) === commandDigest(service.plan)),
      log: service.log.text(),
    };
  }

  // ---- what the user does ----

  /** Answers once the command has started or ended, not once the tests have finished. `changed` tells of the rest. */
  async act(target: VerificationTarget, action: VerificationAction): Promise<Result<VerificationView>> {
    if (this.#closing !== null) return fail("unavailable", CLOSING);
    try {
      const done = await this.#do(target, action);
      if (this.#closing !== null) return fail("unavailable", CLOSING);
      return done.ok ? ok(await this.view(target)) : done;
    } catch (e) {
      return this.#closing === null ? fail("internal", reason(e)) : fail("unavailable", CLOSING);
    }
  }

  #do(target: VerificationTarget, action: VerificationAction): Promise<Result<null>> {
    switch (action.kind) {
      case "run_tests":
        return this.#runTests(target, action.plan, action.token);
      case "stop_tests":
        return this.#stopTests(target.id, action.run);
      case "start_service":
        return this.#startService(target, action.plan, action.token);
      case "stop_service":
        return this.#stopService(target.id, action.run);
      case "restart_service":
        return this.#restartService(target, action);
    }
  }

  /** Reads the checkout again and runs nothing unless it is exactly what the token was given for. */
  async #consented(target: VerificationTarget, id: string, purpose: Purpose, token: string): Promise<Result<Ready>> {
    let checkout: Checkout;
    try {
      checkout = await readCheckout(target.folder);
    } catch (e) {
      return fail("git_unavailable", reason(e));
    }
    if (this.#closing !== null) return fail("unavailable", CLOSING);
    const { revision } = checkout;
    const wrong = mismatch(target, revision);
    if (wrong !== null) return fail("invalid_action", wrong);
    const plan = plansOf(checkout).plans.find((p) => p.id === id && p.purpose === purpose);
    if (plan === undefined) return fail("invalid_action", `The project has no "${id}" script to run as ${purpose === "test" ? "tests" : "the application"}.`);
    const expected = Buffer.from(this.#sign(target, revision, plan));
    const given = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return fail("invalid_action", "The code or the command changed since it was shown. Look at it again, then run it.");
    return ok({ plan, revision });
  }

  #sign(target: VerificationTarget, on: Revision, plan: Plan): string {
    const { id, purpose, steps, source, package: about } = plan;
    return createHmac("sha256", this.#key)
      .update(JSON.stringify([target.id, on.folder, on.branch, on.head, on.inputs, id, purpose, steps.map((s: PlanStep) => [s.role, s.name, s.command]), source, about]))
      .digest("hex");
  }

  /** Runs `start` with the checkout taken for `purpose`. A start that answers a failure gives it back, and one that succeeds does when its process ends. */
  async #taking(target: VerificationTarget, purpose: Purpose, start: (release: () => void) => Promise<Result<null>>): Promise<Result<null>> {
    const folder = realFolder(target.folder);
    if (folder === null) return fail("git_unavailable", "The checkout's folder is gone.");
    const key = `${purpose}\0${folder}`;
    if (this.#taken.has(key)) return fail("invalid_action", purpose === "test" ? "Tests are already running in this checkout." : "The application is already running from this checkout.");
    this.#taken.add(key);
    const release = (): void => void this.#taken.delete(key);
    try {
      const started = await start(release);
      if (!started.ok) release();
      return started;
    } catch (e) {
      release();
      throw e;
    }
  }

  // ---- tests ----

  #runTests(target: VerificationTarget, id: string, token: string): Promise<Result<null>> {
    return this.#taking(target, "test", async (release) => {
      const ready = await this.#consented(target, id, "test", token);
      if (!ready.ok) return ready;
      const { plan, revision } = ready.data;
      const unclaim = this.#claim(revision.folder);
      if (unclaim === null) return fail("invalid_action", "The checkout is being changed. Run the tests once that is done.");
      const giveBack = (): void => {
        unclaim();
        release();
      };
      try {
        this.#beginTests(target.id, plan, revision, giveBack);
      } catch (e) {
        giveBack();
        throw e;
      }
      return ok(null);
    });
  }

  #beginTests(review: ReviewId, plan: Plan, revision: Revision, giveBack: () => void): void {
    const id = randomUUID();
    this.#history.start(id, review, plan.id, commandDigest(plan), plan.steps, revision);
    const counts: number[] = [];
    const log = new Log(secretsOf(this.#env, revision.folder), (line) => {
      // The last lines of Node's test runner. It succeeds when it finds no tests, which proves nothing.
      const total = /^(?:#|ℹ) tests (\d+)$/.exec(line);
      if (total) counts.push(Number(total[1]));
      this.#tellSoon(review);
    });
    const group = new Group({ steps: plan.steps, cwd: revision.folder, env: environment(this.#env, plan, revision.folder, "") }, log, this.#graceMs);
    const test: ActiveTest = { id, review, log, group, cut: null, done: Promise.resolve() };
    const timer = setTimeout(() => this.#cut(test, "timed_out"), this.#testMs);
    this.#tests.set(id, test);
    test.done = group.ended
      .then(async (end) => {
        clearTimeout(timer);
        // The close already stored what there was to store, and the database may be gone.
        if (this.#closing !== null) return;
        const after = await readCheckout(revision.folder).then((c) => c.revision, () => null);
        if (this.#closing !== null) return;
        this.#history.finish(id, { ...this.#outcome(test, end, counts), changedDuringRun: staleness(revision, after, true).length > 0, log: log.text(STORED_LOG_CHARS) });
      })
      .catch((e: unknown) => console.error("A test run's result couldn't be stored.", e))
      .finally(() => {
        this.#tests.delete(id);
        giveBack();
        this.#tellNow(review);
      });
    this.#tellNow(review);
  }

  #outcome(test: ActiveTest, end: Ended, counts: readonly number[]): Pick<Finish, "outcome" | "exitCode" | "detail"> {
    if (test.cut === "stopped") return { outcome: "stopped", exitCode: end.code, detail: "The tests were stopped." };
    if (test.cut === "timed_out") return { outcome: "timed_out", exitCode: end.code, detail: `The tests didn't finish within ${Math.ceil(this.#testMs / 60_000)} min.` };
    if (end.code !== 0) return { outcome: "failed", exitCode: end.code, detail: failure(end) };
    if (counts.length > 0 && counts.every((n) => n === 0)) return { outcome: "empty", exitCode: 0, detail: "The command succeeded without running a test." };
    return { outcome: "passed", exitCode: 0, detail: null };
  }

  #cut(test: ActiveTest, why: "stopped" | "timed_out"): void {
    test.cut ??= why;
    void test.group.stop();
  }

  async #stopTests(review: ReviewId, run: string): Promise<Result<null>> {
    const test = this.#tests.get(run);
    if (test === undefined || test.review !== review) return fail("invalid_action", "That test run is already over.");
    this.#cut(test, "stopped");
    await test.done;
    return ok(null);
  }

  // ---- the application ----

  #startService(target: VerificationTarget, id: string, token: string): Promise<Result<null>> {
    const current = this.#services.get(target.id);
    if (this.#restarting.has(target.id) || (current !== undefined && live(current))) return Promise.resolve(fail("invalid_action", "The application is already running for this review."));
    return this.#taking(target, "service", async (release) => {
      const ready = await this.#consented(target, id, "service", token);
      return ready.ok ? this.#beginService(target.id, ready.data, release) : ready;
    });
  }

  async #beginService(review: ReviewId, { plan, revision }: Ready, release: () => void): Promise<Result<null>> {
    const port = await freePort();
    if (this.#closing !== null) return fail("unavailable", CLOSING);
    // Two starts for one review, from two checkouts, hold different places until here.
    const current = this.#services.get(review);
    if (current !== undefined && live(current)) return fail("invalid_action", "The application is already running for this review.");
    const printed: URL[] = [];
    const log = new Log(secretsOf(this.#env, revision.folder), (line) => {
      for (const [text] of line.matchAll(/\bhttp:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\]):\d{1,5}(?:\/[^\s"'<>`)\]]*)?/g)) {
        if (!URL.canParse(text)) continue;
        printed.push(new URL(text.replace(/[.,;:!]+$/, "")));
        if (printed.length > 20) printed.shift();
      }
      this.#tellSoon(review);
    });
    const group = new Group({ steps: plan.steps, cwd: revision.folder, env: environment(this.#env, plan, revision.folder, String(port)) }, log, this.#graceMs);
    const service: Service = { run: randomUUID(), review, plan, revision, startedAt: now(), log, group, port, printed, over: new AbortController(), state: { kind: "starting" }, done: Promise.resolve() };
    this.#services.set(review, service);
    service.done = group.ended.then((end) => {
      service.over.abort();
      release();
      // A failure to start has already said why.
      if (service.state.kind === "stopping") service.state = { kind: "stopped", at: now() };
      else if (live(service)) service.state = { kind: "failed", at: now(), reason: end.code === 0 ? "The application ended by itself." : failure(end), exitCode: end.code };
      this.#tellNow(review);
    });
    void this.#awaitReady(service).catch((e: unknown) => this.#giveUp(service, reason(e)));
    this.#tellNow(review);
    return ok(null);
  }

  /** Waits for the application's own processes to answer HTTP. Whatever else may answer on its port doesn't count. */
  async #awaitReady(service: Service): Promise<void> {
    const { group, port, printed, over } = service;
    const deadline = Date.now() + this.#startupMs;
    let seen = "Nothing it started listens on this machine.";
    while (!over.signal.aborted && Date.now() < deadline) {
      const id = group.id;
      const address = id === null ? null : chooseAddress(await listenersOf(id), port, printed.map((url) => Number(url.port)));
      if (address !== null) {
        const page = printed.findLast((url) => url.port === String(address.port));
        const status = await probe(address, page === undefined ? "/" : page.pathname + page.search, over.signal);
        if (over.signal.aborted) return;
        if (status !== null && status < 500) {
          service.state = { kind: "ready", origin: `http://${address.host}:${address.port}`, port: address.port, readyAt: now(), printed: null, exposure: address.exposure };
          this.#tellNow(service.review);
          return;
        }
        seen = status === null ? `Port ${address.port} doesn't answer HTTP.` : `It answers with HTTP ${status}.`;
      }
      await delay(POLL_MS);
    }
    if (!over.signal.aborted) this.#giveUp(service, `The application wasn't ready within ${Math.ceil(this.#startupMs / 1000)} s. ${seen}`);
  }

  #giveUp(service: Service, why: string): void {
    if (service.state.kind !== "starting") return;
    service.over.abort();
    service.state = { kind: "failed", at: now(), reason: why, exitCode: null };
    void service.group.stop();
    this.#tellNow(service.review);
  }

  async #end(service: Service): Promise<void> {
    if (live(service)) {
      service.state = { kind: "stopping" };
      service.over.abort();
      this.#tellNow(service.review);
    }
    void service.group.stop();
    await service.done;
  }

  async #stopService(review: ReviewId, run: string): Promise<Result<null>> {
    const service = this.#services.get(review);
    if (service === undefined || service.run !== run || !live(service)) return fail("invalid_action", "That application is no longer running.");
    await this.#end(service);
    return ok(null);
  }

  /** The new command is checked before the running application is stopped, so a refusal leaves it running. */
  async #restartService(target: VerificationTarget, { run, plan, token }: Extract<VerificationAction, { kind: "restart_service" }>): Promise<Result<null>> {
    const service = this.#services.get(target.id);
    if (service === undefined || service.run !== run) return fail("invalid_action", "That application is no longer running.");
    if (this.#restarting.has(target.id)) return fail("invalid_action", "The application is already restarting.");
    this.#restarting.add(target.id);
    try {
      const ready = await this.#consented(target, plan, "service", token);
      if (!ready.ok) return ready;
      await this.#end(service);
      if (this.#closing !== null) return fail("unavailable", CLOSING);
      return await this.#taking(target, "service", (release) => this.#beginService(target.id, ready.data, release));
    } finally {
      this.#restarting.delete(target.id);
    }
  }

  // ---- telling the window, and closing ----

  #mustBeOpen(): void {
    if (this.#closing !== null) throw new Error(CLOSING);
  }

  #tellNow(id: ReviewId): void {
    clearTimeout(this.#tells.get(id));
    this.#tells.delete(id);
    if (this.#closing === null) this.#tell(id);
  }

  #tellSoon(id: ReviewId): void {
    if (this.#closing !== null || this.#tells.has(id)) return;
    this.#tells.set(id, setTimeout(() => this.#tellNow(id), LOG_TELL_MS));
  }

  /**
   * Stops everything, and resolves once every process is gone. All it writes is written before it returns, so the
   * caller may close the database at once. A process outlives neither this nor the app.
   */
  close(): Promise<void> {
    return (this.#closing ??= this.#close());
  }

  #close(): Promise<void> {
    for (const timer of this.#tells.values()) clearTimeout(timer);
    this.#tells.clear();
    const tests = [...this.#tests.values()];
    const services = [...this.#services.values()];
    for (const service of services) service.over.abort();
    // The processes first: whatever the database does, none is left running.
    const ended = Promise.all([...tests, ...services].map(({ group }) => group.stop()));
    for (const { id, log } of tests) {
      try {
        this.#history.finish(id, { outcome: "interrupted", exitCode: null, detail: "Review Assistant closed before the tests finished.", changedDuringRun: false, log: log.text(STORED_LOG_CHARS) });
      } catch (e) {
        // The next start of the app marks the run interrupted.
        console.error("An interrupted test run couldn't be stored.", e);
      }
    }
    return ended.then(async () => { await Promise.all(tests.map((test) => test.done)); });
  }
}
