import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Verification, type TestStanding, type VerificationAction, type VerificationOptions, type VerificationTarget, type VerificationView } from "../src/core/verification";
import type { ReviewId } from "../src/core/types";
import { disposeTemps, git, makeRepo, tempDir, until, type TestRepo } from "./helpers";

const ID = "demo-review" as ReviewId;
const OTHER = "other-review" as ReviewId;
const ROUTE = "/vehicle/configuration/telematics";
const posix = process.platform !== "win32";

const SERVER = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.TMPDIR + "/server.pid", String(process.pid));
const port = Number(process.env.PORT);
createServer((req, res) => { res.statusCode = req.url === "${ROUTE}" ? 200 : 404; res.end("telematics"); })
  .listen(port, "127.0.0.1", () => console.log("Telematics at http://127.0.0.1:" + port + "${ROUTE}"));
`;
const PASSING = `import { test } from "node:test";\ntest("adds", () => {});\n`;
const FAILING = `import { test } from "node:test";\ntest("adds", () => { throw new Error("2 is not 3"); });\n`;

let repo: TestRepo;
let db: DatabaseSync;
let scratch: string;
let told: ReviewId[];
const open: Verification[] = [];
const servers: Server[] = [];

function database(path = ":memory:"): DatabaseSync {
  const made = new DatabaseSync(path);
  made.exec("PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS review(id TEXT PRIMARY KEY)");
  for (const id of [ID, OTHER]) made.prepare("INSERT OR IGNORE INTO review(id) VALUES (?)").run(id);
  return made;
}

/** `TMPDIR` is the one variable a script may use to leave the tests a sign of what it did. */
function service(options: VerificationOptions = {}, on = db): Verification {
  const made = new Verification(on, (id) => told.push(id), { graceMs: 1500, startupMs: 15_000, ...options, env: { ...process.env, TMPDIR: scratch, ...options.env } });
  open.push(made);
  return made;
}

const target = (over: Partial<VerificationTarget> = {}): VerificationTarget => ({ id: ID, folder: repo.root, branch: "main", head: repo.sha("main"), ...over });
const manifest = (scripts: Record<string, string>): void => repo.write("package.json", JSON.stringify({ name: "telematics", version: "1.2.3", type: "module", scripts }));
const sign = (name: string): string => join(scratch, name);
const standing = (view: VerificationView, plan = "test"): TestStanding => view.tests.find((t) => t.plan === plan)!;

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function pidIn(name: string): Promise<number> {
  await until(() => existsSync(sign(name)) && readFileSync(sign(name), "utf8") !== "", name);
  return Number(readFileSync(sign(name), "utf8"));
}

async function consent(v: Verification, kind: "run_tests" | "start_service", plan: string, on = target()): Promise<VerificationAction> {
  const token = (await v.view(on)).plans.find((p) => p.id === plan)?.token;
  if (typeof token !== "string") throw new Error(`no token for ${plan}`);
  return { kind, plan, token };
}
async function accepted(v: Verification, action: VerificationAction, on = target()): Promise<VerificationView> {
  const result = await v.act(on, action);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}
async function refusal(v: Verification, action: VerificationAction, on = target()): Promise<string> {
  const result = await v.act(on, action);
  if (result.ok) throw new Error("the action was accepted");
  return result.error.message;
}
async function testsOver(v: Verification, plan = "test", on = target()): Promise<TestStanding> {
  await until(async () => standing(await v.view(on), plan).run?.outcome !== "running", "the tests to end", 25_000);
  return standing(await v.view(on), plan);
}
async function runTests(v: Verification, plan = "test", on = target()): Promise<TestStanding> {
  await accepted(v, await consent(v, "run_tests", plan, on), on);
  return testsOver(v, plan, on);
}
async function serviceIn(v: Verification, kind: string, on = target()): Promise<NonNullable<VerificationView["service"]>> {
  await until(async () => {
    const state = (await v.view(on)).service?.state;
    if (state?.kind === "failed" && kind !== "failed") throw new Error(state.reason);
    return state?.kind === kind;
  }, `the service to be ${kind}`, 25_000);
  return (await v.view(on)).service!;
}

beforeEach(() => {
  repo = makeRepo();
  scratch = tempDir("review-scratch-");
  told = [];
  db = database();
  manifest({ dev: "node server.mjs", test: "node --test" });
  repo.write("server.mjs", SERVER);
  repo.write("test/telematics.test.mjs", PASSING);
  repo.write(".gitignore", "ignored/\n.env\n");
  repo.commit("demo");
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((v) => v.close()));
  for (const server of servers.splice(0)) server.close();
  disposeTemps();
});

describe("what a project offers", () => {
  it("shows the exact commands with their hooks, where they come from and what they are given", async () => {
    manifest({ pretest: "echo before", test: "node --test", posttest: "echo after", "test:unit": "node --test test", "test:watch": "node --test --watch", start: "node server.mjs", dev: "node server.mjs", deploy: "rm -rf /", prepare: "echo no" });
    repo.commit("more scripts");
    const { plans, checkout } = await service({ env: { STRIPE_API_KEY: "sk_live_something_real" } }).view(target());
    expect(checkout).toMatchObject({ kind: "ok", reason: null, revision: { head: repo.sha("main"), branch: "main", uncommitted: 0 } });
    expect(plans.map((p) => [p.id, p.purpose, p.primary])).toEqual([["test", "test", true], ["dev", "service", true], ["test:unit", "test", false], ["start", "service", false]]);
    expect(plans[0]?.steps).toEqual([
      { role: "pre", name: "pretest", command: "echo before" },
      { role: "main", name: "test", command: "node --test" },
      { role: "post", name: "posttest", command: "echo after" },
    ]);
    expect(plans[0]?.source).toMatchObject({ kind: "manifest", file: "package.json", state: "committed" });
    expect(plans[1]?.sets).toMatchObject({ PORT: "<dynamic>", HOST: "127.0.0.1" });
    expect(plans[1]?.inherits).toContain("PATH");
    expect(plans[1]?.inherits).not.toContain("STRIPE_API_KEY");
    expect(() => structuredClone(plans)).not.toThrow();
  });

  it("says when the manifest isn't the committed one, and offers nothing from one it can't trust", async () => {
    const v = service();
    manifest({ test: "node --test test" });
    expect((await v.view(target())).plans[0]?.source).toMatchObject({ state: "modified" });

    repo.write("package.json", "{ nope");
    expect(await v.view(target())).toMatchObject({ plans: [], planProblem: "package.json isn't valid JSON." });

    const outside = sign("package.json");
    writeFileSync(outside, JSON.stringify({ scripts: { test: "true" } }));
    rmSync(join(repo.root, "package.json"));
    symlinkSync(outside, join(repo.root, "package.json"));
    expect((await v.view(target())).plans).toEqual([]);
  });

  it("offers Node's test runner to a project with no manifest that has test files, and runs it", async () => {
    rmSync(join(repo.root, "package.json"));
    repo.commit("no manifest");
    const v = service();
    expect((await v.view(target())).plans).toMatchObject([{ id: "node --test", purpose: "test", primary: true, source: { kind: "built-in", testFiles: 1 } }]);
    expect((await runTests(v, "node --test")).run).toMatchObject({ outcome: "passed", exitCode: 0 });

    git(repo.root, "rm", "-rq", "test");
    repo.commit("no tests");
    expect((await v.view(target())).plans).toEqual([]);
  });
});

describe("consent", () => {
  it("runs nothing without the token of exactly what was shown", async () => {
    manifest({ test: "node --test", dev: "node server.mjs", "test:unit": `node -e "require('fs').writeFileSync(process.env.TMPDIR + '/ran', '')"` });
    repo.commit("scripts");
    const v = service();
    const shown = await consent(v, "run_tests", "test:unit");
    if (shown.kind !== "run_tests") throw new Error();

    expect(await refusal(v, { ...shown, token: "" })).toMatch(/changed since it was shown/);
    expect(await refusal(v, { ...shown, plan: "test" })).toMatch(/changed since it was shown/);
    expect(await refusal(v, { ...shown, plan: "rm -rf /" })).toMatch(/no "rm -rf \/" script/);
    expect(await refusal(v, { kind: "start_service", plan: "test:unit", token: shown.token })).toMatch(/no "test:unit" script to run as the application/);
    expect(await refusal(v, shown, target({ id: OTHER }))).toMatch(/changed since it was shown/);
    expect(await refusal(service(), shown)).toMatch(/changed since it was shown/);

    repo.write("server.mjs", "// edited after the user looked\n");
    expect(await refusal(v, shown)).toMatch(/changed since it was shown/);
    expect(existsSync(sign("ran"))).toBe(false);

    git(repo.root, "checkout", "-q", "server.mjs");
    await accepted(v, shown);
    await testsOver(v, "test:unit");
    expect(existsSync(sign("ran"))).toBe(true);
  });

  it("refuses a checkout at another commit or branch than the review shows", async () => {
    const v = service();
    const shown = await consent(v, "run_tests", "test");
    const on = target();
    repo.write("later.txt", "later\n");
    repo.commit("later");
    const view = await v.view(on);
    expect(view.checkout).toMatchObject({ kind: "ok", reason: expect.stringContaining("the review shows") });
    expect(view.plans.every((p) => p.token === null)).toBe(true);
    expect(await refusal(v, shown, on)).toMatch(/The checkout is at/);

    git(repo.root, "checkout", "-q", "-b", "side");
    expect(await refusal(v, shown, target())).toMatch(/has side out/);
    expect((await v.view(target({ folder: join(repo.root, "test") }))).checkout).toEqual({ kind: "unavailable", reason: "The folder isn't the top of a checkout." });
    expect((await v.view(target({ folder: join(repo.root, "nowhere") }))).checkout.kind).toBe("unavailable");
  });
});

describe("tests", () => {
  it("passes, keeps the output, tells of the change, and gives scripts none of the app's secrets", async () => {
    manifest({ pretest: "echo hook ran", test: `node --test && node -e "console.log('key=' + process.env.STRIPE_API_KEY, 'ci=' + process.env.CI, process.env.npm_lifecycle_event)"` });
    repo.commit("print");
    const v = service({ env: { STRIPE_API_KEY: "sk_live_something_real" } });
    const { run, stale, required } = await runTests(v);
    expect({ stale, required }).toEqual({ stale: [], required: true });
    expect(run).toMatchObject({ outcome: "passed", exitCode: 0, detail: null, changedDuringRun: false, revision: { head: repo.sha("main"), uncommitted: 0 } });
    expect(run?.log).toContain("hook ran");
    expect(run?.log).toContain("ci=1 test");
    expect(run?.log).not.toContain("sk_live");
    expect(told).toContain(ID);
  });

  it("reports a failure, a hook that stops the rest, a missing command and a run of no tests as what they are", async () => {
    repo.write("test/telematics.test.mjs", FAILING);
    manifest({
      test: "node --test",
      "pretest:unit": "exit 3", "test:unit": "echo never",
      "test:missing": "no-such-command-here",
      "test:none": "node --test ignored-name-*.js || node -e \"console.log('# tests 0')\"",
    });
    repo.commit("broken");
    const v = service();
    const failed = await runTests(v);
    expect(failed.run).toMatchObject({ outcome: "failed", exitCode: 1, detail: '"test" exited with code 1.' });
    expect(failed.run?.log).toContain("2 is not 3");
    const hook = await runTests(v, "test:unit");
    expect(hook.run).toMatchObject({ outcome: "failed", exitCode: 3, detail: '"pretest:unit" exited with code 3.' });
    expect(hook.run?.log).not.toContain("never");
    expect((await runTests(v, "test:missing")).run).toMatchObject({ outcome: "failed", exitCode: 127, detail: expect.stringContaining("wasn't found") });
    expect((await runTests(v, "test:none")).run).toMatchObject({ outcome: "empty" });
  });

  it("goes stale when the code, its ignored settings, the branch, the checkout or the command changes, and current again when it is put back", async () => {
    const v = service();
    const passed = await runTests(v);
    expect(passed.stale).toEqual([]);
    const reasons = async (on = target()) => standing(await v.view(on)).stale;

    // The same size and the same modification time: only the content tells.
    const file = join(repo.root, "server.mjs");
    const { atime, mtime } = statSync(file);
    writeFileSync(file, SERVER.replace("telematics", "telemetric"));
    utimesSync(file, atime, mtime);
    expect(statSync(file).size).toBe(Buffer.byteLength(SERVER));
    expect(await reasons()).toEqual(["files"]);
    // Between two edits git says the same of the file, so only its bytes can tell them apart.
    const inputs = async () => ((await v.view(target())).checkout as { revision: { inputs: string } }).revision.inputs;
    const edited = await inputs();
    writeFileSync(file, SERVER.replace("telematics", "telepathic"));
    utimesSync(file, atime, mtime);
    expect(await inputs()).not.toBe(edited);
    writeFileSync(file, SERVER);
    expect(await reasons()).toEqual([]);

    repo.write("new.txt", "untracked\n");
    expect(await reasons()).toEqual(["files"]);
    rmSync(join(repo.root, "new.txt"));
    repo.write(".env", "FLAG=on\n");
    expect(await reasons()).toEqual(["files"]);
    expect((await v.view(target())).checkout).toMatchObject({ revision: { uncommitted: 0 } });
    rmSync(join(repo.root, ".env"));

    // Git never reports a file with this flag, so it is read all the same.
    git(repo.root, "update-index", "--assume-unchanged", "server.mjs");
    writeFileSync(file, "// hidden\n");
    expect((await v.view(target())).checkout).toMatchObject({ revision: { uncommitted: 1 } });
    expect(await reasons()).toContain("files");
    writeFileSync(file, SERVER);
    git(repo.root, "update-index", "--no-assume-unchanged", "server.mjs");
    expect(await reasons()).toEqual([]);

    manifest({ dev: "node server.mjs", test: "node --test test" });
    expect(await reasons()).toEqual(["files", "command"]);
    git(repo.root, "checkout", "-q", "package.json");

    git(repo.root, "checkout", "-q", "-b", "side");
    expect(await reasons(target({ branch: "side" }))).toEqual(["branch"]);
    const tree = join(tempDir("review-tree-"), "tree");
    git(repo.root, "worktree", "add", "-q", tree, "main");
    expect(await reasons(target({ folder: tree }))).toEqual(["checkout"]);
    git(repo.root, "worktree", "remove", "--force", tree);
    git(repo.root, "checkout", "-q", "main");

    repo.write("later.txt", "later\n");
    repo.commit("later");
    expect(await reasons()).toEqual(["commit"]);
    const last = target();
    renameSync(join(repo.root, ".git"), join(scratch, "git"));
    expect(await reasons(last)).toContain("unreadable");
  });

  it("vouches for nothing when the checkout changed while the tests ran", async () => {
    manifest({ test: "node --test && echo made > made.txt" });
    repo.commit("writes");
    const { run, stale } = await runTests(service());
    expect(run).toMatchObject({ outcome: "passed", changedDuringRun: true });
    expect(stale).toEqual(["files", "changed_during_run"]);
  });

  it("keeps each revision's result across a restart of the app, and prefers the one for the code as it is", async () => {
    const path = sign("data.sqlite");
    db = database(path);
    const first = service();
    const old = (await runTests(first)).run!;
    repo.write("test/telematics.test.mjs", FAILING);
    repo.commit("break it");
    const broken = (await runTests(first)).run!;
    expect(broken.outcome).toBe("failed");
    await first.close();
    db.close();

    db = database(path);
    const second = service();
    expect(standing(await second.view(target()))).toMatchObject({ run: { id: broken.id, outcome: "failed", log: expect.stringContaining("2 is not 3") }, stale: [] });
    git(repo.root, "reset", "-q", "--hard", old.revision.head);
    expect(standing(await second.view(target()))).toMatchObject({ run: { id: old.id, outcome: "passed" }, stale: [] });
    expect(standing(await second.view(target({ id: OTHER }))).run).toBeNull();
    db.prepare("DELETE FROM review WHERE id = ?").run(ID);
    expect(standing(await second.view(target())).run).toBeNull();
  });

  it("allows one run in a checkout at a time, and a slow run never overwrites a newer result", async () => {
    const slow = `node -e "setTimeout(() => {}, 60000)"`;
    manifest({ test: slow, "test:unit": "node --test" });
    repo.commit("slow");
    const v = service();
    const action = await consent(v, "run_tests", "test");
    const both = await Promise.all([v.act(target(), action), v.act(target(), action)]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await refusal(v, await consent(v, "run_tests", "test:unit"))).toMatch(/already running/);
    expect(await refusal(v, await consent(v, "run_tests", "test:unit", target({ id: OTHER })), target({ id: OTHER }))).toMatch(/already running/);

    const run = standing(await v.view(target())).run!;
    expect(run.outcome).toBe("running");
    expect(await refusal(v, { kind: "stop_tests", run: "another" })).toMatch(/already over/);
    expect(await refusal(v, { kind: "stop_tests", run: run.id }, target({ id: OTHER }))).toMatch(/already over/);

    // The branch moves on while it runs. Its end is written to its own row, on the commit it started from.
    const before = target();
    manifest({ test: "node --test", "test:unit": "node --test" });
    repo.commit("fast");
    expect(standing(await accepted(v, { kind: "stop_tests", run: run.id }))).toMatchObject({ run: { outcome: "stopped", changedDuringRun: true, revision: { head: before.head } }, stale: expect.arrayContaining(["commit"]) });
    const newer = await runTests(v);
    expect(newer).toMatchObject({ run: { outcome: "passed", revision: { head: repo.sha("main") } }, stale: [] });
    expect(await refusal(v, { kind: "stop_tests", run: run.id })).toMatch(/already over/);
  });

  it("holds the app's claim on the checkout for as long as the tests run", async () => {
    let held = 0;
    let busy = true;
    const v = service({ claim: () => (busy ? null : ((held += 1), () => void (held -= 1))) });
    const action = await consent(v, "run_tests", "test");
    expect(await refusal(v, action)).toMatch(/being changed/);
    busy = false;
    await accepted(v, action);
    expect(held).toBe(1);
    await testsOver(v);
    await until(() => held === 0, "the claim to be given back");
  });

  it("ends a run that takes too long, with the processes it started", async () => {
    manifest({ test: `node -e "require('fs').writeFileSync(process.env.TMPDIR + '/slow.pid', String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" & wait` });
    repo.commit("hangs");
    const { run } = await runTests(service({ testMs: 1200, graceMs: 300 }));
    expect(run).toMatchObject({ outcome: "timed_out", detail: expect.stringContaining("didn't finish") });
    expect(running(await pidIn("slow.pid"))).toBe(false);
  });

  it("ends a server the tests left running", async () => {
    manifest({ test: "PORT=0 node server.mjs & sleep 1; node --test" });
    repo.commit("leaves a server");
    const { run } = await runTests(service());
    expect(run?.outcome).toBe("passed");
    expect(running(await pidIn("server.pid"))).toBe(false);
  });
});

describe("the application", () => {
  it("starts on a port of its own, is ready once it answers, opens its routes, and stops", async () => {
    const v = service();
    const started = await accepted(v, await consent(v, "start_service", "dev"));
    expect(started.service?.state.kind).toBe("starting");
    const ready = await serviceIn(v, "ready");
    if (ready.state.kind !== "ready") throw new Error();
    const { origin, port, printed, exposure } = ready.state;
    expect(origin).toBe(`http://127.0.0.1:${port}`);
    expect(printed).toBe(`${origin}${ROUTE}`);
    if (posix) expect(exposure).toBe("loopback");
    expect(await (await fetch(printed!)).text()).toBe("telematics");
    expect(ready.stale).toEqual([]);
    expect(await refusal(v, await consent(v, "start_service", "dev"))).toMatch(/already running/);
    expect(await refusal(v, await consent(v, "start_service", "dev", target({ id: OTHER })), target({ id: OTHER }))).toMatch(/already running from this checkout/);

    // Tests may run beside it, and code that moved on shows.
    expect((await runTests(v)).run?.outcome).toBe("passed");
    repo.write("later.txt", "later\n");
    expect((await v.view(target())).service?.stale).toEqual(["files"]);

    const pid = await pidIn("server.pid");
    const stopped = await accepted(v, { kind: "stop_service", run: ready.run });
    expect(stopped.service?.state.kind).toBe("stopped");
    expect(running(pid)).toBe(false);
    await expect(fetch(origin)).rejects.toThrow();
    expect(await refusal(v, { kind: "stop_service", run: ready.run })).toMatch(/no longer running/);
  });

  it("restarts as a new run, and leaves the running one alone when the restart is refused", async () => {
    const v = service();
    const action = await consent(v, "start_service", "dev");
    if (action.kind !== "start_service") throw new Error();
    await accepted(v, action);
    const first = await serviceIn(v, "ready");
    const pid = await pidIn("server.pid");
    const restart = { kind: "restart_service", run: first.run, plan: "dev", token: action.token } as const;

    repo.write("server.mjs", SERVER.replace('res.end("telematics")', 'res.end("second")'));
    expect(await refusal(v, restart)).toMatch(/changed since it was shown/);
    expect(running(pid)).toBe(true);

    const token = (await v.view(target())).plans.find((p) => p.id === "dev")!.token!;
    const both = await Promise.all([v.act(target(), { ...restart, token }), v.act(target(), { ...restart, token })]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    const second = await serviceIn(v, "ready");
    expect(second.run).not.toBe(first.run);
    expect(running(pid)).toBe(false);
    expect(second).toMatchObject({ stale: [], revision: { uncommitted: 1 } });
    if (second.state.kind === "ready") expect(await (await fetch(second.state.printed!)).text()).toBe("second");
    expect(await refusal(v, { kind: "stop_service", run: first.run })).toMatch(/no longer running/);
    expect((await v.view(target())).service?.state.kind).toBe("ready");
  });

  it("says why it failed to start or stopped by itself, and starts again after", async () => {
    repo.write("server.mjs", "console.error('no database'); process.exit(4);\n");
    repo.commit("crashes");
    const v = service();
    await accepted(v, await consent(v, "start_service", "dev"));
    const failed = await serviceIn(v, "failed");
    expect(failed.state).toMatchObject({ kind: "failed", exitCode: 4, reason: '"dev" exited with code 4.' });
    expect(failed.log).toContain("no database");

    repo.write("server.mjs", SERVER);
    repo.commit("fixed");
    await accepted(v, await consent(v, "start_service", "dev"));
    await serviceIn(v, "ready");
    process.kill(await pidIn("server.pid"), "SIGKILL");
    expect((await serviceIn(v, "failed")).state).toMatchObject({ kind: "failed" });
  });

  it.runIf(posix)("isn't ready when it errors, speaks no HTTP or listens nowhere, and is ended then", async () => {
    const v = service({ startupMs: 1500, graceMs: 300 });
    const fails = async (code: string): Promise<string> => {
      repo.write("server.mjs", `import { writeFileSync } from "node:fs"; writeFileSync(process.env.TMPDIR + "/server.pid", String(process.pid));\n${code}`);
      repo.commit(code.slice(0, 20));
      await accepted(v, await consent(v, "start_service", "dev"));
      const { state } = await serviceIn(v, "failed");
      const pid = await pidIn("server.pid");
      await until(() => !running(pid), "the process to end");
      rmSync(sign("server.pid"));
      return state.kind === "failed" ? state.reason : "";
    };
    expect(await fails(`import { createServer } from "node:http"; createServer((q, r) => { r.statusCode = 503; r.end(); }).listen(process.env.PORT, "127.0.0.1");`)).toContain("HTTP 503");
    expect(await fails(`import { createServer } from "node:net"; createServer((s) => s.end("hello\\n")).listen(process.env.PORT, "127.0.0.1");`)).toContain("doesn't answer HTTP");
    expect(await fails("setInterval(() => {}, 1000);")).toContain("Nothing it started listens");
  });

  it.runIf(posix)("trusts only what its own processes listen on: not another server it names, and a port it chose itself", async () => {
    const stranger = createServer((_, res) => res.end("stranger"));
    servers.push(stranger);
    await new Promise<void>((done) => stranger.listen(0, "127.0.0.1", done));
    const { port } = stranger.address() as { port: number };
    repo.write("server.mjs", `console.log("Ready at http://127.0.0.1:${port}/"); setInterval(() => {}, 1000);`);
    repo.commit("names a stranger");
    const v = service({ startupMs: 1200, graceMs: 300 });
    await accepted(v, await consent(v, "start_service", "dev"));
    expect((await serviceIn(v, "failed")).state).toMatchObject({ reason: expect.stringContaining("Nothing it started listens") });

    repo.write("server.mjs", `import { createServer } from "node:http"; const s = createServer((q, r) => r.end("own")).listen(0, () => console.log("http://localhost:" + s.address().port + "/app."));`);
    repo.commit("its own port, on every interface");
    const w = service();
    await until(async () => (await w.act(target(), await consent(w, "start_service", "dev"))).ok, "the start");
    const { state } = await serviceIn(w, "ready");
    if (state.kind !== "ready") throw new Error();
    expect(state).toMatchObject({ exposure: "network", printed: `${state.origin}/app` });
    expect(await (await fetch(state.origin)).text()).toBe("own");
  });
});

describe("closing", () => {
  it("ends every process, stores the interrupted run, and writes nothing after the database is closed", async () => {
    manifest({ dev: "node server.mjs", test: `node -e "require('fs').writeFileSync(process.env.TMPDIR + '/test.pid', String(process.pid)); console.log('half way'); setInterval(() => {}, 1000)"` });
    repo.commit("long tests");
    const path = sign("data.sqlite");
    db = database(path);
    const v = service();
    await accepted(v, await consent(v, "start_service", "dev"));
    await serviceIn(v, "ready");
    await accepted(v, await consent(v, "run_tests", "test"));
    const pids = [await pidIn("server.pid"), await pidIn("test.pid")];
    await until(async () => standing(await v.view(target())).run?.log.includes("half way") === true, "output");
    const view = v.view(target()).then(() => "answered", (e: Error) => e.message);
    const closed = v.close();
    db.close();
    const count = told.length;
    await closed;
    expect(pids.map(running)).toEqual([false, false]);
    expect(await view).toBe("Review Assistant is closing.");
    expect(await refusal(v, { kind: "run_tests", plan: "test", token: "" })).toBe("Review Assistant is closing.");
    expect(told.length).toBe(count);
    expect(v.close()).toBe(closed);

    db = database(path);
    expect(standing(await service().view(target())).run).toMatchObject({ outcome: "interrupted", log: "half way" });
  });

  it("starts nothing for an action that was still being checked", async () => {
    const v = service();
    const actions = [await consent(v, "start_service", "dev"), await consent(v, "run_tests", "test")];
    const answers = actions.map((action) => refusal(v, action));
    await v.close();
    expect(await Promise.all(answers)).toEqual(["Review Assistant is closing.", "Review Assistant is closing."]);
    expect(db.prepare("SELECT count(*) AS n FROM verification_run").get()?.n).toBe(0);
    expect(existsSync(sign("server.pid"))).toBe(false);
  });

  it("marks a run a crash left unfinished as interrupted, and touches no process for it", async () => {
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      const v = service();
      const done = (await runTests(v)).run!;
      db.exec("UPDATE verification_run SET outcome = 'running', finished_at = NULL");
      expect(standing(await service().view(target())).run).toMatchObject({ id: done.id, outcome: "interrupted", detail: expect.stringContaining("closed before") });
      expect(running(bystander.pid!)).toBe(true);
      const columns = db.prepare("SELECT name FROM pragma_table_info('verification_run')").all().map((c) => c.name);
      expect(columns.filter((c) => /pid|port/.test(String(c)))).toEqual([]);
    } finally {
      bystander.kill("SIGKILL");
    }
  });

  it.runIf(posix)("takes the processes down when the app dies without closing", async () => {
    // A process of its own stands in for the app, and is killed as a crash would.
    const group = pathToFileURL(join(import.meta.dirname, "../src/core/verification/group.ts")).href;
    const job = { steps: [{ name: "dev", command: "node server.mjs & node server.mjs; wait" }], cwd: repo.root, env: { PATH: process.env.PATH, TMPDIR: scratch, PORT: "0" } };
    const app = spawn(process.execPath, ["--input-type=module", "-e", `import { Group } from ${JSON.stringify(group)}; new Group(${JSON.stringify(job)}, { write() {}, end() {} }, 1000); setInterval(() => {}, 1000);`], { stdio: "ignore" });
    const pid = await pidIn("server.pid");
    expect(running(pid)).toBe(true);
    app.kill("SIGKILL");
    await until(() => !running(pid), "the application to end");
  });
});

describe("a script that isn't there to run", () => {
  it.runIf(posix)("is found beside the project's own tools first", async () => {
    repo.write("node_modules/.bin/check-telematics", "#!/bin/sh\necho local tool\n");
    chmodSync(join(repo.root, "node_modules/.bin/check-telematics"), 0o755);
    manifest({ test: "check-telematics" });
    repo.commit("local tool");
    expect((await runTests(service({ env: { PATH: "/usr/bin:/bin" } }))).run).toMatchObject({ outcome: "passed", log: "local tool" });
  });
});
