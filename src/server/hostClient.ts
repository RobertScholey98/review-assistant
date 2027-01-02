import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { health } from "../core/http/agent";
import { local, type HostAttach } from "../core/http/local";
import type { DeviceCommand, DevicesView } from "../core/devices/types";
import type { Method, RequestFor } from "../core/http/route";
import { installedExecutable } from "../core/installedApp";
import { packageRoot } from "../core/packageRoot";
import { fail, ok, reason, type Failure, type Result } from "../core/types";
import { checkReviewHome, logFile, readApi, reviewHome, type ApiInfo } from "./appData";
import { localSignature } from "./authoring";
import { HOST_CLOSE_MS } from "./hostTimes";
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
export type ConnectWaits = {
  /** How long a host is given to answer. A wait for a closing host comes before it and does not count against it. */
  readonly startMs: number;
  readonly exitGraceMs: number;
  readonly pollMs: number;
  /** How long a closing host's process is waited for before a new host is started. */
  readonly closeMs: number;
};

const HEALTH_TIMEOUT_MS = 1500;
const LOCAL_TIMEOUT_MS = 10_000;
/**
 * How long `stopHost` waits for a host to go unless the caller names a time. A host may take `HOST_CLOSE_MS` from
 * being told to stop until its close has ended. The two seconds on top cover the answer leaving and the process
 * ending. A shorter wait would report a stop as failed for a host that then goes.
 */
export const STOP_TIMEOUT_MS = HOST_CLOSE_MS + 2000;
const STOP_POLL_MS = 100;
// A caller that finds a host closing waits for its process as long as a caller that stopped it would.
const WAITS: ConnectWaits = { startMs: 20_000, exitGraceMs: 3000, pollMs: 150, closeMs: STOP_TIMEOUT_MS };

const OLDER_APP: Failure = { code: "unavailable", message: "An older revdoc app is serving this home from its own window. Quit that app, then try again." };

/**
 * What pins git to one repository: git's own list of repository-local variables (`git rev-parse --local-env-vars`)
 * less its three configuration entries, plus GIT_NAMESPACE and GIT_INTERNAL_SUPER_PREFIX. A caller that a git hook
 * started has these set for its own repository. The host outlives that caller and serves every later one, so with
 * them git would resolve the first caller's repository whatever project a later caller named. The rest of git's
 * variables say who the user is and how their git is configured (GIT_CONFIG_*, GIT_AUTHOR_*, GIT_COMMITTER_*,
 * GIT_SSH*, GIT_ASKPASS and the like), not where a repository is. They hold for every project, and a release
 * candidate's cases set some on purpose, so they are passed on.
 */
const GIT_REPOSITORY_ENV: readonly string[] = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_INTERNAL_SUPER_PREFIX",
];

/**
 * The names a launch never inherits, in upper case. An agent running inside an Electron host such as T3 can pass
 * ELECTRON_RUN_AS_NODE down, which would make the window start as plain Node. The host and the app outlive the thread
 * that launched them and start threads of their own, so they must not pass for that thread either.
 */
const NOT_INHERITED: ReadonlySet<string> = new Set(["ELECTRON_RUN_AS_NODE", "T3CODE_THREAD_ID", ...GIT_REPOSITORY_ENV]);

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function rmQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {}
}

// ---- finding a server ----

/** Whether a fetch failed because the port refused the connection, which is what a port nothing listens on does. */
const refused = (e: unknown): boolean => (e as { cause?: { code?: unknown } } | null)?.cause?.code === "ECONNREFUSED";

/**
 * One look at the port `api.json` names: what a healthy server answers there, "closing" for a host that has accepted
 * a stop, and null when nothing answers or what answers is neither.
 *
 * A closing host refuses every request, `/health` included, with status 503 and an `unavailable` failure. It keeps
 * its port, its process and the home's lock until its close has ended. That refusal names no pid, so by itself it
 * does not show that it is this home's host closing and not another program on the port a dead host left. Callers
 * also go by whether the pid `api.json` names is alive.
 */
async function look(api: ApiInfo): Promise<HostHealth | "closing" | null> {
  const { method, path } = health();
  for (let again = false; ; again = true) {
    const signal = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
    let status: number;
    let text: string;
    try {
      const res = await fetch(`http://127.0.0.1:${api.port}${path}`, { method, signal });
      status = res.status;
      text = await res.text();
    } catch (e) {
      // A host drops the connections it holds as its close begins, and a request sent on a kept one in that moment
      // fails though the host is still there. So a failure is looked at once more, on what will be a fresh
      // connection. A timeout is not: a port that takes requests and never answers would then cost twice the wait.
      // Nor is a refusal: nothing listens there, a host that is closing keeps its port, and every look at a home
      // whose host has gone would otherwise be made twice.
      if (again || signal.aborted || refused(e)) return null;
      continue;
    }
    let body: { ok?: unknown; data?: HostHealth; error?: { code?: unknown } | null } | null;
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return null;
    }
    // A host that died leaves its api.json behind, and its port can pass to another program. Only the same pid is this home's server.
    if (body?.ok === true) return body.data?.pid === api.pid ? body.data : null;
    return status === 503 && body?.ok === false && body.error?.code === "unavailable" ? "closing" : null;
  }
}

/** What the server `api.json` names answers on `/health`. Null when nothing answers there, another process does, or the host is closing. */
export async function hostHealth(api: ApiInfo): Promise<HostHealth | null> {
  const found = await look(api);
  return found === "closing" ? null : found;
}

/**
 * Whether the host `api.json` names is closing: its port answers the closing refusal and its process is alive. A
 * closing host is no server to use, but it holds the home until its process goes, so a host started beside it only
 * waits.
 */
export async function hostClosing(api: ApiInfo): Promise<boolean> {
  return (await look(api)) === "closing" && alive(api.pid);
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
  // Windows reads environment names without regard to case, and this copy of the environment is a plain object that
  // does not, so a name is dropped however it is spelled. The caller's own environment is left as it is.
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (!NOT_INHERITED.has(name.toUpperCase())) out[name] = value;
  if (asNode) out.ELECTRON_RUN_AS_NODE = "1";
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

/** The home's start lock as it is now: the text that names its owner, and when it was made. Null when there is none. */
function lockNow(lock: string): { readonly owner: string; readonly mtimeMs: number } | null {
  try {
    return { owner: readFileSync(lock, "utf8"), mtimeMs: statSync(lock).mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Takes the home's start lock when it is free or stale, and answers whether this caller now owns it. A lock names its
 * owner's pid. It is stale when that process has gone, since a starter that died before its host came up would
 * otherwise hold every later caller off, or when it is older than the start limit, which covers an owner that is
 * stuck and a pid that has passed to another program. Text that is not a pid tells nothing about the owner, and a
 * lock is empty for a moment while its owner writes it, so such a lock is judged by its age alone. A lock that is
 * missing is free: its owner has finished, and the caller has just looked for a server and found none.
 *
 * A stale lock is read again and removed only if it is still the same one, and the lock is then made with "wx", so
 * of the callers that find it stale together the one whose create succeeds owns it and the rest keep waiting. Two can
 * still both win in a narrow window, when one reads the stale lock again just before another removes it and makes its
 * own, and then removes that one. Both then start a host, and the host's own single-instance lock is the final word
 * on which of them serves the home.
 */
function takeLock(lock: string, startMs: number): boolean {
  const make = (): boolean => {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };
  if (make()) return true;
  const held = lockNow(lock);
  if (held !== null) {
    const pid = /^[1-9][0-9]*$/.test(held.owner) ? Number(held.owner) : null;
    const stale = (pid !== null && !alive(pid)) || Date.now() - held.mtimeMs > startMs;
    if (!stale) return false;
    const still = lockNow(lock);
    if (still !== null) {
      if (still.owner !== held.owner || still.mtimeMs !== held.mtimeMs) return false;
      rmQuietly(lock);
    }
  }
  return make();
}

/**
 * Finds the home's healthy server, or starts a host and waits for it to answer. A host that is closing is waited
 * for first, since the home is not free until its process has gone. It does not call `configureLaunch`:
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
  const closeMs = waits.closeMs ?? WAITS.closeMs;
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
  const found = current === null ? null : await look(current);
  if (current !== null && found !== null && found !== "closing") return current;
  // A closing host is no server to use either, and a caller that only looks is answered at once, not after its close.
  if (options.start === false) return { code: "not_found", message: "revdoc's host isn't running." };
  if (current !== null && found === "closing" && alive(current.pid)) {
    // The closing host holds the home's lock until its process has gone, and a host started now would spend its
    // start limit waiting on that lock. So the process is waited for here, before the start lock is taken and before
    // the start limit begins, which the deadline further down counts from after this wait. A process that outstays
    // the wait is left to the new host, whose own wait for the home says what is wrong.
    const until = Date.now() + closeMs;
    while (alive(current.pid) && Date.now() < until) await sleep(pollMs);
    // Another caller that waited beside this one may have brought a server up already.
    const up = readApi(home);
    if (up !== null && (await hostHealth(up)) !== null) return up;
  }

  try {
    mkdirSync(home, { recursive: true });
  } catch (e) {
    return { code: "unavailable", message: `couldn't create ${home}: ${reason(e)}` };
  }
  const lock = join(home, "start.lock");
  // A caller that doesn't get the lock waits for the host its owner is starting, and looks at the lock again on every poll.
  let owner = takeLock(lock, startMs);
  try {
    let started: StartedHost | null = null;
    if (owner) {
      try {
        started = start(home, env);
      } catch (e) {
        return { code: "unavailable", message: `couldn't start revdoc's host: ${reason(e)}` };
      }
    }
    let deadline = Date.now() + startMs;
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
      // No server answers yet. The lock's owner may have died before it started a host, finished without bringing
      // one up, or held the lock past the start limit, and waiting on would then end in a failure that a retry cures.
      if (!owner && takeLock(lock, startMs)) {
        owner = true;
        // The previous owner may have removed its lock a moment after its host came up, which is after this poll
        // looked. That server is the home's, and the `finally` gives the lock up.
        const up = readApi(home);
        if (up !== null && (await hostHealth(up)) !== null) return up;
        try {
          started = start(home, env);
        } catch (e) {
          return { code: "unavailable", message: `couldn't start revdoc's host: ${reason(e)}` };
        }
        // The time already spent waiting on the other starter doesn't count against a host started only now.
        deadline = Date.now() + startMs;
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

/**
 * The host a local request is meant for, as the api.json the caller was given names it. A host whose own pid or start
 * time differs refuses the request with `not_found`. Nothing a client checks first can rule out that the host it
 * means exits and another takes its port before the request arrives, so the host that receives it has the last say.
 */
type Meant = { readonly pid: number; readonly startedAt: string };

const meant = (api: ApiInfo): Meant => ({ pid: api.pid, startedAt: api.startedAt });

/** What a shutdown carries. `force` stops a host that has work running. */
type Shutdown = Meant & { readonly force?: true };

/**
 * A local route as this file asks it: where it is, and what it answers, which its builder's result carries. The
 * builder itself is not called. ../core/http/local is changing what it declares the two bodies to be, and the bodies
 * typed above have to compile against it before that change and after. A local route has no parameters, so its
 * template is its path.
 */
type LocalRoute<T> = { readonly method: Method; readonly template: string } & ((...body: never[]) => RequestFor<"local", T>);

/** Posts one local route with a local signature and no bearer token. `reached` is false when no reply came back at all. */
async function post<T>(home: string, api: ApiInfo, route: LocalRoute<T>, body: Meant, timeoutMs = LOCAL_TIMEOUT_MS): Promise<{ readonly result: Result<T>; readonly reached: boolean }> {
  const path = route.template;
  let grant: string;
  try {
    grant = localSignature(home, path, body);
  } catch {
    return { result: fail("unavailable", `Couldn't read the local key in ${home}. Check the review home.`), reached: true };
  }
  let text: string;
  try {
    const res = await fetch(`http://127.0.0.1:${api.port}${path}`, {
      method: route.method,
      headers: { "content-type": "application/json", "x-review-grant": grant },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    return { result: fail("unavailable", `couldn't reach revdoc: ${reason(e)}`), reached: false };
  }
  const result = envelope<T>(text);
  if (result === null) return { result: fail("unavailable", "revdoc gave an answer that couldn't be read."), reached: true };
  // A server without this route is an older app that runs the server inside its window. It answers an unknown route
  // with a usage failure that starts "no route". It never answers `not_found`, which is a host saying that it is not
  // the one the request was meant for, and that goes back to the caller as it is.
  if (!result.ok && result.error.code === "usage" && result.error.message.startsWith("no route ")) return { result: { ok: false, error: OLDER_APP }, reached: true };
  return { result, reached: true };
}

/**
 * Asks a running host for the window's address and UI token. Fails with `unavailable` on a server that has no host
 * routes, and with the host's own `not_found` when the host that answers is not the one `api` names.
 */
export async function attachHost(home: string, api: ApiInfo): Promise<Result<HostAttach>> {
  return (await post(home, api, local.attach, meant(api))).result;
}

/** Turning phone access on or off asks Tailscale several things, and each may take seconds on a machine where it is slow. */
const DEVICES_TIMEOUT_MS = 60_000;

/**
 * Asks a running host how phone access stands, or to change it, as `review device` does. The request is signed with
 * the home's key, so only a program that can read the home can pair or revoke a phone.
 */
export async function hostDevices(home: string, api: ApiInfo, command: DeviceCommand | { readonly kind: "status" }): Promise<Result<DevicesView>> {
  const body: Meant & { readonly command: DeviceCommand | { readonly kind: "status" } } = { ...meant(api), command };
  return (await post(home, api, local.devices, body, DEVICES_TIMEOUT_MS)).result;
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
 * as `invalid_action`. A host that is already closing, because another stop got in first, is not asked again and is
 * waited for in the same way. A host that has taken the home since `api` was read is never stopped and never waited
 * for: the given one has gone, which is what was asked, so the answer is success.
 */
export async function stopHost(home: string, api: ApiInfo, options: { readonly force?: boolean; readonly timeoutMs?: number } = {}): Promise<Result<null>> {
  const timeoutMs = options.timeoutMs ?? STOP_TIMEOUT_MS;
  // Only one host can serve a home, so once another has taken it the one given has gone. A host tries the port it last
  // used, so the newer one usually listens where the given one did. A shutdown names the host it is meant for, so the
  // newer one would refuse it, and that refusal is what keeps it safe. This check and the health check below can both
  // pass and the given host still be replaced before the shutdown arrives, so neither is a guarantee. They are kept
  // because they answer without asking a stranger anything, and because what holds the port may be another program
  // altogether, which checks no names.
  if (replaced(home, api)) return ok(null);
  let unheard: { readonly ok: false; readonly error: Failure } | null = null;
  const found = await look(api);
  if (found === "closing") {
    // Another stop was accepted first, so the host is already doing what was asked. Nothing is sent, since it would
    // only be refused, and the process is waited for below as after a stop of this caller's own.
  } else if (found === null) {
    // Nothing at the port answers as this pid, so the port may be another program's or another host's, and no shutdown
    // goes there. A host that has already gone ends the wait below at once, and one on its way out ends it shortly.
    unheard = fail("unavailable", `revdoc's host (pid ${api.pid}) isn't answering.`);
  } else {
    const body: Shutdown = options.force === true ? { ...meant(api), force: true } : meant(api);
    const { result, reached } = await post(home, api, local.shutdown, body);
    // The host that answered is not the one given: that one went after it answered health, and this one has taken its
    // port since. The given host has stopped, which is what was asked. The process is not waited for, because the pid
    // may by now be the answering host's, and api.json may not name that host yet.
    if (!result.ok && reached && result.error.code === "not_found") return ok(null);
    if (!result.ok && reached) {
      if (result.error.code !== "unavailable") return result;
      // `unavailable` is also what a host says once another caller's stop got in ahead of this one, and then the host
      // is stopping, which is what was asked. The port tells the two apart. A host that now refuses as closing, or
      // that no longer answers, is on its way out and is waited for below. A server that still answers health
      // refused for a reason of its own, as one does that stops only with the app that runs it, and its refusal
      // goes back as it is.
      const after = await look(api);
      if (after !== null && after !== "closing") return result;
    } else if (!result.ok) unheard = result;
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
