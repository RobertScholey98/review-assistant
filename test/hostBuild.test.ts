import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { buildIdOf } from "../scripts/build.mjs";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);

const BUILT = { "server/host.js": "host", "renderer/index.html": "page", "renderer/assets/app.js": "app", "cli/main.js": "cli", "electron/main.cjs": "main" };

/** A `dist` folder with these files in it. */
function dist(files: Record<string, string> = BUILT): string {
  const folder = tempDir("host-build-");
  for (const [name, text] of Object.entries(files)) write(folder, name, text);
  return folder;
}

function write(folder: string, name: string, text: string): void {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), text);
}

const id = (folder: string, version = "2.1.0") => buildIdOf(folder, version);

it("gives the same files the same ID, in whatever order and folder they were written", () => {
  const first = id(dist());
  expect(first).toMatch(/^[0-9a-f]{16}$/);
  expect(id(dist(Object.fromEntries(Object.entries(BUILT).reverse())))).toBe(first);
});

it("gives another ID when anything the host runs or serves changes", () => {
  const folder = dist();
  const seen = new Set([id(folder), id(folder, "2.1.1")]);
  write(folder, "server/host.js", "changed host");
  seen.add(id(folder));
  write(folder, "renderer/assets/app.js", "changed app");
  seen.add(id(folder));
  renameSync(join(folder, "renderer/assets/app.js"), join(folder, "renderer/assets/other.js"));
  seen.add(id(folder));
  write(folder, "server/advisory.mjs", "advisory");
  seen.add(id(folder));
  expect(seen.size).toBe(6);
  // The end of one file can't pass for the start of the next.
  expect(id(dist({ "server/a": "xy", "server/b": "z" }))).not.toBe(id(dist({ "server/a": "x", "server/b": "yz" })));
});

it("keeps the ID through a build of the CLI or the desktop alone, and past a file another build is writing", () => {
  const folder = dist();
  const before = id(folder);
  write(folder, "cli/main.js", "changed cli");
  write(folder, "electron/main.cjs", "changed main");
  write(folder, "server/host.js.4242.tmp", "half a ho");
  expect(id(folder)).toBe(before);
});

it("answers for a folder that isn't fully built yet", () => {
  const folder = dist();
  const before = id(folder);
  rmSync(join(folder, "renderer"), { recursive: true });
  expect(id(folder)).toMatch(/^[0-9a-f]{16}$/);
  expect(id(folder)).not.toBe(before);
});
