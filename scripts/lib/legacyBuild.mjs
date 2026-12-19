// Keep the historical CLI and Electron walkthroughs executable while their assertions
// move to v2. The fixture launcher never enters the normal build or installer.
import { build } from "esbuild";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./harness.mjs";

export async function buildLegacy({ electron = false } = {}) {
  const options = {
    absWorkingDir: root, bundle: true, platform: "node", target: "node22", packages: "external",
    plugins: [{
      name: "fixture-runtime",
      setup(builder) {
        builder.onResolve({ filter: /\/launchRuntime$/ }, () => ({ path: join(root, "test/legacyRuntime.ts") }));
      },
    }],
  };
  await build({
    ...options, format: "esm", outdir: "dist/legacy", outbase: "src",
    entryPoints: ["src/cli/main.ts", "src/server/headless.ts"],
  });
  if (!electron) return;
  await build({
    ...options, entryPoints: ["src/electron/main.ts"], outfile: "dist/legacy/electron/main.cjs", format: "cjs",
    define: { "import.meta.url": "__import_meta_url" },
    banner: { js: 'const __import_meta_url = require("node:url").pathToFileURL(__filename).href;' },
  });
  copyFileSync(join(root, "dist/electron/preload.cjs"), join(root, "dist/legacy/electron/preload.cjs"));
}
