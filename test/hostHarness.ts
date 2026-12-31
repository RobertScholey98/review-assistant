import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { health } from "../src/core/http/agent";
import type { HostIdentity } from "../src/core/http/local";
import type { RequestFor } from "../src/core/http/route";
import type { Result } from "../src/core/types";
import { logFile, readApi, type ApiInfo } from "../src/server/appData";
import { localSignature } from "../src/server/authoring";
import { until } from "./helpers";

/**
 * The host as it really runs: the built entry, started as its own process on a home of its own. No agent session is
 * started, so the private runtime is never needed. A test file that starts one ends them all with `endHosts` after
 * each test.
 */

export const root = join(import.meta.dirname, "..");
export const START_MS = 20_000;

/** Builds the host with the build script's own target and answers the build ID it wrote. */
export function buildHost(): string {
  execFileSync(process.execPath, [join(root, "scripts", "build.mjs"), "server"], { cwd: root, stdio: "pipe" });
  return readFileSync(join(root, "dist", "build-id"), "utf8");
}

export type Host = {
  readonly home: string;
  readonly child: ChildProcess;
  stdout: string;
  stderr: string;
  /** The exit code, or the name of the signal that ended it. Undefined while it runs. */
  exit?: number | string;
};

const hosts: Host[] = [];

/** Ends every process `startHost` started that still runs. */
export async function endHosts(): Promise<void> {
  const started = hosts.splice(0);
  // Each one is killed before any is waited for, so one that won't go can't leave the others running.
  for (const host of started) if (host.exit === undefined) host.child.kill("SIGKILL");
  for (const host of started) await until(() => host.exit !== undefined, "a host to end");
}

/**
 * Starts a host on `home`. `launched` starts it as `launch()` in the CLI does: detached, stdout sent nowhere and
 * stderr appended to the home's `server.log`. `entry` is the script to run when it isn't the host this checkout built.
 */
export function startHost(home: string, options: { readonly env?: Record<string, string>; readonly launched?: boolean; readonly entry?: string } = {}): Host {
  // A host outlives the thread that started it, and here it must run as plain Node whatever started the tests.
  const { ELECTRON_RUN_AS_NODE: _, T3CODE_THREAD_ID: __, ...env } = process.env;
  const log = options.launched ? openSync(logFile(home), "a") : null;
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", options.entry ?? join(root, "dist", "server", "host.js")], {
    env: { ...env, REVIEW_HOME: home, ...options.env },
    stdio: log === null ? ["ignore", "pipe", "pipe"] : ["ignore", "ignore", log],
    detached: log !== null,
    windowsHide: true,
  });
  if (log !== null) closeSync(log);
  const host: Host = { home, child, stdout: "", stderr: "" };
  hosts.push(host);
  child.stdout?.setEncoding("utf8").on("data", (text: string) => (host.stdout += text));
  child.stderr?.setEncoding("utf8").on("data", (text: string) => (host.stderr += text));
  child.once("error", (error) => (host.exit = `no process: ${error.message}`));
  // `close` comes after the last of its output, which `exit` doesn't wait for.
  child.once("close", (code, signal) => (host.exit = code ?? signal ?? "unknown"));
  return host;
}

export async function ended(host: Host): Promise<number | string | undefined> {
  await until(() => host.exit !== undefined, "the host to end", START_MS);
  return host.exit;
}

export const stillRunning = (host: Host): true => {
  if (host.exit !== undefined) throw new Error(`the host ended with ${host.exit}: ${host.stderr}`);
  return true;
};

/** The address an older server prints once it is up. This checkout's host prints its own only to a terminal. */
export async function printed(host: Host): Promise<{ readonly port: number; readonly uiToken: string }> {
  await until(() => stillRunning(host) && host.stdout.includes("\n"), "the host to print its address", START_MS);
  const line = /^revdoc is running at http:\/\/127\.0\.0\.1:(\d+)\/#ui=(\S+)\n$/.exec(host.stdout);
  if (line === null) throw new Error(`the host printed ${JSON.stringify(host.stdout)}`);
  return { port: Number(line[1]), uiToken: line[2]! };
}

export async function healthOf(port: number): Promise<Result<{ pid: number; build?: string }>> {
  const res = await fetch(`http://127.0.0.1:${port}${health.template}`, { method: health.method, signal: AbortSignal.timeout(5000) });
  return (await res.json()) as Result<{ pid: number; build?: string }>;
}

/** What a client finds: the home's `api.json`, once it names this host and the host answers with the same pid. */
export async function found(host: Host): Promise<ApiInfo> {
  const deadline = Date.now() + START_MS;
  for (;;) {
    stillRunning(host);
    const api = readApi(host.home);
    if (api !== null && api.pid === host.child.pid) {
      const answer = await healthOf(api.port).catch(() => null);
      if (answer?.ok === true && answer.data.pid === api.pid) return api;
    }
    if (Date.now() > deadline) throw new Error("timed out waiting for the host to answer");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A local route, called as the CLI and the desktop call it: signed with the home's key, with no token. */
export async function signed<T>(home: string, port: number, request: RequestFor<"local", T>): Promise<Result<T>> {
  const res = await fetch(`http://127.0.0.1:${port}${request.path}`, {
    method: request.method,
    headers: { "content-type": "application/json", "x-review-grant": localSignature(home, request.path, request.body) },
    body: JSON.stringify(request.body),
  });
  return (await res.json()) as Result<T>;
}

/** How a signed call says which host it means: by the process ID and start time in the `api.json` it read. */
export const named = ({ pid, startedAt }: ApiInfo): HostIdentity => ({ pid, startedAt });
