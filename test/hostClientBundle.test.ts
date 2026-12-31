import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type BuildOptions, type Message } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The host client inside a bundle built the way the desktop's main process is built. That process runs from one
 * CommonJS file, where `import.meta` is empty, so the build stands a shim in for `import.meta.url`. `packageRoot()`
 * reads the shim to find the folder that holds package.json, and the host client finds the host's entry from there.
 * src/electron/main.ts need not import the host client for this to hold: a small entry that does is bundled here.
 */

/** Node runs a script from its real path, so the root the bundle finds is the real one even when the checkout is reached through a link. */
const REPO = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

/**
 * The options `electronMain` in scripts/build.mjs gives esbuild. They mirror `electronMain` and must change with it,
 * because this test speaks for dist/electron/main.cjs only while the two match. That script exports no options to
 * import, so they are copied.
 */
const ELECTRON_MAIN: BuildOptions = {
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  packages: "external",
  external: ["./speech.mjs", "../server/advisory.mjs"],
};

/** The shim, also `electronMain`'s: every `import.meta.url` becomes a constant that the banner sets from the bundle's own path. */
const SHIM: BuildOptions = {
  define: { "import.meta.url": "__import_meta_url" },
  banner: { js: 'const __import_meta_url = require("node:url").pathToFileURL(__filename).href;' },
};

/**
 * What the bundle runs. It reports the host's launch as found from the bundle itself, what connecting to an empty home
 * answers, and the launch for an Electron executable. `start: false` and `electron: true` keep it from starting a
 * host and from loading the electron package.
 */
const ENTRY = `
import { connectHost, hostLaunch } from "./src/server/hostClient";

const [home = "", builtRoot = "", execPath = ""] = process.argv.slice(2);

function ownHost() {
  try {
    return { entry: hostLaunch(home, process.env).args[1] };
  } catch (e) {
    return { threw: e instanceof Error ? e.message : String(e) };
  }
}

async function report() {
  const own = ownHost();
  const connect = await connectHost({ home, env: process.env, start: false });
  const launch = hostLaunch(home, process.env, { root: builtRoot, electron: true, execPath });
  return { own, connect, electron: { command: launch.command, entry: launch.args[1], runAsNode: launch.env.ELECTRON_RUN_AS_NODE } };
}

report().then((out) => process.stdout.write(JSON.stringify(out) + "\\n"));
`;

type Report = {
  /** The host's entry when the host is built, and what `hostLaunch` threw when it is not. */
  readonly own: { readonly entry?: string; readonly threw?: string };
  readonly connect: unknown;
  readonly electron: { readonly command: string; readonly entry: string; readonly runAsNode?: string };
};

type Bundle = { readonly file: string; readonly text: string; readonly warnings: readonly Message[] };

/**
 * The bundle is written inside the repository, as dist/electron/main.cjs is, so that the walk up from it meets the
 * real package.json and the packages left outside the bundle load from node_modules. dist/ itself is packaged into the app.
 */
const SCRATCH = join(REPO, ".scratch");
const OUT = join(SCRATCH, `host-client-bundle-${randomBytes(6).toString("hex")}`);
const scratchWasThere = existsSync(SCRATCH);

const temps: string[] = [];
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Windows holds a file for a moment after the process that used it has gone, so removal retries. */
function removeQuietly(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // A file Windows still holds is left for the OS to clear.
  }
}

async function bundle(name: string, options: BuildOptions): Promise<Bundle> {
  const file = join(OUT, name);
  // Silent, because the warnings are read from the result. An error rejects with its text.
  const { warnings } = await build({ ...options, stdin: { contents: ENTRY, resolveDir: REPO, sourcefile: "host-client-entry.ts", loader: "ts" }, outfile: file, absWorkingDir: REPO, logLevel: "silent" });
  return { file, text: readFileSync(file, "utf8"), warnings };
}

/** Runs a bundle as the desktop's main process would load it, against a home and a built root of the test's own. */
function run(file: string, home: string, builtRoot: string): Report {
  // A thread's id and Electron's run-as-Node flag belong to whoever started this test. A retired REVIEW_RUNTIME left
  // in a developer's shell would be refused before the home is read.
  const { T3CODE_THREAD_ID: _thread, ELECTRON_RUN_AS_NODE: _node, REVIEW_RUNTIME: _runtime, ...env } = process.env;
  const out = spawnSync(process.execPath, [file, home, builtRoot, ELECTRON], { env: { ...env, REVIEW_HOME: home }, cwd: REPO, encoding: "utf8", windowsHide: true, timeout: 20_000 });
  if (out.status !== 0) throw new Error(`the bundle exited with ${out.status ?? out.signal}: ${out.stderr || out.error?.message}`);
  return JSON.parse(out.stdout) as Report;
}

/** A path that stands for Electron's executable. It is only compared, never run. */
const ELECTRON = join(tmpdir(), "host-client-bundle-electron");

const HOST_ENTRY = join(REPO, "dist", "server", "host.js");

let shimmed: Bundle;
let home: string;
let builtRoot: string;
let report: Report;

beforeAll(async () => {
  home = temp("ra-bundle-home-");
  // A root whose host is built, so the launch for Electron can be made whether or not this checkout's host is.
  builtRoot = temp("ra-bundle-root-");
  mkdirSync(join(builtRoot, "dist", "server"), { recursive: true });
  writeFileSync(join(builtRoot, "dist", "server", "host.js"), "");
  shimmed = await bundle("main.cjs", { ...ELECTRON_MAIN, ...SHIM });
  report = run(shimmed.file, home, builtRoot);
});

afterAll(() => {
  removeQuietly(OUT);
  for (const dir of temps.splice(0)) removeQuietly(dir);
  if (scratchWasThere) return;
  try {
    // Only an empty folder goes, so another run's work in it is safe.
    rmdirSync(SCRATCH);
  } catch {}
});

describe("the host client inside a bundle built as the desktop's main process is", () => {
  it("builds without a warning and reads import.meta only through the shim", () => {
    // esbuild warns about each `import.meta` that the define does not cover, and puts an empty object in its place.
    expect(shimmed.warnings.map((w) => `${w.location?.file}:${w.location?.line} ${w.text}`)).toEqual([]);
    // That object is named import_meta. The shim's own name, __import_meta_url, holds the same letters and is no such object.
    expect(shimmed.text).not.toMatch(/(?<![\w$])import_meta\d*(?![\w$])/);
    expect(shimmed.text).not.toContain("import.meta");
    expect(shimmed.text).toContain("__import_meta_url");
  });

  it("finds the host's entry under the real package root, whether or not the host is built", () => {
    // Another team adds the host's build target, so a checkout may hold no host yet. Either answer names the same path.
    expect(report.own).toEqual(report.own.entry === undefined ? { threw: `${HOST_ENTRY} is missing; run npm run build` } : { entry: HOST_ENTRY });
  });

  it("answers that no host is running for an empty home, and leaves the home empty", () => {
    expect(report.connect).toEqual({ code: "not_found", message: "revdoc's host isn't running." });
    expect(readdirSync(home)).toEqual([]);
  });

  it("runs the host on Electron's executable as plain Node when Electron is what runs the bundle", () => {
    expect(report.electron).toEqual({ command: ELECTRON, entry: join(builtRoot, "dist", "server", "host.js"), runAsNode: "1" });
  });

  it("warns and can't find the package root when it is built without the shim", async () => {
    // This pins what the checks above lean on. Were esbuild to stop warning, or to name its empty object otherwise,
    // they would pass over a bundle that can't find the host.
    const bare = await bundle("bare.cjs", ELECTRON_MAIN);
    expect(bare.warnings.map((w) => [w.id, w.location?.file])).toEqual([["empty-import-meta", expect.stringMatching(/packageRoot\.ts$/)]]);
    expect(bare.text).toMatch(/(?<![\w$])import_meta\d*(?![\w$])/);
    const { own, connect } = run(bare.file, home, builtRoot);
    expect(own.entry).toBeUndefined();
    expect(own.threw).not.toContain(HOST_ENTRY);
    // Nothing else in the client reads the root, so the rest still answers.
    expect(connect).toEqual({ code: "not_found", message: "revdoc's host isn't running." });
  });
});
