import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acceptedCommits, chainCommits, commitRange, fixToken, isAncestor, laterFixChanges, restoreDecision,
  type ChainStand, type RangeCommit, type RestoreFacts,
} from "../src/core/decisions/fixes";
import type { ItemDecision, Recorded } from "../src/core/decisions/history";
import type { ChainN, ItemId, ReviewId } from "../src/core/types";

const item = "item-1" as ItemId;
const review = "r1" as ReviewId;
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), F1 = "1".repeat(40), F2 = "2".repeat(40), X = "9".repeat(40);
const git = { kind: "ok" as const, baseSha: B, mergeBase: B, tipSha: C };

const prior: Recorded<ItemDecision> = {
  kind: "item", item, revision: 3, approved: true, at: "t0",
  bindings: [{ path: "src/a.ts", fingerprint: "f", anchors: [] }],
  comparison: { kind: "ok", baseSha: B, mergeBase: B, tipSha: A },
};
const commit = (sha: string, files: string[], parents = [A]): RangeCommit => ({ sha, parents, subject: "fix", files, trailers: [] });
const chain = (n: number, over: Partial<ChainStand> = {}): ChainStand => ({
  n: n as ChainN, approved: true, seq: 5, open: null,
  accepted: { item, seq: 5, commits: [F1], tip: C, at: "t1" }, ...over,
});
const facts = (over: Partial<RestoreFacts> = {}): RestoreFacts => ({
  item, revision: 3, prior, verdict: true, openQuestions: 0, chains: [chain(1)], activeWork: false, live: git,
  paths: new Set(["src/a.ts"]), range: { ancestor: true, commits: [commit(F1, ["src/a.ts"])] }, ...over,
});
const manual = (f: RestoreFacts) => {
  const r = restoreDecision(f);
  return r.kind === "manual" ? r.reason : null;
};

describe("restoring an approval after accepted fixes", () => {
  it("restores when every commit touching the item since approval is an accepted fix", () => {
    expect(restoreDecision(facts())).toEqual({ kind: "restore" });
  });

  it("ignores commits that touch none of the item's files", () => {
    expect(restoreDecision(facts({ range: { ancestor: true, commits: [commit(X, ["other.ts"]), commit(F1, ["src/a.ts"])] } }))).toEqual({ kind: "restore" });
  });

  it("refuses an item that was never approved, was revoked, or has no verdict", () => {
    expect(manual(facts({ prior: undefined }))).toMatch(/wasn't approved/);
    expect(manual(facts({ prior: { ...prior, approved: false } }))).toMatch(/wasn't approved/);
    expect(manual(facts({ verdict: false }))).toMatch(/wasn't approved/);
    expect(manual(facts({ prior: { ...prior, item: "other" as ItemId } }))).toMatch(/wasn't approved/);
  });

  it("refuses a changed item description and unacknowledged questions", () => {
    expect(manual(facts({ revision: 4 }))).toMatch(/description changed/);
    expect(manual(facts({ openQuestions: 1 }))).toMatch(/open questions/);
    expect(restoreDecision(facts({ openQuestions: 1, prior: { ...prior, confirmed: "tok" } }))).toEqual({ kind: "restore" });
  });

  it("refuses while another chain is unresolved or work is active", () => {
    expect(manual(facts({ chains: [chain(1), chain(2, { approved: false, open: "its change request is unresolved.", accepted: null })] }))).toMatch(/Comment 2/);
    expect(manual(facts({ chains: [chain(1, { open: "its latest request has no reply yet.", approved: false })] }))).toMatch(/Comment 1/);
    expect(manual(facts({ activeWork: true }))).toMatch(/in progress/);
  });

  it("allows an unresolved plain comment", () => {
    expect(restoreDecision(facts({ chains: [chain(1), chain(2, { approved: false, open: null, accepted: null })] }))).toEqual({ kind: "restore" });
  });

  it("refuses an unaccepted commit on the item, even one whose trailer names the chain", () => {
    const named = { ...commit(F2, ["src/a.ts"]), trailers: [`${review}/1`] };
    expect(manual(facts({ range: { ancestor: true, commits: [commit(F1, ["src/a.ts"]), named] } }))).toMatch(/isn't an accepted fix/);
  });

  it("ignores an acceptance that no longer stands", () => {
    // A new entry on the chain since acceptance, or the chain reopened, or recorded for another item.
    expect(manual(facts({ chains: [chain(1, { seq: 6 })] }))).toMatch(/isn't an accepted fix/);
    expect(manual(facts({ chains: [chain(1, { approved: false })] }))).toMatch(/isn't an accepted fix/);
    expect(manual(facts({ chains: [chain(1, { accepted: { item: "x" as ItemId, seq: 5, commits: [F1], tip: C, at: "t" } })] }))).toMatch(/isn't an accepted fix/);
  });

  it("refuses merges, rewrites, a moved base and unreadable Git", () => {
    expect(manual(facts({ range: { ancestor: true, commits: [commit(F1, ["src/a.ts"], [A, X])] } }))).toMatch(/merge/);
    expect(manual(facts({ range: { ancestor: true, commits: [commit(X, [], [A, F1])] } }))).toMatch(/merge/);
    expect(manual(facts({ range: { ancestor: false, commits: [] } }))).toMatch(/rewritten/);
    expect(manual(facts({ range: null }))).toMatch(/rewritten/);
    expect(manual(facts({ live: { ...git, baseSha: X } }))).toMatch(/base branch/);
    expect(manual(facts({ live: { ...git, mergeBase: X } }))).toMatch(/base branch/);
    expect(manual(facts({ live: { kind: "unavailable", reason: "x" } }))).toMatch(/Git/);
  });

  it("collects accepted commits only from standing acceptances", () => {
    expect([...acceptedCommits(item, [chain(1), chain(2, { accepted: { item, seq: 5, commits: [F2], tip: C, at: "t" } }), chain(3, { approved: false, accepted: { item, seq: 5, commits: [X], tip: C, at: "t" } })])])
      .toEqual([F1, F2]);
  });
});

describe("the fix token", () => {
  const shown = { review, item, revision: 3, chain: 1 as ChainN, seq: 5, commits: [F1], git, restore: "restore" as const, sequence: 7 };
  it("binds the item, conversation, commits and comparison", () => {
    const token = fixToken(shown);
    expect(fixToken({ ...shown })).toBe(token);
    for (const change of [
      { item: "other" as ItemId }, { revision: 4 }, { chain: 2 as ChainN }, { seq: 6 }, { seq: null },
      { commits: [F1, F2] }, { commits: [] }, { restore: "manual" as const }, { sequence: 8 }, { git: { ...git, tipSha: X } }, { git: { ...git, baseSha: X } }, { git: { ...git, mergeBase: X } },
    ]) expect(fixToken({ ...shown, ...change })).not.toBe(token);
  });
});

describe("later changes in a fix preview", () => {
  const first = commit(F1, ["a.ts", "b.ts"]);
  const middle = { ...commit(X, ["a.ts", "b.ts", "unrelated.ts"], [F1]), subject: "Update both" };
  const again = commit(F2, ["b.ts"], [X]);
  const latest = { ...commit(C, ["b.ts"], [F2]), subject: "Shorten interval" };
  const branch = [first, middle, again, latest];

  it("shows only changes after the last fix of each file, including edits between two fixes", () => {
    expect(laterFixChanges(branch, [first, again], C)).toEqual([
      { sha: X, subject: "Update both", files: ["a.ts"] },
      { sha: C, subject: "Shorten interval", files: ["b.ts"] },
    ]);
    expect(laterFixChanges(branch, [latest], C)).toEqual([]);
  });

  it("makes no claim for a missing commit, gap, merge or tip mismatch", () => {
    expect(laterFixChanges(branch, [], C)).toBeUndefined();
    expect(laterFixChanges(branch, [commit(B, ["a.ts"])], C)).toBeUndefined();
    expect(laterFixChanges([first, again, latest], [first], C)).toBeUndefined();
    expect(laterFixChanges([first, commit(C, ["a.ts"], [F1, B])], [first], C)).toBeUndefined();
    expect(laterFixChanges(branch, [first], X)).toBeUndefined();
  });
});

describe("reading commits from Git", () => {
  let repo: string;
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" } }).trim();
  const commitFile = (path: string, text: string, message: string) => {
    writeFileSync(join(repo, path), text);
    run("add", "-A");
    run("commit", "-q", "-m", message);
    return run("rev-parse", "HEAD");
  };
  let base: string, approved: string, fix: string, other: string, renamed: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "fix-restore-"));
    run("init", "-q", "-b", "main");
    base = commitFile("a.ts", "one\n", "base");
    approved = commitFile("a.ts", "two\n", "feature");
    fix = commitFile("a.ts", "three\n", "Fix it\n\nReview-Comment: r1/1");
    other = commitFile("b.ts", "b\n", "Elsewhere\n\nReview-Comment: r1/2\nReview-Comment: r9/1");
    run("mv", "b.ts", "c.ts");
    run("commit", "-q", "-m", "rename");
    renamed = run("rev-parse", "HEAD");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("lists commits oldest first with parents, files and trailers", async () => {
    const commits = await commitRange(repo, approved, renamed);
    expect(commits.map((c) => c.sha)).toEqual([fix, other, renamed]);
    expect(commits[0]).toMatchObject({ parents: [approved], subject: "Fix it", files: ["a.ts"], trailers: ["r1/1"] });
    expect(commits[1]!.trailers).toEqual(["r1/2", "r9/1"]);
    // Without rename detection both sides of a rename count as touched.
    expect([...commits[2]!.files].sort()).toEqual(["b.ts", "c.ts"]);
    expect(chainCommits(commits, "r1" as ReviewId, 1 as ChainN).map((c) => c.sha)).toEqual([fix]);
    expect(chainCommits(commits, "r9" as ReviewId, 2 as ChainN)).toEqual([]);
    expect(laterFixChanges(commits, chainCommits(commits, review, 2 as ChainN), renamed))
      .toEqual([{ sha: renamed, subject: "rename", files: ["b.ts"] }]);
    expect(laterFixChanges(commits, chainCommits(commits, review, 1 as ChainN), renamed)).toEqual([]);
    expect(await commitRange(repo, renamed, renamed)).toEqual([]);
  });

  it("refuses something that isn't a commit id", async () => {
    await expect(commitRange(repo, "HEAD~1", renamed)).rejects.toThrow();
  });

  it("knows ancestry and treats a rewrite or unknown commit as not an ancestor", async () => {
    expect(await isAncestor(repo, base, renamed)).toBe(true);
    expect(await isAncestor(repo, renamed, base)).toBe(false);
    expect(await isAncestor(repo, "f".repeat(40), renamed)).toBe(false);
    expect(await isAncestor(repo, "main", renamed)).toBe(false);
  });

  it("finds a merge's two parents", async () => {
    run("checkout", "-q", "-b", "side", approved);
    const side = commitFile("d.ts", "d\n", "side");
    run("checkout", "-q", "main");
    run("merge", "-q", "--no-ff", "-m", "merge", side);
    const merge = run("rev-parse", "HEAD");
    const commits = await commitRange(repo, renamed, merge);
    const found = commits.find((c) => c.sha === merge)!;
    expect(found.parents).toHaveLength(2);
    expect(restoreDecision(facts({ paths: new Set(["d.ts"]), range: { ancestor: true, commits } }))).toMatchObject({ kind: "manual" });
  });
});
