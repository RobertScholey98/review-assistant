import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { health } from "../core/http/agent";
import { local, type HostAttach } from "../core/http/local";
import type { RequestFor } from "../core/http/route";
import { installedExecutable } from "../core/installedApp";
import { packageRoot } from "../core/packageRoot";
import { fail, ok, reason, type Failure, type Result } from "../core/types";
import { checkReviewHome, logFile, readApi, reviewHome, type ApiInfo } from "./appData";
import { localSignature } from "./authoring";
import { reviewRuntime } from "./launchRuntime";

/**
 * How the CLI and the desktop reach the home's host. docs/v2/architecture.md holds the contract. The desktop codes
 * against `connectHost`, `attachHost`, `stopHost` and `openDesktop`, so those four signatures are agreed and fixed.
 */

export type ConnectOptions = {
  /** Defaults to the launch environment's review home. */
  readonly home?: string;
  /** False only looks for a running server and never starts one. Defaults to true. */
  readonly start?: boolean;
  readonly env?: NodeJS.ProcessEnv;
};

/** What `/health` answers. An older app's server reports neither `build` nor `clients`. */
export type HostHealth = { readonly pid: number; readonly version: string; readonly build?: string; readonly clients?: number };

/** A program to run and the environment it runs in. */
export type Launch = { readonly command: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv };

/** Where a launch is made from. The defaults describe this process and this install, and a test passes its own. */
export type LaunchFrom = {
  /** The folder that holds package.json. */
  readonly root: string;
  readonly execPath: string;
  /** Whether `execPath` is Electron, as it is for the desktop and for a CLI the app's executable runs. */
  readonly electron: boolean;
  readonly platform: NodeJS.Platform;
};

/** A host that was just started. `exited` answers true once its process has gone. */
export type StartedHost = { readonly exited: () => boolean };

/** How long `connectWith` waits. A test shortens them. */
export type ConnectWaits = { readonly startMs: number; readonly exitGraceMs: number; readonly pollMs: number };

const HEALTH_TIMEOUT_MS = 1500;
const LOCAL_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 10_000;
const STOP_POLL_MS = 100;
const WAITS: ConnectWaits = { startMs: 20_000, exitGraceMs: 3000, pollMs: 150 };

const OLDER_APP: Failure = { code: "unavailable", message: "An older revdoc app is serving this home from its own window. Quit that app, then try again." };

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function rmQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {}
}

// ---- finding a server ----

/** What the server `api.json` names answers on `/health`. Null when nothing answers there, or another process does. */
export async function hostHealth(api: ApiInfo): Promise<HostHealth | null> {
  try {
    const { method, path } = health();
    const res = await fetch(`http://127.0.0.1:${api.port}${path}`, { method, signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    const body = (await res.json()) as { ok?: boolean; data?: HostHealth } | null;
    // A host that died leaves its api.json behind, and its port can pass to another program. Only the same pid is this home's server.
    return body?.ok === true && body.data?.pid === api.pid ? body.data : null;
  } catch {
    return null;
  }
}

// ---- what to run ----

function launchFrom(from: Partial<LaunchFrom>): LaunchFrom {
  return {
    // resolve drops the separator that a folder's URL ends with.
    root: from.root ?? resolve(fileURLToPath(packageRoot())),
    execPath: from.execPath ?? process.execPath,
    electron: from.electron ?? process.versions.electron !== undefined,
    platform: from.platform ?? process.platform,
  };
}

/** The installed app's executable, when this install is one an installer unpacked and the executable is still there. */
function installed({ root, platform }: LaunchFrom): string | null {
  const found = installedExecutable(root, platform);
  return found !== null && existsSync(found) ? found : null;
}

/** The environment a launched host or window runs in. `asNode` makes an Electron executable run a script as plain Node. */
function launchEnv(home: string, env: NodeJS.ProcessEnv, asNode: boolean): NodeJS.ProcessEnv {
  // An agent running inside an Electron host such as T3 can pass ELECTRON_RUN_AS_NODE down, which would make the window
  // start as plain Node. The host and the app outlive the thread that launched them and start threads of their own, so
  // they must not pass for that thread either.
  const { ELECTRON_RUN_AS_NODE: _, T3CODE_THREAD_ID: __, ...rest } = env;
  const out: NodeJS.ProcessEnv = asNode ? { ...rest, ELECTRON_RUN_AS_NODE: "1" } : rest;
  // REVIEW_HOME is set only when this environment would not lead to `home` by itself. The updater and the v1 import
  // both read a set REVIEW_HOME as an isolated home, which turns updates off and skips the import.
  if (resolve(reviewHome(out)) !== resolve(home)) out.REVIEW_HOME = home;
  return out;
}

/** The command that runs the host for `home`. Throws when the host isn't built. */
export function hostLaunch(home: string, env: NodeJS.ProcessEnv = process.env, from: Partial<LaunchFrom> = {}): Launch {
  const at = launchFrom(from);
  const entry = join(at.root, "dist", "server", "host.js");
  if (!existsSync(entry)) throw new Error(`${entry} is missing; run npm run build`);
  // An installed app ships no Node, so its own executable runs the host as Node. So does Electron when it is what runs
  // this process. In a checkout started from Node, the command is Node itself.
  const electron = installed(at) ?? (at.electron ? at.execPath : null);
  return { command: electron ?? at.execPath, args: ["--disable-warning=ExperimentalWarning", entry], env: launchEnv(home, env, electron !== null) };
}

/** The command that opens the desktop app's window for `home`. Only this loads the electron package, whose first load can download its binary. */
export function desktopLaunch(home: string, env: NodeJS.ProcessEnv = process.env, from: Partial<LaunchFrom> = {}): Launch {
  const at = launchFrom(from);
  // An installed app ships no electron package, so its own executable is started, which needs no folder.
  const found = installed(at);
  if (found !== null) return { command: found, args: [], env: launchEnv(home, env, false) };
  const electron = at.electron ? at.execPath : (createRequire(join(at.root, "package.json"))("electron") as string);
  return { command: electron, args: [at.root], env: launchEnv(home, env, false) };
}

// ---- starting a host ----

function startHost(home: string, env: NodeJS.ProcessEnv): StartedHost {
  const launch = hostLaunch(home, env);
  const file = logFile(home);
  const log = openSync(file, "a");
  let exited = false;
  try {
    // stdout could carry a token, which must never reach disk; only stderr is logged.
    const child = spawn(launch.command, [...launch.args], { detached: true, stdio: ["ignore", "ignore", log], windowsHide: true, env: launch.env });
    // Without a listener, an executable that is missing would crash the caller with an unhandled event.
    child.on("error", (e) => {
      exited = true;
      try {
        appendFileSync(file, `couldn't start revdoc's host: ${reason(e)}\n`);
      } catch {}
    });
    child.on("exit", () => {
      exited = true;
    });
    child.unref();
  } finally {
    closeSync(log);
  }
  return { exited: () => exited };
}

/**
 * Finds the home's healthy server, or starts a host and waits for it to answer. It does not call `configureLaunch`:
 * the CLI and the desktop each apply that to their environment before they call.
 */
export async function connectHost(options: ConnectOptions = {}): Promise<ApiInfo | Failure> {
  return connectWith(startHost, options);
}

/** `connectHost` with the step that starts the host replaced, so a test can stand a fake host in for a real one. */
export async function connectWith(
  start: (home: string, env: NodeJS.ProcessEnv) => StartedHost,
  options: ConnectOptions = {},
  waits: Partial<ConnectWaits> = {},
): Promise<ApiInfo | Failure> {
  const startMs = waits.startMs ?? WAITS.startMs;
  const exitGraceMs = waits.exitGraceMs ?? WAITS.exitGraceMs;
  const pollMs = waits.pollMs ?? WAITS.pollMs;
  const env = options.env ?? process.env;
  let home: string;
  try {
    home = options.home ?? reviewHome(env);
    reviewRuntime(env);
    checkReviewHome(home);
  } catch (e) {
    return { code: "unavailable", message: reason(e) };
  }
  const current = readApi(home);
  if (current !== null && (await hostHealth(current)) !== null) return current;
  if (options.start === false) return { code: "not_found", message: "revdoc's host isn't running." };

  try {
    mkdirSync(home, { recursive: true });
  } catch (e) {
    return { code: "unavailable", message: `couldn't create ${home}: ${reason(e)}` };
  }
  const lock = join(home, "start.lock");
  let owner = false;
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    owner = true;
  } catch {
    // Another caller is starting the host. A lock older than the start timeout is left over from a crash.
    // A lock that vanished meanwhile means its owner finished starting, so waiting below finds the host.
    const held = statSync(lock, { throwIfNoEntry: false });
    if (held !== undefined && Date.now() - held.mtimeMs > startMs) {
      try {
        writeFileSync(lock, String(process.pid));
        owner = true;
      } catch {}
    }
  }
  try {
    let started: StartedHost | null = null;
    if (owner) {
      try {
        started = start(home, env);
      } catch (e) {
        return { code: "unavailable", message: `couldn't start revdoc's host: ${reason(e)}` };
      }
    }
    const deadline = Date.now() + startMs;
    let exitSeen: number | null = null;
    while (Date.now() < deadline) {
      // The pid `current` named counts too. A server that was only slow to answer is still the home's server, and
      // with the single-instance lock a second host could never replace it.
      const api = readApi(home);
      if (api !== null && (await hostHealth(api)) !== null) return api;
      if (started?.exited()) {
        // Another starter's host may be the one that answers, so a host that stopped is given a moment before giving up.
        exitSeen ??= Date.now();
        if (Date.now() - exitSeen >= exitGraceMs) return { code: "unavailable", message: `revdoc's host stopped while it was starting; see ${logFile(home)}` };
      }
      await sleep(pollMs);
    }
  } finally {
    if (owner) rmQuietly(lock);
  }
  return { code: "unavailable", message: `revdoc didn't start within ${startMs / 1000} s; see ${logFile(home)}` };
}

// ---- asking a host ----

/** A reply in the server's envelope, or null for anything else. */
function envelope<T>(text: string): Result<T> | null {
  try {
    const body = JSON.parse(text) as { ok?: unknown; error?: { code?: unknown; message?: unknown } | null } | null;
    if (body?.ok === true) return body as Result<T>;
    if (body?.ok === false && typeof body.error?.code === "string" && typeof body.error.message === "string") return body as Result<T>;
  } catch {}
  return null;
}

/** Posts one local route with a local signature and no bearer token. `reached` is false when no reply came back at all. */
async function post<T>(home: string, api: ApiInfo, request: RequestFor<"local", T>): Promise<{ readonly result: Result<T>; readonly reached: boolean }> {
  let grant: string;
  try {
    grant = localSignature(home, request.path, request.body);
  } catch {
    return { result: fail("unavailable", `Couldn't read the local key in ${home}. Check the review home.`), reached: true };
  }
  let text: string;
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}${request.path}`, {
      method: request.method,
      headers: { "content-type": "application/json", "x-review-grant": grant },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    return { result: fail("unavailable", `couldn't reach revdoc: ${reason(e)}`), reached: false };
  }
  const result = envelope<T>(text);
  if (result === null) return { result: fail("unavailable", "revdoc gave an answer that couldn't be read."), reached: true };
  // A server without this route is an older app that runs the server inside its window. It answers an unknown route
  // with a usage failure that starts "no route".
  if (!result.ok && (result.error.code === "not_found" || (result.error.code === "usage" && result.error.message.startsWith("no route "))))
    return { result: { ok: false, error: OLDER_APP }, reached: true };
  return { result, reached: true };
}

/** Whether a process with this pid exists. Signal 0 only tests, and works on Windows too. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // Only "no such process" means gone. A process this user may not signal is still there.
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Asks a running host for the window's address and UI token. Fails with `unavailable` on a server that has no host routes. */
export async function attachHost(home: string, api: ApiInfo): Promise<Result<HostAttach>> {
  return (await post(home, api, local.attach({}))).result;
}

/**
 * Whether the home's api.json names another host than `given`. A pid alone can pass to a host started later, so the
 * time the host started is compared with it. A missing or unreadable file names no host, so it is no replacement.
 */
function replaced(home: string, given: ApiInfo): boolean {
  const now = readApi(home);
  return now !== null && (now.pid !== given.pid || now.startedAt !== given.startedAt);
}

/**
 * Asks the host it was given to stop and waits until its process has gone. A refusal while work is active comes back
 * as `invalid_action`. A host that has taken the home since `api` was read is never asked and never waited for.
 */
export async function stopHost(home: string, api: ApiInfo, options: { readonly force?: boolean; readonly timeoutMs?: number } = {}): Promise<Result<null>> {
  const timeoutMs = options.timeoutMs ?? STOP_TIMEOUT_MS;
  // Only one host can serve a home, so once another has taken it the one given has gone. A host tries the port it last
  // used, so the newer one usually listens where the given one did, and a shutdown sent there would stop the wrong host.
  if (replaced(home, api)) return ok(null);
  let unheard: { readonly ok: false; readonly error: Failure } | null = null;
  if ((await hostHealth(api)) === null) {
    // Nothing at the port answers as this pid, so the port may be another program's or another host's, and no shutdown
    // goes there. A host that has already gone ends the wait below at once, and one on its way out ends it shortly.
    unheard = fail("unavailable", `revdoc's host (pid ${api.pid}) isn't answering.`);
  } else {
    const { result, reached } = await post(home, api, local.shutdown(options.force === true ? { force: true } : {}));
    if (!result.ok && reached) return result;
    if (!result.ok) unheard = result;
  }
  // The process is waited for, not only the port. The caller may start a new host next, and the old one holds the
  // home's lock until it exits. No reply at all leaves it unknown whether the host heard: one that did can drop the
  // connection as it closes, and one that has already gone has stopped, which is what was asked. So that wait is the same.
  const deadline = Date.now() + timeoutMs;
  while (alive(api.pid)) {
    // The given pid may by now belong to the host that replaced it, which would never go.
    if (replaced(home, api)) return ok(null);
    if (Date.now() >= deadline) return unheard ?? fail("unavailable", `revdoc's host (pid ${api.pid}) didn't stop within ${timeoutMs / 1000} s.`);
    await sleep(STOP_POLL_MS);
  }
  return ok(null);
}

// ---- the window ----

/** Opens the desktop app's window for this home, which then attaches to the host. Throws when the app can't be found or started. */
export function openDesktop(home: string, env: NodeJS.ProcessEnv = process.env): void {
  const launch = desktopLaunch(home, env);
  mkdirSync(home, { recursive: true });
  const log = openSync(logFile(home), "a");
  try {
    // stdout could carry a token, which must never reach disk; only stderr is logged.
    const child = spawn(launch.command, [...launch.args], { detached: true, stdio: ["ignore", "ignore", log], windowsHide: false, env: launch.env });
    // A window that fails to start must not crash the caller, which has already done its work.
    child.on("error", () => {});
    child.unref();
  } finally {
    closeSync(log);
  }
}
