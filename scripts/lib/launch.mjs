// How a verification script starts revdoc and stops what it started. The review server is a host process that outlives
// the desktop app's window (docs/v2/architecture.md), so closing the app is not enough: a host left behind keeps its
// temporary home locked and runs until its idle exit. Every script that starts the app or the host goes through here.
//
//   const run = launchRun("verify-panes-");
//   try {
//     const app = await run.app();        // the desktop app, which attaches to the home's host or starts one
//     const host = await run.host();      // or the host alone, with no window
//     ...
//   } finally {
//     await run.finish();                 // closes the app, stops the host, removes the temporary folder
//   }
//
// `node scripts/lib/launch.mjs stop <home>` stops the host of a home by hand.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Node strips the types, so the signature is made by the code that checks it.
import { localSignature as sign } from "../../src/server/authoring.ts";
import { HOST_CLOSE_MS } from "../../src/server/hostTimes.ts";
import { removeQuietly, root, sleep, tempDir } from "./harness.mjs";

/**
 * How long a host started for a run waits with nothing to do before it exits by itself. It is long enough that no step
 * of a script leaves the host untouched for it, and short enough that a script killed outright leaves no host for long.
 */
export const IDLE_MS = 60_000;

const windows = process.platform === "win32";
const self = fileURLToPath(import.meta.url);
/** What the caller's own session set, which a run must not inherit. */
const SESSION = /^(T3CODE_|REVIEW_|GIT_|ELECTRON_|CLAUDE|CODEX_|OPENAI_|ANTHROPIC_)/;
/** The CLI gives `/health` the same time before it calls a server gone. */
const HEALTH_MS = 1500;
/** How long a process gets to go after each signal. */
const KILL_WAIT_MS = 2000;
/**
 * How long a host that was asked to stop gets to go before it is killed. A close may take `HOST_CLOSE_MS`, and the
 * stop's own answer up to a second before it begins. The host's own client waits two seconds longer than a close. A
 * script waits ten, because the machine may be busy with other runs and what a script does next is kill. Every wait
 * for a host to go is this one.
 */
export const HOST_STOP_MS = HOST_CLOSE_MS + 10_000;
/** More than the longest `stopHost` takes: one look, the wait for the process, then both signals. */
const EXIT_STOP_MS = HEALTH_MS + HOST_STOP_MS + 2 * KILL_WAIT_MS + 2000;
const STDERR_TAIL = 4000;
/**
 * Preloaded into every app a script starts from a checkout. It keeps the app's questions off the screen, where nobody
 * is there to answer them and Playwright can neither see nor click them, and notes each one in the run's folder.
 */
const UNATTENDED = join(root, "scripts", "lib", "unattendedApp.cjs");

/** The promise's value, or undefined once `ms` have passed. It leaves no timer behind to keep the script alive. */
function within(promise, ms) {
  let timer;
  const late = new Promise((done) => (timer = setTimeout(done, ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const over = (child) => child.exitCode !== null || child.signalCode !== null;

/**
 * The environment every process of a run shares. It drops what the caller's own session set (`T3CODE_*`, `REVIEW_*`,
 * `GIT_*`, `ELECTRON_*`, `CLAUDE*`, `CODEX_*`, `OPENAI_*`, `ANTHROPIC_*`), then sets `REVIEW_HOME`, `REVIEW_RUNTIME=private`,
 * `REVIEW_HOST_IDLE_MS` and `REVIEW_APP=headless`, so that no `review` command of the run opens a window the script
 * doesn't know about. `extra` wins over all of it.
 */
export function launchEnv(home, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SESSION.test(key)));
  return { ...env, REVIEW_HOME: home, REVIEW_RUNTIME: "private", REVIEW_APP: "headless", REVIEW_HOST_IDLE_MS: String(IDLE_MS), ...extra };
}

/** The local signature a program on this machine sends as `x-review-grant`, made with the home's `authoring.key`. */
export function localSignature(home, path, body) {
  return sign(home, path, body);
}

/** The home's `api.json`, or null. */
function named(home) {
  let api;
  try {
    api = JSON.parse(readFileSync(join(home, "api.json"), "utf8"));
  } catch {
    // The file is missing, or a writer without the rename was halfway through it.
    return null;
  }
  return Number.isInteger(api?.port) && Number.isInteger(api?.pid) ? api : null;
}

/** One look at the home: its `api.json` and what the server it names answers, or null. */
async function look(home) {
  const api = named(home);
  if (api === null) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}/health`, { signal: AbortSignal.timeout(HEALTH_MS) });
    const result = await res.json();
    // Another program can take a dead server's port, so the answer has to name the pid the file names.
    return result?.ok === true && result.data?.pid === api.pid ? { api, health: result.data } : null;
  } catch {
    return null;
  }
}

/**
 * The body of a local route, for the host whose `api.json` was read. Every call to `/attach` and `/shutdown` in this
 * file gets its body here. Each names the host it is meant for, with the `pid` and `startedAt` of that file, and a
 * host that has taken the home since the file was read answers `not_found` and does nothing. The server refuses a
 * body without the two fields, and one with a field it does not know.
 */
function localBody(path, api, { force } = {}) {
  const route = path.replace(/^\//, "");
  const meant = { pid: api.pid, startedAt: api.startedAt };
  if (route === "attach") return meant;
  if (route === "shutdown") return force === undefined ? meant : { ...meant, force };
  throw new Error(`no local route /v1/local/${route}`);
}

/** One signed `POST /v1/local/<path>`, parsed. The signature covers the path and the body, and no bearer token goes with it. */
async function post(home, port, path, body, timeoutMs = 10_000) {
  const full = `/v1/local${path.startsWith("/") ? "" : "/"}${path}`;
  const res = await fetch(`http://127.0.0.1:${port}${full}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-review-grant": sign(home, full, body) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // The answer could be anything, so the message leaves its text out.
    throw new Error(`POST ${full} answered ${res.status} with no JSON`);
  }
}

/**
 * Whether the process has ended. A child whose parent has not collected it yet still takes a signal, and the parent
 * of a host cannot collect it while it waits in its exit listener, so `ps` is asked whether the process is defunct.
 * Windows reports an ended process as gone by itself.
 */
function gone(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM is another user's process, which is there.
    return error.code === "ESRCH";
  }
  if (windows) return false;
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return state.status === 0 && state.stdout.trim().startsWith("Z");
}

/**
 * The pid `api.json` names, when its server refuses `/health` as a closing host does, with 503 and `unavailable`, and
 * the process is still there. Otherwise null. The refusal names no pid, so the process is what ties it to this home.
 */
async function closingPid(home) {
  const api = named(home);
  if (api === null) return null;
  // A host drops every connection it has as its close begins, and a request sent on a kept one in that moment is
  // reset before it is answered. The second try opens a new one.
  for (const _try of [1, 2]) {
    try {
      const res = await fetch(`http://127.0.0.1:${api.port}/health`, { signal: AbortSignal.timeout(HEALTH_MS) });
      const result = await res.json();
      return res.status === 503 && result?.ok === false && result.error?.code === "unavailable" && !gone(api.pid) ? api.pid : null;
    } catch {
      // Nothing listens, or the connection was reset.
    }
  }
  return null;
}

async function goes(pid, deadline) {
  for (;;) {
    if (gone(pid)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
}

/** Ends a process that did not stop when asked. Windows has no signals, and `process.kill` ends the process there at once. */
async function kill(pid) {
  const signal = (name) => {
    try {
      process.kill(pid, name);
    } catch {
      // It went by itself.
    }
  };
  signal("SIGTERM");
  if ((await goes(pid, Date.now() + KILL_WAIT_MS)) || windows) return;
  signal("SIGKILL");
  await goes(pid, Date.now() + KILL_WAIT_MS);
}

/**
 * The home's running server: `{ api, health }`, with `api` as `api.json` holds it and `health` as `/health` answers it,
 * or null. A file whose server does not answer `/health` with the same pid counts as no server, and so does a host that
 * is closing, though its process holds the home until it goes. `timeoutMs` waits that long for one to appear. `not` is
 * a pid to look past, for a host that is being replaced.
 */
export async function findHost(home, { timeoutMs = 0, not } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await look(home);
    if (found !== null && found.api.pid !== not) return found;
    if (Date.now() >= deadline) return null;
    await sleep(100);
  }
}

/**
 * Asks the home's host for the window's address: `{ url, uiToken, port, build, origin }`. The UI token is written
 * nowhere, so this signed route is the only way a script gets one. Throws when no host runs or the route refuses.
 */
export async function attachHost(home) {
  const found = await findHost(home);
  if (found === null) throw new Error(`no host is running on ${home}`);
  const result = await post(home, found.api.port, "/attach", localBody("/attach", found.api));
  if (result?.ok !== true) {
    const code = result?.error?.code ?? "internal";
    throw Object.assign(new Error(`POST /v1/local/attach: ${code}: ${result?.error?.message ?? "the answer had no error"}`), { code });
  }
  return { ...result.data, origin: `http://127.0.0.1:${found.api.port}` };
}

/**
 * Sends one signed `POST /v1/local/<path>` to the home's host and answers the route's result as sent,
 * `{ ok: true, data }` or `{ ok: false, error }`. For a script that checks a refusal itself. `path` is `/attach` or
 * `/shutdown`, and `options` is what the caller chooses, `{ force }` for a shutdown. It is not the body: `localBody`
 * makes that, so no script builds one by hand.
 */
export async function localPost(home, path, options = {}) {
  const found = await findHost(home);
  if (found === null) throw new Error(`no host is running on ${home}`);
  return post(home, found.api.port, path, localBody(path, found.api, options));
}

/**
 * Starts the host with no window and resolves once it answers `/health` under its own pid and has attached:
 * `{ home, pid, port, origin, url, uiToken, build, child, stop }`. `app` is the checkout or unpacked app whose
 * `dist/server/host.js` runs. `exec` runs it with an app's own executable and `ELECTRON_RUN_AS_NODE=1`, where the
 * default is this Node. `home` is for an environment with no `REVIEW_HOME`, which uses the platform's default profile.
 * The host's stdout is never read or kept, because it could carry a token. A host that is still starting when the
 * script dies is ended with it. `stop()` answers what `stopHost` does, and `"none"` for a host that had already gone.
 */
export async function startHost(env, { app = root, exec, home, timeoutMs = 20_000 } = {}) {
  const at = home ?? env.REVIEW_HOME;
  if (!at) throw new Error("startHost needs a home: REVIEW_HOME in the environment, or the home option");
  // The variable makes an app's executable run as Node, and would be a stray setting for Node itself.
  const { ELECTRON_RUN_AS_NODE: _node, ...rest } = env;
  const child = spawn(exec ?? process.execPath, ["--disable-warning=ExperimentalWarning", join(app, "dist", "server", "host.js")], {
    env: exec ? { ...rest, ELECTRON_RUN_AS_NODE: "1" } : rest,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let tail = "";
  child.stderr.setEncoding("utf8").on("data", (text) => (tail = (tail + text).slice(-STDERR_TAIL)));
  let ended = null;
  const exit = new Promise((done) => {
    child.once("exit", (code, signal) => done((ended = signal ? `was ended by ${signal}` : `exited with ${code}`)));
    child.once("error", (error) => done((ended = `did not start: ${error.message}`)));
  });
  // Until it answers, no `stopHost` can find this host, so the process itself is ended with the script.
  children.add(child);
  hook();
  void exit.then(() => children.delete(child));
  const end = async () => {
    if (child.pid !== undefined && !over(child)) await kill(child.pid);
  };

  const deadline = Date.now() + timeoutMs;
  let found;
  for (;;) {
    found = await Promise.race([look(at), exit]);
    if (ended !== null) {
      // The exit can come before the last of stderr has been read.
      if (!child.stderr.closed) await within(new Promise((done) => child.stderr.once("close", done)), 200);
      throw new Error(`the host ${ended} before it answered: ${tail.trim()}`);
    }
    // A child that did not start has no pid, so a home with no server must not pass for it.
    if (found !== null && found.api.pid === child.pid) break;
    if (Date.now() >= deadline) {
      await end();
      throw new Error(`the host did not answer /health within ${timeoutMs / 1000} s: ${tail.trim()}`);
    }
    await within(exit, 50);
  }
  let attached;
  try {
    attached = await attachHost(at);
  } catch (error) {
    await end();
    throw error;
  }

  const stop = async () => {
    // A host the script killed is over, and the home may have another by now, which is not this one's to stop.
    if (over(child)) return "none";
    let outcome = await stopHost(at);
    // A host that no longer answers is not found through its home, so its process is ended directly.
    if (!over(child) && (await within(exit, KILL_WAIT_MS)) === undefined) {
      await kill(child.pid);
      outcome = "killed";
    }
    await exit;
    return outcome;
  };
  return { home: at, pid: child.pid, port: found.api.port, origin: attached.origin, url: attached.url, uiToken: attached.uiToken, build: attached.build, child, stop };
}

/**
 * Stops the home's server, whoever started it, and answers `"none"`, `"stopped"` or `"killed"`. It asks through
 * `POST /v1/local/shutdown`, with `force` unless told otherwise, waits for the process to go, and kills it when the
 * route is missing or refuses, or the process is still there after `timeoutMs`. A host that is already closing is
 * waited for the same way, so when this answers, the host's process has gone and the home is free. A script that
 * checks a refusal uses `localPost`. Close the desktop app first: an app that loses its host starts another.
 */
export async function stopHost(home, { force = true, timeoutMs = HOST_STOP_MS } = {}) {
  const found = await findHost(home);
  if (found === null) {
    // A closing host is not found, but its process holds the home until it goes. A script that removed the folder
    // or started a host on "none" would do so under that process.
    const closing = await closingPid(home);
    if (closing !== null) {
      if (await goes(closing, Date.now() + timeoutMs)) return "stopped";
      await kill(closing);
      return "killed";
    }
    // A host lets go of its port a moment before its process ends, and in that moment nothing answers there. The
    // process `api.json` names is given a short time to go. It is never killed: a process that says nothing may be
    // another program with the pid of a host that died long ago.
    const last = named(home);
    return last !== null && !gone(last.pid) && (await goes(last.pid, Date.now() + KILL_WAIT_MS)) ? "stopped" : "none";
  }
  const { pid, port } = found.api;
  const deadline = Date.now() + timeoutMs;
  let refused = false;
  try {
    refused = (await post(home, port, "/shutdown", localBody("/shutdown", found.api, { force }), timeoutMs))?.ok !== true;
  } catch (error) {
    // A host that exits while it answers drops the connection, which is a stop. Anything else is no shutdown route:
    // an older app answers without JSON, and a home with no key cannot sign.
    refused = error.name !== "TypeError";
  }
  // A host that began to close between the look and the request refuses it as it refuses everything, which is a stop.
  if (refused && (await closingPid(home)) === pid) refused = false;
  if (!refused && (await goes(pid, deadline))) return "stopped";
  // The home is a temporary one the script owns, so whatever still serves it is the script's to end.
  await kill(pid);
  return "killed";
}

// ---- on the way out ----

const guards = new Set();
const children = new Set();
let hooked = false;

/** Listens for the end of this process, once. An uncaught error or rejection ends in `exit` by itself. */
function hook() {
  if (hooked) return;
  hooked = true;
  process.on("exit", () => {
    for (const guard of [...guards]) {
      try {
        guard();
      } catch {
        // The next guard still gets its turn.
      }
    }
    // A host that was still starting has no `api.json` for a guard to find it by.
    for (const child of children) {
      try {
        if (!over(child)) child.kill();
      } catch {
        // It went by itself.
      }
    }
  });
  // A signal's default ends the process without the exit listeners, so exit by hand with the code a shell expects.
  // Windows raises SIGINT for Ctrl+C and never raises SIGTERM. Its SIGHUP is a closing console, which ends the
  // process ten seconds later whatever a listener does, so that one is left alone there.
  for (const [signal, code] of Object.entries({ SIGINT: 130, SIGTERM: 143, ...(windows ? {} : { SIGHUP: 129 }) })) {
    process.on(signal, () => process.exit(code));
  }
}

function atExit(guard) {
  hook();
  guards.add(guard);
  return () => void guards.delete(guard);
}

/** Stops the home's host from an exit listener, which can only do synchronous work, so another process does it. */
function stopNow(home) {
  // No server is found without the file, so there is nothing to start a process for.
  if (!existsSync(join(home, "api.json"))) return;
  spawnSync(process.execPath, [self, "stop", home], { stdio: "ignore", timeout: EXIT_STOP_MS, windowsHide: true });
}

/**
 * Makes sure the home's host is stopped when this process ends, however it ends: an uncaught error, `process.exit` or
 * a signal. For a script that manages a home of its own instead of a `launchRun`. Answers a function that takes the
 * promise back, for once the script has stopped the host itself.
 */
export function stopAtExit(home) {
  return atExit(() => stopNow(home));
}

/**
 * Starts the desktop app under Playwright and answers its `ElectronApplication`. `packaged` is the path of a packaged
 * app's executable, and defaults to `REVIEW_PACKAGED`. Without one it runs the checkout `app` on the electron package.
 * Anything else in `options` goes to Playwright's `electron.launch`, over a `colorScheme` of null, which leaves the
 * theme to the app, and a 30 second `timeout`.
 */
export async function launchApp(env, { packaged = process.env.REVIEW_PACKAGED, app = root, ...options } = {}) {
  // Loaded here, so a script that never opens a window never loads Playwright.
  const { _electron } = await import("playwright");
  // Electron's own command line preloads a module given with -r, before the app's main script. A packaged app takes no
  // such argument, so its questions still reach the screen. A script that gives `args` replaces these.
  return _electron.launch({ ...(packaged ? { executablePath: packaged } : { args: ["-r", UNATTENDED, app] }), env, colorScheme: null, timeout: 30000, ...options });
}

/** Closes the desktop app as a user's quit does, and kills it when it has not gone within `timeoutMs`. The host stays. */
export async function closeApp(app, { timeoutMs = 8000 } = {}) {
  if (!app) return;
  let child;
  try {
    child = app.process();
  } catch {
    // An app that is already closed may have no process to give.
  }
  if (child && over(child)) return;
  await within(Promise.resolve().then(() => app.close()).catch(() => {}), timeoutMs);
  if (!child || over(child)) return;
  const exit = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  // The folder the app wrote to can only be removed once the process has let go of it.
  await within(exit, KILL_WAIT_MS);
}

/** What the apps that noted in `file` asked or reported: `asked "<message>"` and `showed the error "<text>"`. */
function asked(file) {
  let lines;
  try {
    lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    // No app of the run noted anything.
    return [];
  }
  return lines.flatMap((line) => (typeof line.asked === "string" ? [`asked "${line.asked}"`] : typeof line.error === "string" ? [`showed the error "${line.error}"`] : []));
}

/**
 * One script's run: a temporary folder `dir`, the review `home` inside it and the `env` its processes share.
 *
 * - `app(options)` starts the desktop app (`launchApp`) and remembers it. A script can start it again after closing it.
 * - `host(options)` starts the host alone (`startHost`). A script can start it again after stopping or killing it.
 * - `closeApp()` closes every app the run started that is still open and leaves the host, as a user's quit does.
 * - `finish()` closes the apps, stops the host and removes `dir`. Call it in a `finally`. A second call does nothing.
 *   It fails the script, through its exit code, when an app of the run asked a question or showed an error box.
 * - `asked()` lists those, for a script that wants to look sooner.
 *
 * A run that ends without `finish()`, through an uncaught error, `process.exit` or a signal, still kills its apps and
 * stops its host on the way out (`stopAtExit`). `KEEP=1` keeps `dir` and prints where it is.
 *
 * `options.env` adds to `launchEnv`, as an object or as a function of `{ dir, home }`. `options.home` places the home,
 * given `dir`, and defaults to `<dir>/home`. `options.idleMs` replaces `IDLE_MS`.
 */
export function launchRun(prefix, options = {}) {
  const dir = tempDir(prefix);
  const home = typeof options.home === "function" ? options.home(dir) : (options.home ?? join(dir, "home"));
  mkdirSync(home, { recursive: true });
  const extra = typeof options.env === "function" ? options.env({ dir, home }) : options.env;
  // Where scripts/lib/unattendedApp.cjs notes what the run's apps asked. A script that deals with questions itself
  // names a file of its own for the apps it starts, as scripts/verify/host.mjs does.
  const notes = join(dir, "app-notes");
  const env = launchEnv(home, { REVIEW_VERIFY_STARTS: notes, ...(options.idleMs === undefined ? {} : { REVIEW_HOST_IDLE_MS: String(options.idleMs) }), ...extra });
  const apps = [];
  const hosts = [];
  const drop = atExit(() => {
    // The apps go first: a desktop app that loses its host starts another.
    for (const { child } of apps) {
      try {
        if (child && !over(child)) child.kill("SIGKILL");
      } catch {
        // It went by itself.
      }
    }
    stopNow(home);
  });
  let finished = null;

  const run = {
    dir,
    home,
    env,
    async app(how) {
      const app = await launchApp(run.env, how);
      apps.push({ app, child: app.process() });
      return app;
    },
    async host(how) {
      const host = await startHost(run.env, how);
      hosts.push(host);
      return host;
    },
    async closeApp() {
      // An app stays remembered until it has closed, so a script that ends halfway still kills it.
      await Promise.all(
        [...apps].map(async (started) => {
          await closeApp(started.app);
          apps.splice(apps.indexOf(started), 1);
        }),
      );
    },
    /** What the run's apps put to a user who was not there, as phrases: each question and each error box. */
    asked() {
      return asked(notes);
    },
    finish() {
      finished ??= (async () => {
        await run.closeApp();
        // An app that asks as it is quit waits for an answer until it is killed, and a user would have been stopped
        // there. So the run fails, whatever else it showed.
        for (const what of run.asked()) {
          console.error(`${prefix}: the app ${what}, with nobody there to answer`);
          process.exitCode = 1;
        }
        // Each host the run started first, which also ends one that stopped answering. Then whatever else serves the
        // home, which is a host the app or a `review` command started.
        for (const host of hosts.splice(0)) await host.stop();
        await stopHost(home);
        drop();
        if (process.env.KEEP === "1") console.log(`kept ${dir}`);
        else removeQuietly(dir);
      })();
      return finished;
    },
  };
  return run;
}

// node scripts/lib/launch.mjs stop <home>
if (import.meta.main) {
  const [command, home] = process.argv.slice(2);
  if (command !== "stop" || !home) {
    console.error("usage: node scripts/lib/launch.mjs stop <home>");
    process.exit(2);
  }
  console.log(await stopHost(resolve(home)));
}
