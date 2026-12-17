/**
 * What private questions and Learn need of the service that hosts them, and what they store. Nothing here talks to a
 * provider, git or the database.
 */
import type { ChainAnchor, DiveN, Result, ReviewId, StartInput, ThreadId, ThreadStatus } from "../types";

// ---- the provider ----

/** The model a session runs on. `access` is always sent, so a runtime never has to guess it. */
export type StartAgent = {
  readonly provider: "codex" | "claudeAgent";
  readonly model: string;
  readonly effort: "low" | "medium" | "high";
  readonly access?: "read-only" | "ask" | "write";
};

/** What a session is for, which picks the model the user configured for it. `suggest` is the lightest. */
export type PrivateRole = "question" | "learn" | "suggest";

/**
 * A start with its model and the folder it must run in, which holds the committed files it answers from. The host passes
 * every field on to the bridge, and never another folder: a checkout may be dirty or on another branch.
 */
export type PrivateStart = StartInput & { readonly agent: StartAgent };

// ---- what it reads ----

/** The commits a question is about, and the files that must be there first when a repository doesn't fit. */
export type SourceRequest = {
  /** The repository whose objects are read. Nothing is read from its working tree. */
  readonly repo: string;
  /** Full commit ids: where the change started from, and the tip under review. */
  readonly base: string;
  readonly tip: string;
  /** Paths the question concerns, or file names its words use. One that names no file is passed over. */
  readonly wanted: readonly string[];
  /** Commits the selection or an earlier answer was made at, the nearest first, and the files that matter there. */
  readonly earlier: readonly { readonly commit: string; readonly paths: readonly string[] }[];
};

/** The committed files as a session gets them: a plain folder, with what is not at the tip under `extras`. */
export type Source = {
  readonly cwd: string;
  readonly base: string;
  readonly tip: string;
  /** The folder in `cwd` that is no part of the commit. */
  readonly extras: string;
  /** Whether `change.diff` has the whole change. `none` is a change git couldn't compare. */
  readonly diff: "whole" | "cut" | "none";
  /** The folder in `extras` with the changed files as they were before, or null when none was there. */
  readonly before: string | null;
  /** Files an assistant would obey are under `set-aside` in `extras`, with `.txt` added. */
  readonly setAside: boolean;
  readonly leftOut: {
    readonly counts: readonly { readonly why: string; readonly count: number }[];
    /** Those the question or the change concerns, and how many more there are. */
    readonly named: readonly { readonly path: string; readonly why: string }[];
    readonly more: number;
  };
  /** Something that could bear on an answer isn't there. */
  readonly partial: boolean;
  /** `known` false is a commit this clone no longer has. `folder` null is one whose files read as they do now. */
  readonly earlier: readonly { readonly commit: string; readonly known: boolean; readonly folder: string | null }[];
};

/** An address found in a reply and the actual lines at that revision. This verifies the address only. */
export type AnswerCitation = { readonly file: string; readonly from: number; readonly to: number; readonly code: string };

/** The commits a session was given, kept with what it answered, however far the code moves after. */
export type Delivered = {
  readonly tip: string;
  readonly base: string;
  readonly partial: boolean;
  readonly citations?: readonly AnswerCitation[];
  /** Review-scoped Activity handle. Older answers have no durable link to their session. */
  readonly session?: string;
};

/** How a run that ended did: its last assistant message, or why there is none. */
export type FinalAnswer = { readonly kind: "text"; readonly text: string } | { readonly kind: "failed"; readonly error: string };

/** The private provider, as questions and Learn use it. A host with none keeps the external path. */
export type PrivateSessions = {
  /** The model configured for a role in a review, or why none can run. Access is set here to read-only, whatever this answers. */
  readonly agent: (role: PrivateRole, review: ReviewId) => Result<StartAgent>;
  /** A private question may reuse its reader only while the model and effort still match. */
  readonly questionSession?: (review: ReviewId, thread: ThreadId) => { readonly key: string; readonly current: boolean } | null;
  /**
   * What the acknowledged run ended with. It is asked only once that run is over. Null means the runtime has not written
   * it down yet, and it is asked again at the next poll.
   */
  readonly final: (thread: ThreadId, status: ThreadStatus, review: ReviewId) => Promise<FinalAnswer | null>;
  readonly send?: (review: ReviewId, thread: ThreadId, message: string) => Promise<import("../types").SendResult>;
  readonly stop?: (review: ReviewId, thread: ThreadId) => Promise<void>;
  /**
   * The committed files a session answers from, as `SourceCache` makes them. A host without it can't ask anything: no
   * session is ever started in a checkout instead.
   */
  readonly source?: (request: SourceRequest) => Promise<Result<Source>>;
  readonly citations?: (review: ReviewId, source: Delivered, answer: string) => Promise<readonly AnswerCitation[]>;
};

/** A reply that asks the reviewer to decide, and waits for them. `question` is the Ask it came from and `reply` its own seq. */
export type Clarification = { readonly question: number; readonly reply: number };

// ---- where words were selected ----

/** The exact words the user selected and the commits they were looking at. */
export type Origin = {
  /** The selection as it was made, untrimmed. Null for an item or the whole review. */
  readonly excerpt: string | null;
  /** The tip then, or null when git could not say. */
  readonly tip: string | null;
  /** The commit the tip was compared with. */
  readonly base: string | null;
  /** True when the window said which commit it showed. False when the app read the tip as the words arrived. */
  readonly exact: boolean;
  /** The item's revision in the review then. */
  readonly itemRevision: number | null;
  readonly at: string;
};

/** What the window showed when the user selected. Optional on every start. */
export type Seen = { readonly tip: string; readonly base: string | null };

// ---- Learn ----

declare const learnBrand: unique symbol;
export type LearnN = number & { readonly [learnBrand]: "LearnN" };
export type PassageId = `p${number}`;

/** Code a passage rests on, checked against a file. `revision` null is code carried over that the tip no longer has. */
export type Citation = {
  readonly file: string;
  readonly lines: { readonly from: number; readonly to: number } | null;
  readonly revision: string | null;
  readonly caption: string;
  readonly code: string;
};

/** One passage. Its id never changes and is never used again, so the window can hold its place by it. */
export type Passage = {
  readonly id: PassageId;
  readonly heading: string | null;
  readonly text: string;
  /** A tangent, which the window draws collapsed. */
  readonly aside: boolean;
  readonly citations: readonly Citation[];
};
export type LearnDocument = { readonly title: string; readonly passages: readonly Passage[] };

export type RevisionCause =
  | { readonly kind: "dive"; readonly dive: DiveN }
  | { readonly kind: "question"; readonly question: number }
  | { readonly kind: "rebuilt"; readonly question: number };

/** One version of a document. Nothing changes or removes one. */
export type LearnRevision = {
  readonly n: number;
  /** The version it was made from, which Undo goes back to. */
  readonly parent: number | null;
  readonly cause: RevisionCause;
  readonly document: LearnDocument;
  /** The passages this version added or replaced, for the window to highlight. */
  readonly added: readonly PassageId[];
  readonly replaced: readonly PassageId[];
  /** The commit it was written against, and the blob of each file it rests on there. */
  readonly tip: string | null;
  readonly blobs: Readonly<Record<string, string | null>>;
  /**
   * The passages kept from an earlier version whose code had changed by this one, so they still tell of the older commit.
   * Left out when there are none.
   */
  readonly behind?: readonly PassageId[];
  readonly at: string;
};

/** A passage the user quoted in a follow-up, as it read in the version they quoted, with what they say of it. Several may go in one. */
export type LearnQuote = { readonly passage: PassageId; readonly quote: string; readonly comment: string };

export type QuestionState =
  | { readonly kind: "waiting" }
  | { readonly kind: "working"; readonly thread: ThreadId | null; readonly since: string }
  | { readonly kind: "blocked"; readonly thread: ThreadId }
  | { readonly kind: "done"; readonly revision: number }
  /** The document stays as it was, and `error` says why. */
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "stopped" };

/** One thing asked of a document. `text` empty on the first is the general explainer. */
export type LearnQuestion = {
  readonly n: number;
  readonly kind: "ask" | "rebuild";
  readonly text: string;
  readonly quotes: readonly LearnQuote[];
  readonly at: string;
  readonly state: QuestionState;
  /** The version the quotes are from. */
  readonly on?: number | null;
  /** The commits its last session was given. */
  readonly read?: Delivered | null;
};

/** Questions a small model offers. The user never has to wait for them. */
export type Suggestions =
  | { readonly kind: "none" }
  | { readonly kind: "working" }
  | { readonly kind: "ready"; readonly questions: readonly string[] }
  | { readonly kind: "failed"; readonly error: string };

export type LearnSource = { readonly about: ChainAnchor; readonly origin: Origin; readonly dive: DiveN | null };

export type LearnView = {
  readonly n: LearnN;
  readonly source: LearnSource;
  readonly suggestions: Suggestions;
  readonly questions: readonly LearnQuestion[];
  /** The version shown now, kept through every failure. Null before the first is written. */
  readonly current: LearnRevision | null;
  /** The current revision's parent, only when opening a specific document. */
  readonly previous?: LearnRevision;
  /** Every version, oldest first, without its words. */
  readonly revisions: readonly Omit<LearnRevision, "document" | "blobs">[];
  readonly canUndo: boolean;
  /** The code it rests on has changed at the tip. Null when git can't say. */
  readonly stale: boolean | null;
  readonly createdAt: string;
};

export type LearnStart = { readonly about: ChainAnchor; readonly seen?: Seen } | { readonly dive: DiveN };

export type LearnAction =
  /** Blank words ask for the general explainer, and only on a document with none yet. */
  | {
      readonly kind: "ask";
      readonly text: string;
      readonly quotes?: readonly LearnQuote[];
      /** The version the quotes were made on, when the window says. Without it they are of the one shown as they arrive. */
      readonly on?: number;
    }
  | { readonly kind: "rebuild" }
  | { readonly kind: "retry"; readonly question: number }
  | { readonly kind: "stop"; readonly question: number }
  | { readonly kind: "undo" }
  | { readonly kind: "restore"; readonly revision: number }
  | { readonly kind: "suggest" };

// ---- what the user's words ask for ----

/** The control beside the composer. `auto` reads the words. */
export type Access = "auto" | "read-only" | "change";

export type Route =
  /** Answered by a read-only session. */
  | { readonly kind: "investigate"; readonly why: string }
  /** A read-only session works out what is meant and asks. Nothing is queued to change. */
  | { readonly kind: "clarify"; readonly why: string }
  /** A request in the open round, which waits for the user to send it. */
  | { readonly kind: "change"; readonly why: string };

/** One message in a conversation. */
export type Words = { readonly text: string; readonly access: Access };
