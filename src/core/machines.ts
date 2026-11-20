/**
 * The review's rules as pure functions, shared by the server, the CLI and the window, so each derives the same phase,
 * status and tally from the same facts. Nothing here reads a clock, a disk or the network.
 */
import type {
  Approval,
  Freshness,
  ItemId,
  ItemStatus,
  ReviewId,
  RunId,
  Tally,
  ThreadMode,
  ThreadN,
  ThreadPhase,
  ThreadPhaseKind,
  ThreadScope,
  ThreadSnapshot,
  ThreadStatus,
} from "./types";
import { parseReviewId, parseThreadN } from "./types";

// ---- a thread's phase ----

/** What a thread's stored row says, before any look at T3. */
export type StoredThreadState = "starting" | "started" | "start_failed" | "closed";

/** What the last look at T3 found. */
export type Observation =
  | { readonly kind: "none" }
  | { readonly kind: "missing" }
  | {
      readonly kind: "seen";
      readonly status: ThreadStatus;
      readonly activeRunId: RunId | null;
      readonly latestRunId: RunId | null;
      readonly pendingRequestCount: number;
      /** A message from Rob that no run has taken yet: the thread's next turn. */
      readonly queued: boolean;
    };

/**
 * Reads a snapshot down to what the phase needs. A user message is queued while it has no run, or while its run is
 * neither the active one nor the latest, which is how T3 shows a message waiting behind a turn.
 */
export function observe(snapshot: ThreadSnapshot): Observation {
  const { thread, messages } = snapshot;
  const last = messages.at(-1);
  const queued =
    last !== undefined && last.role === "user" && (last.runId === null || (last.runId !== thread.latestRunId && last.runId !== thread.activeRunId));
  return {
    kind: "seen",
    status: thread.status,
    activeRunId: thread.activeRunId,
    latestRunId: thread.latestRunId,
    pendingRequestCount: thread.pendingRequestCount,
    queued,
  };
}

export function threadPhase(state: StoredThreadState, error: string | null, seen: Observation): ThreadPhase {
  if (state === "closed") return { kind: "closed" };
  if (state === "starting") return { kind: "starting" };
  if (state === "start_failed") return { kind: "start_failed", error: error ?? "T3 didn't start the thread." };
  if (seen.kind === "none") return { kind: "queued" };
  if (seen.kind === "missing") return { kind: "lost" };
  if (seen.activeRunId !== null) return seen.pendingRequestCount > 0 ? { kind: "asking" } : { kind: "working" };
  if (seen.status === "running") return { kind: "working" };
  if (seen.queued || seen.latestRunId === null) return { kind: "queued" };
  return seen.status === "failed" ? { kind: "failed" } : { kind: "replied" };
}

/** One line per phase, the same in the window and the CLI. */
export const PHASE_LABEL: Readonly<Record<ThreadPhaseKind, string>> = {
  starting: "Starting in T3",
  start_failed: "Couldn't start the thread",
  queued: "Queued in T3",
  working: "The agent is working",
  asking: "The agent is asking something in T3",
  replied: "The agent replied",
  failed: "The agent's run failed in T3",
  lost: "Thread lost",
  closed: "Closed",
};

/** The phases where the thread is moving without Rob. */
export const isBusy = (kind: ThreadPhaseKind): boolean => kind === "starting" || kind === "queued" || kind === "working";
/** The phases that wait on Rob: an answer, a retry, or a look at what went wrong. */
export const needsRob = (kind: ThreadPhaseKind): boolean => kind === "asking" || kind === "failed" || kind === "start_failed" || kind === "lost";
/** A follow-up can go to a thread T3 has. */
export const canSend = (kind: ThreadPhaseKind): boolean => kind === "queued" || kind === "working" || kind === "asking" || kind === "replied" || kind === "failed";

// ---- an item's standing ----

/** `rev` is the fingerprint of the item's files when Rob approved; null when git couldn't give one. */
export function approvalOf(verdict: { readonly rev: string | null; readonly at: string } | null, currentRev: string | null): Approval {
  if (verdict === null) return { state: "none" };
  const moved = verdict.rev !== null && currentRev !== null && verdict.rev !== currentRev;
  return { state: moved ? "stale" : "approved", at: verdict.at };
}

/**
 * Whether an item's words describe the tip's code. `describedRev` is the fingerprint of its files when the words were
 * written; `pendingRevs` are the fingerprints of the same files on each open worktree thread's branch.
 */
export function freshnessOf(describedRev: string | null, tipRev: string | null, pendingRevs: readonly (string | null)[]): Freshness {
  if (describedRev === null || tipRev === null) return "unknown";
  if (describedRev === tipRev) return "current";
  return pendingRevs.includes(describedRev) ? "pending" : "behind";
}

export function itemStatus(approval: Approval, openThreads: readonly ThreadPhaseKind[]): ItemStatus {
  if (openThreads.some((k) => k === "failed" || k === "start_failed" || k === "lost")) return "failed";
  if (openThreads.includes("asking")) return "asking";
  if (openThreads.some(isBusy)) return "working";
  if (openThreads.includes("replied")) return "replied";
  return approval.state;
}

export const STATUS_LABEL: Readonly<Record<ItemStatus, string>> = {
  failed: "Thread needs a look",
  asking: "Agent is asking",
  working: "Agent is working",
  replied: "Agent replied",
  stale: "Changed since you approved",
  approved: "Approved",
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

// ---- the message a thread starts with ----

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

/** The review and thread a `[review]` message names, or null for any other text. */
export function parseMarker(text: string): { readonly review: ReviewId; readonly thread: ThreadN } | null {
  const m = /^\[review\] review (\S+) · thread (\d+) · /.exec(text);
  if (m === null) return null;
  const review = parseReviewId(m[1] ?? "");
  const thread = parseThreadN(Number(m[2]));
  return review === null || thread === null ? null : { review, thread };
}

/** A worktree thread's branch. The review's id keeps two reviews of one repo apart. */
export function threadBranch(review: ReviewId, scope: ThreadScope, n: ThreadN): string {
  return `review/${review}/${scope.kind === "item" ? scope.item : scope.purpose}-${n}`;
}

const TITLE_MAX = 80;

/** A thread's title in T3: the item's own title, or what the thread does to the review. */
export function threadTitle(scope: ThreadScope, itemTitle: string | null, reviewTitle: string): string {
  const title =
    scope.kind === "item"
      ? (itemTitle ?? scope.item)
      : scope.purpose === "generate"
        ? `Write the review: ${reviewTitle}`
        : scope.purpose === "cover"
          ? `Cover new changes: ${reviewTitle}`
          : `Review: ${reviewTitle}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

/** What a mode means, said the same way in the composer and to the agent. */
export const MODE_LABEL: Readonly<Record<ThreadMode, string>> = { worktree: "Own worktree", tip: "On the tip branch" };
