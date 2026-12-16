// Unpacked developer preview for the current platform and CPU. Leave the v1 release targets alone.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, Platform } from "electron-builder";

const root = resolve(import.meta.dirname, "..");
const id = process.env.REVIEW_PREVIEW_ID;
if (id !== undefined && !/^hc-[0-9a-f]{12}$/.test(id)) throw new Error("REVIEW_PREVIEW_ID must be hc- followed by a 12 digit Git hash.");
const stage = mkdtempSync(join(tmpdir(), "review-package-"));
try {
  execFileSync(process.execPath, [join(root, "runtime/scripts/stage.mjs"), stage], { stdio: "inherit" });
  await build({
    targets: Platform.current().createTarget("dir"),
    publish: "never",
    config: {
      extends: join(root, "electron-builder.yml"),
      appId: "io.github.robertscholey98.review-assistant." + (id ?? "preview"),
      directories: { output: "release/" + (id ?? "preview") },
      afterPack: async ({ appOutDir, electronPlatformName, packager }) => {
        const resources = electronPlatformName === "darwin"
          ? join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources")
          : join(appOutDir, "resources");
        const target = join(resources, "app/runtime");
        for (const name of ["dist", "node_modules", "package.json", "LICENSE", "UPSTREAM.md"]) {
          cpSync(join(stage, name), join(target, name), { recursive: true, verbatimSymlinks: true });
        }
        writeFileSync(join(target, "preview"), (id ?? "private") + "\n");
      },
    },
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
