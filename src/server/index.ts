import type { AgentRuntime } from "../core/agentRuntime";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { createRuntime, reviewRuntime } from "./launchRuntime";
import type { Git } from "../core/git";
import { updatesOff, type AppUpdates } from "../core/appUpdate";
import { DEFAULT_SETTINGS, type AppSettings } from "../core/prefs";
import { Reviews } from "../core/reviews";
import { buildId, checkReviewHome, blobsDir, cliPath, dbFile, deviceKeyFile, logFile, markHomeServed, packageVersion, readApi, reviewHome, writeApi } from "./appData";
import { createDeviceAccess, type DeviceAccess, type DeviceAccessOptions } from "./deviceAccess";
import type { RunTailscale } from "./tailscale";
import { openInVsCode, type OpenEditor } from "./editor";
import { authoring } from "./authoring";
import { watchIdle } from "./hostIdle";
import { refuseRunningServer, takeHostLock } from "./hostLock";
import { HOST_CLOSE_MS } from "./hostTimes";
import { createHttpHandler } from "./http";

const TRACKER_MS = 3000;

export type ServerOptions = {
  /** Defaults to REVIEW_HOME, then the platform's review-assistant-v2 profile. */
  readonly home?: string;
  readonly sharedCase?: boolean;
  readonly advisory?: import("../core/review/context").AdvisoryFactory;
  readonly bridge?: AgentRuntime;
  /** How the service reads git, for tests that hold a reading back or fail one. */
  readonly git?: Git;
  /** How often the tracker asks git what moved; 0 turns it off, for tests that tick by hand. */
  readonly trackerMs?: number;
  /** The app's native folder dialog, resolving to the chosen folder or null when cancelled; the headless server has none. */
  readonly pickFolder?: () => Promise<string | null>;
  /** Called with the stored settings once the database opens, before the server listens. */
  readonly onSettings?: (settings: AppSettings) => void;
  /** The installed app's updater; the headless server has none. */
  readonly updates?: AppUpdates;
  /** Opens an item's files in an editor: VS Code, unless a test passes its own. */
  readonly openEditor?: OpenEditor;
  /** Takes each line the service logs, for tests that read one. Without it each line is kept in the home's `server.log`. */
  readonly log?: (line: string) => void;
  /**
   * Set by the host process alone. It marks `api.json`, tries the last port again and can be asked to stop. `signal`
   * aborts when the stop comes during the start, which then throws the signal's reason and leaves the home free.
   */
  readonly host?: { readonly idleMs: number; readonly stop: () => void; readonly signal: AbortSignal };
  /** The loopback port of the listener for paired phones, for tests. Without it the fixed port is used, or `REVIEW_DEVICE_PORT`. */
  readonly devicePort?: number;
  /** How the `tailscale` command is run, for tests that stand in for it. */
  readonly tailscale?: RunTailscale;
  /** How many requests the listener for phones takes, for tests that reach the limit. */
  readonly deviceLimits?: DeviceAccessOptions["limits"];
  /** How long a caller of the device listener may take to send its request. Tests pass less. */
  readonly devicePatience?: DeviceAccessOptions["patience"];
};

export type RunningServer = {
  /** Opens the UI: `http://127.0.0.1:<port>/#ui=<uiToken>`. */
  readonly url: string;
  readonly port: number;
  readonly uiToken: string;
  /** The service behind the routes, for tests that move it by hand. */
  readonly service: Reviews;
  /** Phone access: the paired phones and the listener for them. */
  readonly devices: DeviceAccess;
  close(): Promise<void>;
};

const token = () => randomBytes(32).toString("base64url");

/**
 * The service's log when none is passed. Each line is appended to the home's `server.log`, so it is kept however the
 * app was started. A terminal on stderr gets the line too, for a developer who is watching one. The `review` CLI points
 * stderr at the same file, which is no terminal, so a launch by it writes a line once. A line the file won't take goes
 * to stderr, since a log must not fail what it reports.
 */
function logTo(home: string): (line: string) => void {
  const file = logFile(home);
  return (line) => {
    let kept = true;
    try {
      appendFileSync(file, `${line}\n`);
    } catch {
      kept = false;
    }
    if (!kept || process.stderr.isTTY) console.error(line);
  };
}

/** One stage of a close. `clean` is false when a stage that ran before it failed. */
type CloseStage = (clean: boolean) => unknown;

/**
 * Runs what was opened, last first. Every stage is tried, so one that fails can't leave the home locked or the port
 * taken, and the first failure is thrown once they have all run.
 */
async function closeAll(stages: readonly CloseStage[]): Promise<void> {
  let failed: { readonly error: unknown } | null = null;
  for (const stage of stages.toReversed()) {
    try {
      await stage(failed === null);
    } catch (error) {
      failed ??= { error };
    }
  }
  if (failed !== null) throw failed.error;
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const home = options.home ?? reviewHome();
  reviewRuntime();
  // Another runtime's home is refused before anything is written to it, the lock's file included. A new home isn't
  // marked here: the marker is first written with the lock held, so that of two servers starting at once on a new home
  // the slower can't write its marker over the one of the server that runs.
  checkReviewHome(home);
  mkdirSync(home, { recursive: true });
  // Read once, because a rebuild replaces the file under a server that is still running the old code. It is read
  // before the wait for the lock, which a build can finish in, so the ID is the one of the code that is loaded.
  const build = buildId();
  // The lock comes before the database is opened, so two servers never write one home.
  const lock = await takeHostLock(home, undefined, options.host?.signal);
  let server: Server | null = null;
  /** Frees the home for an app older than the host split. Null until this start has marked the home. */
  let unmark: (() => Promise<void>) | null = null;
  /**
   * How to close each thing opened so far, last first. The port comes just before the marker and the lock, whenever it
   * was opened: a window sends what the user wrote to this address, so no other program may get it while this one is
   * still closing.
   */
  const opened: CloseStage[] = [
    () => lock.release(),
    // After a stage that failed, a runtime process may still be at work in the home. The marker then stays, as it does
    // after a crash, and keeps an older app out until a server has run here and closed cleanly.
    (clean) => (clean ? unmark?.() : undefined),
    () => new Promise<void>((done) => {
      if (server === null) return done();
      server.close(() => done());
      server.closeAllConnections();
    }),
  ];
  try {
    // The wait for the lock can be long enough for the home to have changed hands.
    checkReviewHome(home);
    unmark = await markHomeServed(home);
    // The server that `api.json` names was asked before the home was marked. An older app that read the marker before
    // then may have come up since, so the question is asked once more before anything is opened. One that has read
    // the marker and not yet written its `api.json` is still missed, and nothing done here can find it.
    await refuseRunningServer(home, options.host?.signal);
    mkdirSync(blobsDir(home), { recursive: true });
    const cli = cliPath();
    const log = options.log ?? logTo(home);
    // What a phone calls this computer. The `.local` a Mac adds says nothing to a person.
    const hostName = hostname().replace(/\.local$/i, "") || "this computer";
    const runtime = options.bridge ? { bridge: options.bridge, close: undefined } : createRuntime({ home });
    opened.push(() => runtime.close?.());
    const service = Reviews.open({
      recovery:{
        pauseRequests:process.env.REVIEW_PAUSE_REQUESTS==="1",
        disableHeadings:process.env.REVIEW_DISABLE_HEADINGS==="1",
        classicActivity:process.env.REVIEW_CLASSIC_ACTIVITY==="1",
      },
      advisory: options.advisory,
      dbPath: dbFile(home),
      sharedCase: options.sharedCase,
      blobsDir: blobsDir(home),
      bridge: runtime.bridge,
      git: options.git,
      cli,
      agentHome: resolve(home),
      log,
      deviceKey: deviceKeyFile(home),
      hostName,
    });
    opened.push(() => service.close());
    const agentToken = token();
    const uiToken = token();
    const version = packageVersion();
    // Taken once, so that the time `api.json` gives is the one the local routes know this server by.
    const startedAt = new Date().toISOString();

    let port = 0;
    let idle: ReturnType<typeof watchIdle> | null = null;
    let tracker: NodeJS.Timeout | null = null;
    const devices = createDeviceAccess({
      service, devices: service.devices, version, hostName, port: options.devicePort, tailscale: options.tailscale,
      onUse: () => idle?.touch(), log, limits: options.deviceLimits, patience: options.devicePatience,
    });
    opened.push(() => devices.close());
    const stored = service.prefs();
    options.onSettings?.(stored.ok ? stored.data.settings : DEFAULT_SETTINGS);
    const http = createHttpHandler(
      {
        service, agentToken, uiToken, version, startedAt, build, local: authoring(home), bridge: runtime.bridge, pickFolder: options.pickFolder ?? null, home, cli,
        openEditor: options.openEditor ?? openInVsCode,
        updates: options.updates ?? updatesOff("The headless server has no app to update."),
        stop: options.host?.stop ?? null, onUse: () => idle?.touch(), devices,
      },
      () => port,
    );
    const listening: Server = createServer(http.listener);
    server = listening;
    // The app speaks plain HTTP only. A WebSocket handshake, whoever sent it, is dropped at the door.
    listening.on("upgrade", (_req, socket) => socket.destroy());
    const listen = (on: number) => new Promise<void>((done, reject) => {
      listening.once("error", reject);
      listening.listen(on, "127.0.0.1", () => done());
    });
    // A host keeps its address from one run to the next where it can. `api.json` already holds the port, so the last
    // one is read from there.
    const last = options.host ? readApi(home)?.port : undefined;
    if (last === undefined) await listen(0);
    else await listen(last).catch(() => listen(0));
    // The first thing a close does, all in the tick that asks for it, so that nothing starts between the decision to stop
    // and the close, where it would be cut off.
    opened.push(() => {
      idle?.close();
      if (tracker !== null) clearInterval(tracker);
      // From here on every request is told that the app is closing. The ones still open, such as a thread start waiting
      // on T3, are cut off before the store closes under them.
      http.closeStreams();
      listening.closeAllConnections();
      // A phone's requests and streams end with the window's. Its own stage waits for the port to be free.
      void devices.close().catch(() => {});
      // It has a stage of its own, which waits for it and reports it if it fails.
      void service.close().catch(() => {});
    });
    port = (listening.address() as AddressInfo).port;
    // A client takes the file as a server to wait for, so a start that was stopped on the way here writes none.
    options.host?.signal.throwIfAborted();
    writeApi(home, { port, agentToken, pid: process.pid, version, startedAt, build, ...(options.host && { host: true }) });

    const trackerMs = options.trackerMs ?? TRACKER_MS;
    // Independent pollers keep a slow Git or session read from blocking other updates.
    const beat = (): void => {
      void service.tick().catch(() => {});
      void service.pollRounds().catch(() => {});
      void service.pollAsks().catch(() => {});
    };
    if (trackerMs > 0) tracker = setInterval(beat, trackerMs);
    // The listener for phones opens here when phone access is on and a phone is paired. A phone can call at any time and
    // nothing else would start the host for it, so a host that listens for phones does not exit when idle.
    await devices.start();
    if (options.host && options.host.idleMs > 0)
      idle = watchIdle({ idleMs: options.host.idleMs, busy: () => http.busy() || devices.busy() || devices.listening() || service.active(), stop: options.host.stop });
    // A signal, the shutdown route and idle exit can each ask for the close, and it must run once.
    let closed: Promise<void> | null = null;
    return {
      url: `http://127.0.0.1:${port}/#ui=${uiToken}`,
      port,
      uiToken,
      service,
      devices,
      close: () => (closed ??= closeAll(opened)),
    };
  } catch (error) {
    // The start's own failure is the one to report, whatever closing after it does. A close that hangs would keep it
    // from whoever waits for the start, so the close gets as long as a host's does and no longer.
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([closeAll(opened).catch(() => {}), new Promise<void>((done) => (limit = setTimeout(done, HOST_CLOSE_MS)))]);
    clearTimeout(limit);
    throw error;
  }
}
