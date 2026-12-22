import type { AgentRuntime } from "../core/agentRuntime";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { createRuntime, reviewRuntime } from "./launchRuntime";
import type { Git } from "../core/git";
import { updatesOff, type AppUpdates } from "../core/appUpdate";
import { DEFAULT_SETTINGS, type AppSettings } from "../core/prefs";
import { Reviews } from "../core/reviews";
import { checkReviewHome, blobsDir, cliPath, dbFile, logFile, packageVersion, reviewHome, writeApi } from "./appData";
import { openInVsCode, type OpenEditor } from "./editor";
import { authoring } from "./authoring";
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
  reviewRuntime();
  checkReviewHome(home, true);
  mkdirSync(blobsDir(home), { recursive: true });
  const cli = cliPath();
  const runtime = options.bridge ? { bridge: options.bridge, close: undefined } : createRuntime({ home });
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
    log: options.log ?? logTo(home),
  });
  const agentToken = token();
  const uiToken = token();
  const version = packageVersion();

  let port = 0;
  const stored = service.prefs();
  options.onSettings?.(stored.ok ? stored.data.settings : DEFAULT_SETTINGS);
  const http = createHttpHandler(
    { service, agentToken, uiToken, version, local: authoring(home), bridge: runtime.bridge, pickFolder: options.pickFolder ?? null, home, cli, onSettings: options.onSettings, openEditor: options.openEditor ?? openInVsCode, updates: options.updates ?? updatesOff("The headless server has no app to update.") },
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
  // Independent pollers keep a slow Git or session read from blocking other updates.
  const beat = (): void => {
    void service.tick().catch(() => {});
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
      await runtime.close?.();
    },
  };
}
