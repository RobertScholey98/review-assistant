/**
 * The review's rules as pure functions, shared by the server, the CLI and the window, so each derives the same phase,
 * status and tally from the same facts. Nothing here reads a clock, a disk or the network.
 */
import {
  COMMENT_TRAILER,
  RISK_SHOWN,
  SECTION_HEADING,
  type AgentAsk,
  type AgentDive,
  type AgentRounds,
  type Approval,
  type AskStatus,
  type AskThread,
  type BranchWork,
  type ChainAnchor,
  type ChainEntry,
  type ChainFacts,
  type ChainN,
  type ChainReply,
  type ChainState,
  type Delivery,
  type DiveFacts,
  type DiveN,
  type DivePhase,
  type DiveQuestion,
  type DiscussFacts,
  type DisposableThread,
  type DiveReadIn,
  type DiveSpot,
  type DiveTurn,
  type Freshness,
  type GitState,
  type ItemContent,
  type ItemId,
  type ItemStatus,
  type OpenDivePhase,
  type OpenThreadPhase,
  type PathGroup,
  type ReadingPath,
  type ReplyBy,
  type ReviewId,
  type RoundN,
  type RoundStatus,
  type UserAction,
  type SectionId,
  type Shown,
  type ShownThread,
  type T3Reading,
  type Tally,
  type ThreadId,
  type ThreadMode,
  type ThreadN,
  type ThreadPhase,
  type ThreadPhaseKind,
  type ThreadPurpose,
  type ThreadScope,
  type ThreadState,
  type ThreadStatus,
  type ThreadView,
  type TrailedCommit,
  type UnaskedClass,
  type UnaskedThread,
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

/** `rev` is the fingerprint of the item's files when the user approved; null when git couldn't give one. */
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

/** What a thread is asked that brings an item's words up to the tip's code: the item page's offer, and Update all. */
export const REWRITE_MESSAGE =
  "The code under this item has changed since it was written. Read the files as the tip has them now and bring the item's words, excerpts and screenshots up to date.";

/** What Update all adds for a thread nobody reads: the commit is the end of it, and the agent puts the thread away. */
export const SETTLES_MESSAGE = "Change no code. Commit the item even if its words still hold. The user won't read this thread, so once the commit lands, settle this T3 thread and stop.";

/** Whether Update all starts a thread on an item: its words are behind the code and no open thread is on it already. */
export function rewritable(item: { readonly freshness: Freshness; readonly threads: readonly unknown[] }): boolean {
  return item.freshness === "behind" && item.threads.length === 0;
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

// ---- a review's reading order ----

/**
 * A review's reading order as it reads now. `stored` is what an agent last committed, whole, or null when the review
 * has none. `items` are the review's items in its own order. Each group keeps the items the review still has, a group
 * left with none goes, and every item no group names is unplaced. An order none of whose groups keeps an item reads
 * as none, so the window, an agent and a pull all say the same of it.
 */
export function readingPath(stored: readonly PathGroup[] | null, items: readonly ItemId[]): ReadingPath | null {
  if (stored === null) return null;
  const has = new Set(items);
  const groups = stored.map((group) => ({ why: group.why, items: group.items.filter((item) => has.has(item)) })).filter((group) => group.items.length > 0);
  if (groups.length === 0) return null;
  const placed = new Set(groups.flatMap((group) => group.items));
  return { groups, unplaced: items.filter((item) => !placed.has(item)) };
}

/** The reading order the window follows: the review's, while In order is on and the review has one. */
export function followedPath(path: ReadingPath | null, inOrder: boolean): ReadingPath | null {
  return inOrder ? path : null;
}

/**
 * The order to walk a review's items in, for J, K and Next unreviewed. It is the review's own order while In order is
 * off or the review has no reading order. Otherwise it is each group's items in turn, then the unplaced ones.
 */
export function walkOrder<T extends { readonly id: ItemId }>(items: readonly T[], path: ReadingPath | null, inOrder: boolean): readonly T[] {
  const followed = followedPath(path, inOrder);
  if (followed === null) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  return [...followed.groups.flatMap((group) => group.items), ...followed.unplaced].flatMap((id) => byId.get(id) ?? []);
}

/**
 * What is wrong with a review's words and order, as the heading of the overview's offer to tighten it. `items` is how
 * many items draw a length or voice warning. Null when no item does and the review has a reading order.
 */
export function tighteningNeeded(items: number, hasPath: boolean): string | null {
  if (items === 0) return hasPath ? null : "This review has no reading order";
  const words = `${items} item${items === 1 ? " needs" : "s need"} tightening`;
  return hasPath ? words : `${words}, and there is no reading order`;
}

// ---- a settled review ----

/**
 * What the user can still do to a settled review. It is frozen, so everything that would change an item, a thread or the
 * branches waits until they bring it back. `check` stays, and reads no git for it.
 */
export const ALLOWED_WHEN_SETTLED: Readonly<Record<UserAction["kind"], boolean>> = {
  approve: false,
  unapprove: false,
  start_thread: false,
  update_all: false,
  retry_start: false,
  close_thread: false,
  reopen_thread: false,
  check: true,
  set_draft: false,
  set_refs: false,
  rename: true,
  settle: true,
  // Settling drops every dive in progress, and a landed dive stays as it landed.
  answer_dive: false,
  retry_dive: false,
  drop_dive: false,
  remove_dive: false,
  restore_dive: false,
  request_chain: false,
  approve_chain: false,
  withdraw_chain: false,
  send_round: false,
  retry_round: false,
  ask_chain: false,
  retry_ask: false,
  discuss_chain: false,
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
 * The first message of a thread the app starts. Its first line is the marker the agent's skill triggers on; the user's words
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
  return settledMessage(`[review] review ${input.review} · thread ${input.thread} · settled`);
}

/** What a settle tells a chain's Ask thread that still owes an answer. */
export function formatAskSettledMessage(review: ReviewId, chain: ChainN): string {
  return settledMessage(`[review] review ${review} · chain ${chain} · settled`);
}

const settledMessage = (head: string): string =>
  [head, "The user settled this review. Nothing more is needed in this thread.", "", "Handle with the use-review skill: settle this T3 thread, then stop."].join("\n");

/** A worktree thread's branch. The review's id keeps two reviews of one repo apart. */
export function threadBranch(review: ReviewId, scope: ThreadScope, n: ThreadN): string {
  return `review/${review}/${scope.kind === "item" ? scope.item : scope.purpose}-${n}`;
}

const TITLE_MAX = 80;

/** What a thread about the review as a whole does to it, which opens its title in T3. */
const PURPOSE_TITLE: Readonly<Record<ThreadPurpose, string>> = {
  generate: "Write the review",
  cover: "Cover new changes",
  tighten: "Tighten the review",
  general: "Review",
  rounds: "Make the requested changes",
};

/**
 * A thread's title in T3: the item's own title, or what the thread does to the review. It is one plain line wherever it
 * shows, so the item's backticks come off before the cut, which could otherwise split a pair.
 */
export function threadTitle(scope: ThreadScope, itemTitle: string | null, reviewTitle: string): string {
  const title = scope.kind === "item" ? (itemTitle === null ? scope.item : plainProse(itemTitle)) : `${PURPOSE_TITLE[scope.purpose]}: ${reviewTitle}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

/** Why a thread can't work on the tip branch. A round's author works there, so no round can be sent either. */
export const noTipCheckout = (tip: string): string => `No checkout has ${tip} out, so a thread can't work on it directly.`;

/** What a mode means, said the same way in the composer and to the agent. */
export const MODE_LABEL: Readonly<Record<ThreadMode, string>> = { worktree: "Own worktree", tip: "On the tip branch" };

// ---- a dive's phase ----

/** How many idle interval readings in a row say a run has ended, with no question and no dive left behind. */
export const SETTLED_POLLS = 2;
/** How many interval readings in a row in one phase that waits on the user, before the dive is left alone. About a minute. */
export const REST_POLLS = 20;
/** How long after a landed dive is binned a dive in progress nested in it is kept, so Undo brings it back whole. */
export const UNDO_MS = 10_000;

/**
 * What T3 says a thread's run is doing. T3's own word decides first, since both run ids are set while a run prepares.
 * A word the app doesn't know reads by `activeRunId` alone, which is null only when no run is running and none is queued.
 */
export function runState(status: ThreadStatus): "preparing" | "running" | "idle" {
  if (status.status === "starting" || status.status === "preparing") return "preparing";
  return status.activeRunId !== null || status.status === "running" ? "running" : "idle";
}

/** Which class each thread the app starts with no worktree is in. The window says once in a run of each class. */
export const UNASKED_CLASS: Record<UnaskedThread, UnaskedClass> = { ask: "talk", disposable: "talk", dive: "talk", author: "tip", tip: "tip" };

/**
 * The thread that asked for no worktree and was given one, or null. Every thread the app starts with no `--worktree` is
 * checked, so a worktree T3 names for one came from T3's own default. A thread the app started with a worktree, and one
 * an agent attached itself, are not. An empty path is none.
 */
export function unaskedWorktree(thread: ShownThread, shown: Pick<Shown, "worktreePath">): UnaskedThread | null {
  if (thread === "worktree" || thread === "attached" || shown.worktreePath === null || shown.worktreePath.trim() === "") return null;
  return thread;
}

/**
 * Which kind of thread a review's thread row is, for `unaskedWorktree`. A row with no message is one `review new --thread`
 * attached. A row started with no worktree is the author a round started, or a thread on the tip.
 */
export function reviewThreadKind(row: { readonly message: string | null; readonly mode: ThreadMode; readonly branch: string | null; readonly purpose: ThreadPurpose | null }): ShownThread {
  if (row.message === null) return "attached";
  if (row.mode === "worktree" && row.branch !== null) return "worktree";
  return row.purpose === "rounds" ? "author" : "tip";
}

const delivered = (turn: DiveTurn): boolean => turn.kind === "question" || turn.delivery.state === "sent";

/**
 * The tail of a dive's log: every turn after its last question, and every turn before that question that T3 has not
 * taken. With no question it is every turn. So words that never reached T3 stay in the tail whatever the agent asks next.
 */
export function diveTail(turns: readonly DiveTurn[]): readonly DiveTurn[] {
  const last = turns.findLastIndex((turn) => turn.kind === "question");
  return turns.filter((turn, index) => index > last || !delivered(turn));
}

/** The dive's open question: its last question, while the tail is empty. Only an open question takes an answer in the window. */
export function openQuestion(turns: readonly DiveTurn[]): DiveQuestion | null {
  const last = turns.findLast((turn) => turn.kind === "question");
  return last === undefined || diveTail(turns).length > 0 ? null : { seq: last.seq, number: last.number, text: last.text, options: last.options };
}

/**
 * A dive's phase: what its rows store, read against the poller's last reading of T3. `t3` is null when nothing has been
 * read since the dive was last written to. It takes no clock, and nothing it answers is ever stored.
 */
export function divePhase(facts: DiveFacts, t3: T3Reading | null): DivePhase {
  if (facts.kind === "landed" || facts.kind === "dropped") return { kind: facts.kind };
  if (facts.kind === "unstarted") return facts.error === null ? { kind: "starting" } : { kind: "start_failed", error: facts.error };
  if (t3?.kind === "gone") return { kind: "lost" };
  const tail = diveTail(facts.turns);
  // A turn T3 refused holds every turn behind it, so it is said before a turn that is still on its way.
  for (const turn of tail) if (turn.kind !== "question" && turn.delivery.state === "failed") return { kind: "unsent", error: turn.delivery.error };
  if (tail.some((turn) => turn.kind !== "question" && turn.delivery.state === "waiting")) return { kind: "working", step: t3?.kind === "unreachable" ? "unreachable" : "sending" };
  const question = openQuestion(facts.turns);
  if (question !== null) return { kind: "asked", question, busy: t3?.kind === "ok" && runState(t3.status) !== "idle" };
  if (t3 === null) return { kind: "working", step: "unread" };
  if (t3.kind === "unreachable") return { kind: "working", step: "unreachable" };
  if (t3.status.pending > 0) return { kind: "blocked" };
  const run = runState(t3.status);
  if (run !== "idle") return { kind: "working", step: run };
  if (t3.idlePolls < SETTLED_POLLS) return { kind: "working", step: "between" };
  return { kind: t3.status.status === "failed" ? "run_failed" : "stopped" };
}

export function isDiveOpen(phase: DivePhase): phase is OpenDivePhase {
  return phase.kind !== "landed" && phase.kind !== "dropped";
}

/** The T3 thread a dive's rows name, or null for one that has none yet. */
export function diveThread(facts: DiveFacts): ThreadId | null {
  return facts.kind === "unstarted" ? null : facts.thread;
}

const DIVE_BUCKET: Readonly<Record<DivePhase["kind"], "wait" | "you" | "trouble" | "done">> = {
  starting: "wait",
  working: "wait",
  asked: "you",
  start_failed: "trouble",
  blocked: "trouble",
  unsent: "trouble",
  run_failed: "trouble",
  stopped: "trouble",
  lost: "trouble",
  landed: "done",
  dropped: "done",
};

/** Whose move a dive waits on: its agent's, the user's answer, the user's look at what went wrong, or nobody's. */
export function diveBucket(phase: DivePhase): "wait" | "you" | "trouble" | "done" {
  return DIVE_BUCKET[phase.kind];
}

type DiveActions = { readonly answer: boolean; readonly retry: boolean; readonly discard: boolean };
const NO_THREAD: DiveActions = { answer: false, retry: true, discard: true };
const TALKS: DiveActions = { answer: true, retry: false, discard: true };
const TALKS_AND_RETRIES: DiveActions = { answer: true, retry: true, discard: true };
const OVER: DiveActions = { answer: false, retry: false, discard: false };
const DIVE_ACTIONS: Readonly<Record<DivePhase["kind"], DiveActions>> = {
  starting: TALKS,
  working: TALKS,
  asked: TALKS,
  blocked: TALKS,
  unsent: TALKS_AND_RETRIES,
  run_failed: TALKS_AND_RETRIES,
  stopped: TALKS_AND_RETRIES,
  // There is no thread to take words.
  start_failed: NO_THREAD,
  lost: NO_THREAD,
  landed: OVER,
  dropped: OVER,
};

/** What a phase offers the user. The row, the chat and the server all ask here. */
export function diveActions(phase: DivePhase): DiveActions {
  return DIVE_ACTIONS[phase.kind];
}

/**
 * Whether nothing more happens to the dive until the user acts in the app. The poller counts toward rest only while this is
 * true. A blocked dive waits on the user in T3, which writes nothing to the dive, so it never rests.
 */
export function waitsOnUser(phase: DivePhase): boolean {
  if (phase.kind === "asked") return !phase.busy;
  return phase.kind === "unsent" || phase.kind === "run_failed" || phase.kind === "stopped" || phase.kind === "lost";
}

// ---- a dive's title, and the messages its thread gets ----

/**
 * A dive thread's title in T3: `DEEP_DIVE_<chapter title> - <item id>`, with the dive's place among its item's dives
 * after it from the second on. The chapter's title loses its backticks and is cut so the whole fits, and the item's id
 * stays whole.
 */
export function diveTitle(chapterTitle: string, item: ItemId, ordinal: number): string {
  const head = "DEEP_DIVE_";
  const tail = ` - ${item}${ordinal > 1 ? ` ${ordinal}` : ""}`;
  const room = Math.max(0, TITLE_MAX - head.length - tail.length);
  return `${head}${plainProse(chapterTitle).slice(0, room).trimEnd()}${tail}`;
}

const quoted = (text: string): string[] => text.split(/\r?\n/).map((line) => `> ${line}`.trimEnd());
const reviewCommand = (cli: string | null, home: string | null): string[] => [
  ...(cli === null ? [] : [`If \`review\` is not on your PATH, run it as \`node "${cli}"\`.`]),
  ...(home === null ? [] : [`Set REVIEW_HOME=${home} on every review command.`]),
];

/**
 * Where in the review's diff a dive's words were selected, as a sentence goes on: "the diff of `src/app.ts`, lines 3 to
 * 5 as the tip has them". The path is between backticks, so the window draws it as code.
 */
export function diveSpotText(spot: DiveSpot): string {
  const { file, lines } = spot;
  if (lines === null) return `the diff of \`${file}\``;
  const one = lines.from === lines.to;
  const which = one ? `line ${lines.from}` : `lines ${lines.from} to ${lines.to}`;
  const side = lines.side === "after" ? `as the tip has ${one ? "it" : "them"}` : `as the merge base had ${one ? "it" : "them"}`;
  return `the diff of \`${file}\`, ${which} ${side}`;
}

/**
 * The first message of a dive's thread. Its first line ends `· dive item <item>`, which the skill triggers on. The
 * second says where the user selected, or that they ask an earlier dive again, and their selection follows as a quote.
 */
export function formatDiveMessage(input: {
  readonly review: ReviewId;
  readonly dive: DiveN;
  readonly item: ItemId;
  readonly sectionHeading: string;
  readonly quote: string;
  /** Where in the review's diff the user selected, for a dive started from a diff. */
  readonly diff: DiveSpot | null;
  /** The topic of the dive this one is nested in. */
  readonly parentTopic: string | null;
  /** The dive this one asks again. */
  readonly previous: { readonly n: DiveN; readonly topic: string } | null;
  readonly cli: string | null;
  readonly home: string | null;
}): string {
  const asks =
    input.previous !== null
      ? `The user asked this before as dive ${input.previous.n}, "${input.previous.topic}". The code has changed since. Answer it again for the code as it is now:`
      : input.parentTopic !== null
        ? `The user selected this inside the dive "${input.parentTopic}", under "${input.sectionHeading}", and wants to dive deeper:`
        : input.diff !== null
          ? `The user selected this in ${diveSpotText(input.diff)}, and wants to dive deeper:`
          : `The user selected this under "${input.sectionHeading}" and wants to dive deeper:`;
  return [
    `[review] review ${input.review} · dive ${input.dive} · dive item ${input.item}`,
    asks,
    "",
    ...quoted(input.quote),
    "",
    `Handle with the use-review skill: run \`review context ${input.review}\`.`,
    ...reviewCommand(input.cli, input.home),
  ].join("\n");
}

/**
 * A message the app sends a dive's thread after its first: the user's words, or a retry. `question` is the number of the
 * question the words answer, and null for words they sent with no open question in front of them.
 */
export function formatDiveReply(input: {
  readonly review: ReviewId;
  readonly dive: DiveN;
  readonly turn: { readonly kind: "words"; readonly text: string; readonly question: number | null } | { readonly kind: "retry" };
}): string {
  const head = `[review] review ${input.review} · dive ${input.dive}`;
  if (input.turn.kind === "retry") {
    return [
      `${head} · retry`,
      "Your last turn left no question for the user and no dive.",
      "",
      `Handle with the use-review skill: run \`review context ${input.review}\`, then ask with \`review ask\` or land the dive with \`review dive\`.`,
    ].join("\n");
  }
  return [
    `${head} · ${input.turn.question === null ? "words" : `answer ${input.turn.question}`}`,
    input.turn.text,
    "",
    "Handle with the use-review skill: ask again with `review ask`, or land the dive with `review dive`.",
  ].join("\n");
}

/** What a dive's thread is told when the dive is dropped: by the user's Discard, a settle, the removal of its item, or a bin. */
export function formatDroppedMessage(review: ReviewId, dive: DiveN): string {
  return [
    `[review] review ${review} · dive ${dive} · dropped`,
    "The user dropped this dive. Nothing more is needed in this thread.",
    "",
    "Handle with the use-review skill: settle this T3 thread, then stop.",
  ].join("\n");
}

// ---- what a dive's agent reads and writes ----

const linesOf = (...texts: readonly (string | null)[]): string[] =>
  texts.flatMap((text) =>
    text === null
      ? []
      : text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== ""),
  );

/** A section's words as plain lines, for `review context`. A section the item has nothing in gives none. */
export function sectionText(content: ItemContent<unknown>, section: SectionId): readonly string[] {
  switch (section) {
    case "summary":
      return linesOf(content.summary);
    case "shot":
      return linesOf(content.shots[0]?.label ?? null, content.shots[0]?.note ?? null, content.noShots);
    case "needs":
      return linesOf(...content.open);
    case "risk":
      return linesOf(...content.cons.slice(0, RISK_SHOWN));
    case "ruling":
      return linesOf(...content.quotes.flatMap((quote) => [quote.question, quote.answer]), ...content.notRuled);
    case "shots":
      return linesOf(...content.shots.slice(1).flatMap((shot) => [shot.label, shot.note]));
    case "arch":
      return linesOf(content.arch?.caption ?? null, ...[content.arch?.before, content.arch?.after].map((side) => (side?.kind === "text" ? side.src : null)));
    case "excerpts":
      return linesOf(...content.excerpts.map((excerpt) => (excerpt.caption.trim() === "" ? excerpt.file : `${excerpt.caption} (${excerpt.file})`)));
    case "weigh":
      return linesOf(...content.pros.map((pro) => `for: ${pro}`), ...content.cons.map((con) => `against: ${con}`));
    case "tests":
      return linesOf(...content.tests.flatMap((test) => [`${test.name} (${test.file})`, test.proves, test.mutation]));
    case "files":
      return linesOf(...content.files);
    case "history":
      return linesOf(content.history);
  }
}

// ---- a comment chain ----

/** The round of a chain's latest request, or null while that request waits in the open round or the chain has none. */
export function chainRound(entries: readonly ChainEntry[]): RoundN | null {
  const request = entries.findLast((entry) => entry.kind === "request");
  return request?.kind === "request" ? request.round : null;
}

/** Where in a chain's log the last reply from `by` is, or -1 for none. */
const lastReplyBy = (entries: readonly ChainEntry[], by: ReplyBy["kind"]): number => entries.findLastIndex((entry) => entry.kind === "reply" && entry.by.kind === by);

/**
 * A chain's state as the user reads it, from what its rows store, how the round of its latest request stands, null
 * while that request waits in the open round, and how its Asks stand, null for a chain with none. Approval wins, since
 * nothing but the user's next words clears it. A reply last waits on the user, whoever wrote it. Otherwise the user's
 * latest request or Ask decides, past any plain comment: a round or an Ask still being sent, worked on or blocked waits
 * on an agent, and anything else is open, a request still in the open round among them. What each agent still owes is
 * `owedRequests` and `asksOwed`, and a round counts from those, not from this.
 */
export function chainState(facts: ChainFacts, round: RoundStatus | null, ask: AskStatus | null): ChainState {
  if (facts.approvedAt !== null) return "approved";
  if (facts.entries.at(-1)?.kind === "reply") return "waiting";
  const latest = facts.entries.findLast((entry) => entry.kind === "request" || entry.kind === "ask");
  if (latest === undefined) return "open";
  const standing = latest.kind === "ask" ? ask : round;
  return standing?.kind === "sending" || standing?.kind === "working" || standing?.kind === "blocked" ? "working" : "open";
}

export const CHAIN_STATE_LABEL: Readonly<Record<ChainState, string>> = {
  open: "Open",
  working: "Working",
  waiting: "Waiting",
  approved: "Approved",
};

// ---- a round ----

/** Whether an entry is a request one of `rounds` sent. */
const sentIn = (entry: ChainEntry, rounds: ReadonlySet<RoundN>): boolean => entry.kind === "request" && entry.round !== null && rounds.has(entry.round);

/**
 * How many of a chain's requests that `rounds` sent no reply from the author follows. One reply answers every request
 * before it, and a request in an approved chain waits on nobody.
 */
function owedRequests({ approvedAt, entries }: ChainFacts, rounds: ReadonlySet<RoundN>): number {
  if (approvedAt !== null) return 0;
  const lastReply = lastReplyBy(entries, "author");
  return entries.filter((entry, i) => i > lastReply && sentIn(entry, rounds)).length;
}

/** How many of a round's requests no reply follows in their chain. */
export function unanswered(chains: readonly ChainFacts[], round: RoundN): number {
  const sent = new Set([round]);
  return chains.reduce((count, facts) => count + owedRequests(facts, sent), 0);
}

/** Whether any of `rounds` asks about a chain: it sent one of the chain's requests. */
export const asksAbout = ({ entries }: ChainFacts, rounds: ReadonlySet<RoundN>): boolean => entries.some((entry) => sentIn(entry, rounds));

/**
 * How a chain that `rounds` ask about stands for the thread they were sent to: `approved` when the user approved it,
 * which then owes no reply, `owed` while a request they sent has no reply after it, and `replied` once one follows.
 */
export const chainReply = (facts: ChainFacts, rounds: ReadonlySet<RoundN>): ChainReply =>
  facts.approvedAt !== null ? "approved" : owedRequests(facts, rounds) > 0 ? "owed" : "replied";

/** The trailer a commit that answers a chain carries. It names the review too, since one repo can hold several reviews. */
export const commentTrailer = (review: ReviewId, chain: ChainN): string => `${COMMENT_TRAILER}: ${review}/${chain}`;

/**
 * The items each chain's commits touched: every item that lists a file a commit trailed with the chain changed, in the
 * order `items` gives, without the chain's own item. `chains` maps each chain to its item, or to null for one about the
 * whole review. A trailer counts only when it names `review` and one of `chains`, and a chain that touched nothing is
 * left out.
 */
export function touchedItems(
  commits: readonly TrailedCommit[],
  review: ReviewId,
  chains: ReadonlyMap<ChainN, ItemId | null>,
  items: ReadonlyMap<ItemId, readonly string[]>,
): ReadonlyMap<ChainN, readonly ItemId[]> {
  const changed = new Map<ChainN, Set<string>>();
  for (const commit of commits) {
    for (const value of commit.trailers) {
      const slash = value.lastIndexOf("/");
      const n = value.slice(slash + 1);
      if (slash < 0 || value.slice(0, slash) !== review || !/^[1-9]\d*$/.test(n)) continue;
      const chain = Number(n) as ChainN;
      if (!chains.has(chain)) continue;
      const files = changed.get(chain) ?? changed.set(chain, new Set()).get(chain)!;
      for (const file of commit.files) files.add(file);
    }
  }
  const touched = new Map<ChainN, ItemId[]>();
  for (const [chain, files] of [...changed].sort(([a], [b]) => a - b)) {
    const own = chains.get(chain);
    const hit = [...items].flatMap(([item, listed]) => (item !== own && listed.some((f) => files.has(f)) ? [item] : []));
    if (hit.length > 0) touched.set(chain, hit);
  }
  return touched;
}

/**
 * How a thread's run stands for words it owes a reply to, from the poller's last reading of it. A run has ended once
 * `SETTLED_POLLS` idle readings in a row agree. T3's word `failed` makes it failed, and any other end stopped. No
 * reading yet, or a T3 that didn't answer, reads as at work, and a request of the agent's own that waits on the user in
 * T3 as blocked.
 */
function threadRun(t3: T3Reading | null): "working" | "blocked" | "stopped" | "failed" | "lost" {
  if (t3 === null || t3.kind === "unreachable") return "working";
  if (t3.kind === "gone") return "lost";
  if (t3.status.pending > 0) return "blocked";
  if (runState(t3.status) !== "idle" || t3.idlePolls < SETTLED_POLLS) return "working";
  return t3.status.status === "failed" ? "failed" : "stopped";
}

/** How the author's run stands for a round it owes replies to. A request the author waits on in T3 reads as at work. */
export function authorRun(t3: T3Reading | null): RoundStatus {
  const run = threadRun(t3);
  return { kind: run === "blocked" ? "working" : run };
}

/**
 * Where a round stands: its delivery first, then its replies, then the author's run. A settled review's author is read
 * no more, so a round of it that still owes replies has stopped.
 */
export function roundStatus(delivery: Delivery, unansweredRequests: number, t3: T3Reading | null, settled: boolean): RoundStatus {
  if (delivery.state === "waiting") return { kind: "sending" };
  if (delivery.state === "failed") return { kind: "unsent", error: delivery.error };
  if (unansweredRequests === 0) return { kind: "answered" };
  return settled ? { kind: "stopped" } : authorRun(t3);
}

/** A round or an Ask at rest takes no more readings until it is sent again. */
export const roundAtRest = (status: AskStatus): boolean => status.kind === "stopped" || status.kind === "failed" || status.kind === "lost";

/** Whether Retry sends a round or an Ask again: T3 never took it, or its thread is no longer working on it. */
export const roundRetries = (status: AskStatus): boolean => status.kind === "unsent" || roundAtRest(status);

/** How much of a request a round's row shows. */
const ROUND_WORDS = 80;

/** The start of a request's words, on one line, as a round's row shows them. */
export function roundWords(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > ROUND_WORDS ? `${line.slice(0, ROUND_WORDS - 1).trimEnd()}…` : line;
}

/**
 * The one message a round sends the review's author, which is also the first message of an author a send starts. Its
 * first line ends `· round <n>`, which the skill triggers on. It counts the chains the author replies in, since one
 * reply answers every request of a chain. The requests themselves are in `review context`.
 */
export function formatRoundMessage(input: {
  readonly review: ReviewId;
  readonly round: RoundN;
  readonly chains: number;
  readonly cli: string | null;
  readonly home: string | null;
}): string {
  return [
    `[review] review ${input.review} · round ${input.round}`,
    `The user asks for changes in ${input.chains} comment chain${input.chains === 1 ? "" : "s"}.`,
    "",
    `Handle with the use-review skill: run \`review context ${input.review}\`.`,
    ...reviewCommand(input.cli, input.home),
  ].join("\n");
}

// ---- an Ask ----

type AskEntry = Extract<ChainEntry, { readonly kind: "ask" }>;

/**
 * Where a chain's Asks stand with T3, as one delivery: the first Ask T3 refused, else a start of the chain's thread that
 * failed, else an Ask still on its way, else the latest, which T3 took. Nothing is sent past an Ask T3 refused. Null for
 * a chain with no Ask.
 */
export function askDelivery(thread: AskThread, entries: readonly ChainEntry[]): Delivery | null {
  const asks = entries.filter((entry): entry is AskEntry => entry.kind === "ask");
  const latest = asks.at(-1);
  if (latest === undefined) return null;
  const refused = asks.find((ask) => ask.delivery.state === "failed");
  if (refused !== undefined) return refused.delivery;
  if (thread.kind === "none" && thread.error !== null) return { state: "failed", error: thread.error };
  return asks.find((ask) => ask.delivery.state === "waiting")?.delivery ?? latest.delivery;
}

/** The chain's Asks since the Ask thread's last reply, oldest first: every question it owes an answer. One reply answers them all. */
export function asksOwed(entries: readonly ChainEntry[]): readonly AskEntry[] {
  const lastReply = lastReplyBy(entries, "ask");
  return entries.filter((entry, i): entry is AskEntry => i > lastReply && entry.kind === "ask");
}

/**
 * Where a chain's Asks stand, or null for a chain with none: their delivery first, then whether any is still owed an
 * answer, then its thread's run. A settled review's Ask thread is read no more, so an Ask of it still owed has stopped.
 */
export function askStatus(thread: AskThread, entries: readonly ChainEntry[], t3: T3Reading | null, settled: boolean): AskStatus | null {
  const delivery = askDelivery(thread, entries);
  if (delivery === null) return null;
  if (delivery.state === "waiting") return { kind: "sending" };
  if (delivery.state === "failed") return { kind: "unsent", error: delivery.error };
  if (asksOwed(entries).length === 0) return { kind: "answered" };
  return settled ? { kind: "stopped" } : { kind: threadRun(t3) };
}

/**
 * What taking a chain's Asks up again after they came to rest does, beyond making each refused Ask and a failed start
 * wait to be sent again. A thread T3 lost is let go, so the next send starts another. `again` sends the latest Ask once
 * more when T3 took it, for Retry on a run that ended with no reply or on a lost thread; `resend` is its seq.
 */
export function askRevival(status: AskStatus, entries: readonly ChainEntry[], again: boolean): { readonly dropThread: boolean; readonly resend: number | null } {
  const latest = entries.findLast((entry): entry is AskEntry => entry.kind === "ask");
  return { dropThread: status.kind === "lost", resend: again && latest?.delivery.state === "sent" ? latest.seq : null };
}

/** A chain's thread's title in T3: `head` and the start of the user's words, on one line. */
function chainThreadTitle(head: string, words: string): string {
  const title = `${head}${words.replace(/\s+/g, " ").trim()}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

/** An Ask thread's title in T3: `COMM - ` and the start of the user's words, on one line. */
export const askTitle = (words: string): string => chainThreadTitle("COMM - ", words);

/** A selection as a chain's own thread is told of it: where the user made it, then their words, quoted. */
const selectionLines = (about: Extract<ChainAnchor, { kind: "section" | "diff" }>): string[] => [
  about.kind === "section" ? `The user selected this under "${SECTION_HEADING[about.section]}" in item ${about.item}:` : `The user selected this in ${diveSpotText(about.diff)}, in item ${about.item}:`,
  "",
  ...quoted(about.quote),
];

/**
 * The message an Ask sends the chain's thread: the first message of a thread it starts, and each later Ask's turn. Its
 * first line ends `· chain <n> · ask`, which the skill triggers on. It quotes what the chain is about and the user's
 * question. The chain's log is in `review context`.
 */
export function formatAskMessage(input: {
  readonly review: ReviewId;
  readonly chain: ChainN;
  readonly about: ChainAnchor;
  readonly question: string;
  readonly cli: string | null;
  readonly home: string | null;
}): string {
  const { about } = input;
  const where =
    about.kind === "review"
      ? ["The user asks about the review as a whole:"]
      : about.kind === "item"
        ? [`The user asks about item ${about.item} as a whole:`]
        : [...selectionLines(about), "", "They ask:"];
  return [
    `[review] review ${input.review} · chain ${input.chain} · ask`,
    ...where,
    "",
    ...quoted(input.question),
    "",
    `Handle with the use-review skill: run \`review context ${input.review}\`.`,
    ...reviewCommand(input.cli, input.home),
  ].join("\n");
}

// ---- a disposable thread ----

/**
 * Where a chain's disposable thread stands: none before Discuss in T3 was pressed, then starting until T3 answers, and
 * started or failed after. A start the app never heard back from was stored as failed when it opened again.
 */
export function disposableThread(facts: DiscussFacts): DisposableThread {
  if (facts.thread !== null) return { kind: "started", link: facts.link };
  if (facts.error !== null) return { kind: "failed", error: facts.error };
  return facts.at === null ? { kind: "none" } : { kind: "starting" };
}

/** A disposable thread's title in T3: `DISP - ` and the start of the chain's first words, on one line. */
export const discussTitle = (words: string): string => chainThreadTitle("DISP - ", words);

/** Where an agent that changes nothing reads the tip's code. T3 runs its thread in the project's folder, which may have another branch out. */
export function readInText(readIn: DiveReadIn, tip: string): string {
  switch (readIn.kind) {
    case "checkout":
      return `Read in ${readIn.path}, which has ${tip} out. Change no file.`;
    case "git":
      return `No checkout has ${tip} out. Read files as the tip has them with \`git show ${readIn.tipSha}:<path>\` and \`git grep <pattern> ${readIn.tipSha}\`. Change no file.`;
    case "unknown":
      // A reason is a sentence of its own, so the full stop it ends with is not written twice.
      return `Git can't read the repository now: ${readIn.reason.replace(/\.$/, "")}. Run review context again before you read code. Change no file.`;
  }
}

/** What a disposable thread is told of what it may do, in its first message and in `review context`. */
export const discussRules = (review: ReviewId): readonly string[] => [
  "This thread is for talk. Change no code, and write nothing to the review.",
  "What the user decides reaches the code through a request they write in Review Assistant.",
  "The user settles this thread themselves, so leave it open.",
  `\`review context ${review}\` reads the chain again.`,
];

/** How much of a chain's words a disposable thread's first message quotes. `review context` prints the rest. */
export const DISCUSS_QUOTE_MAX = 8000;

/** Who wrote an entry of a chain, as a disposable thread's first message says it over the entry's words. */
function writtenBy(entry: ChainEntry): string {
  switch (entry.kind) {
    case "comment":
      return "The user commented:";
    case "ask":
      return "The user asked:";
    case "request":
      return "The user asked for a change:";
    case "reply":
      return entry.by.kind === "author" ? `Thread ${entry.by.thread}, the review's author, replied:` : "The chain's Ask thread answered:";
  }
}

/**
 * The first message of a chain's disposable thread. Its first line ends `· chain <n> · discuss`, which the skill
 * triggers on. It names the item, quotes the selection as an Ask's message does, gives the chain so far with who wrote
 * each entry, says where to read the code, and states the thread's rules. It quotes the newest entries whose words
 * fit in `DISCUSS_QUOTE_MAX` characters, always the newest, and says how many earlier ones `review context` prints,
 * so the first message of a long chain stays a size the agent reads whole.
 */
export function formatDiscussMessage(input: {
  readonly review: ReviewId;
  readonly chain: ChainN;
  readonly about: ChainAnchor;
  /** The title of the chain's item, or null for a chain about the whole review or one whose item was removed. */
  readonly itemTitle: string | null;
  readonly entries: readonly ChainEntry[];
  readonly readIn: string;
  readonly cli: string | null;
  readonly home: string | null;
}): string {
  const { about, entries } = input;
  const item = about.kind === "review" ? null : `item ${about.item}${input.itemTitle === null ? "" : `, "${plainProse(input.itemTitle)}"`}`;
  const where =
    about.kind === "review"
      ? ["The chain is about the review as a whole."]
      : about.kind === "item"
        ? [`The chain is about ${item} as a whole.`]
        : [`The chain is about ${item}.`, ...selectionLines(about)];
  let room = DISCUSS_QUOTE_MAX;
  let from = entries.length;
  // The newest entry is always quoted. No entry is longer than a chain's words may be, which is half the room.
  while (from > 0 && (from === entries.length || (entries[from - 1]?.text.length ?? 0) <= room)) {
    from -= 1;
    room -= entries[from]?.text.length ?? 0;
  }
  const left = from;
  return [
    `[review] review ${input.review} · chain ${input.chain} · discuss`,
    "The user wants to talk this chain through with you before they decide what to ask for.",
    "",
    ...where,
    "",
    "The chain so far, oldest first:",
    ...(left === 0 ? [] : ["", `${left} earlier ${left === 1 ? "entry is" : "entries are"} left out here. \`review context ${input.review}\` prints the whole chain.`]),
    ...entries.slice(left).flatMap((entry) => ["", writtenBy(entry), "", ...quoted(entry.text)]),
    "",
    input.readIn,
    "",
    ...discussRules(input.review),
    "",
    "Handle with the use-review skill: talk with the user in this thread.",
    ...reviewCommand(input.cli, input.home),
  ].join("\n");
}

/**
 * A text as lines with nothing after their last character, as a snippet is compared. A byte order mark at the text's
 * start is no part of its first line, so one is taken off.
 */
const bareLines = (text: string): string[] =>
  text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .map((line) => line.trimEnd());

/** A line with its indentation taken off. */
const unindented = (line: string): string => line.replace(/^[ \t]+/, "");

/** `lines` with the indentation every non-blank one shares taken off. */
function dedent(lines: readonly string[]): string[] {
  const indents = lines.filter((line) => line !== "").map((line) => /^[ \t]*/.exec(line)?.[0] ?? "");
  let shared = indents[0] ?? "";
  for (const indent of indents) while (!indent.startsWith(shared)) shared = shared.slice(0, -1);
  return lines.map((line) => (line === "" ? "" : line.slice(shared.length)));
}

/**
 * Whether a file's text holds a snippet's code as whole lines next to each other. Line endings and trailing whitespace
 * are not compared, and neither is indentation that every line of the snippet shares. A fragment of a line is not a
 * whole line, and an ellipsis is a line the file doesn't have.
 */
export function snippetInFile(code: string, fileText: string): boolean {
  const all = bareLines(code);
  const first = all.findIndex((line) => line !== "");
  if (first < 0) return false;
  const want = dedent(all.slice(first, all.findLastIndex((line) => line !== "") + 1));
  const file = bareLines(fileText);
  const head = unindented(want[0] ?? "");
  for (let at = 0; at + want.length <= file.length; at += 1) {
    // A run can match only where the file has the snippet's first line, whatever its indentation. Dedenting a run at
    // every line of the file would cost the file's lines times the snippet's.
    if (unindented(file[at] ?? "") !== head) continue;
    const run = dedent(file.slice(at, at + want.length));
    if (run.every((line, index) => line === want[index])) return true;
  }
  return false;
}

// ---- which thread may run which command ----

/** What a disposable thread is told when it would write to the review. It names how a change is asked for. */
export const DISCUSS_WRITES_NOTHING = "This thread is for talk, so it writes nothing to the review: the user asks for a change by writing a request in Review Assistant.";
/** What a dive's agent is told when it would write an item. */
export const DIVE_WRITES_NO_ITEM = "A dive's thread answers a question. It writes no item.";
/** What an Ask's agent is told when it would read an item to write it, or write one. */
export const ASK_WRITES_NO_ITEM = "An Ask's thread answers a question in its chain with review reply. It changes no code and writes no item.";

/**
 * The thread an agent command comes from, as the review knows it: the review's author, another of its threads, a dive's,
 * a chain's Ask thread, a chain's disposable thread, or one it doesn't know, which a command run outside T3 is too.
 */
export type Caller = "author" | "thread" | "dive" | "ask" | "disposable" | "unknown";

/** The agent commands that take the calling thread. */
export type AgentCommand = "context" | "validate" | "commit" | "remove" | "reply" | "ask" | "dive";

/**
 * What a command does with a caller: lets it through to the command's own checks, or refuses it with `invalid_action`
 * and a sentence. A refusal `beforeSettled` is said whatever state the review is in, and any other only once a settled
 * review's own refusal is not.
 */
export type CallRule = { readonly kind: "through" } | { readonly kind: "refused"; readonly message: string; readonly beforeSettled: boolean };

const THROUGH: CallRule = { kind: "through" };
const TALK: CallRule = { kind: "refused", message: DISCUSS_WRITES_NOTHING, beforeSettled: true };
const DIVE_NO_ITEM: CallRule = { kind: "refused", message: DIVE_WRITES_NO_ITEM, beforeSettled: false };
const ASK_NO_ITEM: CallRule = { kind: "refused", message: ASK_WRITES_NO_ITEM, beforeSettled: false };

/** Which thread may run which command. A thread's kind decides it, never the state of its dive, chain or round. */
export const CALLS: { readonly [C in AgentCommand]: { readonly [K in Caller]: CallRule } } = {
  context: { author: THROUGH, thread: THROUGH, dive: THROUGH, ask: THROUGH, disposable: THROUGH, unknown: THROUGH },
  validate: { author: THROUGH, thread: THROUGH, dive: THROUGH, ask: THROUGH, disposable: THROUGH, unknown: THROUGH },
  commit: { author: THROUGH, thread: THROUGH, dive: DIVE_NO_ITEM, ask: ASK_NO_ITEM, disposable: TALK, unknown: THROUGH },
  remove: { author: THROUGH, thread: THROUGH, dive: DIVE_NO_ITEM, ask: ASK_NO_ITEM, disposable: TALK, unknown: THROUGH },
  reply: { author: THROUGH, thread: THROUGH, dive: THROUGH, ask: THROUGH, disposable: TALK, unknown: THROUGH },
  ask: { author: THROUGH, thread: THROUGH, dive: THROUGH, ask: THROUGH, disposable: TALK, unknown: THROUGH },
  dive: { author: THROUGH, thread: THROUGH, dive: THROUGH, ask: THROUGH, disposable: TALK, unknown: THROUGH },
};

/** The sentence `command` refuses `caller` with at this point, before a settled review's refusal or after it, or null. */
export function callRefusal(command: AgentCommand, caller: Caller, beforeSettled: boolean): string | null {
  const rule = CALLS[command][caller];
  return rule.kind === "refused" && rule.beforeSettled === beforeSettled ? rule.message : null;
}

/** What a review thread's commit note says. A thread that writes the review's items says what it wrote, and one that changes code says what changed. */
const NOTE_SAYS: Readonly<Record<ThreadPurpose, string>> = { generate: "what you wrote", cover: "what you wrote", tighten: "what you wrote", general: "what changed", rounds: "what changed" };

/**
 * The commands `review context` tells `caller` to run next. A disposable thread answers the user. A settled review takes
 * no commit, so it has none, and neither has a thread whose item is gone. The author answers what its rounds owe, an
 * Ask's thread its questions, and a dive in progress asks or lands, its file named for the review and the dive so two
 * dives at once never write the same one. Any other thread pulls and commits its item, or the review.
 */
export function contextNext(
  id: ReviewId,
  caller: Caller,
  at: {
    readonly settled: boolean;
    readonly itemGone: boolean;
    readonly rounds: AgentRounds | null;
    readonly ask: AgentAsk | null;
    readonly dive: AgentDive | null;
    readonly item: ItemId | null;
    readonly scope: ThreadScope | null;
  },
): readonly string[] {
  if (caller === "disposable") return at.settled ? [] : ["Answer the user in this T3 thread."];
  if (at.settled || at.itemGone) return [];
  if (at.rounds !== null) return [`review pull ${id}`, `review commit ${id} --note "<what changed>"`, ...at.rounds.chains.filter((chain) => chain.reply === "owed").map((chain) => `review reply ${id} ${chain.n} -- "<what changed and why>"`)];
  if (at.ask !== null) return at.ask.questions.length === 0 ? [] : [`review reply ${id} ${at.ask.n} -- "<your answer>"`];
  if (at.dive !== null) return at.dive.state === "open" ? [`review ask ${id} "<question>" --option "<a>" --option "<b>"`, `review dive ${id} --from <temp folder>/dive-${id}-${at.dive.n}.json`] : [];
  if (at.item !== null) return [`review pull ${id} --item ${at.item}`, `review commit ${id} --note "<what changed>"`];
  return [`review pull ${id}`, `review commit ${id} --note "<${at.scope?.kind === "review" ? NOTE_SAYS[at.scope.purpose] : "what changed"}>"`];
}
