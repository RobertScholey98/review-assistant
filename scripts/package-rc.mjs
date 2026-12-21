// Local Apple Silicon or Intel Mac directory build. No installer, update or publication.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, Platform } from "electron-builder";
import { afterPack } from "./after-pack.mjs";

const root = resolve(import.meta.dirname, "..");
if (process.platform !== "darwin") throw Error("Build this candidate on macOS");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
git("diff", "--exit-code", "--quiet", "HEAD");
const commit = git("rev-parse", "HEAD");
const output = join(root, "release", "rc-2.1.0-" + commit.slice(0, 12));
if (existsSync(output)) throw Error("Candidate output already exists. Keep it separate from a new build.");
await build({
  targets: Platform.MAC.createTarget("dir"),
  publish: "never",
  config: {
    extends: join(root, "electron-builder.yml"),
    productName: "revdoc 2.1 RC",
    appId: "io.github.robertscholey98.review-assistant.rc210",
    extraMetadata: { name: "revdoc-rc", version: "2.1.0", candidateCommit: commit },
    directories: { output },
    mac: { extendInfo: { CFBundleExecutable: "revdoc" }, identity: "-", hardenedRuntime: false, notarize: false },
    afterPack: (context) => afterPack(context, "rc-2.1.0"),
  },
});
console.log("Built local candidate", commit, output);
