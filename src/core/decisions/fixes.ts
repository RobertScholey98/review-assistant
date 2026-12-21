import type { FixCommit, Restore } from "./fixTypes";
export type { Restore, FixAccepted, FixPreview } from "./fixTypes";
import { COMMENT_TRAILER, type ChainN, type GitState, type ItemId, type ReviewId } from "../types";
import { checkoutGit as git } from "./checkout";
import type { ItemDecision, Recorded } from "./history";
import { digest } from "./ranges";

/**
 * Accepting a fix to an approved item. The user reads the commits a chain's fix made and accepts them with a token bound
 * to exactly what was shown. The item's earlier approval comes back only when Git proves that every commit since that
 * approval which touched the item's files is one the user accepted on this item. A trailer only nominates the commits
 * to show. It never proves anything, and an uncertain case always leaves the item for a manual re-approval.
 */

export type RangeCommit = {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly subject: string;
  /** Every path on either side, with renames split into a delete and an add. A merge lists none, so it is refused. */
  readonly files: readonly string[];
  /** Each `Review-Comment` trailer's value, `<review>/<chain>`. */
  readonly trailers: readonly string[];
};

const SHA = /^[0-9a-f]{40,64}$/;

/** The commits `to` has that `from` lacks, oldest first. */
export async function commitRange(repo: string, from: string, to: string): Promise<RangeCommit[]> {
  if (!SHA.test(from) || !SHA.test(to)) throw new Error("Not a commit.");
  if (from === to) return [];
  const format = `--format=%x1e%H%x1f%P%x1f%s%x1f%(trailers:key=${COMMENT_TRAILER},valueonly,unfold,separator=%x1d)%x02`;
  const out = await git(repo, ["log", "-z", "--reverse", "--topo-order", "--name-only", "--no-renames", "--no-ext-diff", format, `${from}..${to}`]);
  return out.split("\x1e").flatMap((record): RangeCommit[] => {
    const end = record.indexOf("\x02");
    if (end < 0) return [];
    const [sha = "", parents = "", subject = "", trailers = ""] = record.slice(0, end).split("\x1f");
    if (!SHA.test(sha)) return [];
    const files = record.slice(end + 1).split(/[\0\n]/).filter((path) => path !== "");
    return [{
      sha, subject, files,
      parents: parents.split(" ").filter((p) => p !== ""),
      trailers: trailers.split("\x1d").map((t) => t.trim()).filter((t) => t !== ""),
    }];
  });
}

/** False on any doubt, including a commit Git can't find. */
export async function isAncestor(repo: string, older: string, newer: string): Promise<boolean> {
  if (!SHA.test(older) || !SHA.test(newer)) return false;
  return git(repo, ["merge-base", "--is-ancestor", older, newer]).then(() => true, () => false);
}

/** The commits the user is shown for a chain: those on the review's branch whose trailer names it. */
export const chainCommits = (commits: readonly RangeCommit[], review: ReviewId, chain: ChainN): RangeCommit[] =>
  commits.filter((c) => c.trailers.includes(`${review}/${chain}`));

/** Show edits since the last fix of each path. A merge can interleave
 * independent histories, so only label changes on a linear path to the tip.
 * This is context for the preview and never counts as accepted work. */
export function laterFixChanges(branch: readonly RangeCommit[], shown: readonly RangeCommit[], tip: string): FixCommit[] | undefined {
  if (!shown.length) return;
  const fixes = new Set(shown.map((commit) => commit.sha));
  const paths = new Set(shown.flatMap((commit) => commit.files));
  const later: FixCommit[] = [];
  let parent = tip;
  for (let i = branch.length - 1; i >= 0; i--) {
    const commit = branch[i]!;
    if (commit.sha !== parent || commit.parents.length !== 1) return;
    parent = commit.parents[0]!;
    if (fixes.delete(commit.sha)) {
      // Walking backwards, anything older is already reflected in this fix.
      for (const path of commit.files) paths.delete(path);
      if (!fixes.size) return later.reverse();
      continue;
    }
    const files = commit.files.filter((path) => paths.has(path));
    if (files.length) later.push({ sha: commit.sha, subject: commit.subject, files });
  }
}

export type FixShown = {
  readonly review: ReviewId;
  readonly item: ItemId;
  readonly revision: number;
  readonly chain: ChainN;
  /** The seq of the chain's last entry, so a new request or reply needs a fresh look. */
  readonly seq: number | null;
  readonly commits: readonly string[];
  readonly git: Extract<GitState, { kind: "ok" }>;
  /** What accepting would do, so a token from a manual preview can never restore an approval. */
  readonly requests?: string;
  readonly blocked?: string;
  readonly restore: Restore["kind"];
  /** The item's decision sequence, so any approval or revoke since the preview needs a fresh look. */
  readonly sequence: number;
};

export const fixToken = (shown: FixShown): string =>
  digest(["accept-fix", shown.review, shown.item, shown.revision, shown.chain, shown.seq, shown.commits, shown.git.baseSha, shown.git.mergeBase, shown.git.tipSha, shown.restore, shown.sequence, shown.requests, shown.blocked]);

/** What the local store keeps once the user accepts a fix, under `fix/<chain>`. */
export type AcceptedFix = {
  readonly item: ItemId;
  readonly seq: number | null;
  readonly commits: readonly string[];
  readonly tip: string;
  readonly at: string;
};

export const FIX_NAMESPACE = "fix";

export type ChainStand = {
  readonly n: ChainN;
  readonly approved: boolean;
  readonly seq: number | null;
  /** Why the chain still needs the user, when it isn't approved. Null for a plain comment. */
  readonly open: string | null;
  readonly accepted: AcceptedFix | null;
};

export type RestoreFacts = {
  readonly item: ItemId;
  readonly revision: number;
  /** The latest item decision, which must be the approval to restore. */
  readonly prior: Recorded<ItemDecision> | undefined;
  readonly verdict: boolean;
  readonly openQuestions: number;
  /** Every chain still on the item. The chain being accepted already reads as approved with its acceptance. */
  readonly chains: readonly ChainStand[];
  readonly activeWork: boolean;
  readonly live: GitState;
  /** The item's files now and at approval. */
  readonly paths: ReadonlySet<string>;
  /** Null when Git couldn't read the range. */
  readonly range: { readonly ancestor: boolean; readonly commits: readonly RangeCommit[] } | null;
};

const manual = (reason: string): Restore => ({ kind: "manual", reason });

/** The acceptances that still stand: the chain is approved, nothing was added to it since, and it is about this item. */
export function acceptedCommits(item: ItemId, chains: readonly ChainStand[]): Set<string> {
  const shas = new Set<string>();
  for (const chain of chains) {
    const a = chain.accepted;
    if (!chain.approved || !a || a.item !== item || a.seq !== chain.seq) continue;
    for (const sha of a.commits) shas.add(sha);
  }
  return shas;
}

/** Whether accepting brings the item's approval back. Order the checks from the cheapest to explain. */
export function restoreDecision(f: RestoreFacts): Restore {
  const { prior } = f;
  if (!prior || prior.item !== f.item || !prior.approved || !f.verdict) return manual("This item wasn't approved before, so approve it yourself.");
  if (prior.revision !== f.revision) return manual("The item's description changed since you approved it.");
  if (f.openQuestions > 0 && !prior.confirmed) return manual("This item has open questions to check.");
  const open = f.chains.find((c) => !c.approved && c.open !== null);
  if (open) return manual(`Comment ${open.n} on this item is still open: ${open.open}`);
  if (f.activeWork) return manual("Work on this item is still in progress.");
  const live = f.live;
  if (live.kind !== "ok") return manual("Git couldn't read the comparison.");
  const before = prior.comparison;
  if (before.baseSha !== live.baseSha || before.mergeBase !== live.mergeBase) return manual("The base branch moved since you approved this item.");
  if (!f.range || !f.range.ancestor) return manual("The branch was rewritten since you approved this item.");
  const accepted = acceptedCommits(f.item, f.chains);
  for (const commit of f.range.commits) {
    if (commit.parents.length !== 1) return manual(`Commit ${commit.sha.slice(0, 7)} is a merge.`);
    if (!commit.files.some((path) => f.paths.has(path))) continue;
    if (!accepted.has(commit.sha)) return manual(`Commit ${commit.sha.slice(0, 7)} changed this item and isn't an accepted fix.`);
  }
  return { kind: "restore" };
}
