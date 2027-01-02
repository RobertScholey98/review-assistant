import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isolateCaseGit, rcProfile } from "./rcProfile";
import { packageRoot } from "../core/packageRoot";

/** What the CLI needs to reach a running server. The UI token is never written to disk. */
export type ApiInfo = {
  readonly port: number;
  readonly agentToken: string;
  readonly pid: number;
  readonly version: string;
  readonly startedAt: string;
  /** True when a host process wrote the file. Absent from an older app that runs the server inside its window. */
  readonly host?: boolean;
  /** The build that is running, from `buildId()`. */
  readonly build?: string;
};

const apiShape = z.object({
  port: z.number().int().min(1).max(65535),
  agentToken: z.string().min(1),
  pid: z.number().int(),
  version: z.string(),
  startedAt: z.string(),
  host: z.boolean().optional(),
  build: z.string().optional(),
});

/** REVIEW_HOME, else the per-user app data folder Electron itself would pick on this platform. */
export function reviewHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const folder = "review-assistant-v2";
  if (env.REVIEW_HOME) return env.REVIEW_HOME;
  if (platform === "win32") return win32.join(env.APPDATA ?? win32.join(homedir(), "AppData", "Roaming"), folder);
  const home = env.HOME ?? homedir();
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", folder);
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), folder);
}

export const apiFile = (home: string): string => join(home, "api.json");

/** Apply the same launch environment in the CLI, desktop and headless server. */
export function configureLaunch(env: NodeJS.ProcessEnv = process.env, marker = new URL("runtime/preview", packageRoot())): "rc" | undefined {
  // Let Apple's Git shim use standalone tools on a Mac where Xcode isn't configured.
  // Keep the launchd PATH so gh and az still go through the trusted installer checks.
  if (process.platform === "darwin" && existsSync("/Library/Developer/CommandLineTools/usr/bin/git")) {
    env.DEVELOPER_DIR ??= "/Library/Developer/CommandLineTools";
  }
  const id = existsSync(marker) ? readFileSync(marker, "utf8").trim() : undefined;
  // A damaged RC must never fall back to the installed profile.
  const manifest = new URL("../package.json", marker);
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === "revdoc-rc" && id !== "rc-2.1.0")
    throw new Error("Missing or incorrect revdoc RC marker.");
  if (id === undefined) return;
  if (id === "rc-2.1.0") {
    if (env.REVDOC_RC_CASE !== undefined) isolateCaseGit(env);
    env.REVIEW_HOME = rcProfile(env);
    env.REVIEW_RUNTIME = "private";
    return "rc";
  }
  env.REVIEW_RUNTIME = "private";
  if (id === "private") return;
  if (!/^hc-[0-9a-f]{12}$/.test(id)) throw new Error("Unrecognised revdoc preview. Check the installed package.");
  if (!env.REVIEW_HOME) env.REVIEW_HOME = reviewHome(env) + "-" + id;
}

const markerFile = (home: string): string => join(home, "runtime-mode");

/** What the marker reads in a home that no server has. An app older than the host split takes a home that reads this and no other. */
const FREE = "private";
/** What it reads while the server with this process ID has the home, and after one that didn't close cleanly. */
const served = (pid: number): string => `private-host ${pid}`;
const SERVED = /^private-host [0-9]+$/;

/**
 * Unmarked databases and live servers predate private profiles. Never claim one on startup.
 *
 * A home that a server has is as much this runtime's as one that is free, so a client reads either as its own. Whether
 * a server runs there is the lock's question and not the marker's.
 */
export function checkReviewHome(home: string, initialise = false): void {
  const marker = markerFile(home);
  const profile = FREE;
  if (!existsSync(marker) && !existsSync(dbFile(home)) && !existsSync(apiFile(home))) {
    if (!initialise) return;
    mkdirSync(home, { recursive: true });
    // Two processes can start on a new home at the same moment. The marker is renamed into place whole, so neither
    // can read it between its creation and its first write and take the home for another runtime's.
    const temp = `${marker}.${process.pid}.tmp`;
    writeFileSync(temp, profile);
    try {
      renameSync(temp, marker);
    } catch (error) {
      rmSync(temp, { force: true });
      // Windows can refuse to replace a marker the other process is reading. Its marker says the same.
      if (!existsSync(marker)) throw error;
    }
  }
  const stored = existsSync(marker) ? readFileSync(marker, "utf8") : "external";
  if (stored !== profile && !SERVED.test(stored)) throw new Error("This revdoc home belongs to a different runtime. Use a separate REVIEW_HOME.");
}

const RENAME_TRIES = 20;
const RENAME_RETRY_MS = 50;

/**
 * Puts the marker in place whole and on disk. It is written twice in every run of a server, and one that a power cut
 * left empty would be refused by every build. The marker that is there is never removed first, since a home with a
 * database and no marker is refused too.
 *
 * Only the holder of the home's lock writes it, so one name for the temp file is enough, and what a cut-off write left
 * under that name is written over.
 */
async function writeMarker(home: string, text: string): Promise<void> {
  const marker = markerFile(home);
  const temp = `${marker}.tmp`;
  const fd = openSync(temp, "w");
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let tried = 1; ; tried += 1) {
    try {
      renameSync(temp, marker);
      return;
    } catch (error) {
      // Windows refuses to replace a file that another process has open, and every command of the CLI reads this one.
      // A reader is done with it in a moment, so the rename is tried again for about a second.
      const refused = ["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "");
      if (!refused || tried === RENAME_TRIES) throw error;
    }
    await new Promise((done) => setTimeout(done, RENAME_RETRY_MS));
  }
}

/**
 * Marks the home as served by this process, which keeps an app older than the host split out of it: such an app takes
 * no lock and asks no server, and the marker is the one thing it reads before it opens the database. Call it with the
 * home's lock held, and call what it returns with the lock still held, once everything else has closed.
 *
 * What it returns frees the home for such an app again. It never throws, because a marker that stays is harmless: every
 * build that knows the host accepts it, and the next server to close cleanly frees the home.
 */
export async function markHomeServed(home: string): Promise<() => Promise<void>> {
  const mine = served(process.pid);
  await writeMarker(home, mine);
  return async () => {
    try {
      // The home can be deleted or moved away while it is served, and another server can then have a new one at the
      // same path. Its marker isn't this server's to change, and a home that is gone isn't made again: neither the
      // read nor the write makes a folder.
      if (readFileSync(markerFile(home), "utf8") !== mine) return;
      await writeMarker(home, FREE);
    } catch {
      // Left as it is, which reads as a server that didn't close cleanly.
    }
  };
}

/** Where screenshots and diagrams are kept, one file per image, named by its hash. */
export const blobsDir = (home: string): string => join(home, "blobs");

export const dbFile = (home: string): string => join(home, "review.db");

/** Where the service's log lines are kept. A launch by the `review` CLI points the app's stderr at it too. */
export const logFile = (home: string): string => join(home, "server.log");

/** The host's own signing key, which paired phones check its answers against. */
export const deviceKeyFile = (home: string): string => join(home, "device-host.key");

/** Null when the file is missing or isn't one the server wrote. */
export function readApi(home: string): ApiInfo | null {
  try {
    const parsed = apiShape.safeParse(JSON.parse(readFileSync(apiFile(home), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Temp file then rename, so a reader never sees half a file. The file holds the agent token, so only its owner may
 * read it, and that holds for the temp file from its first byte. Windows ignores the mode, and a home there is the
 * user's own already.
 */
export function writeApi(home: string, info: ApiInfo): void {
  const file = apiFile(home);
  const temp = `${file}.${process.pid}.tmp`;
  // A mode is given to a new file only. One left by a process that died with this pid would keep the mode it had.
  rmSync(temp, { force: true });
  writeFileSync(temp, JSON.stringify(info, null, 2), { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}

export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("package.json", packageRoot()), "utf8")) as { version?: unknown };
  return String(pkg.version ?? "0.0.0");
}

/** The build these files came from, which `scripts/build.mjs` writes on every build. A copy with none, such as a test run from source, answers `dev`. */
export function buildId(): string {
  try {
    return readFileSync(new URL("dist/build-id", packageRoot()), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

/** The `review` command's launcher in this install, which a thread's first message names for an agent without it on PATH. */
export const cliPath = (): string => fileURLToPath(new URL("bin/review.mjs", packageRoot()));
