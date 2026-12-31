import { existsSync, readdirSync, readFileSync } from "node:fs";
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

// The desktop reaches the review server through the host client (docs/v2/architecture.md). Importing the module that
// builds a server would put one back inside the app's process, where it stops with the window.
const serverEntry = /^src\/server(\/(index(\.[cm]?[jt]s)?)?)?$/;

/** Where a relative or aliased specifier points, as a path from the repository root. Null for a package. */
const targetOf = (file: string, specifier: string): string | null =>
  specifier.startsWith("@/") ? posix.join("src/renderer", specifier.slice(2))
    : specifier.startsWith(".") ? posix.join(posix.dirname(file), specifier) : null;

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
    const target = targetOf(file, specifier);
    if (target !== null) {
      const [src, dest] = target.split("/");
      // The desktop may import other server modules. A type import of this one is refused too.
      const buildsServer = layer === "electron" && serverEntry.test(target);
      if (speechInputs.has(target)) {
        if (file === speech) continue;
      } else if (!buildsServer && src === "src" && dest && (dest === layer || layers[layer]?.includes(dest))) continue;
    } else if (allowedPackage(layer, file, specifier)) continue;
    errors.push(file + " imports " + specifier);
  }
  return errors;
}

/**
 * The chain of imports that leads from `file` to the module that builds a server, or null when none does. It follows
 * only imports that survive the build, since a type import puts no code in the desktop's bundle.
 */
function reachesServerEntry(file: string, read: (file: string) => string | null, seen = new Set<string>()): string[] | null {
  if (seen.has(file)) return null;
  seen.add(file);
  const source = read(file);
  const parsed = source === null ? null : parseModule(file, source);
  if (!parsed) return null;
  for (const { specifier, type } of parsed.uses) {
    const target = type ? null : targetOf(file, specifier);
    if (target === null) continue;
    if (serverEntry.test(target)) return [file, target];
    for (const next of [target, target + ".ts", target + ".tsx", target + ".mts", target + "/index.ts"]) {
      const chain = read(next) === null ? null : reachesServerEntry(next, read, seen);
      if (chain) return [file, ...chain];
    }
  }
  return null;
}

describe("application import boundaries", () => {
  it("keeps the shared core independent and confines vendored speech imports to the desktop adapter", () => {
    const errors = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .filter(name => /\.[cm]?[jt]sx?$/.test(name))
      .flatMap(name => violations("src/" + name.split(sep).join("/"), readFileSync(join(root, "src", name), "utf8")));
    expect(errors.sort()).toEqual([]);
  });

  it("lets nothing the desktop loads bring the server in behind it", () => {
    const onDisk = (file: string) => (/\.[cm]?[jt]sx?$/.test(file) && existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : null);
    const chains = readdirSync(join(root, "src/electron"), { recursive: true, encoding: "utf8" })
      .filter(name => /\.[cm]?[jt]sx?$/.test(name))
      .flatMap(name => reachesServerEntry("src/electron/" + name.split(sep).join("/"), onDisk)?.join(" imports ") ?? []);
    expect(chains).toEqual([]);
  });

  it("reserves the updater for Electron and the built worker for its adapter", () => {
    const load = 'import("./speech.mjs")';
    expect(violations("src/server/example.ts", 'import "electron-updater";')).toHaveLength(1);
    expect(violations("src/electron/example.ts", 'import "electron-updater";')).toEqual([]);
    expect(violations("src/electron/example.ts", load)).toHaveLength(1);
    expect(violations(speech, load)).toEqual([]);
  });

  it("keeps the module that builds a server out of the desktop", () => {
    expect(violations("src/electron/example.ts", 'import { startServer } from "../server/index";')).toHaveLength(1);
    expect(violations("src/electron/example.ts", 'import type { RunningServer } from "../server";')).toHaveLength(1);
    expect(violations("src/electron/example.ts", 'export { startServer } from "../server/index.ts";')).toHaveLength(1);
    expect(violations("src/electron/example.ts", 'const server = import("../server/index.js");')).toHaveLength(1);
    expect(violations("src/electron/example.ts", 'import { connectHost } from "../server/hostClient"; import "../server/appData";')).toEqual([]);
    expect(violations("src/cli/example.ts", 'import { startServer } from "../server/index";')).toEqual([]);

    // A module the desktop may import can still lead to the server. Only an import that survives the build counts.
    const sources: Record<string, string> = {
      "src/electron/main.ts": 'import { connectHost } from "../server/hostClient"; import type { RunningServer } from "../server/index";',
      "src/server/hostClient.ts": 'import { readApi } from "./appData";',
      "src/server/appData.ts": 'import "node:fs";',
    };
    const read = (file: string) => sources[file] ?? null;
    expect(reachesServerEntry("src/electron/main.ts", read)).toBeNull();
    sources["src/server/appData.ts"] = 'export { startServer } from "./index";';
    expect(reachesServerEntry("src/electron/main.ts", read)).toEqual(["src/electron/main.ts", "src/server/hostClient.ts", "src/server/appData.ts", "src/server/index"]);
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

// Words typed into the page go with it when the app closes, unless closing asks first (src/renderer/closing.ts). A file
// that draws a text field asks with useUnsaved, or is on one of the two lists below.

/** A field whose words are held by another file. That file asks for them. */
const heldBy: Record<string, string> = {
  "inspection/GapDecision.tsx": "inspection/gapDrafts.ts",
  "learning/FollowUp.tsx": "learning/Document.tsx",
  "planning/PlanEditor.tsx": "NewReview.tsx",
};
/** A field that needs no question, and why: its words are kept as they are typed, or they are not words to keep. */
const noQuestion: Record<string, string> = {
  "Comments.tsx": "a read-only copy of saved comments",
  "Home.tsx": "a search box",
  "browser/BrowserPane.tsx": "the browser's address",
  "chat/ChatPane.tsx": "the message and the pending comment, kept in the review's memory. chat/useDictation asks for words still being heard",
  "components/ui/sidebar.tsx": "the shared field itself",
  "components/ui/textarea.tsx": "the shared field itself",
  "document/References.tsx": "a search box",
  "feedback/WordsBox.tsx": "a comment draft, kept in the review's memory, which App drains",
  "inspection/CodeInput.tsx": "a source draft, kept in the review's memory by inspection/draft",
  "inspection/Imports.tsx": "a filter",
  "inspection/PlainSource.tsx": "find in source and go to line",
  "inspection/WorkingCopy.tsx": "the commit subject, kept with its source draft",
  "learning/Learning.tsx": "a search box",
  "progress/Activity.tsx": "a filter",
  "progress/FileList.tsx": "a filter",
  "progress/Revisit.tsx": "a search box",
  "verification/Finish.tsx": "the pull request draft, kept by draftBuffer, which this file drains with onDesktopClose",
  "verification/ReviewedFiles.tsx": "a search box",
};

const notWords = /\btype="(checkbox|radio|file|range|color)"/;
/** Whether a source file draws something words can be typed into. */
function hasTextField(source: string): boolean {
  if (/<textarea\b|<Textarea\b|<Input\b|\bcontentEditable\b(?!=\{false\})/.test(source)) return true;
  return [...source.matchAll(/<input\b[\s\S]*?\/>/g)].some(([tag]) => !notWords.test(tag));
}
const asks = (source: string) => /\buseUnsaved\(/.test(source);

/** What is wrong with the two lists for these sources, by path under src/renderer. */
function unguardedFields(sources: Record<string, string>, held = heldBy, exempt = noQuestion): string[] {
  const errors: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    const listed = file in held || file in exempt;
    if (hasTextField(source) && !asks(source) && !listed) errors.push(file + " has a text field and neither uses useUnsaved nor is listed");
    if (listed && !hasTextField(source)) errors.push(file + " is listed and has no text field");
    if (listed && asks(source)) errors.push(file + " is listed and uses useUnsaved");
  }
  for (const file of [...Object.keys(held), ...Object.keys(exempt)]) if (!(file in sources)) errors.push(file + " is listed and doesn't exist");
  for (const file of Object.keys(held)) if (file in exempt) errors.push(file + " is on both lists");
  for (const [file, holder] of Object.entries(held)) {
    if (!asks(sources[holder] ?? "")) errors.push(file + " says " + holder + " holds its words, which doesn't use useUnsaved");
  }
  return errors;
}

describe("words typed into the page", () => {
  it("asks before closing over every text field, or says who keeps its words", () => {
    const dir = join(root, "src/renderer");
    const sources = Object.fromEntries(readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter(name => /\.tsx?$/.test(name))
      .map(name => [name.split(sep).join("/"), readFileSync(join(dir, name), "utf8")]));
    expect(unguardedFields(sources).sort()).toEqual([]);
  });

  it("recognises a text field, and a list entry that has gone stale", () => {
    expect(hasTextField('<input type="checkbox" checked={on} onChange={e => set(e.target.checked)} />')).toBe(false);
    expect(hasTextField('<input ref={input} hidden\n  type="file" />')).toBe(false);
    expect(hasTextField('<input type="color" value={hex} /> <input value={hex} />')).toBe(true);
    expect(hasTextField('<span contentEditable={false} />')).toBe(false);
    expect(hasTextField('<div contentEditable={!posting} role="textbox" />')).toBe(true);
    expect(hasTextField("<InputPrimitive type={type} />")).toBe(false);

    const field = "<Textarea value={words} />";
    const asking = "useUnsaved(words !== saved); " + field;
    expect(unguardedFields({ "A.tsx": field }, {}, {})).toHaveLength(1);
    expect(unguardedFields({ "A.tsx": asking, "B.tsx": '<Input type="search" />', "C.tsx": field }, { "C.tsx": "A.tsx" }, { "B.tsx": "a search box" })).toEqual([]);
    // Each way an entry outlives its reason: the field went, the file went, the file asks for itself, the holder stopped asking.
    expect(unguardedFields({ "B.tsx": "<p />" }, {}, { "B.tsx": "a search box" })).toHaveLength(1);
    expect(unguardedFields({}, {}, { "B.tsx": "a search box" })).toHaveLength(1);
    expect(unguardedFields({ "B.tsx": asking }, {}, { "B.tsx": "a search box" })).toHaveLength(1);
    expect(unguardedFields({ "A.tsx": field + " // useUnsaved", "C.tsx": field }, { "C.tsx": "A.tsx" }, { "A.tsx": "a search box" })).toHaveLength(1);
  });
});
