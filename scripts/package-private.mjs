// Unpacked developer preview for the current platform and CPU.
import { join, resolve } from "node:path";
import { build, Platform } from "electron-builder";
import { afterPack } from "./after-pack.mjs";

const root = resolve(import.meta.dirname, "..");
const id = process.env.REVIEW_PREVIEW_ID;
if (id !== undefined && !/^hc-[0-9a-f]{12}$/.test(id)) throw new Error("REVIEW_PREVIEW_ID must be hc- followed by a 12 digit Git hash.");
await build({
  targets: Platform.current().createTarget("dir"),
  publish: "never",
  config: {
    extends: join(root, "electron-builder.yml"),
    appId: "io.github.robertscholey98.review-assistant." + (id ?? "preview"),
    directories: { output: "release/" + (id ?? "preview") },
    afterPack: (context) => afterPack(context, id ?? "private"),
  },
});
