import { rmSync } from "node:fs";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The CLI and the headless server, run from the repo, so dependencies resolve from node_modules. */
const nodeEntry = (entry, out) => () =>
  build({
    entryPoints: [`${root}/${entry}`],
    outfile: `${root}/${out}`,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    external: ["../server/advisory.mjs"],
    logLevel: "error",
  });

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
  build({
    entryPoints: [`${root}/src/electron/main.ts`],
    outfile: `${root}/dist/electron/main.cjs`,
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    packages: "external",
    // Keep the speech worker as an adjacent ESM file, loaded only for dictation.
    external: ["./speech.mjs", "../server/advisory.mjs"],
    define: { "import.meta.url": "__import_meta_url" },
    banner: { js: 'const __import_meta_url = require("node:url").pathToFileURL(__filename).href;' },
    logLevel: "error",
  });

export const targets = {
  server: nodeEntry("src/server/headless.ts", "dist/server/headless.js"),
  cli: nodeEntry("src/cli/main.ts", "dist/cli/main.js"),
  electron: async () => {
    await electronMain();
    await nodeEntry("runtime/apps/server/src/speech/native.ts", "dist/electron/speech.mjs")();
    await build({
      entryPoints: [root + "/src/electron/preload.ts"],
      outfile: root + "/dist/electron/preload.cjs",
      platform: "node", format: "cjs", bundle: true, external: ["electron"],
    });
  },
  renderer,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = process.argv.slice(2);
  if (!names.length || names.includes("server")) rmSync(root + "/dist/server/advisory.mjs", { force: true });
  for (const name of names.length > 0 ? names : Object.keys(targets)) {
    // Only the marked RC ships the assessor, SDK and JSON tree parser.
    if (name === "advisory") {
      await build({
        entryPoints: [root + "/src/server/advisory.mts"],
        outfile: root + "/dist/server/advisory.mjs",
        bundle: true, platform: "node", format: "esm", target: "node22",
        mainFields: ["module", "main"],
        banner: { js: 'import {createRequire as __requireAdvisory} from "node:module"; const require=__requireAdvisory(import.meta.url);' },
      });
      continue;
    }
    const target = targets[name];
    if (target === undefined) throw new Error(`unknown build target ${name}; known: ${Object.keys(targets).join(", ")}`);
    await target();
  }
}
