/**
 * The review's rules as pure functions, shared by the server, the CLI and the window, so each derives the same phase,
 * status and tally from the same facts. Nothing here reads a clock, a disk or the network.
 */
import type {
  Approval,
  BranchWork,
  Freshness,
  GitState,
  ItemId,
  ItemStatus,
  OpenThreadPhase,
  ReviewId,
  RobAction,
  Tally,
  ThreadMode,
  ThreadN,
  ThreadPhase,
  ThreadPhaseKind,
  ThreadScope,
  ThreadState,
  ThreadView,
} from "./types";
import { plainProse } from "./voice";

// ---- a thread's phase ----

/**
 * A thread's phase: what its row stores, read against what git says of its branch. A started thread whose branch the
 * tip now holds reads `merged`, and reads `started` again by itself once the branch is ahead. `work` is null for a
 * thread with no branch of its own and when git can't say, and then the thread reads as stored. `error` is why its
 * start failed, when T3 said.
 */
export function threadPhase(state: ThreadState, error: string | null, work: BranchWork | null): ThreadPhase {
  if (state === "start_failed") return { kind: "start_failed", error: error ?? "T3 didn't start the thread." };
  if (state === "started" && work?.state === "merged") return { kind: "merged" };
  return { kind: state };
}

/** Whether a thread in this phase is open: starting, started, or a start that failed. A merged or closed one is not. */
export function isOpen(phase: ThreadPhaseKind): phase is OpenThreadPhase {
  return phase === "starting" || phase === "start_failed" || phase === "started";
}

// ---- an item's standing ----

/** `rev` is the fingerprint of the item's files when Rob approved; null when git couldn't give one. */
export function approvalOf(verdict: { readonly rev: string | null; readonly at: string } | null, currentRev: string | null): Approval {
  if (verdict === null) return { state: "none" };
  const moved = verdict.rev !== null && currentRev !== null && verdict.rev !== currentRev;
  return { state: moved ? "stale" : "approved", at: verdict.at };
}

/**
 * Whether an item's words describe the tip's code. `describedRev` is the fingerprint of its files when the words were
 * written. `branchRevs` are the fingerprints of the same files on the branches the words may describe: that of the
 * thread that wrote them and those of the item's own threads, each a started worktree thread whose branch changed them.
 */
export function freshnessOf(describedRev: string | null, tipRev: string | null, branchRevs: readonly string[]): Freshness {
  if (describedRev === null || tipRev === null) return "unknown";
  if (describedRev === tipRev) return "current";
  return branchRevs.includes(describedRev) ? "pending" : "behind";
}

export function itemStatus(approval: Approval, openThreads: readonly OpenThreadPhase[], freshness: Freshness): ItemStatus {
  if (openThreads.includes("start_failed")) return "failed";
  if (openThreads.length > 0) return "thread";
  if (approval.state !== "none") return approval.state;
  return freshness === "behind" ? "behind" : "none";
}

export const STATUS_LABEL: Readonly<Record<ItemStatus, string>> = {
  failed: "Thread couldn't start",
  thread: "In a thread",
  stale: "Changed since you approved",
  approved: "Approved",
  behind: "Words behind the code",
  none: "Not reviewed",
};

export function tally(items: readonly { readonly approval: Approval; readonly threads: readonly unknown[] }[]): Tally {
  const t = { total: items.length, approved: 0, stale: 0, inThread: 0, none: 0 };
  for (const item of items) {
    if (item.approval.state === "approved") t.approved += 1;
    else if (item.approval.state === "stale") t.stale += 1;
    else if (item.threads.length > 0) t.inThread += 1;
    else t.none += 1;
  }
  return t;
}

/** The item to go to next: the first after `from`, wrapping round, that is neither approved nor in a thread. */
export function nextUnreviewed<T extends { readonly id: ItemId; readonly approval: Approval; readonly threads: readonly unknown[] }>(
  items: readonly T[],
  from: ItemId | null,
): T | null {
  const start = from === null ? 0 : items.findIndex((i) => i.id === from) + 1;
  for (let k = 0; k < items.length; k += 1) {
    const item = items[(start + k) % items.length];
    if (item !== undefined && item.id !== from && item.approval.state !== "approved" && item.threads.length === 0) return item;
  }
  return null;
}

// ---- a settled review ----

/**
 * What Rob can still do to a settled review. It is frozen, so everything that would change an item, a thread or the
 * branches waits until he brings it back. `check` stays, and reads no git for it.
 */
export const ALLOWED_WHEN_SETTLED: Readonly<Record<RobAction["kind"], boolean>> = {
  approve: false,
  unapprove: false,
  start_thread: false,
  retry_start: false,
  close_thread: false,
  reopen_thread: false,
  check: true,
  set_draft: false,
  set_refs: false,
  rename: true,
  settle: true,
};

/**
 * Whether a review's card suggests settling it: it isn't settled, git answers, the tip is an ancestor of the base, and
 * it has items that are all approved. A stale approval isn't one, and neither is a review with no items.
 */
export function mergedIntoBase(settled: boolean, git: GitState, items: Tally): boolean {
  return !settled && git.kind === "ok" && git.mergeBase === git.tipSha && items.total > 0 && items.approved === items.total;
}

/** What settling a review would do to its threads, for the question the window asks first. */
export type SettleCounts = {
  /** Open threads, which settling closes. */
  readonly open: number;
  /** Open worktree threads whose branch has commits the tip lacks. Settling closes them and leaves the branches. */
  readonly unmerged: number;
  /**
   * Open worktree threads T3 has, and so with a branch to read, that git gave no reading for. Any of them may have
   * commits the tip lacks, and `unmerged` can't count them.
   */
  readonly unchecked: number;
  /** Threads T3 has that aren't closed, a merged one included. Each is told the review is settled. */
  readonly told: number;
};

export function threadsToSettle(threads: readonly ThreadView[]): SettleCounts {
  const open = threads.filter((t) => isOpen(t.phase.kind));
  const branches = open.filter((t) => t.mode === "worktree");
  return {
    open: open.length,
    unmerged: branches.filter((t) => t.work?.state === "ahead").length,
    unchecked: branches.filter((t) => t.thread !== null && t.work === null).length,
    told: threads.filter((t) => t.phase.kind !== "closed" && t.thread !== null).length,
  };
}

// ---- the messages a thread gets ----

const scopeText = (scope: ThreadScope): string => (scope.kind === "item" ? `item ${scope.item}` : scope.purpose === "general" ? "review" : scope.purpose);

/**
 * The first message of a thread the app starts. Its first line is the marker the agent's skill triggers on; Rob's words
 * follow; the last lines say how to begin. `cli` is the `review` command's own path, for an agent without it on PATH,
 * and `home` is named only when the app runs on a home other than the default, since T3 gives agents its own
 * environment.
 */
export function formatThreadMessage(input: {
  readonly review: ReviewId;
  readonly thread: ThreadN;
  readonly scope: ThreadScope;
  readonly message: string;
  readonly cli: string | null;
  readonly home: string | null;
}): string {
  const body = input.message.trim();
  return [
    `[review] review ${input.review} · thread ${input.thread} · ${scopeText(input.scope)}`,
    ...(body === "" ? [] : [body]),
    "",
    `Handle with the use-review skill: run \`review context ${input.review}\`.`,
    ...(input.cli === null ? [] : [`If \`review\` is not on your PATH, run it as \`node "${input.cli}"\`.`]),
    ...(input.home === null ? [] : [`Set REVIEW_HOME=${input.home} on every review command.`]),
  ].join("\n");
}

/**
 * The one message a thread gets after its first: its review is settled. The marker's scope tells the agent's skill to
 * settle its own T3 thread, which the app can't do, and to run no `review` command.
 */
export function formatSettledMessage(input: { readonly review: ReviewId; readonly thread: ThreadN }): string {
  return [
    `[review] review ${input.review} · thread ${input.thread} · settled`,
    "Rob settled this review. Nothing more is needed in this thread.",
    "",
    "Handle with the use-review skill: settle this T3 thread, then stop.",
  ].join("\n");
}

/** A worktree thread's branch. The review's id keeps two reviews of one repo apart. */
export function threadBranch(review: ReviewId, scope: ThreadScope, n: ThreadN): string {
  return `review/${review}/${scope.kind === "item" ? scope.item : scope.purpose}-${n}`;
}

const TITLE_MAX = 80;

/**
 * A thread's title in T3: the item's own title, or what the thread does to the review. It is one plain line wherever it
 * shows, so the item's backticks come off before the cut, which could otherwise split a pair.
 */
export function threadTitle(scope: ThreadScope, itemTitle: string | null, reviewTitle: string): string {
  const title =
    scope.kind === "item"
      ? itemTitle === null
        ? scope.item
        : plainProse(itemTitle)
      : scope.purpose === "generate"
        ? `Write the review: ${reviewTitle}`
        : scope.purpose === "cover"
          ? `Cover new changes: ${reviewTitle}`
          : `Review: ${reviewTitle}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

/** What a mode means, said the same way in the composer and to the agent. */
export const MODE_LABEL: Readonly<Record<ThreadMode, string>> = { worktree: "Own worktree", tip: "On the tip branch" };
