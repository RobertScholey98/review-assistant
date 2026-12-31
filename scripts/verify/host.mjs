// npm run verify:host. What docs/v2/host-split.md promises of the host, on the real host, CLI and desktop app, on a
// temporary home. A real writer runs on the installed codex or claude CLI against a mock model on this machine, so
// nothing is billed, and the mock holds its answer open for as long as a step needs the writer at work. In order:
//   1. an idle host exits by itself and leaves a stale api.json, and `review host status` starts none
//   2. two `review host start` at once give one host, and a third host on the same home fails and names it
//   3. `review host stop` is refused with invalid_action while a writer is working
//   4. the desktop app attaches to that host and shows the writer at work; closing it leaves the host and the writer,
//      which finishes with no window open; the app, opened again, shows the reply
//   5. a host of another build is stopped and replaced by the desktop app that finds it
//   6. `review host stop --force` stops a host whose writer is working
// The app opens three times, in steps 4 and 5, and its windows let the mouse through. KEEP=1 keeps the temporary
// folder. It prints VERIFIED, or exits non-zero with the step that failed.
//
// Step 5 writes another id into dist/build-id for as long as an older host takes to start, then puts the real one
// back. The real one also goes back on any way out of the script.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliPath, commit, git, initRepo, readJson, reads, requireBuilt, root, sleep, uiClient, write } from "../lib/harness.mjs";
import { attachHost, findHost, launchRun, localPost } from "../lib/launch.mjs";
import { createMockModel, homeEnv, installedProvider, writeProviderConfig } from "../lib/mockProvider.mjs";

requireBuilt("dist/server/host.js", "dist/cli/main.js", "dist/electron/main.cjs", "dist/renderer/index.html", "dist/build-id");
const quit = (message) => {
  console.error(message);
  process.exit(1);
};
if (!existsSync(join(root, "runtime", "dist", "bin.mjs"))) quit("runtime/dist/bin.mjs is missing; run node runtime/build.mjs first");
// The CLI, the host and the build id are this checkout's, so a packaged app would be another build from the start.
if (process.env.REVIEW_PACKAGED) quit("verify:host runs this checkout's build; unset REVIEW_PACKAGED");
const provider = installedProvider();
if (provider === null) quit("neither codex nor claude is on PATH; this script needs one of the two CLIs, which it points at a mock model");

// ---- the build id ----

const buildFile = join(root, "dist", "build-id");
const OLDER = "verify-host-older";
const buildText = readFileSync(buildFile, "utf8");
// `buildId()` answers `dev` for an empty file.
const BUILD = buildText.trim() || "dev";
if (BUILD === OLDER) quit("dist/build-id holds the id a run of this script wrote and never took back; run npm run build first");
let swapped = false;
function restoreBuild() {
  if (!swapped) return;
  writeFileSync(buildFile, buildText);
  swapped = false;
}
// An uncaught error and `process.exit` both end in `exit`. A signal's default does not, so it exits by hand.
process.on("exit", restoreBuild);
for (const [signal, code] of Object.entries({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 })) {
  process.on(signal, () => {
    restoreBuild();
    process.exit(code);
  });
}

// ---- the run ----

const REPLY = "The mock writer's reply.";
const mock = createMockModel(REPLY);
await mock.listen();
/** A run whose processes take a folder of their own for the user's home, where both provider CLIs find the mock model. */
function startRun(prefix, options = {}) {
  return launchRun(prefix, {
    ...options,
    env: ({ dir }) => {
      const user = join(dir, "user");
      mkdirSync(user, { recursive: true });
      writeProviderConfig(user, mock.origin);
      return { ...homeEnv(user), REVIEW_PROVIDER: provider.provider, REVIEW_MODEL: provider.model, REVIEW_EFFORT: "low" };
    },
  });
}
const run = startRun("verify-host-");

let current = "starting";
const began = Date.now();
/** One named step, which prints its line once it has passed. */
async function step(name, body) {
  current = name;
  await body();
  console.log(`OK ${name} (${((Date.now() - began) / 1000).toFixed(1)} s)`);
}

async function until(read, what, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      last = await read();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
    await sleep(150);
  }
}

/** Whether the process list still has the pid. Windows has no signals, and signal 0 only asks there too. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM is another user's process, which is there.
    return error.code === "EPERM";
  }
}
const exits = (pid, what, ms = 15_000) => until(() => !alive(pid), `${what} (pid ${pid}) to exit`, ms);

/**
 * Runs `review` with --json and answers `{ code, stdout, stderr, result }`, with `result` the parsed line or null. It
 * never blocks this process, which has to keep answering as the mock model while a command runs.
 */
function review(args, { env = run.env, cwd = run.dir, timeoutMs = 60_000 } = {}) {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath, ...args, "--json"], { env, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let result = null;
      try {
        result = JSON.parse(stdout);
      } catch {
        // A command that prints no JSON is judged by its exit code alone.
      }
      done({ code, stdout, stderr, result });
    };
    child.once("error", reject);
    child.once("close", (code) => settle(code));
    // A host the command started must not hold the command's output open. If one does, the exit still ends the wait.
    child.once("exit", (code) => setTimeout(() => settle(code), 500));
  });
}
const said = (out) => `exit ${out.code}: ${(out.stdout + out.stderr).trim().slice(0, 600)}`;

/** The home's host, which must be the one with this pid, still in the process list and still answering. */
async function serving(pid, what) {
  const found = await findHost(run.home);
  assert.equal(found?.api.pid, pid, `${what}: api.json and /health name the same host as before`);
  assert.ok(alive(pid), `${what}: the host's process is still there`);
  return found;
}

// ---- a writer the mock holds at work ----

/** How the review's writer reads through the window's routes: the record the host keeps of it and the runtime's live activity. */
async function writerState(ui, id) {
  const view = await ui.view(id);
  const thread = view.threads[0];
  const state = {
    phase: thread?.phase.kind ?? null,
    saved: view.sessions?.find((session) => session.role === "writer")?.last?.state ?? null,
    activeRun: null,
    replied: false,
    problem: thread?.phase.error ?? null,
  };
  if (!thread?.thread) return state;
  try {
    const activity = await ui.call("GET", `/v1/ui/reviews/${id}/threads/${thread.n}/activity`);
    state.activeRun = activity.session?.activeRun ?? null;
    state.replied = activity.messages.some((message) => message.role === "assistant" && message.text === REPLY);
    state.problem = activity.error;
  } catch (error) {
    // The runtime can be a moment from answering just after it starts.
    state.problem = error.message;
  }
  return state;
}
const working = (state) => state.phase === "started" && state.saved === "working" && state.activeRun !== null && !state.replied;
const replied = (state) => state.saved === "finished" && state.activeRun === null && state.replied;

async function writerReads(ui, id, check, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const state = await writerState(ui, id);
    if (state.phase === "start_failed") throw new Error(`the writer did not start: ${state.problem}`);
    if (check(state)) return state;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(state)}`);
    await sleep(250);
  }
}

let repo;
/** Hands the branch off to a new writer and answers the review's id once the mock holds the writer's model call open. */
async function heldWriter(ui, title, tip) {
  mock.hold();
  const out = await review(["handoff", "--base", "main", "--tip", tip, "--title", title], { cwd: repo });
  assert.equal(out.code, 0, `review handoff: ${said(out)}`);
  const id = out.result?.data?.review;
  assert.equal(typeof id, "string", `review handoff printed no review id: ${said(out)}`);
  // The writer's first message names its review, which tells its call from any other the app makes.
  await until(() => mock.open(id) > 0, "the mock model to hold the writer's call", 90_000);
  await writerReads(ui, id, working, "the writer to read as working");
  return id;
}

/** A stop without --force, which the route and the command must both refuse while the writer works. */
async function stopRefused(pid, id, what) {
  // The route's own answer first, which the contract fixes. The command's output is Team B's to shape.
  const route = await localPost(run.home, "/shutdown", {});
  assert.equal(route.ok, false, `${what}: POST /v1/local/shutdown stopped a host with a writer at work`);
  assert.equal(route.error?.code, "invalid_action", `${what}: the route's refusal`);
  const out = await review(["host", "stop"]);
  assert.notEqual(out.code, 0, `${what}: review host stop exited 0 with a writer at work: ${said(out)}`);
  if (out.result !== null) {
    assert.notEqual(out.result.ok, true, `${what}: review host stop printed a success: ${said(out)}`);
    if (out.result.error?.code !== undefined) assert.equal(out.result.error.code, "invalid_action", `${what}: the command's refusal`);
  }
  await serving(pid, what);
  assert.ok(mock.open(id) > 0, `${what}: the writer's model call is still open`);
}

// ---- the window ----

/** Opens the desktop app on the run's home and answers its first window, which lets the mouse through to the screen behind. */
async function openApp() {
  const app = await run.app();
  const quiet = () =>
    app.evaluate(({ app, BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.setIgnoreMouseEvents(true);
      if (globalThis.quietWindows) return;
      globalThis.quietWindows = true;
      app.on("browser-window-created", (_event, window) => window.setIgnoreMouseEvents(true));
    });
  // Once before the first window, since an app that replaces its host first shows its window late.
  await quiet();
  const page = await app.firstWindow();
  await quiet();
  page.setDefaultTimeout(15_000);
  return page;
}

/** Shows the review, from the list of reviews or as the window restored it. */
async function openReview(page, id) {
  await page.locator("[data-review-card], [data-review-panel-head]").first().waitFor({ timeout: 45_000 });
  const card = page.locator(`[data-review-card="${id}"] [data-card-open]`);
  if (await card.count()) await card.click();
  await page.locator("[data-review-panel-head]").waitFor();
}

/** Opens the writer's details and answers its panel. */
async function writerPanel(page) {
  const panel = page.locator("[data-review-activity] [data-session-panel]");
  const activity = page.locator("[data-review-activity]");
  // A window that restored the details as it left them has them open already, over the button that opens them.
  if (!(await activity.isVisible())) await page.locator("[data-writer-activity]").first().click({ timeout: 45_000 });
  await activity.waitFor();
  // A writer that needs nothing can open on the list of sessions, where its row leads to the panel.
  const shown = await panel.waitFor({ timeout: 5000 }).then(() => true, () => false);
  if (!shown) {
    await page.getByRole("button", { name: "Sessions & work" }).click();
    await page.locator("[data-activity-session]").first().click();
    await panel.waitFor();
  }
  return panel;
}

const clients = async () => (await findHost(run.home))?.health.clients ?? null;

try {
  await step("an idle host exits", async () => {
    const idle = startRun("verify-host-idle-", { idleMs: 1500 });
    try {
      const host = await idle.host();
      // Nothing asks this host anything from here on, since a request would start its wait again.
      await exits(host.pid, "a host with no client and no work");
      const stale = readJson(join(idle.home, "api.json"));
      assert.equal(stale.pid, host.pid, "the host that went leaves its api.json behind");
      assert.equal(await findHost(idle.home), null, "a stale api.json counts as no host");
      // Assumed, since the contract does not say: `review host status` reports and never starts a host. Its exit code
      // and output are not judged.
      await review(["host", "status"], { env: idle.env, cwd: idle.dir });
      assert.equal(await findHost(idle.home, { timeoutMs: 3000 }), null, "review host status started a host");
      assert.equal(readJson(join(idle.home, "api.json")).pid, host.pid, "review host status started a host, which has gone again");
    } finally {
      await idle.finish();
    }
  });

  let pid;
  await step("two launches on one home give one host", async () => {
    const [first, second] = await Promise.all([review(["host", "start"]), review(["host", "start"])]);
    assert.equal(first.code, 0, `the first review host start: ${said(first)}`);
    assert.equal(second.code, 0, `the second review host start: ${said(second)}`);
    const found = await findHost(run.home, { timeoutMs: 10_000 });
    assert.ok(found, "no healthy host after two review host start");
    pid = found.api.pid;
    assert.equal(found.health.pid, pid);
    assert.equal(found.api.host, true, "api.json says a host wrote it");
    assert.equal(found.api.build, BUILD, "api.json names the build");
    assert.equal(found.health.build, BUILD, "/health names the build");
    assert.equal(found.health.clients, 0, "/health counts no client before a window opens");
    // A second host that got as far as writing api.json would have put its own pid there by now.
    await sleep(1000);
    await serving(pid, "after two launches");

    // The host itself, started straight on the same home, as a launch that got past every check of the CLI would.
    const third = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "dist", "server", "host.js")], { env: run.env, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let stderr = "";
    third.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    const ended = new Promise((done) => third.once("close", (code, signal) => done({ code, signal })));
    const exit = await Promise.race([ended, sleep(15_000).then(() => null)]);
    if (exit === null) {
      third.kill();
      await ended;
      throw new Error("a second host on the same home was still running after 15 s");
    }
    assert.ok(exit.code !== 0 && exit.signal === null, `a second host on the same home exited with ${JSON.stringify(exit)}`);
    assert.notEqual(stderr.trim(), "", "a second host on the same home fails with an error");
    // The contract says the error names the running host. Its pid or its port counts as the name.
    assert.match(stderr, new RegExp(`\\b(${pid}|${found.api.port})\\b`), `the error of a second host names the running one (pid ${pid}, port ${found.api.port}): ${stderr.trim().slice(-600)}`);
    await serving(pid, "after a second host failed");
  });

  let ui;
  let id;
  await step("a stop is refused while a writer is working", async () => {
    // The UI token is written nowhere, so the host is asked for it as the desktop app asks.
    ui = uiClient(await attachHost(run.home));
    repo = initRepo(join(run.dir, "repo"));
    write(repo, "example.ts", "export const answer = 41;\n");
    commit(repo, "base");
    git(repo, "switch", "-qc", "feature");
    write(repo, "example.ts", "export const answer = 42;\n");
    commit(repo, "Change the answer");
    id = await heldWriter(ui, "Keep working with no window", "feature");
    await stopRefused(pid, id, "with a writer at work");
  });

  await step("closing the window leaves the writer working, and reopening shows it", async () => {
    let page = await openApp();
    await openReview(page, id);
    await until(async () => (await clients()) >= 1, "/health to count the open window");
    await serving(pid, "with the window open");
    // The review's own page says who is writing, and the writer's details offer to interrupt a run only while one is on.
    await page.locator("[data-writing-agent]").waitFor();
    await (await writerPanel(page)).locator("[data-session-interrupt]").waitFor({ timeout: 45_000 });

    await run.closeApp();
    await reads(clients, 0, "the clients /health counts once the window has closed");
    await serving(pid, "after the window closed");
    assert.ok(mock.open(id) > 0, "the writer's model call is still open after the window closed");
    assert.ok(working(await writerState(ui, id)), "the writer still reads as working after the window closed");

    // The answer comes while no window is open, so the host alone has to take it and save it.
    mock.release();
    await writerReads(ui, id, replied, "the writer's reply to be stored with no window open");
    assert.equal(await clients(), 0, "no window opened while the writer finished");
    await serving(pid, "after the writer finished");

    page = await openApp();
    await openReview(page, id);
    await serving(pid, "with the window open again");
    const panel = await writerPanel(page);
    await until(async () => {
      if ((await panel.innerText()).includes(REPLY)) return true;
      // The panel reads the session when it opens. Its Refresh reads it again.
      await panel.getByText("Refresh", { exact: true }).first().click({ timeout: 2000 }).catch(() => {});
      return false;
    }, "the window to show the writer's reply", 30_000);
    assert.equal(await panel.locator("[data-session-interrupt]").count(), 0, "a finished writer has no run to interrupt");
    await run.closeApp();
    await reads(clients, 0, "the clients /health counts once the window has closed again");
  });

  await step("a desktop built after the running host replaces it", async () => {
    // No work is active now, so a stop without --force is obeyed. The host can take a moment to see that the run ended.
    let last;
    await until(async () => (last = await review(["host", "stop"])).code === 0, "review host stop to be obeyed once the writer has finished", 20_000).catch((error) => {
      throw new Error(`${error.message}; the last answer was ${said(last)}`);
    });
    await exits(pid, "the stopped host");
    assert.equal(await findHost(run.home), null, "a stopped host leaves no healthy host");

    // An older host: one that started while dist/build-id held another id.
    let older;
    swapped = true;
    writeFileSync(buildFile, OLDER);
    try {
      const out = await review(["host", "start"]);
      assert.equal(out.code, 0, `review host start: ${said(out)}`);
      older = await findHost(run.home, { timeoutMs: 20_000, not: pid });
      assert.ok(older, "no healthy host after review host start");
    } finally {
      restoreBuild();
    }
    const now = await findHost(run.home);
    assert.equal(now?.api.pid, older.api.pid, "the older host is still the home's host");
    if (now.health.build === BUILD) throw new Error("the host re-reads dist/build-id: /health reports the id written after it started. It must read the id once at startup.");
    assert.equal(now.health.build, OLDER, "/health names the build the host started from");
    assert.equal(now.api.build, OLDER, "api.json names the build the host started from");

    const page = await openApp();
    const fresh = await findHost(run.home, { not: older.api.pid, timeoutMs: 45_000 });
    assert.ok(fresh, "the desktop app started no host of its own in place of the older one");
    assert.equal(fresh.health.build, BUILD, "the host the desktop app started is of its own build");
    assert.equal(fresh.api.host, true);
    await exits(older.api.pid, "the older host");
    // The window is on the new host, with what the older one saved.
    await openReview(page, id);
    await until(async () => (await clients()) >= 1, "/health of the new host to count the open window");
    await run.closeApp();
    pid = fresh.api.pid;
    await serving(pid, "after the window of the app that started it closed");
  });

  await step("a stop with --force is obeyed", async () => {
    // The host is a new one, with a new token for the window's routes.
    ui = uiClient(await attachHost(run.home));
    git(repo, "switch", "-qc", "second");
    write(repo, "example.ts", "export const answer = 43;\n");
    commit(repo, "Change the answer again");
    const second = await heldWriter(ui, "Stop by force", "second");
    const runtime = readJson(join(run.home, "runtime", "userdata", "server-runtime.json")).pid;
    await stopRefused(pid, second, "before the forced stop");

    const out = await review(["host", "stop", "--force"]);
    assert.equal(out.code, 0, `review host stop --force: ${said(out)}`);
    await exits(pid, "the host stopped by force");
    assert.equal(await findHost(run.home), null, "a host stopped by force leaves no healthy host");
    // The host owns the private runtime, so the writer it interrupted has no process left to run in.
    await exits(runtime, "the private runtime of the host stopped by force", 20_000);
  });

  console.log("VERIFIED");
} catch (error) {
  console.error("FAILED at: " + current);
  // Only the stderr of a host the CLI started is logged, so the file holds no token.
  const log = join(run.home, "server.log");
  if (existsSync(log)) console.error("server.log ends:\n" + readFileSync(log, "utf8").slice(-3000));
  console.error("model requests:", mock.requests.map((request) => request.url), "held:", mock.open());
  throw error;
} finally {
  restoreBuild();
  try {
    await run.finish();
  } finally {
    mock.close();
  }
}
