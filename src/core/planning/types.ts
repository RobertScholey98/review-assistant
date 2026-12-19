/**
 * The contracts of planning: what is inspected before a review exists, what the reviewer may change about it, and the
 * guide the writer leaves behind. Type-only apart from `core/types`' own brands, so the window can import it.
 *
 * Everything in a `Plan` is JSON. Words written by someone else (a PR, a commit, a comment) are only ever in `claims`,
 * so nothing the window or the writer reads as a fact came from them.
 */
import type { FileChange, ItemId, Result } from "../types";

// ---- what is asked ----

/** A folder in a repository, and either two local refs or a pull request. With neither, the folder's branch against main. */
export type PlanInput = {
  readonly path: string;
  /** A local branch, or a full commit id. Defaults to the local `main` or `master`. */
  readonly base?: string;
  /** A local branch, or a full commit id. Defaults to the branch checked out at `path`. */
  readonly tip?: string;
  /** A GitHub or Azure DevOps pull request. It takes neither `base` nor `tip`, which the provider gives. */
  readonly url?: string;
};

// ---- the plan ----

/** One side of the comparison. `ref` is what a review is created with: the branch's name, or the commit's full id. */
export type PlanRef = {
  readonly ref: string;
  readonly sha: string;
  /** A branch moves with new commits, and the review follows it. A commit never moves. */
  readonly kind: "branch" | "commit";
};

/** Uncommitted work, which the comparison leaves out. Untracked files are only counted: their names and contents stay out. */
export type Uncommitted = {
  readonly clean: boolean;
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly conflicted: number;
  /** Tracked files with uncommitted edits, at most `UNCOMMITTED_SHOWN`. */
  readonly paths: readonly string[];
  /** The tracked files among them that the comparison changes too, so what is on disk differs from what is reviewed. */
  readonly overlapping: readonly string[];
};

export type PlanCheckout = {
  readonly path: string;
  /** Null on a detached HEAD. */
  readonly branch: string | null;
  readonly head: string | null;
  /** Whether it has the reviewed tip out, by branch or, for a commit, by HEAD. */
  readonly holdsTip: boolean;
  readonly uncommitted: Uncommitted;
};

export type Provider = "github" | "azure-devops";

/** `kind` and `state` are the provider's own words for it, such as `Bug` and `Active`. */
export type LinkedWork = { readonly id: string; readonly title: string | null; readonly url: string | null; readonly kind?: string | null; readonly state?: string | null };
export type SourceCheck = { readonly name: string; readonly state: "passed" | "failed" | "pending" | "other"; readonly url: string | null };

/** What someone decided about the pull request on its own page. It is never a verdict of this review. */
export type SourceVerdict = {
  readonly who: string;
  readonly verdict: "approved" | "changes-requested" | "waiting-for-author";
  /** Whether it was given on the tip being compared. Null when the provider doesn't say. */
  readonly current: boolean | null;
};

export type PlanSource =
  | { readonly kind: "local" }
  | {
      readonly kind: "pull-request";
      readonly provider: Provider;
      readonly url: string;
      readonly number: number;
      /** The repository as the provider names it: `owner/name`, or `organization/project/name`. */
      readonly repository: string;
      /** The local remote that names the same repository. */
      readonly remote: string;
      readonly state: "open" | "draft" | "merged" | "closed";
      readonly author: string | null;
      readonly baseBranch: string;
      readonly tipBranch: string;
      readonly fork: boolean;
      readonly linkedWork: readonly LinkedWork[];
      /** Null when the provider's tool doesn't give them, which is not the same as none. They ran on the PR's tip. */
      readonly checks: readonly SourceCheck[] | null;
      /** Every comment the provider has. `claims` quotes the ones that fit. */
      readonly conversations: number | null;
      readonly verdicts?: readonly SourceVerdict[];
    };

/** Something git establishes about this comparison, with the commit and the files that show it. */
export type PlanFact = {
  readonly id: string;
  readonly text: string;
  readonly evidence: { readonly sha: string; readonly paths: readonly string[]; readonly total: number };
};

/** Where a comment was left. The line is of the file as it was then, so it can be off at the tip. */
export type CommentPlace = { readonly path: string; readonly line: number | null };
/** How a thread stands on its page. `outdated` is open, on lines that have changed since. */
export type ThreadState = "open" | "outdated" | "resolved" | "wont-fix" | "by-design";

/** Someone's words about the change, which nobody has checked against the code. */
export type PlanClaim = {
  readonly from: "description" | "commit" | "linked-work" | "conversation";
  readonly who: string | null;
  readonly text: string;
  readonly url: string | null;
  readonly truncated: boolean;
  /** The commit that says it, for a commit's own message. */
  readonly sha?: string;
  readonly at?: CommentPlace;
  readonly thread?: ThreadState;
  /** The pull request's own author said it, which is where a decision about the change is usually explained. */
  readonly byAuthor?: boolean;
};

/** Code several changed files import or, in C#, name a type of, which is worth explaining once. */
export type SharedDependency = {
  readonly path: string;
  readonly state: "introduced" | "modified" | "existing" | "removed";
  /** The changed files that import it at the tip, or at the base for a removed one. */
  readonly consumers: readonly string[];
};

/** Changed files whose edits read the same, line for line, once the names each takes from its own path are set aside. */
export type SameEdit = { readonly typical: string; readonly files: readonly string[] };

export type PlanChapter = {
  /** Stable while the comparison is, so a choice can name it. */
  readonly key: string;
  readonly kind: "shared" | "area" | "tests" | "build" | "docs";
  readonly title: string;
  readonly why: string;
  /** Every changed file is in exactly one chapter. A suggestion for reading order, and never a limit on an item's files. */
  readonly files: readonly string[];
  /** Shared dependencies, by path, that these files import. */
  readonly uses: readonly string[];
};

/** A question the evidence leaves open. Every one may be skipped. */
export type PlanQuestion = {
  readonly id: string;
  readonly text: string;
  /** What in the comparison raised it. */
  readonly why: string;
  readonly paths: readonly string[];
  readonly options: readonly string[];
};

export type PlanNote = {
  readonly code:
    | "uncommitted"
    | "tip_not_checked_out"
    | "commit_comparison"
    | "local_branch_differs"
    | "pull_request_not_open"
    | "source_incomplete"
    | "partial_analysis";
  readonly text: string;
};

export type Plan = {
  readonly format: 1;
  /** Names the repository, both commits, how each is followed and the PR. Pass it to `confirmPlan` before creating. */
  readonly token: string;
  readonly title: string;
  /** `path` is the checkout that was chosen, and `root` the repository's main one. Create the review from `path`. */
  readonly project: { readonly name: string; readonly root: string; readonly path: string };
  readonly base: PlanRef;
  readonly tip: PlanRef;
  /** The review shows `mergeBase..tip.sha`. */
  readonly mergeBase: string;
  readonly commits: number;
  readonly totals: { readonly files: number; readonly added: number; readonly removed: number; readonly binary: number };
  readonly files: readonly FileChange[];
  /** The chosen checkout as it is now. */
  readonly checkout: PlanCheckout;
  /** The checkout that has the tip out, which is the one a writer reads. Null when there is none. */
  readonly tipCheckout: PlanCheckout | null;
  readonly source: PlanSource;
  readonly facts: readonly PlanFact[];
  readonly claims: readonly PlanClaim[];
  readonly shared: readonly SharedDependency[];
  /** Left out when no edit repeats. */
  readonly sameEdits?: readonly SameEdit[];
  readonly chapters: readonly PlanChapter[];
  readonly questions: readonly PlanQuestion[];
  readonly notes: readonly PlanNote[];
};

// ---- what the reviewer decides ----

export type ChosenChapter = {
  /** The suggested chapter it came from, or null for a new one. */
  readonly key: string | null;
  readonly title: string;
  /** Left out, it keeps the suggested chapter's files. A changed file no chapter holds is still covered, and the writer is told so. */
  readonly files?: readonly string[];
  readonly note?: string;
};

/** `skip` goes straight to generation with the suggestion as it is. `instructions` are the reviewer's own words in both. */
export type PlanChoice =
  | { readonly kind: "skip"; readonly instructions?: string }
  | {
      readonly kind: "revise";
      readonly chapters: readonly ChosenChapter[];
      /** Question id to the reviewer's answer. One left out or blank was skipped, and stays open for the writer. */
      readonly answers?: Readonly<Record<string, string>>;
      readonly instructions?: string;
    };

// ---- pull request adapters ----

/** A pull request as its URL names it. `repository` is compared with the local remotes before any tool is run. */
export type PullRequestLocator = { readonly provider: Provider; readonly url: string; readonly repository: string; readonly number: number };

export type SourceComment = {
  readonly who: string | null;
  readonly text: string;
  readonly url: string | null;
  /** When it was written, in ISO 8601 and UTC. */
  readonly time?: string | null;
  /** Comments with the same one answer each other, oldest first. A comment with none stands alone. */
  readonly threadId?: string;
  readonly at?: CommentPlace;
  readonly state?: ThreadState;
  readonly byAuthor?: boolean;
};

export type PullRequestDetails = {
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly description: string;
  readonly state: "open" | "draft" | "merged" | "closed";
  readonly author: string | null;
  readonly base: { readonly branch: string; readonly sha: string };
  readonly tip: { readonly branch: string; readonly sha: string };
  readonly fork: boolean;
  readonly linkedWork: readonly (LinkedWork & { readonly description?: string | null })[];
  readonly checks: readonly SourceCheck[] | null;
  readonly conversations: readonly SourceComment[] | null;
  /** Comments the provider counted and didn't give. */
  readonly moreComments?: number;
  readonly verdicts?: readonly SourceVerdict[];
  /** What couldn't be read besides a null field, as it would follow "The pull request's". */
  readonly unread?: readonly string[];
  /** The provider's own ids, for the adapter's `context` alone. */
  readonly ids?: Readonly<Record<string, string>>;
};

export type HostTool = "gh" | "az";
/** Runs a provider's own signed-in CLI, already on this machine. `missing` is one that isn't installed. */
export type RunHostTool = (
  tool: HostTool,
  args: readonly string[],
) => Promise<{ readonly kind: "ran"; readonly code: number | null; readonly stdout: string } | { readonly kind: "missing" } | { readonly kind: "timeout" }>;

export interface SourceAdapter {
  readonly provider: Provider;
  /** The pull request a URL names, or null when the URL isn't this provider's. */
  parse(url: string): PullRequestLocator | null;
  /** The repository a git remote names, in the same form as `PullRequestLocator.repository`, or null. */
  repositoryOf(remoteUrl: string): string | null;
  read(pr: PullRequestLocator, run: RunHostTool): Promise<Result<PullRequestDetails>>;
  /**
   * What takes further questions to learn. It is asked once the repository matches and both commits are here, so a
   * refused comparison costs one question. It can't fail: what it doesn't learn stays null or goes in `unread`.
   */
  context?(pr: PullRequestLocator, details: PullRequestDetails, run: RunHostTool): Promise<PullRequestDetails>;
  /** A fetch the user can run for a tip this clone lacks, as the refspec's source. */
  tipRefspec(pr: PullRequestLocator, details: PullRequestDetails): string | null;
}

/** Everything outside the repository, for a test to replace. */
export type PlanOptions = {
  readonly runTool?: RunHostTool;
  readonly adapters?: readonly SourceAdapter[];
  /** Where a host's tool may be installed, for a PATH that is only the system's. Defaults to this machine's own places. */
  readonly installs?: readonly string[];
};

// ---- what the writer leaves: review.json's `guide`, and an item's `route` ----

/** Something several items rest on, explained once. */
export type GuideExplainer = {
  /** Lower-case letters, digits and hyphens, starting with a letter. Unique in the guide, and kept across rewrites. */
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** Markdown. */
  readonly body: string;
  /** Repo paths, changed or not. */
  readonly files: readonly string[];
  /** The items that link here. An item reads its explainers from this list, and says nothing of them itself. */
  readonly items: readonly ItemId[];
};

export type ReviewGuide = {
  readonly purpose: string;
  readonly approach?: string;
  readonly attention?: string;
  readonly attentionItems?: readonly ItemId[];
  readonly explainers?: readonly GuideExplainer[];
};

/** Where an item's behaviour is in the running app: a path on its own origin that starts with one slash. */
export type ItemRoute = { readonly route?: string };
