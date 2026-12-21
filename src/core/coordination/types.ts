/** What the coordinator stores and what it answers with. Nothing here talks to git, T3 or the database. */
import type { WriterModel } from "../bridge/models";
import type { ChainAnchor, ChainN, ItemId, ReviewId, RoundN, ThreadId, ThreadN } from "../types";

/** One of the user's requests: an entry of a chain's log. */
export type RequestRef = { readonly review: ReviewId; readonly chain: ChainN; readonly seq: number };
export const requestKey = ({ review, chain, seq }: RequestRef): string => `${review}/${chain}#${seq}`;

/** A file's content by path: a git blob id, a hash of what is on disk, or null where the file isn't there. */
export type Versions = Readonly<Record<string, string | null>>;

/** A request as the planner reads it. `files` is null for one about the whole review, which may touch anything. */
export type PlannedRequest = RequestRef & { readonly anchor: ChainAnchor; readonly files: readonly string[] | null; readonly text: string };

/** The commit the user was looking at. `exact` is false when it was worked out from the branch's reflog later. */
export type RequestBasis = { readonly head: string; readonly versions: Versions; readonly exact: boolean };

/**
 * What became of a request. The first three rows need nothing more. A request with a null outcome has not been worked
 * on, or its writer is still at work.
 */
export type Outcome =
  /** Replied to, and a commit on the branch carries its trailer. */
  | "changed"
  /** Replied to with "Not changed", or with a question for the user. */
  | "unchanged"
  | "asked"
  /** The user approved the chain before a writer took it. */
  | "resolved"
  /** The user picked a conflicting request over this one. */
  | "superseded"
  | "cancelled"
  /** The user read what the writer left and took it as it is. */
  | "acknowledged"
  /** A commit carries its trailer and no reply says so. Only the reply is missing, so nothing writes it again. */
  | "committed"
  /** The reply claims a change that no commit carries. */
  | "unverified"
  /** Neither a commit nor a reply. */
  | "unanswered";

export type Claim = "change" | "none" | "question";

/**
 * What a writer can say of its own reply: it changed the code, it changed nothing, or it needs the user's answer first.
 * A reply that says nothing is read for it. None of these is proof, so "changed" still needs a commit, and none approves.
 */
export const REPLY_OUTCOMES = ["changed", "unchanged", "question"] as const;
export type ReplyOutcome = (typeof REPLY_OUTCOMES)[number];

/** The outcomes the user gave. No later reply or commit changes one, though it may name the same chain. */
const USERS_OUTCOMES: ReadonlySet<Outcome> = new Set(["resolved", "superseded", "cancelled", "acknowledged"]);
export const closedByUser = (outcome: Outcome | null): boolean => outcome !== null && USERS_OUTCOMES.has(outcome);

const SETTLED_OUTCOMES: ReadonlySet<Outcome> = new Set(["changed", "unchanged", "asked", "resolved", "superseded", "cancelled", "acknowledged"]);
export const accountedFor = (outcome: Outcome | null): boolean => outcome !== null && SETTLED_OUTCOMES.has(outcome);

export type CoordinatedRequest = PlannedRequest & {
  readonly round: RoundN | null;
  readonly requestedAt: string;
  readonly basis: RequestBasis | null;
  readonly assignment: number | null;
  readonly duplicateOf: RequestRef | null;
  readonly outcome: Outcome | null;
  /** The entry that answered it, once the assigned writer replied. */
  readonly replySeq: number | null;
  /** What that reply says it did. */
  readonly claim: Claim | null;
  /** The commits that carry its chain's trailer, made since its assignment was first sent. */
  readonly commits: readonly string[];
  /** Actual changed files in each of the linked commits, even when different from the proposed scope. */
  readonly commitFiles?: Readonly<Record<string, readonly string[]>>;
  /** The app wrote the reply from those commits, since its writer stopped without one. */
  readonly recovered: boolean;
};

/**
 * `queued` waits for the checkout. `preparing` and `dispatching` hold it: nothing has left the app in the first, and T3
 * may have the message in the second. `working` holds it until the writer's run ends. `unknown` still holds it, since a
 * writer may be running, whatever it replied or committed. The rest hold nothing.
 */
export type AssignmentState = "queued" | "held" | "preparing" | "dispatching" | "working" | "unknown" | "unsent" | "attention" | "done" | "cancelled";

export type Assignment = {
  readonly id: number;
  readonly review: ReviewId;
  readonly round: RoundN;
  readonly checkout: string;
  readonly branch: string;
  readonly state: AssignmentState;
  /** Why these requests share a writer. */
  readonly grouping: string;
  /** The commit and file versions when the group was made. */
  readonly head: string;
  readonly versions: Versions;
  /** The commit its first attempt was sent at, which its trailers are looked for after. */
  readonly sentHead: string | null;
  /** Why it needs the user, or null. */
  readonly problem: string | null;
  /** What the user said when they settled a conflict, which the writer is told. */
  readonly guidance: string | null;
  /** The plan the user reviewed for the batch this came in, which its writer is told as guidance. Null or absent for none. */
  readonly plan?: string | null;
  /** The choice for this assignment, retained across queueing, retries and restarts. */
  readonly writerModel?: WriterModel;
  /** Retry in a new session, whatever the last one was. */
  readonly fresh: boolean;
  readonly createdAt: string;
  readonly endedAt: string | null;
};

export type Attempt = {
  readonly assignment: number;
  readonly n: number;
  /** The review's thread and its T3 id, null until T3 gives them. */
  readonly thread: ThreadN | null;
  readonly threadId: ThreadId | null;
  readonly head: string;
  readonly versions: Versions;
  readonly sinceRequest: readonly string[];
  readonly sinceAssignment: readonly string[];
  readonly prompt: string;
  /** The thread's newest run before the send, undefined while unknown, and whether a newer one was seen. */
  readonly knownRun: string | null | undefined;
  readonly ran: boolean;
  /** The run T3 said it made for this message. Null when it named none. */
  readonly run: string | null;
  readonly result: string | null;
  /** The files it left uncommitted. */
  readonly leftovers: Versions;
  readonly startedAt: string;
  readonly endedAt: string | null;
};

export type HoldKind =
  /** Two requests ask for opposite things. The user picks. */
  | "conflict"
  /** The checkout has edits nothing accounts for, or that the request would touch. */
  | "edits"
  /** The branch isn't checked out, git is in the middle of something, or git can't be read. */
  | "checkout"
  /** The review was settled first. */
  | "settled";

/** A request of a conflict, with its words and the assignment that has it, which may be another one or another review's. */
export type HeldRequest = RequestRef & { readonly text?: string; readonly assignment?: number | null };
/** Two requests that can't both be done, and why. */
export type Conflict = { readonly a: RequestRef; readonly b: RequestRef; readonly why: string };
/** \`pairs\` says which of a conflict's requests contradict each other. A hold from an earlier version has none. */
export type HoldDetail = {
  readonly requests?: readonly HeldRequest[];
  readonly pairs?: readonly Conflict[];
  readonly files?: readonly DirtyFile[];
  /** Total when the review shows a sample, with overlaps first. Decisions always use the full local snapshot. */
  readonly fileCount?: number;
};

export type Hold = {
  readonly id: number;
  readonly assignment: number;
  readonly review: ReviewId;
  readonly checkout: string;
  readonly kind: HoldKind;
  readonly message: string;
  readonly detail: HoldDetail;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
};

/** An uncommitted file. `reason` is what the app knows of it, and `touches` whether a held request covers it. */
export type DirtyFile = { readonly path: string; readonly version: string | null; readonly reason: string | null; readonly touches: boolean };

export type ConflictResolution =
  /**
   * One request goes ahead, and those that contradict it are superseded, wherever they wait. One a writer has goes on,
   * and is superseded if that writer stops without it. Requests of the conflict that contradict each other alone stay held.
   */
  | { readonly kind: "keep"; readonly request: RequestRef }
  /** Both go ahead, with the user's words on how. */
  | { readonly kind: "both"; readonly guidance: string };

/** Who may write in a checkout now. `interrupted` is an app write whose process is gone. */
export type Lease = {
  readonly checkout: string;
  readonly holder: { readonly kind: "assignment"; readonly id: number } | { readonly kind: "operation"; readonly id: number };
  readonly reason: string;
  readonly since: string;
  readonly state: "active" | "unknown" | "interrupted";
  /** The review whose private session holds it, outside any assignment. `ReviewSessions.release` gives back one that reads unknown. */
  readonly session?: ReviewId;
};

/**
 * A private session that may write in a checkout, kept as an operation that outlives the app. Nothing has left the app
 * while it is `preparing`. T3 may have the message while it is `sending`. `working` and `unknown` are as an assignment's.
 */
export type SessionLease = {
  /** The operation's id, which `Lease.holder` names. */
  readonly id: number;
  readonly review: ReviewId;
  readonly checkout: string;
  readonly state: "preparing" | "sending" | "working" | "unknown";
  /** Null until T3 gives it. */
  readonly thread: ThreadId | null;
  /** The run whose end gives the checkout back. Null until T3 names it or a reading shows it. */
  readonly run: string | null;
  /** The thread's newest run before the send, which a later one is told from. */
  readonly known: string | null;
};

export type Operation = {
  readonly id: number;
  readonly checkout: string;
  readonly reason: string;
  readonly state: "running" | "done" | "failed" | "interrupted";
  readonly headBefore: string | null;
  readonly headAfter: string | null;
  readonly error: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
};

/** What one write did to one file. `commit` is null for an edit left uncommitted. */
export type FileEffect = {
  readonly id: number;
  readonly checkout: string;
  readonly source: Lease["holder"];
  readonly review: ReviewId | null;
  readonly attempt: number | null;
  readonly commit: string | null;
  readonly path: string;
  readonly change: "added" | "modified" | "deleted";
  readonly before: string | null;
  readonly after: string | null;
  /** The requests whose chains the commit names. Empty when it names none of the assignment's. */
  readonly requests: readonly RequestRef[];
  readonly at: string;
};

export type JournalEntry = {
  readonly seq: number;
  readonly at: string;
  readonly kind: string;
  readonly checkout: string | null;
  readonly review: ReviewId | null;
  readonly assignment: number | null;
  readonly attempt: number | null;
  readonly operation: number | null;
  readonly detail: Readonly<Record<string, unknown>>;
};

/**
 * A request of the same review that another assignment has in hand, which a writer is told of so that it knows what
 * else is under way near its own work. `writing` is true while that assignment's writer may be at work.
 */
export type RelatedRequest = RequestRef & { readonly anchor: ChainAnchor; readonly files: readonly string[] | null; readonly text: string; readonly assignment: number; readonly writing: boolean };

/** A commit made between a request and its dispatch, with the reason the journal has for it. */
export type Intervening = { readonly sha: string; readonly subject: string; readonly files: readonly string[]; readonly who: string; readonly why: string | null };

export type AssignmentView = Assignment & {
  readonly expected?: string;
  readonly scopeChange?: { token: string; items: { item: ItemId; revision: number | null }[]; blocked: boolean };
  readonly inspectionOnly?: boolean;
  readonly waitsFor?:readonly number[]; readonly requests: readonly CoordinatedRequest[]; readonly attempts: readonly Attempt[]; readonly hold: Hold | null };

/** Everything a review's Status needs: its work, and who holds each checkout it is queued for. */
export type ReviewCoordination = { readonly assignments: readonly AssignmentView[]; readonly leases: readonly Lease[] };

/**
 * The failures that say no session was started and no message taken. Any other one, a timeout above all, may hide a
 * writer at work, so its checkout stays taken.
 */
const NEVER_SENT =
  /^(Private runtime (missing|failed to start|is unavailable)|Private server identity changed|(?:revdoc|Review Assistant) is closing|Choose codex or claudeAgent|Check REVIEW_MODEL|This agent cannot be started|Unable to register this checkout|No running T3 Code server uses|The server refused the arguments: |Model \S+ (is not advertised by|needs) provider |Provider instance \S+ is not registered)|No T3 Code project matches|is not a T3 thread id|is not a ref name/i;
export const neverSent = (error: string): boolean => NEVER_SENT.test(error);

/** The checkout has a writer, or may have one. Nothing was run. */
export class CheckoutBusyError extends Error {
  override readonly name = "CheckoutBusyError";
  readonly lease: Lease;
  constructor(lease: Lease) {
    const by = lease.holder.kind === "assignment" ? `assignment ${lease.holder.id}` : lease.session !== undefined ? `a session of review ${lease.session}` : "another write in the app";
    super(
      lease.state === "active"
        ? `${lease.checkout} is being written by ${by} (${lease.reason}). Wait for it to finish.`
        : `${lease.checkout} may still have a writer: ${by} (${lease.reason}) ended without the app seeing how. Check it, then release it.`,
    );
    this.lease = lease;
  }
}

export type { ChainAnchor, ItemId };

/** What the user can do about an assignment. `Rounds.coordinate` takes one. */
export type CoordinationAction = AssignmentAction
  | { readonly kind: "release_session"; readonly operation: number; readonly confirmedStopped: true };

export type AssignmentAction =
  /** Reads the writer, the checkout and the commits again now. */
  | { readonly kind: "check"; readonly assignment: number }
  /**
   * Checks again and sends what is still open, to the same session, or with `restart` to a new one. An assignment whose
   * writer may be running needs `confirmedStopped`, and is refused even then while T3 shows it at work. `attempt` is the
   * one the user looked at. Changing checkout or branch requires an explicit destination.
   */
  | { readonly kind: "retry" | "restart"; readonly assignment: number; readonly expected: string;
      readonly destination?: { branch: string; checkout: string }; readonly confirmedStopped?: boolean; readonly attempt?: number; readonly scopeToken?: string }
  | { readonly kind: "resolve_conflict"; readonly hold: number; readonly resolution: ConflictResolution }
  | { readonly kind: "account_for_edits"; readonly hold: number; readonly note: string }
  | { readonly kind: "acknowledge"; readonly expected: string; readonly assignment: number; readonly note: string }
  | { readonly kind: "cancel"; readonly expected: string; readonly assignment: number };

/** How the app last found a writer. `blocked` waits on the user for a permission. */
export type WriterReading = "unread" | "working" | "blocked" | "idle" | "unreachable" | "gone";

/** Where an assignment stands and what Retry does with it, so that nobody has to work it out from the outcomes. */
export type Recovery = {
  /**
   * `active` has the checkout and is at work. `unconfirmed` keeps it, since nothing shows that it stopped. `stopped` gave
   * it back, and `none` never had a message.
   */
  readonly writer: "none" | "active" | "unconfirmed" | "stopped";
  /** The attempt a word that the writer stopped is about. */
  readonly attempt: number | null;
  /** Committed with no reply. Retry writes these replies from the commits, and sends no writer. */
  readonly replies: readonly RequestRef[];
  /** What a writer still has to do. */
  readonly work: readonly RequestRef[];
  /** What Retry does now. `confirm_first` needs the user's word that the writer stopped, and then does the rest. */
  readonly retry: "none" | "confirm_first" | "reply" | "send" | "reply_and_send";
};
export type CoordinationView = ReviewCoordination & {
  readonly writers: Readonly<Record<number, WriterReading>>;
  /** By assignment, for each one that is not over. */
  readonly recovery?: Readonly<Record<number, Recovery>>;
};
