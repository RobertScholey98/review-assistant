import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { packageRoot } from "../core/packageRoot";

/** What the CLI needs to reach a running server. The UI token is never written to disk. */
export type ApiInfo = {
  readonly port: number;
  readonly agentToken: string;
  readonly pid: number;
  readonly version: string;
  readonly startedAt: string;
};

const apiShape = z.object({
  port: z.number().int().min(1).max(65535),
  agentToken: z.string().min(1),
  pid: z.number().int(),
  version: z.string(),
  startedAt: z.string(),
});

/** REVIEW_HOME, else the per-user app data folder Electron itself would pick on this platform. */
export function reviewHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const folder = env.REVIEW_RUNTIME === "private" ? "review-assistant-v2" : "review-assistant";
  if (env.REVIEW_HOME) return env.REVIEW_HOME;
  if (platform === "win32") return win32.join(env.APPDATA ?? win32.join(homedir(), "AppData", "Roaming"), folder);
  const home = env.HOME ?? homedir();
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", folder);
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), folder);
}

export const apiFile = (home: string): string => join(home, "api.json");

/** A side-by-side build must choose the same isolated profile in its CLI and its window, even when
 * opened from Finder without a shell. Keep the original preview's data where it already lives. */
export function usePrivatePreview(env: NodeJS.ProcessEnv = process.env, marker = new URL("runtime/preview", packageRoot())): void {
  if (!existsSync(marker)) return;
  const id = readFileSync(marker, "utf8").trim();
  env.REVIEW_RUNTIME = "private";
  if (id === "private") return;
  if (!/^hc-[0-9a-f]{12}$/.test(id)) throw new Error("Unrecognised Review Assistant preview. Check the installed package.");
  if (!env.REVIEW_HOME) env.REVIEW_HOME = reviewHome(env) + "-" + id;
  // Let Apple's Git shim use standalone tools on a Mac where Xcode isn't configured.
  // Keep the launchd PATH so gh and az still go through the trusted installer checks.
  if (process.platform === "darwin" && existsSync("/Library/Developer/CommandLineTools/usr/bin/git")) {
    env.DEVELOPER_DIR ??= "/Library/Developer/CommandLineTools";
  }
  env.REVIEW_EFFORT ??= "low";
  env.REVIEW_MODEL ??= env.REVIEW_PROVIDER === "claudeAgent" ? "claude-sonnet-5-5" : "gpt-6.1-terra";
}

/** An explicit REVIEW_HOME must never replay a review's thread ids through the other runtime.
 * Existing unmarked databases belong to the external bridge. Check before connecting as well as before opening SQLite. */
export function checkReviewHome(home: string, mode: string | undefined, initialise = false): void {
  if (mode && mode !== "private" && mode !== "external") throw new Error("REVIEW_RUNTIME must be private or external.");
  const marker = join(home, "runtime-mode");
  const expected = mode || "external";
  if (initialise && !existsSync(marker)) {
    try {
      writeFileSync(marker, existsSync(dbFile(home)) ? "external" : expected, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const stored = existsSync(marker) ? readFileSync(marker, "utf8") : existsSync(dbFile(home)) || existsSync(apiFile(home)) ? "external" : null;
  if (stored !== null && stored !== expected) throw new Error("This Review Assistant home belongs to a different runtime. Use a separate REVIEW_HOME.");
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

/** Temp file then rename, so a reader never sees half a file. */
export function writeApi(home: string, info: ApiInfo): void {
  const file = apiFile(home);
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(info, null, 2));
  renameSync(`${file}.${process.pid}.tmp`, file);
}

export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("package.json", packageRoot()), "utf8")) as { version?: unknown };
  return String(pkg.version ?? "0.0.0");
}

/** The `review` command's launcher in this install, which a thread's first message names for an agent without it on PATH. */
export const cliPath = (): string => fileURLToPath(new URL("bin/review.mjs", packageRoot()));
