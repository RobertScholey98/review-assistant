import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { Git } from "../src/core/git";
import { importIndex } from "../src/core/history/definitions";
import { disposeTemps, makeRepo } from "./helpers";

afterAll(disposeTemps);

const file = "src/view.tsx";
function project(content: string, files: Record<string, string> = {}) {
  const repo = makeRepo();
  repo.write(file, content);
  for (const [path, source] of Object.entries(files)) repo.write(path, source);
  repo.commit("Reviewed revision");
  const git = new Git();
  const tip = repo.sha("HEAD");
  return { repo, git, tip, index: (path = file) => importIndex(git, repo.root, tip, path) };
}

it("follows committed types, local aliases, default and named functions to their exact lines", async () => {
  const { repo, index, tip } = project([
    'import Show, { type Input, get as query } from "@ui/api";',
    'import { read } from "./read.js";',
    'export const Page = () => <Show data={query(read())} />;',
  ].join("\n"), {
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@ui/*": ["./src/*"] } } }),
    "src/api/index.ts": 'import Screen from "../screen";\nexport { Screen as default };\nexport type { Input } from "../models";\nexport { find as get } from "../data";',
    "src/screen.tsx": "\nexport default function Screen() { return <main /> }",
    "src/models.ts": "\n\nexport interface Input { n: number }",
    "src/data.ts": "const a = 1;\nexport const\n  find = () => a;",
    "src/read.ts": "function read() { return 1 }\n\nexport { read };",
  });
  repo.write("src/data.ts", "const doNotRead = true;");
  repo.write("src/view.tsx", "import External from 'external';");
  repo.commit("Later work");
  const result = await index();
  expect(result).toMatchObject({ path: file, revision: tip, limited: false });
  expect(result!.imports).toMatchObject([
    { local: "Show", imported: "default", line: 1, target: { path: "src/screen.tsx", line: 2, via: ["src/api/index.ts"] } },
    { local: "Input", imported: "Input", target: { path: "src/models.ts", line: 3 } },
    { local: "query", imported: "get", target: { path: "src/data.ts", line: 3 } },
    { local: "read", imported: "read", line: 2, target: { path: "src/read.ts", line: 1, via: [] } },
  ]);
});

it("follows one unambiguous star and refuses competing exports, cycles and package imports", async () => {
  const { index } = project([
    'import { only, both, absent } from "./index";',
    'import { loop } from "./loop";',
    'import React from "react";',
    'import * as lib from "./a";',
    'import raw from "./a?raw";',
    'import "../no-side-effects";',
    '// import imaginary from "./does-not-exist"',
  ].join("\n"), {
    "src/index.ts": 'export * from "./a"; export * from "./b";',
    "src/a.ts": "export const only = true, both = 1; export default 3;",
    "src/b.ts": "export const both = 2;",
    "src/loop.ts": 'export { loop } from "./loop";',
  });
  const rows = (await index())!.imports;
  expect(rows.map(r => r.local)).toEqual(["only", "both", "absent", "loop", "React", "lib", "raw"]);
  expect(rows[0]?.target).toEqual({ path: "src/a.ts", line: 1, via: ["src/index.ts"] });
  expect(rows.slice(1).every(r => !r.target && r.reason)).toBe(true);
});

it("never picks an arbitrary overload, wrong case, broken barrel or an export with a matching name elsewhere", async () => {
  const { index } = project('import { fn, Other, missing, valid } from "./barrel";', {
    "src/barrel.ts": 'export { fn, valid } from "./lib"; export * from "./lib"; export * from "./missing";',
    "src/lib.ts": "export function fn(n: number): number;\nexport function fn(n: number) { return n }\nexport const valid = 1, other = 2;",
    "src/unrelated.ts": "export const missing = true;",
  });
  const rows = (await index())!.imports;
  expect(rows.slice(0, -1).every(row => !row.target && row.reason)).toBe(true);
  expect(rows.at(-1)?.target).toMatchObject({ path: "src/lib.ts", line: 3 });
});

it("only reads supported source present as an ordinary Git blob", async () => {
  const { index, repo, git } = project('import a from "./link"; import b from "./.aws/file"; import c from "./bad";', {
    "src/real.ts": "export default true;",
    "src/.aws/file.ts": "export default false;",
    "src/bad.ts": "export function {",
    "src/plain.md": "export default true;",
    "src/large.ts": " ".repeat(1024 * 1024 + 2),
  });
  for (const path of ["../other.ts", "src/.aws/file.ts", "src/large.ts", "src/bad.ts", "src/plain.md"]) expect(await index(path)).toBeNull();
  if (process.platform !== "win32") {
    symlinkSync("real.ts", join(repo.root, "src/link.ts"));
    repo.commit("A source link");
  }
  const tip = repo.sha("HEAD");
  expect(await importIndex(git, repo.root, tip, "src/link.ts")).toBeNull();
  const result = await importIndex(git, repo.root, tip, file);
  expect(result!.imports).toHaveLength(3);
  expect(result!.imports.every(r => !r.target && r.reason)).toBe(true);
});

it("shows an explicit limit rather than claiming to index an enormous file", async () => {
  const { index } = project(Array.from({length: 1000}, (_, i) => 'import thing' + i + ' from "./shared";').join("\n"),
    { "src/shared.ts": "export default 23;" });
  const result = (await index())!;
  expect(result.limited).toBe(true);
  expect(result.imports.length).toBeGreaterThan(0);
  expect(result.imports.length).toBeLessThan(1000);
});
