import { build } from "esbuild";
import { join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Bundle only pure evaluation contracts, Git and the disposable Git policy.
// No review service, installed profile, writer adapter or provider discovery.
export async function loadCore() {
  const root = resolve(import.meta.dirname, "../..");
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  const stage = mkdtempSync(join(dist, "pilot-"));
  try {
    const outfile = join(stage, "core.mjs");
    await build({
      stdin: {
        contents: [
          'export {Git} from "./src/core/git";',
          'export {isolateCaseGit} from "./src/server/rcProfile";',
          'export {holdsKey} from "./src/core/learning/sourceRules";',
          'export {snapshot,changes} from "./src/core/assessment/evidence";',
          'export * from "./src/core/assessment/experiment";',
          'export * from "./src/core/assessment/retrospective";',
        ].join("\n"),
        resolveDir: root,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      packages: "external",
      outfile,
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
