import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Arch } from "electron-builder";

export function afterPack({ appOutDir, electronPlatformName, packager, arch }, previewId) {
  // stage.mjs installs native binaries for the machine running pnpm.
  if (electronPlatformName !== process.platform || Arch[arch] !== process.arch) {
    throw new Error(`Build the private runtime on ${electronPlatformName}-${Arch[arch]}. This host is ${process.platform}-${process.arch}.`);
  }
  const target = join(packager.getResourcesDir(appOutDir), "app/runtime");
  const stage = mkdtempSync(join(tmpdir(), "review-package-"));
  try {
    execFileSync(process.execPath, [join(import.meta.dirname, "../runtime/scripts/stage.mjs"), stage], { stdio: "inherit" });
    for (const name of ["dist", "node_modules", "package.json", "LICENSE", "UPSTREAM.md"]) {
      cpSync(join(stage, name), join(target, name), { recursive: true, verbatimSymlinks: true });
    }
    if (previewId) writeFileSync(join(target, "preview"), previewId + "\n");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
