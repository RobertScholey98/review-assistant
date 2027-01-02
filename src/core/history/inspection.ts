import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitsBetween, readCheckout, type Commit } from "../coordination/checkout";
import { advanceCheckout, checkoutGit } from "../decisions/checkout";
import type { ItemDecision, Recorded } from "../decisions/history";
import { digest, metadataFor, type Comparison } from "../decisions/ranges";
import type { Git } from "../git";
import type { Store } from "../store";
import type { ChainN, FileChange, ReviewSummary } from "../types";
import { treeWithout, undoUnder, type Later } from "./inverse";
import type { ChangeHistory, HistoryCommit, HistoryPoint, HistoryQuery, ItemChanges } from "./types";

export type Inspection = {
  db: Store;
  git: Git;
  review: ReviewSummary;
  repo: string;
  live: Comparison & { tipCheckout: string | null };
};

export type LocalEdit = { kind: "editor" | "revert"; paths: readonly string[]; parent: string | null };
const short = (sha: string) => sha.slice(0, 9);

function samePath(change: FileChange, path: string) {
  return change.path === path || change.from === path;
}

/** The file log normally starts from the most recent approval of any kind.
 * A stale item's starting point is always the approval of that particular item. */
export async function changesSinceApproval(git: Pick<Git, "changes">, repo: string, live: Comparison,
  decision: Recorded<ItemDecision> | undefined, current: readonly string[]): Promise<ItemChanges | undefined> {
  if (!decision?.approved || live.git.kind !== "ok") return;
  const { tipSha: head, mergeBase } = live.git;
  const since = decision.comparison.tipSha;
  const approved = new Set(decision.bindings.map(b => b.path));
  const listed = new Set(current);
  const result = {
    head, since, baseChanged: mergeBase !== decision.comparison.mergeBase,
    introduced: [...listed].filter(path => !approved.has(path)),
    excluded: [...approved].filter(path => !listed.has(path)),
  };
  if (head === since) return { ...result, files: [] };
  try {
    const changes = await git.changes(repo, since, head);
    const files = changes.flatMap(change => {
      const path = change.from && approved.has(change.from) ? change.from : change.path;
      return approved.has(path) ? [{ path, change }] : [];
    });
    return { ...result, files };
  } catch {
    // A rewritten branch can outlive its old commit. Keep the stale decision visible.
    return { ...result, files: [], unavailable: true };
  }
}

/** Trailers help people navigate. Only a locally recorded operation can confer a right to undo. */
function describe({ db, review }: Inspection, commits: Awaited<ReturnType<typeof commitsBetween>>): HistoryCommit[] {
  const operations = db.records.all(review.id, "edits");
  const fixes = new Map<string, Set<ChainN>>();
  for (const effect of db.coordination.effects({ review: review.id })) {
    if (!effect.commit || effect.source.kind !== "assignment") continue;
    for (const request of effect.requests) {
      if (request.review !== review.id) continue;
      const chains = fixes.get(effect.commit) ?? new Set();
      chains.add(request.chain);
      fixes.set(effect.commit, chains);
    }
  }
  return commits.map(({ sha, author, subject, trailers, files }) => {
    const operation = operations.get(sha);
    const origin: HistoryCommit["origin"] = operation?.kind ?? (fixes.has(sha) ? "fix" : "other");
    const chains = new Set(fixes.get(sha));
    for (const trailer of trailers) {
      const [id, value] = trailer.split("/");
      if (id !== review.id || !value || !/^[1-9]\d*$/.test(value)) continue;
      const n = Number(value) as ChainN;
      if (db.chain(review.id, n)) chains.add(n);
    }
    return { sha, subject, author, origin, chains: [...chains], paths: files.map((f) => f.path) };
  }).reverse();
}

/** Why the selected commit can't be undone here, or the later commits that undoing it keeps. */
async function eligible(ctx: Inspection, selected: HistoryCommit, parents: string[], affected: readonly FileChange[], later: readonly Commit[]): Promise<{ reason: string } | { later: Later }> {
  const reason = await blocked(ctx, selected, parents, affected);
  if (reason) return { reason };
  if (ctx.live.git.kind !== "ok" || selected.sha === ctx.live.git.tipSha) return { later: [] };
  return undoUnder(ctx.git, ctx.repo, selected.sha, parents[0]!, ctx.live.git.tipSha, later)
    .catch(() => ({ reason: "Git couldn’t check the later commits. Try again, or request a follow-up fix." }));
}

async function blocked(ctx: Inspection, selected: HistoryCommit, parents: string[], affected: readonly FileChange[]): Promise<string | null> {
  const { db, review, live } = ctx;
  const folder = live.tipCheckout;
  if (db.records.get(review.id, "settings", "ownership") === "peer") return "Reverts are disabled on someone else’s review.";
  if (selected.origin === "other") return "Only changes recorded by revdoc can be reverted here.";
  if (parents.length !== 1) return "Merge commits need a manual revert.";
  if (live.git.kind !== "ok") return live.git.reason;
  if (!folder) return "Check out the reviewed branch to revert this change.";
  const state = await readCheckout(folder);
  if (state.head !== live.git.tipSha || state.branch !== review.tip) return "The branch moved. Refresh the history.";
  if (state.unfinished) return "Finish " + state.unfinished + " before reverting.";
  if (Object.keys(state.dirty).length) return "Commit or stash local work before reverting.";
  for (const change of affected) {
    // Restoring a deleted or renamed path must never replace an ignored local file. In the inverse, `from` is the name now.
    if (change.from === null && change.status !== "added") continue;
    const exists = await lstat(join(folder, change.path)).then(() => true, (e: NodeJS.ErrnoException) => e.code !== "ENOENT");
    if (exists) return "A local path would be overwritten. Move it out of the way first.";
  }
  return null;
}

/** Why what was asked for is not in this file's history, in words for the user. Any other failure is git's. */
export class HistoryRefusal extends Error {}

/**
 * All refs are taken from the real review, its immutable history or the verified commit graph.
 *
 * A commit can change more than the review shows: a file it adds and a later commit takes out again is in no comparison.
 * With `within: "review"` only files of the comparison are named and read, and the one the history is about.
 */
export async function inspectHistory(ctx: Inspection, query: HistoryQuery, within: "commit" | "review" = "commit"): Promise<ChangeHistory> {
  const { db, review, live, repo, git } = ctx;
  if (live.git.kind !== "ok") throw new Error(live.git.reason);
  const { mergeBase: base, tipSha: head } = live.git;
  const { path, reverse = false } = query;
  const change = live.files.find((f) => samePath(f, path));
  const records = db.decisions.forPath(review.id, path);
  const points: HistoryPoint[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (record.kind === "file" && record.value !== "all" && record.value.length === 0) continue;
    const sha = record.comparison.tipSha;
    if (seen.has(sha)) continue;
    seen.add(sha);
    const item = record.kind === "item" ? record.item : record.via === "block" || record.via === "file" ? undefined : record.via;
    points.push({ sha, at: record.at, kind: item ? "item" : record.kind === "file" && record.value !== "all" ? "block" : "file", ...(item ? { item } : {}) });
  }
  const names = new Set([path, change?.path, change?.from]);
  const shown = new Set(live.files.flatMap((f) => [f.path, f.from]));
  const shows = (name: string | null) => within === "commit" || (name !== null && (names.has(name) || shown.has(name)));
  const graph = await commitsBetween(repo, base, head);
  const commits = describe(ctx, graph.filter((c) => c.files.some((f) => names.has(f.path))));
  // Reverting a recorded edit may return a file exactly to the comparison base.
  // Its original request and the revert must still be inspectable, even without a prior approval.
  if (!change && records.length === 0 && !commits.some(c => c.origin !== "other"))
    throw new HistoryRefusal("This file has no change, decision or recorded edit in the review.");
  const selected = query.commit ? commits.find((c) => c.sha === query.commit) : undefined;
  if ((query.commit && !selected) || (reverse && !selected)) throw new HistoryRefusal("Choose a commit in this file’s history.");
  let from = query.since ?? points.find((p) => p.sha !== head)?.sha ?? base;
  let to = head;
  let parents: string[] = [];
  if (selected) {
    parents = (await checkoutGit(repo, ["rev-list", "--parents", "-n", "1", selected.sha])).split(" ").slice(1);
    if (!parents[0]) throw new HistoryRefusal("This commit has no parent to compare against.");
    [from, to] = reverse ? [selected.sha, parents[0]] : [parents[0], selected.sha];
  } else if (from !== base && !seen.has(from)) {
    throw new HistoryRefusal("Choose a recorded approval or the comparison base.");
  }
  const changes = await git.changes(repo, from, to);
  const changed = selected ? changes : changes.filter((f) => names.has(f.path) || (f.from && names.has(f.from)));
  const files = changed.filter((f) => shows(f.path) || shows(f.from));
  const file = query.file === undefined
    ? files.find((f) => names.has(f.path) || (f.from && names.has(f.from))) ?? files[0]
    : files.find((f) => samePath(f, query.file!));
  if (query.file && !file) throw new HistoryRefusal("The selected file isn’t part of this change.");
  const text = file && !file.binary ? await git.diff(repo, from, to, file.path, file.from, query.full) : null;
  const objects = file && (text === null || file.oldMode === "160000" || file.newMode === "160000")
    ? await Promise.all([git.fileObject(repo, from, file.from ?? file.path), git.fileObject(repo, to, file.path)])
    : null;
  const metadata = file && metadataFor(file);
  const diff = file ? {
    path: file.path, from: short(from), to: short(to), text,
    ...(objects && { objects: { before: objects[0], after: objects[1] } }),
    ...(metadata && { metadata }),
  } : null;
  // Read this range independently. Commits from a side branch can be adjacent
  // in the file log even though neither was an ancestor of the other.
  let subsequent: ChangeHistory["subsequent"];
  let revert: ChangeHistory["revert"];
  if (selected) {
    const later = (await commitsBetween(repo, selected.sha, head)).reverse();
    const original = new Set(selected.paths);
    subsequent = later.map(commit => ({
      sha: commit.sha, subject: commit.subject, overlap: commit.files.flatMap(f => original.has(f.path) && shows(f.path) ? [f.path] : []),
    }));
    if (reverse) {
      const answer = await eligible(ctx, selected, parents, changed, later);
      revert = "reason" in answer ? answer : {
        token: digest(["revert", review.id, review.tip, live.git, selected.sha, parents[0], path, changed]),
        ...(answer.later.length ? { later: answer.later } : {}),
      };
    } else if (selected.origin === "other") {
      revert = { reason: "Only changes recorded by revdoc can be reverted here." };
    }
  }
  return { path, head, base, points, commits: commits.map((c) => ({ ...c, paths: c.paths.filter(shows) })), from, to, selected: selected?.sha, ...(subsequent && { subsequent }), reverse, files, diff, revert };
}

/** Caller holds the checkout lease. Every file of the commit returns to its parent's version in a new, auditable commit. */
export async function reverseChange(ctx: Inspection, input: { path: string; commit: string; token: string }, current: () => Promise<boolean>) {
  const { db, review, live } = ctx;
  const folder = live.tipCheckout;
  const preview = await inspectHistory(ctx, { path: input.path, commit: input.commit, reverse: true });
  if (preview.revert && "reason" in preview.revert) throw new Error(preview.revert.reason);
  if (!folder || !preview.revert || preview.revert.token !== input.token) throw new Error("The preview expired. Inspect the reverse change again.");
  const { head } = preview;
  const tree = await inverseTree(folder, input.commit, preview.to, head);
  const title = "Revert reviewed change " + short(input.commit);
  const sha = await checkoutGit(folder, ["commit-tree", tree, "-p", head, "-m", title, "-m", "Reverts " + input.commit + " in " + review.id + "."]);
  if (!await current()) throw new Error("The comparison moved. Reopen the preview before reverting.");
  db.records.set(review.id,"proposed",sha,{kind:"revert",paths:preview.files.map(f=>f.path),parent:head});
  await advanceCheckout(folder, review.tip, title, head, sha);
  db.records.set(review.id, "edits", sha, { kind: "revert", paths: preview.files.map((f) => f.path), parent: head } satisfies LocalEdit);
  db.records.set(review.id,"proposed",sha,null);
  return { sha };
}

/** The parent's own tree recreates the preview of the latest commit. An earlier one needs its files put back under the later work. */
async function inverseTree(folder: string, commit: string, parent: string, head: string): Promise<string> {
  if (commit === head) return checkoutGit(folder, ["rev-parse", "--verify", parent + "^{tree}"]);
  const scratch = await mkdtemp(join(tmpdir(), "review-inverse-"));
  try {
    return await treeWithout(folder, commit, parent, head, join(scratch, "index"));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
