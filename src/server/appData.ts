import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

/** Unmarked databases and live servers predate private profiles. Never claim one on startup. */
export function checkReviewHome(home: string, initialise = false): void {
  const marker = join(home, "runtime-mode");
  const profile = "private";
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
  if (stored !== profile) throw new Error("This revdoc home belongs to a different runtime. Use a separate REVIEW_HOME.");
}

/** Where screenshots and diagrams are kept, one file per image, named by its hash. */
export const blobsDir = (home: string): string => join(home, "blobs");

export const dbFile = (home: string): string => join(home, "review.db");

/** Where the service's log lines are kept. A launch by the `review` CLI points the app's stderr at it too. */
export const logFile = (home: string): string => join(home, "server.log");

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
