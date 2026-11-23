import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import type { Result } from "../core/types";

/** Opens a folder in an editor window, and files in that window. */
export type OpenEditor = (folder: string, files: readonly string[]) => Promise<Result<null>>;

const NOT_FOUND = "VS Code wasn't found. Install it, or put its `code` command on your PATH.";

/**
 * VS Code's own program, run with no shell between, so no path is ever read as a command. On Windows that is Code.exe,
 * found beside the `code.cmd` on the PATH or where its installers put it, since a .cmd file needs cmd.exe to run. On
 * macOS it is the `code` script inside the app, because an app started from the Dock has no shell's PATH. Elsewhere it
 * is `code` on the PATH. Null when none is there.
 */
export function vsCode(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (path: string) => boolean, home = homedir()): string | null {
  const path = platform === "win32" ? win32 : posix;
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter((d) => d !== "");
  const candidates =
    platform === "win32"
      ? [
          ...dirs.filter((d) => exists(path.join(d, "code.cmd"))).map((d) => path.join(d, "..", "Code.exe")),
          ...(env.LOCALAPPDATA === undefined ? [] : [path.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe")]),
          ...(env.ProgramFiles === undefined ? [] : [path.join(env.ProgramFiles, "Microsoft VS Code", "Code.exe")]),
        ]
      : platform === "darwin"
        ? [
            ...["/Applications", path.join(home, "Applications")].map((d) => path.join(d, "Visual Studio Code.app", "Contents", "Resources", "app", "bin", "code")),
            ...dirs.map((d) => path.join(d, "code")),
          ]
        : dirs.map((d) => path.join(d, "code"));
  return candidates.find(exists) ?? null;
}

/** VS Code opens the folder, or comes to the window that has it, and opens the files there. */
export const openInVsCode: OpenEditor = (folder, files) => {
  const program = vsCode(process.platform, process.env, existsSync);
  if (program === null) return Promise.resolve({ ok: false, error: { code: "unavailable", message: NOT_FOUND } });
  // Inherited, this would make Code.exe run as plain node.
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  return new Promise((done) => {
    const child = spawn(program, [folder, ...files], { detached: true, stdio: "ignore", env });
    child.once("spawn", () => {
      child.unref();
      done({ ok: true, data: null });
    });
    child.once("error", (e) => done({ ok: false, error: { code: "unavailable", message: `VS Code didn't start: ${e.message}` } }));
  });
};
