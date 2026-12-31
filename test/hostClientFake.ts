import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Result } from "../src/core/types";
import { packageVersion, writeApi, type ApiInfo } from "../src/server/appData";
import { authoring } from "../src/server/authoring";

/**
 * A stand-in for the host that docs/v2/host-split.md describes, for tests of the host client and of the `review`
 * command. The real host is another team's and may not be in the checkout, so this answers `/health` and the two
 * `/v1/local` routes the way the contract says a host does, and the way today's server does for an older app. Both
 * local routes take the pid and start time of the host the caller means, and a fake that is another host refuses.
 */

export type FakeHostOptions = {
  /** An existing home to serve. A fresh temp home when omitted. */
  readonly home?: string;
  /** An older app: api.json has no `host` or `build`, /health has no `build` or `clients`, and there are no /v1/local routes. */
  readonly older?: boolean;
  /** The open UI streams /health reports. Defaults to 0. */
  readonly clients?: number;
  /** Shutdown is refused with invalid_action unless forced. */
  readonly busy?: boolean;
  /** How long after answering shutdown the stand-in process dies. Defaults to 0. */
  readonly stopDelayMs?: number;
  /** The stand-in process ignores shutdown and stays alive, for the stop timeout. */
  readonly lingers?: boolean;
  /** Shutdown is accepted, but the connection drops before any answer, as it would from a host that closed too eagerly. */
  readonly dropsReply?: boolean;
  /**
   * What /health reports in place of the host's own pid. It stands for the moment when the host a caller means has
   * answered health and gone, and this one has since taken its port: the caller saw the old host's pid there, and
   * its next request reaches this host. api.json and the local routes still go by the host's own pid.
   */
  readonly healthPid?: number;
  /** Extra JSON routes, keyed like "POST /v1/agent/handoff". The handler gets the parsed body and the request headers. */
  readonly routes?: Readonly<Record<string, (body: unknown, headers: IncomingHttpHeaders) => Result<unknown>>>;
};

export type FakeRequest = {
  readonly method: string;
  /** The path with its query, as the client sent it. */
  readonly path: string;
  /** The parsed JSON, or undefined when the request carried none. */
  readonly body: unknown;
  readonly headers: IncomingHttpHeaders;
  /** Whether x-review-grant was a valid local signature over the path and body. */
  readonly signed: boolean;
};

export type FakeHost = {
  readonly home: string;
  readonly port: number;
  /** The stand-in process's pid, which api.json names, and /health too unless `healthPid` says otherwise. */
  readonly pid: number;
  /** What the fake wrote to api.json. */
  readonly api: ApiInfo;
  readonly uiToken: string;
  readonly build: string;
  /** Settable while it runs. */
  clients: number;
  busy: boolean;
  /** Every request received, in order, /health included. */
  readonly requests: readonly FakeRequest[];
  /** True once shutdown was accepted or close() was called. */
  readonly stopped: boolean;
  /** Closes the server and kills the stand-in. Safe to call twice. Leaves the home in place. */
  close(): Promise<void>;
};

/** The build every fake host says it runs. */
export const FAKE_BUILD = "fake-build";

/** What a fake host says to a local request that names another host than itself. */
export const GONE_MESSAGE = "That host is no longer running here.";

/** What a busy fake host says when it refuses to stop. */
export const BUSY_MESSAGE = "A writer is working. Stop it first, or force the host to stop.";

const homes: string[] = [];
const hosts = new Set<FakeHost>();
/** Hosts still on their way up. `closeFakes` waits for them, so one started just as a test ends is closed too. */
const starting = new Set<Promise<unknown>>();

/** A fresh temp home that passes checkReviewHome, removed by closeFakes. */
export function fakeHome(): string {
  // Resolved as test/helpers.ts resolves its folders, so the path compares equal to what a child process reports.
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "review-fake-home-")));
  homes.push(home);
  // A home with an api.json and no marker predates private profiles, and checkReviewHome refuses to claim one.
  writeFileSync(join(home, "runtime-mode"), "private");
  return home;
}

const standIns = new Set<ChildProcess>();
// A run that ends without its afterEach, as one that is interrupted does, must not leave a stand-in looping for good.
process.once("exit", () => {
  for (const child of standIns) child.kill("SIGKILL");
});

/** A process that does nothing until it is killed. Its pid stands for the host's, since the test's own must not die. */
async function standIn(): Promise<{ readonly child: ChildProcess; readonly pid: number }> {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  if (child.pid === undefined) throw new Error("the stand-in process has no pid");
  standIns.add(child);
  child.once("exit", () => standIns.delete(child));
  return { child, pid: child.pid };
}

/** Resolves once the process has gone and been reaped, so `process.kill(pid, 0)` no longer finds it. */
function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    // Windows has no signals, and Node ends the process there whatever is named.
    child.kill("SIGKILL");
  });
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const usage = (message: string): Result<never> => ({ ok: false, error: { code: "usage", message } });

/** The HTTP status today's server gives each answer the fake can make. */
function statusOf(result: Result<unknown>): number {
  if (result.ok) return 200;
  if (result.error.code === "unauthorized") return 401;
  if (result.error.code === "invalid_action") return 409;
  if (result.error.code === "not_found") return 404;
  return 400;
}

export function startFakeHost(options: FakeHostOptions = {}): Promise<FakeHost> {
  const started = launchFake(options);
  starting.add(started);
  const settled = (): void => void starting.delete(started);
  started.then(settled, settled);
  return started;
}

async function launchFake(options: FakeHostOptions): Promise<FakeHost> {
  const home = options.home ?? fakeHome();
  const older = options.older === true;
  // Writes the home's authoring.key and answers the verifier the real server uses.
  const verify = authoring(home);
  const uiToken = randomBytes(24).toString("hex");
  const version = packageVersion();
  const requests: FakeRequest[] = [];
  const { child, pid } = await standIn();
  let stopped = false;
  let stopTimer: NodeJS.Timeout | null = null;
  let closed: Promise<void> | null = null;

  const send = (res: ServerResponse, result: Result<unknown>, status = statusOf(result), headers: Record<string, string> = {}): void => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
    res.end(JSON.stringify(result));
  };

  const server: Server = createServer((req, res) => {
    answer(req, res).catch((e: unknown) => {
      if (!res.headersSent) send(res, { ok: false, error: { code: "internal", message: e instanceof Error ? e.message : String(e) } }, 500);
    });
  });

  const closeServer = (): Promise<void> =>
    new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      // A client keeps its connection open between requests, and close() alone would wait for it.
      server.closeAllConnections();
    });

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const raw = await readBody(req);
    let body: unknown;
    let broken = false;
    if (raw.length > 0) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        broken = true;
      }
    }
    // The verifier remembers each signature it accepts, so it is asked once for a request. A signature cannot cover a missing body.
    const signed = body !== undefined && verify(String(req.headers["x-review-grant"] ?? ""), path, body);
    requests.push({ method, path: path + url.search, body, headers: req.headers, signed });
    if (broken) return send(res, usage("the body is not JSON"));

    const key = `${method} ${path}`;
    if (key === "GET /health") {
      const said = options.healthPid ?? pid;
      return send(res, { ok: true, data: older ? { pid: said, version } : { pid: said, version, build: FAKE_BUILD, clients: host.clients } });
    }
    const local = key === "POST /v1/local/attach" || key === "POST /v1/local/shutdown";
    if (local && !older) {
      if (!signed) return send(res, { ok: false, error: { code: "unauthorized", message: "A local signature over the path and body is required." } });
      // Both routes name the host the caller means. Another host than this one gets nothing: no token, and no stop.
      const named = typeof body === "object" && body !== null ? (body as { pid?: unknown; startedAt?: unknown }) : {};
      if (typeof named.pid !== "number" || typeof named.startedAt !== "string") return send(res, usage("pid and startedAt are required"));
      if (named.pid !== host.api.pid || named.startedAt !== host.api.startedAt) return send(res, { ok: false, error: { code: "not_found", message: GONE_MESSAGE } });
      if (key === "POST /v1/local/attach") {
        return send(res, { ok: true, data: { url: `http://127.0.0.1:${host.port}/#ui=${uiToken}`, uiToken, port: host.port, build: FAKE_BUILD } });
      }
      const force = typeof body === "object" && body !== null && (body as { force?: unknown }).force === true;
      if (host.busy && !force) return send(res, { ok: false, error: { code: "invalid_action", message: BUSY_MESSAGE } });
      stopped = true;
      if (options.dropsReply === true) {
        req.socket.destroy();
        void closeServer();
        if (options.lingers !== true) stopTimer = setTimeout(() => void kill(child), options.stopDelayMs ?? 0);
        return;
      }
      // The answer goes out whole on a connection that then closes, before the server stops taking new ones.
      res.once("finish", () => {
        void closeServer();
        if (options.lingers === true) return;
        stopTimer = setTimeout(() => void kill(child), options.stopDelayMs ?? 0);
      });
      return send(res, { ok: true, data: { stopping: true } }, 200, { connection: "close" });
    }
    const extra = options.routes?.[key];
    if (extra !== undefined) {
      const result = extra(body, req.headers);
      return send(res, result, result.ok ? 200 : 400);
    }
    // What src/server/http.ts answers for a route it does not have, which is how an older app's server shows itself.
    send(res, usage(`no route ${method} ${path}`));
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  } catch (e) {
    await kill(child);
    throw e;
  }
  const port = (server.address() as AddressInfo).port;
  const api: ApiInfo = {
    port,
    agentToken: randomBytes(24).toString("hex"),
    pid,
    version,
    startedAt: new Date().toISOString(),
    ...(older ? {} : { host: true, build: FAKE_BUILD }),
  };

  const host: FakeHost = {
    home,
    port,
    pid,
    api,
    uiToken,
    build: FAKE_BUILD,
    clients: options.clients ?? 0,
    busy: options.busy === true,
    requests,
    get stopped() {
      return stopped;
    },
    close() {
      stopped = true;
      closed ??= (async () => {
        if (stopTimer !== null) clearTimeout(stopTimer);
        await Promise.all([closeServer(), kill(child)]);
        hosts.delete(host);
      })();
      return closed;
    },
  };
  hosts.add(host);
  // Last, as the real server does, so a client that finds the file finds a server that answers.
  writeApi(home, api);
  return host;
}

/** For afterEach: closes every fake host, kills every stand-in and removes every temp home made through this file. */
export async function closeFakes(): Promise<void> {
  await Promise.allSettled([...starting]);
  await Promise.allSettled([...hosts].map((host) => host.close()));
  for (const home of homes.splice(0)) {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A file Windows still holds is left for the OS to clear.
    }
  }
}
