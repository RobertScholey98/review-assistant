import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reviewHome } from "../src/server/appData";
import { desktopLaunch, hostLaunch, type LaunchFrom } from "../src/server/hostClient";
import { disposeTemps, tempDir } from "./helpers";

/**
 * The commands that run the host and open the window. Both functions only say what to run, so nothing here starts a
 * process, and every root and home is a temp folder that nothing reads but the test.
 */

afterEach(disposeTemps);

const FLAGS = "--disable-warning=ExperimentalWarning";
/** Stand-ins for the programs a launch names. Neither is ever run. */
const NODE = join("somewhere", "bin", "node");
const ELECTRON = join("somewhere", "Electron");

const entryOf = (root: string): string => join(root, "dist", "server", "host.js");

function build(root: string): void {
  mkdirSync(dirname(entryOf(root)), { recursive: true });
  writeFileSync(entryOf(root), "");
}

/** A checkout after a build: the host's entry is there, and nothing an installer lays out. */
function checkout(): string {
  const root = tempDir("review-root-");
  build(root);
  return root;
}

/** A folder laid out as this platform's installer lays the app out, with its executable there or missing. */
function installedApp(withExecutable = true): { readonly root: string; readonly executable: string } {
  const top = tempDir("review-installed-");
  const mac = process.platform === "darwin";
  const root = mac ? join(top, "revdoc.app", "Contents", "Resources", "app") : join(top, "resources", "app");
  const executable = mac ? join(top, "revdoc.app", "Contents", "MacOS", "revdoc") : join(top, "revdoc.exe");
  build(root);
  if (withExecutable) {
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, "", { mode: 0o755 });
  }
  return { root, executable };
}
/** Linux has no installed layout. */
const noInstaller = process.platform !== "darwin" && process.platform !== "win32";

const fromNode = (root: string): Partial<LaunchFrom> => ({ root, execPath: NODE, electron: false });
const fromElectron = (root: string): Partial<LaunchFrom> => ({ root, execPath: ELECTRON, electron: true });

/** A home and an environment that already leads to it. */
function homeAndEnv(extra: NodeJS.ProcessEnv = {}): { readonly home: string; readonly env: NodeJS.ProcessEnv } {
  const home = tempDir("review-home-");
  return { home, env: { PATH: "kept", REVIEW_HOME: home, ...extra } };
}

describe("the command that runs the host", () => {
  it("runs the built host with Node in a checkout", () => {
    const root = checkout();
    const { home, env } = homeAndEnv();

    const launch = hostLaunch(home, env, fromNode(root));
    expect({ command: launch.command, args: launch.args }).toEqual({ command: NODE, args: [FLAGS, entryOf(root)] });
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("drops an inherited ELECTRON_RUN_AS_NODE when Node runs the host", () => {
    const root = checkout();
    const { home, env } = homeAndEnv({ ELECTRON_RUN_AS_NODE: "1" });

    expect(hostLaunch(home, env, fromNode(root)).env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("runs the host with Electron as Node when Electron is the caller", () => {
    const root = checkout();
    const { home, env } = homeAndEnv();

    const launch = hostLaunch(home, env, fromElectron(root));
    expect({ command: launch.command, args: launch.args }).toEqual({ command: ELECTRON, args: [FLAGS, entryOf(root)] });
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it.skipIf(noInstaller)("runs the host with the installed app's executable as Node, whatever runs the caller", () => {
    const { root, executable } = installedApp();
    const { home, env } = homeAndEnv();

    for (const from of [fromNode(root), fromElectron(root)]) {
      const launch = hostLaunch(home, env, from);
      expect({ command: launch.command, args: launch.args }).toEqual({ command: executable, args: [FLAGS, entryOf(root)] });
      expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
    }
  });

  it.skipIf(noInstaller)("runs the host as a checkout does when the installed layout holds no executable", () => {
    const { root } = installedApp(false);
    const { home, env } = homeAndEnv();

    const launch = hostLaunch(home, env, fromNode(root));
    expect(launch.command).toBe(NODE);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  // The three the desktop names: where the host finds programs, whose user it runs as, and how long it idles before it exits.
  const CALLERS_OWN = { PATH: [join("first", "bin"), join("second", "bin")].join(delimiter), HOME: join("somewhere", "home"), REVIEW_HOST_IDLE_MS: "45000" };
  const callersOwn = (launch: { readonly env: NodeJS.ProcessEnv }): unknown => ({ PATH: launch.env.PATH, HOME: launch.env.HOME, REVIEW_HOST_IDLE_MS: launch.env.REVIEW_HOST_IDLE_MS });

  it("hands the host the caller's PATH, HOME and REVIEW_HOST_IDLE_MS unchanged, and all else it was given, when Node runs it in a checkout", () => {
    const root = checkout();
    const { home, env } = homeAndEnv(CALLERS_OWN);

    const launch = hostLaunch(home, env, fromNode(root));
    expect(callersOwn(launch)).toEqual(CALLERS_OWN);
    expect(launch.env).toEqual(env);
  });

  it("hands the host the caller's PATH, HOME and REVIEW_HOST_IDLE_MS unchanged, and adds only what makes Electron run as Node, when Electron is the caller", () => {
    const root = checkout();
    const { home, env } = homeAndEnv(CALLERS_OWN);

    const launch = hostLaunch(home, env, fromElectron(root));
    expect(callersOwn(launch)).toEqual(CALLERS_OWN);
    expect(launch.env).toEqual({ ...env, ELECTRON_RUN_AS_NODE: "1" });
  });

  it.skipIf(noInstaller)("hands the host the caller's PATH, HOME and REVIEW_HOST_IDLE_MS unchanged from the installed app, whatever runs the caller", () => {
    const { root } = installedApp();
    const { home, env } = homeAndEnv(CALLERS_OWN);

    for (const from of [fromNode(root), fromElectron(root)]) {
      const launch = hostLaunch(home, env, from);
      expect(callersOwn(launch)).toEqual(CALLERS_OWN);
      expect(launch.env).toEqual({ ...env, ELECTRON_RUN_AS_NODE: "1" });
    }
  });

  it("throws an error that says to build when the host's entry is missing", () => {
    const root = tempDir("review-root-");
    const { home, env } = homeAndEnv();

    expect(() => hostLaunch(home, env, fromNode(root))).toThrow(new Error(`${entryOf(root)} is missing; run npm run build`));
  });
});

describe("the command that opens the desktop window", () => {
  it.skipIf(noInstaller)("opens the installed app's executable with no arguments", () => {
    const { root, executable } = installedApp();
    const { home, env } = homeAndEnv();

    for (const from of [fromNode(root), fromElectron(root)]) {
      const launch = desktopLaunch(home, env, from);
      expect({ command: launch.command, args: launch.args }).toEqual({ command: executable, args: [] });
    }
  });

  it("opens Electron on the checkout when Electron is the caller", () => {
    const root = checkout();
    const { home, env } = homeAndEnv();

    const launch = desktopLaunch(home, env, fromElectron(root));
    expect({ command: launch.command, args: launch.args }).toEqual({ command: ELECTRON, args: [root] });
  });

  it("opens the electron package beside the checkout's package.json when Node is the caller", () => {
    const root = checkout();
    const { home, env } = homeAndEnv();
    // The electron package's main module exports the path of its binary.
    const binary = join(root, "node_modules", "electron", "dist", "electron");
    mkdirSync(join(root, "node_modules", "electron"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "checkout" }));
    writeFileSync(join(root, "node_modules", "electron", "package.json"), JSON.stringify({ name: "electron", main: "index.js" }));
    writeFileSync(join(root, "node_modules", "electron", "index.js"), `module.exports = ${JSON.stringify(binary)};\n`);

    const launch = desktopLaunch(home, env, fromNode(root));
    expect({ command: launch.command, args: launch.args }).toEqual({ command: binary, args: [root] });
  });

  it("drops an inherited ELECTRON_RUN_AS_NODE, which would make the window start as plain Node", () => {
    const root = checkout();
    const { home, env } = homeAndEnv({ ELECTRON_RUN_AS_NODE: "1" });

    expect(desktopLaunch(home, env, fromElectron(root)).env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});

// The rules both commands share. Electron is the caller, so the desktop's command needs no electron package in the temp root.
describe.each([
  ["the host", hostLaunch],
  ["the desktop window", desktopLaunch],
] as const)("the environment of %s", (_what, launchOf) => {
  it("drops the thread of the caller, which the launched process outlives", () => {
    const root = checkout();
    const { home, env } = homeAndEnv({ T3CODE_THREAD_ID: "0c9b7a52-1111-4222-8333-444455556666" });

    expect(launchOf(home, env, fromElectron(root)).env.T3CODE_THREAD_ID).toBeUndefined();
  });

  it("keeps the rest of the caller's environment, and leaves the caller's own as it was", () => {
    const root = checkout();
    const { home, env } = homeAndEnv({ ELECTRON_RUN_AS_NODE: "1", T3CODE_THREAD_ID: "0c9b7a52-1111-4222-8333-444455556666", REVIEW_APP: "headless" });
    const before = { ...env };

    const launch = launchOf(home, env, fromElectron(root));
    expect(launch.env).toMatchObject({ PATH: "kept", REVIEW_APP: "headless" });
    expect(env).toEqual(before);
  });

  it("leaves a REVIEW_HOME that already leads to the home as it is", () => {
    const root = checkout();
    const { home, env } = homeAndEnv();

    expect(launchOf(home, env, fromElectron(root)).env.REVIEW_HOME).toBe(home);
    // The same folder spelled another way still leads there, so it is not rewritten.
    expect(launchOf(home, { ...env, REVIEW_HOME: home + sep }, fromElectron(root)).env.REVIEW_HOME).toBe(home + sep);
  });

  it("adds no REVIEW_HOME when the environment has none and the home is the platform's default", () => {
    const root = checkout();
    // A user folder of the test's own, so the default home worked out from it is not the real one.
    const user = tempDir("review-user-");
    const env: NodeJS.ProcessEnv = { PATH: "kept", HOME: user, APPDATA: join(user, "AppData", "Roaming"), XDG_CONFIG_HOME: join(user, ".config") };

    expect(launchOf(reviewHome(env), env, fromElectron(root)).env.REVIEW_HOME).toBeUndefined();
  });

  it("names the home in REVIEW_HOME when the environment has none and the home is not the default", () => {
    const root = checkout();
    const user = tempDir("review-user-");
    const home = tempDir("review-home-");
    const env: NodeJS.ProcessEnv = { PATH: "kept", HOME: user, APPDATA: join(user, "AppData", "Roaming"), XDG_CONFIG_HOME: join(user, ".config") };

    expect(launchOf(home, env, fromElectron(root)).env.REVIEW_HOME).toBe(home);
  });

  it("names the home in REVIEW_HOME when the environment's own leads to another", () => {
    const root = checkout();
    const { home, env } = homeAndEnv();
    const other = tempDir("review-home-");

    expect(launchOf(home, { ...env, REVIEW_HOME: other }, fromElectron(root)).env.REVIEW_HOME).toBe(home);
  });
});
