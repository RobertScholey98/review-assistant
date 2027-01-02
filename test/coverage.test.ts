import { DatabaseSync } from "node:sqlite";
import { symlinkSync, unlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { Coverage, decisionToken } from "../src/core/coverage";
import { locateEvidence } from "../src/core/evidence";
import { DECISION_SCHEMA, DecisionHistory, type FileDecision, type FileMark, type ItemDecision, type ReviewedRevision } from "../src/core/decisions/history";
import { RECORD_SCHEMA } from "../src/core/sync/recordSchema";
import { openSource, commitSource } from "../src/core/decisions/editor";
import { fileIdentity, mapChanges, verifiedBlocks, type Comparison } from "../src/core/decisions/ranges";
import { Git } from "../src/core/git";
import { properties } from "../src/core/history/properties";
import { Sources } from "../src/core/history/sources";
import type { Excerpt, FileChange, ItemId, ReviewId } from "../src/core/types";
import { disposeTemps, git, makeRepo, type TestRepo } from "./helpers";

afterAll(disposeTemps);

const review = "r_8ch32s" as ReviewId;
const path = "screen #1 [main].ts";
const file: FileChange = { path, status: "modified", from: null, added: 5, removed: 5, binary: false };
const pair = (i: number, next = "changed"): Excerpt => ({ file: path, before: "field " + i, after: next + " " + i, caption: "Validation " + i });
const item = (name: string, ...excerpts: Excerpt[]) => ({
  row: { id: name as ItemId, revision: 1, hash: name }, content: { title: name, summary: "An example", files: [path], excerpts },
});
const reader = new Git();
async function read(repo: TestRepo) {
  const state = await reader.state(repo.root, "main", "feature");
  if (state.kind !== "ok") throw Error(state.reason);
  return {
    git: state, files: await reader.changes(repo.root, state.mergeBase, state.tipSha),
    baseBlobs: await reader.blobs(repo.root, state.mergeBase), tipBlobs: await reader.blobs(repo.root, state.tipSha),
  };
}

/** Stores a decision as a caller that sent no origin makes it on `git`: an item's hash here is its name, and a file's token its fingerprint. */
function record(history: DecisionHistory, git: ReviewedRevision, at: string, decision: FileDecision | ItemDecision): void {
  const hash = decision.kind === "file" ? decision.fingerprint : decision.item;
  const revision = decision.kind === "file" ? null : decision.revision;
  history.record(review, git, at, decision, { read: { comparison: git, revision, hash, token: hash }, origin: undefined });
}

function fixture() {
  const repo = makeRepo();
  const body = (label: string) => Array.from({ length: 5 }, (_, i) => label + " " + i + "\ncontext " + i + "\n").join("");
  repo.write(path, body("field"));
  repo.commit("before");
  git(repo.root, "checkout", "-q", "-b", "feature");
  const text = body("changed");
  repo.write(path, text);
  repo.commit("after");
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec("CREATE TABLE review(id TEXT PRIMARY KEY); INSERT INTO review VALUES ('" + review + "');" + DECISION_SCHEMA);
  RECORD_SCHEMA(db);
  const history = new DecisionHistory(db);
  const coverage = new Coverage(reader, history);
  return { repo, history, coverage, text };
}

describe("evidence-backed coverage", () => {
  it("finds a shared style using both verified diff sides and reads only uncached consumers", async () => {
    const { repo, coverage } = fixture();
    repo.write("palette.css", ":root { --coverage-accent: red; }\n");
    repo.write("button.css", "button { color: var(--coverage-accent); }\n");
    repo.commit("initial palette");
    git(repo.root, "branch", "-f", "main", "HEAD");
    repo.write("palette.css", ":root { --coverage-accent: blue; }");
    repo.commit("change accent");
    const live = await read(repo);
    await coverage.proof(repo.root, live, live.files.find(f => f.path === "palette.css")!);
    const sources = new Sources(repo.root);
    const calls: string[] = [];
    const original = sources.text.bind(sources);
    sources.text = sha => { calls.push(sha); return original(sha); };
    const result = await properties(sources, live.baseBlobs, live.tipBlobs, live.git.mergeBase, live.git.tipSha,
      new Map(), new Map(), (path, sha) => coverage.cachedSource(repo.root, live, path, sha));
    expect(result.impacts).toMatchObject([{ property: "--coverage-accent", groups: [{ files: ["button.css"] }] }]);
    expect(calls).toContain(live.tipBlobs.get("button.css"));
    expect(calls).not.toContain(live.baseBlobs.get("palette.css"));
    expect(calls).not.toContain(live.tipBlobs.get("palette.css"));
  });

  it("uses the full comparison for citations only when the reconstructed Git blob matches exactly", async () => {
    const { repo, history, text } = fixture();
    const noEnd = "no-ending.ts";
    const dos = "dos.ts";
    const bodies = [text, "\n// λ\nvalue()\n\nend()", "// λ\r\ndos()\r\n"];
    repo.write(noEnd, bodies[1]!);
    repo.write(dos, bodies[2]!);
    repo.commit("additional callers");
    const live = await read(repo);
    const files = [path, noEnd, dos];
    const excerpts = files.map((file, index) => ({
      file, before: null, after: ["changed 3", "value()", "dos()"][index]!, caption: "",
    }));
    const git = new Git();
    const fallback: string[] = [];
    git.text = (repo, blob) => {
      fallback.push(blob);
      return reader.text(repo, blob);
    };
    const coverage = new Coverage(git, history);
    const locations = () => locateEvidence({ files, tests: [], excerpts }, live.git.tipSha, live.tipBlobs,
      (blob, path) => coverage.citedSource(repo.root, live, path, blob));
    const cold = await locations();
    expect(cold.lines).toEqual([7, 3, 2]);
    expect(fallback.splice(0)).toHaveLength(3);
    for (const file of live.files) await coverage.proof(repo.root, live, file);
    expect(await locations()).toEqual(cold);
    // Normalised diff rows cannot restore CRLF exactly.
    expect(fallback.splice(0)).toEqual([live.tipBlobs.get(dos)]);
    const earlier = live.baseBlobs.get(path)!;
    expect(coverage.cachedSource(repo.root, live, path, earlier)).toBe(text.replaceAll("changed", "field"));
    expect(coverage.cachedSource(repo.root, live, dos, live.tipBlobs.get(dos)!)).toBeNull();
    expect(await coverage.citedSource(repo.root, live, path, earlier)).toBe(text.replaceAll("changed", "field"));
    expect(fallback.splice(0)).toEqual([earlier]);
    // A truncated diff can make a repeated quote look unique. Always return
    // the committed text even if the incomplete hunk looks plausible.
    const partial = new Coverage(git, history);
    git.diff = async () => "@@ -1 +1 @@\n-field 3\n+changed 3\n";
    await partial.proof(repo.root, live, live.files.find(f => f.path === path)!);
    expect(partial.cachedSource(repo.root, live, path, earlier)).toBeNull();
    expect(await partial.citedSource(repo.root, live, path, live.tipBlobs.get(path)!)).toBe(text);
    expect(fallback).toEqual([live.tipBlobs.get(path)]);
  });

  it("reuses evidence across a large migration while decisions, documents and individual blobs change", async () => {
    const { history } = fixture();
    const files = Array.from({ length: 1204 }, (_, i) => ({ ...file, path: "src/screen-" + i + ".ts" }));
    const items = files.map(({ path }) => ({
      row: { id: path as ItemId, revision: 1, hash: path },
      content: { title: path, summary: "", files: [path], excerpts: [{ file: path, before: "old", after: "new", caption: path }] },
    }));
    const git = { kind: "ok", baseSha: "from", mergeBase: "from", tipSha: "to" } as const;
    const tipBlobs = new Map(files.map(f => [f.path, "b" + f.path]));
    const live = { git, files, baseBlobs: new Map(files.map(f => [f.path, "a" + f.path])), tipBlobs };
    const reads: string[] = [];
    const reader = new Git();
    reader.diffBatch = async () => new Map();
    reader.diff = async (_root, _from, _to, path) => {
      reads.push(path);
      if (tipBlobs.get(path) === "unavailable") throw Error("read failed");
      return "@@ -1 +1 @@\n-old\n+" + (tipBlobs.get(path) === "changed" ? "moved" : "new") + "\n";
    };
    const coverage = new Coverage(reader, history);
    const readAll = () => coverage.files("demo", review, live, items, []);
    const first = files[0]!;
    expect([...(await readAll()).values()].every(f => f.total === 1 && !f.unmapped)).toBe(true);
    expect(reads.splice(0)).toHaveLength(files.length);
    expect((await readAll()).get(first.path)?.gaps).toEqual([]);
    expect(reads).toHaveLength(0);
    const proof = await coverage.proof("demo", live, first);
    record(history, git, "now", coverage.manual(proof, "all")!);
    items[0]!.row.hash = "different";
    items[0]!.content.excerpts[0]!.after = "unrelated";
    expect((await readAll()).get(first.path)).toMatchObject({ approved: true, unmapped: true, gaps: [0] });
    tipBlobs.set(first.path, "changed");
    expect((await readAll()).get(first.path)).toMatchObject({ approved: false, changed: true, covered: 0 });
    const other = files[1]!.path;
    tipBlobs.set(other, "unavailable");
    expect((await readAll()).get(other)?.total).toBeNull();
    expect((await readAll()).get(other)?.total).toBeNull();
    expect(reads.filter(p => p === other)).toHaveLength(2);
    expect(reads.every(p => p === other || p === first.path)).toBe(true);
  });

  it("unions overlapping excerpts once, preserves a gap and keeps behaviour decisions independent of file undo", async () => {
    const { repo, history, coverage } = fixture();
    const live = await read(repo);
    const items = [item("first", pair(0), pair(1)), item("second", pair(1), pair(2), pair(3))];
    const proof = await coverage.proof(repo.root, live, file);
    const check = async () => (await coverage.files(repo.root, review, live, items, [])).get(path);
    expect(proof.map.blocks).toHaveLength(5);
    expect(coverage.manual(proof, [5])).toBeNull();
    expect(coverage.manual(proof, [3, 3])).toBeNull();
    record(history, live.git, "start", coverage.manual(proof, "all")!);
    expect(history.latest(review, "item").size).toBe(0);
    record(history, live.git, "undo", coverage.manual(proof, [])!);
    for (const entry of items) {
      const { files, decision } = await coverage.approve(repo.root, review, live, entry);
      record(history, live.git, entry.row.id, decision);
      for (const f of files) record(history, live.git, entry.row.id, f);
    }
    expect(await check()).toMatchObject({ gaps: [4], covered: 4, total: 5, selection: [0, 1, 2, 3], approved: false });
    expect((await check())?.matches).toEqual([{ item: "first", blocks: [0, 1] }, { item: "second", blocks: [1, 2, 3] }]);
    const relabelled = items.map(entry => ({ ...entry, row: { ...entry.row, id: (entry.row.id + "-new") as ItemId } }));
    expect((await coverage.files(repo.root, review, live, relabelled, [])).get(path)?.matches?.map(m => m.item))
      .toEqual(["first-new", "second-new"]);
    const annotations = coverage.annotations(proof, live, items, new Map());
    expect(annotations.filter((a) => a.block === 1).map((a) => a.item)).toEqual(["first", "second"]);
    record(history, live.git, "whole", coverage.manual(proof, "all")!);
    expect(await check()).toMatchObject({ approved: true });
    record(history, live.git, "undo-1", coverage.manual(proof, [0, 2, 3, 4])!);
    expect(history.latest(review, "item").size).toEqual(2);
    expect(await check()).toMatchObject({ selection: [0, 2, 3, 4], approved: false });
    expect(history.history(review, "file", path).map((h) => h.at)).toEqual(["undo-1", "whole", "second", "first", "undo", "start"]);
  });

  it("retains shifted ranges, withdraws a removed approval and refuses to auto-renew an entire file", async () => {
    const { repo, history, coverage, text } = fixture();
    const live = await read(repo);
    const initial = await coverage.proof(repo.root, live, file);
    const entry = item("one", pair(1));
    const { decision } = await coverage.approve(repo.root, review, live, entry);
    record(history, live.git, "whole", coverage.manual(initial, "all")!);
    repo.write(path, text.replace("changed 0", "longer\nchange").replace("changed 3", "field 3"));
    repo.commit("move and remove");
    const next = await read(repo);
    const check = async () => (await coverage.files(repo.root, review, await read(repo), [entry], [])).get(path);
    expect(await check()).toMatchObject({ selection: [1, 2, 3], changed: true, approved: false, total: 4 });
    expect(await coverage.stillApproved(repo.root, next, entry, { ...decision, comparison: live.git }, false)).toBe(true);
    expect(decisionToken(live, entry.row)).not.toBe(decisionToken(next, entry.row));
    repo.write(path, text.replace("changed 1", "field 1"));
    repo.commit("remove the reviewed behaviour");
    expect(await check()).toMatchObject({ covered: 4, total: 4, changed: true, approved: false });
    expect(await coverage.stillApproved(repo.root, await read(repo), entry, { ...decision, comparison: live.git }, false)).toBe(false);
    const base = repo.worktree("main");
    repo.write(path, "new base\n", base);
    repo.commit("changed baseline", base);
    const other = await read(repo);
    expect(fileIdentity(file, other)).toEqual(fileIdentity(file, await read(repo)));
    expect(decisionToken(other, entry.row)).not.toEqual(decisionToken(live, entry.row));
    git(repo.root, "checkout", "--quiet", "-b", "rewritten", "main");
    repo.write(path, text);
    repo.commit("repeat the same tip on another base");
    git(repo.root, "branch", "-f", "feature", "rewritten");
    expect(await check()).toMatchObject({ approved: false, changed: true, covered: 0 });
  });

  it("finds the changes a stored selection checked by what they say, never by their numbers alone, though the file is the same", async () => {
    const { repo, history, coverage } = fixture();
    const live = await read(repo);
    const entry = item("one", pair(1));
    const proof = await coverage.proof(repo.root, live, file);
    const checked = coverage.manual(proof, [1])!;
    const check = async () => (await coverage.files(repo.root, review, live, [entry], [])).get(path);
    const marks = () => coverage.workspace(repo.root, review, live, []);
    // The same file can be divided into changes in another way, by another version of Git for one. The second change is then the fourth.
    record(history, live.git, "renumbered", { ...checked, value: [3] });
    expect(await check()).toMatchObject({ selection: [1], covered: 1, total: 5, approved: false, changed: false });
    expect(await marks()).toEqual([{ kind: "file", path, fingerprint: proof.version, value: [1] }]);
    const toggle = (previous: number[], value: number[], block: number) => coverage.decide(review, proof, { kind: "file", path, fingerprint: proof.version, previous, value, block }, () => undefined);
    expect(toggle([1], [1, 2], 2)).toMatchObject({ ok: true, decision: { value: [1, 2] } });
    expect(toggle([], [3], 3)).toMatchObject({ ok: true, decision: { value: [1, 3] } });
    expect(toggle([3], [], 3)).toEqual({ ok: false, why: "conflict" });
    // Divided so that no change is the one that was checked, nothing stays checked.
    record(history, live.git, "divided anew", { ...checked, value: [0], anchors: ["a change this file is no longer divided into"] });
    expect(await check()).toMatchObject({ selection: [], covered: 0, approved: false });
    expect(await marks()).toEqual([]);
    expect((await coverage.approve(repo.root, review, live, entry)).files[0]!.value).toEqual([1]);
    // All of a file is all of it, however it is divided.
    record(history, live.git, "whole", { ...coverage.manual(proof, "all")!, anchors: [] });
    expect(await check()).toMatchObject({ selection: "all", approved: true });
  });

  it("keeps no selection from before decisions were stored whose numbers the file no longer has, and still takes an approval", async () => {
    const { repo, history, coverage } = fixture();
    const live = await read(repo);
    const entry = item("one", pair(1));
    const proof = await coverage.proof(repo.root, live, file);
    const kept = (...value: number[]): FileMark => ({ kind: "file", path, fingerprint: proof.version, value });
    const standing = async (mark: FileMark) => (await coverage.files(repo.root, review, live, [entry], [mark])).get(path);
    // Such a mark has only numbers, and the same file can be divided into fewer changes since.
    const gone = kept(0, 1, 2, 3, 5);
    expect(await standing(kept(0, 2))).toMatchObject({ selection: [0, 2], covered: 2, approved: false });
    expect(await standing(gone)).toMatchObject({ selection: [], covered: 0, total: 5, approved: false });
    expect(await coverage.workspace(repo.root, review, live, [kept(0, 2)])).toEqual([kept(0, 2)]);
    expect(await coverage.workspace(repo.root, review, live, [gone])).toEqual([]);
    const made = await coverage.approve(repo.root, review, live, entry, [gone]);
    expect([made.files[0]!.value, made.kept.size]).toEqual([[1], 0]);
    expect(coverage.decide(review, proof, { kind: "file", path, fingerprint: proof.version, previous: [], value: [2], block: 2 }, () => gone)).toMatchObject({ ok: true, decision: { value: [2] } });
    // With no item about the file nothing else asks for its changes, and the numbers are held to them all the same.
    expect((await coverage.files(repo.root, review, live, [], [gone])).get(path)).toMatchObject({ selection: [], covered: 0, approved: false });
    expect((await coverage.files(repo.root, review, live, [], [kept(0, 2)])).get(path)).toMatchObject({ selection: [0, 2], covered: 2, approved: false });
    expect(history.latest(review, "file").size).toBe(0);
  });

  it("holds a merged rename to the file that was approved, though Git no longer finds the rename in the comparison of that time", async () => {
    const { repo, coverage } = fixture();
    const names = ["first", "second"];
    const text = (name: string) => Array.from({ length: 20 }, (_, n) => `${name} ${n}\n`).join("");
    for (const name of names) repo.write(`${name}.ts`, text(name));
    repo.commit("two files");
    git(repo.root, "branch", "-f", "main", "feature");
    for (const name of names) {
      git(repo.root, "mv", `${name}.ts`, `moved-${name}.ts`);
      repo.write(`moved-${name}.ts`, `${text(name)}extra\n`);
    }
    repo.commit("move and edit both");
    const live = await read(repo);
    expect(live.files.map((f) => f.from)).toEqual(["first.ts", "second.ts"]);
    const entry = item("one");
    entry.content.files = ["first.ts"];
    const { decision } = await coverage.approve(repo.root, review, live, entry);
    git(repo.root, "branch", "-f", "main", "feature");
    const stands = async (reader: Coverage) => reader.stillApproved(repo.root, await read(repo), entry, { ...decision, comparison: live.git }, true);
    expect(await stands(coverage)).toBe(true);
    repo.write("moved-first.ts", "completely different\n");
    repo.commit("replace the first file after the merge");
    expect(await stands(coverage)).toBe(false);
    // With a limit this low Git calls the two renames a deletion and an addition each, and the first file has no new name.
    git(repo.root, "config", "diff.renameLimit", "1");
    const restarted = new Git();
    expect((await restarted.changes(repo.root, live.git.mergeBase, live.git.tipSha)).filter((f) => f.from)).toEqual([]);
    expect(await stands(new Coverage(restarted, new DecisionHistory(new DatabaseSync(":memory:"))))).toBe(false);
  });

  it("retains inspected text but requires a file decision for a new executable bit", async () => {
    const { repo, history, coverage } = fixture();
    const before = await read(repo);
    const entry = item("one", ...[0, 1, 2, 3, 4].map((i) => pair(i)));
    const result = await coverage.approve(repo.root, review, before, entry);
    expect(result.files[0]!.value).toBe("all");
    record(history, before.git, "before", result.files[0]!);
    git(repo.root, "update-index", "--chmod=+x", "--", path);
    git(repo.root, "commit", "-q", "-m", "publish as executable");
    const next = await read(repo);
    expect(next.files[0]).toMatchObject({ oldMode: "100644", newMode: "100755" });
    const current = async () => (await coverage.files(repo.root, review, next, [entry], [])).get(path)!;
    expect(await current()).toMatchObject({ covered: 5, total: 6, selection: [0, 1, 2, 3, 4], approved: false, changed: true });
    expect((await current()).metadata?.join(" ")).toContain("Executable");
    expect(await coverage.stillApproved(repo.root, next, entry, { ...result.decision, comparison: before.git }, true)).toBe(false);
    const renewed = await coverage.approve(repo.root, review, next, entry);
    expect(renewed.files[0]!.value).toEqual([0, 1, 2, 3, 4]);
    record(history, next.git, "text", renewed.files[0]!);
    expect((await current()).approved).toBe(false);
    const proof = await coverage.proof(repo.root, next, next.files[0]!);
    record(history, next.git, "file", coverage.manual(proof, "all")!);
    expect(await current()).toMatchObject({ covered: 6, total: 6, approved: true });
    expect((await coverage.approve(repo.root, review, next, entry)).files[0]!.value).toBe("all");
  });

  it("links prior explanations at a unique old range without transferring an approval", async () => {
    const { repo, coverage, text } = fixture();
    repo.write(path, text.replace("changed 2", "replaced after the review"));
    repo.commit("replace one range");
    const current = await read(repo);
    const entry = item("one", pair(2));
    const proof = await coverage.proof(repo.root, current, current.files[0]!);
    expect(coverage.annotations(proof, current, [entry], new Map())).toMatchObject([
      { item: entry.row.id, block: 2, historical: true, partial: true },
    ]);
    expect((await coverage.approve(repo.root, review, current, entry)).files).toEqual([]);
  });

  it("requires every changed line on both sides and unambiguous whole-line quotes", () => {
    const comparison: Comparison = {
      git: { kind: "ok", baseSha: "a", tipSha: "b", mergeBase: "a" }, files: [file],
      baseBlobs: new Map([[path, "a"]]), tipBlobs: new Map([[path, "b"]]),
    };
    const map = mapChanges(file, comparison, "@@ -1,5 +1,5 @@\n agreed\n-field 1\n-field 2\n+changed 1\n+changed 2\n tail\n changed 1\n");
    expect(verifiedBlocks(map, pair(1))).toEqual([]);
    expect(verifiedBlocks(map, { ...pair(1), after: "changed 1\nchanged 2" })).toEqual([]);
    expect(verifiedBlocks(map, { ...pair(1), before: "field 1\nfield 2", after: "changed 1\nchanged 2" })).toEqual([0]);
    const repeated = mapChanges(file, comparison, "@@ -1,2 +1,2 @@\n-field 1\n+changed 1\n changed 1\n");
    expect(verifiedBlocks(repeated, pair(1))).toEqual([]);
    const deleted = mapChanges(file, comparison, "@@ -1 +0,0 @@\n-field 1\n");
    expect(verifiedBlocks(deleted, { ...pair(1), after: null })).toEqual([0]);
    const added = mapChanges(file, comparison, "@@ -0,0 +1 @@\n+changed 1\n");
    expect(verifiedBlocks(added, { ...pair(1), before: null })).toEqual([0]);
  });
});

describe("checkout guard", () => {
  it("preserves an external edit that lands while a commit is being prepared", async () => {
    const { repo } = fixture();
    const live = await read(repo);
    const target = { live, folder: repo.root, path, review, branch: "feature" };
    const { revision } = await openSource(target, fileIdentity(file, live));
    await expect(commitSource(target, revision, "my draft", async () => {
      repo.write(path, "external");
      return true;
    })).rejects.toThrow(/local changes/);
    expect(repo.sha("HEAD")).toBe(live.git.tipSha);
    expect(readFileSync(join(repo.root, path), "utf8")).toBe("external");
    expect(git(repo.root, "diff", "--cached", "--name-only")).toBe("");
  });

  it.skipIf(process.platform === "win32")("does not follow a symlink substituted for a tracked path", async () => {
    const { repo, text } = fixture();
    const live = await read(repo);
    const target = { live, folder: repo.root, path, review, branch: "feature" };
    repo.write("untouched", text);
    unlinkSync(join(repo.root, path));
    symlinkSync("untouched", join(repo.root, path));
    await expect(openSource(target, fileIdentity(file, live))).rejects.toThrow(/symbolic link/);
  });
});
