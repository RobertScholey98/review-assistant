import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reviewHome } from "../src/server/appData";
import { desktopLaunch, hostLaunch, type LaunchFrom } from "../src/server/hostClient";
import { disposeTemps, tempDir } from "./helpers";

/**
 * The commands that run the host and open the window. Both functions only say what to run, so nothing here starts a
 * host or opens the app, and every root and home is a temp folder that nothing reads but the test. The one program
 * run is git, which is only asked for a list of names.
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

/** A checkout that also holds a stand-in for the electron package, which Node as the caller opens the window with. */
function checkoutWithElectron(): string {
  const root = checkout();
  // The electron package's main module exports the path of its binary.
  mkdirSync(join(root, "node_modules", "electron"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "checkout" }));
  writeFileSync(join(root, "node_modules", "electron", "package.json"), JSON.stringify({ name: "electron", main: "index.js" }));
  writeFileSync(join(root, "node_modules", "electron", "index.js"), `module.exports = ${JSON.stringify(join(root, "node_modules", "electron", "dist", "electron"))};\n`);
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

/**
 * The variables that pin git to one repository. A host is started once and serves every caller after the first, so
 * one that kept any of these would have git resolve the first caller's repository whatever project a later one names.
 */
const PINS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_INTERNAL_SUPER_PREFIX",
];

/**
 * What git reads that is the user's own and holds for any repository: configuration, identity, and how a provider is
 * reached. isolateCaseGit sets several of these on purpose, one of them to an empty value, and the host must get them.
 */
const USERS_OWN = {
  GIT_CONFIG: join("somewhere", "gitconfig"),
  GIT_CONFIG_PARAMETERS: "'user.name=Someone Else'",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.hooksPath",
  GIT_CONFIG_VALUE_0: join("somewhere", "hooks"),
  GIT_CONFIG_GLOBAL: join("somewhere", "global.gitconfig"),
  GIT_CONFIG_SYSTEM: join("somewhere", "system.gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "A U Thor",
  GIT_AUTHOR_EMAIL: "author@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-02T03:04:05+00:00",
  GIT_COMMITTER_NAME: "C O Mitter",
  GIT_COMMITTER_EMAIL: "committer@example.invalid",
  GIT_COMMITTER_DATE: "2026-01-02T03:04:06+00:00",
  GIT_SSH: join("somewhere", "bin", "ssh"),
  GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
  GIT_ASKPASS: join("somewhere", "bin", "askpass"),
  GIT_TERMINAL_PROMPT: "0",
  GIT_EXEC_PATH: join("somewhere", "libexec", "git-core"),
  GIT_TEMPLATE_DIR: "",
  GIT_NO_LAZY_FETCH: "1",
};

const THREAD = "0c9b7a52-1111-4222-8333-444455556666";

/** An environment that sets every one of `names`, each to a value of its own. */
const setting = (names: readonly string[]): NodeJS.ProcessEnv => Object.fromEntries(names.map((name) => [name, `set as ${name}`]));

/** GIT_WORK_TREE as Git_Work_Tree. */
const capitalised = (name: string): string => name.replace(/[A-Z]+/g, (word) => word[0] + word.slice(1).toLowerCase());

/**
 * The names a launch hands on that are one of `names` in any case, each as the launch spells it. A name set to
 * undefined is not counted, because a process is never given it.
 */
function survivors(launch: { readonly env: NodeJS.ProcessEnv }, names: readonly string[]): string[] {
  const looked = new Set(names.map((name) => name.toUpperCase()));
  return Object.keys(launch.env).filter((name) => launch.env[name] !== undefined && looked.has(name.toUpperCase()));
}

/**
 * The names git itself counts as local to one repository, less the three that carry the user's configuration. Null
 * where git is not on the machine or cannot run, as on a Mac whose Xcode licence has not been accepted.
 */
function gitsOwnPins(): readonly string[] | null {
  try {
    const printed = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const kept = ["GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"];
    return printed.split(/\s+/).filter((name) => name !== "" && !kept.includes(name));
  } catch {
    return null;
  }
}
const GITS_OWN_PINS = gitsOwnPins();

/** Who can make a launch. The environment is built differently for each, so every rule below is run for all three. */
const CALLERS: readonly (readonly [who: string, from: () => Partial<LaunchFrom>, absent: boolean])[] = [
  ["Node runs the caller in a checkout", () => fromNode(checkoutWithElectron()), false],
  ["Electron is the caller in a checkout", () => fromElectron(checkout()), false],
  ["the caller is the installed app", () => fromElectron(installedApp().root), noInstaller],
];

// What a launch takes from its caller and what it leaves behind. A CLI that a git hook starts is handed the hook's
// repository in its environment, and the host it starts then serves every later caller. The window outlives its
// caller in the same way.
describe.each([
  ["the host", hostLaunch],
  ["the desktop window", desktopLaunch],
] as const)("what %s inherits from its caller", (_what, launchOf) => {
  describe.each(CALLERS)("when %s", (_who, from, absent) => {
    const rule = it.skipIf(absent);

    rule("drops every variable that pins git to one repository", () => {
      const { home, env } = homeAndEnv(setting(PINS));

      // The list of survivors is what a failure prints, so it names the variables that leaked.
      expect(survivors(launchOf(home, env, from()), PINS)).toEqual([]);
    });

    rule("hands on the user's git configuration, identity and provider settings with the values they were given", () => {
      const { home, env } = homeAndEnv(USERS_OWN);

      expect(launchOf(home, env, from()).env).toMatchObject(USERS_OWN);
    });

    rule("hands on only the author and where git's programs are from the environment a pre-commit hook runs in", () => {
      // GIT_PREFIX is empty when the commit is made from the top of the work tree, and it is dropped all the same.
      const repository = { GIT_DIR: ".git", GIT_INDEX_FILE: join(".git", "index"), GIT_PREFIX: "" };
      const usersOwn = {
        GIT_EXEC_PATH: join("somewhere", "libexec", "git-core"),
        GIT_AUTHOR_NAME: "A U Thor",
        GIT_AUTHOR_EMAIL: "author@example.invalid",
        GIT_AUTHOR_DATE: "@1767323045 +0000",
      };
      const { home, env } = homeAndEnv({ ...repository, ...usersOwn });

      const launch = launchOf(home, env, from());
      const ofGit = Object.fromEntries(Object.entries(launch.env).filter(([name, value]) => value !== undefined && name.toUpperCase().startsWith("GIT_")));
      expect(ofGit).toEqual(usersOwn);
    });

    // Windows reads a name in any case as the same variable, and a copied environment object does not.
    rule("drops a repository variable named in another case", () => {
      const lower = PINS.map((name) => name.toLowerCase());
      const mixed = PINS.map(capitalised);
      const at = from();

      for (const names of [lower, mixed]) {
        const { home, env } = homeAndEnv(setting(names));
        expect(survivors(launchOf(home, env, at), PINS)).toEqual([]);
      }
    });

    rule("drops a caller's thread named in another case", () => {
      const at = from();

      for (const name of ["t3code_thread_id", "T3Code_Thread_Id"]) {
        const { home, env } = homeAndEnv({ [name]: THREAD });
        expect(survivors(launchOf(home, env, at), ["T3CODE_THREAD_ID"])).toEqual([]);
      }
    });

    rule("drops an ELECTRON_RUN_AS_NODE named in another case", () => {
      const { home, env } = homeAndEnv();
      const at = from();

      // A host that runs on Electron is given an ELECTRON_RUN_AS_NODE of the launch's own, which is meant to be there.
      // So the whole environment is held against the one a caller that never set the name gets.
      for (const name of ["electron_run_as_node", "Electron_Run_As_Node"]) expect(launchOf(home, { ...env, [name]: "1" }, at).env).toEqual(launchOf(home, env, at).env);
    });

    rule("leaves the caller's own environment holding everything it held", () => {
      const { home, env } = homeAndEnv({
        ...setting(PINS),
        ...setting(PINS.map((name) => name.toLowerCase())),
        ...USERS_OWN,
        ELECTRON_RUN_AS_NODE: "1",
        electron_run_as_node: "1",
        T3CODE_THREAD_ID: THREAD,
        T3Code_Thread_Id: THREAD,
      });
      const before = { ...env };

      launchOf(home, env, from());
      // Strict, so that a name left in place with its value taken away counts as a change.
      expect(env).toStrictEqual(before);
    });

    // A newer git may one day count another variable as local to a repository. This is the test that goes red then,
    // which says the list of what a launch drops has a name to gain.
    it.skipIf(absent || GITS_OWN_PINS === null)("drops every variable that git itself counts as local to one repository", () => {
      const names = GITS_OWN_PINS ?? [];
      // Guards against reading something else git printed as an empty list, which nothing could fail.
      expect(names).toContain("GIT_DIR");
      const { home, env } = homeAndEnv(setting(names));

      expect(survivors(launchOf(home, env, from()), names)).toEqual([]);
    });
  });
});
