// node scripts/stage.mjs <empty or new directory>
// Writes what an installed app needs: dist/ plus a flat node_modules holding only the external
// packages for this platform, at the locked versions. Run the build first.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { devNull } from "node:os";
import { parse, stringify } from "yaml";

const root = path.resolve(import.meta.dirname, "..");
if (!process.argv[2]) throw new Error("Pass the directory to stage into.");
const target = path.resolve(process.argv[2]);
if (!existsSync(path.join(root, "dist/bin.mjs"))) throw new Error("Run the build first.");
mkdirSync(target, { recursive: true });
if (readdirSync(target).length > 0) throw new Error(`${target} is not empty.`);

for (const name of ["package.json", "pnpm-workspace.yaml", "patches", "dist", "LICENSE", "UPSTREAM.md"]) {
  cpSync(path.join(root, name), path.join(target, name), { recursive: true });
}
// The hoisted linker installs dependencies for every importer in the lockfile.
// Only the root's externals belong beside the bundle. Keep their locked resolution,
// including native optional packages, without looking up registry metadata offline.
const lock = parse(readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8"));
lock.importers = { ".": lock.importers["."] };
writeFileSync(path.join(target, "pnpm-lock.yaml"), stringify(lock));

// pnpm normally chooses a store on the project's volume. On Windows runners
// the checkout is on D: but the installer stages in a temporary folder on C:.
const { storeDir } = parse(readFileSync(path.join(root, "node_modules/.modules.yaml"), "utf8"));
if (!storeDir || !path.isAbsolute(storeDir)) throw new Error("Missing pnpm store path. Reinstall the runtime dependencies.");

// pnpm rejects some valid npm user configs, and every package here is public.
execFileSync("pnpm", ["install", "--prod", "--offline", "--frozen-lockfile", "--config.node-linker=hoisted"], {
  cwd: target,
  shell: process.platform === "win32",
  env: { ...process.env, NPM_CONFIG_USERCONFIG: devNull, npm_config_store_dir: storeDir },
  stdio: "inherit",
});

// An install can succeed even when an optional platform binary was omitted.
const load = createRequire(path.join(target, "dist/bin.mjs"));
for (const name of ["ffi-rs", "koffi", "node-pty"]) load(name);
const finder = load("@ff-labs/fff-node");
if (!finder.binaryExists()) throw new Error(`Missing staged file finder binary: ${finder.getNpmPackageName()}`);
