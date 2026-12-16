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
  /** Variables the app sets, with `PORT` as `<dynamic>`. */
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

/** Where one test command stands. A run on the code as it is now is preferred over a later one on other code. */
export type TestStanding = {
  readonly plan: string;
  /** False for a command the project no longer offers, whose results are history. */
  readonly offered: boolean;
  readonly required: boolean;
  readonly run: TestRun | null;
  /** Why `run` says nothing about the code as it is now. Empty when it does. */
  readonly stale: readonly StaleReason[];
};

// ---- the running application ----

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
    }
  | { readonly kind: "stopping" }
  | { readonly kind: "stopped"; readonly at: string }
  | { readonly kind: "failed"; readonly at: string; readonly reason: string; readonly exitCode: number | null };

export type ServiceView = {
  readonly run: string;
  readonly plan: string;
  readonly steps: readonly PlanStep[];
  readonly revision: Revision;
  readonly state: ServiceState;
  readonly startedAt: string;
  /** Why the app may be running other code than the review shows. */
  readonly stale: readonly StaleReason[];
  readonly log: string;
};

// ---- the whole view, and what the user does ----

export type VerificationView = {
  readonly target: VerificationTarget;
  readonly checkout: CheckoutView;
  readonly plans: readonly RunPlan[];
  /** Why no command is offered, when the manifest can't be used. */
  readonly planProblem: string | null;
  readonly tests: readonly TestStanding[];
  /** The review's service since the app started, or null before its first. */
  readonly service: ServiceView | null;
};

export type VerificationAction =
  | { readonly kind: "run_tests"; readonly plan: string; readonly token: string }
  | { readonly kind: "stop_tests"; readonly run: string }
  | { readonly kind: "start_service"; readonly plan: string; readonly token: string }
  | { readonly kind: "stop_service"; readonly run: string }
  | { readonly kind: "restart_service"; readonly run: string; readonly plan: string; readonly token: string };

// ---- readiness ----

export type BlockerCode =
  | "comparison_unavailable"
  | "nothing_to_review"
  | "item_unapproved"
  | "item_changed"
  | "item_check"
  | "dependency_check"
  | "item_parked"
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
};

/** Work the review's own view doesn't show, such as an assignment that is still running. Listing it makes it a blocker. */
export type OpenWork = { readonly id: string; readonly title: string; readonly item?: ItemId };

export type Readiness = { readonly ready: boolean; readonly blockers: readonly Blocker[] };

// ---- links into the running application ----

export type RouteLink =
  | { readonly kind: "ok"; readonly url: string }
  /** The route has parameters the user must fill in, such as `id` in `/vehicles/:id`. */
  | { readonly kind: "needs"; readonly params: readonly string[] }
  | { readonly kind: "refused"; readonly reason: string };

export type DraftSuggestion =
  | { readonly kind: "writing"; readonly model: string }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "ready"; readonly model: string; readonly text: PrDescription };

/** A current decision and a private clipboard draft, never an instruction to publish or merge. */
export type Completion = {
  readonly readiness: Readiness;
  readonly verification: VerificationView | null;
  readonly head: string | null;
  readonly ownership: "mine" | "peer";
  readonly draft: PrDescription | null;
  readonly textAgent?: AgentChoice;
  readonly outdatedDescription?: boolean;
  readonly suggestion?: DraftSuggestion;
  readonly token: string | null;
  readonly completedAt: string | null;
};
