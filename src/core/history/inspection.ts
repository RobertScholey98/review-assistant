import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { commitsBetween, readCheckout } from "../coordination/checkout";
import { advanceCheckout, checkoutGit } from "../decisions/checkout";
import { digest, type Comparison } from "../decisions/ranges";
import type { Git } from "../git";
import type { Store } from "../store";
import type { ChainN, FileChange, ReviewSummary } from "../types";
import type { ChangeHistory, HistoryCommit, HistoryPoint, HistoryQuery } from "./types";

export type Inspection = {
  db: Store;
  git: Git;
  review: ReviewSummary;
  repo: string;
  live: Comparison & { tipCheckout: string | null };
};

type LocalEdit = { kind: "editor" | "revert"; paths: readonly string[]; parent: string };
const short = (sha: string) => sha.slice(0, 9);

function samePath(change: FileChange, path: string) {
  return change.path === path || change.from === path;
}

/** Trailers help people navigate. Only a locally recorded operation can confer a right to undo. */
function describe({ db, review }: Inspection, commits: Awaited<ReturnType<typeof commitsBetween>>): HistoryCommit[] {
  const operations = db.locals<LocalEdit>(review.id, "edits");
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

async function eligible(ctx: Inspection, selected: HistoryCommit, parents: string[], affected: readonly FileChange[]) {
  const { db, review, live } = ctx;
  const folder = live.tipCheckout;
  if (db.local(review.id, "settings", "ownership") === "peer") return "Reverts are disabled on someone else’s review.";
  if (selected.origin === "other") return "Only changes recorded by Review Assistant can be reverted here.";
  if (parents.length !== 1) return "Merge commits need a manual revert.";
  if (live.git.kind !== "ok" || selected.sha !== live.git.tipSha)
    return "Later commits may depend on this change. Compare them first and request a follow-up fix to keep their work intact.";
  if (!folder) return "Check out the reviewed branch to revert this change.";
  const state = await readCheckout(folder);
  if (state.head !== selected.sha || state.branch !== review.tip) return "The branch moved. Refresh the history.";
  if (state.unfinished) return "Finish " + state.unfinished + " before reverting.";
  if (Object.keys(state.dirty).length) return "Commit or stash local work before reverting.";
  for (const change of affected) {
    // Restoring a deleted or renamed path must never replace an ignored local file.
    const path = change.from ?? (change.status === "added" ? change.path : null);
    if (!path) continue;
    const exists = await lstat(join(folder, path)).then(() => true, (e: NodeJS.ErrnoException) => e.code !== "ENOENT");
    if (exists) return "A local path would be overwritten. Move it out of the way first.";
  }
  return null;
}

/** All refs are taken from the real review, its immutable history or the verified commit graph. */
export async function inspectHistory(ctx: Inspection, query: HistoryQuery): Promise<ChangeHistory> {
  const { db, review, live, repo, git } = ctx;
  if (live.git.kind !== "ok") throw new Error(live.git.reason);
  const { mergeBase: base, tipSha: head } = live.git;
  const { path, reverse = false } = query;
  const change = live.files.find((f) => samePath(f, path));
  const records = db.decisions.forPath(review.id, path);
  if (!change && records.length === 0) throw new Error("This file has no change or decision in the review.");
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
  const graph = await commitsBetween(repo, base, head);
  const commits = describe(ctx, graph.filter((c) => c.files.some((f) => names.has(f.path))));
  const selected = query.commit ? commits.find((c) => c.sha === query.commit) : undefined;
  if ((query.commit && !selected) || (reverse && !selected)) throw new Error("Choose a commit in this file’s history.");
  let from = query.since ?? points.find((p) => p.sha !== head)?.sha ?? base;
  let to = head;
  let parents: string[] = [];
  if (selected) {
    parents = (await checkoutGit(repo, ["rev-list", "--parents", "-n", "1", selected.sha])).split(" ").slice(1);
    if (!parents[0]) throw new Error("This commit has no parent to compare against.");
    [from, to] = reverse ? [selected.sha, parents[0]] : [parents[0], selected.sha];
  } else if (from !== base && !seen.has(from)) {
    throw new Error("Choose a recorded approval or the comparison base.");
  }
  const changes = await git.changes(repo, from, to);
  const files = selected ? changes : changes.filter((f) => names.has(f.path) || (f.from && names.has(f.from)));
  const file = query.file === undefined
    ? files.find((f) => names.has(f.path) || (f.from && names.has(f.from))) ?? files[0]
    : files.find((f) => samePath(f, query.file!));
  if (query.file && !file) throw new Error("The selected file isn’t part of this change.");
  const diff = file ? {
    path: file.path, from: short(from), to: short(to),
    text: file.binary ? null : await git.diff(repo, from, to, file.path, file.from, query.full),
  } : null;
  let revert: ChangeHistory["revert"];
  if (selected) {
    if (reverse) {
      const reason = await eligible(ctx, selected, parents, files);
      revert = reason ? { reason } : { token: digest(["revert", review.id, review.tip, live.git, selected.sha, parents[0], path, files]) };
    } else if (selected.origin === "other") {
      revert = { reason: "Only changes recorded by Review Assistant can be reverted here." };
    }
  }
  return { path, head, base, points, commits, from, to, selected: selected?.sha, reverse, files, diff, revert };
}

/** Caller holds the checkout lease. The parent tree recreates the exact preview in a new, auditable commit. */
export async function reverseChange(ctx: Inspection, input: { path: string; commit: string; token: string }, current: () => Promise<boolean>) {
  const { db, review, live } = ctx;
  const folder = live.tipCheckout;
  const preview = await inspectHistory(ctx, { path: input.path, commit: input.commit, reverse: true });
  if (preview.revert && "reason" in preview.revert) throw new Error(preview.revert.reason);
  if (!folder || !preview.revert || preview.revert.token !== input.token) throw new Error("The preview expired. Inspect the reverse change again.");
  const tree = await checkoutGit(folder, ["rev-parse", "--verify", preview.to + "^{tree}"]);
  const title = "Revert reviewed change " + short(input.commit);
  const sha = await checkoutGit(folder, ["commit-tree", tree, "-p", input.commit, "-m", title, "-m", "Reverts " + input.commit + " in " + review.id + "."]);
  if (!await current()) throw new Error("The comparison moved. Reopen the preview before reverting.");
  await advanceCheckout(folder, review.tip, title, input.commit, sha);
  db.setLocal(review.id, "edits", sha, { kind: "revert", paths: preview.files.map((f) => f.path), parent: input.commit } satisfies LocalEdit);
  return { sha };
}
