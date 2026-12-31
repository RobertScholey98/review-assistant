/** Which approved, unchanged consumers a later commit may have affected, read from real commits. */
import { join } from "node:path";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { Git } from "../src/core/git";
import { possibleImpacts, scanImpacts } from "../src/core/history/impacts";
import { Sources } from "../src/core/history/sources";
import type { Impact } from "../src/core/history/types";
import { Store } from "../src/core/store";
import type { Approval, ItemId, ProjectId, ReviewId } from "../src/core/types";
import { disposeTemps, git, makeRepo, tempDir } from "./helpers";

afterAll(disposeTemps);
const review = "abcd1234" as ReviewId;

it("keeps the next source readable across binary, missing, oversized and multi-batch inputs", async () => {
  const repo = makeRepo();
  repo.write("binary", "a\0b");
  repo.write("small", "λ\n");
  repo.write("large", "x".repeat(3 * 1024 * 1024));
  for (let n = 0; n < 9; n++) repo.write("source" + n, "text" + n);
  repo.commit("source sizes");
  const ids = await new Git().blobs(repo.root, repo.sha("HEAD"));
  const sources = new Sources(repo.root);
  const read = (path: string) => sources.text(ids.get(path)!);
  const missing = "0".repeat(ids.get("small")!.length);
  const mixed = await Promise.allSettled([read("binary"), sources.text(missing), read("small")]);
  expect(mixed).toMatchObject([
    { status: "fulfilled", value: null }, { status: "rejected" }, { status: "fulfilled", value: "λ\n" },
  ]);
  expect(await Promise.all([read("large"), read("small")])).toEqual([null, "λ\n"]);
  expect(await Promise.all(Array.from({length: 9}, (_, i) => read("source" + i))))
    .toEqual(Array.from({length: 9}, (_, i) => "text" + i));
});
type Files = Readonly<Record<string, string | null>>;

/** Items approved at one commit, each bound to the files it lists, then whatever is committed after. */
async function approved(files: Files, items: Readonly<Record<string, readonly string[]>>) {
  const repo = makeRepo();
  const reader = new Git();
  const store = new Store(join(tempDir("review-impact-"), "review.db"));
  onTestFinished(() => store.close());
  const write = (changes: Files) => {
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) git(repo.root, "rm", "-q", path);
      else repo.write(path, text);
    }
  };
  store.upsertProject({ id: "p" as ProjectId, repoGit: join(repo.root, ".git"), repoPath: repo.root, name: "p" }, "start");
  store.insertReview({ id: review, projectId: "p" as ProjectId, title: "Imports", base: "main", tip: "feature", createdAt: "start", settledAt: null });
  repo.write("base.md", "base\n");
  repo.commit("base");
  git(repo.root, "checkout", "-q", "-b", "feature");
  const read = async () => {
    const state = await reader.state(repo.root, "main", "feature");
    if (state.kind !== "ok") throw new Error(state.reason);
    const { mergeBase, tipSha } = state;
    return { git: state, files: await reader.changes(repo.root, mergeBase, tipSha), baseBlobs: await reader.blobs(repo.root, mergeBase), tipBlobs: await reader.blobs(repo.root, tipSha) };
  };
  const approve = async () => {
    const live = await read();
    for (const [item, paths] of Object.entries(items)) {
      store.decisions.record(review, live.git, "then", { kind: "item", item: item as ItemId, revision: 1, approved: true, bindings: paths.map((path) => ({ path, fingerprint: "x", anchors: [] })) },
        { read: { comparison: live.git, revision: 1, hash: item, token: item }, origin: undefined });
    }
  };
  const approval = { state: "approved" } as Approval;
  const listings = Object.keys(items).map((id) => ({ id: id as ItemId, title: "Item " + id, approval }));
  write(files);
  repo.commit("reviewed");
  await approve();
  return {
    repo, store, approve,
    async after(changes: Files) {
      write(changes);
      repo.commit("later");
      return this.impacts();
    },
    impacts: async () => possibleImpacts(store, reader, repo.root, review, await read(), listings),
    scan: async () => scanImpacts(store, reader, repo.root, review, await read(), listings),
  };
}

const reasons = (impacts: readonly Impact[]) => impacts.map((i) => [i.path, i.groups.map((g) => [g.reason, g.items.map((item) => item.id)])]);

describe("what counts as an import", () => {
  it("gives each dependency the names it is imported by, not those of the statement before it", async () => {
    const r = await approved({
      "hook.ts": "export const validate = 1;\n", "other.ts": "export const other = 1;\n",
      "page.tsx": 'import React from "react";\nimport {validate} from "./hook";\nimport { other as renamed } from "./other"\nexport const page = <p>Don\'t {validate}</p>;\n',
    }, { page: ["page.tsx"] });
    expect(reasons(await r.after({ "hook.ts": "export const validate = 2;\n", "other.ts": "export const other = 2;\n" })))
      .toEqual([["hook.ts", [["Imports validate", ["page"]]]], ["other.ts", [["Imports other", ["page"]]]]]);
  });

  it("puts two statements for one file into one reason", async () => {
    const r = await approved({ "hook.ts": "export const a = 1, b = 1;\n", "page.ts": 'import { b } from "./hook";\nimport { a } from "./hook.js";\n' }, { page: ["page.ts"] });
    expect(reasons(await r.after({ "hook.ts": "export const a = 2, b = 1;\n" }))).toEqual([["hook.ts", [["Imports a, b", ["page"]]]]]);
  });

  it("ignores comments, strings and imports of types alone", async () => {
    const r = await approved({
      "hook.ts": "export type Shape = { a: 1 };\nexport interface Props { b: 1 }\nexport const run = 1;\n",
      "comment.ts": '// import { run } from "./hook";\n/*\nimport { run } from "./hook";\n*/\nexport const a = 1;\n',
      "text.ts": 'export const a = `\nimport { run } from "./hook";\n`;\nexport const b = \'require("./hook")\';\n',
      "types.ts": 'import type { Shape } from "./hook";\nimport { type Props } from "./hook";\nexport type { Shape } from "./hook";\nexport let x: import("./hook").Props;\n',
      "untagged.ts": 'import { Shape, Props } from "./hook";\nexport let x: Shape & Props;\n',
      "mixed.ts": 'import { type Shape, run } from "./hook";\nexport let x: Shape = run;\n',
      "lazy.js": 'export const load = () => import("./hook");\n',
      "old.cjs": 'const { run } = require("./hook");\n',
    }, Object.fromEntries(["comment.ts", "text.ts", "types.ts", "untagged.ts", "mixed.ts", "lazy.js", "old.cjs"].map((f) => [f.split(".")[0], [f]])));
    const impacts = await r.after({ "hook.ts": "export type Shape = { a: 2 };\nexport interface Props { b: 2 }\nexport const run = 2;\n" });
    expect(reasons(impacts)).toEqual([["hook.ts", [["Directly imports hook.ts", ["lazy", "old"]], ["Imports run", ["mixed"]]]]]);
    expect(impacts[0]).not.toHaveProperty("notes");
    expect(impacts[0]?.incomplete).toBe(false);
  });

  it("reads the script of a component and not its markup", async () => {
    const r = await approved({
      "hook.ts": "export const run = 1;\n",
      "Page.vue": '<template><p>import { x } from "./hook"; it\'s text</p></template>\n<script setup lang="ts">\nimport { run } from "./hook";\n</script>\n',
    }, { page: ["Page.vue"] });
    expect(reasons(await r.after({ "hook.ts": "export const run = 2;\n" }))).toEqual([["hook.ts", [["Imports run", ["page"]]]]]);
  });
});

describe("where an import leads at each revision", () => {
  const page = 'import { load } from "./package";\nexport const page = load;\n';

  it("finds a new file that takes the place of an unchanged index", async () => {
    const r = await approved({ "package/index.ts": "export const load = 1;\n", "page.ts": page }, { page: ["page.ts"] });
    const impacts = await r.after({ "package.ts": "export const load = 2;\n" });
    expect(impacts).toMatchObject([{ path: "package.ts", previousPath: "package/index.ts", groups: [{ reason: "Imports load, now from package.ts instead of package/index.ts" }] }]);
    r.store.records.set(review, "impact", impacts[0]!.key + "/page", { reopen: false });
    expect(await r.impacts()).toEqual([]);
  });

  it("finds an index moved to a file, and a file that was removed", async () => {
    const r = await approved({ "package/index.ts": "export const load = 1;\n", "gone.ts": "export default 1;\n", "page.ts": page + 'import gone from "./gone";\n' }, { page: ["page.ts"] });
    expect(await r.after({ "package/index.ts": null, "package.ts": "export const load = 1;\n", "gone.ts": null })).toMatchObject([
      { path: "gone.ts", groups: [{ reason: "Imports gone, but the file was removed" }] },
      { path: "package.ts", previousPath: "package/index.ts" },
    ]);
  });

  it("follows aliases with each revision’s own configuration", async () => {
    const config = (dir: string) => `{\n  // Shared by the app\n  "extends": "./tsconfig.base.json",\n  "compilerOptions": { "paths": { "@/*": ["./${dir}/*"], "react": ["./vendor/react"], }, },\n}\n`;
    const files = { "tsconfig.base.json": '{ "compilerOptions": { "strict": true } }', "src/hook.ts": "export const run = 1;\n", "next/hook.ts": "export const run = 1;\n", "src/pages/page.ts": 'import { run } from "@/hook";\nimport fs from "node:fs";\n' };
    const edited = await approved({ ...files, "tsconfig.json": config("src") }, { page: ["src/pages/page.ts"] });
    const impacts = await edited.after({ "src/hook.ts": "export const run = 2;\n" });
    expect(reasons(impacts)).toEqual([["src/hook.ts", [["Imports run", ["page"]]]]]);
    expect(impacts[0]?.incomplete).toBe(false);
    const moved = await approved({ ...files, "tsconfig.json": config("src") }, { page: ["src/pages/page.ts"] });
    expect(await moved.after({ "tsconfig.json": config("next") })).toMatchObject([{ path: "next/hook.ts", previousPath: "src/hook.ts" }]);
  });

  it("follows referenced projects, package imports and workspace packages", async () => {
    const r = await approved({
      "tsconfig.json": '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
      "tsconfig.app.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["app/*"] } } }',
      "package.json": '{ "name": "root", "imports": { "#tools/*": "./tools/*.ts" } }',
      "libs/shared/package.json": '{ "name": "@acme/shared", "exports": { "./dates": { "types": "./src/dates.ts", "import": "./src/dates.ts" } } }',
      "app/one.ts": "export const one = 1;\n", "tools/two.ts": "export const two = 1;\n", "libs/shared/src/dates.ts": "export const three = 1;\n",
      "page.ts": 'import { one } from "~/one";\nimport { two } from "#tools/two";\nimport { three } from "@acme/shared/dates";\n',
    }, { page: ["page.ts"] });
    const impacts = await r.after({ "app/one.ts": "export const one = 2;\n", "tools/two.ts": "export const two = 2;\n", "libs/shared/src/dates.ts": "export const three = 2;\n" });
    expect(impacts.map((i) => [i.path, i.groups[0]?.reason, i.incomplete])).toEqual([
      ["app/one.ts", "Imports one", false], ["libs/shared/src/dates.ts", "Imports three", false], ["tools/two.ts", "Imports two", false],
    ]);
  });
});

describe("files that only pass an import on", () => {
  const files = {
    "ui/index.ts": 'export * from "./button";\nexport * from "./table";\nexport { default as Chart } from "./chart";\nimport { hidden } from "./hidden";\nexport { hidden as shown };\n',
    "ui/button.ts": "export const Button = 1;\n", "ui/table.ts": 'export * from "./rows";\n', "ui/rows.ts": "export function Rows() {}\n",
    "ui/chart.ts": "export default 1;\n", "ui/hidden.ts": "export const hidden = 1;\n",
    "a.ts": 'import { Button } from "./ui";\n', "b.ts": 'import { Rows } from "./ui";\n', "c.ts": 'import { Chart, shown } from "./ui";\n', "d.ts": 'import * as ui from "./ui";\n',
  };
  const items = { a: ["a.ts"], b: ["b.ts"], c: ["c.ts"], d: ["d.ts"] };

  it("names the barrel and reaches only consumers of the changed name", async () => {
    const r = await approved(files, items);
    const impacts = await r.after({ "ui/rows.ts": "export function Rows() { return 1; }\n" });
    expect(reasons(impacts)).toEqual([["ui/rows.ts", [["Imports Rows through ui/index.ts and ui/table.ts", ["b"]], ["Uses rows.ts through ui/index.ts and ui/table.ts", ["d"]]]]]);
    expect(impacts[0]?.groups[0]?.via).toEqual(["ui/index.ts", "ui/table.ts"]);
    const next = await r.after({ "ui/chart.ts": "export default 2;\n", "ui/hidden.ts": "export const hidden = 2;\n" });
    expect(next.filter((i) => i.path !== "ui/rows.ts").map((i) => [i.path, i.groups[0]?.reason, i.groups[0]?.items.map((x) => x.id)])).toEqual([
      ["ui/chart.ts", "Imports Chart through ui/index.ts", ["c"]], ["ui/hidden.ts", "Imports shown through ui/index.ts", ["c"]],
    ]);
  });

  it("prefers a direct import to a longer way round, and survives a cycle", async () => {
    const r = await approved({
      "index.ts": 'export * from "./hook";\nexport * from "./loop";\n', "loop.ts": 'export * from "./index";\n', "hook.ts": "export const run = 1;\n",
      "page.ts": 'import { run } from "./index";\nimport { run as again } from "./hook";\n',
    }, { page: ["page.ts"] });
    expect(reasons(await r.after({ "hook.ts": "export const run = 2;\n" }))).toEqual([["hook.ts", [["Imports run", ["page"]]]]]);
  });
});

describe("decisions and limits", () => {
  it("leaves every approval as it was and reads nothing into unrelated or directly reviewed files", async () => {
    const r = await approved({ "hook.ts": "export const run = 1;\n", "a.ts": 'import { run } from "./hook";\n', "b.ts": 'import { run } from "./hook";\n' }, { a: ["a.ts"], both: ["b.ts", "hook.ts"] });
    expect(await r.after({ "readme.md": "hello\n" })).toEqual([]);
    expect(reasons(await r.after({ "hook.ts": "export const run = 2;\n" }))).toEqual([["hook.ts", [["Imports run", ["a"]]]]]);
    expect([...r.store.decisions.latest(review, "item").values()].map((d) => d.approved)).toEqual([true, true]);
    await r.approve();
    expect(await r.impacts()).toEqual([]);
  });

  it("says why a scan is incomplete, even when it found nothing", async () => {
    const r = await approved({
      "hook.ts": "export const run = 1;\n", "a.ts": 'import { run } from "./hook";\nimport x from "@/nowhere";\nimport "./generated";\nexport const f = (n: string) => import("./" + n);\n',
      "broken.ts": "export const = {\n",
    }, { a: ["a.ts"], broken: ["broken.ts"] });
    expect(await r.after({ "readme.md": "hello\n" })).toEqual([]);
    const notes = ["Some path aliases could not be resolved.", "Some imports are only decided when the code runs.", "Some local imports name files that aren’t in the repository.", "Some source files could not be read."];
    expect(await r.scan()).toEqual({ impacts: [], notes });
    expect(await r.after({ "hook.ts": "export const run = 2;\n" })).toMatchObject([{ incomplete: true, notes }]);
  });

  it("gives the same answer twice on a large migration without reading it again", { timeout: 120_000 }, async () => {
    const pages = Array.from({ length: 600 }, (_, i) => "pages/p" + i + ".tsx");
    const r = await approved({ "hook.ts": "export const run = 1;\n", ...Object.fromEntries(pages.map((p, i) => [p, 'import { run } from "../hook";\nexport const n = ' + i + ";\n"])) },
      Object.fromEntries(pages.map((p, i) => ["p" + i, [p]])));
    const first = await r.after({ "hook.ts": "export const run = 2;\n" });
    expect(first[0]?.groups.map((g) => g.items.length)).toEqual([600]);
    const at = performance.now();
    expect((await r.impacts())[0]?.token).toBe(first[0]?.token);
    expect(performance.now() - at).toBeLessThan(2_000);
  });
});

describe("H10 · shared colour, independent decisions",()=>{
  it("groups changed, removed and unchanged controls and warns about the cascade",async()=>{
    const r=await approved({
      "tokens.css":":root { --input-border: #777; --other: blue; }",
      "button.css":"button { border-color: var(--input-border); }",
      "old.css":"select { color: var(--input-border); }",
      "input.css":"input { border-color:var(--input-border); }",
      "paper.css":"body { color: var(--other); }",
    },{button:["button.css"],paper:["paper.css"],select:["old.css"]});
    const later=await r.after({
      "tokens.css":":root { --input-border: #bbb; --other: blue; }",
      "button.css":"/* unrelated */\nbutton { border-color: var(--input-border); }",
      "old.css":null,
    });
    const token=later.find(i=>i.since!==r.repo.sha("main") && i.property==="--input-border")!;
    expect(token.groups[0]?.files).toEqual(["button.css","input.css","old.css"]);
    expect(token.groups[0]?.items.map(i=>i.id)).toEqual(["button","select"]);
    expect(token.notes?.join(" ")).toMatch(/cascade/);
    expect(token.incomplete).toBe(true);
    r.store.records.set(review,"impact",token.key+"/checked",{at:"then",reopen:false});
    expect((await r.impacts()).some(i=>i.key===token.key)).toBe(false);
    expect((await r.after({"button.css":"button:hover { color: var(--input-border); }"})).some(i=>i.property==="--input-border")).toBe(true);
  });

  it("checks imports on changed consumers when the approved range survived",async()=>{
    const r=await approved({"a.ts":"export const c=2","b.ts":'import { c } from "./a"; use(c);'}, {button:["b.ts"]});
    const later=await r.after({"a.ts":"export const c=3","b.ts":'import { c } from "./a"; use(c);\n// unrelated'});
    expect(later.map(i=>i.path)).toContain("a.ts");
  });
});
