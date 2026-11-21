import { readFileSync, renameSync, writeFileSync } from "node:fs";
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

const FOLDER = "review-assistant";

/** REVIEW_HOME, else the per-user app data folder Electron itself would pick on this platform. */
export function reviewHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.REVIEW_HOME) return env.REVIEW_HOME;
  if (platform === "win32") return win32.join(env.APPDATA ?? win32.join(homedir(), "AppData", "Roaming"), FOLDER);
  const home = env.HOME ?? homedir();
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", FOLDER);
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), FOLDER);
}

export const apiFile = (home: string): string => join(home, "api.json");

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
