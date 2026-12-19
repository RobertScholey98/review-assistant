import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { parseModule } from "../src/core/history/imports";

const root = join(import.meta.dirname, "..");
const layers: Record<string, string[]> = {
  core: [],
  server: ["core"],
  cli: ["core", "server"],
  electron: ["core", "server"],
  renderer: ["core"],
};
const speech = "src/electron/speechRuntime.ts";
const speechInputs = new Set([
  "src/electron/speech.mjs",
  "runtime/apps/server/src/speech/catalog.json",
  "runtime/apps/server/src/speech/silero",
]);

function allowedPackage(layer: string, file: string, specifier: string) {
  if (/^electron(-updater)?($|\/)/.test(specifier)) return layer === "electron";
  if (/^(react|react-dom)($|\/)/.test(specifier)) return layer === "renderer";
  if (layer === "renderer" || file.startsWith("src/core/appearance/")) return !isBuiltin(specifier);
  return true;
}

// Use the same module parser as change history, including type imports,
// re-exports, require and literal dynamic imports. Paths are repo-relative.
function violations(file: string, source: string): string[] {
  const parsed = parseModule(file, source);
  if (!parsed) return [file + " could not be parsed"];
  const layer = file.split("/")[1]!;
  const errors: string[] = [];
  // Vite expands the demo fixture glob in the renderer entry point.
  if (parsed.computed && file !== "src/renderer/main.tsx") errors.push(file + " has a computed import");
  for (const { specifier } of parsed.uses) {
    const target = specifier.startsWith("@/") ? posix.join("src/renderer", specifier.slice(2))
      : specifier.startsWith(".") ? posix.join(posix.dirname(file), specifier) : null;
    if (target !== null) {
      const [src, dest] = target.split("/");
      if (speechInputs.has(target)) {
        if (file === speech) continue;
      } else if (src === "src" && dest && (dest === layer || layers[layer]?.includes(dest))) continue;
    } else if (allowedPackage(layer, file, specifier)) continue;
    errors.push(file + " imports " + specifier);
  }
  return errors;
}

describe("application import boundaries", () => {
  it("keeps the shared core independent and confines vendored speech imports to the desktop adapter", () => {
    const errors = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .filter(name => /\.[cm]?[jt]sx?$/.test(name))
      .flatMap(name => violations("src/" + name.split(sep).join("/"), readFileSync(join(root, "src", name), "utf8")));
    expect(errors.sort()).toEqual([]);
  });

  it("reserves the updater for Electron and the built worker for its adapter", () => {
    const load = 'import("./speech.mjs")';
    expect(violations("src/server/example.ts", 'import "electron-updater";')).toHaveLength(1);
    expect(violations("src/electron/example.ts", 'import "electron-updater";')).toEqual([]);
    expect(violations("src/electron/example.ts", load)).toHaveLength(1);
    expect(violations(speech, load)).toEqual([]);
  });

  it("recognises cross-layer imports through aliases, re-exports and dynamic loads", () => {
    expect(violations("src/core/example.ts", [
      'import type { A } from "@/App";',
      'export { b } from "../server/index";',
      'const c = import("../../runtime/apps/server/src/speech/native");',
      'const d = require("../electron/desktop");',
    ].join("\n"))).toHaveLength(4);
    expect(violations("src/core/appearance/example.ts", 'import "react"; import "node:fs";')).toHaveLength(2);
    expect(violations("src/renderer/example.ts", 'import "node:fs"; import "electron";')).toHaveLength(2);
    expect(violations("src/renderer/example.ts", 'import "@/ui"; import "../core/prefs";')).toEqual([]);
    expect(violations(speech, 'import "../../runtime/apps/server/src/orchestration";')).toHaveLength(1);
  });
});
