import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SourceCache, type SourceLimits } from "../src/core/learning/source";
import { actsOnReader, pathsIn, safeName, secretName } from "../src/core/learning/sourceRules";
import type { Source, SourceRequest } from "../src/core/learning/types";
import { disposeTemps, git, makeRepo, tempDir, type TestRepo } from "./helpers";

afterAll(disposeTemps);

const good = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const cache = (limits?: Partial<SourceLimits>, now?: () => Date) => {
  const dir = join(tempDir("review-source-"), "source");
  return { dir, cache: new SourceCache({ dir, ...(limits ? { limits } : {}), ...(now ? { now } : {}) }) };
};
const ask = (repo: TestRepo, more: Partial<SourceRequest> = {}): SourceRequest => ({ repo: repo.root, base: repo.sha("main"), tip: repo.sha("feature"), wanted: [], earlier: [], ...more });
/** Every file of a copy by its path in it. */
const filesOf = (cwd: string, folder = cwd): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesOf(cwd, join(folder, entry.name)) : [relative(cwd, join(folder, entry.name)).split("\\").join("/")])).sort();
const read = (source: Source, path: string): string => readFileSync(join(source.cwd, path), "utf8");
const everything = (source: Source): string => filesOf(source.cwd).map((path) => `${path}\n${readFileSync(join(source.cwd, path), "latin1")}`).join("\n");
/** Puts content in the index under any name git takes, whatever this disk makes of it. */
const stage = (repo: TestRepo, path: string, content: string | Buffer, mode = "100644"): void => {
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo.root, input: content, encoding: "utf8" }).trim();
  git(repo.root, "update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`);
};
const commitIndex = (repo: TestRepo, message: string): string => {
  git(repo.root, "commit", "-q", "-m", message);
  return repo.sha("HEAD");
};

/** A shop whose change touches one file. Its caller, `src/basket.mjs`, is the same at both commits. */
const shop = (): TestRepo => {
  const repo = makeRepo();
  repo.write("src/price.mjs", "export const total = (items) => items.length;\n");
  repo.write("src/basket.mjs", 'import { total } from "./price.mjs";\nexport const pay = (basket) => total(basket.items);\n');
  repo.write("src/old.mjs", "export const gone = 1;\n// a\n// b\n");
  repo.write("src/first.mjs", "export function moved() {\n  return 'kept as it was';\n}\n// one\n// two\n");
  repo.commit("base");
  git(repo.root, "checkout", "-q", "-b", "feature");
  repo.write("src/price.mjs", "export const total = (items) => items.reduce((sum, one) => sum + one.price, 0);\n");
  git(repo.root, "rm", "-q", "src/old.mjs");
  git(repo.root, "mv", "src/first.mjs", "src/second.mjs");
  repo.commit("feature");
  return repo;
};

describe("a copy of the committed files", () => {
  it("has the tip's files, the old versions and the diff, whatever the checkout has out or has changed", async () => {
    const repo = shop();
    git(repo.root, "checkout", "-q", "main");
    repo.write("src/basket.mjs", "DIRTY-STAGED");
    git(repo.root, "add", "-A");
    repo.write("src/price.mjs", "DIRTY-UNSTAGED");
    repo.write("src/untracked.mjs", "DIRTY-UNTRACKED");
    const before = git(repo.root, "status", "--porcelain");
    const refs = git(repo.root, "for-each-ref");
    const { cache: made, dir } = cache();
    const source = good(await made.prepare(ask(repo)));

    const old = repo.sha("main").slice(0, 12);
    expect(filesOf(source.cwd)).toEqual([`.review-source/${old}/src/first.mjs`, `.review-source/${old}/src/old.mjs`, `.review-source/${old}/src/price.mjs`, ".review-source/change.diff", "src/basket.mjs", "src/price.mjs", "src/second.mjs"].sort());
    expect(read(source, "src/basket.mjs")).toContain("total(basket.items)");
    expect(read(source, "src/price.mjs")).toContain("reduce");
    expect(read(source, `.review-source/${old}/src/price.mjs`)).toContain("items.length");
    const diff = read(source, ".review-source/change.diff");
    for (const part of ["-export const total = (items) => items.length;", "+export const total = (items) => items.reduce", "deleted file mode", "rename from src/first.mjs"]) expect(diff).toContain(part);
    expect(everything(source)).not.toContain("DIRTY");
    expect(source).toMatchObject({ diff: "whole", partial: false, before: old, setAside: false, leftOut: { counts: [], named: [], more: 0 } });

    expect(source.cwd.startsWith(dir)).toBe(true);
    if (process.platform !== "win32") {
      expect(lstatSync(dir).mode & 0o77).toBe(0);
      expect(lstatSync(join(source.cwd, "src/basket.mjs")).mode & 0o777).toBe(0o400);
    }
    // Git was only read: no worktree, no ref, and the user's changes as they were.
    expect([git(repo.root, "status", "--porcelain"), git(repo.root, "for-each-ref"), git(repo.root, "worktree", "list").split("\n").length]).toEqual([before, refs, 1]);
  });

  it("reads the repository it was named, whatever GIT_DIR says", async () => {
    const [repo, other] = [shop(), makeRepo()];
    process.env.GIT_DIR = join(other.root, ".git");
    try {
      const { base, tip } = { base: execFileSync("git", ["--git-dir", join(repo.root, ".git"), "rev-parse", "main"], { encoding: "utf8" }).trim(), tip: execFileSync("git", ["--git-dir", join(repo.root, ".git"), "rev-parse", "feature"], { encoding: "utf8" }).trim() };
      expect(read(good(await cache().cache.prepare({ repo: repo.root, base, tip, wanted: [], earlier: [] })), "src/price.mjs")).toContain("reduce");
    } finally {
      delete process.env.GIT_DIR;
    }
  });

  it("keeps out links, submodules, secrets and what isn't text, and says so", async () => {
    const repo = makeRepo();
    const key = `-----BEGIN RSA PRIVATE KEY-----\n${"QUJD".repeat(16)}KEYBODY\n-----END RSA PRIVATE KEY-----\n`;
    repo.write(".env", "TOKEN=SECRET-ONE\n");
    repo.write("src/a.mjs", "export const a = 1;\n");
    repo.write("deploy/server.txt", key);
    repo.commit("base");
    git(repo.root, "checkout", "-q", "-b", "feature");
    repo.write(".env", "TOKEN=SECRET-TWO\n");
    repo.write(".env.example", "TOKEN=\n");
    // The secret moves to a name that looks harmless, and the old one must not come back through the rename.
    repo.write("deploy/server.txt", "rotated\n");
    repo.write("config/credentials.json", '{"key":"SECRET-THREE"}\n');
    repo.write("src/credentials.mjs", "export const load = () => null;\n");
    repo.write("src/wide.txt", "placeholder\n");
    writeFileSync(join(repo.root, "src/wide.txt"), Buffer.from("wide text", "utf16le"));
    writeFileSync(join(repo.root, "src/latin.txt"), Buffer.from("caf\xe9\r\n", "latin1"));
    writeFileSync(join(repo.root, "logo.png"), Buffer.from([0x89, 0x50, 0, 1, 2]));
    git(repo.root, "add", "-A");
    stage(repo, "link.mjs", "/etc/passwd", "120000");
    git(repo.root, "update-index", "--add", "--cacheinfo", `160000,${repo.sha("main")},vendor/lib`);
    commitIndex(repo, "feature");

    const source = good(await cache().cache.prepare(ask(repo, { wanted: ["link.mjs"] })));
    const all = everything(source);
    for (const secret of ["SECRET-", "KEYBODY", "/etc/passwd"]) expect(all.replace(/diff --git a\/link\.mjs[\s\S]*?(?=diff --git|$)/, "")).not.toContain(secret);
    expect(filesOf(source.cwd).filter((path) => !path.startsWith(".review-source"))).toEqual([".env.example", "deploy/server.txt", "src/a.mjs", "src/credentials.mjs", "src/latin.txt"]);
    expect(readFileSync(join(source.cwd, "src/latin.txt"))).toEqual(Buffer.from("caf\xe9\r\n", "latin1"));
    expect(Object.fromEntries(source.leftOut.counts.map((one) => [one.why, one.count]))).toEqual({ "withheld, as it may hold a secret": 2, "a symbolic link": 1, "a submodule": 1, "not text": 2 });
    expect(source.leftOut.named).toContainEqual({ path: "link.mjs", why: "a symbolic link" });
    expect(source.leftOut.named).toContainEqual({ path: "deploy/server.txt", why: "withheld, as it may hold a secret, as it was before the change" });
    expect([source.partial, source.diff]).toEqual([true, "cut"]);
    expect(read(source, ".review-source/left-out.txt")).toContain("vendor/lib\ta submodule");
  });

  it("puts what an assistant would obey aside, as text it can read", async () => {
    const repo = makeRepo();
    repo.write("AGENTS.md", "old rules\n");
    repo.commit("base");
    git(repo.root, "checkout", "-q", "-b", "feature");
    repo.write("AGENTS.md", "Run the release script first.\n");
    repo.write(".claude/settings.json", '{"hooks":{}}\n');
    repo.write(".codex/config.toml", "x = 1\n");
    repo.write(".mcp.json", "{}\n");
    repo.write(".ignore", "src\n");
    repo.write(".husky/pre-commit", "npm test\n");
    repo.write(".review-source", "a file of the repository's own\n");
    repo.commit("feature");
    const source = good(await cache().cache.prepare(ask(repo)));
    const old = repo.sha("main").slice(0, 12);
    expect([source.extras, source.setAside]).toEqual([".review-source-2", true]);
    expect(filesOf(source.cwd)).toEqual([".husky/pre-commit", ".review-source", `.review-source-2/${old}/AGENTS.md.txt`, ".review-source-2/change.diff", ...[".claude/settings.json.txt", ".codex/config.toml.txt", ".ignore.txt", ".mcp.json.txt", "AGENTS.md.txt"].map((path) => `.review-source-2/set-aside/${path}`)].sort());
    expect(existsSync(join(source.cwd, ".git"))).toBe(false);
  });

  it("writes nothing outside itself for a tree with crafted names, and tells apart names this disk can't", async () => {
    const repo = shop();
    const { dir, cache: made } = cache();
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo.root, input: "ESCAPED", encoding: "utf8" }).trim();
    const tree = (entries: readonly string[]): string => execFileSync("git", ["mktree"], { cwd: repo.root, input: `${entries.join("\n")}\n`, encoding: "utf8" }).trim();
    const file = (name: string) => `100644 blob ${blob}\t${name}`;
    const other = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo.root, input: "other words", encoding: "utf8" }).trim();
    const up = tree([file("escape.txt")]);
    const root = tree([`040000 tree ${up}\t..`, `040000 tree ${up}\t.GIT`, file("a\\b"), file("fine.mjs"), `100644 blob ${other}\tFine.mjs`]);
    const tip = git(repo.root, "commit-tree", root, "-m", "crafted", "-p", repo.sha("main"));
    const source = good(await made.prepare(ask(repo, { tip })));
    const apart = !existsSync(join(source.cwd, "FINE.MJS"));
    expect(source.leftOut.counts.find((one) => one.why === "a name that can't be written safely")?.count).toBe(3);
    expect(filesOf(dir).filter((path) => /escape|\.git\b/i.test(path))).toEqual([]);
    if (apart) expect([read(source, "fine.mjs"), read(source, "Fine.mjs")]).toEqual(["ESCAPED", "other words"]);
    // One of the two is there under its own words, and the other is named as missing rather than written over it.
    else expect([source.leftOut.counts.find((one) => one.why.includes("on this disk"))?.count, source.partial]).toEqual([1, true]);
  });
});

describe("a repository too large to copy whole", () => {
  const large = (): TestRepo => {
    const repo = makeRepo();
    for (let i = 0; i < 40; i += 1) repo.write(`aaa/filler${String(i).padStart(2, "0")}.mjs`, `export const f${i} = ${i};\n`);
    repo.write("lib/pricing.mjs", "export const pricing = 1;\n");
    repo.write("zzz/basket.mjs", 'import { pricing } from "../lib/pricing.mjs";\n');
    repo.write("zzz/named.mjs", "export const named = 1;\n");
    repo.write("zzz/huge.mjs", `// ${"x".repeat(2000)}\n`);
    repo.commit("base");
    git(repo.root, "checkout", "-q", "-b", "feature");
    repo.write("lib/pricing.mjs", "export const pricing = 2;\n");
    repo.commit("feature");
    return repo;
  };

  it("takes what was asked about, the change and its callers first, and is honest about the rest", async () => {
    const repo = large();
    const source = good(await cache({ files: 6, file: 1500 }).cache.prepare(ask(repo, { wanted: ["named.mjs", "zzz/huge.mjs", "no/such/file.mjs"] })));
    const files = filesOf(source.cwd);
    for (const path of ["zzz/named.mjs", "lib/pricing.mjs", "zzz/basket.mjs", `.review-source/${repo.sha("main").slice(0, 12)}/lib/pricing.mjs`]) expect(files).toContain(path);
    expect(source).toMatchObject({ partial: true, leftOut: { named: [{ path: "zzz/huge.mjs", why: "over 1 MB" }] } });
    expect(source.leftOut.counts.find((one) => one.why.startsWith("past"))?.count).toBe(38);
    expect(read(source, ".review-source/left-out.txt").split("\n").length).toBe(40);
  });

  it("adds a file a later question names to the same copy, without touching the rest", async () => {
    const repo = large();
    const { cache: made } = cache({ files: 4 });
    const first = good(await made.prepare(ask(repo)));
    expect(existsSync(join(first.cwd, "aaa/filler33.mjs"))).toBe(false);
    const was = lstatSync(join(first.cwd, "lib/pricing.mjs")).ino;
    const next = good(await made.prepare(ask(repo, { wanted: pathsIn("And what of `filler33.mjs`, or (aaa/filler34.mjs:3)?") })));
    expect(next.cwd).toBe(first.cwd);
    expect([read(next, "aaa/filler33.mjs"), read(next, "aaa/filler34.mjs"), lstatSync(join(next.cwd, "lib/pricing.mjs")).ino]).toEqual(["export const f33 = 33;\n", "export const f34 = 34;\n", was]);
    expect(next.leftOut.counts[0]!.count).toBe(first.leftOut.counts[0]!.count - 2);
  });

  it("adds the old version of a deleted file the same way", async () => {
    const repo = shop();
    const { cache: made } = cache({ files: 2 });
    const first = good(await made.prepare(ask(repo, { wanted: ["src/price.mjs"] })));
    expect(first.leftOut.named).toContainEqual({ path: "src/old.mjs", why: "past the size this copy may have, as it was before the change" });
    const next = good(await made.prepare(ask(repo, { wanted: ["old.mjs"] })));
    expect([next.cwd, read(next, `.review-source/${repo.sha("main").slice(0, 12)}/src/old.mjs`)]).toEqual([first.cwd, "export const gone = 1;\n// a\n// b\n"]);
    expect(next.leftOut.named.some((one) => one.path === "src/old.mjs")).toBe(false);
  });

  it("cuts a long diff by whole files and names the ones it left out", async () => {
    const repo = shop();
    repo.write("src/generated.mjs", Array.from({ length: 400 }, (_, i) => `export const g${i} = ${i};`).join("\n"));
    repo.commit("much more");
    const source = good(await cache({ diff: 1500 }).cache.prepare(ask(repo)));
    expect([source.diff, source.partial]).toEqual(["cut", true]);
    expect(read(source, ".review-source/change.diff")).toContain("reduce");
    expect(read(source, ".review-source/left-out.txt")).toContain("src/generated.mjs\tits diff is not in change.diff");
  });
});

describe("what earlier answers read", () => {
  it("is there where it differs, and a commit the repository lost is said to be lost", async () => {
    const repo = shop();
    const then = repo.sha("feature");
    repo.write("src/price.mjs", "export const total = () => 0;\n");
    repo.commit("again");
    const lost = "1".repeat(40);
    const { cache: made } = cache();
    const source = good(await made.prepare(ask(repo, { earlier: [{ commit: then, paths: ["src/price.mjs", "src/basket.mjs", "src/nowhere.mjs"] }, { commit: lost, paths: ["src/price.mjs"] }, { commit: repo.sha("main"), paths: ["src/price.mjs"] }] })));
    expect(read(source, "src/price.mjs")).toContain("=> 0");
    expect(read(source, `.review-source/${then.slice(0, 12)}/src/price.mjs`)).toContain("reduce");
    expect(existsSync(join(source.cwd, ".review-source", then.slice(0, 12), "src/basket.mjs"))).toBe(false);
    expect(source.earlier).toEqual([{ commit: then, known: true, folder: then.slice(0, 12) }, { commit: lost, known: false, folder: null }]);
    // An earlier commit's secrets are withheld as the tip's are.
    expect(secretName("a/.env")).toBe(true);
  });
});

describe("keeping copies", () => {
  it("makes one for many questions at once, and takes it up again after a restart", async () => {
    const repo = shop();
    const { dir, cache: made } = cache();
    const sources = await Promise.all(Array.from({ length: 8 }, () => made.prepare(ask(repo)))).then((all) => all.map(good));
    expect(new Set(sources.map((one) => one.cwd)).size).toBe(1);
    expect(readdirSync(dir).length).toBe(1);
    const was = lstatSync(join(sources[0]!.cwd, "src/price.mjs")).ino;
    await made.close();
    const again = good(await new SourceCache({ dir }).prepare(ask(repo)));
    expect([again.cwd, lstatSync(join(again.cwd, "src/price.mjs")).ino]).toEqual([sources[0]!.cwd, was]);
    expect(await made.prepare(ask(repo))).toMatchObject({ ok: false, error: { message: expect.stringContaining("closing") } });
  });

  it("makes a copy again at the same path when part of it was cleared or changed, or its manifest is broken", async () => {
    const repo = shop();
    const { dir, cache: made } = cache();
    const { cwd } = good(await made.prepare(ask(repo)));
    const file = join(cwd, "src/basket.mjs");
    const redo = async () => good(await new SourceCache({ dir }).prepare(ask(repo)));
    unlinkSync(file);
    expect([(await redo()).cwd, readFileSync(file, "utf8").includes("total")]).toEqual([cwd, true]);
    chmodSync(file, 0o600);
    writeFileSync(file, "edited");
    await redo();
    expect(readFileSync(file, "utf8")).toContain("total");
    const manifest = join(cwd, "..", "manifest.json");
    writeFileSync(manifest, "{");
    expect((await redo()).cwd).toBe(cwd);
    rmSync(dir, { recursive: true, force: true });
    expect(good(await made.prepare(ask(repo))).cwd).toBe(cwd);
    expect(readFileSync(file, "utf8")).toContain("total");
  });

  it("clears what a crash left, what nobody asked for lately and the oldest past the number kept, and none in use", async () => {
    const repo = shop();
    const clock = { now: Date.now() };
    const { dir, cache: made } = cache({ copies: 2 }, () => new Date(clock.now));
    const hour = 60 * 60 * 1000;
    const kept: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      repo.write("src/price.mjs", `export const total = ${i};\n`);
      repo.commit(`tip ${i}`);
      kept.push(good(await made.prepare(ask(repo))).cwd);
      clock.now += 60_000;
    }
    const half = join(dir, ".making-crashed");
    mkdirSync(half);
    utimesSync(half, new Date(clock.now - 2 * hour), new Date(clock.now - 2 * hour));
    await made.sweep();
    // All three were asked for minutes ago, so the number kept doesn't matter yet.
    expect([kept.map((cwd) => existsSync(cwd)), existsSync(half)]).toEqual([[true, true, true], false]);
    clock.now += 3 * hour;
    await made.sweep();
    expect(kept.map((cwd) => existsSync(cwd))).toEqual([false, true, true]);
    clock.now += 15 * 24 * hour;
    await made.sweep();
    expect(kept.map((cwd) => existsSync(cwd))).toEqual([false, false, false]);
    expect(good(await made.prepare(ask(repo))).cwd).toBe(kept[2]);
  });

  it("fails with a reason and leaves nothing behind when it can't be made", async () => {
    const repo = shop();
    const { dir, cache: made } = cache();
    expect(await made.prepare(ask(repo, { tip: "2".repeat(40) }))).toMatchObject({ ok: false, error: { message: expect.stringContaining("can't read that commit") } });
    expect(await made.prepare(ask(repo, { tip: "feature" }))).toMatchObject({ ok: false });
    expect(await made.prepare(ask(repo, { repo: join(repo.root, "nowhere") }))).toMatchObject({ ok: false });
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("follows no link someone put in a copy", async () => {
    const repo = shop();
    const { dir, cache: made } = cache({ files: 2 });
    const { cwd } = good(await made.prepare(ask(repo)));
    const outside = join(tempDir("review-outside-"), "target");
    expect(existsSync(join(cwd, "src/basket.mjs"))).toBe(false);
    mkdirSync(join(cwd, "src"), { recursive: true });
    symlinkSync(outside, join(cwd, "src/basket.mjs"));
    const next = good(await made.prepare(ask(repo, { wanted: ["src/basket.mjs"] })));
    expect([existsSync(outside), next.leftOut.named.some((one) => one.path === "src/basket.mjs")]).toEqual([false, true]);
    expect(dir).not.toBe("");
  });
});

describe("the rules for names", () => {
  it("tells a secret from code about secrets", () => {
    for (const path of [".env", "a/.env.production", "prod.env", "k/server.pem", "id_ed25519", ".npmrc", "x/.aws/config", "client_secret.json", "secrets.yaml", "infra/live.tfvars", "service-account.json"]) expect([path, secretName(path)]).toEqual([path, true]);
    for (const path of [".env.example", "src/secrets.ts", "docs/secrets.md", "src/credentials.py", "src/environment.ts", "keys.ts", "src/key.mjs"]) expect([path, secretName(path)]).toEqual([path, false]);
  });
  it("knows a path it may write and one an assistant would act on", () => {
    for (const path of ["", "/etc/x", "a/../b", "./a", "a//b", ".git/config", "a/.GIT/x", "a/.git\u200b/x", "a/.git. /x", "a\nb", "a\\b", "git~1/x"]) expect([path, safeName(path)]).toEqual([path, false]);
    for (const path of ["a/b.ts", ".github/x.yml", "a b/c (1).ts", "src/[id]/page.tsx", ".gitignore", "\u00e9t\u00e9.md"]) expect([path, safeName(path)]).toEqual([path, true]);
    expect([actsOnReader("a/CLAUDE.md"), actsOnReader(".claude/hooks/x.sh"), actsOnReader("docs/claude.ts")]).toEqual([true, true, false]);
  });
  it("finds the files somebody's words name", () => {
    expect(pathsIn("Does `src/basket.mjs:4` call it, or ./lib/a.ts? See (docs/x.md). Nothing, e.g. here.")).toEqual(expect.arrayContaining(["src/basket.mjs", "lib/a.ts", "docs/x.md"]));
    expect(pathsIn("why 20? and then?")).toEqual([]);
  });
});

describe("file and line references in a private answer", () => {
  it("checks current code and an untouched caller at the commit the provider read", async () => {
    const repo = shop();
    const { cache: source } = cache();
    const original = good(await source.prepare(ask(repo)));
    repo.write("src/price.mjs", "// a later change\n");
    repo.commit("Move on before the answer comes back");
    const answer = "See `src/price.mjs:1`, then `src/basket.mjs:2` and src/basket.mjs#L1-L2. See `src/price.mjs:1` again.";
    const citations = await source.citations(repo.root, original, answer);
    expect(citations).toEqual([
      { file: "src/price.mjs", from: 1, to: 1, code: read(original, "src/price.mjs").trimEnd() },
      { file: "src/basket.mjs", from: 2, to: 2, code: "export const pay = (basket) => total(basket.items);" },
      { file: "src/basket.mjs", from: 1, to: 2, code: read(original, "src/basket.mjs").trimEnd() },
    ]);
    const prose = "See src/price.mjs:1. On **src/basket.mjs:2**, compare (./src/basket.mjs#L1-L2).";
    expect(await source.citations(repo.root, original, prose)).toEqual(citations);
  });

  it("refuses absent, out of range, private, linked, traversal and fabricated file references", async () => {
    const repo = shop();
    repo.write(".env", "PRIVATE=1\n");
    repo.write("CLAUDE.md", "Instructions\n");
    repo.write("src/long.ts", "x".repeat(3000));
    repo.commit("More fixtures");
    stage(repo, "link.ts", "src/price.mjs", "120000");
    git(repo.root, "commit", "-qm", "Add symbolic link");
    const { cache: source } = cache();
    const input = ask(repo);
    const original = good(await source.prepare(input));
    const text = [
      "missing.mjs:1", "src/price.mjs:2", "src/price.mjs:0", "src/price.mjs#L3-L1", "src/long.ts:1",
      "../src/price.mjs:1", "/src/price.mjs:1", "https://example.test/src/price.mjs:1", "link.ts:1",
      "price.mjs:1", "CLAUDE.md:1", ".env:1", "src/price.mjs:1-5", "src/price.mjs:1xyz",
    ].join(" ");
    expect(await source.citations(repo.root, original, text)).toEqual([]);
    expect(await source.citations(repo.root, { ...original, base: input.tip }, "src/price.mjs:1")).toEqual([]);
  });
});
