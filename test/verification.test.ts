import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numberRuns, readiness, VERIFICATION_SCHEMA, Verification, type ReadinessFacts, type TestStanding, type VerificationAction, type VerificationOptions, type VerificationTarget, type VerificationView } from "../src/core/verification";
import { Group } from "../src/core/verification/group";
import { RunHistory } from "../src/core/verification/history";
import { previewTarget } from "../src/core/verification/projects";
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
  made.exec(VERIFICATION_SCHEMA);
  numberRuns(made);
  for (const id of [ID, OTHER]) made.prepare("INSERT OR IGNORE INTO review(id) VALUES (?)").run(id);
  return made;
}

/** `TMPDIR` is the one variable a script may use to leave the tests a sign of what it did. */
function service(options: VerificationOptions = {}, on = db): Verification {
  const made = new Verification(new RunHistory(on), (id) => told.push(id), { graceMs: 1500, startupMs: 15_000, ...options, env: { ...process.env, TMPDIR: scratch, ...options.env } });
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
  return v.view(on);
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
async function choose(v: Verification, plan: string, required = true, on = target()): Promise<TestStanding> {
  return standing(await accepted(v, { kind: "require_tests", plan, required }, on), plan);
}
/** What verification alone says against finishing. */
async function against(v: Verification, on = target()): Promise<string[]> {
  const review = { git: { kind: "ok", baseSha: "", mergeBase: "", tipSha: on.head }, items: [], files: [{ path: "a", coverage: { approved: true } }], threads: [], rounds: { open: [], underway: [] }, chains: [], itemChains: [], sync: { round: null }, tighten: null };
  return readiness({ review: review as unknown as ReadinessFacts["review"], marks: [], verification: await v.view(on) }).blockers.map((b) => `${b.code} ${b.plan ?? ""}`.trim());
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
  it("invalidates consent for a same-size rewrite even when Git's stat cache reports clean", async () => {
    const path = "settings ü.txt";
    const write = (text: string) => {
      repo.write(path, text + "\r\n");
      // Keep the mtime older than the index so Git won't recheck a racy entry.
      utimesSync(join(repo.root, path), 1_600_000_000, 1_600_000_000);
    };
    repo.write(".gitattributes", "*.txt text eol=crlf\n");
    write("old");
    repo.commit("settings");
    const v = service();
    const shown = await consent(v, "run_tests", "test");
    expect((await v.view(target())).checkout).toMatchObject({ revision: { uncommitted: 0 } });

    write("new");
    expect(git(repo.root, "-c", "core.trustctime=false", "-c", "core.checkStat=minimal", "status", "--porcelain")).toBe("");
    expect(await refusal(v, shown)).toMatch(/changed since it was shown/);
    expect((await v.view(target())).checkout).toMatchObject({ revision: { uncommitted: 1 } });

    write("old");
    expect(await consent(v, "run_tests", "test")).toEqual(shown);
  });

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
    // cmd.exe returns 1 for an unknown command, indistinguishable from an ordinary failure.
    expect((await runTests(v, "test:missing")).run).toMatchObject(posix
      ? { outcome: "failed", exitCode: 127, detail: expect.stringContaining("wasn't found") }
      : { outcome: "failed", exitCode: 1, detail: '"test:missing" exited with code 1.' });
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
    repo.write("background.mjs", `
      import { spawn } from "node:child_process";
      import { once } from "node:events";
      const server = spawn(process.execPath, ["server.mjs"], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
      await once(server.stdout, "data");
      server.stdout.destroy();
      server.unref();
    `);
    manifest({ test: "node background.mjs && node --test" });
    repo.commit("leaves a server");
    const { run } = await runTests(service());
    expect(run?.outcome).toBe("passed");
    expect(running(await pidIn("server.pid"))).toBe(false);
  });
});

describe("the suites a review requires", () => {
  /** Passes or fails by a file outside the repo, so one commit can do both. */
  const UNIT = `node -e "process.exit(require('fs').existsSync(process.env.TMPDIR + '/broken') ? 1 : 0)"`;
  const scripts = { test: "node --test", "test:unit": UNIT, "test:slow": `node -e "setTimeout(() => {}, 60000)"` };
  const broken = (is: boolean): void => (is ? writeFileSync(sign("broken"), "") : rmSync(sign("broken"), { force: true }));
  beforeEach(() => {
    manifest(scripts);
    repo.commit("suites");
  });

  it("keeps the choice over a restart of the app, for that review alone, and holds each suite to the exact commit", async () => {
    const path = sign("data.sqlite");
    db = database(path);
    const first = service();
    expect((await first.view(target())).tests.map((t) => [t.plan, t.requiredBy])).toEqual([["test", "project"], ["test:unit", null], ["test:slow", null]]);
    expect(await choose(first, "test:unit")).toMatchObject({ required: true, requiredBy: "reviewer", run: null });
    expect(await against(first)).toEqual(["tests_not_run test", "tests_not_run test:unit"]);
    await runTests(first);
    expect(await against(first)).toEqual(["tests_not_run test:unit"]);
    await runTests(first, "test:unit");
    expect(await against(first)).toEqual([]);
    await first.close();
    db.close();

    db = database(path);
    const second = service();
    expect(standing(await second.view(target()), "test:unit")).toMatchObject({ requiredBy: "reviewer", stale: [] });
    expect(standing(await second.view(target({ id: OTHER })), "test:unit").requiredBy).toBeNull();
    repo.write("later.txt", "later\n");
    repo.commit("later");
    expect(await against(second)).toEqual(["tests_stale test", "tests_stale test:unit"]);
    await runTests(second);
    expect(await against(second)).toEqual(["tests_stale test:unit"]);
    await choose(second, "test:unit", false);
    expect(await against(second)).toEqual([]);
    db.prepare("DELETE FROM review WHERE id = ?").run(ID);
    expect(db.prepare("SELECT count(*) AS n FROM verification_choice").get()?.n).toBe(0);
  });

  it("runs nothing by being chosen, and refuses what it can't hold a review to", async () => {
    const v = service();
    await choose(v, "test:slow");
    expect(standing(await v.view(target()), "test:slow").run).toBeNull();
    expect(await refusal(v, { kind: "require_tests", plan: "deploy", required: true })).toMatch(/no "deploy" script/);
    expect(await refusal(v, { kind: "require_tests", plan: "deploy", required: false })).toMatch(/knows no "deploy"/);
    expect(await refusal(v, { kind: "require_tests", plan: "test", required: false })).toMatch(/always requires it/);
    expect(standing(await v.view(target())).requiredBy).toBe("project");
  });

  it("isn't finished while any suite runs, or once one was stopped, timed out, interrupted or ran nothing", async () => {
    manifest({ ...scripts, "test:none": `node -e "console.log('# tests 0')"` });
    repo.commit("more");
    const v = service({ testMs: 4000 });
    await runTests(v);
    expect(await against(v)).toEqual([]);

    const started = await accepted(v, await consent(v, "run_tests", "test:slow"));
    expect(await against(v)).toEqual(["tests_running test:slow"]);
    await accepted(v, { kind: "stop_tests", run: standing(started, "test:slow").run!.id });
    expect(standing(await v.view(target()), "test:slow").run).toMatchObject({ outcome: "stopped", detail: '"test:slow" was stopped before it finished.' });
    expect(await against(v)).toEqual(["tests_failed test:slow"]);
    expect((await runTests(v, "test:slow")).run?.outcome).toBe("timed_out");
    expect(await against(v)).toEqual(["tests_failed test:slow"]);
    expect((await runTests(v, "test:none")).run?.outcome).toBe("empty");
    expect(await against(v)).toEqual(["tests_failed test:slow", "tests_failed test:none"]);
    db.exec("UPDATE verification_run SET outcome = 'running', finished_at = NULL WHERE plan = 'test:none'");
    new RunHistory(db).recoverInterrupted();
    expect(standing(await service().view(target()), "test:none").run?.outcome).toBe("interrupted");
    expect(await against(v)).toEqual(["tests_failed test:slow", "tests_failed test:none"]);
  });

  it("never clears a failure by deselecting it, stopping its rerun, moving on, or passing with local edits", async () => {
    const v = service();
    await runTests(v);
    await choose(v, "test:unit");
    broken(true);
    const failed = (await runTests(v, "test:unit")).run!;
    expect(await choose(v, "test:unit", false)).toMatchObject({ required: false, failure: { run: failed.id, outcome: "failed", head: repo.sha("main") } });
    expect(await against(v)).toEqual(["tests_failed test:unit"]);

    repo.write("later.txt", "later\n");
    repo.commit("later");
    await runTests(v);
    expect(await against(v)).toEqual(["tests_failed test:unit"]);

    broken(false);
    repo.write("local.txt", "not committed\n");
    expect(await runTests(v, "test:unit")).toMatchObject({ run: { outcome: "passed" }, stale: [], failure: { run: failed.id } });
    rmSync(join(repo.root, "local.txt"));
    expect(await against(v)).toEqual(["tests_failed test:unit"]);

    expect((await runTests(v, "test:unit")).failure).toBeNull();
    expect(await against(v)).toEqual([]);
  });

  it("asks about a required or failing suite the project dropped, and lets go of that one failure only when told to", async () => {
    const v = service();
    broken(true);
    await runTests(v, "test:unit");
    await choose(v, "test:slow");
    // With the failing command gone, the passing one becomes the project's main command.
    manifest({ "test:other": "node --test" });
    repo.commit("drops the red ones");
    await runTests(v, "test:other");
    expect(await against(v)).toEqual(["tests_missing test:slow", "tests_missing test:unit"]);
    await choose(v, "test:slow", false);
    await choose(v, "test:unit", false);
    expect(await against(v)).toEqual([]);

    // Back again, it is a command like any other, and its failure still stands.
    manifest({ test: "node --test", "test:unit": UNIT });
    repo.commit("restores them");
    await runTests(v);
    expect(await against(v)).toEqual(["tests_failed test:unit"]);
  });

  it("shows a failure that changed the checkout over an older pass, and an active run over both", async () => {
    manifest({ test: "node --test", "test:unit": `node -e "const fs = require('fs'); if (fs.existsSync(process.env.TMPDIR + '/broken')) { fs.writeFileSync('made.txt', ''); process.exit(1) }"` });
    repo.commit("writes when it fails");
    const v = service();
    await runTests(v);
    await runTests(v, "test:unit");
    expect(await against(v)).toEqual([]);
    broken(true);
    await runTests(v, "test:unit");
    rmSync(join(repo.root, "made.txt"));
    expect(standing(await v.view(target()), "test:unit")).toMatchObject({ run: { outcome: "failed" }, stale: ["changed_during_run"] });
    expect(await against(v)).toEqual(["tests_failed test:unit"]);

    const slow = service();
    await choose(slow, "test:unit");
    db.exec(`UPDATE verification_run SET outcome = 'running', finished_at = NULL, head = 'another' WHERE seq = 1`);
    expect(await against(slow)).toEqual(["tests_running test", "tests_stale test:unit"]);
  });

  it("keeps a failure however many runs come after it", async () => {
    const v = service();
    broken(true);
    const { run } = await runTests(v, "test:unit");
    const copy = db.prepare(`INSERT INTO verification_run(id, review_id, plan, command, steps_json, folder, branch, head, inputs, uncommitted, outcome, started_at, finished_at)
      SELECT ?, review_id, 'test', command, steps_json, folder, branch, head, inputs, uncommitted, 'passed', started_at, finished_at FROM verification_run WHERE id = ?`);
    for (let i = 0; i < 150; i += 1) copy.run(`copy ${i}`, run!.id);
    await runTests(v);
    expect(db.prepare("SELECT count(*) AS n FROM verification_run").get()?.n).toBeLessThan(110);
    expect(await against(v)).toEqual(["tests_failed test:unit"]);
  });
});

describe("the application", () => {
  it("starts on a port of its own, is ready once it answers, opens its routes, and stops", async () => {
    // act() reads the checkout again before returning. Hold the server until we observe the starting state.
    repo.write("server.mjs", `
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
while (!existsSync(process.env.TMPDIR + "/allow-listen")) await delay(20);
${SERVER}`);
    repo.commit("wait for the test before listening");
    const v = service();
    const started = await accepted(v, await consent(v, "start_service", "dev"));
    expect(started.service?.state.kind).toBe("starting");
    writeFileSync(sign("allow-listen"), "");
    const ready = await serviceIn(v, "ready");
    expect(ready.run).toBe(started.service?.run);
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
    if (first.state.kind !== "ready") throw new Error();
    const { origin } = first.state;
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
    // The first application is gone. By now Windows may have given its pid to another program, so its address is asked
    // too, where at most the second answers.
    if (posix) expect(running(pid)).toBe(false);
    expect(await fetch(origin + ROUTE).then((res) => res.text(), () => "nothing")).not.toBe("telematics");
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

  it("accepts only concrete launch paths and loopback HTTP addresses with explicit ports", () => {
    expect(previewTarget("/home?q=1#tab")).toEqual({ port: null, path: "/home?q=1#tab" });
    expect(previewTarget("http://localhost:5123/home")).toEqual({ port: 5123, path: "/home" });
    for (const path of ["//example.org", "/orders/:id", "/\\example.org", "http://localhost", "http://localhost:0", "http://localhost:123@remote.test", "http://example.org:123", "https://localhost:123", "file:///tmp/app"]) {
      expect(previewTarget(path), path).toBeNull();
    }
  });

  it.runIf(posix)("runs a shared preview from the checkout and keeps the review item's page separate from the start page", async () => {
    const scripts = [
      { name: "Web", command: "node server.mjs", previewUrl: ROUTE + "#preview", autoOpenPreview: true },
      { name: "Hook", command: "exit 1", previewUrl: "/", runOnWorktreeCreate: true },
      { name: "Cleanup", command: "exit 1", previewUrl: "/", runOnSettle: true },
      { name: "No page", command: "exit 1" },
      { name: "Remote", command: "exit 1", previewUrl: "http://remote.test:3000/" },
    ];
    repo.write("t3.json", JSON.stringify({ scripts }));
    repo.commit("share the project");
    const v = service();
    const { plans, projectProblem } = await v.view(target());
    expect(plans.filter(p => p.purpose === "service").map(p => [p.id, p.primary])).toEqual([["T3 · Web", true], ["dev", false]]);
    expect(plans[0]?.source).toMatchObject({ kind: "t3", state: "committed" });
    expect(standing(await v.view(target())).requiredBy).toBe("project");
    expect(projectProblem).toMatch(/skipped/);
    expect(existsSync(sign("server.pid"))).toBe(false);
    await accepted(v, await consent(v, "start_service", "T3 · Web"));
    const { state, checks } = await serviceIn(v, "ready");
    if (state.kind !== "ready") throw new Error();
    expect(state.printed).toBe(state.origin + ROUTE + "#preview");
    expect(checks[0]).toMatchObject({ outcome: "working" });
  });

  it.runIf(posix)("requires fresh consent when a local project changes and runs setup before starting without package.json", async () => {
    rmSync(join(repo.root, "package.json"));
    repo.commit("no package scripts");
    const project = { setup: 'touch "$TMPDIR/prepared"', command: 'test -f "$TMPDIR/prepared" && node server.mjs', previewUrl: "/old" };
    const v = service({ project: () => project });
    const old = await consent(v, "start_service", "Project default");
    project.previewUrl = ROUTE + "?view=one#tab";
    expect(await refusal(v, old)).toMatch(/changed/);
    expect(existsSync(sign("prepared"))).toBe(false);
    await accepted(v, await consent(v, "start_service", "Project default"));
    const { state } = await serviceIn(v, "ready");
    if (state.kind !== "ready") throw new Error();
    expect(state.printed).toBe(state.origin + project.previewUrl);
    expect(existsSync(sign("prepared"))).toBe(true);
    project.previewUrl = "/other";
    expect((await v.view(target())).service?.stale.length).toBeGreaterThan(0);
  });

  it.runIf(posix)("counts what setup installs as the code the application started on", async () => {
    repo.write(".gitignore", "node_modules\n");
    repo.commit("ignore dependencies");
    const project = { setup: 'mkdir -p node_modules && echo installed > node_modules/.package-lock.json', command: "node server.mjs", previewUrl: ROUTE };
    const v = service({ project: () => project });
    await accepted(v, await consent(v, "start_service", "Project default"));
    await serviceIn(v, "ready");
    await expect.poll(async () => (await v.view(target())).service?.stale).toEqual([]);
    // A change after the start still counts.
    writeFileSync(join(repo.root, "node_modules/.package-lock.json"), "other");
    expect((await v.view(target())).service?.stale).toEqual(["files"]);
  });

  it.runIf(posix)("never asks a stranger on the usual port, and gives up when nothing settles", async () => {
    let hits = 0;
    const stranger = createServer((_, res) => { hits++; res.end("wrong server"); });
    servers.push(stranger);
    await new Promise<void>((done) => stranger.listen(0, "127.0.0.1", done));
    const { port } = stranger.address() as { port: number };
    const command = "node -e \"const s=require('http').createServer((q,r)=>r.end('api'));const go=()=>s.listen(0,'127.0.0.1',()=>setTimeout(()=>{s.closeAllConnections();s.close(go)},300));go()\"";
    const v = service({ startupMs: 2000, graceMs: 300, project: () => ({ command, previewUrl: "http://localhost:" + port + "/review" }) });
    await accepted(v, await consent(v, "start_service", "Project default"));
    expect((await serviceIn(v, "failed")).state).toMatchObject({ reason: expect.stringContaining("port " + port) });
    expect(hits).toBe(0);
  });

  describe.runIf(posix)("with only a path to open", () => {
    const open = async (code: string, options: VerificationOptions = {}) => {
      repo.write("server.mjs", `import { createServer } from "node:http";
const page = createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<h1>page"); });
const api = createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end("{}"); });
const say = (s) => () => console.log("http://127.0.0.1:" + s.address().port + "/");
${code}`);
      repo.commit("a page at a path");
      const v = service({ ...options, project: () => ({ command: "node server.mjs", previewUrl: "/" }) });
      await accepted(v, await consent(v, "start_service", "Project default"));
      const { state } = await serviceIn(v, "ready");
      if (state.kind !== "ready") throw new Error();
      return (await fetch(state.origin)).text();
    };

    it("waits for the page on its PORT when an API on a port of its own answers first", async () => {
      expect(await open(`api.listen(0, "127.0.0.1", () => { say(api)(); setTimeout(() => page.listen(process.env.PORT, "127.0.0.1"), 1200); });`)).toBe("<h1>page");
    });

    it("opens a page that ignores PORT at once, and anything else there once it has settled", async () => {
      expect(await open(`page.listen(0, "127.0.0.1", say(page));`, { settleMs: 60_000 })).toBe("<h1>page");
      expect(await open(`api.listen(0, "127.0.0.1", say(api));`, { settleMs: 500 })).toBe("{}");
    });
  });

  describe.runIf(posix)("with a usual port", () => {
    let hits = 0;
    const stranger = async (host = "127.0.0.1"): Promise<number> => {
      hits = 0;
      const server = createServer((_, res) => { hits++; res.end("wrong copy"); });
      servers.push(server);
      await new Promise<void>((done) => server.listen(0, host, done));
      return (server.address() as { port: number }).port;
    };
    const page = `(q, r) => { r.setHeader("content-type", "text/html"); r.end("<h1>own " + q.url); }`;
    const run = async (port: number, code: string, options: VerificationOptions = {}) => {
      repo.write("server.mjs", `import { createServer } from "node:http";\n${code}`);
      repo.commit("usual port " + port);
      const v = service({ ...options, project: () => ({ command: "node server.mjs", previewUrl: `http://localhost:${port}/review?a=1` }) });
      const before = await v.view(target());
      expect(before.plans[0]!.sets.PORT).toBe(`${port}, or a free port if ${port} is taken`);
      await accepted(v, await consent(v, "start_service", "Project default"));
      return v;
    };
    const settled = async (v: Verification) => {
      const found = await serviceIn(v, "ready");
      if (found.state.kind !== "ready") throw new Error();
      return { ...found, state: found.state };
    };

    it("runs on that port when it is free, and has not moved", async () => {
      const port = await stranger();
      await new Promise((done) => servers.pop()!.close(done));
      const v = await run(port, `createServer(${page}).listen(process.env.PORT, "127.0.0.1");`);
      const { state, log } = await settled(v);
      expect(state).toMatchObject({ port, moved: null, origin: `http://127.0.0.1:${port}`, printed: `http://127.0.0.1:${port}/review?a=1` });
      expect(log).not.toContain("in use by another program");
    });

    it("offers a free PORT when it is taken, says so, and checks and opens pages there", async () => {
      const port = await stranger();
      const v = await run(port, `createServer(${page}).listen(process.env.PORT, "127.0.0.1");`);
      const { run: id, state, log, checks } = await settled(v);
      expect(state.port).not.toBe(port);
      expect(state.moved).toEqual({ from: port, taken: true });
      expect(log).toContain(`Port ${port} is in use by another program, so PORT is ${state.port} for this run.`);
      expect(state.printed).toBe(`${state.origin}/review?a=1`);
      expect(checks).toMatchObject([{ url: state.printed, outcome: "working" }]);
      const asked = await accepted(v, { kind: "check_route", run: id, route: "/orders" });
      expect(asked.service?.checks[0]).toMatchObject({ url: `${state.origin}/orders`, outcome: "working" });
      expect(hits).toBe(0);
    });

    it("follows a server that counts up from the taken port, past an API that started first", async () => {
      const port = await stranger();
      const v = await run(port, `createServer((q, r) => { r.statusCode = 404; r.end("{}"); }).listen(0, "127.0.0.1", () => setTimeout(() => {
  const page = createServer(${page}); let at = ${port};
  page.on("error", () => page.listen(++at, "127.0.0.1")).listen(at, "127.0.0.1");
}, 700));`);
      const from = Date.now();
      const { state } = await settled(v);
      expect(state.port).toBeGreaterThan(port);
      expect(state.port).toBeLessThanOrEqual(port + 100);
      expect(Date.now() - from).toBeLessThan(4500);
      expect(await (await fetch(state.origin + "/a")).text()).toContain("own /a");
      expect(hits).toBe(0);
    });

    it("finds the page on a port nobody named, once what it listens on has settled", async () => {
      const port = await stranger();
      await new Promise((done) => servers.pop()!.close(done));
      const v = await run(port, `createServer((q, r) => { r.statusCode = 404; r.end("{}"); }).listen(0, "127.0.0.1", () => setTimeout(() => createServer(${page}).listen(0, "127.0.0.1"), 300));`, { settleMs: 1000 });
      const { state } = await settled(v);
      expect(state.moved).toEqual({ from: port, taken: false });
      expect(await (await fetch(state.origin + "/a")).text()).toContain("own /a");
    });

    it("opens its own side of a port it shares with another program", async () => {
      const port = await stranger();
      const v = await run(port, `createServer(${page}).listen(${port});`);
      const { state } = await settled(v);
      expect(state).toMatchObject({ port, origin: `http://[::1]:${port}`, moved: null });
      expect(await (await fetch(state.origin + "/a")).text()).toContain("own /a");
      expect(hits).toBe(0);
    });

    it("says that the port is why when the command insists on it, and only suspects it otherwise", async () => {
      const port = await stranger();
      const strict = await run(port, `createServer(${page}).listen(${port}, "127.0.0.1");`);
      expect((await serviceIn(strict, "failed")).state).toMatchObject({ exitCode: 1,
        reason: `Port ${port} is in use by another program, and the start command did not move to another port. Make the command read PORT, or stop the other program.` });
      await strict.close();

      const lingers = await run(port, `process.on("uncaughtException", (e) => console.error(String(e))); setInterval(() => {}, 1000); createServer(${page}).listen(${port}, "127.0.0.1");`, { startupMs: 1500, graceMs: 300 });
      expect((await serviceIn(lingers, "failed")).state).toMatchObject({ reason: expect.stringContaining("did not move to another port") });
      await lingers.close();

      const other = await run(port, `throw new Error("no database");`);
      expect((await serviceIn(other, "failed")).state).toMatchObject({ reason: `"Start" exited with code 1. Port ${port} is in use by another program, which may be why. Make the command read PORT, or stop the other program.` });
      expect(hits).toBe(0);
    });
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

describe("the application's health", () => {
  // Without lsof we cannot establish which interfaces the application bound.
  const exposure = posix ? [] : [{ code: "exposed", fix: null, message: "It isn't known whether other machines can reach the application." }];
  const ready = async (v: Verification) => {
    const found = await serviceIn(v, "ready");
    if (found.state.kind !== "ready") throw new Error();
    return { ...found, state: found.state };
  };
  const start = async (v: Verification, code?: string): Promise<void> => {
    if (code !== undefined) {
      repo.write("server.mjs", code);
      repo.commit("another server");
    }
    await accepted(v, await consent(v, "start_service", "dev"));
  };
  const ANSWERS = `import { createServer } from "node:http";
createServer((q, r) => {
  const status = { "/broken": 500, "/away": 302, "/private": 403 }[q.url.split("?")[0]] ?? (q.url.startsWith("/vehicles/7") ? 200 : 404);
  if (status === 302) r.setHeader("location", "https://elsewhere.example/a?token=1");
  if (status === 500) console.error("TypeError: no such vehicle");
  r.statusCode = status; r.end();
}).listen(process.env.PORT, "127.0.0.1");`;

  it("tells a working page from one that is missing, refused, broken or elsewhere, and from one of older code", async () => {
    const v = service();
    await start(v, ANSWERS);
    const { run, state, checks, problems } = await ready(v);
    expect(checks).toMatchObject([{ path: "/", outcome: "not_found", status: 404 }]);
    expect(problems).toMatchObject([{ code: "route", path: "/", fix: "check_route", message: expect.stringContaining("no page here") }, ...exposure]);

    const ask = async (route: string, params?: Record<string, string>) => (await accepted(v, { kind: "check_route", run, route, ...(params ? { params } : {}) })).service!;
    expect((await ask("/vehicles/:id?tab=1", { id: "7" })).checks[0]).toMatchObject({ path: "/vehicles/7?tab=1", url: `${state.origin}/vehicles/7?tab=1`, outcome: "working", stale: [] });
    expect((await ask("/private")).checks[0]?.outcome).toBe("rejected");
    expect((await ask("/away")).checks[0]).toMatchObject({ outcome: "redirected", detail: "It redirects to elsewhere.example, outside the application." });
    const broken = await ask("/broken");
    expect(broken).toMatchObject({ checks: [{ outcome: "error", status: 500 }, {}, {}, {}, {}], cause: "TypeError: no such vehicle" });
    expect(broken.problems).toMatchObject([{ path: "/broken" }, { path: "/private" }, { path: "/" }, ...exposure]);
    expect((await ask("/broken")).checks).toHaveLength(5);

    repo.write("later.txt", "later\n");
    const older = await ask("/vehicles/7");
    expect(older).toMatchObject({ stale: ["files"], checks: [{ outcome: "working", stale: ["files"] }, {}, {}, {}, {}, {}], problems: [{ code: "outdated", fix: "restart" }, {}, {}, {}, ...exposure] });

    const refuse = (route: string, over: object = {}) => refusal(v, { kind: "check_route", run, route, ...over });
    expect(await refuse("//elsewhere.example/a")).toMatch(/starts with one slash/);
    expect(await refuse("https://elsewhere.example/a")).toMatch(/starts with one slash/);
    expect(await refuse("/vehicles/:id")).toMatch(/needs a value for id/);
    expect(await refuse("/", { run: "another" })).toMatch(/isn't running/);
    const stopped = await accepted(v, { kind: "stop_service", run });
    expect(stopped.service).toMatchObject({ checks: [], problems: [] });
    expect(await refuse("/")).toMatch(/isn't running/);
  });

  it("goes by the page the application prints, also when it prints it late", async () => {
    const v = service();
    await start(v, SERVER.replace("() => console.log(", "() => setTimeout(console.log, 600, "));
    await ready(v);
    await until(async () => (await v.view(target())).service?.checks[0]?.path === ROUTE, "the printed page");
    expect((await v.view(target())).service).toMatchObject({ checks: [{ outcome: "working" }], problems: exposure });
  });

  it("keeps the first cause through later output and failed restarts, until the application works", async () => {
    const v = service({ startupMs: 1500, graceMs: 300 });
    await start(v, `console.error("Error: no database"); for (let i = 0; i < 2000; i++) console.error("Error: retry " + i); process.exit(4);`);
    const first = await serviceIn(v, "failed");
    expect(first.log).not.toContain("no database");
    expect(first).toMatchObject({ cause: "Error: no database", earlierFailure: null, problems: [{ code: "failed", fix: "start", message: '"dev" exited with code 4. First error: Error: no database' }] });
    const cause = { run: first.run, reason: '"dev" exited with code 4.', cause: "Error: no database", head: repo.sha("main") };

    await start(v, `console.error("Error: port in use"); process.exit(5);`);
    const second = await serviceIn(v, "failed");
    expect(second).toMatchObject({ cause: "Error: port in use", earlierFailure: cause });

    repo.write("server.mjs", SERVER);
    repo.commit("works");
    const token = (await v.view(target())).plans.find((p) => p.id === "dev")!.token!;
    const restarted = await accepted(v, { kind: "restart_service", run: second.run, plan: "dev", token });
    if (restarted.service?.state.kind === "starting") expect(restarted.service.earlierFailure).toMatchObject(cause);
    expect(await ready(v)).toMatchObject({ earlierFailure: null, cause: null });
  });

  it.runIf(posix)("says what it first saw when an application gets worse while it starts", async () => {
    const v = service({ startupMs: 2500, graceMs: 300 });
    await start(v, `import { createServer } from "node:http"; const s = createServer((q, r) => { r.statusCode = 503; r.end(); }).listen(process.env.PORT, "127.0.0.1"); setTimeout(() => { s.close(); s.closeAllConnections(); }, 1200); setInterval(() => {}, 1000);`);
    const { state } = await serviceIn(v, "failed");
    expect(state).toMatchObject({ reason: expect.stringMatching(/At first: .*HTTP 503.* At last: Nothing it started listens/) });
  });

  it.runIf(posix)("notices when its server is gone though what started it lives, opens nothing on that port, and finds it again", async () => {
    const v = service({ watchMs: 100 });
    // As a watcher does: the server ends, and its parent starts it again once a file says so.
    await start(v, `import { spawn } from "node:child_process"; import { existsSync } from "node:fs";
const serve = 'require("node:http").createServer((q, r) => r.end("own")).listen(process.env.PORT, "127.0.0.1"); setInterval(() => { if (require("node:fs").existsSync(process.env.TMPDIR + "/crash")) { console.error("Error: crashed"); process.exit(1); } }, 50)';
const run = () => spawn(process.execPath, ["-e", serve], { stdio: "inherit" }).on("exit", () => { const t = setInterval(() => { if (!existsSync(process.env.TMPDIR + "/crash")) { clearInterval(t); run(); } }, 50); });
run();`);
    const { run, state } = await ready(v);
    writeFileSync(sign("crash"), "");
    const gone = await serviceIn(v, "starting");
    expect(gone).toMatchObject({ run, checks: [], cause: "Error: crashed", problems: [{ code: "failed", fix: "restart", message: expect.stringContaining(`stopped listening on port ${state.port}`) }] });

    const stranger = createServer((_, res) => res.end("stranger"));
    servers.push(stranger);
    await new Promise<void>((done) => stranger.listen(state.port, "127.0.0.1", done));
    await new Promise((done) => setTimeout(done, 600));
    expect((await v.view(target())).service?.state.kind).toBe("starting");
    expect(await refusal(v, { kind: "check_route", run, route: "/" })).toMatch(/isn't running/);
    stranger.closeAllConnections();
    await new Promise((done) => stranger.close(done));

    rmSync(sign("crash"));
    expect(await ready(v)).toMatchObject({ run, cause: null, problems: [], checks: [{ outcome: "working" }] });
  });

  it("gives the application nothing of the app's own environment but the names it shows, also after a restart", async () => {
    const own = { NODE_OPTIONS: "--no-warnings", NPM_TOKEN: "npm-token-value", REVIEW_RUNTIME: "private", T3_URL: "http://127.0.0.1:1", PORT: "1", ELECTRON_RUN_AS_NODE: "1", GIT_DIR: "/nowhere" };
    const v = service({ env: own });
    const code = `import { writeFileSync } from "node:fs"; writeFileSync(process.env.TMPDIR + "/env.json", JSON.stringify(process.env));\n${SERVER.replace("import { writeFileSync } from \"node:fs\";", "")}`;
    await start(v, code);
    const first = await ready(v);
    const plan = (await v.view(target())).plans.find((p) => p.id === "dev")!;
    // The shell and the system add these by themselves.
    const added = ["npm_lifecycle_event", "PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"];
    if (!posix) added.push("PROMPT");
    const given = (): Record<string, string> => JSON.parse(readFileSync(sign("env.json"), "utf8"));
    const isolated = (port: number): void => {
      const env = given();
      expect(Object.keys(env).filter((name) => !plan.inherits.includes(name) && !(name in plan.sets) && !added.includes(name))).toEqual([]);
      expect(env.PORT).toBe(String(port));
    };
    isolated(first.state.port);
    await accepted(v, { kind: "restart_service", run: first.run, plan: "dev", token: plan.token! });
    const second = await ready(v);
    expect(second.run).not.toBe(first.run);
    isolated(second.state.port);
  });

  it("starts nothing when the code changes while a restart stops the old one", async () => {
    const v = service();
    await start(v);
    const { run } = await ready(v);
    const token = (await v.view(target())).plans.find((p) => p.id === "dev")!.token!;
    // Windows terminates the process without running a SIGTERM handler. Edit at the
    // same point on both platforms, after the first consent check and before the real stop ends.
    const stop = Group.prototype.stop;
    using stopping = vi.spyOn(Group.prototype, "stop").mockImplementationOnce(function (this: Group) {
      const ended = stop.call(this);
      repo.write("changed.txt", "");
      return ended;
    });
    // The one refusal that can't be known before the stop, and it says what became of the application.
    expect(await refusal(v, { kind: "restart_service", run, plan: "dev", token })).toMatch(/changed since it was shown.* The application was stopped and not started again\.$/);
    expect((await v.view(target())).service).toMatchObject({ run, state: { kind: "stopped" } });
    // Its place was given back, so it starts again once the user has looked at the code as it is.
    await start(v);
    expect((await ready(v)).run).not.toBe(run);
  });

  it("leaves the application running when a restart is refused for the checkout it would start in", async () => {
    const v = service();
    await start(v);
    const { run } = await ready(v);
    const pid = await pidIn("server.pid");
    // The review's branch is checked out in a second folder too, and another review's application runs from there.
    const clone = join(tempDir("review-clone-"), "clone");
    git(repo.root, "clone", "-q", repo.root, clone);
    const there = (id: ReviewId) => target({ id, folder: clone });
    await accepted(v, await consent(v, "start_service", "dev", there(OTHER)), there(OTHER));
    const theirs = await serviceIn(v, "ready", there(OTHER));

    // The restart names the second folder, where the place is taken. Nothing of that depends on stopping the first.
    const token = (await v.view(there(ID))).plans.find((p) => p.id === "dev")!.token!;
    expect(await refusal(v, { kind: "restart_service", run, plan: "dev", token }, there(ID))).toMatch(/already running from this checkout/);
    expect(running(pid)).toBe(true);
    expect((await v.view(target())).service).toMatchObject({ run, state: { kind: "ready" } });
    expect((await v.view(there(OTHER))).service).toMatchObject({ run: theirs.run, state: { kind: "ready" } });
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
    expect(await view).toBe("revdoc is closing.");
    expect(await refusal(v, { kind: "run_tests", plan: "test", token: "" })).toBe("revdoc is closing.");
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
    expect(await Promise.all(answers)).toEqual(["revdoc is closing.", "revdoc is closing."]);
    expect(db.prepare("SELECT count(*) AS n FROM verification_run").get()?.n).toBe(0);
    expect(existsSync(sign("server.pid"))).toBe(false);
  });

  it("marks a run a crash left unfinished as interrupted, and touches no process for it", async () => {
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      const v = service();
      const done = (await runTests(v)).run!;
      db.exec("UPDATE verification_run SET outcome = 'running', finished_at = NULL");
      const other = service();
      expect(standing(await other.view(target())).run).toMatchObject({ id: done.id, outcome: "running" });
      new RunHistory(db).recoverInterrupted();
      expect(standing(await other.view(target())).run).toMatchObject({ id: done.id, outcome: "interrupted", detail: expect.stringContaining("closed before") });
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
