/**
 * What the verification service shows and accepts. Every type here is plain JSON and the file imports types only, so the
 * renderer can read it with a type-only import.
 */
import type { AgentChoice, ChainN, ItemId, PrDescription, ReviewId, RoundN, ThreadN } from "../types";

/** The checkout a review is verified in, and the branch and full commit id the review shows for its tip. */
export type VerificationTarget = { readonly id: ReviewId; readonly folder: string; readonly branch: string; readonly head: string };

// ---- what was run ----

/** The code one run started from. `inputs` is a digest of every uncommitted file's content, so equal revisions hold equal code. */
export type Revision = {
  readonly folder: string;
  readonly branch: string;
  readonly head: string;
  readonly inputs: string;
  /** How many files differed from the commit. Zero means the run tested exactly `head`. */
  readonly uncommitted: number;
};

export type CheckoutView =
  /** `reason` is why nothing can run here, such as a checkout that is at another commit than the review. Null when it can. */
  | { readonly kind: "ok"; readonly revision: Revision; readonly reason: string | null }
  | { readonly kind: "unavailable"; readonly reason: string };

// ---- what can be run ----

export type Purpose = "test" | "service";

/** One command, exactly as the shell gets it. Hooks run in order, and a failure stops the ones after it. */
export type PlanStep = { readonly role: "pre" | "main" | "post"; readonly name: string; readonly command: string };

export type PlanSource =
  | { readonly kind: "project"; readonly previewUrl: string }
  | { readonly kind: "t3"; readonly previewUrl: string; readonly state: "committed" | "modified" | "untracked" }
  /** `state` says whether the manifest that names the command is the committed one. */
  | { readonly kind: "manifest"; readonly file: "package.json"; readonly digest: string; readonly state: "committed" | "modified" | "untracked" }
  /** The project has no manifest, so the app offers Node's own test runner for the test files it has. */
  | { readonly kind: "built-in"; readonly testFiles: number };

/** A command the user can consent to. Nothing runs without the `token` of the plan they were shown. */
export type RunPlan = {
  /** The script's name, or `node --test` for the built-in one. */
  readonly id: string;
  readonly purpose: Purpose;
  /** The one to offer first. For tests, the one that must pass before a review is ready. */
  readonly primary: boolean;
  readonly steps: readonly PlanStep[];
  readonly source: PlanSource;
  readonly folder: string;
  /** Variables the app sets. `PORT` is `<dynamic>`, or says what happens when the project's usual port is taken. */
  readonly sets: Readonly<Record<string, string>>;
  /** Names of the variables passed on from the app's own environment. No others are. */
  readonly inherits: readonly string[];
  /** Bound to the review, checkout, commit, uncommitted content and commands. It stops being accepted when any of them changes. Null when nothing can run. */
  readonly token: string | null;
};

// ---- tests ----

export type TestOutcome =
  | "passed"
  | "failed"
  /** The command succeeded but reported that it ran no tests. */
  | "empty"
  | "timed_out"
  /** The user stopped it. */
  | "stopped"
  /** The app closed before it finished. */
  | "interrupted";

export type TestRun = {
  readonly id: string;
  readonly plan: string;
  readonly steps: readonly PlanStep[];
  readonly revision: Revision;
  /** `running` while `finishedAt` is null. */
  readonly outcome: "running" | TestOutcome;
  readonly exitCode: number | null;
  /** Why a run that didn't pass ended, in one line. */
  readonly detail: string | null;
  /** The checkout changed while the tests ran, so the result vouches for no revision. */
  readonly changedDuringRun: boolean;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** The end of the output, with secrets and control codes removed. */
  readonly log: string;
};

export type StaleReason = "commit" | "branch" | "checkout" | "files" | "command" | "changed_during_run" | "unreadable";

/** A failure that no pass on a whole commit has answered since. */
export type UnresolvedFailure = {
  readonly run: string;
  readonly outcome: "failed" | "timed_out";
  readonly detail: string | null;
  /** The commit it ran on. */
  readonly head: string;
  readonly finishedAt: string | null;
};

/** Where one test command stands. An active run comes first, then one on the code as it is now, then the latest. */
export type TestStanding = {
  readonly plan: string;
  /** False for a command the project no longer offers. */
  readonly offered: boolean;
  /** It must pass on the commit the review shows. True exactly when `requiredBy` isn't null. */
  readonly required: boolean;
  /** `project` is the primary command, which can't be deselected. `reviewer` is one the user chose for this review. */
  readonly requiredBy: "project" | "reviewer" | null;
  /** Stays when a later run was stopped or passed only with uncommitted files, and whether or not the command is required. */
  readonly failure: UnresolvedFailure | null;
  readonly run: TestRun | null;
  /** Why `run` says nothing about the code as it is now. Empty when it does. */
  readonly stale: readonly StaleReason[];
  /**
   * The id of the command's newest run, whatever code it ran on, or null when it has none. `run` can be an older one.
   * A run of the command sends this back as `previous`, to say which run its user saw last.
   */
  readonly last: string | null;
};

// ---- the running application ----

/** The application listens on another port than `from`, the one its project names. `taken` says another program held that one when it started. */
export type ServiceMove = { readonly from: number; readonly taken: boolean };

export type ServiceState =
  | { readonly kind: "starting" }
  | {
      readonly kind: "ready";
      /** `http://127.0.0.1:<port>`, or `http://[::1]:<port>` for an application that listens only there. */
      readonly origin: string;
      readonly port: number;
      readonly readyAt: string;
      /** The page the app itself printed, or null. It is always on `origin`. */
      readonly printed: string | null;
      /** `network` means the app listens on every interface, not only this machine. `unknown` when the platform can't say. */
      readonly exposure: "loopback" | "network" | "unknown";
      /** Null when it is on the usual port, and for a project that names none. */
      readonly moved: ServiceMove | null;
    }
  | { readonly kind: "stopping" }
  | { readonly kind: "stopped"; readonly at: string }
  | { readonly kind: "failed"; readonly at: string; readonly reason: string; readonly exitCode: number | null };

/** What one GET of a page answered. Only `working` says that the page is there. */
export type RouteOutcome =
  | "working"
  /** The app answered with another address, such as its sign-in page. It was not followed. */
  | "redirected"
  | "not_found"
  /** Any other answer from 400 to 499. */
  | "rejected"
  | "error"
  /** The app's own processes didn't answer. */
  | "unreachable";

export type RouteCheck = {
  /** The page from the app's address on, with its parameters filled in. */
  readonly path: string;
  readonly url: string;
  readonly outcome: RouteOutcome;
  readonly status: number | null;
  /** The answer in one sentence. */
  readonly detail: string;
  readonly checkedAt: string;
  /** Why the app may have run other code than the review shows when it answered. */
  readonly stale: readonly StaleReason[];
};

export type ServiceFailure = {
  readonly run: string;
  readonly at: string;
  readonly reason: string;
  readonly cause: string | null;
  /** The commit it ran on. */
  readonly head: string;
};

/** Something the user can act on. `fix` is the action that may settle it, or null when only the project's code can. */
export type ServiceProblem = {
  readonly code: "failed" | "outdated" | "route" | "exposed";
  readonly message: string;
  readonly fix: "start" | "restart" | "check_route" | null;
  /** The page a `route` problem is about. */
  readonly path?: string;
};

export type ServiceView = {
  readonly run: string;
  readonly plan: string;
  readonly steps: readonly PlanStep[];
  readonly revision: Revision;
  readonly state: ServiceState;
  readonly startedAt: string;
  /** Why the app may be running other code than the review shows. */
  readonly stale: readonly StaleReason[];
  /** The first error in the output of an app that failed, which `log` may have dropped since. */
  readonly cause: string | null;
  /** The first failure of the runs before this one. It stays through restarts until one is ready. */
  readonly earlierFailure: ServiceFailure | null;
  /** The latest answer of each page asked for, newest first. Starting asks for the first. Empty unless the app is ready. */
  readonly checks: readonly RouteCheck[];
  /** The most pressing first. Empty when nothing is known to be wrong. */
  readonly problems: readonly ServiceProblem[];
  readonly log: string;
};

// ---- the whole view, and what the user does ----

export type VerificationView = {
  readonly target: VerificationTarget;
  readonly checkout: CheckoutView;
  readonly plans: readonly RunPlan[];
  /** Why no command is offered, when the manifest can't be used. */
  readonly planProblem: string | null;
  readonly projectProblem?: string;
  readonly environment?: import("./projects").ProjectEnvironment;
  readonly tests: readonly TestStanding[];
  /** The review's service since the app started, or null before its first. */
  readonly service: ServiceView | null;
};

export type VerificationAction =
  /**
   * `previous` is the command's last run as the user saw it (`last` in its standing), and null when they saw none. With
   * it, a run asked for again after it was started starts no second one.
   */
  | { readonly kind: "run_tests"; readonly plan: string; readonly token: string; readonly previous?: string | null }
  | { readonly kind: "stop_tests"; readonly run: string }
  /** Runs nothing. Saved with the review. Deselecting a command never clears a result that blocks. */
  | { readonly kind: "require_tests"; readonly plan: string; readonly required: boolean }
  | { readonly kind: "start_service"; readonly plan: string; readonly token: string }
  | { readonly kind: "stop_service"; readonly run: string }
  | { readonly kind: "restart_service"; readonly run: string; readonly plan: string; readonly token: string }
  /** Asks the running app for one page with a GET. */
  | { readonly kind: "check_route"; readonly run: string; readonly route: string; readonly params?: Readonly<Record<string, string>> };

// ---- readiness ----

export type BlockerCode =
  | "comparison_unavailable"
  | "nothing_to_review"
  | "item_unapproved"
  | "item_changed"
  | "item_check"
  | "dependency_check"
  | "item_parked"
  | "unexplained"
  | "file_unapproved"
  | "file_changed"
  | "conversation_open"
  | "conversation_working"
  | "conversation_waiting"
  | "round_open"
  | "thread_open"
  | "attention"
  | "work_open"
  | "tests_unavailable"
  | "tests_missing"
  | "tests_not_run"
  | "tests_running"
  | "tests_stale"
  | "tests_uncommitted"
  | "tests_failed";

/** Where the reviewer can check a piece of work or respond to it. */
export type WorkTarget =
  | { kind: "assignment"; id: number }
  | { kind: "session"; key: string }
  | { kind: "release"; operation: number; sessionKey?: string }
  | { kind: "agent" };

/** One fact that keeps a review from being complete, with what it is about. `key` is unique and steady. */
export type Blocker = {
  readonly key: string;
  readonly code: BlockerCode;
  readonly message: string;
  readonly item?: ItemId;
  readonly path?: string;
  readonly chain?: ChainN;
  readonly round?: RoundN;
  readonly thread?: ThreadN;
  readonly plan?: string;
  readonly target?: WorkTarget;
};

/** Work the review's own view doesn't show, such as an assignment that is still running. Listing it makes it a blocker. */
export type OpenWork = {
  readonly id: string;
  readonly title: string;
  readonly item?: ItemId;
  readonly target?: WorkTarget;
  readonly round?: RoundN;
};

/** A writer can hold this particular checkout for a different review. */
export type CheckoutHold = OpenWork & { readonly otherReview?: ReviewId };

export type Readiness = { readonly ready: boolean; readonly blockers: readonly Blocker[] };

// ---- links into the running application ----

export type RouteLink =
  | { readonly kind: "ok"; readonly url: string }
  /** The route has parameters the user must fill in, such as `id` in `/vehicles/:id`. */
  | { readonly kind: "needs"; readonly params: readonly string[] }
  | { readonly kind: "refused"; readonly reason: string };

export type DraftSuggestion =
  | { readonly kind: "writing"; readonly model: string; readonly effort?: string }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "ready"; readonly model: string; readonly text: PrDescription };

/** A current decision and a private clipboard draft, never an instruction to publish or merge. */
export type Completion = {
  readonly readiness: Readiness;
  readonly testHold?: CheckoutHold;
  readonly verification: VerificationView | null;
  readonly head: string | null;
  readonly ownership: "mine" | "peer";
  readonly draft: PrDescription | null;
  readonly textAgent?: AgentChoice;
  readonly outdatedDescription?: boolean;
  readonly suggestion?: DraftSuggestion;
  readonly token: string | null;
  readonly completedAt: string | null;
  /** Historical information only. Never authorises a current action. */
  readonly earlierDecision?: { readonly at: string; readonly head: string };
};
