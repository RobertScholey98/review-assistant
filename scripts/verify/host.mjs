// npm run verify:host. What the Host section of docs/v2/architecture.md promises, on the real host, CLI and desktop
// app, on a temporary home. A real writer runs on the installed codex or claude CLI against a mock model on this
// machine, so nothing is billed, and the mock holds its answer open for as long as a step needs the writer at work.
// In order:
//   1. an idle host exits by itself and leaves a stale api.json, and `review host status` starts none
//   2. two `review host start` at once give one host, and a third host on the same home fails and names it
//   3. `review handoff` opens the window when none is open, and a further `review new` starts no second app. Each
//      later handoff runs with REVIEW_APP=headless and no window open, and must open none
//   4. `review host stop` is refused with invalid_action while a writer is working
//   5. the window comes up in the saved colours, and follows a save
//   6. the desktop app shows the writer at work; closing it leaves the host and the writer, which finishes with no
//      window open; the app, opened again, shows the reply
//   7. a host killed under the open window is replaced on the same port, and the page carries on without loading
//      again, with the words typed before and after the kill; the app then quits over the saved words and asks nothing
//   8. a host that comes back on another port, because another program has taken the old one: the app asks before it
//      gives up the words the page could not save, and Load again loads the page from the new port with the words
//      that were saved; the program on the old port is sent nothing that the page started after its host had gone
//   9. a new host of another build makes the page save and load again, with no question and every word that was
//      typed and not sent
//  10. a host of another build with no work is stopped and replaced by the desktop app that finds it, with no question
//  11. a desktop app that finds a host of another build at work asks first, and Quit leaves the host and its writer
//  12. that question closes itself when the work ends, and the app then replaces the host, saying in its window
//      that the server is restarting until its page comes
//  13. Restart now replaces a host of another build over its working writer, and the window says that the server is
//      restarting until its page comes; the writer that was cut off carries on from the new host and keeps its
//      checkout, as the question says it will
//  14. `review host stop --force` stops a host whose writer is working
// The script opens the app seven times, and step 3 has a `review` command open it once more. Every window lets the
// mouse through, and no native question reaches the screen: scripts/lib/unattendedApp.cjs is preloaded into each app
// and records what it would have asked. Every quit of the app is checked for a question asked on the way out. KEEP=1
// keeps the temporary folder. It prints VERIFIED, or exits non-zero with the step that failed.
//
// A line that starts with FAULT is something the app did wrong that the run does not fail on, because whether it
// happens is a matter of milliseconds. Step 8 prints one when a request the page had under way as its host was killed
// was sent again, with its token and body, to the program that took the port.
//
// Steps 9, 10, 11 and 13 write another id into dist/build-id for as long as an older host takes to start, then put
// the real one back. The real one also goes back on any way out of the script.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { cliPath, commit, git, initRepo, readJson, reads, requireBuilt, root, sleep, uiClient, write } from "../lib/harness.mjs";
import { attachHost, findHost, HOST_STOP_MS, launchRun, localPost } from "../lib/launch.mjs";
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
/** Ends the apps a `review` command opened. It is set once the run knows its home. */
let endOpened = () => {};
// An uncaught error and `process.exit` both end in `exit`. A signal's default does not, so it exits by hand. This
// listener comes before the run's own, which stops the host: an app that loses its host starts another.
process.on("exit", () => {
  restoreBuild();
  endOpened();
});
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

/** What the app did wrong that the run does not fail on. Each is printed where it happens and again at the end. */
const faults = [];
function fault(what) {
  const line = `   FAULT: ${what}`;
  faults.push(line);
  console.log(line);
}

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
/** Waits for a process to go. The default is as long as a host that was asked to stop may take over its close. */
const exits = (pid, what, ms = HOST_STOP_MS) => until(() => !alive(pid), `${what} (pid ${pid}) to exit`, ms);

/** Ends a process with no warning, as a crash would. Windows has no signals, and `process.kill` ends a process at once there whatever it is given. */
function crash(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // It went by itself.
  }
}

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
/** A `review` command that must succeed, for its data. */
async function reviewed(args, options) {
  const out = await review(args, options);
  assert.equal(out.code, 0, `review ${args[0]}: ${said(out)}`);
  assert.equal(out.result?.ok, true, `review ${args[0]}: ${said(out)}`);
  return out.result.data;
}

/** The home's host, which must be the one with this pid, still in the process list and still answering. */
async function serving(pid, what) {
  const found = await findHost(run.home);
  assert.equal(found?.api.pid, pid, `${what}: api.json and /health name the same host as before`);
  assert.ok(alive(pid), `${what}: the host's process is still there`);
  return found;
}
const clients = async () => (await findHost(run.home))?.health.clients ?? null;

// ---- an app a `review` command opens ----

const unattendedApp = join(root, "scripts", "lib", "unattendedApp.cjs");
/** The executable a `review` command of this checkout opens the window with. */
const electronBinary = createRequire(import.meta.url)("electron");
const startsFile = join(run.dir, "app-starts");
/**
 * The environment of a `review` command that may open the window. The app it opens is no child of Playwright, so the
 * module that keeps its questions off the screen is preloaded through NODE_OPTIONS, and each app that starts under it
 * adds its pid to `startsFile`. The command's own Node preloads the module too, where it does nothing.
 */
const windowed = (() => {
  const { REVIEW_APP: _headless, ...env } = run.env;
  // NODE_OPTIONS takes a quoted value with backslashes doubled, which is how JSON writes a string.
  const preload = `--require ${JSON.stringify(unattendedApp)}`;
  return { ...env, NODE_OPTIONS: env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ${preload}` : preload, REVIEW_VERIFY_STARTS: startsFile };
})();
/** What the apps that started under `windowed` have written to `startsFile`, a line each. */
const noted = () => (existsSync(startsFile) ? readFileSync(startsFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
/** The pid of every app that has started under `windowed`, in order. */
const started = () => noted().flatMap((line) => (line.started ? [line.pid] : []));
/** What those apps would have asked or reported on the screen, where nobody could have answered. */
const openedAsked = () => noted().filter((line) => !line.started);

/** Every process on this machine as `{ pid, parent, command }`, with the quotes taken out of its command line. */
function processes() {
  if (process.platform === "win32") {
    // Untested: this script has only been run on macOS.
    const list = "Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress";
    const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", list], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
    return [JSON.parse(out.stdout || "[]")].flat().map((row) => ({ pid: row.ProcessId, parent: row.ParentProcessId, command: (row.CommandLine ?? "").replaceAll('"', "") }));
  }
  const out = spawnSync("ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 });
  return out.stdout.split("\n").flatMap((line) => {
    const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return row ? [{ pid: Number(row[1]), parent: Number(row[2]), command: row[3] }] : [];
  });
}

/**
 * The main processes of the apps a `review` command of this checkout has opened, as `{ pid, home }`. The command runs
 * this checkout's Electron with the checkout as its one argument, which no helper process and no app that Playwright
 * starts has for a command line. `home` is whether the app is on this run's home: an app keeps its profile under its
 * home, and each of its helpers is told where the profile is.
 */
function openedApps() {
  const all = processes();
  const profile = `--user-data-dir=${join(run.home, "electron")}`;
  return all
    .filter(({ command }) => command.trimEnd() === `${electronBinary} ${root}`)
    .map(({ pid }) => ({ pid, home: all.some((child) => child.parent === pid && child.command.includes(profile)) }));
}
endOpened = () => {
  const known = started();
  for (const app of openedApps()) if (app.home || known.includes(app.pid)) crash(app.pid);
};

/** Quits an app the script did not start, as near to a user's Quit as the platform lets another process come. */
async function quitOpened(pid) {
  if (process.platform === "win32") {
    // Untested. Windows has no signals. Without /F, taskkill asks the app's window to close, which this app takes
    // as Quit. `process.kill` would end the process at once, with no chance to save.
    spawnSync("taskkill", ["/PID", String(pid)], { stdio: "ignore", windowsHide: true });
  } else {
    // Electron takes SIGTERM as Quit: the app's before-quit runs, and the page saves before the process exits.
    process.kill(pid, "SIGTERM");
  }
  try {
    await exits(pid, "the app a review command opened", 10_000);
  } catch (error) {
    crash(pid);
    throw new Error(`${error.message}; it had asked ${JSON.stringify(openedAsked())}`);
  }
}

/** A command with REVIEW_APP=headless ran while no window was open, and none may have come up since. */
async function noWindow(what) {
  assert.equal(await clients(), 0, `${what}: /health counts a window`);
  assert.deepEqual(openedApps(), [], `${what}: a review command opened the app`);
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

/** A repository with `main` and a branch `feature` that changes one line of it. */
function branched(name) {
  const dir = initRepo(join(run.dir, name));
  write(dir, "example.ts", "export const answer = 41;\n");
  commit(dir, "base");
  git(dir, "switch", "-qc", "feature");
  write(dir, "example.ts", "export const answer = 42;\n");
  commit(dir, "Change the answer");
  return dir;
}

let repo;
/**
 * Hands `feature` off to a new writer and answers the review's id once the mock holds the writer's model call open.
 * One checkout takes one writer at a time, so the writer before it in `cwd` must have finished. The command runs with
 * REVIEW_APP=headless unless it is given `windowed`, and is only given the first while no window is open, so it must
 * leave none behind.
 */
async function heldWriter(ui, title, { env = run.env, cwd = repo } = {}) {
  mock.hold();
  const out = await review(["handoff", "--base", "main", "--tip", "feature", "--title", title], { cwd, env });
  assert.equal(out.code, 0, `review handoff: ${said(out)}`);
  const id = out.result?.data?.review;
  assert.equal(typeof id, "string", `review handoff printed no review id: ${said(out)}`);
  // The writer's first message names its review, which tells its call from any other the app makes.
  const end = Date.now() + 90_000;
  while (mock.open(id) === 0) {
    const state = await writerState(ui, id);
    if (state.phase === "start_failed") throw new Error(`the writer did not start: ${state.problem}`);
    if (Date.now() > end) throw new Error(`timed out waiting for the mock model to hold the writer's call: ${JSON.stringify(state)}`);
    await sleep(150);
  }
  await writerReads(ui, id, working, "the writer to read as working");
  // The writer took seconds to start, which is longer than a window takes to come up.
  if (env === run.env) await noWindow("after review handoff with REVIEW_APP=headless");
  return id;
}

/** A stop without --force, which the route and the command must both refuse while the writer works. */
async function stopRefused(pid, id, what) {
  // The route's own answer first, which docs/v2/architecture.md fixes. The command's wording may change.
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

/** The app the script has open, as Playwright's `ElectronApplication`. */
let desktop = null;

/** Where each app the script starts notes what it asks, so that a question asked as the app closes is still on record once it has gone. */
const askedFile = join(run.dir, "app-asked");
/** What the app with this pid would have shown on the screen: its questions and its error boxes, a line each. */
const askedBy = (pid) => (existsSync(askedFile) ? readFileSync(askedFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []).filter((line) => line.pid === pid && !line.started);

/**
 * Starts the desktop app on the run's home. Electron preloads a module its command line gives with -r, as Playwright's
 * own loader is, so `unattendedApp` has replaced the native questions before the app's main script runs. The app's
 * folder comes last, because the arguments given here stand in for Playwright's default.
 */
async function startApp() {
  desktop = await run.app({ args: ["-r", unattendedApp, root], env: { ...run.env, REVIEW_VERIFY_STARTS: askedFile } });
}

/** The app's window, once it has a page. Playwright sees none in the empty window a question stands on. */
async function firstWindow() {
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(15_000);
  return page;
}

async function openApp() {
  await startApp();
  return firstWindow();
}

/**
 * Quits the app, which must ask nothing as it goes. An app that asks before it quits stays open, and `run.closeApp`
 * kills it after eight seconds, so without this check such a question would cost the time and never be seen.
 */
async function closeApp() {
  let app = null;
  try {
    app = desktop.process();
  } catch {
    // Playwright has let go of an app that has gone, and then it cannot say which process the app was.
  }
  // An app that has already gone, as after its own Quit, has nothing left to ask, and Playwright cannot be asked about it.
  const gone = app === null || app.exitCode !== null || app.signalCode !== null;
  const before = gone ? null : await recorded().then(({ questions, errors }) => questions.length + errors.length, () => null);
  await run.closeApp();
  desktop = null;
  if (before !== null) assert.deepEqual(askedBy(app.pid).slice(before), [], "the app asked a question as it was quit");
}

/** What the module preloaded into the open app has recorded: its questions, its error boxes and its windows. */
const recorded = () =>
  desktop.evaluate(() => {
    const { early, questions, errors, windows } = globalThis.unattended;
    return { early, questions, errors, windows };
  });
/** Answers the open app's question `index` with the button `response`, as a click on that button would. */
const answer = (index, response) => desktop.evaluate((_electron, [index, response]) => globalThis.unattended.answer(index, response), [index, response]);

/** The app asked nothing and reported no error since it started, or since it had asked `questions` times. */
async function askedNothing(what, questions = 0) {
  const now = await recorded();
  assert.deepEqual(now.questions.slice(questions), [], `${what}: the app asked a question`);
  assert.deepEqual(now.errors, [], `${what}: the app showed an error`);
}

/** Counts from now on how often the window's page is loaded from the network. A move within the page does not count. */
const watchLoads = () =>
  desktop.evaluate(({ BrowserWindow }) => {
    globalThis.pageLoads = 0;
    BrowserWindow.getAllWindows()[0].webContents.on("did-navigate", () => (globalThis.pageLoads += 1));
  });
const pageLoads = () => desktop.evaluate(() => globalThis.pageLoads);
/**
 * Notes from now on each request the app's pages send to this machine, and how it ended, as `{ id, method, path, port,
 * sent, ended }` with times in milliseconds. The app itself listens only for `onBeforeRequest`, which these leave alone.
 * Answers whether it began before any window had a page, which is when no request can have been missed.
 */
const watchRequests = () =>
  desktop.evaluate(({ session, BrowserWindow }) => {
    const sent = (globalThis.pageRequests = new Map());
    const only = { urls: ["http://127.0.0.1/*"] };
    const { webRequest } = session.defaultSession;
    webRequest.onSendHeaders(only, ({ id, method, url }) => {
      const to = new URL(url);
      sent.set(id, { id, method, path: to.pathname, port: Number(to.port), sent: Date.now(), ended: null });
    });
    const end = ({ id }) => {
      const request = sent.get(id);
      if (request) request.ended = Date.now();
    };
    webRequest.onCompleted(only, end);
    webRequest.onErrorOccurred(only, end);
    return BrowserWindow.getAllWindows().every((window) => window.webContents.getURL() === "");
  });
const pageRequests = () => desktop.evaluate(() => [...globalThis.pageRequests.values()]);
const windowAddress = () => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL());

/** Shows the review, from the list of reviews or as the window restored it. Answers whether the list was what the page showed. */
async function openReview(page, id) {
  await page.locator("[data-review-card], [data-review-panel-head]").first().waitFor({ timeout: 45_000 });
  const card = page.locator(`[data-review-card="${id}"] [data-card-open]`);
  const listed = (await card.count()) > 0;
  if (listed) await card.click();
  await page.locator("[data-review-panel-head]").waitFor();
  return listed;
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

/** The box for a new comment on the whole review, which only a review with items has. */
const commentBox = (page) => page.locator("[data-review-page] [data-comments-new] textarea").first();
const typed = (page) => commentBox(page).inputValue({ timeout: 2000 });
/** Puts the caret after the last word in the box, where a click would put it anywhere. */
const typeAtEnd = (box) => box.evaluate((el) => (el.focus(), el.setSelectionRange(el.value.length, el.value.length)));
/** What the user types into the comment box and never sends, in the order the steps type it. */
const WORDS = {
  before: "Typed before the host died. ",
  without: "Typed with no host. ",
  beforeMove: "Typed before the port was taken. ",
  givenUp: "Typed with no host, and given up. ",
  beforeBuild: "Typed before the other build. ",
  withoutAgain: "Typed with no host again.",
};
/** Whether the home's host holds `words` among what the page saved of the review with the comment box. */
const hostHolds = async (words) => JSON.stringify(await ui.call("GET", `/v1/ui/reviews/${drafts}/navigation`)).includes(words.trim());

/**
 * Ends the host with `kill` and takes its port before the next host can, as any other program on the machine might.
 * Answers what the listener was sent, and `close`. It answers every request 404 with no JSON, which no host does.
 */
async function takePort(port, kill) {
  const requests = [];
  const server = createServer((req, res) => {
    let bytes = 0;
    req.on("data", (chunk) => (bytes += chunk.length));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, token: req.headers.authorization !== undefined, signed: req.headers["x-review-grant"] !== undefined, bytes });
      res.writeHead(404, { "content-type": "text/plain" }).end("not revdoc");
    });
  });
  kill();
  const end = Date.now() + 5000;
  for (;;) {
    const taken = await new Promise((done) => {
      const refused = () => done(false);
      server.once("error", refused);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", refused);
        done(true);
      });
    });
    if (taken) break;
    if (Date.now() > end) throw new Error(`port ${port} was not free 5 s after its host was killed`);
    await sleep(5);
  }
  return {
    requests,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
}

// ---- a host of another build ----

const UPDATED = "revdoc was updated, but the earlier version is still working.";
const UPDATED_DETAIL = "It has a writer, a review or tests under way. revdoc opens by itself when that work ends. Restarting now interrupts it. A writer that is cut off carries on when revdoc is back.";
const RESTARTING = "revdoc is restarting its server. Your reviews open when it is ready.";

/** What the window says in the page of the desktop's own. Null when it holds another page, or none. */
const windowSays = () =>
  desktop.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    if (!webContents.getURL().startsWith("data:text/html")) return null;
    // The page can give way to the app's while it is asked.
    return webContents.executeJavaScript(`document.querySelector('[role="status"]')?.textContent ?? ""`).catch(() => null);
  });

/**
 * Follows a window that holds no page of the app's until one is in it. It is empty while the question stands. From
 * then on it must say `RESTARTING`, and nothing else, until the app's page comes. Answers for how many milliseconds
 * it said so, or the error, so that a step can run this beside what it does and look at the end.
 */
function restartingUntilPage(ms = 90_000) {
  const follow = async () => {
    const end = Date.now() + ms;
    let said = null;
    for (;;) {
      const address = await windowAddress();
      if (address.startsWith("http://127.0.0.1:")) {
        assert.notEqual(said, null, "the app's page came into a window that had never said the server was restarting");
        return Date.now() - said;
      }
      if (address === "") assert.equal(said, null, "the window was empty again after it had said that the server was restarting");
      else {
        assert.ok(address.startsWith("data:text/html"), `the window went to ${address} before the app's page came`);
        const says = await windowSays();
        // Empty for the moment between the page's arrival and its words.
        if (says) {
          assert.equal(says, RESTARTING, "what the window says while the server is replaced");
          said ??= Date.now();
        }
      }
      if (Date.now() > end) throw new Error(`timed out waiting for the app's page to come into the window, which ${said === null ? "said nothing" : "said the server was restarting"}`);
      await sleep(50);
    }
  };
  return follow().catch((error) => error);
}

/** Stops the home's host, which nothing may be keeping at work, and starts one that takes another build for its own. */
async function olderHost(pid) {
  // A stop without --force is obeyed once no work is active. The host can take a moment to see that a run ended.
  let last;
  await until(async () => (last = await review(["host", "stop"])).code === 0, "review host stop to be obeyed with no work active", 20_000).catch((error) => {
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
  return keepsBuild(older.api.pid);
}

/** The host started while dist/build-id held another id, and must go on naming that one now the real id is back. */
async function keepsBuild(pid) {
  const now = await serving(pid, "once dist/build-id holds the real id again");
  if (now.health.build === BUILD) throw new Error("the host re-reads dist/build-id: /health reports the id written after it started. It must read the id once at startup.");
  assert.equal(now.health.build, OLDER, "/health names the build the host started from");
  assert.equal(now.api.build, OLDER, "api.json names the build the host started from");
  return now;
}

/**
 * Waits for the question a desktop app asks when the host it finds is of another build and at work, and answers the
 * record of it. It must be the app's only question, and asked of the module that was preloaded: `early` says the
 * module replaced the native questions before the app's main script was loaded, so none can have reached the screen.
 */
async function standingQuestion() {
  const state = await until(async () => ((await recorded()).questions.length > 0 ? recorded() : null), "the app to ask before it stops a host at work", 30_000);
  assert.equal(state.early, true, "the native questions were replaced before the app's main script ran");
  // The app opens its window, empty, for the question to stand on.
  assert.equal(state.windows.length, 1, "the question stands on the app's one window");
  assert.equal(await windowAddress(), "", "the window has loaded nothing while the question stands");
  assert.equal(state.questions.length, 1, `one question stands: ${JSON.stringify(state.questions)}`);
  const [question] = state.questions;
  assert.equal(question.message, UPDATED);
  assert.equal(question.detail, UPDATED_DETAIL);
  assert.deepEqual(question.buttons, ["Restart now", "Quit"]);
  assert.equal(question.open, true, "the question is still open");
  assert.deepEqual(state.errors, [], "the app showed an error");
  return question;
}

/** The host the desktop app started in place of `older`, of the app's own build, once the older one has gone and the window is on the new one. */
async function replacedBy(older, what) {
  const fresh = await findHost(run.home, { not: older.api.pid, timeoutMs: 45_000 });
  assert.ok(fresh, `${what}: the desktop app started no host of its own in place of the older one`);
  assert.equal(fresh.health.build, BUILD, `${what}: the host the desktop app started is of its own build`);
  assert.equal(fresh.api.host, true);
  await exits(older.api.pid, "the older host");
  // The window is on the new host, with what the older one saved.
  page = await firstWindow();
  await openReview(page, id);
  await until(async () => (await clients()) >= 1, "/health of the new host to count the open window");
  await serving(fresh.api.pid, what);
  return fresh;
}

let pid;
let ui;
let id;
let drafts;
let page;
let older;
let asking;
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
      // `review host status` reports and never starts a host. Its exit code and output are not judged.
      await review(["host", "status"], { env: idle.env, cwd: idle.dir });
      assert.equal(await findHost(idle.home, { timeoutMs: 3000 }), null, "review host status started a host");
      assert.equal(readJson(join(idle.home, "api.json")).pid, host.pid, "review host status started a host, which has gone again");
    } finally {
      await idle.finish();
    }
  });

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
    // The error names the running host. Its pid or its port counts as the name.
    assert.match(stderr, new RegExp(`\\b(${pid}|${found.api.port})\\b`), `the error of a second host names the running one (pid ${pid}, port ${found.api.port}): ${stderr.trim().slice(-600)}`);
    await serving(pid, "after a second host failed");
  });

  await step("a review command opens the window only when none is open", async () => {
    // The UI token is written nowhere, so the host is asked for it as the desktop app asks.
    ui = uiClient(await attachHost(run.home));
    repo = branched("repo");
    assert.deepEqual(openedApps(), [], "an app of this checkout that a review command opened was running before the step");

    // No window is open and the command is not told to keep one closed, so it opens the app, which attaches.
    id = await heldWriter(ui, "Keep working with no window", { env: windowed });
    await until(async () => (await clients()) >= 1, "/health to count the window review handoff opened", 30_000);
    const opened = await until(() => openedApps().find((app) => app.home), "the app review handoff opened to be in the process list, on this home");
    try {
      assert.deepEqual(started(), [opened.pid], "review handoff started one app, which is the one found by its command line");

      // A window is open now, so a further command starts no app. The review it makes has items for the later steps.
      const made = Date.now();
      drafts = (await reviewed(["new", "--title", "Words that are typed and not sent", "--base", "main", "--tip", "feature"], { cwd: repo, env: windowed })).review.id;
      const copy = join(run.dir, "copy");
      await reviewed(["pull", drafts, "--out", copy], { cwd: repo });
      const line = (n) => `export const answer = ${n};`;
      write(copy, "review.json", JSON.stringify({ ...readJson(join(copy, "review.json")), items: ["answer"], chapters: [{ n: 1, title: "The answer", blurb: "One constant." }] }));
      write(
        copy,
        "items/answer/item.json",
        JSON.stringify({
          chapter: 1,
          visible: true,
          ruling: "not-ruled",
          partly: false,
          files: ["example.ts"],
          title: "Answer 42",
          summary: "The constant is one more than it was.",
          excerpts: [{ file: "example.ts", before: line(41), after: line(42), caption: "Count one more." }],
        }),
      );
      await reviewed(["commit", drafts, "--from", copy, "--note", "Describe the answer"], { cwd: repo });
      // A second app would have added its pid as its main process started, well within this.
      await sleep(Math.max(0, made + 3000 - Date.now()));
      assert.deepEqual(started(), [opened.pid], "review new started a second app while a window was open");
      assert.deepEqual(openedApps(), [opened], "the app that was open is the only one after review new");
      await serving(pid, "after the commands that may open a window");
    } catch (error) {
      crash(opened.pid);
      throw error;
    }
    await quitOpened(opened.pid);
    assert.deepEqual(openedAsked(), [], "the app a command opened asked a question or showed an error");
    await reads(clients, 0, "the clients /health counts once the app a command opened has quit");
    assert.deepEqual(openedApps(), [], "the app a command opened has gone");
  });

  await step("a stop is refused while a writer is working", async () => {
    await stopRefused(pid, id, "with a writer at work");
  });

  await step("the window comes up in the saved colours and follows a save", async () => {
    const themed = (theme) => ui.call("POST", "/v1/ui/prefs", { settings: { theme } });
    const dark = () => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    assert.equal((await themed("dark")).settings.theme, "dark", "the host saved the theme");
    page = await openApp();
    await page.locator("[data-review-card], [data-review-panel-head]").first().waitFor({ timeout: 45_000 });
    // The module that was preloaded read the native theme as each window was made, which no later look can.
    assert.deepEqual((await recorded()).windows, [{ themeSource: "dark", dark: true }], "the first window was made with the native theme already dark");
    assert.equal(await dark(), true, "the page reads the dark scheme");

    assert.equal((await themed("light")).settings.theme, "light");
    await reads(() => desktop.evaluate(({ nativeTheme }) => nativeTheme.themeSource), "light", "the native theme a few seconds after light was saved", 5000);
    await reads(dark, false, "whether the page reads the dark scheme after light was saved", 5000);
    await askedNothing("in the saved colours");
  });

  await step("closing the window leaves the writer working, and reopening shows it", async () => {
    await openReview(page, id);
    await until(async () => (await clients()) >= 1, "/health to count the open window");
    await serving(pid, "with the window open");
    // The review's own page says who is writing, and the writer's details offer to interrupt a run only while one is on.
    await page.locator("[data-writing-agent]").waitFor();
    await (await writerPanel(page)).locator("[data-session-interrupt]").waitFor({ timeout: 45_000 });

    await closeApp();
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
    // The app stays open for the next step.
  });

  await step("a host killed under the open window is replaced, and the page carries on", async () => {
    // The writer's details stand over the page and its title bar until they are closed.
    await page.keyboard.press("Escape");
    await page.locator("[data-review-activity]").waitFor({ state: "hidden" });
    await page.locator("[data-title-home]:visible").click();
    await openReview(page, drafts);
    const box = commentBox(page);
    await box.click();
    await box.pressSequentially(WORDS.before);
    await page.evaluate(() => (window.kept = performance.timeOrigin));
    await watchLoads();
    const before = await serving(pid, "before the host is killed");
    const asked = (await recorded()).questions.length;
    // The host's private runtime, which a host that is killed cannot stop.
    const runtime = readJson(join(run.home, "runtime", "userdata", "server-runtime.json")).pid;
    assert.ok(alive(runtime), "the host's private runtime is running");

    crash(pid);
    const killed = Date.now();
    // The killed host could not stop its runtime, which must not run on with no host to own it.
    const orphan = exits(runtime, "the private runtime of the killed host", 30_000).then(() => Date.now() - killed, (error) => error);
    // At once, into a page whose host has gone.
    await box.pressSequentially(WORDS.without);
    const next = await findHost(run.home, { not: pid, timeoutMs: 45_000 });
    assert.ok(next, "the desktop app started no host after its own was killed");
    assert.equal(next.health.build, BUILD, "the new host is of the same build");
    assert.equal(next.api.host, true);
    // A host asks for the port the last one had, and nothing else has had the time to take it.
    assert.equal(next.api.port, before.api.port, "the new host took the port of the one that was killed");
    // The page's own event stream is one of the clients, so the count comes back to what it was.
    await until(async () => (await clients()) >= before.health.clients, `/health of the new host to count the window as the old one did (${before.health.clients})`);
    const attached = await attachHost(run.home);
    ui = uiClient(attached);
    assert.equal(await page.evaluate(() => window.kept === performance.timeOrigin), true, "the page is the one that was marked before the host was killed");
    assert.equal(await pageLoads(), 0, "the window loaded its page again");
    // The page takes the new token as a move within itself and wipes it from its address.
    await until(async () => !(await windowAddress()).includes("#ui="), "the page to wipe the token from its address");
    for (const address of [await windowAddress(), page.url()]) assert.ok(!address.includes(attached.uiToken), "the window's address holds the token");
    await page.locator("[data-review-panel-head]").waitFor();
    assert.equal(await typed(page), WORDS.before + WORDS.without, "the words typed before and after the kill are in the box");
    // The page reached the new host with the new token: what it could not save while no host ran is saved there now.
    await until(() => hostHolds(WORDS.without), "the new host to hold the words typed while no host ran");
    await askedNothing("after the host was killed", asked);

    const outlived = await orphan;
    if (outlived instanceof Error) throw outlived;
    console.log(`   the killed host's private runtime exited by itself, within ${(outlived / 1000).toFixed(1)} s of the kill`);
    pid = next.api.pid;
    await serving(pid, "after the window carried on");
    // The words are saved on the host as a draft, so the app quits over them with no question.
    await closeApp();
    await reads(clients, 0, "the clients /health counts once the window has closed");
  });

  await step("a host that comes back on another port: the app asks before it gives up words it could not save", async () => {
    await startApp();
    // From before the page loads: a request the page makes as it loads can still be under way when the host is killed.
    assert.equal(await watchRequests(), true, "the watch of the page's requests began before the window had a page");
    page = await firstWindow();
    await openReview(page, drafts);
    const box = commentBox(page);
    const saved = WORDS.before + WORDS.without;
    await reads(() => typed(page), saved, "the words in the box after the app was quit and opened again");
    await typeAtEnd(box);
    await box.pressSequentially(WORDS.beforeMove);
    await until(() => hostHolds(WORDS.beforeMove), "the host to hold the words typed before it is killed");
    await page.evaluate(() => (window.kept = performance.timeOrigin));
    await watchLoads();
    const before = await serving(pid, "before the host is killed");
    const old = `http://127.0.0.1:${before.api.port}`;

    let killed;
    const port = await takePort(before.api.port, () => {
      crash(pid);
      killed = Date.now();
    });
    try {
      await box.pressSequentially(WORDS.givenUp);
      const everything = saved + WORDS.beforeMove + WORDS.givenUp;
      const next = await findHost(run.home, { not: pid, timeoutMs: 45_000 });
      assert.ok(next, "the desktop app started no host after its own was killed");
      assert.notEqual(next.api.port, before.api.port, "the new host is on the port another program has taken");
      assert.equal(next.health.build, BUILD, "the new host is of the same build");

      // The page is on an address with no host, and nothing it has may be sent there. So it cannot save the last
      // words, and the app must ask before it loads the page from the new address.
      const [question] = (await until(async () => ((await recorded()).questions.length > 0 ? recorded() : null), "the app to ask before it gives up the words the page could not save", 30_000)).questions;
      assert.equal(question.message, "Some recent edits couldn't be saved.");
      assert.deepEqual(question.buttons, ["Keep the page open", "Load again"]);
      assert.equal(question.cancelId, 0, "closing the question keeps the page open");
      // While the question stands the page is the one the user typed into, with every word.
      const stands = Date.now() + 1500;
      while (Date.now() < stands) {
        assert.equal(await typed(page), everything, "every typed word is in the box while the question stands");
        assert.equal(await pageLoads(), 0, "the window loaded its page while the question stood");
        assert.ok((await windowAddress()).startsWith(old), "the window left its address while the question stood");
        await sleep(300);
      }
      const standing = await recorded();
      assert.deepEqual([standing.questions.length, standing.questions[0].open, standing.errors], [1, true, []], "one question stands, and no error");

      assert.equal(await answer(0, 1), true, "the question was open to answer");
      await until(async () => (await pageLoads()) > 0, "the page to load again from the new host's port", 30_000);
      await until(async () => (await windowAddress()).startsWith(`http://127.0.0.1:${next.api.port}/`), "the window to be at the new host's address");
      ui = uiClient(await attachHost(run.home));
      await openReview(page, drafts);
      // The words the old host had saved are in the new one's box. The last were never saved, and the user gave them up.
      await reads(() => typed(page), saved + WORDS.beforeMove, "the words in the box once the page has loaded from the new port");
      assert.notEqual(await page.evaluate(() => window.kept), await page.evaluate(() => performance.timeOrigin), "the page on screen is a new one");
      const after = await recorded();
      assert.deepEqual(after.questions.map((asked) => [asked.answer, asked.closedBySignal]), [[1, false]], "the one question was answered Load again");
      assert.deepEqual(after.errors, [], "the app showed an error");
      // The program on the old port may be asked whether it is the host, and nothing else: nothing the page started
      // after its host had gone may reach it. A request the page had under way when the host was killed is another
      // matter. Chromium sends such a request again when its connection is cut, token and body with it, and the
      // app is not asked again. That is a fault in the app, which this step reports and does not fail on, since
      // whether it happens is a matter of milliseconds. Fail on it here once the app holds such a request back.
      const underWay = (await pageRequests()).filter((request) => request.port === before.api.port && request.sent < killed && (request.ended === null || request.ended >= killed));
      const sentAgain = [];
      const stray = port.requests.filter((request) => {
        const path = new URL(request.url, old).pathname;
        if (request.method === "GET" && path === "/health" && !request.token && !request.signed && request.bytes === 0) return false;
        const again = underWay.findIndex((was) => was.method === request.method && was.path === path);
        if (again === -1) return true;
        underWay.splice(again, 1);
        sentAgain.push(`${request.method} ${path}${request.token ? " with the old host's token" : ""}${request.bytes > 0 ? ` and a body of ${request.bytes} bytes` : ""}`);
        return false;
      });
      assert.deepEqual(stray, [], `the program on the old port was sent a request that the page started after its host had gone: ${JSON.stringify(port.requests)}`);
      if (sentAgain.length > 0) fault(`a request that was under way when the host was killed was sent again to the program on its port: ${sentAgain.join(", ")}`);
      console.log(`   the new host took port ${next.api.port} while another program held ${before.api.port}, which was sent nothing that the page started after the host had gone (${port.requests.length} requests: ${[...new Set(port.requests.map((request) => `${request.method} ${request.url}`))].join(", ")})`);
      pid = next.api.pid;
      await serving(pid, "after the page loaded from the new port");
    } finally {
      await port.close();
    }
    // The app stays open for the next step.
  });

  await step("a new host of another build loads the page again with the words typed and not sent", async () => {
    const box = commentBox(page);
    await typeAtEnd(box);
    await box.pressSequentially(WORDS.beforeBuild);
    const words = WORDS.before + WORDS.without + WORDS.beforeMove + WORDS.beforeBuild + WORDS.withoutAgain;
    await page.evaluate(() => (window.kept = performance.timeOrigin));
    const loads = await pageLoads();
    const asked = (await recorded()).questions.length;
    const before = await serving(pid, "before the host is killed");

    // The desktop reads its own build from the disk each time it compares. With another id there while the next host
    // starts, the app finds a host of its own build, which is not the build the page on screen was loaded from.
    swapped = true;
    writeFileSync(buildFile, OLDER);
    try {
      crash(pid);
      await box.pressSequentially(WORDS.withoutAgain);
      older = await findHost(run.home, { not: pid, timeoutMs: 45_000 });
      assert.ok(older, "the desktop app started no host after its own was killed");
      assert.equal(older.health.build, OLDER, "the new host started while dist/build-id held the other id");
      assert.equal(older.api.port, before.api.port, "the new host took the port of the one that was killed");
      // The real id goes back only once the app has compared and attached, which its event stream shows. Put back
      // sooner, it would make the new host one of another build for the app to replace.
      await until(async () => (await clients()) >= 1, "the desktop app to attach to the host of the other build");
    } finally {
      restoreBuild();
    }

    // The new host is at the page's own address, so the page can save to it before it is replaced, and the app has
    // nothing to ask. A question here would mean that some of the words could not be saved.
    const end = Date.now() + 60_000;
    while ((await pageLoads()) === loads) {
      await askedNothing("before the page loads again from the other build", asked);
      if (Date.now() > end) throw new Error("timed out waiting for the page to load again from the host of the other build");
      await sleep(150);
    }
    // A page that has just loaded shows the list of reviews, so the review is opened from there.
    const listed = await openReview(page, drafts);
    await reads(() => typed(page), words, "the words in the box once the page has loaded again");
    assert.notEqual(await page.evaluate(() => window.kept), await page.evaluate(() => performance.timeOrigin), "the page on screen is a new one");
    await askedNothing("after the page loaded again from the other build", asked);
    console.log(`   the page saved and loaded again with no question, and then showed ${listed ? "the list of reviews, not the review it was on" : "the review it was on"}`);

    await keepsBuild(older.api.pid);
    await closeApp();
    await reads(clients, 0, "the clients /health counts once the window has closed");
    pid = older.api.pid;
  });

  await step("a desktop built after the running host replaces it", async () => {
    // A host of another build that no window has been on. The one the last step left has just had one, and a host
    // counts a request of the page's that is still under way as work, so an app that found it within a second or so
    // of the window's load would ask about work that is not there. That is a fault in the app, which this step keeps
    // clear of.
    older = await olderHost(pid);
    pid = older.api.pid;
    await startApp();
    const fresh = await replacedBy(older, "with no work active");
    await askedNothing("replacing a host with no work");
    await closeApp();
    pid = fresh.api.pid;
    await serving(pid, "after the window of the app that started it closed");
  });

  await step("a desktop of another build asks before it stops a working host, and Quit leaves the work", async () => {
    older = await olderHost(pid);
    pid = older.api.pid;
    // The host is a new one, with a new token for the window's routes.
    ui = uiClient(await attachHost(run.home));
    asking = await heldWriter(ui, "Ask before a restart");

    await startApp();
    await standingQuestion();
    // Longer than two of the app's looks at the host, each of which asks it to stop without force.
    const stands = Date.now() + 5000;
    while (Date.now() < stands) {
      await serving(pid, "while the question stands");
      assert.equal(await clients(), 0, "the window attached to the older host while the question stood");
      await writerReads(ui, asking, working, "the writer to read as working while the question stands", 5000);
      assert.ok(mock.open(asking) > 0, "the writer's model call is still open while the question stands");
      await standingQuestion();
      await sleep(400);
    }

    const app = desktop.process();
    const exited = new Promise((done) => app.once("exit", done));
    // The app can exit before it has answered Playwright.
    await answer(0, 1).catch(() => {});
    assert.ok((await Promise.race([exited.then(() => true), sleep(10_000).then(() => false)])) || app.exitCode !== null, "the app is still running 10 s after Quit");
    await closeApp();
    await serving(pid, "after Quit");
    assert.ok(working(await writerState(ui, asking)), "the writer still reads as working after Quit");
    assert.ok(mock.open(asking) > 0, "the writer's model call is still open after Quit");
  });

  await step("the question closes itself when the work ends, and the app replaces the host", async () => {
    await startApp();
    await standingQuestion();
    await serving(pid, "while the question stands again");
    const notice = restartingUntilPage();
    mock.release();
    // Nobody answers. The host obeys the app's next stop once the reply is saved, and the app closes its own question.
    const closed = await until(async () => {
      const [question] = (await recorded()).questions;
      return question.open ? null : question;
    }, "the question to close by itself once the writer has finished", 45_000);
    assert.equal(closed.closedBySignal, true, "the app's own signal closed the question");
    assert.equal(closed.answer, null, "nobody answered the question");
    const fresh = await replacedBy(older, "once the work had ended");
    const shown = await notice;
    if (shown instanceof Error) throw shown;
    console.log(`   from the question's close until its page came, the window said for ${(shown / 1000).toFixed(1)} s that the server was restarting`);
    ui = uiClient(await attachHost(run.home));
    await writerReads(ui, asking, replied, "the reply the older host took to be stored on the new host");
    assert.equal((await recorded()).questions.length, 1, "the app asked again");
    assert.deepEqual((await recorded()).errors, [], "the app showed an error");
    await closeApp();
    pid = fresh.api.pid;
  });

  await step("Restart now replaces a working host of another build", async () => {
    older = await olderHost(pid);
    pid = older.api.pid;
    ui = uiClient(await attachHost(run.home));
    const restarted = await heldWriter(ui, "Restart over a writer");

    await startApp();
    await standingQuestion();
    await serving(pid, "before Restart now");
    assert.ok(mock.open(restarted) > 0, "the writer's model call is open when Restart now is answered");
    const calls = mock.requests.length;
    const notice = restartingUntilPage();
    assert.equal(await answer(0, 0), true, "the question was open to answer");
    const fresh = await replacedBy(older, "after Restart now");
    const shown = await notice;
    if (shown instanceof Error) throw shown;
    console.log(`   from Restart now until its page came, the window said for ${(shown / 1000).toFixed(1)} s that the server was restarting`);
    const [question, ...more] = (await recorded()).questions;
    assert.deepEqual([question.answer, question.closedBySignal, more], [0, false, []], "the one question was answered Restart now");
    assert.deepEqual((await recorded()).errors, [], "the app showed an error");

    // The question says that a writer that is cut off carries on when revdoc is back. The new host has it at work
    // again, on a model call of its own, and it still has its checkout, so no other writer can start there.
    ui = uiClient(await attachHost(run.home));
    await until(() => mock.requests.length > calls && mock.open(restarted) > 0, "the writer that was cut off to call the model again from the new host", 60_000);
    await writerReads(ui, restarted, working, "the writer that was cut off to read as working on the new host");
    const second = await review(["handoff", "--base", "main", "--tip", "feature", "--title", "A second writer in the same checkout"], { cwd: repo });
    const refused = second.result?.data?.review;
    assert.equal(typeof refused, "string", `review handoff printed no review id: ${said(second)}`);
    const state = await until(async () => {
      const now = await writerState(ui, refused);
      return now.phase === "start_failed" ? now : null;
    }, "the second writer in the checkout to be refused", 30_000);
    assert.match(state.problem ?? "", /is being written by a session/, "why the second writer could not start");
    assert.ok(mock.open(restarted) > 0, "the writer that carried on is still at work");
    await closeApp();
    pid = fresh.api.pid;
    await serving(pid, "after the window of the app that started it closed");
  });

  await step("a stop with --force is obeyed", async () => {
    // The host is a new one, with a new token for the window's routes.
    ui = uiClient(await attachHost(run.home));
    // The writer that Restart now cut off is still at work in the first checkout. This one takes another.
    const second = await heldWriter(ui, "Stop by force", { cwd: branched("repo-forced") });
    const runtime = readJson(join(run.home, "runtime", "userdata", "server-runtime.json")).pid;
    await stopRefused(pid, second, "before the forced stop");

    const out = await review(["host", "stop", "--force"]);
    assert.equal(out.code, 0, `review host stop --force: ${said(out)}`);
    await exits(pid, "the host stopped by force");
    assert.equal(await findHost(run.home), null, "a host stopped by force leaves no healthy host");
    // The host owns the private runtime, so the writer it interrupted has no process left to run in.
    await exits(runtime, "the private runtime of the host stopped by force", 20_000);
  });

  // Again, because a line in the middle of a run that passed is easy to miss.
  for (const line of faults) console.log(line);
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
    // First, because an app that loses its host starts another.
    endOpened();
    await run.finish();
  } finally {
    mock.close();
  }
}
