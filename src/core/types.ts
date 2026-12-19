/**
 * The contract every part of Review Assistant builds against: the ids, what an agent writes, what the window reads, and
 * what the user can do. docs/design.md explains the shape; when the two disagree, fix one of them in the same change.
 */

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type ReviewId = Brand<string, "ReviewId">;
/** Desktop close request. The renderer can register local writes to finish before closing. */
export const PREPARE_CLOSE = "review:prepare-close";
/** Review Assistant's own id for a repo, `p_` and 12 hex digits of the hash of its main `.git` path. */
export type ProjectId = Brand<string, "ProjectId">;
export type ThreadId = Brand<string, "ThreadId">;
/** A review item's slug, such as `search-back-position`. It is the item's folder name in a working copy. */
export type ItemId = Brand<string, "ItemId">;
export type ChapterN = Brand<number, "ChapterN">;
/** A thread's number in its review, counted from 1 across every item. */
export type ThreadN = Brand<number, "ThreadN">;
/** The SHA-256 of a stored image, in hex. */
export type BlobHash = Brand<string, "BlobHash">;
/** A dive's number in its review, counted from 1 and never reused. */
export type DiveN = Brand<number, "DiveN">;
/** A comment chain's number in its review, counted from 1 and never reused. */
export type ChainN = Brand<number, "ChainN">;
/** A round's number in its review, counted from 1. */
export type RoundN = Brand<number, "RoundN">;

export const REVIEW_ID_PATTERN = /^r_[0-9a-z]{6,16}$/;
export const PROJECT_ID_PATTERN = /^p_[0-9a-f]{12}$/;
// T3 prefixes threads that agents create, e.g. "mcp:<uuid>".
const THREAD_ID_PATTERN = /^(?:[a-z]+:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ITEM_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const BLOB_HASH_PATTERN = /^[0-9a-f]{64}$/;
/**
 * A branch, tag or commit as it may go on a command line: what git allows in a ref, less everything cmd.exe or git's
 * own revision syntax would read as more than a name.
 */
export const REF_PATTERN = /^(?![-/.])(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9._/-]{1,200}(?<![/.])$/;
/** The image files an item's folder may hold, by extension. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
};
/** An image's file name inside an item's folder: no folders, one of the extensions above. */
export const IMAGE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|webp|jpe?g|gif|svg)$/;

const matching =
  <T extends string>(pattern: RegExp) =>
  (raw: string): T | null =>
    pattern.test(raw) ? (raw as T) : null;

const positiveInt =
  <T extends number>() =>
  (raw: number): T | null =>
    Number.isSafeInteger(raw) && raw > 0 ? (raw as T) : null;

export const parseReviewId = matching<ReviewId>(REVIEW_ID_PATTERN);
export const parseProjectId = matching<ProjectId>(PROJECT_ID_PATTERN);
export const parseThreadId = matching<ThreadId>(THREAD_ID_PATTERN);
export const parseItemId = matching<ItemId>(ITEM_ID_PATTERN);
export const parseBlobHash = matching<BlobHash>(BLOB_HASH_PATTERN);
export const parseRef = matching<string>(REF_PATTERN);
export const parseChapterN = positiveInt<ChapterN>();
export const parseThreadN = positiveInt<ThreadN>();
export const parseDiveN = positiveInt<DiveN>();
export const parseChainN = positiveInt<ChainN>();
export const parseRoundN = positiveInt<RoundN>();
/** The most characters of a selection a dive keeps. */
export const DIVE_QUOTE_MAX = 2000;

export const imageType = (name: string): string | null => IMAGE_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? null;

// ---- results, failures and issues ----

export type IssueCode =
  | "invalid_json"
  | "invalid_manifest"
  | "invalid_item"
  | "unexpected_file"
  | "unknown_chapter"
  | "missing_image"
  | "unused_image"
  | "bad_image"
  | "review_mismatch"
  | "file_not_in_diff"
  | "no_files"
  | "out_of_scope"
  | "empty_review"
  /** An item's words run past a length limit. Always a warning. */
  | "over_limit"
  /** An item's words carry a mark of machine voice. Always a warning. */
  | "style"
  /** `review.json`'s reading order breaks a rule. Always an error. */
  | "invalid_path"
  /** The review has a reading order, and no group of it names this item. Always a warning. */
  | "unplaced_item"
  /** The review has items and no PR description. Always a warning. */
  | "no_pr_description"
  /** `dive.json` breaks its shape, or a snippet of it is not code the tip has. Always an error. */
  | "invalid_dive"
  /** An item has no `why`. An error on a new item, and a warning on one the review already has. */
  /** An item has no excerpt, test, screenshot or steps, and no `noEvidence` to say why. An error on a new item, and a warning on one the review already has. */
  | "no_evidence"
  /** A visible item has no `steps`. Always a warning. */
  | "no_steps"
  /** No excerpt and no test of an item names one of its files. Always a warning. */
  | "file_without_evidence";

export type Issue = {
  readonly code: IssueCode;
  readonly severity: "error" | "warning";
  readonly message: string;
  /** The working copy file the issue is in, or null when it is about the commit as a whole. */
  readonly file: string | null;
  /** A JSON pointer into that file, or null. */
  readonly pointer: string | null;
};

export function issue(
  code: IssueCode,
  message: string,
  at: { file?: string | null; pointer?: string | null; severity?: Issue["severity"] } = {},
): Issue {
  return { code, severity: at.severity ?? "error", message, file: at.file ?? null, pointer: at.pointer ?? null };
}

export type FailureCode =
  | "usage"
  | "unauthorized"
  | "not_found"
  | "validation_failed"
  /** The user or an agent asked for something the review's state doesn't allow, such as a thread on a tip branch no checkout has out, or an approval of or a commit to a settled review. */
  | "invalid_action"
  /** Git couldn't answer: the repo is gone, or a ref no longer exists. */
  | "git_unavailable"
  | "unavailable"
  | "internal";

export type Failure =
  | { readonly code: Exclude<FailureCode, "validation_failed">; readonly message: string }
  | { readonly code: "validation_failed"; readonly message: string; readonly issues: readonly Issue[] };

export type Result<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: Failure };

export const ok = <T>(data: T): Result<T> => ({ ok: true, data });
export const fail = (code: Exclude<FailureCode, "validation_failed">, message: string): { readonly ok: false; readonly error: Failure } => ({
  ok: false,
  error: { code, message },
});
/** What went wrong, in the words a thrown value carries. */
export const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- what an agent writes: a review's chapters and items ----

export type Chapter = { readonly n: ChapterN; readonly title: string; readonly blurb: string };

/** Who decided what an item does. `ruled` means the user's own words are quoted; `attributed` that a record says they decided, without their words. */
export type Ruling = "ruled" | "attributed" | "not-ruled";

/** Something the user was asked, and their answer. `answer` null is a decision recorded as theirs without their words. */
export type Quote = {
  readonly question: string | null;
  readonly answer: string | null;
  /** YYYY-MM-DD. */
  readonly date: string | null;
  /** Where the words are: a file, a thread, a document section. */
  readonly source: string | null;
};

/** A few lines of code that carry the change. `before` null is new code; `after` null is code that went. */
export type Excerpt = { readonly file: string; readonly caption: string; readonly before: string | null; readonly after: string | null };

export type TestRef = {
  readonly file: string;
  readonly name: string;
  /** Such as `unit`, `story` or `e2e`. */
  readonly kind: string | null;
  readonly proves: string;
  /** The change that was put back to see the test fail, when the agent checked. */
  readonly mutation: string | null;
};

/**
 * An image in an item. In a working copy `I` is the file's name in the item's folder; in the window it is the stored
 * blob.
 */
export type StoredImage = { readonly blob: BlobHash; readonly name: string };

/** One side of a diagram: an SVG drawn for each theme, or plain text when there is no drawing. */
export type DiagramSide<I> = { readonly kind: "svg"; readonly light: I; readonly dark: I | null } | { readonly kind: "text"; readonly src: string };

export type Diagram<I> = { readonly caption: string | null; readonly before: DiagramSide<I> | null; readonly after: DiagramSide<I> | null };

/** A screen before and after. `same` says no pixel differs, which is itself worth showing. */
export type Shot<I> = { readonly label: string; readonly before: I | null; readonly after: I | null; readonly same: boolean; readonly note: string | null };

/** How a person sees the change for themselves, from a clean checkout. */
export type Steps = {
  /** What to do once before the steps, such as a command that seeds data, or null. */
  readonly setup: string | null;
  /** The steps, in order. */
  readonly do: readonly string[];
  /** What the person should then see. */
  readonly see: string;
};

/** The kinds of evidence an item can lead with: its screenshots, its excerpts, its tests or its steps. */
export const EVIDENCE_KINDS = ["shots", "code", "tests", "steps"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** What an added section's key is: lower-case letters, digits and hyphens, starting with a letter, at most 32 characters. */
export const SECTION_KEY_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** The types of section an item's agent may add, from `src/core/addedSections.ts`. */
export const ADDED_SECTION_TYPES = ["Costs", "BeforeAfter", "Table", "Points", "Diagram", "Ruling", "History", "Note"] as const;
export type AddedSectionType = (typeof ADDED_SECTION_TYPES)[number];

/**
 * A section an item's agent adds to its page. `key` names it within the item, and stays when the section is rewritten,
 * since comments and dives find their place by it. `Costs`, `Diagram`, `Ruling` and `History` draw on the item's own
 * fields and carry no words of their own; the rest carry theirs.
 */
export type AddedSection =
  /** The item's `cons`: those at the indexes in `cons`, or all of them when it is null. */
  | { readonly type: "Costs"; readonly key: string; readonly cons: readonly number[] | null }
  /** Two short statements side by side, the base and the tip. */
  | { readonly type: "BeforeAfter"; readonly key: string; readonly title: string; readonly before: string; readonly after: string }
  /** Rows of two or three columns, each row as long as `columns`. */
  | { readonly type: "Table"; readonly key: string; readonly title: string; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  /** A titled list. */
  | { readonly type: "Points"; readonly key: string; readonly title: string; readonly points: readonly string[] }
  /** The item's `arch`. */
  | { readonly type: "Diagram"; readonly key: string }
  /** The item's `quotes` and `notRuled`. */
  | { readonly type: "Ruling"; readonly key: string }
  /** The item's `history`. */
  | { readonly type: "History"; readonly key: string }
  /** One or two sentences that fit nowhere else. */
  | { readonly type: "Note"; readonly key: string; readonly title: string; readonly text: string };

/** Everything an item says. `I` is how its images are named: file names in a working copy, stored blobs in the window. */
export type ItemContent<I> = {
  readonly story?: import("./reading").Story;
  readonly route?: string;
  readonly chapter: ChapterN;
  readonly title: string;
  /** True when a user of the reviewed app would see the change; false for what is under the hood. */
  readonly visible: boolean;
  readonly ruling: Ruling;
  /** With `ruled`: only part of the item was ruled on. */
  readonly partly: boolean;
  /** What the item does. */
  readonly summary: string;
  /** Why it is done this way and not another. Null on an item written before items had one. */
  readonly why: string | null;
  /** Origin of the reason given in why. Do not infer this from a routing flag or ruling. */
  readonly whySource?: "commit" | "reviewer" | "handoff" | "pull-request" | "linked-work" | "inference" | "unknown";
  /** Optional full id of the commit whose message supplies the reason. */
  readonly whyCommit?: string;
  /** How the item got to where it is, when that isn't obvious from the change. */
  readonly history: string | null;
  readonly quotes: readonly Quote[];
  /** Choices made without a ruling. */
  readonly notRuled: readonly string[];
  readonly pros: readonly string[];
  readonly cons: readonly string[];
  /** Questions for the user. */
  readonly open: readonly string[];
  readonly excerpts: readonly Excerpt[];
  readonly tests: readonly TestRef[];
  readonly arch: Diagram<I> | null;
  readonly shots: readonly Shot<I>[];
  /** Why there are no screenshots, when a reader would expect some. */
  readonly noShots: string | null;
  /** How to see the change running, or null when it can't be seen running. */
  readonly steps: Steps | null;
  /** Which evidence the page leads with, or null to leave it to the page. */
  readonly evidenceLead: EvidenceKind | null;
  /** Why nothing shows the item, when it has no excerpt, test, screenshot or steps. */
  readonly noEvidence: string | null;
  /** The repo-relative POSIX paths the item covers. Their line counts and diffs are read from git, never stored. */
  readonly files: readonly string[];
  /** One sentence for a path in `files` on what changed in it. */
  readonly fileNotes: Readonly<Record<string, string>>;
  /** The sections the item's agent added, at most `LIMITS.sections`, in the order the page shows them. */
  readonly sections: readonly AddedSection[];
};

/**
 * The fields an item written before why and evidence lacks, as they read when nothing was written. A stored item is read
 * with these under it, and an item's hash leaves each out while it is still this, so an old item hashes as it did.
 */
export const NOT_WRITTEN = Object.freeze({
  why: null,
  steps: null,
  evidenceLead: null,
  noEvidence: null,
  fileNotes: Object.freeze({}),
  sections: Object.freeze([]),
} as const) satisfies Partial<ItemContent<never>>;

/** What Evidence says of an item with none of the four kinds that gives no reason. */
export const NO_EVIDENCE = "Nothing shows this item.";

/** Whether an item has each kind of evidence it can lead with. */
export const HAS_EVIDENCE: Readonly<Record<EvidenceKind, (c: ItemContent<unknown>) => boolean>> = {
  shots: (c) => c.shots.length > 0,
  code: (c) => c.excerpts.length > 0,
  tests: (c) => c.tests.length > 0,
  steps: (c) => c.steps !== null,
};

/**
 * The places on an item page that hold an agent's words, in page order. A comment or a dive stores the one it was made
 * in, so an id stays valid after the page stops drawing it. `pageOf` in `src/renderer/sections.ts` decides where each
 * one is drawn.
 */
export const SECTION_IDS = ["summary", "why", "evidence", "shot", "shots", "steps", "files", "excerpts", "tests", "needs", "risk", "weigh", "ruling", "history", "arch"] as const;
export type FixedSectionId = (typeof SECTION_IDS)[number];
/**
 * A section the item's agent added with words of its own, by its key in `sections`. One that draws on a field keeps the
 * field's fixed id instead, so `Costs` is `risk`, `Diagram` is `arch`, and `Ruling` and `History` are theirs.
 */
export type AddedSectionId = `page:${string}`;
export type SectionId = FixedSectionId | AddedSectionId;

/** The rows of Also on file, in their fixed order. Each starts shut, and one the user opens is open on every item. */
export const FOLD_SECTIONS = ["risk", "weigh", "ruling", "history", "arch"] as const satisfies readonly FixedSectionId[];
export type FoldId = (typeof FOLD_SECTIONS)[number];

/** The id of an added section that has words of its own. */
export const addedSectionId = (key: string): AddedSectionId => `page:${key}`;

/** What each fixed section is called, on the page and to an agent, in page order. `sectionHeading` reads it. */
export const SECTION_HEADING: Readonly<Record<FixedSectionId, string>> = {
  summary: "What it does",
  why: "Why it is done this way",
  evidence: "Evidence",
  shot: "Pictures",
  shots: "More pictures",
  steps: "See it yourself",
  files: "The files",
  excerpts: "The code",
  tests: "Tests",
  needs: "Needs you",
  risk: "What it costs",
  weigh: "What speaks for it",
  ruling: "What you ruled",
  history: "How it got here",
  arch: "How it fits together",
};

export const isFixedSectionId = (raw: string): raw is FixedSectionId => Object.hasOwn(SECTION_HEADING, raw);

/** What a section the item's agent added is called where the item is not at hand, or no longer has it. */
export const ADDED_HEADING = "a section the agent added";

/**
 * What a section is called. An added section with words of its own is called by its title, read from `sections`, the
 * item's added sections, and by `ADDED_HEADING` when the item is not at hand or no longer has it.
 */
export function sectionHeading(id: SectionId, sections: readonly AddedSection[] | null): string {
  if (isFixedSectionId(id)) return SECTION_HEADING[id];
  const added = sections?.find((section) => addedSectionId(section.key) === id);
  return added !== undefined && "title" in added ? added.title : ADDED_HEADING;
}

const isSectionId = (raw: string): raw is SectionId => isFixedSectionId(raw) || (raw.startsWith("page:") && SECTION_KEY_PATTERN.test(raw.slice("page:".length)));
export const parseSectionId = (raw: string): SectionId | null => (isSectionId(raw) ? raw : null);

/** One run of items in the order to read them, and why they belong together, in at most 5 words. */
export type PathGroup = { readonly why: string; readonly items: readonly ItemId[] };

/**
 * A review's reading order as the window draws it. `groups` hold only items the review has now, and a group left with
 * none is not in the list. `unplaced` are the review's items in no group, in the review's own order.
 */
export type ReadingPath = { readonly groups: readonly PathGroup[]; readonly unplaced: readonly ItemId[] };

/**
 * The pull request description the review's author writes last, for the user to copy: a title of one line, and a body
 * of Markdown. Both are kept as the author wrote them, so a copy pastes them as they are.
 */
export type PrDescription = { readonly title: string; readonly body: string };

/**
 * How a review's PR description stands, as Tighten reads it: written and drawing no warning, not written, or drawing a
 * length or voice warning.
 */
export type PrStanding = "ok" | "missing" | "warned";

/** A working copy's `review.json`. */
export type ReviewManifest = {
  readonly guide?: import("./planning/types").ReviewGuide;
  readonly format: 1;
  readonly review: ReviewId;
  readonly title: string;
  readonly base: string;
  readonly tip: string;
  readonly chapters: readonly Chapter[];
  /**
   * Every item of the review in the review's own order, whichever items the working copy holds. A commit that lists them
   * sets the order; an item it leaves out keeps its place after the listed ones.
   */
  readonly items: readonly ItemId[];
  /** The order to read the items in, as groups. A commit that leaves it out keeps the stored one, and an empty list clears it. */
  readonly path?: readonly PathGroup[];
  /** The PR description. A commit that leaves it out keeps the stored one. */
  readonly pr?: PrDescription;
};

/** A file moving between the CLI and the server: text inline, an image by the hash it was uploaded under. */
export type WireFile = { readonly text: string } | { readonly blob: BlobHash };
/** Relative POSIX path to its content. */
export type WireFiles = Readonly<Record<string, WireFile>>;

// ---- T3, through the bridge ----

export type StartResult = { readonly kind: "started"; readonly thread: ThreadId; readonly run?: string } | { readonly kind: "failed"; readonly error: string };

/** `gone` is a thread T3 no longer has, with T3's own words for it. */
export type SendResult =
  | { readonly kind: "sent"; readonly run?: string }
  | { readonly kind: "gone"; readonly error: string }
  | { readonly kind: "failed"; readonly error: string };

/** A choice applies to newly started sessions. Retry only the reviewed generation attempt. */
export type AgentChange = { token: string; agent: AgentChoice; retry: boolean };
export type AgentSetup = { token: string; blocked?: string; retry?: { thread: ThreadN; reason: string; blocked?: string } };

export type PlanningState = { agent: AgentChoice; batch: Extract<UserAction, { kind: "send_round" }> } &
  ({ state: "planning" } | { state: "failed"; problem: string });
export type AgentChoice = { provider: "codex" | "claudeAgent"; model: string; effort: string; access?: "read-only" | "ask" | "write" };
export type StartInput = {
  readonly attachments?: readonly import("./learning/chat").ChatUpload[];
  readonly source?: Pick<ReviewSession, "role" | "chain" | "learn">;
  readonly agent?: AgentChoice;
  /** A folder inside the T3 project. The CLI runs there and names the project as `.`, so no path reaches a command line. */
  readonly cwd: string;
  readonly title: string;
  readonly message: string;
  /** A new git worktree on `branch`, based on `base`; null runs the thread in the project folder. */
  readonly worktree: { readonly base: string; readonly branch: string } | null;
};

/** What `t3 thread show` says of where a thread is: its page in T3, and the folder of the worktree it runs in, or null for none. */
export type Shown = { readonly link: string | null; readonly worktreePath: string | null };

/** What `t3 thread show` says of a thread: its status, and where it is. `status` is T3's own word, kept as a string. */
export type ThreadStatus = Shown & {
  readonly status: string;
  /** The run in progress, or null when no run is running and none is queued. */
  readonly activeRunId: string | null;
  readonly latestRunId: string | null;
  /** How many requests of the agent's own, such as a permission, wait on the user in T3. */
  readonly pending: number;
  /** Work reported by the provider that outlives the foreground run. */
  readonly background?: number;
};

/**
 * Which kind of thread a `thread show` read, where the reading is checked for a worktree. `author` is an author the app
 * started for a round, and `tip` a thread about the review or an item the app started on the tip. `worktree` is a thread
 * the app started with a worktree, and `attached` one an agent attached with `review new --thread`.
 */
export type ShownThread = "ask" | "disposable" | "dive" | "author" | "tip" | "worktree" | "attached";
/** The threads the app starts with no `--worktree`, which say so when T3 gave them one. */
export type UnaskedThread = Exclude<ShownThread, "worktree" | "attached">;
/** What an unasked worktree puts at risk: nothing for a thread that changes no code, and where the commits land for one on the tip. */
export type UnaskedClass = "talk" | "tip";

/** One asking for a thread's status. `gone` is a thread T3 no longer has, and `unreachable` a T3 that didn't answer. */
export type StatusResult = { readonly kind: "ok"; readonly status: ThreadStatus } | { readonly kind: "gone" } | { readonly kind: "unreachable"; readonly error: string };

/**
 * The only way the app talks to T3: it starts a thread, asks where its page is, sends it a message, and asks a dive's
 * thread or the review's author for its status. `src/core/bridge/t3.ts` implements it over the `t3` CLI.
 */
/** Bounded, read-only snapshot of a private session. The renderer never receives server credentials. */
export type ReviewSession = {
  /** Recent local responses, newest first. These records cannot be used as controls. */
  readonly controls?: readonly import("./bridge/session").ControlReceipt[];
  /** Last confirmed state, independent of whether this process can reach the runtime. */
  readonly last?: import("./bridge/record").SessionLast;
  /** Opaque handle, scoped to this review. */
  key: string;
  title: string;
  role: "writer" | "planner" | "fix" | "question" | "learn" | "suggest" | "summary" | "other";
  thread?: ThreadN;
  chain?: ChainN;
  learn?: number;
  status: string;
  pending: number;
  at: string;
  agent?: AgentChoice;
  error?: string;
};

export type SessionActivity = {
  readonly session?: import("./bridge/session").SessionState;
  readonly thread: { status: string; model: string; providerInstanceId: string; pendingRequestCount: number };
  readonly messages: readonly { role: "user" | "assistant" | "system"; text: string }[];
  readonly error: string | null;
};

export interface AgentBridge {
  models?(options?: { start?: boolean }): Promise<import("./bridge/models").ModelCatalog>;
  defaultAgent?(): AgentChoice;
  providerChoice?(provider: AgentChoice["provider"], model?: string, effort?: string): AgentChoice;
  /** The last assistant response for precisely the idle run read from this thread. */
  final?: import("./learning/types").PrivateSessions["final"];
  answer?(thread: ThreadId, run: string): Promise<Result<import("./bridge/session").RunAnswer | null>>;
  control?(thread: ThreadId, input: import("./bridge/session").SessionControl): Promise<Result<import("./bridge/session").ControlAck>>;
  activity?(thread: ThreadId): Promise<Result<SessionActivity>>;
  /** The private service registers the exact checkout. External T3 needs an existing project folder. */
  readonly registersCheckout?: boolean;
  start(input: StartInput): Promise<StartResult>;
  /** Where the thread is: its page in T3 and its worktree. Null when T3 doesn't say. */
  show(thread: ThreadId): Promise<Shown | null>;
  /** One more message to a thread, which a busy thread takes as its next turn. It says when T3 no longer has the thread. */
  send(thread: ThreadId, message: string): Promise<SendResult>;
  /** One `thread show`, read for the thread's status alone. */
  status(thread: ThreadId): Promise<StatusResult>;
}

// ---- git, read live ----

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export type FileChange = {
  /** Explicit for non-regular files and permission changes. Omitted on ordinary 100644 edits. */
  readonly oldMode?: string | null;
  readonly newMode?: string | null;
  readonly path: string;
  /** Lines added and removed; both 0 for a binary file. */
  readonly added: number;
  readonly removed: number;
  readonly status: FileStatus;
  readonly binary: boolean;
  /** The path it was renamed from. */
  readonly from: string | null;
};

/** The key of the trailer an author's commit names each chain it answers with, `Review-Comment: <review>/<chain>`. */
export const COMMENT_TRAILER = "Review-Comment";

/** A commit on the tip that the base lacks, as the value of each of its `Review-Comment` trailers and every path it changed. */
export type TrailedCommit = { readonly trailers: readonly string[]; readonly files: readonly string[] };

/** What the review's two refs resolve to now. The diff the review shows is `mergeBase..tipSha`. */
export type GitState =
  | { readonly kind: "ok"; readonly baseSha: string; readonly tipSha: string; readonly mergeBase: string }
  | { readonly kind: "unavailable"; readonly reason: string };

/** What an editor opens for an item: the checkout that has the tip out, and the item's files in it, as full paths. */
export type EditorFiles = {
  readonly folder: string;
  readonly files: readonly string[];
};

/** Only the reviewer's private workspace can read a reminder. Linking a message never posts to it. */
export type Reminder = {
  readonly reason: "ask" | "waiting" | "later" | "feedback";
  readonly text: string;
  readonly chain?: ChainN;
  readonly seq?: number;
};

/** Keep the source of each private note separate from the words offered for sharing. */
export type PrivateNote = {
  readonly about: ItemAnchor;
  readonly text: string;
  readonly seen?: { tip: string; base: string | null };
};

/** Personal reading state, available only through the window's API. */
export type WorkspaceMark =
  | { kind: "read"; item: ItemId; value: boolean }
  | { kind: "park"; item: ItemId; value: boolean; reminder?: Reminder }
  | { kind: "note"; item: ItemId; value: string; notes?: readonly PrivateNote[]; previous?: string }
  | {
      kind: "file"; path: string; fingerprint: string; value: "all" | number[];
      /** On writes, compare the selection actually displayed. A block write only owns that block. */
      previous?: "all" | readonly number[];
      block?: number;
    };

export type ChangeAnnotation = {
  /** A prior explanation matched the original side but the replacement has changed. */
  readonly historical?: boolean;
  /** A verifiable location that does not account for every line of the change. */
  readonly partial?: boolean;
  readonly block: number;
  readonly item: ItemId;
  readonly title: string;
  readonly summary: string;
  readonly caption: string;
  readonly approved: boolean;
  readonly decisionToken: string;
};

/** Gaps are unmapped changes, independent of the user's own block and file decisions. */
export type FileCoverage = {
  /** The exact blocks each behaviour can credit. Different behaviours may share a block. */
  readonly matches?: readonly { readonly item: ItemId; readonly blocks: readonly number[] }[];
  /** A separate decision for path and permission changes, made by approving the file. */
  readonly metadata?: readonly string[];
  readonly total: number | null;
  readonly covered: number;
  readonly approved: boolean;
  readonly changed: boolean;
  readonly gaps: readonly number[];
  /** No verifiable excerpt, including a file with no text hunks, or an unavailable comparison. */
  readonly unmapped: boolean;
  readonly previousTip?: string;
  readonly reviewedAt?: string;
  readonly selection: "all" | readonly number[];
};
export type FileObject = { readonly oid: string; readonly bytes: number | null; readonly mode: string };
export type FileDiff = {
  /** Exact tip used to render the review diff. Branch labels can move during a fetch. */
  readonly revision?: string;
  /** Committed tree entries for a non-text comparison. A missing side is an addition or deletion. */
  readonly objects?: { readonly before: FileObject | null; readonly after: FileObject | null };
  readonly metadata?: readonly string[];
  /** An unchanged source from this revision. There is no approval or editing authority. */
  readonly plain?: { text: string; revision: string };
  readonly annotations?: readonly ChangeAnnotation[];
  readonly changedSinceApproval?: boolean;
  readonly focusBlock?: number;
  /** Identity of the complete comparison, for private file and block decisions. */
  readonly fingerprint?: string;
  readonly path: string;
  /** A unified diff, or null when the file is binary or only renamed. */
  readonly text: string | null;
  /** The two sides, named for the column headings. */
  readonly from: string;
  readonly to: string;
};

/** What the New review dialog needs to know about a folder. */
export type RepoInfo = {
  /** The main checkout, which a worktree's path resolves to. */
  readonly root: string;
  readonly name: string;
  /** Local branches, most recently committed first. */
  readonly branches: readonly string[];
  /** The branch checked out in the folder given, or null on a detached head. */
  readonly current: string | null;
  /** `main` or `master` when the repo has one. */
  readonly defaultBase: string | null;
};

// ---- threads ----

/** `worktree` gives the thread a new git worktree branched from the review's tip. `tip` works on the tip branch itself. */
export type ThreadMode = "worktree" | "tip";

export type ThreadPurpose =
  /** Write the review's chapters and items from the diff. */
  | "generate"
  /** Write items for the changed files no item covers. */
  | "cover"
  /** Rewrite the items that run long or break the voice rules, and write the reading order when the review has none. It changes no code. */
  | "tighten"
  | "general"
  /** Make the changes the user's rounds ask for. A send starts one when the review has no author, or T3 lost it. */
  | "rounds";

export type ThreadScope = { readonly kind: "item"; readonly item: ItemId } | { readonly kind: "review"; readonly purpose: ThreadPurpose };

/** What a thread's row stores. A start, the user, the removal of its item and a self-settling thread's own commit change it. Nothing git says is ever written to it. */
export type ThreadState = "starting" | "started" | "start_failed" | "closed";

/**
 * Where a thread is: its stored state, read against what git says of its branch now. `src/core/machines.ts` derives it.
 * What the agent does after the start shows in T3 only.
 */
export type ThreadPhase =
  /** `t3 thread start` hasn't answered yet. */
  | { readonly kind: "starting" }
  | { readonly kind: "start_failed"; readonly error: string }
  | { readonly kind: "started" }
  /** Stored as started, and the tip now holds its branch's commits. It reads `started` again once the branch is ahead. */
  | { readonly kind: "merged" }
  /** The user closed it, or approving or removing its item did, or settling its review. */
  | { readonly kind: "closed" };

export type ThreadPhaseKind = ThreadPhase["kind"];
/** The phase of an open thread. An open thread is what puts an item "in a thread"; a merged or closed one doesn't. */
export type OpenThreadPhase = Exclude<ThreadPhaseKind, "merged" | "closed">;

/**
 * A worktree thread's branch against the review's tip. `empty` has no commit of its own yet, `ahead` has commits the
 * tip lacks, `merged` had commits and the tip now holds them, `missing` is a branch git no longer has.
 */
export type BranchWork = {
  readonly branch: string;
  readonly state: "empty" | "ahead" | "merged" | "missing";
  /** Commits on the branch that the tip lacks. */
  readonly ahead: number;
  /** What those commits change, against the tip. */
  readonly files: readonly FileChange[];
};

export type ThreadView = {
  readonly hasActivity?: boolean;
  readonly n: ThreadN;
  readonly scope: ThreadScope;
  /** Null until T3 answers the start. */
  readonly thread: ThreadId | null;
  readonly title: string;
  /** Opens the thread in T3. Null when T3 didn't say where the thread is. */
  readonly link: string | null;
  readonly mode: ThreadMode;
  /** A worktree thread's own branch, or the tip ref. */
  readonly branch: string | null;
  /** An earlier version's Update all started it: the commit that rewrites its item closes it, and its agent settles its T3 thread. */
  readonly settles: boolean;
  readonly phase: ThreadPhase;
  /** Null for a thread on the tip branch, and when git can't say. */
  readonly work: BranchWork | null;
};

// ---- dives ----

export type DiveSnippet = { readonly file: string; readonly caption: string; readonly code: string };

/** `dive.json`: what a dive's agent lands. */
export type DiveContent = { readonly topic: string; readonly answer: string; readonly detail: string | null; readonly snippets: readonly DiveSnippet[] };

/** Where one of the app's messages stands with T3. */
export type Delivery =
  | { readonly state: "waiting" }
  | { readonly state: "sent"; readonly at: string }
  | { readonly state: "failed"; readonly error: string };

/** A question a dive's agent asked the user. `number` counts the dive's questions from 1. */
export type DiveQuestion = { readonly seq: number; readonly number: number; readonly text: string; readonly options: readonly string[] };

/** One entry of a dive's log, in the order it reached the server. */
export type DiveTurn =
  | ({ readonly kind: "question" } & DiveQuestion)
  /** `replyTo` is the seq of the question these words answer. Null for words sent with no open question. */
  | { readonly kind: "words"; readonly seq: number; readonly text: string; readonly replyTo: number | null; readonly delivery: Delivery }
  /** Retry on a run that failed or stopped: the app asks the agent to carry on. */
  | { readonly kind: "retry"; readonly seq: number; readonly delivery: Delivery };

/**
 * What a dive's rows store, as one of four shapes. The store builds it, and nothing else reads the columns. These are
 * stored shapes, not phases.
 */
export type DiveFacts =
  /** No T3 thread. `error` null means the start is in flight. The user may already have typed. */
  | { readonly kind: "unstarted"; readonly error: string | null; readonly turns: readonly DiveTurn[] }
  | { readonly kind: "talking"; readonly thread: ThreadId; readonly turns: readonly DiveTurn[] }
  /** `files` are the item's files and the snippets' files when it landed, and `rev` their fingerprint at the tip then. */
  | {
      readonly kind: "landed";
      readonly thread: ThreadId;
      readonly content: DiveContent;
      readonly files: readonly string[];
      readonly rev: string;
      readonly at: string;
      /** When the user binned it. Undo clears it. */
      readonly removedAt: string | null;
      /** When its item was removed from the review. Nothing clears it, so a later item of the same id starts with no dive. */
      readonly goneAt: string | null;
    }
  | { readonly kind: "dropped"; readonly at: string; readonly thread: ThreadId | null };

/**
 * The poller's last reading of a dive's thread or of a review's author, kept in memory. `idlePolls` counts the interval's readings in a row
 * that were idle on the same `latestRunId`. `ranSince` says whether a reading since the poller last forgot the thread, as it
 * does at each send, showed a run at work or a run newer than the one it knew then: evidence the thread worked on what
 * it was sent.
 */
export type T3Reading = { readonly kind: "ok"; readonly status: ThreadStatus; readonly idlePolls: number; readonly ranSince: boolean } | { readonly kind: "gone" } | { readonly kind: "unreachable" };

/** What a dive that waits on its agent is doing, as far as the app can tell. */
export type DiveStep = "sending" | "unread" | "unreachable" | "preparing" | "running" | "between";

/** Where a dive is: what its rows store, read against the poller's last reading of T3. `src/core/machines.ts` derives it. */
export type DivePhase =
  | { readonly kind: "starting" }
  | { readonly kind: "start_failed"; readonly error: string }
  /** The agent owes the next move, as far as the app knows. `step` is the one fact the words come from. */
  | { readonly kind: "working"; readonly step: DiveStep }
  /** `question` is the open question. `busy` says the last reading of T3 answered and was not idle. */
  | { readonly kind: "asked"; readonly question: DiveQuestion; readonly busy: boolean }
  /** T3 says the agent waits on a request of its own, such as a permission. */
  | { readonly kind: "blocked" }
  | { readonly kind: "unsent"; readonly error: string }
  | { readonly kind: "run_failed" }
  | { readonly kind: "stopped" }
  /** T3 no longer has the thread. */
  | { readonly kind: "lost" }
  | { readonly kind: "landed" }
  | { readonly kind: "dropped" };

export type OpenDivePhase = Exclude<DivePhase, { readonly kind: "landed" | "dropped" }>;

/**
 * Where in the review's diff the user selected a dive's words. `lines` are the first and last numbers of the selected lines
 * on one side of the diff: the tip's (`after`) when a selected line is on it, else the merge base's (`before`). Null
 * when the selection held no numbered line.
 */
export type DiveSpot = {
  readonly file: string;
  readonly lines: { readonly side: "before" | "after"; readonly from: number; readonly to: number } | null;
};

type DiveCommon = {
  readonly n: DiveN;
  readonly section: SectionId;
  /** The landed dive this one is nested in. */
  readonly parent: DiveN | null;
  /** The words the user selected. */
  readonly quote: string;
  /** Where in the review's diff they selected them, for a dive started from a diff, which lands under The files. */
  readonly diff: DiveSpot | null;
  /** The stale dive this one asks again. */
  readonly againOf: DiveN | null;
  /** Opens the dive's thread in T3. Null until T3 says where it is. */
  readonly link: string | null;
  readonly createdAt: string;
};

/** A dive as the item page draws it. Dropped and removed dives are never sent. */
export type DiveView =
  | (DiveCommon & {
      readonly state: "open";
      readonly phase: OpenDivePhase;
      readonly turns: readonly DiveTurn[];
      /** When the wait the user is in began: the last sent turn, else the dive's making. */
      readonly since: string;
    })
  | (DiveCommon & {
      readonly state: "landed";
      readonly topic: string;
      readonly answer: string;
      readonly detail: string | null;
      readonly snippets: readonly DiveSnippet[];
      /** The code the dive was written against has changed since it landed. */
      readonly stale: boolean;
      readonly landedAt: string;
    });

/** Where the user starts a dive from. A nested dive takes its item and section from its parent, so it can't name another. */
export type DiveFrom =
  | { readonly kind: "section"; readonly item: ItemId; readonly section: SectionId; readonly quote: string }
  | { readonly kind: "dive"; readonly parent: DiveN; readonly quote: string }
  /** A selection in the review's diff of one file, made while the item is on the page. It lands under the item's Files. */
  | { readonly kind: "diff"; readonly item: ItemId; readonly diff: DiveSpot; readonly quote: string }
  /** Ask again: a new dive with the selection of a landed one. */
  | { readonly kind: "again"; readonly dive: DiveN };

// ---- comment chains ----

/** What a chain is about. A selection in the review's diff, made while the item is on the page, sits under the item's Files. */
export type ChainAnchor =
  | { readonly kind: "section"; readonly item: ItemId; readonly section: SectionId; readonly quote: string }
  | { readonly kind: "diff"; readonly item: ItemId; readonly diff: DiveSpot; readonly quote: string }
  | { readonly kind: "item"; readonly item: ItemId }
  | { readonly kind: "review" };

/** A chain about one item: a selection in it, or the whole item. */
export type ItemAnchor = Exclude<ChainAnchor, { readonly kind: "review" }>;

/** One entry of a chain's log. The user writes comments, Asks and requests, and an agent writes replies. */
export type ChainEntry =
  | { readonly kind: "comment"; readonly seq: number; readonly text: string; readonly at: string }
  /** `delivery` is where the Ask stands with the chain's Ask thread. */
  | { readonly kind: "ask"; readonly seq: number; readonly text: string; readonly at: string; readonly delivery: Delivery }
  /** `round` is the round that sent it, or null while it waits in the open round. */
  | { readonly kind: "request"; readonly seq: number; readonly text: string; readonly round: RoundN | null; readonly at: string }
  | { readonly kind: "reply"; readonly seq: number; readonly text: string; readonly by: ReplyBy; readonly at: string };

/**
 * Who wrote a reply, which says what it answers: the author, a thread of the review, answers the chain's requests, and
 * the chain's Ask thread answers its Asks.
 */
export type ReplyBy = { readonly kind: "author"; readonly thread: ThreadN } | { readonly kind: "ask" };

/** What a chain's rows store. The store builds it, and nothing else reads the columns. `chainState` in `machines.ts` derives the state. */
export type ChainFacts = {
  /** When the user approved the chain. Their next words in it clear it. */
  readonly approvedAt: string | null;
  /** The chain's log, oldest first. */
  readonly entries: readonly ChainEntry[];
};

/** Whose move a chain waits on: the user's words no agent has yet, an agent's, the user's look at a reply, or nobody's. */
export type ChainState = "open" | "working" | "waiting" | "approved";

/**
 * What a round asks of the author. `changes` is a press of Send changes, with the requests of the open round. `sync`
 * asks it to bring the items behind the code up to date and to cover the changed files no item lists. `tighten` asks it
 * to tighten the review's words and reading order. A sync or tighten round carries no request and gets no reply.
 */
export type RoundKind = "changes" | "sync" | "tighten";

/**
 * Where a sent round stands, from its delivery, its requests' replies or whether it is over, and the poller's last
 * reading of the author's thread. `roundStatus` in `machines.ts` derives it, and nothing stores it.
 */
export type RoundStatus =
  /** The app is sending it to the author, or starting an author with it. */
  | { readonly kind: "sending" }
  /** T3 refused it, or the app closed while sending it. Retry sends it again. */
  | { readonly kind: "unsent"; readonly error: string }
  /** The author has it and owes replies, or is still at work on a sync or tighten round, as far as the app can tell. */
  | { readonly kind: "working" }
  /** The author's run ended with requests unanswered, or the review was settled before a sync or tighten round was over. */
  | { readonly kind: "stopped" }
  /** The author's run ended, and T3 says it failed. */
  | { readonly kind: "failed" }
  /** T3 no longer has the author's thread. Retry starts a new author with the round. */
  | { readonly kind: "lost" }
  /** Every request in it has a reply. A sync or tighten round reads so once it is over: the author's run came to rest after it. */
  | { readonly kind: "answered" };

/** What a chain's rows store of the T3 thread that answers its Asks. The store builds it with the chain's facts. */
export type AskThread =
  /** No thread. `error` is why its start failed, and null before one started or while one is on its way. */
  | { readonly kind: "none"; readonly error: string | null }
  /** `link` is the thread's page in T3, null until T3 gives one. */
  | { readonly kind: "started"; readonly thread: ThreadId; readonly link: string | null };

/**
 * Where a chain's Asks stand, from their delivery, whether the Ask thread still owes any an answer, and the poller's
 * last reading of its thread. `askStatus` in `machines.ts` derives it, and nothing stores it. It reads as a round does,
 * and `blocked` is an agent that waits on the user in T3.
 */
export type AskStatus = RoundStatus | { readonly kind: "blocked" };

/**
 * What a chain's row stores of its disposable thread: the T3 thread Discuss in T3 started for the user to talk the
 * chain through, which writes nothing and which the user settles in T3. A chain stores one, the latest. `at` is when
 * the user last pressed Discuss in T3, `thread` and `link` what T3 answered, and `error` why the start failed.
 */
export type DiscussFacts = {
  readonly at: string | null;
  readonly thread: ThreadId | null;
  readonly link: string | null;
  readonly error: string | null;
};

/** Where a chain's disposable thread stands, from `DiscussFacts` alone. `disposableThread` in `machines.ts` derives it, and nothing stores it. */
export type DisposableThread =
  | { readonly kind: "none" }
  /** The start is on its way to T3. */
  | { readonly kind: "starting" }
  /** `link` is the thread's page in T3, null until T3 gives one. */
  | { readonly kind: "started"; readonly link: string | null }
  /** T3 refused the start, or the app closed before T3 answered it. */
  | { readonly kind: "failed"; readonly error: string };

/** A chain as the window draws it: on its item, or on the overview for a chain about the whole review. */
export type ChainView = {
  readonly n: ChainN;
  readonly anchor: ChainAnchor;
  readonly state: ChainState;
  readonly entries: readonly ChainEntry[];
  /**
   * The sent round of the chain's latest request, and how it stands. Null while that request waits in the open round,
   * or the chain has none. A chain whose round is unsent, stopped, failed or lost is open again, and this says why.
   */
  readonly round: { readonly n: RoundN; readonly status: RoundStatus } | null;
  /**
   * How the chain's Asks stand, and its thread's page in T3. Null for a chain with no Ask. A chain whose Ask was not
   * sent, stopped, failed or was lost is open again, and this says why.
   */
  readonly ask: {
    readonly status: AskStatus;
    readonly link: string | null;
    readonly problem?: string;
    readonly answers?: Readonly<Record<string, readonly number[]>>;
    readonly clarification?: { readonly question: number; readonly reply: number };
    readonly clarifying?: readonly number[];
    /** Replies that actually asked the reviewer to decide, including settled ones. */
    readonly clarificationReplies?: readonly number[];
    readonly sources?: Readonly<Record<string, import("./learning/types").Delivered>>;
  } | null;
  readonly origin?: import("./learning/types").Origin;
  /** The chain's disposable thread, which Discuss in T3 started for the user to talk the chain through. */
  readonly discuss: DisposableThread;
  readonly createdAt: string;
  /** The other items the author's commits for this chain changed a file of, in the review's order. */
  readonly alsoChanged: readonly { readonly id: ItemId; readonly title: string }[];
};

/** A chain as the Comments page lists it, which may be about an item the review no longer has. */
export type ListedChain = Pick<ChainView, "n" | "anchor" | "state" | "entries" | "origin"> & {
  /** Match private answers to their original questions even outside the item. */
  readonly ask?: ChainView["ask"];
  /** True once the chain's item was removed from the review. Such a chain shows on no item's page. */
  readonly gone: boolean;
  /** The heading of the section the user selected words in, as the item is now. Null for any chain not on a selection in an item's words. */
  readonly sectionHeading: string | null;
};

/** A chain whose commits changed a file an item lists. `item` is the chain's own item, or null for a chain about the whole review. */
export type ChangedFor = { readonly chain: ChainN; readonly item: { readonly id: ItemId; readonly title: string } | null };

/** The user's first words in a new chain, and what the chain is about. */
export type ChainFrom = { readonly about: ChainAnchor; readonly text: string; readonly seen?: { tip: string; base: string | null } };

// ---- rounds ----

/** One row of a round: a chain with a request in it. */
export type RoundChain = {
  readonly chain: ChainN;
  /** The chain's item, or null for a chain about the whole review. `title` is null once the item was removed. */
  readonly item: { readonly id: ItemId; readonly title: string | null } | null;
  /** The start of the chain's latest request in the round, on one line. */
  readonly words: string;
  /** The chain's state as the user reads it, which an answered Ask can make `waiting` while the round still owes it. */
  readonly state: ChainState;
  /** Whether the round still owes the chain the author's reply. Always false in the open round, which asks nobody yet. */
  readonly owed: boolean;
};

/** A sent round that is underway: a request in it has no reply yet. */
export type RoundView = { readonly n: RoundN; readonly status: RoundStatus; readonly chains: readonly RoundChain[] };

/** A sync or tighten round that is not over, and how it stands. One the author answered is over. */
export type ChoreRound = { readonly n: RoundN; readonly status: Exclude<RoundStatus, { readonly kind: "answered" }> };

/**
 * What a sync round asks the author for, as the review stands now: the items whose words read behind the code, whether
 * or not an old thread is open on them, and the changed files no item lists. `syncWork` in `machines.ts` works it out.
 */
export type SyncWork = {
  readonly behind: readonly ItemId[];
  readonly uncovered: readonly string[];
  /** Why git couldn't be read, when it couldn't. Both lists are then empty, and say nothing of what is left. */
  readonly unread: string | null;
};

/**
 * What a tighten round asks the author for, as the review stands now: the items whose words draw a length or voice
 * warning, whether the review has a reading order, and how its PR description stands.
 */
export type TightenWork = { readonly items: readonly ItemId[]; readonly hasPath: boolean; readonly pr: PrStanding };

export type ReviewRounds = {
  /** The open round: each chain with a request no send has taken, by chain number. */
  readonly open: readonly RoundChain[];
  /** Each round underway, oldest first. An answered round is in neither list. */
  readonly underway: readonly RoundView[];
};

// ---- what the window reads ----

/**
 * The user's verdict on an item. `stale` is an approval given to code that has since changed: one of the item's files is not
 * what it was when they approved.
 */
export type Approval = { readonly state: "none" } | { readonly state: "approved"; readonly at: string } | { readonly state: "stale"; readonly at: string };

/**
 * Whether an item's words describe the code the tip has now. `pending` means they describe a branch that isn't in the
 * tip yet: that of the started worktree thread that wrote them, or of a started worktree thread of the item itself.
 * `behind` means the tip's code moved after the words were written; `unknown` when git can't say.
 */
export type Freshness = "current" | "pending" | "behind" | "unknown";

/**
 * One item's standing, as one word, for a dot or a tag, from what the app holds and git. In order of precedence: a
 * thread that couldn't start, any other open thread, the user's verdict, then words that are behind the code.
 */
/** What a chain about an item says of it: which item, whether the item was removed, and whether the user approved the chain. */
export type ItemChainStand = { readonly item: ItemId; readonly gone: boolean; readonly approved: boolean };

export type ItemStatus = "failed" | "thread" | "stale" | "approved" | "behind" | "commented" | "none";

export type ItemCheck = {
  readonly token: string;
  readonly tip: string;
  readonly questions: readonly string[];
  readonly outdated: boolean;
  readonly changed: boolean;
  readonly files: readonly string[];
};

export type ItemListing = {
  readonly route?: string;
  readonly readingLength?: number;
  readonly decisionToken?: string;
  /** Accepting a changed implementation or open design choice needs a separate, revision-bound decision. */
  readonly reviewCheck?: ItemCheck;
  /** Writer prompts remain part of an item's conversation history after sign-off. */
  readonly writerQuestions?: readonly string[];
  readonly id: ItemId;
  readonly chapter: ChapterN;
  readonly title: string;
  readonly visible: boolean;
  readonly ruling: Ruling;
  readonly partly: boolean;
  readonly approval: Approval;
  readonly freshness: Freshness;
  /** The item's open threads, newest first. */
  readonly threads: readonly { readonly n: ThreadN; readonly phase: OpenThreadPhase }[];
  /**
   * True while the item has a chain the user hasn't approved. They have looked at the item and said something, so it is
   * not unreviewed, though it has no verdict yet. An item whose every chain is approved waits on their verdict again.
   */
  readonly commented: boolean;
  readonly status: ItemStatus;
  /** How many paths it lists. */
  readonly files: number;
  /** When its words were last written. */
  readonly updatedAt: string;
  /** The item's most pressing visible dive: one that asks the user, else one in trouble, else null. A review's row in a list reads none. */
  readonly dive: "asking" | "trouble" | null;
};

export type ChapterView = Chapter & {
  /** False until the chapter has an item: it is still to come. */
  readonly ready: boolean;
  /** How many changed files its items cover. */
  readonly files: number;
};

/** A changed file, and the items that cover it. No items means nothing in the review describes it. */
export type FileView = FileChange & { readonly items: readonly ItemId[]; readonly fingerprint?: string; readonly coverage?: FileCoverage };

export type ReviewSummary = {
  readonly id: ReviewId;
  readonly projectId: ProjectId;
  readonly title: string;
  /** The two refs as given: a branch, tag or commit each. */
  readonly base: string;
  readonly tip: string;
  readonly createdAt: string;
  /** When the user settled it, or null while it isn't settled. A settled review is frozen: git is not read for it. */
  readonly settledAt: string | null;
};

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
  readonly fixAccepted?: import("./decisions/fixTypes").FixAccepted;
  /** Returned to the window that approved and advanced. Never restored into a different workspace. */
  readonly justApproved?: { readonly item: ItemId; readonly expected: string };
  readonly guide?: import("./planning/types").ReviewGuide;
  readonly privateRuntime?: boolean;
  readonly sessions?: readonly ReviewSession[];
  /** Snapshot of the pending requests and comparison the reviewer can send. */
  readonly batchToken?: string;
  readonly orchestrator?: AgentChoice;
  readonly batchPlanning?: PlanningState;
  readonly chats?: readonly import("./learning/chat").ChatThread[];
  readonly learning?: readonly import("./learning/types").LearnView[];
  /** Suggested wording for unread items, private runtime only. Show one only where `withSuggestion` still fits it. */
  readonly adaptation?: { readonly stand: import("./adaptation/types").AdaptStand; readonly suggestions: readonly import("./adaptation/types").Adaptation[] };
  readonly impacts?: readonly import("./history/types").Impact[];
  readonly impactNotes?: readonly string[];
  /** Available once a command has run. Use the on-demand completion endpoint for fresh plans and logs. */
  readonly service?: import("./verification/types").ServiceView;
  readonly tests?: readonly import("./verification/types").TestStanding[];
  /** The saved decision matches this snapshot. Open Finish to recheck the checkout before using it. */
  readonly completedAt?: string;
  readonly ownership?: "mine" | "peer";
  readonly agent?: AgentChoice;
  readonly agentSetup?: AgentSetup;
  readonly coordination?: import("./coordination/types").CoordinationView;
  readonly attention?: readonly {
    id: string; title: string; detail: string; item?: ItemId; chain?: ChainN; at: string;
    target?: import("./verification/types").WorkTarget;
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
  readonly sinceApproval?: import("./history/types").ItemChanges;
  /** Only when a commit is cited. The text comes from Git, never from the writer. */
  readonly reasonSource?: { readonly sha: string; readonly message: string; readonly truncated: boolean } | null;
  /** Navigation targets for an excerpt at the displayed tip. */
  readonly locations?: import("./evidence").Locations;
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
  /** The user's words to a dive's agent. `key` is the window's key for the click, so one posted twice is one turn. `replyTo` is the seq of the question they answer. */
  | { readonly kind: "answer_dive"; readonly dive: DiveN; readonly key: string; readonly text: string; readonly replyTo: number | null }
  /** Tries again what the dive's phase says went wrong: its start, a send, or a run that left nothing. */
  | { readonly kind: "retry_dive"; readonly dive: DiveN; readonly key: string }
  /** Discards a dive in progress. */
  | { readonly kind: "drop_dive"; readonly dive: DiveN }
  /** Bins a landed dive, and with it every dive nested in it. `restore_dive` undoes it. */
  | { readonly kind: "remove_dive"; readonly dive: DiveN }
  | { readonly kind: "restore_dive"; readonly dive: DiveN }
  /** The user's next words in a chain, as a request in the open round. Words in an approved chain clear the approval. */
  | { readonly kind: "request_chain"; readonly chain: ChainN; readonly text: string }
  /** Resolves a chain. Nothing else does. */
  | { readonly kind: "approve_chain"; readonly chain: ChainN; readonly fix?: string }
  /** Takes a chain out of the open round. Its requests there become plain comments, and the chain stays. */
  | { readonly kind: "withdraw_chain"; readonly chain: ChainN }
  /** The user's question in a chain, which the chain's Ask thread answers. Words in an approved chain clear the approval. */
  | { readonly kind: "ask_chain"; readonly chain: ChainN; readonly text: string }
  /** Sends a chain's latest Ask again when it was not sent, stopped, failed or was lost. A lost thread or a failed start gets a new thread. */
  | { readonly kind: "retry_ask"; readonly chain: ChainN }
  /**
   * Starts a disposable thread on a chain, to talk it through. Words go in first as a plain comment and clear the
   * chain's approval. Empty words start it on the chain so far. A new start takes the place of the chain's last one.
   */
  | { readonly kind: "discuss_chain"; readonly chain: ChainN; readonly text: string }
  /** Sends the open round to the review's author as one message, or starts an author with it. */
  | { readonly kind: "send_round"; readonly plan?: string; readonly batchToken?: string; readonly only?: { readonly chain: ChainN; readonly seq: number } }
  /** Sends a round of any kind that is unsent, stopped, failed or lost again. */
  | { readonly kind: "retry_round"; readonly round: RoundN }
  /** Sends the author a sync round: bring each item behind the code up to date, and cover each changed file no item lists. */
  | { readonly kind: "send_sync" }
  /** Sends the author a tighten round: rewrite each item whose words draw a warning, and write or complete the reading order. */
  | { readonly kind: "send_tighten" };

/** The New review dialog: a review the app creates empty and hands to a new T3 thread to write. */
export type PlannedReview = {
  input: import("./planning/types").PlanInput;
  token: string;
  choice: import("./planning/types").PlanChoice;
  title: string;
  ownership: "mine" | "peer";
  agent?: AgentChoice;
};

export type NewReviewInput = {
  /** A folder inside the repo, which must be a T3 project. */
  readonly path: string;
  readonly title: string;
  readonly base: string;
  readonly tip: string;
  /** What the user wants the review to attend to. May be empty. */
  readonly instructions: string;
};

// ---- what an agent reads and gets back ----

/** The calling thread, when it is one the review knows. */
export type AgentThread = {
  readonly n: ThreadN;
  readonly scope: ThreadScope;
  readonly mode: ThreadMode;
  readonly branch: string | null;
  readonly message: string | null;
  /** Whether the thread is stored as closed, as it is once the user closes it, its item is approved or removed, or its review is settled. A closed thread's branch never makes an item `pending`. */
  readonly closed: boolean;
  /** An earlier version's Update all started it. Its agent commits the item, then settles its own T3 thread, and the commit closes it here. */
  readonly settles: boolean;
  /** Whether a round was ever sent to the thread. Its work is then on the tip, whatever mode it was started in. */
  readonly roundsSent: boolean;
  /** Whether the thread is the review's author, which rounds go to. */
  readonly author: boolean;
};

export type AgentItem = {
  readonly id: ItemId;
  readonly title: string;
  readonly chapter: ChapterN;
  readonly freshness: Freshness;
  /** The item's files as the diff has them now. */
  readonly files: readonly { readonly path: string; readonly change: FileChange | null }[];
};

/** Where a dive's agent reads the tip's code. T3 runs the thread in the project's folder, which may have another branch out. */
export type DiveReadIn =
  /** A checkout has the tip out. */
  | { readonly kind: "checkout"; readonly path: string }
  /** No checkout has it. The agent reads through git, by the tip's full sha. */
  | { readonly kind: "git"; readonly tipSha: string }
  /** Git can't answer now, or the review is settled and git is not read for it. */
  | { readonly kind: "unknown"; readonly reason: string };

/** The calling thread's dive, when the thread is one. */
export type AgentDive = {
  readonly n: DiveN;
  readonly state: "open" | "landed" | "dropped";
  readonly item: ItemId;
  readonly section: SectionId;
  readonly sectionHeading: string;
  /** The section's words as the item has them now, one line each. Empty when the item was removed. */
  readonly sectionText: readonly string[];
  readonly quote: string;
  /** Where in the review's diff the user selected the words, for a dive started from a diff. */
  readonly diff: DiveSpot | null;
  /** Every dive this one is nested in, outermost first. */
  readonly chain: readonly { readonly n: DiveN; readonly quote: string; readonly content: DiveContent }[];
  /** The dive this one asks again. */
  readonly previous: { readonly n: DiveN; readonly topic: string; readonly answer: string } | null;
  /** The open question: the dive's last question, while the user has sent nothing since. */
  readonly question: DiveQuestion | null;
  /** Whether the user has sent this dive words, as an answer or with no question in front of them. */
  readonly heard: boolean;
  /** The dive's own topic, once it has landed. */
  readonly topic: string | null;
  readonly readIn: DiveReadIn;
};

export type ChainReply = "owed" | "replied" | "approved";

/** A chain a round sent to the calling thread asks about, as the review's author reads it. */
export type AgentChain = {
  readonly n: ChainN;
  readonly about: ChainAnchor;
  /** The title of the chain's item. Null for a chain about the whole review, and once the item was removed. */
  readonly itemTitle: string | null;
  /** The heading of the section the user selected words in, as the item is now. Null for any chain not on a selection in an item's words. */
  readonly sectionHeading: string | null;
  /** The chain's log, oldest first. A reply names the thread that wrote it. */
  readonly entries: readonly ChainEntry[];
  /**
   * `owed` while a request a round sent to this thread has no reply after it, `replied` once one follows, and `approved`
   * when the user approved the chain, which then owes no reply.
   */
  readonly reply: ChainReply;
  /** The trailer a commit that answers the chain carries, `Review-Comment: <review>/<chain>`. */
  readonly trailer: string;
};

/** The chain the calling thread discusses, when it is a chain's disposable thread. It talks and writes nothing. */
export type AgentDiscuss = Pick<AgentChain, "n" | "about" | "itemTitle" | "sectionHeading" | "entries"> & {
  /** Whether the chain's item was removed from the review, which leaves an Ask's thread nothing to answer. */
  readonly gone: boolean;
  readonly readIn: DiveReadIn;
};

/** The chain the calling thread answers Asks in, when it is a chain's Ask thread. */
export type AgentAsk = AgentDiscuss & {
  /** Every Ask since the Ask thread's last reply, oldest first. One reply answers them all. */
  readonly questions: readonly string[];
};

/**
 * What the rounds sent to the calling thread still ask of it: the changes rounds that owe a reply with the chains they
 * ask about, and the sync and tighten rounds that are not over with what they ask for.
 */
export type AgentRounds = {
  /** Identifies the work being answered, even when this writer subsequently receives more work on the same chain. */
  readonly assignment?: number;
  /** The changes rounds that owe a reply, oldest first. */
  readonly rounds: readonly RoundN[];
  /** By number. */
  readonly chains: readonly AgentChain[];
  /** The sync rounds that are not over, oldest first, and what they ask for as the review stands now. Null when none is. */
  readonly sync: (SyncWork & { readonly rounds: readonly RoundN[] }) | null;
  /** The tighten rounds that are not over, oldest first, and what they ask for as the review stands now. Null when none is. */
  readonly tighten: (TightenWork & { readonly rounds: readonly RoundN[] }) | null;
};

export type AgentContext = {
  readonly review: ReviewSummary;
  readonly repoPath: string;
  readonly git: GitState;
  readonly chapters: readonly Chapter[];
  readonly items: readonly { readonly id: ItemId; readonly chapter: ChapterN; readonly title: string; readonly freshness: Freshness }[];
  /** The review's reading order as it reads now, with the items no group names. Null when it has none. */
  readonly path: ReadingPath | null;
  readonly thread: AgentThread | null;
  /** The calling thread's dive. Null for a thread that is no dive's, so an agent that rewrites an item sees none. */
  readonly dive: AgentDive | null;
  /** What the review's rounds ask of the calling thread, while it is the author and a round sent to it owes a reply. Null otherwise, and on a settled review. */
  readonly rounds: AgentRounds | null;
  /** The chain whose Asks the calling thread answers. Null for a thread that is no chain's Ask thread. */
  readonly ask: AgentAsk | null;
  /** The chain the calling thread discusses. Null for a thread that is no chain's disposable thread. */
  readonly discuss: AgentDiscuss | null;
  /** The item `--item` named, or the calling thread's own, or its dive's. Null too for a thread whose own item was removed since it started. */
  readonly item: AgentItem | null;
  /** Changed files no item covers. */
  readonly uncovered: readonly string[];
  /** The checkout that has the tip branch out, where a thread on the tip branch commits; null when none has. */
  readonly tipCheckout: string | null;
  /** What to do now, for a thread of the review or of an item. Empty for a dive's, an Ask's or a disposable thread, whose own block says it. `contextTurn` in `machines.ts` decides it with `next`. */
  readonly todo: readonly string[];
  /** The exact commands to run next. A settled review has none, and neither has a thread whose item was removed. */
  readonly next: readonly string[];
};

export type NewReviewResult = { readonly review: ReviewSummary; readonly thread: ThreadN | null };

export type PullResult = { readonly files: WireFiles; readonly items: readonly ItemId[] };

export type CommitInput = {
  /** The committing thread, which a rewrite is credited to. Null outside T3. */
  readonly thread: ThreadId | null;
  readonly files: WireFiles;
  readonly note: string | null;
};

export type CommitResult = {
  readonly created: readonly ItemId[];
  readonly changed: readonly ItemId[];
  /** Items in the working copy that are what the review already has. */
  readonly unchanged: number;
  /** Whether the chapter list changed. */
  readonly chapters: boolean;
  /** Whether the reading order changed. */
  readonly path: boolean;
  /** Whether the PR description changed. */
  readonly pr: boolean;
  readonly warnings: readonly Issue[];
  /**
   * What a sync round sent to the committing thread still asks for once the commit is written. Null unless the thread is
   * the review's author with a sync round that is not over, and always from `validate`.
   */
  readonly sync: SyncWork | null;
};

/** What `review ask` answers. `repeated` says the same question was already the dive's last turn, so nothing was written. */
export type AskResult = { readonly dive: DiveN; readonly question: number; readonly repeated: boolean };

/** What `review dive` answers. `unchanged` says the dive had already landed with these words. */
export type DiveResult = {
  readonly dive: DiveN;
  readonly item: ItemId;
  readonly section: SectionId;
  readonly sectionHeading: string;
  readonly topic: string;
  readonly landed: "new" | "replaced" | "unchanged";
  readonly warnings: readonly Issue[];
};

/**
 * What the rounds sent to a thread still need after a reply: replies on the chains they still owe one, by number, or once
 * none is owed, the items whose words read behind the code, or nothing, when they are finished.
 */
export type RoundLeft =
  | { readonly kind: "owed"; readonly chains: readonly ChainN[]; readonly assignment?: number }
  | { readonly kind: "behind"; readonly items: readonly ItemId[] }
  | { readonly kind: "finished" };

/**
 * What `review reply` answers: the reply was written, its `style` warnings, and what the rounds sent to the thread still
 * need. An Ask thread's reply answers its chain's Ask and leaves it nothing but to settle, which `ask` says.
 */
export type ReplyResult = {
  readonly chain: ChainN;
  readonly warnings: readonly Issue[];
  readonly left: RoundLeft | { readonly kind: "ask" };
};

/**
 * A working copy file as an importer hands it over, before anything is uploaded: text, an image to read from beside the
 * guide (a path relative to the guide's folder), or an SVG given as its markup.
 */
export type ImportFile = { readonly text: string } | { readonly asset: string } | { readonly svg: string };

/** A published review guide read into a working copy. `src/core/importArtifact.ts` makes it; the CLI uploads it. */
export type ArtifactReview = {
  readonly title: string;
  /** The two commits the guide compared, as it names them. */
  readonly baseSha: string;
  readonly tipSha: string;
  /** `review.json` and each `items/<id>/…` file, by working copy path. */
  readonly files: Readonly<Record<string, ImportFile>>;
  readonly items: number;
  /** What the guide held that the review has no place for, in words. */
  readonly warnings: readonly string[];
};

/** What the user said about an item in the guide a review is imported from. */
export type ImportedVerdict = { readonly item: ItemId; readonly state: "approved" | "changes" | "none"; readonly note: string };

/** A whole review written at once, from a guide published before the app existed. It only ever makes a new review. */
export type ImportInput = {
  /** A folder inside the repo. */
  readonly path: string;
  readonly title: string;
  readonly base: string;
  readonly tip: string;
  /** The tip commit the guide's words were written against, when it is known. */
  readonly describedAt: string | null;
  readonly files: WireFiles;
  readonly verdicts: readonly ImportedVerdict[];
};

/** `requests` counts the Needs change notes that came in as requests in the open round. */
export type ImportResult = { readonly review: ReviewSummary; readonly items: number; readonly approved: number; readonly requests: number; readonly comments: number; readonly warnings: readonly Issue[] };
