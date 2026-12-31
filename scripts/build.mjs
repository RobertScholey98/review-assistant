import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Temp file then rename, so a process that starts during a build never reads half a file. */
function writeWhole(file, bytes) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.${process.pid}.tmp`, bytes);
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/**
 * Bundles one entry and puts it in place whole. esbuild itself writes in place, and the CLI and the desktop start
 * processes from these files while a build may be running.
 */
async function bundle(entry, out, options) {
  const built = await build({ entryPoints: [`${root}/${entry}`], outfile: `${root}/${out}`, bundle: true, logLevel: "error", ...options, write: false });
  for (const file of built.outputFiles) writeWhole(file.path, file.contents);
}

/** The CLI and the host, run from the repo, so dependencies resolve from node_modules. */
const nodeEntry = (entry, out) => () =>
  bundle(entry, out, {
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    external: ["../server/advisory.mjs"],
  });

/**
 * Names what the host runs and serves, so a desktop can tell that a running host came from another build. It is made
 * from the built files and not the time, because the same code must keep its ID: `npm start` twice would otherwise ask
 * to replace a host that has work in it. The CLI and the desktop's own files are left out, since a build of those alone
 * leaves a running host up to date. A folder that isn't built yet is left out too.
 */
export function buildIdOf(dist, version) {
  const files = [];
  for (const folder of ["renderer", "server"]) {
    let entries;
    try {
      entries = readdirSync(join(dist, folder), { recursive: true, withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    // Another build may be writing beside this one, or an earlier one may have been cut off half way.
    for (const entry of entries) if (entry.isFile() && !entry.name.endsWith(".tmp")) files.push(join(entry.parentPath, entry.name));
  }
  const hash = createHash("sha256");
  // The names are hashed with forward slashes and in code unit order, which a platform or a locale can't change.
  for (const path of files.map((file) => relative(dist, file).split(sep).join("/")).sort()) {
    const bytes = readFileSync(join(dist, path));
    hash.update(`${path}\0${bytes.length}\0`).update(bytes);
  }
  return hash.update(version).digest("hex").slice(0, 16);
}

/** The app's window: Vite with React and Tailwind, configured here so there's no config file to typecheck. */
async function renderer() {
  const [{ build: viteBuild }, { default: react }, { default: tailwindcss }] = await Promise.all([
    import("vite"),
    import("@vitejs/plugin-react"),
    import("@tailwindcss/vite"),
  ]);
  await viteBuild({
    root: `${root}/src/renderer`,
    base: "/",
    configFile: false,
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": `${root}/src/renderer` } },
    build: {
      outDir: `${root}/dist/renderer`,
      emptyOutDir: true,
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 1024,
      // Keep the browser dependencies cacheable as the review workspace changes.
      rolldownOptions: {
        output: { codeSplitting: { groups: [{ name: "vendor", test: /[\\/]node_modules[\\/]/ }] } },
      },
    },
    logLevel: "warn",
  });
}

/** Electron loads main as CommonJS, where import.meta is empty, so the modules that find the package root get a shim. */
const electronMain = () =>
  bundle("src/electron/main.ts", "dist/electron/main.cjs", {
    format: "cjs",
    platform: "node",
    target: "node22",
    packages: "external",
    // Keep the speech worker as an adjacent ESM file, loaded only for dictation.
    external: ["./speech.mjs", "../server/advisory.mjs"],
    define: { "import.meta.url": "__import_meta_url" },
    banner: { js: 'const __import_meta_url = require("node:url").pathToFileURL(__filename).href;' },
  });

export const targets = {
  server: async () => {
    await nodeEntry("src/server/host.ts", "dist/server/host.js")();
    // Everything in dist/server ships, so the entry an earlier build left under its old name goes.
    rmSync(root + "/dist/server/headless.js", { force: true });
  },
  cli: nodeEntry("src/cli/main.ts", "dist/cli/main.js"),
  electron: async () => {
    await electronMain();
    await nodeEntry("runtime/apps/server/src/speech/native.ts", "dist/electron/speech.mjs")();
    await bundle("src/electron/preload.ts", "dist/electron/preload.cjs", { platform: "node", format: "cjs", external: ["electron"] });
  },
  renderer,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = process.argv.slice(2);
  if (!names.length || names.includes("server")) rmSync(root + "/dist/server/advisory.mjs", { force: true });
  for (const name of names.length > 0 ? names : Object.keys(targets)) {
    // Only the marked RC ships the assessor, SDK and JSON tree parser.
    if (name === "advisory") {
      await bundle("src/server/advisory.mts", "dist/server/advisory.mjs", {
        platform: "node", format: "esm", target: "node22",
        mainFields: ["module", "main"],
        banner: { js: 'import {createRequire as __requireAdvisory} from "node:module"; const require=__requireAdvisory(import.meta.url);' },
      });
      continue;
    }
    const target = targets[name];
    if (target === undefined) throw new Error(`unknown build target ${name}; known: ${Object.keys(targets).join(", ")}`);
    await target();
  }
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  writeWhole(join(root, "dist", "build-id"), `${buildIdOf(join(root, "dist"), String(version))}\n`);
}
