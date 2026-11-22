import { posix, win32 } from "node:path";

/** The name electron-builder.yml gives the packaged app. It names the executable on Windows, and the bundle's binary on macOS. */
export const PRODUCT_NAME = "Review Assistant";

/**
 * The installed app's executable, when root is the folder an installer unpacked the app into: `<install>\resources\app`
 * on Windows, `<name>.app/Contents/Resources/app` on macOS. Null for a checkout, which starts the app on the electron package.
 */
export function installedExecutable(root: string, platform: NodeJS.Platform = process.platform): string | null {
  const path = platform === "win32" ? win32 : posix;
  if (path.basename(root) !== "app") return null;
  const resources = path.dirname(root);
  if (platform === "win32" && path.basename(resources) === "resources") return path.join(path.dirname(resources), `${PRODUCT_NAME}.exe`);
  if (platform === "darwin" && path.basename(resources) === "Resources") return path.join(path.dirname(resources), "MacOS", PRODUCT_NAME);
  return null;
}
