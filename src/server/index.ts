import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "../core/packageRoot";
import type { SkillHost } from "../core/about";
import { createPrivateRuntime } from "../core/bridge/private";
import { createT3Bridge } from "../core/bridge/t3";
import type { Git } from "../core/git";
import { updatesOff, type AppUpdates } from "../core/appUpdate";
import { DEFAULT_SETTINGS, type AppSettings } from "../core/prefs";
import { Reviews } from "../core/reviews";
import type { AgentBridge } from "../core/types";
import { checkReviewHome, blobsDir, cliPath, dbFile, logFile, packageVersion, reviewHome, reviewRuntime, writeApi } from "./appData";
import { openInVsCode, type OpenEditor } from "./editor";
import { createHttpHandler } from "./http";

const TRACKER_MS = 3000;

export type ServerOptions = {
  /** Defaults to REVIEW_HOME, then the platform's review-assistant-v2 profile. */
  readonly home?: string;
  readonly bridge?: AgentBridge;
  /** How the service reads git, for tests that hold a reading back or fail one. */
  readonly git?: Git;
  /** How often the tracker asks git what moved; 0 turns it off, for tests that tick by hand. */
  readonly trackerMs?: number;
  /** The app's native folder dialog, resolving to the chosen folder or null when cancelled; the headless server has none. */
  readonly pickFolder?: () => Promise<string | null>;
  /** The agent skill the app keeps; the headless server and an app on another home have none. */
  readonly skill?: SkillHost;
  /** Called with the stored settings once the database opens, before the server listens, and again on each change. */
  readonly onSettings?: (settings: AppSettings) => void;
  /** The installed app's updater; the headless server has none. */
  readonly updates?: AppUpdates;
  /** Opens an item's files in an editor: VS Code, unless a test passes its own. */
  readonly openEditor?: OpenEditor;
  /** Takes each line the service logs, for tests that read one. Without it each line is kept in the home's `server.log`. */
  readonly log?: (line: string) => void;
};

export type RunningServer = {
  /** Opens the UI: `http://127.0.0.1:<port>/#ui=<uiToken>`. */
  readonly url: string;
  readonly port: number;
  readonly uiToken: string;
  /** The service behind the routes, for tests that move it by hand. */
  readonly service: Reviews;
  close(): Promise<void>;
};

const token = () => randomBytes(32).toString("base64url");

/** A home other than the default, which an agent in a thread the app starts can't know, since T3 gives it its own environment. */
function agentHomeOf(home: string): string | null {
  const fallback = reviewHome({ ...process.env, REVIEW_HOME: "" });
  return resolve(home).toLowerCase() === resolve(fallback).toLowerCase() ? null : resolve(home);
}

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

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const home = options.home ?? reviewHome();
  const kind = options.bridge?.runtimeKind ?? reviewRuntime();
  checkReviewHome(home, kind, true);
  mkdirSync(blobsDir(home), { recursive: true });
  const cli = cliPath();
  const runtime = !options.bridge && kind === "private" ? createPrivateRuntime({ home }) : null;
  // The fixture executable lives only in a source checkout. Never search PATH for an external writer.
  const bridge = options.bridge ?? runtime?.bridge ?? createT3Bridge({
    cli: fileURLToPath(new URL(process.platform === "win32" ? "test/fake-t3/t3.cmd" : "test/fake-t3/t3", packageRoot())),
  });
  const service = Reviews.open({
    dbPath: dbFile(home),
    blobsDir: blobsDir(home),
    bridge,
    git: options.git,
    cli,
    agentHome: kind === "private" ? resolve(home) : agentHomeOf(home),
    log: options.log ?? logTo(home),
  });
  const agentToken = token();
  const uiToken = token();
  const version = packageVersion();

  let port = 0;
  const stored = service.prefs();
  options.onSettings?.(stored.ok ? stored.data.settings : DEFAULT_SETTINGS);
  const http = createHttpHandler(
    { service, agentToken, uiToken, version, pickFolder: options.pickFolder ?? null, home, cli, skill: options.skill ?? null, onSettings: options.onSettings, openEditor: options.openEditor ?? openInVsCode, updates: options.updates ?? updatesOff("The headless server has no app to update.") },
    () => port,
  );
  const server: Server = createServer(http.listener);
  // The app speaks plain HTTP only. A WebSocket handshake, whoever sent it, is dropped at the door.
  server.on("upgrade", (_req, socket) => socket.destroy());
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => done());
  });
  port = (server.address() as AddressInfo).port;
  writeApi(home, { port, agentToken, pid: process.pid, version, startedAt: new Date().toISOString() });

  const trackerMs = options.trackerMs ?? TRACKER_MS;
  // The tracker reads git, and the dives', the rounds' and the Asks' pollers read T3. Each has its own in-flight flag, so none waits for another.
  const beat = (): void => {
    void service.tick().catch(() => {});
    void service.pollDives().catch(() => {});
    void service.pollRounds().catch(() => {});
    void service.pollAsks().catch(() => {});
  };
  const tracker = trackerMs > 0 ? setInterval(beat, trackerMs) : null;
  return {
    url: `http://127.0.0.1:${port}/#ui=${uiToken}`,
    port,
    uiToken,
    service,
    async close() {
      if (tracker !== null) clearInterval(tracker);
      http.closeStreams();
      await new Promise<void>((done) => {
        server.close(() => done());
        // A request still open, such as a thread start waiting on T3, would otherwise hold the server up.
        server.closeAllConnections();
      });
      await service.close();
      await runtime?.close();
    },
  };
}
