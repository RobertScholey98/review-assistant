import type {
  ProjectId,
  ItemId,
  ThreadN,
  DiveN,
  ChainN,
  RoundN,
  Chapter,
  StoredImage,
  ItemContent,
  ReadingPath,
  PrDescription,
  AgentSetup,
  PlanningState,
  AgentChoice,
  ReviewSession,
  FileChange,
  GitState,
  FileCoverage,
  ThreadView,
  DiveView,
  ChainExpectation,
  ChainView,
  ListedChain,
  ChangedFor,
  ChoreRound,
  ReviewRounds,
  Approval,
  Freshness,
  ItemStatus,
  ItemListing,
  ReviewSummary,
} from "../types";

export type ChapterView = Chapter & {
  /** False until the chapter has an item: it is still to come. */
  readonly ready: boolean;
  /** How many changed files its items cover. */
  readonly files: number;
};

/** A changed file, and the items that cover it. No items means nothing in the review describes it. */
export type FileView = FileChange & { readonly gap?:import("./treatments").Gap; readonly items: readonly ItemId[]; readonly fingerprint?: string; readonly coverage?: FileCoverage };

export type Tally = {
  readonly total: number;
  readonly approved: number;
  readonly stale: number;
  /** Not approved, with an open thread. */
  readonly inThread: number;
  /** Not approved, no open thread, and a chain the user hasn't approved. */
  readonly commented: number;
  /** Not approved, no open thread, and no chain the user hasn't approved. */
  readonly none: number;
};

export type ReviewListing = ReviewSummary & {
  /** Local UI only. The checkout last used to plan this review. */
  readonly checkoutPath?: string;
  /** Sessions still doing work, as distinct from historical thread handles. */
  readonly activity?: { readonly active: number; readonly waiting: number };
  readonly projectName: string;
  readonly tally: Tally;
  /** By phase: `open` counts the threads that are starting or started, and `failed` the ones whose start failed. */
  readonly threads: { readonly open: number; readonly failed: number };
  /** True while a generate thread is starting or started and the review has no items yet. */
  readonly generating: boolean;
  /**
   * True when the review could be settled: it isn't yet, the base holds the tip's commits, and every one of its items is
   * approved. A squash merge leaves the tip off the base's history, so it never reads true after one.
   */
  readonly merged: boolean;
  readonly activeAt: string;
};

export type ReviewView = {
  readonly advisoryAvailable?: true;
  readonly classicActivity?:boolean;
  readonly requestsPaused?:boolean;
  readonly fixAccepted?: import("../decisions/fixTypes").FixAccepted;
  /** Returned to the window that approved and advanced. Never restored into a different workspace. */
  readonly justApproved?: { readonly item: ItemId; readonly expected: string };
  readonly guide?: import("../planning/types").ReviewGuide;
  readonly privateRuntime?: boolean;
  readonly sessions?: readonly ReviewSession[];
  /** Snapshot of the pending requests and comparison the reviewer can send. */
  readonly batchToken?: string;
  readonly orchestrator?: AgentChoice;
  readonly requestBasis?: string;
  readonly receipt?:import("../requests/types").Receipt;
  readonly batchPlanning?: PlanningState;
  readonly chats?: readonly import("../learning/chat").ChatThread[];
  readonly learning?: readonly import("../learning/types").LearnView[];
  /** Suggested wording for unread items, private runtime only. Show one only where `withSuggestion` still fits it. */
  readonly adaptation?: { readonly stand: import("../adaptation/types").AdaptStand; readonly suggestions: readonly import("../adaptation/types").Adaptation[] };
  readonly impacts?: readonly import("../history/types").Impact[];
  readonly impactNotes?: readonly string[];
  /** Available once a command has run. Use the on-demand completion endpoint for fresh plans and logs. */
  readonly service?: import("../verification/types").ServiceView;
  readonly tests?: readonly import("../verification/types").TestStanding[];
  /** The saved decision matches this snapshot. Open Finish to recheck the checkout before using it. */
  readonly completedAt?: string;
  readonly ownership?: "mine" | "peer";
  readonly agent?: AgentChoice;
  readonly agentSetup?: AgentSetup;
  readonly coordination?: import("../coordination/types").CoordinationView;
  readonly attention?: readonly {
    id: string; title: string; detail: string; item?: ItemId; chain?: ChainN; at: string;
    target?: import("../verification/types").WorkTarget;
    kind: "request" | "fix" | "question" | "test" | "changed" | "assignment";
  }[];
  readonly review: ReviewSummary;
  readonly project: { readonly id: ProjectId; readonly name: string; readonly repoPath: string };
  readonly git: GitState;
  readonly chapters: readonly ChapterView[];
  /** In the review's own order: by chapter, then as the agent ordered them. */
  readonly items: readonly ItemListing[];
  /** The reading order an agent wrote, as it reads against the items the review has now. Null when the review has none. */
  readonly path: ReadingPath | null;
  /** How many items' words draw an `over_limit` or `style` warning. Read from the stored words each time, never stored. */
  readonly needsTightening: number;
  /** The PR description the author wrote, which the overview ends with. Null when it has written none. */
  readonly pr: PrDescription | null;
  /** Every file the diff changes, by path. Empty when git is unavailable. */
  readonly files: readonly FileView[];
  /** Every thread of the review, newest first. */
  readonly threads: readonly ThreadView[];
  readonly tally: Tally;
  /**
   * The checkout that has the tip branch out, which the review's author and any thread on the tip branch work in. Null
   * when no checkout has it, and then Send changes, Sync and Retry of a changes or sync round are off.
   */
  readonly tipCheckout: string | null;
  /** The changes rounds: the open round and each one underway. */
  readonly rounds: ReviewRounds;
  /** The chains about the whole review, by number, which the overview draws as an item draws its chains about the whole item. */
  readonly chains: readonly ChainView[];
  /** Every chain about an item, by number, those whose item was removed among them. The Comments page lists them after `chains`. */
  readonly itemChains: readonly ListedChain[];
  /**
   * What Sync would send the author now: how many items read behind the code and how many changed files no item lists,
   * both 0 while git can't be read. `round` is the review's latest sync round while it is not over, with how it stands.
   */
  readonly sync: { readonly behind: number; readonly uncovered: number; readonly round: ChoreRound | null };
  /** The review's latest tighten round while it is not over, with how it stands. `needsTightening` says what one would ask for. */
  readonly tighten: ChoreRound | null;
  /**
   * The number of the review's last sync round and of its last tighten round, over or not, and null for a kind it has
   * had none of. A Sync or a Tighten sends its kind's number back as `previous`, to say which round its user saw last.
   */
  readonly lastRound: { readonly sync: RoundN | null; readonly tighten: RoundN | null };
};

/** One writing of an item's words. */
export type ItemRevision = {
  readonly n: number;
  readonly at: string;
  /** The thread that wrote it; null for an import. */
  readonly thread: ThreadN | null;
  readonly note: string | null;
};

export type ItemView = {
  /** Computed only for a stale item with a recorded decision and a known tip. */
  readonly sinceApproval?: import("../history/types").ItemChanges;
  /** Only when a commit is cited. The text comes from Git, never from the writer. */
  readonly reasonSource?: { readonly sha: string; readonly message: string; readonly truncated: boolean } | null;
  /** Navigation targets for an excerpt at the displayed tip. */
  readonly locations?: import("../evidence").Locations;
  readonly decisionToken?: string;
  readonly id: ItemId;
  readonly content: ItemContent<StoredImage>;
  readonly revision: ItemRevision;
  /** Earlier writings, newest first, without their content. */
  readonly history: readonly ItemRevision[];
  readonly approval: Approval;
  readonly freshness: Freshness;
  readonly status: ItemStatus;
  /** The item's files as the diff has them now. A path the diff no longer changes has `change` null. */
  readonly files: readonly { readonly path: string; readonly change: FileChange | null }[];
  /** Every thread of the item, the open ones first and then the rest, newest first within each. */
  readonly threads: readonly ThreadView[];
  /** The item's dives that show, by number. The window builds the tree from each one's `parent`. */
  readonly dives: readonly DiveView[];
  /**
   * The highest number a dive of the review has, shown or not, or null before its first. A dive the window started
   * with a number up to it that `dives` leaves out has ended, or is hidden in a dive the user binned.
   */
  readonly lastDive: DiveN | null;
  /** The item's comment chains, by number. A chain whose item was removed never shows on a later item of the same id. */
  readonly chains: readonly ChainView[];
  /** The chains of other items, and of the whole review, whose commits changed one of this item's files, by number. */
  readonly changedFor: readonly ChangedFor[];
};

// ---- what the user does ----

export type UserAction =
  | import("../requests/types").PartAction
  | import("./treatments").TreatmentAction
  | { readonly kind: "approve"; readonly item: ItemId; readonly expected?: string; readonly confirmed?: string; readonly advance?: true }
  | { readonly kind: "unapprove"; readonly item: ItemId; readonly expected?: string; readonly restore?: true }
  /** Tries a start that failed again, with the same message. */
  | { readonly kind: "retry_start"; readonly thread: ThreadN }
  | { readonly kind: "close_thread"; readonly thread: ThreadN }
  | { readonly kind: "reopen_thread"; readonly thread: ThreadN }
  /** Looks at git now rather than at the tracker's next look. */
  | { readonly kind: "check" }
  | { readonly kind: "set_refs"; readonly base: string; readonly tip: string }
  | { readonly kind: "rename"; readonly title: string }
  /** `true` settles the review and closes its threads. `false` brings it back, and reopens none of them. */
  | { readonly kind: "settle"; readonly settled: boolean }
  /** The user's next words in a chain, as a request in the open round. Words in an approved chain clear the approval. */
  | { readonly kind: "request_chain"; readonly chain: ChainN; readonly text: string }
  /** Resolves a chain. Nothing else does. */
  | { readonly kind: "approve_chain"; readonly chain: ChainN; readonly expected: ChainExpectation; readonly fix?: never }
  | { readonly kind: "approve_chain"; readonly chain: ChainN; readonly fix: string; readonly expected?: never }
  /** Takes a chain out of the open round. Its requests there become plain comments, and the chain stays. */
  | { readonly kind: "withdraw_chain"; readonly chain: ChainN; readonly expected: ChainExpectation }
  /** The user's question in a chain, which the chain's Ask thread answers. Words in an approved chain clear the approval. */
  | { readonly kind: "ask_chain"; readonly chain: ChainN; readonly text: string }
  /** Sends a chain's latest Ask again when it was not sent, stopped, failed or was lost. A lost thread or a failed start gets a new thread. */
  | { readonly kind: "retry_ask"; readonly chain: ChainN }
  /** Sends the open round to the review's author as one message, or starts an author with it. */
  | { readonly kind: "send_round"; readonly operation?: string; readonly plan?: string; readonly batchToken?: string; readonly only?: { readonly chain: ChainN; readonly seq: number } }
  /** Sends a round of any kind that is unsent, stopped, failed or lost again. */
  | { readonly kind: "retry_round"; readonly round: RoundN; readonly expected?: readonly string[] }
  /**
   * Sends the author a sync round: bring each item behind the code up to date, and cover each changed file no item lists.
   * `previous` is the review's last sync round as the user saw it, over or not, and null when they saw none
   * (`lastRound` in the view). With it, a Sync made again after its round was sent starts no second round.
   */
  | { readonly kind: "send_sync"; readonly previous?: RoundN | null }
  /** Sends the author a tighten round: rewrite each item whose words draw a warning, and write or complete the reading order. */
  /** `previous` is the review's last tighten round as the user saw it, as for a sync. */
  | { readonly kind: "send_tighten"; readonly previous?: RoundN | null };
