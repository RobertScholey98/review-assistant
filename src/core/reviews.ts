/**
 * The `Reviews` service: everything the CLI and the window can ask, over the store, git and the T3 bridge. It holds the
 * rules that need more than one of those, and leaves the pure ones to `machines.ts`.
 */
import { authorGuide, guidance, advicePrompt, type Advice, type AdviceResult } from "./reading";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { checkChoice, confirmPlan, generationMessage, type Plan, type ReviewGuide } from "./planning";
import type { HomeReviews, V1Archive } from "./home";
import type { PlannedReview } from "./types";
import { ReviewSessions } from "./bridge/registry";
import type { SessionControl } from "./bridge/session";
import { Asks } from "./asks";
import { Conversations, type Said } from "./learning/conversation";
import type { ChatAction } from "./learning/chat";
import { Learn } from "./learning/learn";
import type { Starter } from "./learning/session";
import { Adaptations } from "./adaptation/adaptations";
import { emptyFolder, privateRuns } from "./adaptation/runs";
import type { AdaptStand, ItemFacts } from "./adaptation/types";
import { SourceCache } from "./learning/source";
import type { LearnAction, LearnN, LearnStart, LearnView, PrivateSessions, Words } from "./learning/types";
import { Chains } from "./chains";
import { locateEvidence } from "./evidence";
import { Coverage, decisionToken } from "./coverage";
import { beforeApproval, type ApprovalUndo } from "./decisions/undo";
import { chainCommits, commitRange, FIX_NAMESPACE, fixToken, isAncestor, laterFixChanges, restoreDecision, type AcceptedFix, type ChainStand, type FixAccepted, type FixPreview } from "./decisions/fixes";
import { changesSinceApproval, inspectHistory, reverseChange } from "./history/inspection";
import { scanImpacts } from "./history/impacts";
import { importIndex } from "./history/definitions";
import type { ImportIndex } from "./history/types";
import type { ChangeHistory, HistoryQuery } from "./history/types";
import { pendingToken, PLAN_LIMIT, sendAloneRefusal } from "./coordination/delivery";
import { parseRouting, routingPrompt, type PlanningInput, type SendBatch } from "./coordination/orchestrator";
import type { CoordinationAction, ReplyOutcome } from "./coordination/types";
import { commitSource, openSource, type Source } from "./decisions/editor";
import { agentSetup, comparisonKey, retryProblem, sessionBusy, withCurrentWriters } from "./bridge/choices";
import { agentOptionsShape } from "./bridge/session";
import { findModel, lightEffort, providerChoice } from "./bridge/models";
import { digest, fileIdentity, metadataFor } from "./decisions/ranges";
import type { Project, ProjectInput } from "./verification/projects";
import { draftMessage, localDraft, parseDraft, textAgent } from "./verification/drafts";
import { readSetupFacts } from "./verification/setupFacts";
import { SetupRuns } from "./verification/setupRuns";
import type { SetupModel, SetupRun } from "./verification/suggest";
import { checkoutOf } from "./coordination/checkout";
import { checkoutHold, outstandingWork } from "./verification/work";
import { readiness, type DraftSuggestion, type Completion, type Verification, type VerificationAction, type VerificationTarget, type VerificationView } from "./verification";
import { Dives } from "./dives";
import { SETTLED_REFUSAL, WORDS_MAX } from "./conversation";
import { Disposables } from "./disposables";
import { fingerprint, Git } from "./git";
import { CLOSED_BEFORE_START, Lanes, Tells } from "./lanes";
import {
  ALLOWED_WHEN_SETTLED,
  approvalOf,
  callRefusal,
  commitStamp,
  contextTurn,
  formatSettledMessage,
  formatThreadMessage,
  freshnessOf,
  touchedItems,
  isOpen,
  commentedItems,
  itemStatus,
  mergedIntoBase,
  readingPath,
  syncWork,
  tally,
  threadBranch,
  threadPhase,
  threadTitle,
  unaskedWorktree,
  UNASKED_CLASS,
  reviewThreadKind,
  type AgentCommand,
} from "./machines";
import { applyPrefs, modelDefaultKey, prefRows, readPrefs, writerSettings, type AppSettings, type UiPrefs, type UiPrefsPatch } from "./prefs";
import { Rounds } from "./rounds";
import { Store, type ChainRow, type DiveRow, type ItemRow, type ProjectRow, type ThreadRow } from "./store";
import {
  fail,
  reason,
  IMAGE_TYPES,
  issue,
  ok,
  parseBlobHash,
  REF_PATTERN,
  type AgentBridge,
  type AgentContext,
  type AgentThread,
  type AskResult,
  type BlobHash,
  type BranchWork,
  type ChainFrom,
  type ChainN,
  type ChangedFor,
  type ChapterView,
  type CommitInput,
  type CommitResult,
  type DiveFrom,
  type DiveN,
  type DiveResult,
  type EditorFiles,
  type FileChange,
  type FileDiff,
  type WorkspaceMark,
  type FileView,
  type Freshness,
  type GitState,
  type ImportInput,
  type ImportResult,
  type Issue,
  type ItemContent,
  type ItemChainStand,
  type ItemId,
  type ItemListing,
  type ItemRevision,
  type ItemView,
  type NewReviewInput,
  type NewReviewResult,
  type PathGroup,
  type PrDescription,
  type ProjectId,
  type PullResult,
  type ReplyResult,
  type RepoInfo,
  type Result,
  type ReviewId,
  type ReviewListing,
  type ReviewSummary,
  type ReviewView,
  type ReviewSession,
  type UserAction,
  type StartInput,
  type StartResult,
  type StoredImage,
  type SyncWork,
  type PlanningState,
  type ThreadId,
  type ThreadMode,
  type ThreadN,
  type ThreadPhase,
  type ThreadScope,
  type ThreadView,
  type SessionActivity,
  type TightenWork,
  type Shown,
  type ShownThread,
  type UnaskedClass,
  type UnaskedThread,
} from "./types";
import { prStanding, voiceIssues } from "./voice";
import { emitWorkingCopy, guideIssues, imagesOf, itemChecks, MANIFEST_FILE, parseWorkingCopy, type ParsedCopy, type ParsedItem } from "./workingCopy";

/** How long one reading of a review's refs, diff and branches serves, so a burst of requests asks git once. */
const LIVE_TTL_MS = 1500;
/** How often the tracker looks for a branch that moved in a review someone is watching. */
const GIT_WATCH_MS = 5000;
/** A review counts as watched for this long after the window last read it. */
const WATCHED_MS = 120_000;
const NOTE_MAX = 500;
const TITLE_MAX = 200;
const BLOB_MAX_BYTES = 32 * 1024 * 1024;
const IMAGE_MIMES = new Set(Object.values(IMAGE_TYPES));

/** What the t3 CLI says of a folder that is in no project it knows. */
const NO_T3_PROJECT = /No T3 Code project matches/i;
/** How many folders a start is tried from before giving up. */
const START_FOLDERS_MAX = 8;

/** Which events of one microtask stand for each other: the last of a key is the one heard. */
function eventKey(event: ReviewsEvent): string {
  switch (event.kind) {
    case "review":
      return `review:${event.review}`;
    case "worktree":
      return `worktree:${UNASKED_CLASS[event.thread]}`;
    case "reviews":
      return "reviews";
  }
}

/** What changed: a review, the list, or the news that T3 gave a thread of this kind a worktree it did not ask for. */
export type ReviewsEvent = { readonly kind: "review"; readonly review: ReviewId } | { readonly kind: "reviews" } | { readonly kind: "worktree"; readonly thread: UnaskedThread };

export type ReviewsOptions = {
  readonly dbPath: string;
  /** The folder images are kept in, one file per hash. */
  readonly blobsDir: string;
  readonly bridge: AgentBridge;
  readonly git?: Git;
  /** The `review` command's own path, named in a thread's first message; null leaves the line out. */
  readonly cli?: string | null;
  /** The app's home when it isn't the default, which an agent must be told since T3 gives it its own environment. */
  readonly agentHome?: string | null;
  readonly now?: () => Date;
  /** Takes a line for the server log. The server passes one that writes `server.log`. With none, the line goes to stderr. */
  readonly log?: (line: string) => void;
};

type PendingPlan = {
  action: SendBatch;
  input: PlanningInput;
  agent: PlanningState["agent"];
  writer: string;
  started: number;
  thread?: ThreadId;
  reading?: boolean;
};

type ShareAttempt = { token: string; thread: ThreadId; model: string; effort?: string; result?: DraftSuggestion };
type SavedDecision = { at: string; token: string; head?: string; ownership?: Completion["ownership"] };

/** What git says about a review right now. Everything in it is read, never stored. */
type Live = {
  readonly git: GitState;
  readonly files: readonly FileChange[];
  readonly baseBlobs: ReadonlyMap<string, string>;
  readonly tipBlobs: ReadonlyMap<string, string> | null;
  /** Local branches and their commits. */
  readonly heads: ReadonlyMap<string, string>;
  /** Only a named, checked-out target branch may receive edits or fixes. */
  readonly tipCheckout: string | null;
  /** A literal commit can also be verified in an exact checkout, including a detached HEAD. */
  readonly pinnedCheckout?: { path: string; branch: string };
};

type Loaded = { readonly row: ItemRow; readonly content: ItemContent<StoredImage> };

/** A thread as it reads now: its row, what git says of its branch, and the phase that follows from both. */
type ThreadNow = { readonly row: ThreadRow; readonly work: BranchWork | null; readonly phase: ThreadPhase };

const NO_GIT = (reason: string): Live => ({ git: { kind: "unavailable", reason }, files: [], baseBlobs: new Map(), tipBlobs: null, heads: new Map(), tipCheckout: null });
/** Why a settled review has no git reading, as its `GitState` says it. */
const SETTLED = "settled";
/** What an agent is told when it would change a settled review. */
const SETTLED_TO_AGENT = "This review is settled. The user brings it back before anything more is committed to it.";
/** What a sync round asks for, from the review's items and their freshness in the same order. It carries why git can't be read, when it can't. */
const syncOf = (items: readonly Loaded[], fresh: readonly { readonly freshness: Freshness }[], live: Live): SyncWork =>
  syncWork(
    items.map((item, i) => ({ id: item.row.id, freshness: fresh[i]?.freshness ?? "unknown", files: item.content.files })),
    live.files,
    live.git.kind === "ok" ? null : live.git.reason,
  );

/** What a stored chain says of its item, for `commentedItems`. A chain about the whole review says nothing. */
const standOf = ({ anchor, goneAt, facts }: ChainRow): ItemChainStand[] => (anchor.kind === "review" ? [] : [{ item: anchor.item, gone: goneAt !== null, approved: facts.approvedAt !== null }]);
/** The review's items' titles, by id. */
const titlesOf = (items: readonly Loaded[]): ReadonlyMap<ItemId, string> => new Map(items.map(({ row, content }) => [row.id, content.title]));
/** The review's items' words, by id. */
const contentsOf = (items: readonly Loaded[]): ReadonlyMap<ItemId, ItemContent<StoredImage>> => new Map(items.map(({ row, content }) => [row.id, content]));
/** The thread an agent command comes from, as `Caller` names its kind, with what the review stores of it. */
type CallerOf =
  | { readonly kind: "author" | "thread"; readonly row: ThreadRow }
  | { readonly kind: "dive"; readonly row: DiveRow }
  | { readonly kind: "ask" | "disposable"; readonly chain: ChainRow }
  | { readonly kind: "unknown" };

const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  return norm(a) === norm(b);
};

const projectIdOf = (gitDir: string): ProjectId => {
  const norm = (process.platform === "win32" ? resolve(gitDir).toLowerCase() : resolve(gitDir)).replaceAll("\\", "/");
  return `p_${createHash("sha256").update(norm).digest("hex").slice(0, 12)}` as ProjectId;
};

const newReviewId = (): ReviewId => {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  return `r_${[...randomBytes(8)].map((b) => alphabet[b % alphabet.length]).join("")}` as ReviewId;
};

/** Whether a thread is starting or started: open, and not a start that failed. */
const underWay = (thread: ThreadNow): boolean => thread.phase.kind === "starting" || thread.phase.kind === "started";
const scopeOf = (row: ThreadRow): ThreadScope => (row.item !== null ? { kind: "item", item: row.item } : { kind: "review", purpose: row.purpose ?? "general" });
/** How the service names one thread's start among those in flight. */
const startKey = (review: ReviewId, n: ThreadN): string => `${review}\0${n}`;

/** Whether two items list the same files, in any order. */
const sameFiles = (a: readonly string[], b: readonly string[]): boolean => {
  const paths = new Set(a);
  return paths.size === new Set(b).size && b.every((path) => paths.has(path));
};

/** The warning for a review that has items and no PR description, which a commit or an import gives when it leaves one so. */
const noPrWarnings = (pr: PrDescription | null, items: number): Issue[] =>
  pr !== null || items === 0 ? [] : [issue("no_pr_description", "the review has items and no PR description; write review.json's pr last, from what the items say", { file: MANIFEST_FILE, pointer: "/pr", severity: "warning" })];

/** A warning for each of `items` that no group of the reading order names. A review with no reading order draws none. */
const unplacedWarnings = (path: readonly PathGroup[] | null, items: readonly ItemId[]): Issue[] =>
  (readingPath(path, items)?.unplaced ?? []).map((item) =>
    issue("unplaced_item", `no group of the reading order names ${item}; add it to a group of review.json's path`, { file: MANIFEST_FILE, pointer: "/path", severity: "warning" }),
  );

export class Reviews {
  readonly #store: Store;
  readonly #git: Git;
  readonly #coverage: Coverage;
  readonly #verification: Verification;
  readonly #bridge: AgentBridge;
  readonly #sessions: ReviewSessions;
  readonly #blobsDir: string;
  readonly #cli: string | null;
  readonly #agentHome: string | null;
  /** The committed files private questions and Learn read, in a folder beside the database that may be deleted. */
  readonly #source: SourceCache;
  readonly #planning = new Map<ReviewId, PendingPlan>();
  #feedbackFolder?: ReturnType<typeof emptyFolder>;
  readonly #now: () => Date;
  readonly #log: (line: string) => void;
  readonly #listeners = new Set<(event: ReviewsEvent) => void>();
  readonly #pending = new Map<string, ReviewsEvent>();
  readonly #readers = new Map<ReviewId, { active: number; version: number }>();
  readonly #live = new Map<ReviewId, { readonly at: number; readonly key: string; readonly value: Promise<Live> }>();
  readonly #contents = new Map<string, ItemContent<StoredImage>>();
  readonly #watched = new Map<ReviewId, number>();
  readonly #signatures = new Map<ReviewId, { at: number; signature: string }>();
  readonly #launches = new Set<Promise<void>>();
  /** The thread starts in flight, each as `startKey` names it. `#launch` alone adds one, and takes it out when the start is over. */
  readonly #starting = new Set<string>();
  /** The last of the user's actions, or a delete, still running or waiting on each review, which the next one waits for. A `check` is never among them. */
  readonly #acting = new Map<ReviewId, Promise<unknown>>();
  readonly #recentApprovals = new Map<ReviewId, ApprovalUndo>();
  /** The folder T3 last took a start from, by project, so the next start goes there first. */
  readonly #t3Folders = new Map<ProjectId, string>();
  /** The news of a settle still to send to the threads it closed and to its Ask threads, which bring back cancels. */
  readonly #tells: Tells;
  /** The settled messages on their way to a review's threads, oldest thread first and one at a time. */
  readonly #settling: Lanes;
  /** Dive deeper: the dives, their threads and the poller that reads them. */
  readonly #dives: Dives;
  /** The user's comment chains. */
  readonly #chains: Chains;
  /** The rounds that take the chains' requests to the review's author, and the poller that reads the author. */
  readonly #rounds: Rounds;
  /** The Asks a chain's own thread answers, and the poller that reads those threads. */
  readonly #asks: Asks;
  readonly #conversations: Conversations;
  readonly #learn: Learn;
  /** Suggested wording after a saved writing preference. Private runtime only. */
  readonly #adapt: Adaptations | null;
  /** The runs that suggest how a project starts. They belong to no review. */
  readonly #setups: SetupRuns;
  /** The disposable threads Discuss in T3 starts on a chain, for the user to talk it through. */
  readonly #disposables: Disposables;
  /**
   * For each class, the first thread T3 gave a worktree it did not ask for, and whether a window has been told. The window
   * is told once of each class in each run of the app, however many threads read so. A finding with no window to hear it
   * waits for the next one.
   */
  readonly #unasked = new Map<UnaskedClass, { readonly thread: UnaskedThread; said: boolean }>();
  #ticking = false;
  #closed = false;

  private constructor(options: ReviewsOptions) {
    this.#store = new Store(options.dbPath);
    this.#git = options.git ?? new Git();
    this.#coverage = new Coverage(this.#git, this.#store.decisions);
    this.#verification = this.#store.openVerification((id) => this.#changed(id));
    this.#bridge = options.bridge;
    this.#sessions = new ReviewSessions({
      bridge: this.#bridge, store: this.#store, closed: () => this.#closed, changed: (id) => this.#changed(id),
      writerSettings: () => {
        const { allowedWriters, modelGuidance } = this.#prefs().settings;
        return { allowedWriters, modelGuidance };
      },
      agent: (id) => this.#agent(id), at: () => this.#at(),
    });
    this.#blobsDir = options.blobsDir;
    this.#tells = new Tells({ bridge: this.#bridge, closed: () => this.#closed, log: (line) => this.#log(line) });
    this.#settling = new Lanes((work) => this.#track(work));
    // What every part that starts T3 threads for the review's chains and dives is handed.
    const threads = {
      store: this.#store,
      bridge: this.#bridge,
      cli: options.cli ?? null,
      agentHome: options.agentHome ?? null,
      now: () => this.#now(),
      log: (line: string) => this.#log(line),
      closed: () => this.#closed,
      track: (work: Promise<void>) => this.#track(work),
      changed: (review: ReviewId) => this.#emit({ kind: "review", review }),
      shown: (thread: ShownThread, shown: Shown) => this.#shown(thread, shown),
      start: (async (review, project, input): Promise<StartResult> => {
        if (this.privateRuntime) {
          // A question, Learn or suggestion names the folder of its committed files. A checkout never stands in for it.
          const reads = input.source?.role === "question" || input.source?.role === "learn" || input.source?.role === "suggest";
          if (reads && input.cwd === undefined) return { kind: "failed", error: "A read-only question needs the committed files, and has none." };
          const cwd = input.cwd ?? await this.#git.checkoutOf(project.repoPath, review.tip) ?? project.repoPath;
          if (input.agent?.access === "read-only" && !this.#bridge.final && !this.#bridge.answer) return { kind: "failed", error: "This provider can’t return a read-only answer. Check the private runtime." };
          return this.#sessions.start(review.id, { ...input, cwd });
        }
        return this.#startFromFolders(project, await this.#startFolders(review, project), input);
      }) satisfies Starter,
    };
    this.#source = new SourceCache({ dir: join(dirname(options.dbPath), "source"), now: () => this.#now(), log: threads.log });
    this.#dives = new Dives({
      ...threads,
      git: this.#git,
      tip: (review, project) => this.#liveOf(review, project, true),
      item: (review, item) => this.#itemContent(review, item),
    });
    this.#chains = new Chains({
      store: this.#store,
      now: () => this.#now(),
      changed: (review) => this.#emit({ kind: "review", review }),
      tip: (review, project) => this.#liveOf(review, project, true),
      item: (review, item) => this.#itemContent(review, item),
    });
    this.#rounds = new Rounds({
      guidance: id => {
        const review = this.#store.review(id);
        return review ? guidance(this.#prefs().settings, review.projectId) : "";
      },
      managed: this.privateRuntime ? this.#sessions : undefined,
      store: this.#store,
      bridge: this.#bridge,
      cli: options.cli ?? null,
      agentHome: options.agentHome ?? null,
      now: () => this.#now(),
      log: (line) => this.#log(line),
      closed: () => this.#closed,
      track: (work) => this.#track(work),
      changed: (review) => this.#changed(review),
      tip: (review, project) => this.#liveOf(review, project, true),
      sync: async (review, project) => {
        const live = await this.#liveOf(review, project, true);
        return { git: live.git, work: await this.#syncWork(review.id, project, live, this.#items(review.id)), tipCheckout: live.tipCheckout };
      },
      tighten: (review) => this.#tightenWork(review.id, this.#items(review.id)),
      start: threads.start,
      link: (review, n, thread) => this.#storeLink(review, n, thread).catch(() => undefined),
      settled: (review, closed) => this.#tellSettled(review, [closed]),
      shown: (thread, shown) => this.#shown(thread, shown),
    });
    const sessions: PrivateSessions = {
      agent: (role, id) => role === "suggest" ? ok(this.#textAgent(id)) : this.#agent(id),
      questionSession: (id, thread) => this.#sessions.questionSession(id, thread),
      final: (thread, status, id) => this.#sessions.final(id, thread, status),
      send: (id, thread, message) => this.#sessions.send(id, thread, message),
      stop: (id, thread) => this.#sessions.stop(id, thread),
      source: (request) => this.#source.prepare(request),
      citations: async (id, source, answer) => {
        const found = this.#found(id);
        return found ? this.#source.citations(found.project.repoPath, source, answer) : [];
      },
    };
    const privateHost = {
      ...sessions,
      tip: (review: ReviewSummary, project: ProjectRow) => this.#liveOf(review, project, true),
    };
    this.#asks = new Asks({ ...threads, tells: this.#tells, item: (review, item) => this.#itemContent(review, item),
      ...(this.privateRuntime ? { private: privateHost } : {}),
    });
    this.#conversations = new Conversations({ chains: this.#chains, asks: this.#asks, chain: (id, n) => this.#store.chain(id, n) });
    this.#learn = new Learn({ ...threads, git: this.#git, sessions, item: (id, item) => this.#itemContent(id, item), tip: privateHost.tip });
    // Read-only, light text model, in an empty folder: rewording needs no code. It never writes an item, a mark or an approval.
    this.#adapt = this.privateRuntime ? new Adaptations({
      runs: privateRuns({ ...threads, sessions, found: (id) => this.#found(id), changed: (id) => this.#emit({ kind: "review", review: id }) }),
      facts: (id) => this.#adaptFacts(id),
      tip: async (id) => {
        const found = this.#found(id);
        if (found === null || found.review.settledAt !== null) return null;
        const live = await this.#liveOf(found.review, found.project, true);
        return live.git.kind === "ok" ? live.git.tipSha : null;
      },
      folder: emptyFolder,
      changed: (id) => this.#emit({ kind: "review", review: id }),
      track: (work) => this.#track(work),
      closed: () => this.#closed,
      now: () => this.#at(),
      log: (line) => this.#log(line),
    }) : null;
    this.#setups = new SetupRuns({ bridge: this.#bridge, closed: () => this.#closed, track: (work) => this.#track(work), now: () => this.#now().getTime() });
    this.#disposables = new Disposables({
      ...threads,
      tip: (review, project) => this.#liveUnlessSettled(review, project),
      item: (review, item) => this.#itemContent(review, item),
    });
    this.#cli = options.cli ?? null;
    this.#agentHome = options.agentHome ?? null;
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log ?? ((line) => console.error(line));
  }

  static open(options: ReviewsOptions): Reviews {
    mkdirSync(options.blobsDir, { recursive: true });
    const service = new Reviews(options);
    for (const row of service.#store.threadsInState("starting")) service.#store.updateThread(row.review, row.n, { state: "start_failed", error: CLOSED_BEFORE_START });
    // A thread closed while it was starting is such a start too. Every answer T3 gives is written down as an id or an
    // error, so a closed row with neither never had one. It stays closed, and the note shows once the user reopens it.
    for (const row of service.#store.threadsInState("closed")) {
      if (row.threadId === null && row.error === null) service.#store.updateThread(row.review, row.n, { error: CLOSED_BEFORE_START });
    }
    service.#rounds.reopen();
    service.#asks.reopen();
    if (service.privateRuntime) {
      service.#learn.reopen();
      service.#track(service.#source.sweep().catch((e: unknown) => service.#log(`old source copies weren't cleared: ${reason(e)}`)));
    } else {
      service.#dives.reopen();
      service.#disposables.reopen();
      service.#askForLinks();
    }
    return service;
  }

  close(): Promise<void> {
    if (this.#closed) return this.#verification.close();
    this.#closed = true;
    this.#tells.close();
    this.#dives.close();
    this.#listeners.clear();
    const ended = Promise.all([this.#verification.close(), this.#setups.close(), this.#source.close(), this.#feedbackFolder?.then(folder => folder.remove()).catch(() => {})]).then(() => {});
    this.#store.close();
    return ended;
  }

  /** Resolves once no thread start, no asking for a link and no settled message is in flight. Tests wait on it; the server never needs to. */
  async idle(): Promise<void> {
    while (this.#launches.size > 0) await Promise.allSettled([...this.#launches]);
  }

  /** Keeps background work where `idle` can wait for it. `work` never rejects. */
  #track(work: Promise<void>): void {
    this.#launches.add(work);
    void work.finally(() => this.#launches.delete(work));
  }

  // ---- events ----

  subscribe(listener: (event: ReviewsEvent) => void): () => void {
    this.#listeners.add(listener);
    this.#sayUnasked();
    return () => this.#listeners.delete(listener);
  }

  /** Where a thread T3 answered for is. The first of each class that asked for no worktree and has one is news for the window. */
  #shown(thread: ShownThread, shown: Shown): void {
    const unasked = unaskedWorktree(thread, shown);
    if (unasked === null || this.#unasked.has(UNASKED_CLASS[unasked])) return;
    this.#unasked.set(UNASKED_CLASS[unasked], { thread: unasked, said: false });
    this.#sayUnasked();
  }

  #sayUnasked(): void {
    if (this.#listeners.size === 0) return;
    for (const finding of this.#unasked.values()) {
      if (finding.said) continue;
      finding.said = true;
      this.#emit({ kind: "worktree", thread: finding.thread });
    }
  }

  /** Listeners hear a review once per microtask, however many writes made it change. */
  #emit(event: ReviewsEvent): void {
    if (event.kind === "review") this.#invalidateRead(event.review);
    const key = eventKey(event);
    if (this.#pending.size === 0) {
      queueMicrotask(() => {
        const events = [...this.#pending.values()];
        this.#pending.clear();
        for (const e of events) for (const listener of this.#listeners) listener(e);
      });
    }
    this.#pending.set(key, event);
  }
  #changed(review: ReviewId): void {
    this.#emit({ kind: "review", review });
    this.#emit({ kind: "reviews" });
  }

  #invalidateRead(id: ReviewId) {
    const readers = this.#readers.get(id);
    if (readers) ++readers.version;
  }

  /** SQL reads on either side of an await can belong to different publications. Never hold
   * a transaction open over Git or a provider call. Repeat a crossed read with fresh rows.
   * A busy review must not spin forever or starve a writer on a different review. */
  async #consistent<T>(id: ReviewId, read: () => Promise<Result<T>>): Promise<Result<T>> {
    const readers = this.#readers.get(id) ?? { active: 0, version: 0 };
    this.#readers.set(id, readers);
    ++readers.active;
    try {
      for (let pass = 0; pass < 4; ++pass) {
        const start = readers.version;
        const result = await read();
        if (readers.version === start) return result;
      }
      return fail("unavailable", "This review is still changing. Refresh to see the latest version.");
    } finally {
      if (!--readers.active) this.#readers.delete(id);
    }
  }

  #at(): string {
    return this.#now().toISOString();
  }

  // ---- git, read live ----

  #liveOf(review: ReviewSummary, project: ProjectRow, fresh = false): Promise<Live> {
    const key = `${project.repoPath}\0${review.base}\0${review.tip}`;
    const hit = this.#live.get(review.id);
    if (!fresh && hit !== undefined && hit.key === key && Date.now() - hit.at < LIVE_TTL_MS) return hit.value;
    const value = this.#readLive(review, project);
    this.#live.set(review.id, { at: Date.now(), key, value });
    return value;
  }

  async #pinnedCheckout(review: ReviewSummary, project: ProjectRow, requested?: string) {
    if (!this.privateRuntime || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(review.tip)) return undefined;
    const preferred = requested ?? this.#store.local<{ checkout?: string }>(review.id, "settings", "plan")?.checkout ?? project.repoPath;
    const matches = (await this.#git.worktrees(project.repoPath)).filter((tree) => tree.head === review.tip);
    const target = matches.find((tree) => samePath(tree.path, preferred)) ?? (matches.length === 1 ? matches[0] : undefined);
    return target && { path: target.path, branch: target.branch ?? "(detached)" };
  }

  async #readLive(review: ReviewSummary, project: ProjectRow, requested?: string): Promise<Live> {
    const repo = project.repoPath;
    try {
      if (!existsSync(repo)) return NO_GIT(`The repository at ${repo} is gone.`);
      const git = await this.#git.state(repo, review.base, review.tip);
      if (git.kind !== "ok") return { ...NO_GIT(""), git };
      const pinned = this.privateRuntime && review.tip === git.tipSha;
      const [files, baseBlobs, tipBlobs, heads, tipCheckout, pinnedCheckout] = await Promise.all([
        this.#git.changes(repo, git.mergeBase, git.tipSha),
        this.#git.blobs(repo, git.mergeBase),
        this.#git.blobs(repo, git.tipSha),
        this.#git.heads(repo),
        pinned ? null : this.#git.checkoutOf(repo, review.tip),
        pinned ? this.#pinnedCheckout(review, project, requested) : undefined,
      ]);
      return { git, files, baseBlobs, tipBlobs, heads, tipCheckout, pinnedCheckout };
    } catch (e) {
      return NO_GIT(`Git couldn't read the repository at ${repo}: ${reason(e)}`);
    }
  }

  /**
   * What the window and an agent's `context` read of a review. A settled review is frozen, so git is not asked about
   * it: no thread's phase moves, approvals read as they were given, and freshness is unknown.
   */
  #liveUnlessSettled(review: ReviewSummary, project: ProjectRow, fresh = false): Promise<Live> {
    return review.settledAt === null ? this.#liveOf(review, project, fresh) : Promise.resolve(NO_GIT(SETTLED));
  }

  /** A worktree thread's branch against the tip, or null when it has none to show. */
  async #work(repo: string, live: Live, row: ThreadRow): Promise<BranchWork | null> {
    if (row.mode !== "worktree" || row.branch === null || live.git.kind !== "ok" || row.threadId === null) return null;
    const branch = row.branch;
    const sha = live.heads.get(branch);
    if (sha === undefined) return { branch, state: "missing", ahead: 0, files: [] };
    try {
      const ahead = await this.#git.ahead(repo, live.git.tipSha, sha);
      if (ahead === 0) return { branch, state: row.startSha !== null && sha !== row.startSha ? "merged" : "empty", ahead: 0, files: [] };
      const from = await this.#git.mergeBase(repo, live.git.tipSha, sha);
      return { branch, state: "ahead", ahead, files: from === null ? [] : await this.#git.changes(repo, from, sha) };
    } catch {
      return null;
    }
  }

  /**
   * Every thread of a review as it reads now, newest first. Every reader takes a thread's phase from here, so none
   * decides from the stored state alone whether a thread is open, and nothing git says is written down. A reader that
   * needs the phases alone passes `phasesOnly`. Git is then asked about the rows stored as started and no others, since
   * it can change no other row's phase, and every other row has no `work`.
   */
  async #threads(id: ReviewId, repo: string, live: Live, phasesOnly = false): Promise<ThreadNow[]> {
    return Promise.all(
      this.#store.threads(id).map(async (row): Promise<ThreadNow> => {
        const work = phasesOnly && row.state !== "started" ? null : await this.#work(repo, live, row);
        return { row, work, phase: threadPhase(row.state, row.error, work) };
      }),
    );
  }

  // ---- loading ----

  #found(id: ReviewId): { readonly review: ReviewSummary; readonly project: ProjectRow } | null {
    const review = this.#store.review(id);
    const project = review === null ? null : this.#store.project(review.projectId);
    return review === null || project === null ? null : { review, project };
  }
  #missing(id: ReviewId) {
    return fail("not_found", `there is no review ${id}`);
  }

  #content(review: ReviewId, row: ItemRow): ItemContent<StoredImage> {
    const key = `${review}\0${row.id}\0${row.revision}`;
    const hit = this.#contents.get(key);
    if (hit !== undefined) return hit;
    const content = this.#store.content(review, row.id, row.revision);
    if (content === null) throw new Error(`item ${row.id} of ${review} has no revision ${row.revision}`);
    this.#contents.set(key, content);
    return content;
  }
  /** An item's words as the review has them now, or null for an item it doesn't have. */
  #itemContent(review: ReviewId, item: ItemId): ItemContent<StoredImage> | null {
    const row = this.#store.item(review, item);
    return row === null ? null : this.#content(review, row);
  }

  /** Every item in the review's own order: by chapter, then as the agent ordered them. */
  #items(review: ReviewId): Loaded[] {
    return this.#store
      .items(review)
      .map((row) => ({ row, content: this.#content(review, row) }))
      .sort((a, b) => a.content.chapter - b.content.chapter || a.row.position - b.row.position);
  }

  /**
   * The threads whose code an item's words may describe, by number. That is the thread that wrote them. A tighten thread
   * reads no code, so words it rewrote with the fingerprint kept still describe what the writer before it read, back to
   * the first writer that was no tighten thread. A tighten thread that changed the item's files stamped the words
   * afresh, and the writers before it no longer count.
   */
  #describers(row: ItemRow, threads: readonly ThreadRow[]): ReadonlySet<ThreadN> {
    const writers = new Set<ThreadN>();
    const tightens = (n: ThreadN | null): boolean => n !== null && threads.some((t) => t.n === n && t.purpose === "tighten");
    if (row.threadN !== null) writers.add(row.threadN);
    const review = threads[0]?.review;
    if (review === undefined || !tightens(row.threadN)) return writers;
    for (const earlier of this.#store.revisions(review, row.id)) {
      if (earlier.n >= row.revision) continue;
      if (earlier.describedRev !== row.describedRev) break;
      if (earlier.threadN !== null) writers.add(earlier.threadN);
      if (!tightens(earlier.threadN)) break;
    }
    return writers;
  }

  /**
   * The fingerprints of an item's files on the branches its words may describe: that of the thread that wrote them, and
   * those of the item's own threads, which can say the words hold by committing the item unchanged. Each is a worktree
   * thread stored as started whose branch changed one of the files since it left the tip, which a merged branch has not.
   * A branch that only still has the code the words were written for means the tip moved on, not that work is waiting.
   * Read only when the words aren't current.
   */
  async #branchRevs(repo: string, live: Live, threads: readonly ThreadRow[], row: ItemRow, files: readonly string[]): Promise<string[]> {
    if (live.git.kind !== "ok") return [];
    const tip = live.git.tipSha;
    const revs: string[] = [];
    const describers = this.#describers(row, threads);
    for (const t of threads) {
      if (t.state !== "started" || t.mode !== "worktree" || t.branch === null || (!describers.has(t.n) && t.item !== row.id)) continue;
      const sha = live.heads.get(t.branch);
      if (sha === undefined) continue;
      try {
        const from = await this.#git.mergeBase(repo, tip, sha);
        if (from === null) continue;
        const rev = fingerprint(files, await this.#git.blobs(repo, sha));
        if (rev !== fingerprint(files, await this.#git.blobs(repo, from))) revs.push(rev);
      } catch {
        continue;
      }
    }
    return revs;
  }

  /**
   * An item's freshness, given the fingerprint of its files at the tip. It reads the threads' stored rows and no thread's
   * phase, so a reader that wants freshness alone asks git nothing about how a thread's branch reads.
   */
  async #freshness(repo: string, live: Live, threads: readonly ThreadRow[], { row, content }: Loaded, tipRev: string | null): Promise<Freshness> {
    const freshness = freshnessOf(row.describedRev, tipRev, []);
    return freshness === "behind" ? freshnessOf(row.describedRev, tipRev, await this.#branchRevs(repo, live, threads, row, content.files)) : freshness;
  }

  /**
   * `commented` holds the items with a chain the user hasn't approved. `dives` is each item's dive mark, which a reader
   * that shows none leaves out. A dive changes no item's status.
   */
  async #listings(id: ReviewId, repo: string, live: Live, items: readonly Loaded[], threads: readonly ThreadNow[], commented: ReadonlySet<ItemId>, dives: ReadonlyMap<ItemId, "asking" | "trouble"> | null = null): Promise<ItemListing[]> {
    const verdicts = this.#store.verdicts(id);
    const decisions = this.#store.decisions.latest(id, "item");
    const rows = threads.map((t) => t.row);
    const listings: ItemListing[] = [];
    for (const item of items) {
      const { row, content } = item;
      const tipRev = live.tipBlobs === null ? null : fingerprint(content.files, live.tipBlobs);
      const verdict = verdicts.get(row.id);
      let approval = approvalOf(verdict ?? null, tipRev);
      const decision = decisions.get(row.id);
      if (verdict && decision?.approved && live.git.kind === "ok") {
        const valid = await this.#coverage.stillApproved(repo, live, item, decision, approval.state === "approved").catch(() => false);
        approval = { state: valid ? "approved" : "stale", at: verdict.at };
      }
      const freshness = await this.#freshness(repo, live, rows, item, tipRev);
      const expected = decisionToken(live, row, decision?.seq);
      const outdated = freshness === "behind" || freshness === "pending";
      // No extra prompt when a still-approved item has retained all of its verified lines.
      // An edit to the wording invalidates a prior acknowledgement of the writer's questions.
      const checked = approval.state === "approved" && decision?.revision === row.revision && !!decision.confirmed;
      const checkWords = !checked && (content.open.length > 0 || (outdated && (approval.state !== "approved" || !decision)));
      const reviewCheck = this.privateRuntime && live.git.kind === "ok" && expected && (approval.state === "stale" || checkWords) ? {
        token: digest([expected, "review", content.open, outdated, approval]),
        tip: live.git.tipSha,
        questions: content.open,
        outdated, changed: approval.state === "stale", files: content.files,
      } : undefined;
      if (reviewCheck && approval.state === "approved") approval = { ...approval, state: "stale" };
      const open = threads.flatMap((t) => {
        const phase = t.phase.kind;
        return t.row.item === row.id && isOpen(phase) ? [{ n: t.row.n, phase }] : [];
      });
      listings.push({
        id: row.id,
        decisionToken: expected,
        ...(reviewCheck && { reviewCheck }),
        ...(this.privateRuntime && content.route && { route: content.route }),
        ...(this.privateRuntime && content.open.length > 0 && { writerQuestions: content.open }),
        chapter: content.chapter,
        title: content.title,
        visible: content.visible,
        ruling: content.ruling,
        partly: content.partly,
        approval,
        freshness,
        threads: open,
        commented: commented.has(row.id),
        status: itemStatus(
          approval,
          open.map((t) => t.phase),
          freshness,
          commented.has(row.id),
        ),
        ...(this.privateRuntime ? { readingLength: JSON.stringify({...content, files:undefined}).length } : {}),
        files: content.files.length,
        updatedAt: row.createdAt,
        dive: dives?.get(row.id) ?? null,
      });
    }
    return listings;
  }

  #threadViews(review: ReviewSummary, threads: readonly ThreadNow[]): ThreadView[] {
    return threads.map(({ row, work, phase }) => ({
      n: row.n,
      scope: scopeOf(row),
      ...(this.#bridge.activity ? { hasActivity: row.threadId !== null } : {}),
      thread: row.threadId,
      title: row.title,
      link: row.link,
      mode: row.mode,
      branch: row.mode === "worktree" ? row.branch : review.tip,
      settles: row.settles,
      phase,
      work,
    }));
  }

  // ---- what the window reads ----

  get privateRuntime(): boolean {
    return this.#bridge.runtimeKind === "private";
  }

  session(id: ReviewId, key: string) { return this.#sessions.activity(id, key); }

  async control(id: ReviewId, key: string | ThreadN, action: SessionControl) {
    if (typeof key === "number") {
      const thread = this.#store.thread(id, key)?.threadId;
      if (!thread) return fail("not_found", "This session does not belong to this review.");
      key = this.#sessions.key(id, thread);
    }
    return this.#sessions.control(id, key, action);
  }

  journal(id: ReviewId, before?: number) {
    if (!this.#store.review(id)) return this.#missing(id);
    const journal = this.#store.coordination;
    const rows = journal.journal({ review: id, newest: true, before, limit: 101 });
    const events = rows.slice(0, 100);
    return ok({
      events,
      ...(rows.length > events.length && { older: events.at(-1)!.seq }),
      // Effects are shared across requests and events. Only send them with the initial page.
      effects: before === undefined ? journal.effects({ review: id }) : [],
    });
  }

  async activity(id: ReviewId, n: ThreadN): Promise<Result<SessionActivity>> {
    // Look up the id on this review. A request cannot supply an arbitrary provider session.
    const row = this.#store.thread(id, n);
    if (!row?.threadId) return fail("not_found", "This review has no running or recorded session for that thread.");
    if (this.privateRuntime) return this.#sessions.activity(id, this.#sessions.key(id, row.threadId));
    if (!this.#bridge.activity) return fail("unavailable", "This session belongs to the external T3 app.");
    return this.#bridge.activity(row.threadId);
  }


  async home(archive?: V1Archive): Promise<Result<HomeReviews>> {
    const list = await this.list({ includeCheckout: true });
    if (!list.ok) return list;
    if (!archive) return ok({ reviews: list.data });
    const decisions = this.#store.v1Resolutions();
    const reviews = archive.reviews.flatMap(review => {
      const decision = decisions.get(review.id);
      if (decision?.replacement) return [];
      return [decision ? { ...review, settledAt: decision.settledAt } : review];
    });
    return ok({ reviews: list.data, legacy: { ...archive, reviews } });
  }

  settleV1(source: ReviewId): Result<null> {
    this.#store.resolveV1(source, this.#at(), null);
    this.#emit({ kind: "reviews" });
    return ok(null);
  }

  async list({ includeCheckout = false }: { includeCheckout?: boolean } = {}): Promise<Result<ReviewListing[]>> {
    const listings: ReviewListing[] = [];
    for (const review of this.#store.reviews()) {
      const listing = await this.#listing(review, includeCheckout);
      if (listing !== null) listings.push(listing);
    }
    return ok(listings.sort((a, b) => (a.activeAt < b.activeAt ? 1 : a.activeAt > b.activeAt ? -1 : 0)));
  }

  async #listing(review: ReviewSummary, includeCheckout: boolean): Promise<ReviewListing | null> {
    const project = this.#store.project(review.projectId);
    if (project === null) return null;
    const live = await this.#liveUnlessSettled(review, project);
    const items = this.#items(review.id);
    const threads = await this.#threads(review.id, project.repoPath, live, true);
    const listings = await this.#listings(review.id, project.repoPath, live, items, threads, commentedItems(this.#store.itemChainStands(review.id)));
    const moments = [review.createdAt, this.#store.latestRevisionAt(review.id), ...threads.map((t) => t.row.activeAt), ...[...this.#store.verdicts(review.id).values()].map((v) => v.at)];
    const counts = tally(listings);
    const sessions = this.privateRuntime ? this.#sessions.list(review.id) : null;
    const busy = sessions?.filter(sessionBusy);
    return {
      ...review,
      ...(busy && { activity: { active: busy.length, waiting: busy.filter((s) => s.pending || s.status === "unreachable").length } }),
      projectName: project.name,
      ...(includeCheckout && this.privateRuntime && {
        checkoutPath: this.#store.local<{ checkout?: string }>(review.id, "settings", "plan")?.checkout ?? project.repoPath,
      }),
      tally: counts,
      threads: { open: threads.filter(underWay).length, failed: threads.filter((t) => t.phase.kind === "start_failed").length },
      generating: items.length === 0 && (sessions?.some((s) => s.role === "writer")
        ? !!busy?.some((s) => s.role === "writer") : threads.some((t) => underWay(t) && t.row.purpose === "generate")),
      merged: mergedIntoBase(review.settledAt !== null, live.git, counts),
      activeAt: moments.reduce<string>((latest, at) => (at !== null && at > latest ? at : latest), review.createdAt),
    };
  }

  #origin<T extends { n: ChainN }>(id: ReviewId, row: T): T {
    const origin = this.privateRuntime ? this.#chains.origin(id, row.n) : null;
    return origin ? { ...row, origin } : row;
  }

  view(id: ReviewId): Promise<Result<ReviewView>> {
    return this.#consistent(id, () => this.#view(id));
  }

  async #view(id: ReviewId): Promise<Result<ReviewView>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const { review, project } = found;
    if (review.settledAt === null) this.#watched.set(id, Date.now());
    const live = await this.#liveUnlessSettled(review, project);
    const items = this.#items(id);
    const threads = await this.#threads(id, project.repoPath, live);
    const chains = this.#store.reviewChains(id);
    const listings = await this.#listings(id, project.repoPath, live, items, threads, commentedItems(chains.flatMap(standOf)), this.#dives.marks(review));

    const covers = new Map<string, ItemId[]>();
    for (const { row, content } of items) for (const path of content.files) (covers.get(path) ?? covers.set(path, []).get(path)!).push(row.id);
    const chapterOf = new Map(items.map(({ row, content }) => [row.id, content.chapter]));
    const coverage = await this.#coverage.files(project.repoPath, id, live, items, this.#store.workspace(id));
    const files: FileView[] = live.files.map((change) => ({
      ...change,
      fingerprint: fileIdentity(change, live),
      coverage: coverage.get(change.path),
      items: [...new Set([...(covers.get(change.path) ?? []), ...(change.from === null ? [] : (covers.get(change.from) ?? []))])],
    }));
    const chapters: ChapterView[] = this.#store.chapters(id).map((c) => ({
      ...c,
      ready: items.some((i) => i.content.chapter === c.n),
      files: files.filter((f) => f.items.some((item) => chapterOf.get(item) === c.n)).length,
    }));
    const toSync = syncOf(items, listings, live);
    const titles = titlesOf(items);
    const statuses = this.#rounds.statuses(review, chains);
    const agent = this.#agent(id);
    const runState = review.settledAt === null && this.#verification.hasRuns(id)
      ? await this.#verification.view(this.#target(review, live, project)).catch(() => null) : null;
    const { impacts, notes: impactNotes } = await scanImpacts(this.#store, this.#git, project.repoPath, id, live, listings);
    const sessions = this.privateRuntime ? this.#sessions.list(id) : [];
    const coordination = withCurrentWriters(this.#rounds.coordination(id), sessions);
    const attention: Array<NonNullable<ReviewView["attention"]>[number]> = [];
    if (this.privateRuntime) for (const chain of chains) {
      if (!chain.facts.entries.some(e => e.kind === "ask")) continue;
      const clarification = this.#asks.clarification(chain);
      if (!clarification) continue;
      const reply = chain.facts.entries.find(e => e.seq === clarification.reply);
      const text = reply?.text.trim().replace(/\s+/g, " ") ?? "";
      attention.push({
        id: "clarify/" + chain.n + "/" + clarification.reply, kind: "question", chain: chain.n,
        title: "A clarification needs your reply",
        detail: text.length > 180 ? text.slice(0, 179) + "…" : text,
        ...(chain.anchor.kind !== "review" && !chain.goneAt ? { item: chain.anchor.item } : {}),
        at: reply?.at ?? chain.createdAt,
      });
    }
    const setup = this.privateRuntime && !review.settledAt
      ? agentSetup(this.#store, id, live.git, agent.ok ? agent.data : null, sessions, coordination) : undefined;
    const heldSessions = coordination?.leases.filter(l => l.session === id && l.state === "unknown") ?? [];
    if (setup?.retry && !(setup.retry.blocked && heldSessions.length)) attention.push({
      target: { kind: "agent" },
      id: "writer/" + setup.retry.thread + "/" + setup.token, kind: "request", title: "The review writer needs you",
      detail: setup.retry.blocked ?? setup.retry.reason, at: this.#store.thread(id, setup.retry.thread)?.activeAt ?? review.createdAt,
    });
    const unknown = heldSessions.length ? this.#store.coordination.sessions().filter(s => s.review === id && s.state === "unknown") : [];
    const releaseKeys = new Set<string>();
    for (const held of heldSessions) {
      const thread = unknown.find(s => s.id === held.holder.id)?.thread;
      const session = thread ? sessions.find(s => s.key === this.#sessions.key(id, thread)) : undefined;
      if (session) releaseKeys.add(session.key);
      attention.push({
        id: "release/" + held.holder.id, kind: "request", title: "Check this session",
        target: { kind: "release", operation: held.holder.id, sessionKey: session?.key },
        detail: session?.error ? session.title + " · " + session.error
          : "A writer may still have access to this checkout. Check that it stopped, then release it in Activity.",
        at: held.since,
      });
    }
    for (const s of sessions) {
      // A terminal failure is recorded in Activity. Any work still owed has its own assignment
      // or unanswered conversation. Historical failures must not permanently block a resolved review.
      if (!s.pending && !(s.status === "unreachable" && s.agent?.access !== "read-only" && !releaseKeys.has(s.key))) continue;
      attention.push({
        id: "session/" + s.key + "/" + s.at, kind: "request", title: s.pending ? "Session needs a response" : "Check this session",
        target: { kind: "session", key: s.key },
        detail: s.title + (s.error ? " · " + s.error : ""), at: s.at,
      });
    }
    for (const a of coordination?.assignments ?? []) {
      if (!["held", "unknown", "unsent", "attention"].includes(a.state) && coordination?.writers[a.id] !== "blocked") continue;
      const thread = a.attempts.at(-1)?.thread;
      if (thread != null && sessions.some(s => s.thread === thread && s.pending)) continue;
      attention.push({
        id: `assignment/${a.id}/${a.state}/${a.attempts.length}`, kind: "assignment",
        target: { kind: "assignment", id: a.id },
        title: a.hold?.kind === "conflict" ? "Conflicting requests" : "An assignment needs you",
        detail: a.hold?.message ?? a.problem ?? "Open Activity to review the request.",
        at: a.hold?.createdAt ?? a.endedAt ?? a.attempts.at(-1)?.startedAt ?? a.createdAt,
      });
    }
    for (const t of runState?.tests ?? []) {
      if (!t.offered || !t.run || t.run.outcome === "running" || (!t.stale.length && t.run.outcome === "passed")) continue;
      attention.push({
        id: "test/" + t.run.id + "/" + t.stale.join("-"), kind: "test",
        title: t.stale.length ? "Tests need another run" : "Tests didn’t pass",
        detail: t.plan, at: t.run.finishedAt ?? t.run.startedAt,
      });
    }
    if (runState?.service?.state.kind === "failed") {
      const s = runState.service;
      attention.push({ id: "service/" + s.run, kind: "test", title: "Application stopped", detail: runState.service.state.reason, at: runState.service.state.at });
    }
    for (const f of files) if (f.coverage?.changed) {
      attention.push({
        id: `file/${f.path}/${f.fingerprint}`, kind: "changed", title: "Changed since approval",
        detail: f.path, item: f.items.find((id) => listings.some((i) => i.id === id && i.approval.state === "stale")),
        at: f.coverage.reviewedAt ?? review.createdAt,
      });
    }
    // The overview's chains list the items their commits touched, which git is asked for only when the review has one.
    const whole = chains.some((chain) => chain.anchor.kind === "review") ? (await this.#touched(id, project.repoPath, live, items, chains)).touched : new Map<ChainN, readonly ItemId[]>();
    const orchestrator = this.privateRuntime ? this.#orchestrator(id) : null;
    const planning = this.privateRuntime && this.#store.openRequests(id) ? this.#planningState(id) : null;
    const view: ReviewView = {
      review,
      project: { id: project.id, name: project.name, repoPath: project.repoPath },
      ...(this.privateRuntime ? {
        ...(orchestrator?.ok && { orchestrator: orchestrator.data }),
        ...(planning && { batchPlanning: planning }),
        privateRuntime: true, sessions, agentSetup: setup, batchToken: pendingToken(id, live, chains), ...(agent.ok ? { agent: agent.data } : {}), learning: this.#learn.list(review, live), chats: this.#learn.chats(review),
      } : {}),
      ...(this.#adapt ? { adaptation: { stand: this.#adapt.stand(id), suggestions: this.#adapt.suggestions(id).filter(s => this.#prefs().settings.insights?.some(entry => entry.at === s.insight)) } } : {}),
      ownership: this.#store.local<"mine" | "peer">(id, "settings", "ownership") ?? "mine",
      ...(runState?.service ? { service: runState.service } : {}),
      ...(runState?.tests.length ? { tests: runState.tests } : {}),
      ...(impacts.length ? { impacts } : {}),
      ...(impactNotes.length ? { impactNotes } : {}),
      ...(coordination ? { coordination } : {}),
      ...(attention.length ? { attention } : {}),
      git: live.git,
      chapters,
      items: listings,
      path: readingPath(
        this.#store.path(id),
        listings.map((i) => i.id),
      ),
      needsTightening: items.filter(({ row, content }) => voiceIssues(content, `items/${row.id}/item.json`).length > 0).length,
      pr: this.#store.pr(id),
      guide: this.#store.local<ReviewGuide>(id, "settings", "guide") ?? undefined,
      files,
      threads: this.#threadViews(review, threads),
      tally: tally(listings),
      tipCheckout: live.tipCheckout,
      rounds: this.#rounds.view(review, chains, statuses, titles, (chain) => this.#asks.status(review, chain)),
      chains: this.#chains.views(
        chains,
        null,
        statuses,
        (chain) => this.#asks.view(review, chain),
        (chain) => (whole.get(chain) ?? []).map((item) => ({ id: item, title: titles.get(item) ?? item })),
      ).map((c) => this.#origin(id, c)),
      itemChains: this.#chains.listed(chains, statuses, (chain) => this.#asks.view(review, chain), contentsOf(items)).map((c) => this.#origin(id, c)),
      sync: { behind: toSync.behind.length, uncovered: toSync.uncovered.length, round: this.#rounds.chore(review, "sync") },
      tighten: this.#rounds.chore(review, "tighten"),
    };
    // Reuse the snapshot already read for the overview. Only the dedicated
    // Finish path rechecks Git and issues a token or returns private text.
    if (this.privateRuntime && runState && live.git.kind === "ok") {
      const saved = this.#store.local<SavedDecision>(id, "settings", "completed");
      if (saved?.token && saved.token === this.#decisionState(view, runState, live.git).token)
        return ok({ ...view, completedAt: saved.at });
    }
    return ok(view);
  }

  item(id: ReviewId, itemId: ItemId): Promise<Result<ItemView>> {
    return this.#consistent(id, () => this.#item(id, itemId));
  }

  /**
   * Suggests wording for a few unread items after the reviewer saved a writing preference. Only a preference already
   * stored in settings is used, found by when it was saved; the window can't send words of its own.
   */
  async adaptWriting(id: ReviewId, at: number, open: ItemId | null): Promise<Result<AdaptStand>> {
    if (this.#adapt === null) return fail("unavailable", "Suggested wording needs the private runtime.");
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    if (found.review.settledAt !== null) return fail("invalid_action", "This review is settled.");
    const insight = (this.#prefs().settings.insights ?? []).findLast((one) => one.at === at && one.scope === "writing");
    if (insight === undefined) return fail("not_found", "No saved writing preference matches.");
    return ok(await this.#adapt.request({ review: id, insight, open }));
  }

  /** The window opened an item: it is never reworded in this session. Held in memory for that guard only. */
  adaptSeen(id: ReviewId, item: ItemId): void {
    this.#adapt?.seen(id, item);
  }

  adaptDismiss(id: ReviewId, item: ItemId): Result<null> {
    if (this.#found(id) === null) return this.#missing(id);
    this.#adapt?.dismiss(id, item);
    return ok(null);
  }

  /**
   * What adaptation may know of each item. Anything of the reviewer's on an item counts as an anchor: a chain, a thread,
   * a dive, a private note or a Learn document. An item without a listing is treated as taken.
   */
  async #adaptFacts(id: ReviewId): Promise<ItemFacts[] | null> {
    const found = this.#found(id);
    if (found === null || found.review.settledAt !== null) return null;
    const { review, project } = found;
    const live = await this.#liveOf(review, project, true);
    const items = this.#items(id);
    const threads = await this.#threads(id, project.repoPath, live);
    const chains = this.#store.reviewChains(id);
    const listings = new Map((await this.#listings(id, project.repoPath, live, items, threads, commentedItems(chains.flatMap(standOf)), this.#dives.marks(review))).map((one) => [one.id, one]));
    const marks = this.#store.workspace(id);
    const read = new Set(marks.flatMap((m) => (m.kind === "read" && m.value ? [m.item] : [])));
    const anchored = new Set<ItemId>([
      ...marks.flatMap((m) => (m.kind === "note" && (m.value.trim() !== "" || (m.notes?.length ?? 0) > 0) ? [m.item] : [])),
      ...chains.flatMap((chain) => (chain.anchor.kind === "review" ? [] : [chain.anchor.item])),
      ...this.#learn.list(review, null).flatMap((doc) => (doc.source.about.kind === "review" ? [] : [doc.source.about.item])),
    ]);
    return items.map(({ row, content }) => {
      const listing = listings.get(row.id);
      return {
        id: row.id, revision: row.revision, summary: content.summary, ...(content.story ? { story: content.story } : {}),
        read: read.has(row.id),
        approved: listing === undefined || listing.approval.state !== "none",
        anchored: listing === undefined || anchored.has(row.id) || listing.commented || listing.threads.length > 0 || listing.dive !== null,
        current: listing?.freshness === "current",
      };
    });
  }

  async #item(id: ReviewId, itemId: ItemId): Promise<Result<ItemView>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const { review, project } = found;
    const row = this.#store.item(id, itemId);
    if (row === null) return fail("not_found", `review ${id} has no item ${itemId}`);
    if (review.settledAt === null) this.#watched.set(id, Date.now());
    const live = await this.#liveUnlessSettled(review, project);
    const content = this.#content(id, row);
    const all = await this.#threads(id, project.repoPath, live);
    const chains = this.#store.reviewChains(id);
    const [listing] = await this.#listings(id, project.repoPath, live, [{ row, content }], all, commentedItems(chains.flatMap(standOf)), this.#dives.marks(review));
    if (listing === undefined) return fail("internal", "the item could not be read");
    const threads = this.#threadViews(
      review,
      all.filter((t) => t.row.item === itemId),
    );
    const byPath = new Map<string, FileChange>();
    for (const change of live.files) {
      byPath.set(change.path, change);
      if (change.from !== null && !byPath.has(change.from)) byPath.set(change.from, change);
    }
    const items = this.#items(id);
    const titles = titlesOf(items);
    const titled = (item: ItemId) => ({ id: item, title: titles.get(item) ?? item });
    const { owners, touched } = await this.#touched(id, project.repoPath, live, items, chains);
    const changedFor: ChangedFor[] = [...touched].flatMap(([chain, hit]) => {
      const own = owners.get(chain) ?? null;
      return hit.includes(itemId) ? [{ chain, item: own === null ? null : titled(own) }] : [];
    });
    const history: ItemRevision[] = this.#store.revisions(id, itemId).map((r) => ({ n: r.n, at: r.at, thread: r.threadN, note: r.note }));
    const revision = history.find((r) => r.n === row.revision) ?? { n: row.revision, at: row.createdAt, thread: row.threadN, note: row.note };
    return ok({
      id: itemId,
      ...(listing.approval.state === "stale" && {
        sinceApproval: await changesSinceApproval(this.#git, project.repoPath, live, this.#store.decisions.item(id, itemId), content.files),
      }),
      ...(content.whyCommit ? { reasonSource: await this.#git.reasonSource(project.repoPath, live.git, content.whyCommit) } : {}),
      ...(live.git.kind === "ok" && live.tipBlobs ? {
        locations: await locateEvidence(content, live.git.tipSha, live.tipBlobs,
          (blob, path) => this.#coverage.citedSource(project.repoPath, live, path, blob),
          // The external bridge can display changed paths only.
          this.privateRuntime ? undefined : new Set(live.files.filter(f => !f.binary).map(f => f.path))),
      } : {}),
      decisionToken: listing.decisionToken,
      content,
      revision,
      history: history.filter((r) => r.n !== row.revision),
      approval: listing.approval,
      freshness: listing.freshness,
      status: listing.status,
      files: content.files.map((path) => ({ path, change: byPath.get(path) ?? null })),
      threads: [...threads.filter((t) => isOpen(t.phase.kind)), ...threads.filter((t) => !isOpen(t.phase.kind))],
      dives: this.#dives.views(review, itemId, live),
      lastDive: this.#store.lastDiveN(id),
      chains: this.#chains.views(
        chains,
        itemId,
        this.#rounds.statuses(review, chains),
        (chain) => this.#asks.view(review, chain),
        (chain) => (touched.get(chain) ?? []).map(titled),
      ).map((c) => this.#origin(id, c)),
      changedFor,
    });
  }

  /**
   * The items each chain's commits touched, with the item each chain is about, from the commits on the tip that the
   * base lacks. Git reads those once for each pair of commits, however many items and chains are read against them.
   * Nothing is touched while git isn't read, as on a settled review, or while the review has no chain, and git is then
   * not asked. A chain whose item was removed touches nothing. `chains` is every chain of the review.
   */
  async #touched(id: ReviewId, repo: string, live: Live, items: readonly Loaded[], chains: readonly ChainRow[]) {
    const owners = new Map(chains.flatMap((c) => (c.goneAt === null ? [[c.n, c.anchor.kind === "review" ? null : c.anchor.item] as const] : [])));
    if (live.git.kind !== "ok" || owners.size === 0) return { owners, touched: new Map<ChainN, readonly ItemId[]>() };
    const commits = await this.#git.trailedCommits(repo, live.git.baseSha, live.git.tipSha);
    return { owners, touched: touchedItems(commits, id, owners, new Map(items.map(({ row, content }) => [row.id, content.files]))) };
  }

  /**
   * The item's files in the checkout that has the tip out, so an editor shows the tip's code. A file renamed since the
   * item was written goes by its new path, and a file the tip deleted, or one outside the checkout, is left out.
   */
  async editorFiles(id: ReviewId, itemId: ItemId): Promise<Result<EditorFiles>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const { review, project } = found;
    if (review.settledAt !== null) return fail("invalid_action", "This review is settled, so its files aren't opened. Bring it back first.");
    const row = this.#store.item(id, itemId);
    if (row === null) return fail("not_found", `review ${id} has no item ${itemId}`);
    const live = await this.#liveOf(review, project);
    const folder = live.tipCheckout;
    if (folder === null) return fail("invalid_action", `No checkout has ${review.tip} out, so the tip's files aren't on disk to open.`);
    const renamed = new Map(live.files.flatMap((f) => (f.from === null ? [] : [[f.from, f.path] as const])));
    const root = resolve(folder);
    const files = [...new Set(this.#content(id, row).files.map((path) => resolve(root, renamed.get(path) ?? path)))].filter(
      (file) => file.startsWith(root + sep) && existsSync(file),
    );
    if (files.length === 0) return fail("not_found", `None of the item's files are in ${folder}.`);
    return ok({ folder, files });
  }

  /** Only the revision actually shown, including unchanged files followed from it. */
  imports(id: ReviewId, path: string, revision: string): Promise<Result<ImportIndex>> {
    return this.#consistent<ImportIndex>(id, async () => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (!this.privateRuntime || review.settledAt !== null) return fail("invalid_action", "Open an active private review to follow imports.");
      const { git } = await this.#liveOf(review, project, true);
      if (git.kind !== "ok") return fail("git_unavailable", git.reason);
      if (git.tipSha !== revision) return fail("invalid_action", "This file is from an earlier revision. Refresh the review before following imports.");
      try {
        const index = await importIndex(this.#git, project.repoPath, git.tipSha, path);
        return index ? ok(index) : fail("invalid_action", "No readable JavaScript or TypeScript source at this revision.");
      } catch {
        return fail("git_unavailable", "Couldn’t read the imported files from Git. Try again after checking the repository.");
      }
    });
  }

  diff(id: ReviewId, path: string, threadN: ThreadN | null, full = false, fresh = false): Promise<Result<FileDiff>> {
    return this.#consistent(id, () => this.#diff(id, path, threadN, full, fresh));
  }

  async #diff(id: ReviewId, path: string, threadN: ThreadN | null, full: boolean, fresh: boolean): Promise<Result<FileDiff>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const { review, project } = found;
    if (review.settledAt !== null) return fail("invalid_action", "This review is settled, so its diffs are not read. Bring it back first.");
    const live = await this.#liveOf(review, project, fresh);
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    const repo = project.repoPath;
    try {
      if (threadN === null) {
        const change = live.files.find((f) => f.path === path || f.from === path);
        if (change === undefined) {
          // A pattern explained in the review may come from a file the change only uses.
          // Never resolve window input against the filesystem or pass it as a Git revision.
          const blob = full && this.privateRuntime ? live.tipBlobs?.get(path) : undefined;
          if (blob) {
            const text = await this.#git.text(repo, blob);
            if (text === null) return fail("invalid_action", "This reference is binary, unreadable or larger than 1 MB.");
            return ok({ path, from: review.base, to: review.tip, text: null, plain: { text, revision: live.git.tipSha } });
          }
          return fail("not_found", `the review's diff doesn't change ${path}`);
        }
        const text = change.binary ? null : await this.#git.diff(repo, live.git.mergeBase, live.git.tipSha, change.path, change.from, full);
        const proof = await this.#coverage.proof(repo, live, change);
        const items = this.#items(id).filter(({ content }) => content.files.some((path) => path === change.path || path === change.from));
        const listings = await this.#listings(id, repo, live, items, [], new Set());
        const previous = this.#store.decisions.latest(id, "file").get(change.path);
        const changed = previous && previous.value.length > 0 && previous.fingerprint !== proof.version;
        const objects = text === null || change.oldMode === "160000" || change.newMode === "160000"
          ? await Promise.all([
            this.#git.fileObject(repo, live.git.mergeBase, change.from ?? change.path),
            this.#git.fileObject(repo, live.git.tipSha, change.path),
          ])
          : null;
        return ok({
          path: change.path, text, from: review.base, to: review.tip, revision: live.git.tipSha, fingerprint: proof.version,
          ...(objects && { objects: { before: objects[0], after: objects[1] } }),
          metadata: metadataFor(change),
          annotations: this.#coverage.annotations(proof, live, items, new Map(listings.map((l) => [l.id, l.approval])), new Map(listings.map(l => [l.id, l.decisionToken]))),
          ...(changed ? { changedSinceApproval: true } : {}),
        });
      }
      const row = this.#store.thread(id, threadN);
      if (row === null) return fail("not_found", `review ${id} has no thread ${threadN}`);
      const work = await this.#work(repo, live, row);
      const sha = row.branch === null ? undefined : live.heads.get(row.branch);
      const change = work?.files.find((f) => f.path === path || f.from === path);
      if (work === null || sha === undefined || change === undefined) return fail("not_found", `thread ${threadN}'s branch doesn't change ${path}`);
      const from = await this.#git.mergeBase(repo, live.git.tipSha, sha);
      if (from === null) return fail("git_unavailable", `${work.branch} and ${review.tip} share no history`);
      const text = change.binary ? null : await this.#git.diff(repo, from, sha, change.path, change.from, full);
      return ok({ path: change.path, text, from: review.tip, to: work.branch });
    } catch (e) {
      return fail("git_unavailable", reason(e));
    }
  }

  projects(): Result<Project[]> {
    return ok(this.#store.projects().map(({ id, name, repoPath: path }) => ({ id, name, path, environment: this.#store.environment(id) })));
  }

  async saveProject({ id, path, environment }: ProjectInput): Promise<Result<Project>> {
    const repo = existsSync(path) ? await this.#git.repoOf(path) : null;
    if (!repo) return fail("not_found", "Choose a folder inside a Git repository.");
    const key = projectIdOf(repo.gitDir);
    if (id && key !== id) return fail("invalid_action", "The repository at this path has changed. Reopen Projects.");
    if (!id && this.#store.project(key)) return fail("invalid_action", "This repository is already in Projects. Select it to edit its setup.");
    this.#store.upsertProject({ id: key, name: repo.name, repoGit: repo.gitDir, repoPath: repo.root }, this.#at());
    this.#store.setPref("environment:" + key, environment);
    for (const review of this.#store.reviews()) if (review.projectId === key) this.#changed(review.id);
    return ok({ id: key, name: repo.name, path: repo.root, environment });
  }

  /** The model a suggested setup would come from, or why there can be none. The text model if one is set, else the app's default. */
  async setupModel(): Promise<Result<SetupModel>> {
    if (!this.privateRuntime || !this.#bridge.answer) return fail("unavailable", "Suggestions need the private runtime.");
    const settings = this.#prefs().settings;
    const saved = settings.textProvider;
    let chosen: SetupModel;
    if (saved && typeof saved !== "string") chosen = { ...saved, effort: saved.effort ?? "low" };
    else if (saved && saved !== "review") chosen = this.#providerModel(settings, saved);
    else {
      const standard = this.agentDefaults();
      if (!standard.ok) return standard;
      chosen = standard.data;
    }
    const { provider, model } = chosen;
    const catalog = await this.#bridge.models?.().catch(() => null);
    const levels = findModel(catalog?.providers.find((p) => p.provider === provider), model)?.efforts;
    return ok({ provider, model, effort: lightEffort(levels, chosen.effort) });
  }

  /** Asks a model, read-only in the repository's checkout, how the project starts. Nothing is saved and nothing runs. */
  async suggestSetup(path: string): Promise<Result<SetupRun>> {
    const agent = await this.setupModel();
    if (!agent.ok) return agent;
    const repo = existsSync(path) ? await this.#git.repoOf(path) : null;
    if (!repo) return fail("not_found", "Choose a folder inside a Git repository.");
    // A bare repository has no files of its own, so one of its worktrees is read.
    const folder = await checkoutOf(path).catch(async () => {
      for (const tree of await this.#git.worktrees(repo.root)) {
        const found = await checkoutOf(tree.path).catch(() => null);
        if (found) return found;
      }
      return null;
    });
    if (!folder) return fail("not_found", "This repository has no checkout to read.");
    if (this.#closed) return fail("unavailable", "Review Assistant is closing.");
    return ok(this.#setups.start(folder, agent.data, () => readSetupFacts(folder)));
  }

  readSetup(key: string): Promise<Result<SetupRun>> {
    return this.#setups.read(key);
  }

  cancelSetup(key: string): Result<null> {
    this.#setups.cancel(key);
    return ok(null);
  }

  async repo(path: string): Promise<Result<RepoInfo>> {
    const info = existsSync(path) ? await this.#git.info(path) : null;
    return info === null ? fail("not_found", `${path} is not inside a git repository`) : ok(info);
  }

  #target(review: ReviewSummary, live: Live, project: ProjectRow): VerificationTarget {
    // A missing tip checkout cannot start a command. Its saved process may still need stopping.
    return {
      id: review.id,
      folder: live.tipCheckout ?? live.pinnedCheckout?.path ?? project.repoPath,
      branch: live.pinnedCheckout?.branch ?? review.tip,
      head: live.git.kind === "ok" ? live.git.tipSha : "",
    };
  }

  #agent(id: ReviewId) {
    const selected = this.#store.local<import("./types").AgentChoice>(id, "settings", "agent");
    return selected ? ok(selected) : this.agentDefaults();
  }

  changeAgent(id: ReviewId, change: import("./types").AgentChange): Promise<Result<null>> {
    return this.#inTurn(id, async (): Promise<Result<null>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      if (!this.privateRuntime) return fail("invalid_action", "This review uses an external provider.");
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const choice = agentOptionsShape.safeParse(change.agent);
      if (!choice.success) return fail("invalid_action", "Check the provider, model and effort.");
      if (choice.data.access === "read-only" || (choice.data.access === "write" && this.#store.local(id, "settings", "ownership") === "peer"))
        return fail("invalid_action", "Choose Ask first for the review writer.");
      const live = await this.#liveOf(review, project, true);
      const agent = this.#agent(id);
      const setup = agentSetup(this.#store, id, live.git, agent.ok ? agent.data : null, this.#sessions.list(id), this.#rounds.coordination(id));
      if (setup.blocked) return fail("invalid_action", setup.blocked);
      if (setup.token !== change.token) return fail("invalid_action", "The comparison or writer settings changed. Reopen the settings to see what changed.");
      const retry = change.retry && setup.retry ? this.#store.thread(id, setup.retry.thread) : null;
      if (change.retry && (!retry || setup.retry?.blocked)) return fail("invalid_action", setup.retry?.blocked ?? "This writer can no longer be retried.");
      if (retry && live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
      const queued = this.#store.transaction(() => {
        this.#store.setLocal(id, "settings", "agent", { access: "ask", ...choice.data });
        this.#store.setLocal(id, "settings", "agentVersion", randomBytes(16).toString("hex"));
        if (!retry || live.git.kind !== "ok") return null;
        this.#store.updateThread(id, retry.n, { state: "closed", closedAt: this.#at() });
        return this.#queueWriter(review, live.git.tipSha, retry.message ?? "", retry.mode);
      });
      if (queued !== null) this.#launch(id, queued);
      this.#changed(id);
      return ok(null);
    });
  }

  #orchestrator(id: ReviewId): Result<PlanningState["agent"]> {
    const pinned = this.#prefs().settings.orchestratorModel;
    if (pinned) return ok(textAgent(pinned));
    const writer = this.#agent(id);
    return writer.ok ? ok({ ...writer.data, access: "read-only" }) : writer;
  }

  #planningState(id: ReviewId): PlanningState | null {
    const state = this.#store.local<PlanningState>(id, "orchestration", "batch");
    if (state?.state === "planning" && !this.#planning.has(id))
      return { ...state, state: "failed", problem: "Planning was interrupted. Check the pending requests and send again." };
    return state;
  }

  // Keep requests pending while the model runs. Only re-enter the review queue
  // to commit a validated plan against the exact work the user sent.
  async #planBatch(review: ReviewSummary, project: ProjectRow, action: SendBatch): Promise<Result<null>> {
    const { id } = review;
    if (this.#planning.has(id)) return fail("invalid_action", "The review orchestrator is already planning these requests.");
    if ((action.plan?.trim().length ?? 0) > PLAN_LIMIT) return fail("invalid_action", "Shorten the plan before sending.");
    const live = await this.#liveOf(review, project, true);
    if (this.#closed) return fail("unavailable", "Review Assistant is closing.");
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    if (!live.tipCheckout) return fail("invalid_action", "Check out the reviewed branch before sending changes.");
    const chains = this.#store.reviewChains(id);
    const batchToken = pendingToken(id, live, chains);
    if (action.batchToken !== undefined && action.batchToken !== batchToken)
      return fail("invalid_action", "The pending requests changed. Review the batch before sending.");
    const refusal = action.only && sendAloneRefusal(chains, action.only);
    if (refusal) return fail("invalid_action", refusal);
    const input = this.#rounds.planningInput(id, action.only);
    if (!input?.requests.length) return fail("invalid_action", "There are no pending requests to plan.");
    if (!this.#bridge.answer && !this.#bridge.final) return fail("unavailable", "This provider cannot return a plan.");
    const writer = this.#agent(id);
    if (!writer.ok) return writer;
    const agent = this.#orchestrator(id);
    if (!agent.ok) return agent;
    const message = routingPrompt(review.title, input, action.plan);
    if (message.length > 160000) return fail("invalid_action", "Too much open work for one plan. Reduce the pending requests and try again.");
    const job: PendingPlan = { action: { ...action, batchToken }, input, agent: agent.data, writer: JSON.stringify(writer.data), started: Date.now() };
    this.#store.setLocal(id, "orchestration", "batch", { state: "planning", agent: job.agent, batch: job.action });
    this.#planning.set(id, job);
    this.#changed(id);
    this.#track(this.#startPlan(id, job, message).catch(e => this.#endPlan(id, job, reason(e))));
    return ok(null);
  }

  async #startPlan(id: ReviewId, job: PendingPlan, message: string): Promise<void> {
    const folder = await (this.#feedbackFolder ??= emptyFolder());
    if (this.#closed || this.#planning.get(id) !== job) return;
    if (this.#store.review(id)?.settledAt !== null)
      return this.#endPlan(id, job, "This review is no longer open for changes.");
    const result = await this.#sessions.start(id, {
      agent: job.agent, source: { role: "planner" }, title: "Plan change requests",
      cwd: folder.path, message, worktree: null,
    });
    if (result.kind === "failed") return this.#endPlan(id, job, result.error);
    job.thread = result.thread;
    await this.#sessions.poll();
    await this.#readPlan(id, job);
  }

  #endPlan(id: ReviewId, job: PendingPlan, problem?: string): void {
    if (this.#closed || this.#planning.get(id) !== job) return;
    this.#planning.delete(id);
    if (!this.#store.review(id)) return;
    const state: PlanningState | null = problem === undefined ? null :
      { state: "failed", agent: job.agent, batch: job.action, problem: problem.slice(0, 600) || "No plan was returned." };
    this.#store.setLocal(id, "orchestration", "batch", state);
    this.#changed(id);
  }

  async #readPlan(id: ReviewId, job: PendingPlan): Promise<void> {
    if (this.#closed || this.#planning.get(id) !== job) return;
    if (Date.now() - job.started > 300000 && !job.reading)
      return this.#endPlan(id, job, "Planning timed out. Your requests are still pending.");
    if (!job.thread || job.reading) return;
    job.reading = true;
    try {
      const result = await this.#sessions.result(id, job.thread);
      if (!result) return;
      if (result.kind === "failed") return this.#endPlan(id, job, result.error);
      const routing = parseRouting(result.text, job.input, id);
      if (!routing) return this.#endPlan(id, job, job.input.writers.length > 1
        ? "The plan needs one allowed writer per group and each request exactly once. Check the batch and retry."
        : "The plan did not account for the exact requests. Check the batch and retry.");
      await this.#inTurn(id, async () => {
        if (this.#closed || this.#planning.get(id) !== job) return;
        const found = this.#found(id);
        if (!found || found.review.settledAt || this.#store.local(id, "settings", "ownership") === "peer")
          return this.#endPlan(id, job, "This review is no longer open for changes.");
        const writer = this.#agent(id);
        if (!writer.ok || JSON.stringify(writer.data) !== job.writer)
          return this.#endPlan(id, job, "The writer changed. Check the requests and send again.");
        const sent = await this.#rounds.act(found.review, found.project, job.action, routing);
        this.#endPlan(id, job, sent.ok ? undefined : sent.error.message);
      });
    } catch (e) {
      this.#endPlan(id, job, reason(e));
    } finally {
      job.reading = false;
    }
  }

  async advice(id: ReviewId, job: Advice | { key: string }): Promise<Result<AdviceResult>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    if (!this.privateRuntime || found.review.settledAt) return fail("invalid_action", "This review is not active in the private runtime.");
    if ("key" in job) {
      const row = this.#store.local<{thread:ThreadId; model:string}>(id, "advice", job.key);
      if (!row) return fail("not_found", "No such suggestion in this review.");
      const answer = await this.#sessions.result(id, row.thread);
      if (answer?.kind === "failed") return fail("unavailable", answer.error);
      return ok({key:job.key, model:row.model, text:answer?.text.slice(0, 6000)});
    }
    const {review, project} = found;
    const live = await this.#liveOf(review, project, true);
    if (live.git.kind !== "ok") return fail("git_unavailable", "Check the current comparison before asking.");
    let context: unknown;
    let wanted: string[] = [];
    let agent = this.#textAgent(id);
    let title = "Suggest writing preferences";
    if (job.kind === "plan") {
      const v = await this.view(id);
      if (!v.ok) return v;
      if (v.data.ownership === "peer" || !v.data.rounds.open.length || job.batch !== v.data.batchToken)
        return fail("invalid_action", "The pending changes have moved. Check the batch again.");
      const requests = [...v.data.chains,...v.data.itemChains].flatMap(c => c.entries.flatMap(e => e.kind === "request" && e.round === null
        ? [{chain:c.n, anchor:c.anchor, text:e.text}] : []));
      if (JSON.stringify(requests).length > 48000) return fail("invalid_action", "Too much text for one plan. Send a smaller batch.");
      for (const r of v.data.rounds.open) if (r.item) wanted.push(...(this.#itemContent(id,r.item.id)?.files ?? []));
      context = {review: review.title, requests, files:[...new Set(wanted)].slice(0,100)};
      title = "Plan requested changes";
      const configured = this.#orchestrator(id);
      if (!configured.ok) return configured;
      agent = configured.data;
    } else if (job.kind === "feedback") {
      const item = this.#itemContent(id, job.item);
      if (!item) return fail("not_found", "This item was removed.");
      context = {title:item.title, summary:item.summary, passage:job.text};
    } else {
      const current = this.#agent(id);
      const provider = job.provider ?? (current.ok && current.data.provider === "codex" ? "claudeAgent" : "codex");
      agent = textAgent(this.#providerModel(this.#prefs().settings, provider, job.model, job.effort));
      title = "Independent second opinion";
      context = {question:job.text, file:job.file};
      if (job.file) wanted = [job.file];
    }
    let cwd: string;
    if (job.kind === "feedback") {
      // The small model only needs the selected words and their immediate context.
      const folder = await (this.#feedbackFolder ??= emptyFolder()).catch(() => null);
      if (!folder) return fail("unavailable", "Couldn’t prepare a private folder for the suggestion.");
      cwd = folder.path;
    } else {
      const snapshot = await this.#source.prepare({ repo: project.repoPath, base: live.git.mergeBase, tip: live.git.tipSha, wanted, earlier: [] });
      if (!snapshot.ok) return snapshot;
      cwd = snapshot.data.cwd;
    }
    if (this.#closed || this.#store.review(id)?.settledAt !== null) return fail("invalid_action","This review is no longer open.");
    const started = await this.#sessions.start(id, {
      agent, source: { role: "suggest" }, cwd, worktree: null, title,
      message:advicePrompt(job, context, job.kind === "plan" ? guidance(this.#prefs().settings, project.id) : ""),
    });
    if (started.kind === "failed") return fail("unavailable", started.error);
    const key = randomBytes(16).toString("hex");
    this.#store.setLocal(id, "advice", key, {thread:started.thread,model:agent.model});
    return ok({key,model:agent.model});
  }

  #providerModel(settings: AppSettings, provider: keyof typeof modelDefaultKey, model?: string, effort?: string) {
    const pinned = settings[modelDefaultKey[provider]];
    if (!model && pinned) return { provider, model: pinned.model, effort: effort ?? pinned.effort };
    return this.#bridge.providerChoice?.(provider, model, effort) ?? providerChoice(provider, undefined, model, effort);
  }

  #textAgent(id: ReviewId) {
    const settings = this.#prefs().settings;
    const choice = settings.textProvider;
    if (choice && typeof choice !== "string") return textAgent(choice);
    const writer = this.#agent(id);
    const provider = choice && choice !== "review" ? choice : writer.ok ? writer.data.provider : "codex";
    return textAgent(this.#providerModel(settings, provider));
  }

  async models(start = false): Promise<Result<import("./bridge/models").ModelCatalog>> {
    if (!this.privateRuntime || !this.#bridge.models) return fail("unavailable", "A model list is available only with the private runtime.");
    try {
      return ok(await this.#bridge.models({ start }));
    } catch {
      return fail("unavailable", "The provider list could not be read. You can still type a model ID.");
    }
  }

  agentDefaults(): Result<import("./types").AgentChoice> {
    const settings = this.#prefs().settings;
    const selected = settings.defaultProvider;
    if (selected && selected !== "auto") return ok({ ...this.#providerModel(settings, selected), access: "ask" });
    if (this.#bridge.defaultAgent) {
      try {
        const agent = this.#bridge.defaultAgent();
        return ok({ ...agent, ...settings[modelDefaultKey[agent.provider]], access: "ask" });
      }
      catch (e) { return fail("invalid_action", reason(e)); }
    }
    const provider = process.env.REVIEW_PROVIDER ?? "codex";
    if (provider !== "codex" && provider !== "claudeAgent") return fail("invalid_action", "Select Codex or Claude as the review provider.");
    const choice = agentOptionsShape.safeParse({
      ...providerChoice(provider, undefined, process.env.REVIEW_MODEL, process.env.REVIEW_EFFORT),
      ...settings[modelDefaultKey[provider]], access: "ask",
    });
    return choice.success ? ok(choice.data) : fail("invalid_action", "Check REVIEW_MODEL and REVIEW_EFFORT.");
  }

  async verify(id: ReviewId, action?: VerificationAction): Promise<Result<Completion>> {
    if (!action) return this.#completion(id);
    return this.#inTurn(id, async (): Promise<Result<Completion>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#liveOf(review, project, true);
      if ((!(live.tipCheckout || live.pinnedCheckout) || live.git.kind !== "ok") && action.kind !== "stop_service" && action.kind !== "stop_tests")
        return fail("invalid_action", "Check out the reviewed branch or exact commit before running a command.");
      const result = await this.#verification.act(this.#target(review, live, project), action);
      if (!result.ok) return result;
      this.#changed(id);
      return this.#completion(id);
    });
  }

  #completion(id: ReviewId): Promise<Result<Completion>> {
    return this.#consistent(id, () => this.#readCompletion(id));
  }

  #decisionState(view: ReviewView, verification: VerificationView | null, git: GitState) {
    const id = view.review.id;
    const work = outstandingWork(view);
    const testHold = checkoutHold(verification, work, this.#store.coordination, (owner, thread) => this.#sessions.key(owner, thread));
    if (testHold && !work.some(w => w.id === testHold.id)) work.push(testHold);
    const check = readiness({ review: view, marks: this.#store.workspace(id), verification, work });
    const ownership = view.ownership ?? "mine";
    const token = check.ready ? digest([id, git, ownership, view.items.map((item) => [item.id, item.decisionToken, item.approval]),
      view.files.map((f) => f.fingerprint), verification?.tests.filter((t) => t.required).map((t) => t.run?.id), view.pr]) : null;
    return { check, testHold, ownership, token };
  }

  async #readCompletion(id: ReviewId): Promise<Result<Completion>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    const { review, project } = found;
    if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const live = await this.#liveOf(review, project, true);
    const read = await this.#view(id);
    if (!read.ok) return read;
    const view = read.data;
    const head = live.git.kind === "ok" ? live.git.tipSha : null;
    const verification: VerificationView | null = live.tipCheckout || live.pinnedCheckout || this.#verification.hasRuns(id)
      ? await this.#verification.view(this.#target(review, live, project)) : null;
    const { check, testHold, ownership, token } = this.#decisionState(view, verification, live.git);
    if (check.ready && (view.git.kind !== "ok" || live.git.kind !== "ok" || view.git.tipSha !== live.git.tipSha ||
        view.git.baseSha !== live.git.baseSha || !await this.#stillCurrent(review, project, live))) {
      return fail("invalid_action", "The comparison moved while checking readiness. Check the latest version.");
    }
    const record = this.#store.local<SavedDecision>(id, "settings", "completed");
    const completedAt = record?.token === token ? record.at : null;
    // Older receipts only identify the decision by token. Don't guess their
    // owner or revision when the current checks no longer match.
    // A fresh passing run can leave us ready again with a new token.
    const history = record?.head && record.ownership === ownership && record.token !== token
      ? { earlierDecision: { at: record.at, head: record.head } } : {};
    const writtenFor = this.#store.local<string>(id, "settings", "prComparison");
    const current = writtenFor === digest(view.git) && view.items.every(i => i.freshness === "current");
    const tested = verification?.tests.filter(t => t.required).map(t => t.plan) ?? [];
    const draft = token && head ? localDraft(view, head, tested, current) : null;
    const extras = token && this.privateRuntime ? {
      textAgent: this.#textAgent(id),
      suggestion: await this.#suggestion(id, token, ownership),
      outdatedDescription: ownership === "mine" && !!view.pr && !current,
    } : {};
    // A writer for another review can start while we await Git or a draft.
    // It doesn't invalidate this review's own publication counter.
    if (token && verification?.checkout.kind === "ok" && this.#store.coordination.lease(verification.checkout.revision.folder))
      return fail("invalid_action", "The checkout became busy. Refresh checks to see the current work.");
    return ok({ readiness: check, verification, testHold, head, ownership, token, completedAt, draft, ...history, ...extras });
  }

  async #suggestion(id: ReviewId, token: string, owner: Completion["ownership"]): Promise<DraftSuggestion | undefined> {
    const row = this.#store.local<ShareAttempt>(id, "settings", "share");
    if (!row || row.token !== token) return;
    if (row.result) return row.result;
    const answer = await this.#sessions.result(id, row.thread).catch(() => null);
    if (!answer) return { kind: "writing", model: row.model, effort: row.effort ?? "low" };
    const text = answer.kind === "text" && parseDraft(answer.text, owner);
    const result: DraftSuggestion = text ? { kind: "ready", model: row.model, text }
      : { kind: "failed", error: answer.kind === "failed" ? answer.error : "The writer didn’t return usable text. Your draft is unchanged." };
    if (!this.#closed && this.#store.local<ShareAttempt>(id, "settings", "share")?.thread === row.thread)
      this.#store.setLocal(id, "settings", "share", { ...row, result });
    return result;
  }

  /** Starts a suggestion only on request. No user draft, discussion or private reminder goes to the model. */
  suggestDraft(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#inTurn(id, async (): Promise<Result<Completion>> => {
      if (!this.privateRuntime || (!this.#bridge.answer && !this.#bridge.final))
        return fail("unavailable", "Suggestions need the private runtime.");
      const current = await this.#completion(id);
      if (!current.ok) return current;
      const { head, ownership, textAgent: agent, verification, suggestion } = current.data;
      if (!head || !agent || token !== current.data.token)
        return fail("invalid_action", "Check the current review before asking for a draft.");
      if (suggestion?.kind === "writing") return current;
      const read = await this.view(id);
      if (!read.ok) return read;
      const v = read.data;
      const found = this.#found(id);
      if (!found || v.git.kind !== "ok" || v.git.tipSha !== head || !verification)
        return fail("invalid_action", "The review moved. Check the current version.");
      const { mergeBase } = v.git;
      const older = new Set(v.items.filter(i => i.freshness !== "current").map(i => i.id));
      const evidence: string[] = [];
      if (ownership === "mine") {
        // Prefer the edits that superseded review prose. Ask for committed changes, never the working copy.
        const priority = (f: FileView) => !f.items.length || f.items.some(item => older.has(item)) ? 0 : 1;
        const files = v.files.filter(f => !f.binary).sort((a, b) => priority(a) - priority(b)).slice(0, 8);
        for (const f of files) {
          const patch = await this.#git.diff(found.project.repoPath, mergeBase, head, f.path, f.from).catch(() => null);
          if (patch) evidence.push(patch.slice(0, 1200));
        }
      }
      const tests = verification.tests.filter(t => t.required).map(t => t.plan);
      const latest = await this.#completion(id);
      if (!latest.ok) return latest;
      if (latest.data.token !== token) return fail("invalid_action", "The review changed while preparing your draft.");
      const started = await this.#sessions.start(id, {
        source: { role: "summary" }, agent, worktree: null, cwd: verification.target.folder,
        title: ownership === "peer" ? "Suggest a reply" : "Suggest a pull request description",
        message: draftMessage(v, head, tests, evidence),
      });
      if (started.kind === "failed") return fail("unavailable", started.error);
      this.#store.setLocal(id, "settings", "share", { thread: started.thread, token, model: agent.model, effort: agent.effort } satisfies ShareAttempt);
      this.#changed(id);
      return ok({ ...latest.data, suggestion: { kind: "writing", model: agent.model, effort: agent.effort } });
    });
  }

  async finish(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#inTurn(id, async (): Promise<Result<Completion>> => {
      const result = await this.#completion(id);
      if (!result.ok) return result;
      const state = result.data;
      if (!state.readiness.ready || !state.token || state.token !== token)
        return fail("invalid_action", state.readiness.blockers[0]?.message ?? "The review changed. Check the latest results before finishing.");
      const completedAt = state.completedAt ?? this.#at();
      this.#store.setLocal(id, "settings", "completed", { token, at: completedAt, head: state.head, ownership: state.ownership });
      // Finishing records a new decision, even when the reviewer gets here
      // before the last approval's shortcut has disappeared in another window.
      this.#recentApprovals.delete(id);
      this.#changed(id);
      const { earlierDecision: _previous, ...current } = state;
      return ok({ ...current, completedAt });
    });
  }

  async history(id: ReviewId, query: HistoryQuery): Promise<Result<ChangeHistory>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    const { review, project } = found;
    if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const live = await this.#liveOf(review, project, true);
    try {
      return ok(await inspectHistory({ db: this.#store, git: this.#git, repo: project.repoPath, review, live }, query));
    } catch (e) {
      return fail("invalid_action", reason(e));
    }
  }

  async revert(id: ReviewId, input: { path: string; commit: string; token: string }): Promise<Result<{ sha: string }>> {
    return this.#inTurn(id, async (): Promise<Result<{ sha: string }>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#liveOf(review, project, true);
      if (this.#store.local(id, "settings", "ownership") === "peer") return fail("invalid_action", "Only the author can revert a change on this branch.");
      if (!live.tipCheckout) return fail("invalid_action", "Check out the reviewed branch before reverting.");
      try {
        return ok(await this.#store.coordination.withCheckout(live.tipCheckout, "Revert " + input.commit.slice(0, 9), () =>
          reverseChange({ db: this.#store, git: this.#git, repo: project.repoPath, review, live }, input,
            () => this.#stillCurrent(review, project, live))));
      } catch (e) {
        return fail("invalid_action", reason(e));
      } finally {
        this.#live.delete(id);
        this.#changed(id);
      }
    });
  }

  async reassess(id: ReviewId, token: string, reopen: readonly ItemId[]): Promise<Result<null>> {
    return this.#inTurn(id, async (): Promise<Result<null>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#liveOf(review, project, true);
      const view = await this.view(id);
      if (!view.ok) return view;
      const impact = view.data.impacts?.find((i) => i.token === token);
      if (!impact || !await this.#stillCurrent(review, project, live))
        return fail("invalid_action", "This dependency changed again. Check the latest consumers.");
      const consumers = new Set(impact.groups.flatMap((g) => g.items.map((item) => item.id)));
      if (reopen.some((item) => !consumers.has(item))) return fail("invalid_action", "Choose an item in this group.");
      const approved = this.#store.decisions.latest(id, "item");
      const at = this.#at();
      this.#store.transaction(() => {
        for (const item of consumers) {
          this.#store.setLocal(id, "impact", impact.key + "/" + item, { at, reopen: reopen.includes(item) });
          const previous = approved.get(item);
          if (!previous || !reopen.includes(item)) continue;
          this.#store.clearVerdict(id, item);
          this.#store.decisions.record(id, previous.comparison, at, {
            kind: "item", item, revision: previous.revision, bindings: previous.bindings, approved: false,
          });
        }
      });
      this.#changed(id);
      return ok(null);
    });
  }

  async source(id: ReviewId, path: string, expected: string): Promise<Result<Source>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    const { review, project } = found;
    if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const live = await this.#liveOf(review, project, true);
    if (this.#store.local(id, "settings", "ownership") === "peer") return fail("invalid_action", "This is someone else’s review. Leave a comment to suggest an edit.");
    if (!live.tipCheckout) return fail("invalid_action", "Check out the reviewed branch before editing here.");
    try {
      return ok(await openSource({ folder: live.tipCheckout, review: id, branch: review.tip, path, live }, expected));
    } catch (e) {
      return fail("invalid_action", reason(e));
    }
  }

  async saveSource(id: ReviewId, path: string, revision: string, text: string, subject?: string): Promise<Result<{ sha: string }>> {
    return this.#inTurn(id, async (): Promise<Result<{ sha: string }>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#liveOf(review, project, true);
      const folder = live.tipCheckout;
      if (this.#store.local(id, "settings", "ownership") === "peer") return fail("invalid_action", "This is someone else’s review. Leave a comment to suggest an edit.");
      if (!folder) return fail("invalid_action", "Check out the reviewed branch before saving here.");
      try {
        const result = await this.#store.coordination.withCheckout(folder, `Edit ${path} in ${id}`, () =>
          commitSource({ folder, review: id, branch: review.tip, path, live }, revision, text,
            () => this.#stillCurrent(review, project, live), subject));
        this.#store.setLocal(id, "edits", result.sha, { kind: "editor", paths: [path], parent: live.git.kind === "ok" ? live.git.tipSha : null });
        return ok(result);
      } catch (e) {
        return fail("invalid_action", reason(e));
      } finally {
        this.#live.delete(id);
        this.#changed(id);
      }
    });
  }

  async coordinate(id: ReviewId, action: CoordinationAction): Promise<Result<null>> {
    return this.#inTurn(id, async (): Promise<Result<null>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      if (action.kind === "release_session") {
        const held = this.#store.coordination.sessions().find((s) => s.id === action.operation && s.review === id);
        if (!this.privateRuntime || !held) return fail("not_found", "This review has no such session holding the checkout.");
        if (action.confirmedStopped !== true || held.state !== "unknown")
          return fail("invalid_action", "Confirm the session stopped before freeing this checkout.");
        return this.#sessions.release(held.id);
      }
      if (this.#store.local(id, "settings", "ownership") === "peer" && !["cancel", "check"].includes(action.kind))
        return fail("invalid_action", "This review cannot dispatch changes on the author’s branch.");
      const result = await this.#rounds.coordinate(found.review, found.project, action);
      this.#changed(id);
      return result;
    });
  }

  navigation(id: ReviewId): Result<Record<string, unknown>> {
    return this.#found(id) === null ? this.#missing(id) : ok(this.#store.navigation(id));
  }

  saveNavigation(id: ReviewId, patch: Record<string, unknown>): Result<null> {
    if (this.#found(id) === null) return this.#missing(id);
    const at = patch._writtenAt ?? Date.now();
    // One source draft may contain a full 1 MiB file and its replacement, plus JSON escaping.
    // Keep the smaller ceiling for ordinary UI state and a hard cap on the whole request.
    const ordinary = Object.fromEntries(Object.entries(patch).filter(([key]) => !/^sourceDraft\/[0-9a-f]{64}$/.test(key)));
    if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || at > Date.now() + 60_000 ||
      Object.keys(patch).length > 128 || Object.keys(patch).some((key) => ["__proto__", "constructor", "prototype"].includes(key)) ||
      Buffer.byteLength(JSON.stringify(ordinary)) > 2_000_000 || Buffer.byteLength(JSON.stringify(patch)) > 24 * 1024 * 1024) return fail("usage", "Invalid workspace data or timestamp.");
    this.#store.saveNavigation(id, patch, at);
    return ok(null);
  }

  async workspace(id: ReviewId): Promise<Result<WorkspaceMark[]>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    const live = await this.#liveUnlessSettled(found.review, found.project);
    return ok(await this.#coverage.workspace(found.project.repoPath, id, live, this.#store.workspace(id)));
  }

  async mark(id: ReviewId, mark: WorkspaceMark): Promise<Result<WorkspaceMark>> {
    return this.#inTurn(id, async (): Promise<Result<WorkspaceMark>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      if (mark.kind !== "file") {
        if (this.#store.item(id, mark.item) === null) return fail("not_found", "This item is no longer in the review.");
        if (mark.kind === "park" && mark.reminder?.chain !== undefined) {
          const row = this.#store.chain(id, mark.reminder.chain);
          if (!row) return fail("not_found", "Choose a conversation from this review.");
          const { seq, reason } = mark.reminder;
          const kind = reason === "feedback" ? "request" : "ask";
          if (seq !== undefined && !row.facts.entries.some(e => e.seq === seq && e.kind === kind))
            return fail("invalid_action", "Choose a matching question or change request from this conversation.");
        }
        if (mark.kind === "note") {
          const { previous, ...saved } = mark;
          if (saved.notes && (saved.value !== saved.notes.map(n => n.text).join("\n\n") ||
            saved.notes.some(n => n.about.item !== mark.item || !n.text.trim() ||
              (n.about.kind === "diff" && n.about.diff.lines && n.about.diff.lines.from > n.about.diff.lines.to)) ||
            JSON.stringify(saved.notes).length > 160000)) return fail("invalid_action", "Check each note and its source before saving.");
          return this.#store.transaction(() => {
            const current = this.#store.workspace(id).find(m => m.kind === "note" && m.item === mark.item);
            if (previous !== undefined && (current?.value ?? "") !== previous)
              return fail("invalid_action", "Your notes changed in another window. Keep your draft and reopen the review before saving.");
            this.#store.mark(id, saved);
            return ok(saved);
          });
        }
        this.#store.mark(id, mark);
        if (mark.kind === "park") this.#emit({ kind: "review", review: id });
        return ok(mark);
      }
      const { review, project } = found;
      if (review.settledAt !== null) return fail("invalid_action", SETTLED_REFUSAL);
      const live = await this.#liveOf(review, project, true);
      if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
      const file = live.files.find((f) => f.path === mark.path);
      if (!file || fileIdentity(file, live) !== mark.fingerprint) {
        this.#changed(id);
        return fail("invalid_action", "The comparison changed. Refresh the file before approving it.");
      }
      const proof = await this.#coverage.proof(project.repoPath, live, file).catch(() => null);
      if (!proof) return fail("git_unavailable", "Couldn't verify this file. Refresh the comparison and try again.");
      if (!await this.#stillCurrent(review, project, live)) return fail("invalid_action", "The comparison changed. Refresh the file before approving it.");
      const comparison = live.git;
      const decision = this.#store.transaction(() => {
        const next = this.#coverage.decide(id, proof, mark, this.privateRuntime, () =>
          this.#store.workspace(id).find((m): m is Extract<WorkspaceMark, { kind: "file" }> => m.kind === "file" && m.path === mark.path));
        if (next) this.#store.decisions.record(id, comparison, this.#at(), next);
        return next;
      });
      this.#changed(id);
      if (!decision) return fail("invalid_action", "The file decisions no longer match what you saw. Check the latest approvals and try again.");
      return ok({ kind: "file", path: decision.path, fingerprint: decision.fingerprint, value: decision.value });
    });
  }

  async #stillCurrent(review: ReviewSummary, project: ProjectRow, live: Live): Promise<boolean> {
    const now = await this.#git.state(project.repoPath, review.base, review.tip);
    if (live.git.kind === "ok" && now.kind === "ok" && live.git.tipSha === now.tipSha && live.git.baseSha === now.baseSha) return true;
    this.#live.delete(review.id);
    this.#changed(review.id);
    return false;
  }

  // ---- preferences ----

  #prefs(): UiPrefs {
    return readPrefs(this.#store.prefRows());
  }
  prefs(): Result<UiPrefs> {
    return ok(this.#prefs());
  }
  setPrefs(patch: UiPrefsPatch): Result<UiPrefs> {
    const { allowedWriters, modelGuidance } = patch.settings ?? {};
    if (allowedWriters !== undefined && !writerSettings.allowedWriters.safeParse(allowedWriters).success)
      return fail("invalid_action", "Choose distinct writer models and reasoning levels or use the review writer.");
    if (modelGuidance !== undefined && !writerSettings.modelGuidance.safeParse(modelGuidance).success)
      return fail("invalid_action", "Shorten the model guidance before saving.");
    return this.#store.transaction(() => {
      const current = this.#prefs();
      if (patch.settings?.insights && JSON.stringify(patch.previousInsights) !== JSON.stringify(current.settings.insights ?? [])) {
        return fail("invalid_action", "Your saved preferences have changed. Review the latest entries and try again.");
      }
      for (const [key, value] of prefRows(patch)) this.#store.setPref(key, value);
      return ok(applyPrefs(current, patch));
    });
  }

  // ---- making a review ----

  /** The checks every new review passes: a repo, a title, and two refs git can resolve. */
  async #prepare(input: { path: string; title: string; base: string; tip: string }, strict: boolean): Promise<Result<{ project: ProjectRow; title: string }>> {
    const title = input.title.trim();
    if (title === "" || title.length > TITLE_MAX) return fail("usage", `a review's title is 1 to ${TITLE_MAX} characters`);
    for (const ref of [input.base, input.tip]) {
      if (!REF_PATTERN.test(ref)) return fail("usage", `"${ref}" is not a branch, tag or commit name the app can use`);
    }
    const repo = existsSync(input.path) ? await this.#git.repoOf(input.path) : null;
    if (repo === null) return fail("not_found", `${input.path} is not inside a git repository`);
    if (strict) {
      const state = await this.#git.state(repo.root, input.base, input.tip);
      if (state.kind !== "ok") return fail("git_unavailable", state.reason);
    }
    const project: ProjectRow = { id: projectIdOf(repo.gitDir), repoGit: repo.gitDir, repoPath: repo.root, name: repo.name };
    this.#store.upsertProject(project, this.#at());
    return ok({ project, title });
  }

  /** `review new`: an empty review. Only historical fixtures attach a caller as its author. */
  async newReview(input: { title: string; base: string; tip: string; thread: ThreadId | null; path: string }): Promise<Result<NewReviewResult>> {
    if (this.privateRuntime && input.thread !== null) {
      return fail("invalid_action", "Use review handoff to start an independent writer. External thread ids cannot be attached to private reviews.");
    }
    const prepared = await this.#prepare(input, true);
    if (!prepared.ok) return prepared;
    const review: ReviewSummary = { id: newReviewId(), projectId: prepared.data.project.id, title: prepared.data.title, base: input.base, tip: input.tip, createdAt: this.#at(), settledAt: null };
    const { thread } = input;
    const n = this.#store.transaction((): ThreadN | null => {
      this.#store.insertReview(review);
      if (thread === null) return null;
      const next = this.#store.nextThreadN(review.id);
      // The agent's own thread works wherever T3 put it, which is none of the review's business, so it carries no branch.
      this.#store.insertThread({
        review: review.id,
        n: next,
        item: null,
        purpose: "generate",
        threadId: thread,
        title: threadTitle({ kind: "review", purpose: "generate" }, null, review.title),
        message: null,
        mode: "tip",
        branch: null,
        startSha: null,
        state: "started",
        settles: false,
        createdAt: review.createdAt,
      });
      // The thread that writes the review is the one its rounds go to.
      this.#store.setAuthor(review.id, next);
      return next;
    });
    this.#changed(review.id);
    // T3 can take seconds to say where a thread's page is, and the agent's command doesn't wait for that.
    if (thread !== null && n !== null) this.#track(this.#storeLink(review.id, n, thread).catch(() => undefined));
    return ok({ review, thread: n });
  }

  async createPlan(request: PlannedReview): Promise<Result<{ readonly review: ReviewId }>> {
    if (!this.privateRuntime) return fail("invalid_action", "Review planning requires the private runtime.");
    if (request.agent?.access === "read-only") return fail("invalid_action", "The writer needs permission to save the review. Choose Ask first.");
    if (request.ownership === "peer" && request.agent?.access === "write")
      return fail("invalid_action", "Use Ask first when reviewing a teammate’s work.");
    if (request.regeneratedFrom && (request.ownership !== "peer" || request.input.url !== undefined || !request.input.base || !request.input.tip))
      return fail("invalid_action", "Confirm both local revisions and use private feedback for a v1 review.");
    const checked = await confirmPlan(request.input, request.token);
    if (!checked.ok) return checked;
    const plan = checked.data;
    const choice = checkChoice(plan, request.choice);
    if (!choice.ok) return choice;
    const instructions = generationMessage(plan, choice.data);
    return this.createReview({
      path: plan.project.path, title: request.title, base: plan.base.ref, tip: plan.tip.ref, instructions,
    }, { plan, ownership: request.ownership, agent: request.agent, regeneratedFrom: request.regeneratedFrom });
  }

  /** The New review dialog: an empty review and the session that writes it. */
  async createReview(input: NewReviewInput, settings?: Pick<PlannedReview, "agent" | "ownership" | "regeneratedFrom"> & { plan: Plan }): Promise<Result<{ readonly review: ReviewId }>> {
    const prepared = await this.#prepare(input, true);
    if (!prepared.ok) return prepared;
    const { project, title } = prepared.data;
    const review: ReviewSummary = { id: newReviewId(), projectId: project.id, title, base: input.base, tip: input.tip, createdAt: this.#at(), settledAt: null };
    const live = await this.#readLive(review, project, settings?.plan.checkout.path);
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    const plan = settings?.plan;
    if (plan && (plan.base.sha !== live.git.baseSha || plan.tip.sha !== live.git.tipSha || plan.mergeBase !== live.git.mergeBase))
      return fail("invalid_action", "The comparison changed while starting. Refresh the preview and check it again.");
    const agent = settings?.agent ? ok(settings.agent) : this.agentDefaults();
    if (this.privateRuntime && !agent.ok) return agent;
    const checkout = live.tipCheckout ?? live.pinnedCheckout?.path;
    const mode: ThreadMode = checkout && (this.privateRuntime || samePath(checkout, project.repoPath)) ? "tip" : "worktree";
    const tipSha = live.git.tipSha;
    const queued = this.#store.transaction(() => {
      // Claim a v1 source in the same transaction as its replacement, before dispatch.
      const source = settings?.regeneratedFrom;
      const previous = source && this.#store.v1Resolutions().get(source)?.replacement;
      if (previous) return { review: previous, thread: null };
      this.#store.insertReview(review);
      if (source) this.#store.resolveV1(source, review.createdAt, review.id);
      if (this.privateRuntime && agent.ok) {
        this.#store.setLocal(review.id, "settings", "agent", { access: "ask", ...agent.data });
        this.#store.setLocal(review.id, "settings", "generationComparison", comparisonKey(live.git));
      }
      if (settings) {
        this.#store.setLocal(review.id, "settings", "ownership", settings.ownership);
        this.#store.setLocal(review.id, "settings", "plan", {
          ...(source && { instructionsHash: createHash("sha256").update(input.instructions).digest("hex") }),
          token: settings.plan.token, checkout: settings.plan.checkout.path, source: settings.plan.source, base: settings.plan.base, tip: settings.plan.tip, mergeBase: settings.plan.mergeBase,
        });
      }
      return { review: review.id, thread: this.#queueWriter(review, tipSha, input.instructions, mode) };
    });
    if (queued.thread !== null) {
      this.#launch(queued.review, queued.thread);
      this.#changed(queued.review);
    }
    return ok({ review: queued.review });
  }

  // ---- threads ----

  /** Save the writer in the caller's transaction so startup recovery sees even an interrupted launch. */
  #queueWriter(review: ReviewSummary, tipSha: string, message: string, mode: ThreadMode): ThreadN {
    const scope: ThreadScope = { kind: "review", purpose: "generate" };
    const next = this.#store.nextThreadN(review.id);
    this.#store.insertThread({
      review: review.id,
      n: next,
      item: null,
      purpose: scope.purpose,
      threadId: null,
      title: threadTitle(scope, null, review.title),
      message: message.trim(),
      mode,
      branch: mode === "worktree" ? threadBranch(review.id, scope, next) : null,
      startSha: tipSha,
      state: "starting",
      settles: false,
      createdAt: this.#at(),
    });
    return next;
  }

  /**
   * The folders a thread's start is tried from, most likely first: the one that worked last time, the repo's own folder,
   * the checkouts that have the review's base and tip out, then the checkouts beside a bare repo.
   */
  async #startFolders(review: ReviewSummary, project: ProjectRow): Promise<readonly string[]> {
    const trees = (await this.#git.worktrees(project.repoPath)).filter((t) => t.head !== null && existsSync(t.path));
    const beside = dirname(project.repoGit);
    const ordered = [
      this.#t3Folders.get(project.id),
      project.repoPath,
      trees.find((t) => t.branch === review.base)?.path,
      trees.find((t) => t.branch === review.tip)?.path,
      ...trees.filter((t) => samePath(dirname(t.path), beside)).map((t) => t.path),
    ].filter((p): p is string => p !== undefined);
    const seen = new Set<string>();
    return ordered.filter((p) => (seen.has(p.toLowerCase()) ? false : (seen.add(p.toLowerCase()), true))).slice(0, START_FOLDERS_MAX);
  }

  #launch(id: ReviewId, n: ThreadN): void {
    const key = startKey(id, n);
    this.#starting.add(key);
    const run = this.#startSession(id, n).catch((e: unknown) => {
      // Only a start T3 never answered for has failed. A thread T3 answered for keeps its id. One the user closed, or a settle
      // did, stays closed, and keeps the reason so that reopening it shows why it has no thread.
      const thread = this.#closed ? null : this.#store.thread(id, n);
      if (thread === null || thread.threadId !== null || thread.error !== null) return;
      if (thread.state !== "starting" && thread.state !== "closed") return;
      const error = reason(e);
      this.#store.updateThread(id, n, thread.state === "starting" ? { state: "start_failed", error } : { error });
      this.#changed(id);
    });
    this.#track(run.finally(() => this.#starting.delete(key)));
  }

  async #startSession(id: ReviewId, n: ThreadN): Promise<void> {
    const found = this.#found(id);
    const row = this.#store.thread(id, n);
    if (found === null || row === null) return;
    const { review, project } = found;
    const input = {
      title: row.title,
      message: formatThreadMessage({ review: id, thread: n, scope: scopeOf(row), message: row.message ?? "", cli: this.#cli, home: this.#agentHome }),
      worktree: row.mode === "worktree" && row.branch !== null ? { base: review.tip, branch: row.branch } : null,
    };
    let result: StartResult;
    if (this.privateRuntime) {
      // A linked checkout can have its dependencies and dev server ready. Re-check the branch at dispatch.
      const pinned = row.purpose === "generate" && row.mode === "tip" ? await this.#pinnedCheckout(review, project) : undefined;
      const cwd = row.mode === "tip" ? pinned?.path ?? await this.#git.checkoutOf(project.repoPath, review.tip) : project.repoPath;
      const plan = row.purpose === "generate" ? this.#store.local<Pick<Plan, "base" | "tip" | "mergeBase">>(id, "settings", "plan") : null;
      const pinnedComparison = row.purpose === "generate" && this.#store.local<string>(id, "settings", "generationComparison");
      const compared = plan || pinnedComparison ? await this.#git.state(project.repoPath, review.base, review.tip) : null;
      result = this.#closed || !this.#store.review(id) || (pinnedComparison && (!compared || comparisonKey(compared) !== pinnedComparison)) || (plan && (compared?.kind !== "ok" || compared.baseSha !== plan.base.sha || compared.tipSha !== plan.tip.sha || compared.mergeBase !== plan.mergeBase))
        ? { kind: "failed", error: "The comparison changed before the writer started. Check a fresh preview." }
        : cwd === null
        ? { kind: "failed", error: "The review branch is no longer checked out. Restore its checkout and retry." }
        : await this.#sessions.start(id, { ...input, cwd,
          message: row.purpose === "generate" ? [input.message, authorGuide, guidance(this.#prefs().settings, String(project.id))].filter(Boolean).join("\n\n") : input.message,
          source: { role: row.purpose === "generate" ? "writer" : "other" } });
    } else {
      result = await this.#startFromFolders(project, await this.#startFolders(review, project), input);
    }
    if (this.#closed) return;
    // The user may have closed it while T3 was answering; a closed thread stays closed, and keeps what T3 said.
    const closed = (): boolean => this.#store.thread(id, n)?.state === "closed";
    if (result.kind === "failed") {
      this.#store.updateThread(id, n, { ...(closed() ? {} : { state: "start_failed" as const }), error: result.error });
      this.#changed(id);
      return;
    }
    // The id T3 gave is stored before git or T3 is asked anything more, so an app that quits while one of them answers
    // still knows the thread started, and offers no second start of it.
    this.#store.transaction(() => {
      this.#store.updateThread(id, n, { threadId: result.thread, ...(closed() ? {} : { state: "started" as const }), error: null, activeAt: this.#at() });
      // A thread that writes the review becomes its author once T3 started it, closed or not, so a review's rounds go to
      // the newest one.
      if (row.purpose === "generate" && row.item === null) this.#store.setAuthor(id, n);
    });
    // A worktree start made a branch, which the last reading of the repo doesn't have.
    this.#live.delete(id);
    this.#changed(id);
    // The user may have settled the review while T3 was answering, or deleted it. Git is asked nothing about a review that
    // is frozen or gone, and the commit recorded at the asking stands.
    if (input.worktree !== null && this.#store.review(id)?.settledAt === null) {
      // The commit T3 cut the branch from. The tip may have moved since the start was asked for, and the agent may have
      // committed since the cut, and a branch measured from either would read wrong: merged with nothing in it, or empty
      // once its work is in the tip. When git doesn't have the branch yet, the commit recorded at the asking stands.
      const cut = await this.#git.branchStart(project.repoPath, input.worktree.branch);
      if (this.#closed) return;
      if (cut !== null) {
        this.#store.updateThread(id, n, { startSha: cut });
        this.#changed(id);
      }
    }
    await this.#storeLink(id, n, result.thread);
  }

  /**
   * T3 knows a project by a folder, and which of a repo's folders that is isn't recorded anywhere the app can read. A
   * bare repo with worktrees beside it has no folder of its own to be one. So a start is tried from each likely folder
   * until T3 knows one; a folder it doesn't know is refused at once and starts nothing.
   */
  async #startFromFolders(project: ProjectRow, folders: readonly string[], input: Omit<StartInput, "cwd">): Promise<StartResult> {
    let result: StartResult = { kind: "failed", error: `T3 has no project for ${project.name}. Add one of its folders as a project in T3 Code.` };
    for (const cwd of folders) {
      result = await this.#bridge.start({ cwd, ...input });
      if (result.kind === "started") this.#t3Folders.set(project.id, cwd);
      if (result.kind === "started" || !NO_T3_PROJECT.test(result.error)) break;
      result = { kind: "failed", error: `T3 has no project for ${project.name}. Add one of its folders, such as ${folders[0]}, as a project in T3 Code.` };
    }
    return result;
  }

  /**
   * Asks T3 where a thread's page is, and its worktree. A link it gives is stored and the window is told, and none leaves
   * the thread as it was.
   */
  async #storeLink(id: ReviewId, n: ThreadN, thread: ThreadId): Promise<void> {
    if (this.privateRuntime) return;
    const shown = await this.#bridge.show(thread);
    if (shown === null || this.#closed) return;
    const row = this.#store.thread(id, n);
    if (row !== null) this.#shown(reviewThreadKind(row), shown);
    const link = shown.link;
    if (link === null) return;
    this.#store.updateThread(id, n, { link });
    this.#changed(id);
  }

  /**
   * Asks T3 again for the link of each thread that has a T3 id and no link. The first asking may have failed or timed
   * out, the app may have quit before it stored the answer, and a thread from v0.1 may have come over without one. It
   * runs once for each open of the service, in the background, and nothing waits for it but `idle`.
   */
  #askForLinks(): void {
    this.#track(this.#askMissingLinks().catch(() => undefined));
  }

  /**
   * One asking for each such thread the open found, one at a time. Settled reviews and threads stored as closed are
   * left out. A link T3 gives is stored and the window is told. An asking that gives none leaves the thread as it was.
   */
  async #askMissingLinks(): Promise<void> {
    const rows = this.#store
      .reviews()
      .filter((review) => review.settledAt === null)
      .flatMap((review) => this.#store.threads(review.id));
    for (const row of rows) {
      if (row.threadId === null || row.link !== null || row.state === "closed") continue;
      const shown = await this.#bridge.show(row.threadId);
      if (this.#closed) return;
      if (shown === null) continue;
      this.#shown(reviewThreadKind(row), shown);
      const link = shown.link;
      if (link === null) continue;
      this.#store.updateThread(row.review, row.n, { link });
      this.#changed(row.review);
    }
    await this.#dives.askMissingLinks();
    await this.#disposables.askMissingLinks();
  }

  /**
   * Tells each T3 thread that settling closed that its review is settled, oldest first and one at a time, once the
   * settle has answered. A thread T3 never gave an id gets nothing. A send that fails is logged and dropped: nothing
   * retries it, and the review stays settled.
   *
   * T3 can be slow, so each send looks again first. Bring back cancels the news still to send, even when the user has
   * settled the review again by then, and a thread no longer stored as closed is not told. A review deleted since the
   * settle has no rows to look at, and its threads are told all the same.
   */
  #tellSettled(id: ReviewId, closed: readonly ThreadRow[]): void {
    // A private thread has no external owner to notify. Sending here would launch an unrequested paid turn.
    if (this.privateRuntime) return;
    for (const row of closed) {
      if (row.threadId === null) continue;
      const tell = { review: id, to: `thread ${row.n} of review ${id}`, news: "that the review is settled" };
      const still = (): boolean => this.#store.review(id) === null || this.#store.thread(id, row.n)?.state === "closed";
      const step = this.#tells.step(tell, row.threadId, formatSettledMessage({ review: id, thread: row.n }), still);
      this.#settling.add(id, step, (e: unknown) => this.#log(`couldn't tell thread ${row.n} of review ${id} that the review is settled: ${reason(e)}`));
    }
  }

  /**
   * The tracker. It reads git, and writes nothing: for each review that has a thread stored as started, or that the
   * window read lately, it tells the window when the base, the tip or a thread's branch moved. So a commit shows without
   * a refresh, and a thread whose branch merged, or moved ahead again, reads so. A settled review is passed over.
   */
  async tick(): Promise<void> {
    if (this.#ticking || this.#closed) return;
    this.#ticking = true;
    try {
      const now = Date.now();
      const watching = new Set<ReviewId>(this.#store.reviewsWithStartedThreads());
      for (const [id, at] of this.#watched) {
        if (now - at < WATCHED_MS) watching.add(id);
        else this.#watched.delete(id);
      }
      for (const id of watching) await this.#watchGit(id, now);
    } finally {
      this.#ticking = false;
    }
  }

  /**
   * The dives' poller. It reads T3, never git, and is no part of `tick`, so a slow git read never delays it. The
   * server calls both on the same interval.
   */
  pollDives(): Promise<void> {
    return this.#dives.poll();
  }

  /** The rounds' poller, which reads each author a sent round still owes replies. It reads T3 alone, as the dives' poller does. */
  pollRounds(): Promise<void> {
    return this.#rounds.poll();
  }

  /** The Asks' poller, which reads each chain's Ask thread while it owes an answer. It reads T3 alone. */
  async pollAsks(): Promise<void> {
    await Promise.all([this.#asks.poll(), ...(this.privateRuntime ? [this.#learn.poll(), this.#sessions.poll()] : []), ...(this.#adapt ? [this.#adapt.poll()] : [])]);
    await Promise.all(Array.from(this.#planning, ([id, job]) => this.#readPlan(id, job)));
  }

  async #watchGit(id: ReviewId, now: number): Promise<void> {
    const last = this.#signatures.get(id);
    if (last !== undefined && now - last.at < GIT_WATCH_MS) return;
    const found = this.#found(id);
    if (found === null || found.review.settledAt !== null || this.#closed) return;
    const live = await this.#liveOf(found.review, found.project, true);
    if (this.#closed) return;
    const branches = this.#store
      .threads(id)
      .filter((t) => t.mode === "worktree" && t.branch !== null)
      .map((t) => `${t.branch}=${live.heads.get(t.branch ?? "") ?? "-"}`);
    const signature = [live.git.kind === "ok" ? `${live.git.baseSha}:${live.git.tipSha}` : live.git.reason, live.tipCheckout ?? live.pinnedCheckout?.path ?? "", live.pinnedCheckout?.branch ?? "", ...branches].join("|");
    this.#signatures.set(id, { at: now, signature });
    // The first look has nothing to compare with, and what moved before it may be on screen as it was, so it says so once.
    if (last === undefined || last.signature !== signature) this.#changed(id);
  }

  // ---- what the user does ----

  /** Runs `run` once everything already waiting on the review is over, and holds the next in line behind it. */
  #inTurn<T>(id: ReviewId, run: () => Promise<T>): Promise<T> {
    const turn = (this.#acting.get(id) ?? Promise.resolve()).then(run);
    const over = turn.catch(() => undefined);
    this.#acting.set(id, over);
    void over.then(() => {
      if (this.#acting.get(id) === over) this.#acting.delete(id);
    });
    return turn;
  }

  /**
   * The user's actions on one review run one at a time, in the order they arrive. Some wait on git before they write, and one
   * that overtook another there would write over what the other was about to decide. A `check` writes nothing, so it
   * runs at once and waits in no queue, and a slow git never keeps a write waiting behind it.
   */
  // ---- accepting a fix ----

  /** What accepting a chain's fix shows and would do. It writes nothing. */
  async fixPreview(id: ReviewId, chain: ChainN): Promise<Result<FixPreview>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
    const read = await this.#fixRead(found.review, found.project, chain);
    return read.ok ? ok(read.data.preview) : read;
  }

  /** Why a chain still needs the user. The chain being accepted is resolved by accepting, so only a missing reply or an open question holds it. */
  #chainOpen(review: ReviewSummary, chain: ChainRow, accepting: boolean): string | null {
    if (this.#asks.clarification(chain)) return "it has a clarification to answer.";
    const entries = chain.facts.entries;
    const last = entries.at(-1);
    if (entries.some((e) => e.kind === "ask")) {
      if (this.#asks.status(review, chain)?.kind !== "answered" || last?.kind !== "reply" || last.by.kind !== "ask") return "a question on it is waiting for an answer.";
      if (!accepting) return "it has an answered question to resolve.";
    }
    let request = -1;
    entries.forEach((e, i) => { if (e.kind === "request") request = i; });
    if (request < 0) return null;
    if (!accepting) return "its change request is unresolved.";
    return entries.slice(request + 1).some((e) => e.kind === "reply" && e.by.kind === "author") ? null : "its latest request has no reply yet.";
  }

  async #fixRead(review: ReviewSummary, project: ProjectRow, n: ChainN) {
    const id = review.id;
    const chain = this.#store.chain(id, n);
    if (chain === null) return fail("not_found", `review ${id} has no chain ${n}`);
    if (chain.anchor.kind === "review" || chain.goneAt !== null) return fail("invalid_action", "Only a fix on an item can restore its approval. Resolve this comment instead.");
    if (!chain.facts.entries.some((e) => e.kind === "request")) return fail("invalid_action", "This comment asked for no change. Resolve it instead.");
    const item = chain.anchor.item;
    const row = this.#store.item(id, item);
    if (row === null) return fail("not_found", `review ${id} has no item ${item}`);
    const live = await this.#liveOf(review, project, true);
    const git = live.git;
    const tipBlobs = live.tipBlobs;
    if (git.kind !== "ok" || !tipBlobs) return fail("git_unavailable", "Reopen the comparison before accepting this fix.");
    const repo = project.repoPath;
    const branch = await commitRange(repo, git.mergeBase, git.tipSha).catch(() => null);
    if (branch === null) return fail("git_unavailable", "Couldn't read the commits for this fix.");
    const shown = chainCommits(branch, id, n);
    const seq = chain.facts.entries.at(-1)?.seq ?? null;
    const accepted: AcceptedFix = { item, seq, commits: shown.map((c) => c.sha), tip: git.tipSha, at: this.#at() };
    const content = this.#content(id, row);
    const prior = this.#store.decisions.item(id, item);
    const chains = this.#store.reviewChains(id)
      .filter((c) => c.anchor.kind !== "review" && c.anchor.item === item && c.goneAt === null)
      .map((c): ChainStand => {
        const own = c.n === n;
        return {
          n: c.n,
          seq: c.facts.entries.at(-1)?.seq ?? null,
          approved: own || c.facts.approvedAt !== null,
          open: this.#chainOpen(review, c, own),
          accepted: own ? accepted : this.#store.local<AcceptedFix>(id, FIX_NAMESPACE, String(c.n)),
        };
      });
    const threads = await this.#threads(id, repo, live, true);
    const busy = this.#rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state)) ?? false;
    const range = prior?.comparison.tipSha === undefined ? null : await Promise.all([
      isAncestor(repo, prior.comparison.tipSha, git.tipSha),
      commitRange(repo, prior.comparison.tipSha, git.tipSha),
    ]).then(([ancestor, commits]) => ({ ancestor, commits }), () => null);
    const restore = restoreDecision({
      item, revision: row.revision, prior,
      verdict: this.#store.verdicts(id).has(item),
      openQuestions: content.open.length,
      chains,
      activeWork: busy || threads.some((t) => t.row.item === item && isOpen(t.phase.kind)),
      live: git,
      paths: new Set([...content.files, ...(prior?.bindings.map((b) => b.path) ?? [])]),
      range,
    });
    const sequence = this.#store.decisions.sequence(id, "item", item);
    const token = fixToken({ review: id, item, revision: row.revision, chain: n, seq, commits: shown.map((c) => c.sha), git, restore: restore.kind, sequence });
    const later = laterFixChanges(branch, shown, git.tipSha);
    const preview: FixPreview = {
      token, item, seq, tip: git.tipSha, restore,
      commits: shown.map(({ sha, subject, files }) => ({ sha, subject, files })),
      ...(later && { later }),
    };
    return ok({ preview, chain, row, content, live, git, tipBlobs, accepted, seq, sequence, prior, open: chains.find((c) => c.n === n)?.open ?? null });
  }

  /** Accept exactly the commits the preview showed. Restore the approval only when the preview proves it, or leave the item stale. */
  async #acceptFix(review: ReviewSummary, project: ProjectRow, n: ChainN, token: string): Promise<Result<FixAccepted>> {
    const id = review.id;
    const read = await this.#fixRead(review, project, n);
    if (!read.ok) return read;
    const { preview, chain, row, content, live, git, tipBlobs, accepted, seq, sequence, prior, open } = read.data;
    if (preview.token !== token) {
      this.#changed(id);
      return fail("invalid_action", "This fix changed. Check the latest commits before accepting.");
    }
    if (open !== null) return fail("invalid_action", `This fix can't be accepted yet: ${open}`);
    let reason = preview.restore.kind === "manual" ? preview.restore.reason : null;
    const evidence = reason === null ? await this.#coverage.approve(project.repoPath, id, live, { row, content }).catch(() => null) : null;
    if (reason === null && !evidence) reason = "Couldn't verify the code for this item. Approve it yourself.";
    const now = this.#store.chain(id, n);
    if (!await this.#stillCurrent(review, project, live) || this.#store.item(id, row.id)?.revision !== row.revision ||
      this.#store.decisions.sequence(id, "item", row.id) !== sequence || !now || (now.facts.entries.at(-1)?.seq ?? null) !== seq || now.goneAt !== null)
      return fail("invalid_action", "The review changed while you were accepting this fix. Check the latest version.");
    const at = this.#at();
    this.#store.transaction(() => {
      if (chain.facts.approvedAt === null) this.#store.setChainApproved(id, n, at);
      this.#store.setLocal(id, FIX_NAMESPACE, String(n), { ...accepted, at });
      if (reason !== null || !evidence) return;
      this.#store.setVerdict(id, row.id, fingerprint(content.files, tipBlobs), at);
      this.#store.decisions.record(id, git, at, { ...evidence.decision, ...(prior?.confirmed && { confirmed: prior.confirmed }) });
      for (const file of evidence.files) this.#store.decisions.record(id, git, at, file);
      for (const t of this.#store.threads(id)) {
        if (t.item === row.id && t.state !== "closed") this.#store.updateThread(id, t.n, { state: "closed", closedAt: at });
      }
    });
    this.#changed(id);
    return ok({ chain: n, item: row.id, restored: reason === null, ...(reason !== null && { reason }) });
  }

  async act(id: ReviewId, action: UserAction): Promise<Result<ReviewView>> {
    const run = async () => {
      const found = this.#found(id);
      return found === null ? this.#missing(id) : this.#act(found.review, found.project, action);
    };
    const done = await (action.kind === "check" ? run() : this.#inTurn(id, run));
    if (!done.ok) return done;
    const view = await this.view(id);
    if (!view.ok || !done.data) return view;
    if ("restored" in done.data) return ok({ ...view.data, fixAccepted: done.data });
    const { item, expected } = done.data;
    return view.data.items.some(i => i.id === item && i.decisionToken === expected && i.approval.state === "approved")
      ? ok({ ...view.data, justApproved: { item, expected } }) : view;
  }

  async #act(review: ReviewSummary, project: ProjectRow, action: UserAction): Promise<Result<null | ApprovalUndo | FixAccepted>> {
    const id = review.id;
    const threadRow = (n: ThreadN): ThreadRow | null => this.#store.thread(id, n);
    const noThread = (n: ThreadN) => fail("not_found", `review ${id} has no thread ${n}`);
    if (review.settledAt !== null && !ALLOWED_WHEN_SETTLED[action.kind]) return fail("invalid_action", SETTLED_REFUSAL);
    if (this.privateRuntime && action.kind === "discuss_chain")
      return fail("invalid_action", "Use the conversation in Messages.");
    if (this.#store.local(id, "settings", "ownership") === "peer" && action.kind === "request_chain")
      return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
    switch (action.kind) {
      case "approve": {
        const row = this.#store.item(id, action.item);
        if (row === null) return fail("not_found", `review ${id} has no item ${action.item}`);
        const live = await this.#liveOf(review, project, true);
        if (live.git.kind !== "ok" || !live.tipBlobs) return fail("git_unavailable", "Reopen the comparison before approving this change.");
        const comparison = live.git;
        // The older external client did not send a token. The private app always requires one.
        const sequence = this.#store.decisions.sequence(id, "item", row.id);
        if ((this.privateRuntime || action.expected !== undefined) && action.expected !== decisionToken(live, row, sequence)) {
          this.#changed(id);
          return fail("invalid_action", "The item or its code changed. Review the current version before approving.");
        }
        const content = this.#content(id, row);
        const rev = fingerprint(content.files, live.tipBlobs);
        if (this.privateRuntime) {
          const threads = await this.#threads(id, project.repoPath, live, true);
          const [listing] = await this.#listings(id, project.repoPath, live, [{ row, content }], threads, new Set());
          if (action.confirmed !== listing?.reviewCheck?.token)
            return fail("invalid_action", "Check the questions and current code on this item before approving.");
        }
        const evidence = await this.#coverage.approve(project.repoPath, id, live, { row, content }).catch(() => null);
        if (!evidence) return fail("git_unavailable", "Couldn't verify the code for this item. Refresh the comparison and try again.");
        if (!await this.#stillCurrent(review, project, live) || this.#store.item(id, action.item)?.revision !== row.revision ||
          this.#store.decisions.sequence(id, "item", row.id) !== sequence)
          return fail("invalid_action", "The review changed while you were approving it. Check the latest version.");
        const questions: ChainN[] = [];
        if (this.privateRuntime) for (const chain of this.#store.reviewChains(id)) {
          if (chain.anchor.kind === "review" || chain.anchor.item !== row.id || chain.goneAt || chain.facts.approvedAt) continue;
          const entries = chain.facts.entries;
          const reply = entries.at(-1);
          if (this.#asks.clarification(chain))
            return fail("invalid_action", "Reply to the clarification on this item or resolve it before approving.");
          if (entries.some((entry) => entry.kind === "request"))
            return fail("invalid_action", "Resolve the change request on this item before approving it.");
          if (entries.some((entry) => entry.kind === "ask")) {
            if (this.#asks.status(review, chain)?.kind !== "answered" || reply?.kind !== "reply" || reply.by.kind !== "ask")
              return fail("invalid_action", "A question on this item is still waiting for an answer.");
            questions.push(chain.n);
          }
        }
        const at = this.#at();
        const restore = action.advance && this.privateRuntime
          ? beforeApproval(this.#store, id, comparison, evidence.decision, evidence.files, questions, at) : null;
        this.#store.transaction(() => {
          this.#store.setVerdict(id, action.item, rev, at);
          this.#store.decisions.record(id, comparison, at, { ...evidence.decision, ...(action.confirmed && { confirmed: action.confirmed }) });
          for (const file of evidence.files) this.#store.decisions.record(id, comparison, at, file);
          for (const n of questions) this.#store.setChainApproved(id, n, at);
          // Approving says the user is done with the item, so its threads are done with too.
          for (const t of this.#store.threads(id)) {
            if (t.item === action.item && t.state !== "closed") this.#store.updateThread(id, t.n, { state: "closed", closedAt: at });
          }
        });
        const undo = restore?.(decisionToken(live, row, this.#store.decisions.sequence(id, "item", row.id))!) ?? null;
        for (const [reviewId, previous] of this.#recentApprovals) if (previous.expires < Date.now()) this.#recentApprovals.delete(reviewId);
        if (undo) this.#recentApprovals.set(id, undo);
        this.#changed(id);
        return ok(undo);
      }
      case "unapprove": {
        if (this.privateRuntime || action.expected !== undefined) {
          const live = await this.#liveOf(review, project, true);
          const row = this.#store.item(id, action.item);
          const sequence = this.#store.decisions.sequence(id, "item", action.item);
          if (!row || !action.expected || action.expected !== decisionToken(live, row, sequence)) {
            this.#changed(id);
            return fail("invalid_action", "This decision or the code has changed. Check the current item before reopening it.");
          }
        }
        if (action.restore) {
          const undo = this.#recentApprovals.get(id);
          if (!undo || undo.item !== action.item || undo.expected !== action.expected || !this.#store.transaction(() => undo.restore(this.#at())))
            return fail("invalid_action", "The quick undo is no longer available. Open the item to check the latest decisions. Nothing was changed.");
          this.#recentApprovals.delete(id);
          this.#changed(id);
          return ok(null);
        }
        const previous = this.#store.decisions.item(id, action.item);
        this.#store.transaction(() => {
          this.#store.clearVerdict(id, action.item);
          if (previous) this.#store.decisions.record(id, previous.comparison, this.#at(), {
            kind: "item", item: action.item, revision: previous.revision, bindings: previous.bindings, approved: false,
          });
        });
        this.#changed(id);
        return ok(null);
      }
      case "retry_start": {
        const row = threadRow(action.thread);
        if (row === null) return noThread(action.thread);
        if (row.state !== "start_failed") return fail("invalid_action", "Only a thread that failed to start can be started again.");
        const live = await this.#liveOf(review, project, true);
        if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
        if (this.privateRuntime && row.purpose === "generate") {
          const conflict = retryProblem(this.#store, id, row, live.git);
          if (conflict) return fail("invalid_action", conflict);
          if (this.#store.items(id).length) return fail("invalid_action", "The review already has items. Continue from the overview.");
        }
        this.#store.updateThread(id, row.n, { state: "starting", error: null, startSha: live.git.tipSha, activeAt: this.#at() });
        this.#launch(id, row.n);
        this.#changed(id);
        return ok(null);
      }
      case "close_thread": {
        const row = threadRow(action.thread);
        if (row === null) return noThread(action.thread);
        if (row.state !== "closed") this.#store.updateThread(id, row.n, { state: "closed", closedAt: this.#at() });
        this.#changed(id);
        return ok(null);
      }
      case "reopen_thread": {
        const row = threadRow(action.thread);
        if (row === null) return noThread(action.thread);
        // Removing an item closes its threads for good, and only a page that is out of date still offers one for reopening.
        if (row.item !== null && this.#store.item(id, row.item) === null) return fail("invalid_action", `Thread ${row.n}'s item was removed, so it can't be reopened.`);
        // It goes back to what it was. That is started when T3 has a thread for it, starting while its start still waits
        // on T3, and otherwise a start that failed. A start in flight must not read as failed, since Retry would then
        // ask T3 for a second thread.
        const was = row.threadId !== null ? "started" : this.#starting.has(startKey(id, row.n)) ? "starting" : "start_failed";
        if (row.state === "closed") this.#store.updateThread(id, row.n, { state: was, closedAt: null });
        this.#changed(id);
        return ok(null);
      }
      case "check": {
        if (review.settledAt === null) await this.#liveOf(review, project, true);
        return ok(null);
      }
      case "set_refs": {
        for (const ref of [action.base, action.tip]) {
          if (!REF_PATTERN.test(ref)) return fail("usage", `"${ref}" is not a branch, tag or commit name the app can use`);
        }
        const state = await this.#git.state(project.repoPath, action.base, action.tip);
        if (state.kind !== "ok") return fail("git_unavailable", state.reason);
        this.#store.updateReview(id, { base: action.base, tip: action.tip });
        this.#live.delete(id);
        this.#changed(id);
        return ok(null);
      }
      case "rename": {
        const title = action.title.trim();
        if (title === "" || title.length > TITLE_MAX) return fail("usage", `a review's title is 1 to ${TITLE_MAX} characters`);
        this.#store.updateReview(id, { title });
        this.#changed(id);
        return ok(null);
      }
      case "settle": {
        // Settling a settled review, or bringing back one that isn't, changes nothing and tells no thread anything.
        if (action.settled === (review.settledAt !== null)) return ok(null);
        if (!action.settled) {
          this.#store.updateReview(id, { settledAt: null });
          // The threads a settle was still to tell are told nothing now. They stay stored as closed, so a later settle
          // tells them nothing either, and the log is the one record that they never heard.
          this.#tells.cancel(id, "the user brought the review back first");
          // Git is read for it again, and the tracker's first look at it says so. No thread reopens.
          this.#live.delete(id);
          this.#signatures.delete(id);
          this.#changed(id);
          return ok(null);
        }
        const at = this.#at();
        const busy = this.#rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state));
        if (busy) return fail("invalid_action", "Stop active assignments before archiving this review.");
        if (this.privateRuntime && (this.#store.coordination.sessions().some((s) => s.review === id)
          || this.#sessions.list(id).some(sessionBusy) || this.#store.threads(id).some((t) => t.state === "starting")))
          return fail("invalid_action", "A session is still active. Open Activity to finish or stop it before archiving.");
        await this.#verification.stopFor(id);
        const { closed, dropped } = this.#store.transaction(() => {
          this.#store.updateReview(id, { settledAt: at });
          // A thread that reads merged is stored as started, so it closes too.
          const open = this.#store.threads(id).filter((t) => t.state !== "closed");
          for (const t of open) this.#store.updateThread(id, t.n, { state: "closed", closedAt: at });
          // A settled review asks nothing more, so each dive still in progress is dropped. Its thread is told so, and not that the review is settled.
          return { closed: open.reverse(), dropped: this.#dives.dropAll(id, at) };
        });
        this.#tellSettled(id, closed);
        if (!this.privateRuntime) this.#dives.dropped(dropped);
        this.#asks.settled(id);
        this.#changed(id);
        return ok(null);
      }
      case "answer_dive":
      case "retry_dive":
        if (this.privateRuntime) return fail("invalid_action", "Open this explanation in Learn to ask a follow-up.");
        return this.#dives.act(review, action);
      case "drop_dive":
      case "remove_dive":
      case "restore_dive":
        return this.#dives.act(review, action);
      case "request_chain": {
        const result = await this.#chains.act(review, action);
        if (result.ok) await this.#rounds.noteRequests(review, project);
        return result;
      }
      case "approve_chain": {
        // An explicit fix token accepts the shown commits and may restore the item's approval. Without one it only resolves.
        const fix = action.fix;
        if (fix === undefined) return this.#chains.act(review, action);
        if (typeof fix !== "string" || fix === "") return fail("usage", "a fix is accepted with the token its preview gave");
        return this.#acceptFix(review, project, action.chain, fix);
      }
      case "withdraw_chain":
        return this.#chains.act(review, action);
      case "send_round":
      case "retry_round":
      case "send_sync":
      case "send_tighten":
        if (this.#store.local(id, "settings", "ownership") === "peer" && (action.kind === "send_round" || action.kind === "retry_round"))
          return fail("invalid_action", "This review is read-only. Copy your proposed feedback for the author.");
        if (this.privateRuntime && action.kind === "send_round") return this.#planBatch(review, project, action);
        return this.#rounds.act(review, project, action);
      case "ask_chain":
      case "retry_ask":
        return this.#asks.act(review, action);
      case "discuss_chain":
        return this.#disposables.act(review, action);
    }
  }

  /**
   * The user's start of a comment chain, with a request, with an Ask, which the chain's own thread answers, or with
   * Discuss in T3, which puts the words in as a plain comment and starts a disposable thread on them. It waits its turn
   * with their actions on the review.
   */
  converse(id: ReviewId, from: Words & (ChainFrom | { chain: ChainN })): Promise<Result<Said>> {
    return this.#inTurn(id, async () => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (!this.privateRuntime) return fail("unavailable", "Use the private runtime for anchored questions.");
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const peer = this.#store.local(id, "settings", "ownership") === "peer";
      if (peer && from.access === "change") return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      const words = peer ? { ...from, access: "read-only" as const } : from;
      const result = "chain" in words ? this.#conversations.say(review, words) : await this.#conversations.start(review, project, words);
      if (result.ok && result.data.route.kind === "change") await this.#rounds.noteRequests(review, project);
      return result;
    });
  }

  chatFile(id: ReviewId, key: string): Result<string> {
    const data = this.privateRuntime && this.#store.local<string>(id, "chat-bytes", key);
    return data ? ok(data) : fail("not_found", "This attachment is unavailable.");
  }

  /** Chat has no write authority. Only a separate window action can create a pending request. */
  chat(id: ReviewId, action: ChatAction): Promise<Result<null>> {
    return this.#inTurn(id, async () => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      const { review, project } = found;
      if (!this.privateRuntime) return fail("unavailable", "Chat needs the private runtime.");
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      if (action.kind !== "comment") return this.#learn.chat(review, action);
      if (this.#store.local(id, "settings", "ownership") === "peer") return fail("invalid_action", "Only the author can request changes here.");
      const { item, target, text } = action;
      const last = this.#learn.chats(review).find(thread => thread.item === item)?.turns.at(-1);
      if (!last?.answer || last.n !== action.turn || (item !== null && item !== target)) return fail("invalid_action", "Check the latest answer before adding a comment.");
      if (last.comment) return last.comment.item === target && last.comment.text === text
        ? ok(null) : fail("invalid_action", "That answer already has a comment.");
      const { git } = await this.#liveOf(review, project, true);
      if (git.kind !== "ok" || git.tipSha !== last.read?.tip || git.mergeBase !== last.read.base ||
          (item !== null && this.#store.item(id, item)?.revision !== last.itemRevision)) {
        return fail("invalid_action", "The comparison changed. Ask Chat to recheck the suggestion before adding it.");
      }
      const added = await this.#chains.start(review, project, {
        about: { kind: "item", item: target }, text, seen: { tip: git.tipSha, base: git.mergeBase },
      }, "request", chain => this.#learn.recordComment(id, item, last.n, { chain, text, item: target }));
      if (!added.ok) return added;
      await this.#rounds.noteRequests(review, project);
      return ok(null);
    });
  }

  openLearn(id: ReviewId, input: LearnStart): Promise<Result<{ learn: LearnN }>> {
    return this.#inTurn(id, async () => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      if (!this.privateRuntime) return fail("unavailable", "Use the private runtime to start a learning document.");
      return this.#learn.open(found.review, found.project, input);
    });
  }

  async learnList(id: ReviewId): Promise<Result<LearnView[]>> {
    const found = this.#found(id);
    if (!found) return this.#missing(id);
    return ok(this.#learn.list(found.review, await this.#liveUnlessSettled(found.review, found.project)));
  }

  async learn(id: ReviewId, n: LearnN, action?: LearnAction): Promise<Result<LearnView>> {
    const read = async (): Promise<Result<LearnView>> => {
      const found = this.#found(id);
      if (!found) return this.#missing(id);
      if (action) {
        if (!this.privateRuntime) return fail("unavailable", "Use the private runtime to update a learning document.");
        if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
        const result = this.#learn.act(found.review, n, action);
        if (!result.ok) return result;
      }
      const document = this.#learn.view(found.review, n, await this.#liveUnlessSettled(found.review, found.project));
      return document ? ok(document) : fail("not_found", "The learning document wasn’t found in this review.");
    };
    return action ? this.#inTurn(id, read) : read();
  }

  startChain(id: ReviewId, from: ChainFrom, kind: "request" | "ask" | "discuss"): Promise<Result<{ readonly chain: ChainN }>> {
    return this.#inTurn(id, async () => {
      const found = this.#found(id);
      if (found === null) return this.#missing(id);
      if (this.privateRuntime && kind === "discuss") return fail("invalid_action", "Use the conversation in Messages.");
      if (kind === "request" && this.#store.local(id, "settings", "ownership") === "peer")
        return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      const started = await this.#chains.start(found.review, found.project, from, kind === "discuss" ? "comment" : kind);
      if (started.ok && kind === "request") await this.#rounds.noteRequests(found.review, found.project);
      if (started.ok && kind === "ask") this.#asks.deliver(id, started.data.chain);
      if (started.ok && kind === "discuss") this.#disposables.begin(id, started.data.chain);
      return started;
    });
  }

  /** The user's start of a dive, from a selection on an item page. It waits its turn with their actions on the review. */
  startDive(id: ReviewId, from: DiveFrom): Promise<Result<{ readonly dive: DiveN }>> {
    return this.#inTurn(id, async () => {
      const found = this.#found(id);
      if (this.privateRuntime) return fail("invalid_action", "Use Learn to explain a selection in this review.");
      return found === null ? this.#missing(id) : this.#dives.start(found.review, found.project, from);
    });
  }

  /**
   * Deletes a settled review for good: every row it has, then each image its words named that no other review's words
   * name, as a row and as a file. It waits its turn behind the user's actions on the review, so a settle sent just before it
   * counts. Git and T3 are never touched, and the review's project stays.
   */
  deleteReview(id: ReviewId): Promise<Result<{ readonly deleted: ReviewId }>> {
    return this.#inTurn(id, async () => {
      const review = this.#store.review(id);
      if (review === null) return this.#missing(id);
      if (review.settledAt === null) return fail("invalid_action", "Only a settled review can be deleted. Settle it first.");
      const named = (contents: readonly ItemContent<StoredImage>[]): Set<BlobHash> => new Set(contents.flatMap(imagesOf).map((image) => image.blob));
      const unused = this.#store.transaction(() => {
        const mine = named(this.#store.revisionContents(id));
        this.#store.deleteReview(id);
        this.#recentApprovals.delete(id);
        this.#adapt?.forget(id);
        const kept = named(this.#store.revisionContents(null));
        const gone = [...mine].filter((hash) => !kept.has(hash));
        for (const hash of gone) this.#store.deleteBlob(hash);
        return gone;
      });
      for (const hash of unused) {
        try {
          rmSync(this.#blobFile(hash), { force: true });
        } catch (e) {
          this.#log(`couldn't remove the image file ${hash} of the deleted review ${id}: ${reason(e)}`);
        }
      }
      this.#live.delete(id);
      this.#watched.delete(id);
      this.#invalidateRead(id);
      this.#signatures.delete(id);
      for (const key of [...this.#contents.keys()]) if (key.startsWith(`${id}\0`)) this.#contents.delete(key);
      this.#emit({ kind: "reviews" });
      return ok({ deleted: id });
    });
  }

  // ---- what an agent asks ----

  /** Reviews in the project a folder is in, or every review when no folder is given. */
  async listReviews(path: string | null): Promise<Result<ReviewListing[]>> {
    const all = await this.list();
    if (!all.ok || path === null) return all;
    const repo = existsSync(path) ? await this.#git.repoOf(path) : null;
    if (repo === null) return fail("not_found", `${path} is not inside a git repository`);
    const project = projectIdOf(repo.gitDir);
    return ok(all.data.filter((r) => r.projectId === project));
  }

  async context(id: ReviewId, asked: { thread: ThreadId | null; item: ItemId | null }): Promise<Result<AgentContext>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const { review, project } = found;
    const live = await this.#liveUnlessSettled(review, project, true);
    const items = this.#items(id);
    const caller = this.#caller(id, asked.thread);
    // A dive's thread reads the dive's item, and a chain's Ask or disposable thread the chain's.
    const row = caller.kind === "author" || caller.kind === "thread" ? caller.row : null;
    const diveRow = caller.kind === "dive" ? caller.row : null;
    const chainRow = caller.kind === "ask" || caller.kind === "disposable" ? caller.chain : null;
    const chainItem = chainRow === null || chainRow.anchor.kind === "review" ? null : chainRow.anchor.item;
    const itemId = asked.item ?? row?.item ?? diveRow?.item ?? chainItem;
    const loaded = itemId === null ? null : (items.find((i) => i.row.id === itemId) ?? null);
    if (asked.item !== null && loaded === null) return fail("not_found", `review ${id} has no item ${asked.item}`);
    // The calling thread's own item may have been removed since it started. The thread still gets its context, so its
    // agent learns the thread is closed, or the review settled, and that there is no item left to rewrite.
    const itemGone = itemId !== null && loaded === null;
    const dive = diveRow === null ? null : this.#dives.agentDive(diveRow, live, items.find((i) => i.row.id === diveRow.item)?.content ?? null);
    const listed = await this.#agentItems(id, project, live, items);
    const toSync = syncOf(items, listed, live);
    const contents = contentsOf(items);
    const rounds = row === null ? null : this.#rounds.forAuthor(review, row.n, contents, { sync: toSync, tighten: () => this.#tightenWork(id, items) ?? { items: [], hasPath: false, pr: "missing" } });
    const ask = caller.kind === "ask" ? this.#asks.agentAsk(caller.chain, live, contents) : null;
    const discuss = caller.kind === "disposable" ? this.#disposables.agentDiscuss(caller.chain, live, contents) : null;
    const byPath = new Map(live.files.map((f) => [f.path, f]));
    const thread: AgentThread | null =
      row === null
        ? null
        : {
            n: row.n,
            scope: scopeOf(row),
            mode: row.mode,
            branch: row.mode === "worktree" ? row.branch : review.tip,
            message: row.message,
            closed: row.state === "closed",
            settles: row.settles,
            roundsSent: this.#rounds.sentAny(id, row.n),
            author: caller.kind === "author",
          };
    const { todo, next } = contextTurn(id, caller.kind, {
      settled: review.settledAt !== null,
      itemGone,
      rounds,
      ask,
      dive,
      item: loaded?.row.id ?? null,
      thread: thread === null ? null : { scope: thread.scope, roundsSent: thread.roundsSent, settles: thread.settles },
      tip: review.tip,
      hasPath: readingPath(
        this.#store.path(id),
        listed.map((i) => i.id),
      ) !== null,
      pr: prStanding(this.#store.pr(id)),
      behind: listed.flatMap((item) => (item.freshness === "behind" ? [item.id] : [])),
    });
    return ok({
      review,
      repoPath: project.repoPath,
      git: live.git,
      chapters: this.#store.chapters(id),
      items: listed,
      path: readingPath(
        this.#store.path(id),
        listed.map((i) => i.id),
      ),
      thread,
      item:
        loaded === null
          ? null
          : {
              id: loaded.row.id,
              title: loaded.content.title,
              chapter: loaded.content.chapter,
              freshness: listed.find((l) => l.id === loaded.row.id)?.freshness ?? "unknown",
              files: loaded.content.files.map((path) => ({ path, change: byPath.get(path) ?? null })),
            },
      uncovered: toSync.uncovered,
      tipCheckout: live.tipCheckout,
      todo,
      next,
      dive,
      rounds,
      ask,
      discuss,
    });
  }

  /** Which kind of thread an agent command comes from. A T3 thread is at most one kind, since each kind's id is its own. */
  #caller(id: ReviewId, thread: ThreadId | null): CallerOf {
    if (thread === null) return { kind: "unknown" };
    const row = this.#store.threadByT3(id, thread);
    if (row !== null) return { kind: this.#store.author(id) === row.n ? "author" : "thread", row };
    const dive = this.#store.diveByT3(id, thread);
    if (dive !== null) return { kind: "dive", row: dive };
    const ask = this.#asks.chainOf(id, thread);
    if (ask !== null) return { kind: "ask", chain: ask };
    const discuss = this.#disposables.chainOf(id, thread);
    return discuss === null ? { kind: "unknown" } : { kind: "disposable", chain: discuss };
  }

  /** `CALLS`' refusal of `caller` for `command` at this point, before a settled review's refusal or after it, or null. */
  #refused(command: AgentCommand, caller: CallerOf, beforeSettled: boolean): ReturnType<typeof fail> | null {
    const message = callRefusal(command, caller.kind, beforeSettled);
    return message === null ? null : fail("invalid_action", message);
  }

  /** Each item with its freshness. Freshness is all an agent is told of an item's standing, so the threads are read as stored and git is asked nothing about how a branch reads. */
  async #agentItems(id: ReviewId, project: ProjectRow, live: Live, items: readonly Loaded[]): Promise<AgentContext["items"][number][]> {
    const threads = this.#store.threads(id);
    const listed: AgentContext["items"][number][] = [];
    for (const item of items) {
      const tipRev = live.tipBlobs === null ? null : fingerprint(item.content.files, live.tipBlobs);
      listed.push({ id: item.row.id, chapter: item.content.chapter, title: item.content.title, freshness: await this.#freshness(project.repoPath, live, threads, item, tipRev) });
    }
    return listed;
  }

  /** What a sync round asks for, from a reading of git. It says why while git can't be read, and both lists are empty. */
  async #syncWork(id: ReviewId, project: ProjectRow, live: Live, items: readonly Loaded[]): Promise<SyncWork> {
    return syncOf(items, await this.#agentItems(id, project, live, items), live);
  }

  /** What a tighten round asks for, from the stored words alone. Null while the review has no items. */
  #tightenWork(id: ReviewId, items: readonly Loaded[]): TightenWork | null {
    if (items.length === 0) return null;
    return {
      items: items.filter(({ row, content }) => voiceIssues(content, `items/${row.id}/item.json`).length > 0).map(({ row }) => row.id),
      hasPath: readingPath(
        this.#store.path(id),
        items.map((item) => item.row.id),
      ) !== null,
      pr: prStanding(this.#store.pr(id)),
    };
  }

  /**
   * `review reply`: the author answers a chain, and learns what the round still needs. Git is read for the items behind
   * the code only once no chain owes a reply, since until then the replies come first.
   */
  async reply(id: ReviewId, input: { thread: ThreadId | null; chain: ChainN; text: string; assignment?: number; outcome?: ReplyOutcome }): Promise<Result<ReplyResult>> {
    const caller = this.#caller(id, input.thread);
    const refused = this.#refused("reply", caller, true);
    if (refused !== null) return refused;
    if (caller.kind === "ask") {
      if (input.assignment != null || input.outcome != null) return fail("invalid_action", "Assignment details belong to a change request. Answer the question without those options.");
      const answered = this.#asks.reply(id, caller.chain, input);
      return answered.ok ? ok({ chain: input.chain, warnings: answered.data.warnings, left: { kind: "ask" } }) : answered;
    }
    const replied = this.#rounds.reply(id, input);
    if (!replied.ok) return replied;
    const { review, warnings, owed } = replied.data;
    const done = { chain: input.chain, warnings };
    if (owed.length > 0) return ok({ ...done, left: { kind: "owed", chains: owed, ...(replied.data.assignment == null ? {} : { assignment: replied.data.assignment }) } });
    const project = this.#store.project(review.projectId);
    if (project === null) return this.#missing(id);
    const listed = await this.#agentItems(id, project, await this.#liveUnlessSettled(review, project, true), this.#items(id));
    const behind = listed.flatMap((item) => (item.freshness === "behind" ? [item.id] : []));
    return ok({ ...done, left: behind.length > 0 ? { kind: "behind", items: behind } : { kind: "finished" } });
  }

  /** `review ask`: a dive's agent asks the user a question. It waits in no queue. */
  ask(id: ReviewId, input: { thread: ThreadId | null; question: string; options: readonly string[] }): Result<AskResult> {
    if (this.privateRuntime) return fail("invalid_action", "Use Learn for questions about a selection.");
    return this.#refused("ask", this.#caller(id, input.thread), true) ?? this.#dives.ask(id, input);
  }

  /** `review dive`: a dive's agent lands its answer. It waits in no queue. */
  landDive(id: ReviewId, input: { thread: ThreadId | null; text: string }): Promise<Result<DiveResult>> {
    if (this.privateRuntime) return Promise.resolve(fail("invalid_action", "Use Learn for explanations in this review."));
    const refused = this.#refused("dive", this.#caller(id, input.thread), true);
    return refused !== null ? Promise.resolve(refused) : this.#dives.land(id, input);
  }

  async pull(id: ReviewId, only: readonly ItemId[]): Promise<Result<PullResult>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const items = this.#items(id);
    const unknown = only.filter((item) => !items.some((i) => i.row.id === item));
    if (unknown.length > 0) return fail("not_found", `review ${id} has no item ${unknown.join(", ")}`);
    const picked = only.length === 0 ? items : items.filter((i) => only.includes(i.row.id));
    const order = items.map((i) => i.row.id);
    return ok({
      files: emitWorkingCopy({
        review: found.review,
        chapters: this.#store.chapters(id),
        order,
        // The groups as they read now, so a copy pulled after an item was removed commits as it is. A commit of them
        // unchanged leaves the stored order alone.
        path: readingPath(this.#store.path(id), order)?.groups ?? null,
        pr: this.#store.pr(id),
        guide: this.#store.local<ReviewGuide>(id, "settings", "guide"),
        items: picked.map((i) => ({ id: i.row.id, content: i.content })),
      }),
      items: picked.map((i) => i.row.id),
    });
  }

  validate(id: ReviewId, input: CommitInput): Promise<Result<CommitResult>> {
    return this.#commit(id, input, false);
  }
  commit(id: ReviewId, input: CommitInput): Promise<Result<CommitResult>> {
    return this.#commit(id, input, true);
  }

  /** An issue for each image a parsed working copy names that isn't stored. */
  #missingImages(parsed: ParsedCopy): Issue[] {
    return parsed.blobs.filter((hash) => !this.#hasBlob(hash)).map((hash) => issue("missing_image", `image ${hash} was named but never uploaded; run the commit again`));
  }

  /**
   * The issues a parsed working copy still has once the store is consulted: images not uploaded, chapters that go while
   * an item stays in them, and a reading order that names an item the review won't have. `items` are the ones it will
   * have: the stored ones and the ones the copy adds.
   */
  #storeIssues(parsed: ParsedCopy, staying: readonly Loaded[], items: ReadonlySet<ItemId>): Issue[] {
    const issues = this.#missingImages(parsed);
    const chapters = new Set<number>(parsed.chapters.map((c) => c.n));
    for (const { row, content } of staying) {
      if (!chapters.has(content.chapter)) {
        issues.push(issue("unknown_chapter", `chapter ${content.chapter} still holds item ${row.id}; keep the chapter, or move or remove the item first`, { file: "review.json", pointer: "/chapters" }));
      }
    }
    (parsed.path ?? []).forEach((group, g) =>
      group.items.forEach((item, i) => {
        if (!items.has(item)) issues.push(issue("invalid_path", `the review has no item ${item}, and this working copy adds none; name an item the review has, or take it out`, { file: MANIFEST_FILE, pointer: `/path/${g}/items/${i}` }));
      }),
    );
    return issues;
  }

  async #commit(id: ReviewId, input: CommitInput, write: boolean): Promise<Result<CommitResult>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const { review, project } = found;
    const caller = this.#caller(id, input.thread);
    const command = write ? "commit" : "validate";
    const refused = this.#refused(command, caller, true) ?? (review.settledAt !== null ? fail("invalid_action", SETTLED_TO_AGENT) : this.#refused(command, caller, false));
    if (refused !== null) return refused;
    const parsed = parseWorkingCopy(input.files, id);
    if (!parsed.ok) return { ok: false, error: { code: "validation_failed", message: `${parsed.issues.length} problem${parsed.issues.length === 1 ? "" : "s"} in the working copy`, issues: parsed.issues } };
    const copy = parsed.value;
    const existing = this.#items(id);
    const byId = new Map(existing.map((i) => [i.row.id, i]));
    const inCopy = new Set(copy.items.map((i) => i.id));
    const checks = new Map(copy.items.map((item) => [item.id, itemChecks(item.content, `items/${item.id}/item.json`, !byId.has(item.id))]));
    const issues = [...this.#storeIssues(copy, existing.filter((i) => !inCopy.has(i.row.id)), new Set([...byId.keys(), ...inCopy])), ...[...checks.values()].flat().filter((i) => i.severity === "error")];
    if (issues.length > 0) return { ok: false, error: { code: "validation_failed", message: `${issues.length} problem${issues.length === 1 ? "" : "s"} in the working copy`, issues } };

    const live = await this.#liveOf(review, project, true);
    const thread = input.thread === null ? null : this.#store.threadByT3(id, input.thread);
    const owes = thread === null ? null : this.#rounds.owes(review, thread.n);
    const stampOf = (item: ItemId, changed: boolean, sameFiles: boolean) =>
      commitStamp({ changed, sameFiles, ownItem: thread?.item === item, alone: copy.items.length === 1 }, thread === null || owes === null ? null : { purpose: thread.purpose, author: caller.kind === "author", owes });
    // The words describe the code the agent was looking at: its own branch for a worktree thread, else the tip.
    const branchSha = thread !== null && thread.mode === "worktree" && thread.branch !== null ? (live.heads.get(thread.branch) ?? null) : null;
    const describedAt = branchSha ?? (live.git.kind === "ok" ? live.git.tipSha : null);
    // A pull after a rebase may still contain an old citation. Preserve it as
    // historical evidence, but require every new one to be in this comparison.
    const citations = copy.items.filter(i => i.content.whyCommit && i.content.whyCommit !== byId.get(i.id)?.content.whyCommit);
    if (citations.length) {
      if (live.git.kind !== "ok" || describedAt === null) return fail("git_unavailable", "Git must be available to check new citations in whyCommit.");
      const commits = await this.#git.comparisonCommits(project.repoPath, live.git.mergeBase, describedAt).catch(() => null);
      if (commits === null) return fail("git_unavailable", "Could not check the cited commits. Check the comparison or remove whyCommit.");
      const invalid = citations.flatMap(i => !i.content.whyCommit || commits.has(i.content.whyCommit) ? [] :
        [issue("invalid_item", "Cite a commit in the review comparison or remove whyCommit.", { file: `items/${i.id}/item.json`, pointer: "/whyCommit" })]);
      if (invalid.length) return { ok: false, error: { code: "validation_failed", message: "Check the commit sources for these reasons.", issues: invalid } };
    }
    let blobsAt: ReadonlyMap<string, string> | null = null;
    const changedPaths = new Set<string>(live.files.flatMap((f) => (f.from === null ? [f.path] : [f.path, f.from])));
    try {
      if (describedAt !== null) blobsAt = await this.#git.blobs(project.repoPath, describedAt);
    } catch {
      blobsAt = null;
    }
    try {
      if (branchSha !== null && live.git.kind === "ok") {
        const from = await this.#git.mergeBase(project.repoPath, live.git.tipSha, branchSha);
        if (from !== null) for (const f of await this.#git.changes(project.repoPath, from, branchSha)) changedPaths.add(f.path);
      }
    } catch {
      // What the branch changes only feeds a warning, which then goes by the review's own diff. The words keep their fingerprint.
    }
    // The user may have settled the review while git answered, and deleted it after. Nothing below waits, so what holds here
    // holds through the write.
    const now = this.#store.review(id);
    if (now === null) return this.#missing(id);
    if (now.settledAt !== null) return fail("invalid_action", SETTLED_TO_AGENT);
    // The delete of another review in that wait may have removed an image this commit names, when only that review's
    // words named it. The agent's next commit finds it missing and uploads it again.
    const removed = this.#missingImages(copy);
    if (removed.length > 0) return { ok: false, error: { code: "validation_failed", message: `${removed.length} problem${removed.length === 1 ? "" : "s"} in the working copy`, issues: removed } };

    const created: ItemId[] = [];
    const changed: ItemId[] = [];
    const restamped: { item: ItemId; n: number; rev: string }[] = [];
    let unchanged = 0;
    const lastGuide = this.#store.local<ReviewGuide>(id, "settings", "guide");
    const guide = copy.guide ?? lastGuide;
    const guideChanged = copy.guide !== null && JSON.stringify(lastGuide) !== JSON.stringify(copy.guide);
    const guideChecks = guide ? guideIssues(guide, new Set([...byId.keys(), ...inCopy]), new Set([
      ...live.tipBlobs?.keys() ?? [], ...live.files.flatMap(f => f.from ? [f.from, f.path] : [f.path]),
    ])) : [];
    const invalid = guideChecks.filter((issue) => issue.severity === "error");
    if (invalid.length) return { ok: false, error: { code: "validation_failed", message: "Correct the shared explanations before saving.", issues: invalid } };
    const warnings: Issue[] = [...copy.warnings, ...guideChecks];
    for (const item of copy.items) {
      const file = `items/${item.id}/item.json`;
      const before = byId.get(item.id);
      const rev = blobsAt === null ? null : fingerprint(item.content.files, blobsAt);
      if (before === undefined) created.push(item.id);
      else if (before.row.hash !== item.hash) changed.push(item.id);
      else {
        unchanged += 1;
        if (stampOf(item.id, false, true) === "stamp" && rev !== null && before.row.describedRev !== rev) restamped.push({ item: item.id, n: before.row.revision, rev });
        continue;
      }
      // An item the commit leaves as it was is not asked for its why or its evidence again.
      warnings.push(...(checks.get(item.id) ?? []).filter((i) => i.severity === "warning"));
      if (live.git.kind === "ok") {
        const strangers = item.content.files.filter((path) => !changedPaths.has(path));
        if (strangers.length > 0) {
          warnings.push(issue("file_not_in_diff", `the review's diff doesn't change ${strangers.slice(0, 5).join(", ")}${strangers.length > 5 ? ` and ${strangers.length - 5} more` : ""}`, { file, pointer: "/files", severity: "warning" }));
        }
      }
      if (thread !== null && thread.item !== null && thread.item !== item.id) {
        warnings.push(issue("out_of_scope", `thread ${thread.n} was started on ${thread.item}; this commit also rewrites ${item.id}`, { file, severity: "warning" }));
      }
    }
    const storedChapters = this.#store.chapters(id);
    const chapters = JSON.stringify(storedChapters) !== JSON.stringify(copy.chapters);
    if (existing.length === 0 && copy.items.length === 0) warnings.push(issue("empty_review", "the review has no items yet, and this working copy adds none", { severity: "warning" }));
    // The reading order after this commit. A copy that gives none leaves the stored one as it is. So does a copy that
    // gives back what a pull writes now, which leaves out a removed item the stored one still names, so that the item
    // is back in its group when it is written again. An empty one clears it.
    const storedPath = this.#store.path(id);
    const given = copy.path;
    const pulled = readingPath(
      storedPath,
      existing.map((i) => i.row.id),
    );
    const nextPath = given === null || JSON.stringify(given) === JSON.stringify(pulled?.groups ?? null) ? storedPath : given.length === 0 ? null : given;
    const path = JSON.stringify(nextPath) !== JSON.stringify(storedPath);
    warnings.push(...unplacedWarnings(nextPath, [...existing.map((i) => i.row.id), ...created]));
    // A copy that leaves the description out keeps the stored one.
    const storedPr = this.#store.pr(id);
    const pr = copy.pr !== null && JSON.stringify(copy.pr) !== JSON.stringify(storedPr);
    warnings.push(...noPrWarnings(copy.pr ?? storedPr, existing.length + created.length));
    const result: CommitResult = { created, changed, unchanged, chapters, path, pr, warnings, sync: null };
    if (!write) return ok(result);

    // The items' own order: what review.json lists, then every other item as it was, then new ones it didn't place.
    const all = new Set<ItemId>([...existing.map((i) => i.row.id), ...created]);
    const listed = copy.order.filter((item) => all.has(item));
    const placed = new Set(listed);
    const order = [
      ...listed,
      ...[...existing].sort((a, b) => a.row.position - b.row.position).map((i) => i.row.id).filter((item) => !placed.has(item)),
      ...[...created].sort().filter((item) => !placed.has(item)),
    ];
    const position = new Map(order.map((item, index) => [item, index]));
    const reorder = listed.length > 0 || created.length > 0;
    const at = this.#at();
    const settles = thread !== null && thread.settles && thread.state !== "closed" && thread.item !== null && copy.items.some((i) => i.id === thread.item);
    const describedRev = (item: ParsedItem): string | null => {
      const before = byId.get(item.id);
      if (before !== undefined && stampOf(item.id, true, sameFiles(before.content.files, item.content.files)) === "keep") return before.row.describedRev;
      return blobsAt === null ? null : fingerprint(item.content.files, blobsAt);
    };
    this.#store.transaction(() => {
      if (chapters) this.#store.replaceChapters(id, copy.chapters);
      if (path) this.#store.setPath(id, nextPath);
      if (pr && copy.pr !== null) {
        this.#store.setPr(id, copy.pr);
        this.#store.setLocal(id, "settings", "prComparison", digest(live.git));
      }
      if (copy.guide !== null) this.#store.setLocal(id, "settings", "guide", copy.guide);
      for (const item of copy.items) {
        if (!created.includes(item.id) && !changed.includes(item.id)) continue;
        this.#store.writeRevision({
          review: id,
          item: item.id,
          position: position.get(item.id) ?? order.length,
          hash: item.hash,
          content: item.content,
          describedRev: describedRev(item),
          threadN: thread?.n ?? null,
          note: input.note === null || input.note.trim() === "" ? null : input.note.trim().slice(0, NOTE_MAX),
          at,
        });
      }
      for (const r of restamped) this.#store.restamp(id, r.item, r.n, r.rev);
      if (reorder) for (const i of existing) if (position.get(i.row.id) !== i.row.position) this.#store.setPosition(id, i.row.id, position.get(i.row.id) ?? i.row.position);
      if (thread !== null && (created.length > 0 || changed.length > 0 || restamped.length > 0)) this.#store.updateThread(id, thread.n, { activeAt: at });
      // An earlier version's Update all started such a thread to rewrite its item, and nobody reads it, so the commit that writes the item is its end.
      if (settles) this.#store.updateThread(id, thread.n, { state: "closed", closedAt: at });
    });
    if (created.length > 0 || changed.length > 0 || chapters || path || pr || guideChanged || restamped.length > 0 || reorder || settles) this.#changed(id);
    // The author of a sync round learns what is left, so it knows when to stop. The tip's reading from before the write still holds.
    if (owes?.sync !== true) return ok(result);
    return ok({ ...result, sync: await this.#syncWork(id, project, live, this.#items(id)) });
  }

  async remove(id: ReviewId, input: { thread: ThreadId | null; items: readonly ItemId[] }): Promise<Result<{ readonly removed: readonly ItemId[] }>> {
    const found = this.#found(id);
    if (found === null) return this.#missing(id);
    const caller = this.#caller(id, input.thread);
    const refused = this.#refused("remove", caller, true) ?? (found.review.settledAt !== null ? fail("invalid_action", SETTLED_TO_AGENT) : this.#refused("remove", caller, false));
    if (refused !== null) return refused;
    const unknown = input.items.filter((item) => this.#store.item(id, item) === null);
    if (unknown.length > 0) return fail("not_found", `review ${id} has no item ${unknown.join(", ")}`);
    const at = this.#at();
    const dropped = this.#store.transaction(() => {
      for (const item of input.items) this.#store.deleteItem(id, item);
      const guide = this.#store.local<ReviewGuide>(id, "settings", "guide");
      if (guide?.explainers || guide?.attentionItems) this.#store.setLocal(id, "settings", "guide", { ...guide,
        attentionItems: guide.attentionItems?.filter(item => !input.items.includes(item)),
        explainers: guide.explainers?.map(e => ({ ...e, items: e.items.filter(item => !input.items.includes(item)) })),
      });
      // A thread about an item that is gone has nothing left to show under.
      for (const t of this.#store.threads(id)) {
        if (t.item !== null && input.items.includes(t.item) && t.state !== "closed") this.#store.updateThread(id, t.n, { state: "closed", closedAt: at });
      }
      this.#chains.itemsRemoved(id, input.items, at);
      // Neither has a dive. One in progress is dropped, and a landed one goes with its item.
      return this.#dives.itemsRemoved(id, input.items, at);
    });
    this.#dives.dropped(dropped);
    this.#changed(id);
    return ok({ removed: input.items });
  }

  // ---- images ----

  #blobFile(hash: BlobHash): string {
    return join(this.#blobsDir, hash);
  }
  #hasBlob(hash: BlobHash): boolean {
    return this.#store.blob(hash) !== null && existsSync(this.#blobFile(hash));
  }

  missingBlobs(hashes: readonly string[]): Result<{ readonly missing: readonly BlobHash[] }> {
    const missing: BlobHash[] = [];
    for (const raw of hashes) {
      const hash = parseBlobHash(raw);
      if (hash === null) return fail("usage", `"${raw}" is not an image hash`);
      if (!this.#hasBlob(hash)) missing.push(hash);
    }
    return ok({ missing });
  }

  putBlob(hash: BlobHash, mime: string, bytes: Buffer): Result<{ readonly hash: BlobHash }> {
    if (!IMAGE_MIMES.has(mime)) return fail("usage", `${mime || "no content-type"} is not an image type the review keeps (png, webp, jpeg, gif, svg)`);
    if (bytes.length === 0 || bytes.length > BLOB_MAX_BYTES) return fail("usage", `an image is 1 byte to ${BLOB_MAX_BYTES / 1024 / 1024} MB`);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) return fail("usage", "the bytes sent don't hash to the name they were sent under");
    if (!this.#hasBlob(hash)) {
      const file = this.#blobFile(hash);
      writeFileSync(`${file}.${process.pid}.tmp`, bytes);
      renameSync(`${file}.${process.pid}.tmp`, file);
      this.#store.insertBlob(hash, mime, bytes.length, this.#at());
    }
    return ok({ hash });
  }

  readBlob(hash: BlobHash): { readonly mime: string; readonly bytes: Buffer } | null {
    const row = this.#store.blob(hash);
    if (row === null) return null;
    try {
      return { mime: row.mime, bytes: readFileSync(this.#blobFile(hash)) };
    } catch {
      return null;
    }
  }

  // ---- import ----

  /**
   * A whole review from a guide published before the app existed. It only ever makes a new review. An approval comes
   * over with the fingerprint of the commit the guide was written against, so code that has moved since shows as changed.
   */
  async importReview(input: ImportInput): Promise<Result<ImportResult>> {
    // The refs needn't resolve: a guide is worth reading even where its branches have gone.
    const prepared = await this.#prepare(input, false);
    if (!prepared.ok) return prepared;
    const { project, title } = prepared.data;
    const parsed = parseWorkingCopy(input.files, null);
    if (!parsed.ok) return { ok: false, error: { code: "validation_failed", message: `${parsed.issues.length} problem${parsed.issues.length === 1 ? "" : "s"} in the guide`, issues: parsed.issues } };
    const copy = parsed.value;
    const ids = new Set(copy.items.map((i) => i.id));
    const issues = this.#storeIssues(copy, [], ids);
    if (issues.length > 0) return { ok: false, error: { code: "validation_failed", message: `${issues.length} problem${issues.length === 1 ? "" : "s"} in the guide`, issues } };
    // Every note comes in as a chain about its whole item: a Needs change note as a request in the open round, and any
    // other as a plain comment, so no words the user wrote are lost.
    const notes: { readonly item: ItemId; readonly kind: "request" | "comment"; readonly text: string }[] = [];
    for (const verdict of input.verdicts) {
      const text = verdict.note.trim();
      if (text === "" || !ids.has(verdict.item)) continue;
      const kind = verdict.state === "changes" ? "request" : "comment";
      if (text.length > WORDS_MAX) {
        const what = kind === "request" ? "Needs change note" : "note";
        return fail("usage", `the ${what} on item ${verdict.item} is ${text.length.toLocaleString("en-GB")} characters, and a ${kind} is at most ${WORDS_MAX.toLocaleString("en-GB")}`);
      }
      notes.push({ item: verdict.item, kind, text });
    }

    const review: ReviewSummary = { id: newReviewId(), projectId: project.id, title, base: input.base, tip: input.tip, createdAt: this.#at(), settledAt: null };
    const repo = project.repoPath;
    let blobsAt: ReadonlyMap<string, string> | null = null;
    try {
      const commit = (input.describedAt === null ? null : await this.#git.resolve(repo, input.describedAt)) ?? (await this.#git.resolve(repo, input.tip));
      if (commit !== null) blobsAt = await this.#git.blobs(repo, commit);
    } catch {
      blobsAt = null;
    }
    // The delete of a review in that wait may have removed an image this guide names, when only that review's words
    // named it. Nothing below waits, so an image found here is there through the write.
    const removed = this.#missingImages(copy);
    if (removed.length > 0) return { ok: false, error: { code: "validation_failed", message: `${removed.length} problem${removed.length === 1 ? "" : "s"} in the guide`, issues: removed } };
    const listed = copy.order.filter((item) => ids.has(item));
    const order = [...listed, ...copy.items.map((i) => i.id).filter((item) => !listed.includes(item))];
    const path = copy.path === null || copy.path.length === 0 ? null : copy.path;
    const position = new Map(order.map((item, index) => [item, index]));
    const files = new Map(copy.items.map((i) => [i.id, i.content.files]));
    let approved = 0;
    const at = review.createdAt;
    this.#store.transaction(() => {
      this.#store.insertReview(review);
      this.#store.replaceChapters(review.id, copy.chapters);
      this.#store.setPath(review.id, path);
      if (copy.pr !== null) this.#store.setPr(review.id, copy.pr);
      if (copy.guide != null) this.#store.setLocal(review.id, "settings", "guide", copy.guide);
      for (const item of copy.items) {
        this.#store.writeRevision({
          review: review.id,
          item: item.id,
          position: position.get(item.id) ?? 0,
          hash: item.hash,
          content: item.content,
          describedRev: blobsAt === null ? null : fingerprint(item.content.files, blobsAt),
          threadN: null,
          note: "Imported from the published guide",
          at,
        });
      }
      for (const verdict of input.verdicts) {
        const itemFiles = files.get(verdict.item);
        if (itemFiles === undefined || verdict.state !== "approved") continue;
        this.#store.setVerdict(review.id, verdict.item, blobsAt === null ? null : fingerprint(itemFiles, blobsAt), at);
        approved += 1;
      }
      for (const note of notes) this.#store.insertChain(review.id, { kind: "item", item: note.item }, { kind: note.kind, text: note.text }, at);
    });
    this.#changed(review.id);
    return ok({ review, items: copy.items.length, approved, requests: notes.filter((n) => n.kind === "request").length, comments: notes.filter((n) => n.kind === "comment").length, warnings: [...copy.warnings, ...unplacedWarnings(path, order), ...noPrWarnings(copy.pr, copy.items.length)] });
  }
}
