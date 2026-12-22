// Local Mac directory build. No installer, update, notarisation or publication.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build, Platform } from "electron-builder";

const root = resolve(import.meta.dirname, "..");
if (process.platform !== "darwin") throw Error("Build this candidate on macOS");
if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== "--check")) throw Error("Expected an optional --check");
if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) throw Error("Remove Git repository overrides");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
git("diff", "--exit-code", "--quiet", "HEAD");
const commit = git("rev-parse", "HEAD");
const output = join(root, "release", "rc-2.1.0-" + commit.slice(0, 12));
const check = process.argv[2] === "--check";
if (!check && existsSync(output)) throw Error("Candidate output already exists. Keep it separate from a new build.");

// Build the archive, never the checkout's dist, untracked prototypes or local
// files beside the packaged skills. Electron Builder can omit transitive
// dependencies under a symlinked app node_modules. Install the locked tree
// into the archive, with scripts disabled and no network access.
const stage = mkdtempSync(join(tmpdir(), "revdoc-rc-"));
try {
  const archive = join(stage, "source.tar");
  git("archive", "--format=tar", "--output", archive, commit);
  execFileSync("/usr/bin/tar", ["-xf", archive, "-C", stage]);
  rmSync(archive);
  execFileSync("npm", ["ci", "--offline", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: stage,
    stdio: "inherit",
    env: { ...process.env, NPM_CONFIG_USERCONFIG: "/dev/null" },
  });
  const manifests = git("ls-tree", "-r", "--name-only", commit, "runtime").split("\n");
  for (const manifest of manifests.filter((m) => /(^|\/)package\.json$/.test(m))) {
    const deps = join(dirname(manifest), "node_modules");
    if (existsSync(join(root, deps))) symlinkSync(join(root, deps), join(stage, deps), "dir");
  }
  for (const script of ["runtime/build.mjs", "scripts/build.mjs"]) {
    execFileSync(process.execPath, [script], { cwd: stage, stdio: "inherit" });
  }
  execFileSync(process.execPath, ["scripts/build.mjs", "advisory"], { cwd: stage, stdio: "inherit" });
  const { afterPack } = await import(pathToFileURL(join(stage, "scripts/after-pack.mjs")).href);
  if (check) {
    console.log("Built candidate inputs from Git archive", commit);
  } else {
    await build({
      projectDir: stage,
      targets: Platform.MAC.createTarget("dir"),
      publish: "never",
      config: {
        extends: join(stage, "electron-builder.yml"),
        productName: "revdoc 2.1 RC",
        appId: "io.github.robertscholey98.review-assistant.rc210",
        extraMetadata: { name: "revdoc-rc", version: "2.1.0", candidateCommit: commit },
        directories: { output },
        npmRebuild: false,
        mac: { extendInfo: { CFBundleExecutable: "revdoc" }, identity: "-", hardenedRuntime: false, notarize: false },
        afterPack: (context) => afterPack(context, "rc-2.1.0"),
      },
    });
    console.log("Built local candidate", commit, output);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
