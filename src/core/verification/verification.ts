/**
 * Runs a project's own tests and application in the checkout under review, when the user asks for a command they were
 * shown. Test results are stored with the exact code they ran on. The application is not: its process ends with the app.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fail, ok, reason, type Result, type ReviewId } from "../types";
import { readCheckout, realFolder, type Checkout } from "./checkout";
import { Group, type Ended } from "./group";
import { problemsOf, routeCheck } from "./health";
import type { RunHistory, Choice, Finish, StoredRun } from "./history";
import { chooseAddress, findPage, freePort, isPage, listenersOf, NO_ANSWER, ownAddress, portTaken, probe, saysPortInUse, usable, type Address, type Found, type Listener } from "./listen";
import { Log, secretsOf } from "./log";
import { commandDigest, environment, inherited, plansOf, settings, type Plan } from "./plans";
import { previewTarget, type ProjectEnvironment } from "./projects";
import { resolveRoute } from "./routes";
import type {
  CheckoutView,
  PlanStep,
  Purpose,
  Revision,
  RouteCheck,
  RunPlan,
  ServiceFailure,
  ServiceState,
  ServiceView,
  StaleReason,
  TestRun,
  TestStanding,
  UnresolvedFailure,
  VerificationAction,
  VerificationTarget,
  VerificationView,
} from "./types";

const CLOSING = "revdoc is closing.";
/** How much of a test run's log is stored, and how long output waits before the window is told of it. */
const STORED_LOG_CHARS = 32 * 1024;
const LOG_TELL_MS = 500;
const POLL_MS = 150;
/** How long an application that is up gets to print the page it is for, when its first page isn't one. */
const PRINT_MS = 1000;
/** How long one page the user asks about may take. A development server may build it first. */
const ROUTE_MS = 10_000;
/** How long what an application listens on must stay the same before one of its other ports is taken for the page. */
const SETTLE_MS = 5000;
const KEPT_CHECKS = 20;
const SILENT = "Nothing it started listens on this machine.";

const previewOf = (plan: Plan) => "previewUrl" in plan.source ? previewTarget(plan.source.previewUrl) : null;

const portWords = (usual: number | null): string => usual === null ? "<dynamic>" : `${usual}, or a free port if ${usual} is taken`;

export type VerificationOptions = {
  readonly project?: (id: ReviewId) => ProjectEnvironment | undefined;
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
  /** How often a ready application is looked up, to see that its own processes still listen. */
  readonly watchMs?: number;
  readonly settleMs?: number;
};

type ActiveTest = {
  readonly id: string;
  readonly review: ReviewId;
  readonly plan: string;
  readonly log: Log;
  readonly group: Group;
  /** Why the run was ended, when it didn't end by itself. */
  cut: "stopped" | "timed_out" | null;
  done: Promise<void>;
};

/** A checkout taken for tests or for an application. `release` gives it back. */
type Place = { readonly key: string; readonly release: () => void };

type Service = {
  readonly run: string;
  readonly review: ReviewId;
  readonly plan: Plan;
  /** Its place in the checkout, given back when it ends. Null once it has ended, or once a restart has passed the place on. */
  place: Place | null;
  /** The code the main step started on. Steps before it, such as an install, may have changed the checkout. */
  revision: Revision;
  readonly startedAt: string;
  readonly log: Log;
  readonly group: Group;
  /** The `PORT` it was given. */
  readonly port: number;
  /** The port the project names, and whether another program held it at the start. */
  readonly usual: { readonly port: number; readonly taken: boolean } | null;
  /** Its output said that the usual port is in use. */
  blocked: boolean;
  /** Addresses on this machine the application printed, newest last. */
  readonly printed: URL[];
  /** Aborted once the application ends or is asked to, which ends the wait for it to answer. */
  readonly over: AbortController;
  /** The first failure of the runs before it, until it is ready itself. */
  earlier: ServiceFailure | null;
  /** Newest first, one for each page. */
  checks: RouteCheck[];
  /** How it stopped listening after it had been ready, until it is again. */
  lost: string | null;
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

/** `why` an application never got ready, with what the taken port had to do with it. */
function startFailure({ usual, blocked }: Service, why: string, ended: boolean): string {
  if (!usual?.taken || !(blocked || ended)) return why;
  const fix = "Make the command read PORT, or stop the other program.";
  return blocked ? `Port ${usual.port} is in use by another program, and the start command did not move to another port. ${fix}`
    : `${why} Port ${usual.port} is in use by another program, which may be why. ${fix}`;
}

/** What to say while none of the group's listeners is the page. */
function unfound(listeners: readonly Listener[] | null, usual: Service["usual"]): string {
  if (usual === null || listeners?.length === 0) return SILENT;
  if (listeners === null) return `Could not verify the project is listening on port ${usual.port}.`;
  if (listeners.some((l) => l.port === usual.port)) return `It listens on port ${usual.port}, but not at this machine's own address.`;
  return `It listens on port ${[...new Set(listeners.map((l) => l.port))].join(", ")}, not on port ${usual.port}.`;
}

/** A pass that answers an earlier failure: on a whole commit that didn't change meanwhile. */
const clean = (run: StoredRun): boolean => run.outcome === "passed" && !run.changedDuringRun && run.revision.uncommitted === 0;

/** The latest failure of a command, unless it has passed on a commit since. Runs come newest first. One that was stopped proves neither. */
function failureOf(runs: readonly StoredRun[]): UnresolvedFailure | null {
  for (const run of runs) {
    if (clean(run)) return null;
    if (run.outcome === "failed" || run.outcome === "timed_out") return { run: run.id, outcome: run.outcome, detail: run.detail, head: run.revision.head, finishedAt: run.finishedAt };
  }
  return null;
}

export class Verification {
  readonly #history: RunHistory;
  readonly #project: VerificationOptions["project"];
  readonly #tell: (id: ReviewId) => void;
  readonly #env: NodeJS.ProcessEnv;
  readonly #claim: (folder: string) => (() => void) | null;
  readonly #startupMs: number | undefined;
  readonly #testMs: number;
  readonly #graceMs: number;
  readonly #watchMs: number;
  readonly #settleMs: number;
  /** Signs each plan shown, so only one this process showed, and whose facts still hold, can run. */
  readonly #key = randomBytes(32);
  readonly #tests = new Map<string, ActiveTest>();
  readonly #services = new Map<ReviewId, Service>();
  /** One test run and one application for each checkout, taken before anything is awaited. */
  readonly #taken = new Set<string>();
  readonly #restarting = new Set<ReviewId>();
  readonly #tells = new Map<ReviewId, NodeJS.Timeout>();
  #closing: Promise<void> | null = null;

  constructor(history: RunHistory, changed: (id: ReviewId) => void, options: VerificationOptions = {}) {
    this.#history = history;
    this.#project = options.project;
    this.#tell = changed;
    this.#env = options.env ?? process.env;
    this.#claim = options.claim ?? (() => () => {});
    this.#startupMs = options.startupMs;
    this.#testMs = options.testMs ?? 20 * 60_000;
    this.#graceMs = options.graceMs ?? 5000;
    this.#watchMs = options.watchMs ?? 10_000;
    this.#settleMs = options.settleMs ?? SETTLE_MS;
  }

  /** When a checkout moves or disappears the reviewer can still stop an active process. */
  hasRuns(id: ReviewId): boolean {
    return this.#services.has(id) || this.#history.runs(id).length > 0;
  }

  /**
   * How a run of a test command stands against `previous`, the command's last run its user saw, null for none. It reads
   * the stored runs and starts nothing.
   * - `next`: that is still the last, so this asks for a new run.
   * - `made`: exactly one run of the command came after it, which is what this asks for.
   * - `moved`: more than one came after it. `last` is the newest.
   * - `unknown`: no stored run of the command has that id. Old runs are deleted, and the id may never have been one.
   */
  since(id: ReviewId, plan: string, previous: string | null): { readonly kind: "next" | "made" | "unknown" } | { readonly kind: "moved"; readonly last: string } {
    // Newest first.
    const runs = this.#history.runs(id).filter((run) => run.plan === plan);
    const after = previous === null ? runs.length : runs.findIndex((run) => run.id === previous);
    if (after === -1) return { kind: "unknown" };
    if (after === 0) return { kind: "next" };
    return after === 1 ? { kind: "made" } : { kind: "moved", last: runs[0]!.id };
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
    const local = this.#project?.(target.id);
    const { plans, problem, projectProblem } = found === null ? { plans: [], problem: null } : plansOf(found, local);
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
        sets: { ...plan.package, ...settings(plan.purpose, portWords(previewOf(plan)?.port ?? null)) },
        inherits: inherited(this.#env),
        token: revision !== null && runnable ? this.#sign(target, revision, plan) : null,
      })),
      planProblem: problem,
      ...(local && { environment: local }),
      ...(projectProblem && { projectProblem }),
      tests: this.#standings(target.id, revision, plans),
      service: this.#serviceView(target.id, revision, plans),
    };
  }

  #standings(id: ReviewId, current: Revision | null, plans: readonly Plan[]): TestStanding[] {
    const runs = this.#history.runs(id);
    const offered = plans.filter((plan) => plan.purpose === "test");
    const commands = new Map(offered.map((plan) => [plan.id, commandDigest(plan)]));
    const choices = this.#history.choices(id);
    const chosen = [...choices].filter(([, choice]) => choice.required).map(([plan]) => plan);
    const names = [...new Set([...commands.keys(), ...chosen, ...runs.map((run) => run.plan)])];
    return names.map((name): TestStanding => {
      const own = runs.filter((run) => run.plan === name);
      const read = own.map((run) => {
        const stale = staleness(run.revision, current, commands.get(name) === run.command);
        if (run.changedDuringRun) stale.push("changed_during_run");
        return { run, stale };
      });
      // Rows come newest first, so a slow run on older code never hides the result for the code as it is. A run that
      // started on this code, changed it and didn't pass isn't passed over for an older one that did.
      const best =
        read.find((r) => r.run.outcome === "running") ??
        read.find((r) => r.stale.length === 0 || (r.run.outcome !== "passed" && r.stale.every((s) => s === "changed_during_run"))) ??
        read[0];
      const choice = choices.get(name);
      const requiredBy = offered.some((plan) => plan.id === name && plan.primary) ? "project" : choice?.required === true ? "reviewer" : null;
      const passes = best !== undefined && best.stale.length === 0 && clean(best.run);
      const failure = passes ? null : failureOf(own);
      return {
        plan: name,
        offered: commands.has(name),
        required: requiredBy !== null,
        requiredBy,
        failure: failure !== null && !commands.has(name) && choice?.setAside === failure.run ? null : failure,
        run: best === undefined ? null : this.#shown(best.run),
        stale: best?.stale ?? [],
        last: own[0]?.id ?? null,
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
      const path = this.#printedPage(service, port);
      const link = path === null ? null : resolveRoute(origin, path);
      state = { ...state, printed: link?.kind === "ok" ? link.url : null };
    }
    const troubled = state.kind === "failed" || service.lost !== null || service.checks.some((c) => c.outcome === "error" || c.outcome === "unreachable");
    const view = {
      run: service.run,
      plan: service.plan.id,
      steps: service.plan.steps,
      revision: service.revision,
      state,
      startedAt: service.startedAt,
      stale: staleness(service.revision, current, offered !== undefined && commandDigest(offered) === commandDigest(service.plan)),
      cause: troubled ? service.log.cause : null,
      earlierFailure: service.earlier,
      checks: state.kind === "ready" ? service.checks : [],
      log: service.log.text(),
    };
    return { ...view, problems: problemsOf(view, service.lost) };
  }

  // ---- what the user does ----

  /**
   * Answers once the command has started or ended, not once the tests have finished. `changed` tells of the rest. It
   * reads nothing afterwards, so a failure it answers is the action's own. The caller reads `view` for how things
   * stand, and a failure of that reading is no failure of the action.
   */
  async act(target: VerificationTarget, action: VerificationAction): Promise<Result<null>> {
    if (this.#closing !== null) return fail("unavailable", CLOSING);
    try {
      const done = await this.#do(target, action);
      return this.#closing === null ? done : fail("unavailable", CLOSING);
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
      case "require_tests":
        return this.#requireTests(target, action.plan, action.required);
      case "start_service":
        return this.#startService(target, action.plan, action.token);
      case "stop_service":
        return this.#stopService(target.id, action.run);
      case "restart_service":
        return this.#restartService(target, action);
      case "check_route":
        return this.#checkRoute(target, action);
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
    const plan = plansOf(checkout, this.#project?.(target.id)).plans.find((p) => p.id === id && p.purpose === purpose);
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
  async #taking(target: VerificationTarget, purpose: Purpose, start: (place: Place) => Promise<Result<null>>): Promise<Result<null>> {
    const place = this.#take(target, purpose);
    return place.ok ? this.#holding(place.data, start) : place;
  }

  /** What names a checkout's one place for `purpose`, or null when its folder is gone. */
  #placeKey(target: VerificationTarget, purpose: Purpose): string | null {
    const folder = realFolder(target.folder);
    return folder === null ? null : `${purpose}\0${folder}`;
  }

  /** Takes the checkout for `purpose`, and refuses when something else has it. Nothing is awaited, so two can't both take it. */
  #take(target: VerificationTarget, purpose: Purpose): Result<Place> {
    const key = this.#placeKey(target, purpose);
    if (key === null) return fail("git_unavailable", "The checkout's folder is gone.");
    if (this.#taken.has(key)) return fail("invalid_action", purpose === "test" ? "Tests are already running in this checkout." : "The application is already running from this checkout.");
    this.#taken.add(key);
    return ok({ key, release: () => void this.#taken.delete(key) });
  }

  /** Runs `start` in a place that is taken, and gives the place back when the start answers a failure or throws. */
  async #holding(place: Place, start: (place: Place) => Promise<Result<null>>): Promise<Result<null>> {
    try {
      const started = await start(place);
      if (!started.ok) place.release();
      return started;
    } catch (e) {
      place.release();
      throw e;
    }
  }

  // ---- tests ----

  #runTests(target: VerificationTarget, id: string, token: string): Promise<Result<null>> {
    return this.#taking(target, "test", async ({ release }) => {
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
    const test: ActiveTest = { id, review, plan: plan.id, log, group, cut: null, done: Promise.resolve() };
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
    if (test.cut === "stopped") return { outcome: "stopped", exitCode: end.code, detail: `"${test.plan}" was stopped before it finished.` };
    if (test.cut === "timed_out") return { outcome: "timed_out", exitCode: end.code, detail: `"${test.plan}" didn't finish within ${Math.ceil(this.#testMs / 60_000)} min.` };
    if (end.code !== 0) return { outcome: "failed", exitCode: end.code, detail: failure(end) };
    if (counts.length > 0 && counts.every((n) => n === 0)) return { outcome: "empty", exitCode: 0, detail: `"${test.plan}" succeeded without running a test.` };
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

  /** Saves which commands must pass. It runs none of them, and clears no result: readiness counts those either way. */
  async #requireTests(target: VerificationTarget, id: string, required: boolean): Promise<Result<null>> {
    let checkout: Checkout;
    try {
      checkout = await readCheckout(target.folder);
    } catch (e) {
      return fail("git_unavailable", reason(e));
    }
    if (this.#closing !== null) return fail("unavailable", CLOSING);
    const plan = plansOf(checkout, this.#project?.(target.id)).plans.find((p) => p.id === id && p.purpose === "test");
    let choice: Choice = { required, setAside: null };
    if (required && plan === undefined) return fail("invalid_action", `The project has no "${id}" script to run as tests.`);
    if (!required) {
      if (plan?.primary === true) return fail("invalid_action", `"${id}" is the project's main test command, so a review always requires it.`);
      const runs = this.#history.runs(target.id).filter((run) => run.plan === id);
      if (plan === undefined && runs.length === 0 && !this.#history.choices(target.id).has(id)) return fail("invalid_action", `The review knows no "${id}" tests.`);
      // While the project offers the command, its failure can be answered by running it. Only one it dropped is let go of.
      if (plan === undefined) choice = { required, setAside: failureOf(runs)?.run ?? null };
    }
    this.#history.choose(target.id, id, choice);
    this.#tellNow(target.id);
    return ok(null);
  }

  // ---- the application ----

  #startService(target: VerificationTarget, id: string, token: string): Promise<Result<null>> {
    const current = this.#services.get(target.id);
    if (this.#restarting.has(target.id) || (current !== undefined && live(current))) return Promise.resolve(fail("invalid_action", "The application is already running for this review."));
    return this.#taking(target, "service", async (place) => {
      const ready = await this.#consented(target, id, "service", token);
      return ready.ok ? this.#beginService(target.id, ready.data, place) : ready;
    });
  }

  async #beginService(review: ReviewId, { plan, revision }: Ready, place: Place): Promise<Result<null>> {
    const named = previewOf(plan)?.port ?? null;
    const usual = named === null ? null : { port: named, taken: await portTaken(named) };
    const port = usual === null || usual.taken ? await freePort() : usual.port;
    if (this.#closing !== null) return fail("unavailable", CLOSING);
    // Two starts for one review, from two checkouts, hold different places until here.
    const current = this.#services.get(review);
    if (current !== undefined && live(current)) return fail("invalid_action", "The application is already running for this review.");
    const printed: URL[] = [];
    const log = new Log(secretsOf(this.#env, revision.folder), (line) => {
      if (usual?.taken && saysPortInUse(line, usual.port)) service.blocked = true;
      for (const [text] of line.matchAll(/\bhttp:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\]):\d{1,5}(?:\/[^\s"'<>`)\]]*)?/g)) {
        if (!URL.canParse(text)) continue;
        printed.push(new URL(text.replace(/[.,;:!]+$/, "")));
        if (printed.length > 20) printed.shift();
      }
      this.#tellSoon(review);
    });
    // The application runs on the files as its setup left them, so they are read again when the main step begins.
    // Otherwise an install on a fresh checkout makes the first start look outdated at once.
    const main = plan.steps.find((s) => s.role === "main")?.name;
    const settled = (step: string): void => {
      if (step !== main) return;
      void readCheckout(revision.folder).then(({ revision: after }) => {
        if (!live(service) || after.head !== revision.head || after.branch !== revision.branch || after.folder !== revision.folder) return;
        service.revision = after;
        this.#tellNow(review);
      }, () => {});
    };
    const group = new Group({ steps: plan.steps, cwd: revision.folder, env: environment(this.#env, plan, revision.folder, String(port)) }, log, this.#graceMs, settled);
    const service: Service = { run: randomUUID(), review, plan, place, revision, startedAt: now(), log, group, port, usual, blocked: false, printed, over: new AbortController(), earlier: this.#firstFailure(current), checks: [], lost: null, state: { kind: "starting" }, done: Promise.resolve() };
    this.#services.set(review, service);
    if (usual?.taken) log.say(`[revdoc] Port ${usual.port} is in use by another program, so PORT is ${port} for this run.`);
    service.done = group.ended.then((end) => {
      service.over.abort();
      // A restart that took the place on gives it back itself.
      service.place?.release();
      service.place = null;
      // A failure to start has already said why.
      if (service.state.kind === "stopping") service.state = { kind: "stopped", at: now() };
      else if (live(service)) {
        const why = end.code === 0 ? "The application ended by itself." : failure(end);
        const started = service.state.kind === "ready" || service.lost !== null;
        service.state = { kind: "failed", at: now(), reason: started ? why : startFailure(service, why, true), exitCode: end.code };
      }
      this.#tellNow(review);
    });
    void this.#follow(service).catch((e: unknown) => this.#giveUp(service, reason(e)));
    this.#tellNow(review);
    return ok(null);
  }

  /** What first kept the application from working, over every run since one last did. */
  #firstFailure(service: Service | undefined): ServiceFailure | null {
    if (service === undefined) return null;
    const { state, earlier, run, log, revision } = service;
    if (earlier !== null || state.kind !== "failed") return earlier;
    return { run, at: state.at, reason: state.reason, cause: log.cause, head: revision.head };
  }

  /** Keeps `state` true for as long as the application runs: a server may stop listening while what started it lives on. */
  async #follow(service: Service): Promise<void> {
    const { over, log } = service;
    while (await this.#awaitReady(service)) {
      if (service.state.kind !== "ready") return;
      const { port } = service.state;
      const first = service.checks[0];
      for (let waited = 0; first?.outcome !== "working" && waited < PRINT_MS && !over.signal.aborted; waited += POLL_MS) {
        const page = this.#printedPage(service, port);
        if (page !== null && page !== first?.path) {
          const check = await this.#ask(service, page, over.signal, []);
          if (check !== null) service.checks = [check];
          this.#tellNow(service.review);
          break;
        }
        await this.#pause(service, POLL_MS);
      }
      await this.#stopsListening(service, port);
      if (over.signal.aborted) return;
      service.lost = `The application stopped listening on port ${port}.`;
      service.checks = [];
      service.state = { kind: "starting" };
      log.say(`[revdoc] ${service.lost}`);
      this.#tellNow(service.review);
    }
  }

  async #pause(service: Service, ms: number): Promise<void> {
    await delay(ms, undefined, { signal: service.over.signal }).catch(() => {});
  }

  /** Resolves once none of its processes listens on `port`, or it is over. Two looks must agree, since one may fail. */
  async #stopsListening({ group, over }: Service, port: number): Promise<void> {
    for (let missed = 0; missed < 2 && !over.signal.aborted; ) {
      await delay(missed === 0 ? this.#watchMs : POLL_MS, undefined, { signal: over.signal }).catch(() => {});
      const { id } = group;
      if (id === null || over.signal.aborted) continue;
      const listeners = await listenersOf(id);
      missed = listeners === null || listeners.some((l) => l.port === port) ? 0 : missed + 1;
    }
  }

  /** An explicit project page takes precedence over URLs in development server logs. */
  #printedPage({ printed, plan }: Service, port: number): string | null {
    const configured = previewOf(plan);
    if (configured) return configured.path;
    const url = printed.findLast((u) => u.port === String(port) && u.pathname !== "/") ?? printed.findLast((u) => u.port === String(port));
    return url === undefined ? null : url.pathname + url.search + url.hash;
  }

  /** One page of the ready application, or null when it is over. Another program that has its port now is never asked. */
  async #ask(service: Service, path: string, signal: AbortSignal, stale: readonly StaleReason[], timeout?: number): Promise<RouteCheck | null> {
    if (service.state.kind !== "ready" || service.group.id === null) return null;
    const { origin, port } = service.state;
    const listeners = await listenersOf(service.group.id);
    const own = listeners === null ? !previewOf(service.plan)?.port : listeners.some((l) => l.port === port);
    const answer = own ? await probe({ host: new URL(origin).hostname, port }, path.replace(/#.*$/s, ""), signal, timeout) : NO_ANSWER;
    return signal.aborted ? null : routeCheck(origin + path, answer, now(), stale);
  }

  /** Waits for the application's own processes to answer HTTP, and says whether they did. Whatever else may answer on its port doesn't count. */
  async #awaitReady(service: Service): Promise<boolean> {
    const { group, port, usual, printed, over } = service;
    // A local setup step may need to install dependencies before the server starts.
    const setup = !service.lost && service.plan.source.kind === "project" && service.plan.steps.some(s => s.role === "pre");
    const startupMs = this.#startupMs ?? (setup ? 5 * 60_000 : 60_000);
    const deadline = Date.now() + startupMs;
    // The first thing to go wrong is often the cause of the last.
    let first: string | null = null;
    let last = SILENT;
    let steady = { listeners: "", since: Date.now() };
    while (!over.signal.aborted && Date.now() < deadline) {
      const id = group.id;
      const listeners = id === null ? null : await listenersOf(id);
      const ports = printed.map((url) => Number(url.port));
      const pageAt = (at: number): string => this.#printedPage(service, at) ?? "/";
      // Only the group's own listeners are asked, and only where a connection reaches them and not another program.
      const ask = async (address: Address): Promise<Found> => {
        const own = id === null ? null : await ownAddress(id, address);
        return own === null ? { address, answer: NO_ANSWER } : { address: own, answer: await probe(own, pageAt(own.port).split("#")[0]!, over.signal) };
      };
      const seen = (listeners ?? []).map((l) => l.host + ":" + l.port).sort().join(" ");
      if (seen !== steady.listeners) steady = { listeners: seen, since: Date.now() };
      const settled = Date.now() - steady.since >= this.#settleMs;
      let found: Found | null = null;
      if (usual === null) {
        const address = id === null ? null : chooseAddress(listeners, port, ports);
        const answer = address === null ? null : await ask(address);
        // On another port than the one it got, anything but a page may be an API that started first.
        if (answer !== null && (address?.port === port || settled || isPage(answer))) found = answer;
      } else if (listeners !== null) {
        found = await findPage(listeners, { usual: usual.port, offered: port, taken: usual.taken, printed: ports, settled }, ask);
      }
      if (over.signal.aborted) return false;
      if (found === null) last = unfound(listeners, usual);
      else {
        const { address, answer } = found;
        const path = pageAt(address.port);
        if (usable(answer)) {
          const origin = `http://${address.host}:${address.port}`;
          service.log.forgetCause();
          service.lost = null;
          service.earlier = null;
          service.checks = [routeCheck(origin + path, answer, now(), [])];
          service.state = { kind: "ready", origin, port: address.port, readyAt: now(), printed: null, exposure: address.exposure,
            moved: usual === null || address.port === usual.port ? null : { from: usual.port, taken: usual.taken } };
          this.#tellNow(service.review);
          return true;
        }
        last = answer.status === null ? `Port ${address.port} doesn't answer HTTP.` : `${path} answers with HTTP ${answer.status}.`;
        first ??= last;
      }
      await this.#pause(service, POLL_MS);
    }
    if (!over.signal.aborted) {
      const seen = first === null || first === last ? last : `At first: ${first} At last: ${last}`;
      const why = `The application wasn't ready within ${Math.ceil(startupMs / 1000)} s. ${seen}`;
      this.#giveUp(service, service.lost === null ? startFailure(service, why, false) : `${service.lost} ${why}`);
    }
    return false;
  }

  /** Asks for a page the user names. The address is always the running application's, whatever the route says. */
  async #checkRoute(target: VerificationTarget, { run, route, params }: Extract<VerificationAction, { kind: "check_route" }>): Promise<Result<null>> {
    const service = this.#services.get(target.id);
    if (service === undefined || service.run !== run || service.state.kind !== "ready") return fail("invalid_action", "That application isn't running.");
    const { origin } = service.state;
    const link = resolveRoute(origin, route, params);
    if (link.kind === "refused") return fail("invalid_action", link.reason);
    if (link.kind === "needs") return fail("invalid_action", `The route needs a value for ${link.params.join(", ")}.`);
    const checkout = await readCheckout(target.folder).catch(() => null);
    const offered = checkout === null ? undefined : plansOf(checkout, this.#project?.(target.id)).plans.find((plan) => plan.id === service.plan.id);
    const stale = staleness(service.revision, checkout?.revision ?? null, offered !== undefined && commandDigest(offered) === commandDigest(service.plan));
    const check = await this.#ask(service, link.url.slice(origin.length), service.over.signal, stale, ROUTE_MS);
    if (check === null) return fail("invalid_action", "The application stopped before it answered.");
    service.checks = [check, ...service.checks.filter((c) => c.path !== check.path)].slice(0, KEPT_CHECKS);
    this.#tellNow(target.id);
    return ok(null);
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

  /**
   * Whatever can refuse a restart is checked before the running application is stopped, so such a refusal leaves it
   * running: the new command, and the place in the checkout the new one starts in. That place is held through the stop,
   * so no other start can take it meanwhile.
   *
   * One refusal is left after the stop. Stopping takes time, in which the code may change from what the user was
   * shown, and nothing they were shown can be started then. That refusal says the application is stopped.
   */
  async #restartService(target: VerificationTarget, { run, plan, token }: Extract<VerificationAction, { kind: "restart_service" }>): Promise<Result<null>> {
    const service = this.#services.get(target.id);
    if (service === undefined || service.run !== run) return fail("invalid_action", "That application is no longer running.");
    if (this.#restarting.has(target.id)) return fail("invalid_action", "The application is already restarting.");
    this.#restarting.add(target.id);
    try {
      const ready = await this.#consented(target, plan, "service", token);
      if (!ready.ok) return ready;
      // Nothing is awaited from here to the stop. The running application's own place passes to the new one. A place
      // in another checkout is taken now, and refused now when something else has it.
      let place: Place;
      if (service.place !== null && service.place.key === this.#placeKey(target, "service")) {
        place = service.place;
        service.place = null;
      } else {
        const taken = this.#take(target, "service");
        if (!taken.ok) return taken;
        place = taken.data;
      }
      return await this.#holding(place, async () => {
        await this.#end(service);
        if (this.#closing !== null) return fail("unavailable", CLOSING);
        const still = await this.#consented(target, plan, "service", token);
        if (still.ok) return this.#beginService(target.id, still.data, place);
        return { ok: false, error: { ...still.error, message: `${still.error.message} The application was stopped and not started again.` } };
      });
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
    for (const { id, plan, log } of tests) {
      try {
        this.#history.finish(id, { outcome: "interrupted", exitCode: null, detail: `revdoc closed before "${plan}" finished.`, changedDuringRun: false, log: log.text(STORED_LOG_CHARS) });
      } catch (e) {
        // The next start of the app marks the run interrupted.
        console.error("An interrupted test run couldn't be stored.", e);
      }
    }
    return ended.then(async () => { await Promise.all(tests.map((test) => test.done)); });
  }
}
