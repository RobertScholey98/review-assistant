/**
 * Finds and runs the provider's own command line tool, which holds the sign-in. The code under review never chooses what
 * runs: no copy a repository holds, and none a link through a repository leads to.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, parse } from "node:path";
import { inside } from "./repository";
import type { RunHostTool } from "./types";

const TOOL_TIMEOUT_MS = 45_000;
/** Links followed before a path is taken to go round in circles, which is more than any system follows. */
const LINKS_MAX = 64;
const SEPARATOR = process.platform === "win32" ? /[\\/]/ : "/";

/** The folders launchd gives an app opened from Finder or the Dock. A PATH that names any other was set by someone. */
const LAUNCHD_PATH = new Set(["/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
const isLaunchdPath = (path: string): boolean => path.split(delimiter).every((folder) => LAUNCHD_PATH.has(folder));

/**
 * Where a Mac's installers put `gh` and `az`: Homebrew on either processor, the vendors' own packages, and a user's
 * `pipx`. An app elsewhere starts with the PATH its user set up, so there is nothing to fall back to.
 */
export const installFolders = (platform: NodeJS.Platform, home: string): readonly string[] =>
  platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin")] : [];

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/**
 * Every place a path depends on: each link it goes through, by the real folder that holds the link, and where it ends.
 * The end alone isn't enough, since whoever can write a link on the way chooses the end.
 */
function placesOf(path: string): string[] {
  const { root } = parse(path);
  const links: string[] = [];
  const left = path.slice(root.length).split(SEPARATOR);
  let at = root;
  while (left.length > 0 && links.length < LINKS_MAX) {
    const name = left.shift()!;
    if (name === "" || name === ".") continue;
    // `at` has no link left in it, so its parent is the folder the system would go to as well.
    if (name === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, name);
    let target: string | null;
    try {
      target = lstatSync(next).isSymbolicLink() ? readlinkSync(next) : null;
    } catch {
      return [...links, join(real(at), name, ...left)];
    }
    if (target === null) {
      at = next;
      continue;
    }
    links.push(join(real(at), name));
    const from = parse(target).root;
    if (from !== "") at = from;
    left.unshift(...target.slice(from.length).split(SEPARATOR));
  }
  return [...links, real(join(at, ...left))];
}

function runnable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
/** Whether any account on the machine could have put something else there. Asked only of a folder the app chose itself. */
function openToAll(path: string): boolean {
  try {
    return (statSync(path).mode & 0o002) !== 0;
  } catch {
    return true;
  }
}

/**
 * Runs `gh` or `az` from where the user installed it: the first one on the PATH, or, when the PATH is only the one an
 * app gets from Finder, the first in `installs`. A PATH someone set is taken at its word, so a tool it lacks is missing.
 * A copy inside a repository is never run, nor is one a relative PATH entry would find, and the same folders are hidden
 * from whatever the tool starts itself. It runs in the home folder, so no file of the repository's configures it. An
 * Azure CLI on Windows is a script, which needs a shell, so it reads as missing there.
 */
export function hostToolRunner(repositories: readonly string[], installs: readonly string[] = installFolders(process.platform, homedir())): RunHostTool {
  const avoid = repositories.map(real);
  const trusted = (path: string): boolean => isAbsolute(path) && ![real(path), ...placesOf(path)].some((place) => avoid.some((root) => inside(root, place)));
  return (tool, args) =>
    new Promise((done) => {
      const name = process.platform === "win32" ? `${tool}.exe` : tool;
      const holds = (folder: string): boolean => trusted(join(folder, name)) && runnable(join(folder, name));
      const path = process.env.PATH ?? "";
      const folders = path.split(delimiter).filter((folder) => folder !== "" && trusted(folder));
      let folder = folders.find(holds);
      if (folder === undefined && isLaunchdPath(path)) {
        folder = installs.find((each) => trusted(each) && holds(each) && !openToAll(each) && !openToAll(join(each, name)));
        // A tool that is a script looks for its interpreter beside itself. Last, so it stands in for nothing of the system's.
        if (folder !== undefined) folders.push(folder);
      }
      if (folder === undefined) return done({ kind: "missing" });
      // GH_REPO, GH_HOST and GH_DEBUG would change what is asked, where, or what is printed.
      const { GH_REPO: _repo, GH_HOST: _host, GH_DEBUG: _debug, ...inherited } = process.env;
      const env = {
        ...inherited,
        PATH: folders.join(delimiter),
        NO_COLOR: "1",
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
        AZURE_CORE_COLLECT_TELEMETRY: "no",
        AZURE_CORE_NO_COLOR: "yes",
        AZURE_EXTENSION_USE_DYNAMIC_INSTALL: "no",
      };
      const child = execFile(join(folder, name), [...args], { cwd: homedir(), env, timeout: TOOL_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
        if (error === null) return done({ kind: "ran", code: 0, stdout });
        if (error.killed === true) return done({ kind: "timeout" });
        done(error.code === "ENOENT" ? { kind: "missing" } : { kind: "ran", code: typeof error.code === "number" ? error.code : null, stdout: "" });
      });
      child.stdin?.end();
    });
}
