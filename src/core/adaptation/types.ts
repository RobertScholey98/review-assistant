/**
 * Suggested wording: after the reviewer saves a writing preference, a small read-only model may reword a few items they
 * have not read yet. Nothing here is a new revision of an item. A suggestion is a presentation overlay that names the
 * exact revision and words it replaces, and it applies to nothing else.
 */
import type { Insight, Story } from "../reading";
import type { ItemId, ReviewId, ThreadId } from "../types";

/** A rewritable piece of an item: its summary, or the text of one story block by index. */
export type Field = "summary" | number;

/** What the window and the host know of one item, for choosing what may be reworded. */
export type ItemFacts = {
  readonly id: ItemId;
  /** The item's revision number now. A suggestion is bound to it. */
  readonly revision: number;
  readonly summary: string;
  readonly story?: Story;
  /** The reviewer marked it read. */
  readonly read: boolean;
  /** Any approval, including a stale one. */
  readonly approved: boolean;
  /**
   * Something of the reviewer's points at its words: a chain, thread, dive, private note, Learn document or decision.
   * Rewording it could move the words under what they said, so it is never reworded.
   */
  readonly anchored: boolean;
  /** Only words that describe the code at the tip are worth rewording. */
  readonly current: boolean;
};

/** One replacement, with the words it replaces. It applies only while those words are still there. */
export type Change = { readonly field: Field; readonly from: string; readonly to: string };

export type Adaptation = {
  readonly item: ItemId;
  readonly revision: number;
  /** The preference it follows, by when it was saved. */
  readonly insight: number;
  readonly changes: readonly Change[];
  readonly at: string;
};

/** What was sent for one item, under a short key the model echoes back. */
export type Sent = { readonly key: string; readonly id: ItemId; readonly revision: number; readonly fields: ReadonlyMap<Field, string> };

export type AdaptStand =
  | { readonly kind: "idle" }
  | { readonly kind: "working"; readonly insight: number; readonly items: number }
  | { readonly kind: "done"; readonly insight: number; readonly adapted: number; readonly dropped: number }
  | { readonly kind: "skipped"; readonly insight: number; readonly why: string }
  | { readonly kind: "failed"; readonly insight: number; readonly error: string };

/** How a read-only run is started and how it ended. `working` until the answer can be read. */
export type RunOutcome = { readonly kind: "working" } | { readonly kind: "text"; readonly text: string } | { readonly kind: "failed"; readonly error: string };

/** The provider, as adaptation uses it. Every run is read-only, on the light text model, in an empty folder. */
export type Runs = {
  readonly start: (review: ReviewId, input: { readonly title: string; readonly message: string; readonly cwd: string }) => Promise<{ readonly kind: "started"; readonly thread: ThreadId } | { readonly kind: "failed"; readonly error: string }>;
  readonly outcome: (review: ReviewId, thread: ThreadId) => Promise<RunOutcome>;
  readonly stop: (review: ReviewId, thread: ThreadId) => Promise<void>;
  /** Called once per poll with the runs still at work. */
  readonly poll: (work: readonly { readonly review: ReviewId; readonly thread: ThreadId }[]) => Promise<void>;
};

export type AdaptRequest = {
  readonly review: ReviewId;
  readonly insight: Insight;
  /** The item the reviewer had open when they gave feedback. It is never reworded. */
  readonly open: ItemId | null;
};
