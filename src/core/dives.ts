/**
 * Dive deeper: a question the user asks from a selection on an item page, answered in a T3 thread of its own. This is the
 * part of the `Reviews` service that knows dives. `Reviews` owns the queue, the events and the reading of git, and
 * hands them in. The rules that need no store are in `machines.ts`.
 *
 * A dive's rows store facts only. Its phase is derived on every read from those facts and the poller's last reading of
 * T3, which lives in memory here and is never written down.
 */
import { fingerprint, type Git } from "./git";
import {
  diveActions,
  diveBucket,
  divePhase,
  diveThread,
  diveTitle,
  formatDiveMessage,
  formatDiveReply,
  formatDroppedMessage,
  isDiveOpen,
  openQuestion,
  REST_POLLS,
  runState,
  sectionText,
  snippetInFile,
  UNDO_MS,
  waitsOnUser,
} from "./machines";
import type { DiveRow, ProjectRow, Store } from "./store";
import {
  DIVE_QUOTE_MAX,
  fail,
  issue,
  ok,
  SECTION_HEADING,
  type AgentBridge,
  type AgentDive,
  type AskResult,
  type DiveFrom,
  type DiveN,
  type DivePhase,
  type DiveResult,
  type DiveSpot,
  type DiveTurn,
  type DiveView,
  type FileChange,
  type GitState,
  type Issue,
  type ItemContent,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type UserAction,
  type SectionId,
  type SendResult,
  type StartInput,
  type StartResult,
  type StatusResult,
  type T3Reading,
  type ThreadId,
} from "./types";
import { diveIssues } from "./voice";
import { DIVE_FILE, diveHash, parseDive } from "./workingCopy";

/** How many status calls a poll makes at once. */
const POLLS_AT_ONCE = 4;
/** The most characters of the user's words that a dive or a chain takes at once. */
export const WORDS_MAX = 4000;
// The limits of `review ask`. The skill's loop reference states them, so its lint reads them here.
export const QUESTION_MAX = 300;
export const OPTIONS_MAX = 4;
export const OPTION_MAX = 80;

/** What the user is told when they would change a settled review. */
export const SETTLED_REFUSAL = "This review is settled. Bring it back first.";
/** What a dive's agent is told on a settled review, whatever state its dive is in. */
const SETTLED_TO_DIVE = "This review is settled, so its dives take nothing more. Settle this T3 thread and stop.";
const DROPPED_TO_DIVE = "The user dropped this dive. Settle this T3 thread and stop.";
const LANDED_TO_DIVE = "This dive has landed. Settle this T3 thread and stop.";
const ITEM_GONE_TO_DIVE = "This dive's item was removed from the review, so there is nothing to write. Say so in your reply.";
const outsideThread = (command: string): string => `${command} runs inside a dive's T3 thread. $T3CODE_THREAD_ID is not set, so pass --thread <id>`;

/** Why a phase that takes no words takes none, as the user is told. */
const NO_WORDS: Partial<Readonly<Record<DivePhase["kind"], string>>> = {
  landed: "This dive landed before your words were sent.",
  dropped: "This dive was dropped.",
  start_failed: "This dive's thread never started. Retry it first.",
  lost: "T3 no longer has this dive's thread. Discard it and ask again.",
};

/** What git says of a review's tip right now, as `Reviews` reads it. */
export type TipReading = {
  readonly git: GitState;
  /** The files the review's diff changes. */
  readonly files: readonly FileChange[];
  readonly tipBlobs: ReadonlyMap<string, string> | null;
  readonly tipCheckout: string | null;
};

/** What the dives need of the service they are part of. */
export type DivesHost = {
  readonly store: Store;
  readonly git: Git;
  readonly bridge: AgentBridge;
  /** The `review` command's own path, and the app's home when it isn't the default, for a thread's first message. */
  readonly cli: string | null;
  readonly agentHome: string | null;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  /** Tells the window a review changed. No list shows a dive, so the lists are told nothing. */
  readonly changed: (review: ReviewId) => void;
  /** Reads git for a review now. */
  readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading>;
  /** Starts a T3 thread from the folders a thread on the tip branch starts from, in the same order. */
  readonly start: (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => Promise<StartResult>;
  /** An item's words as the review has them now, or null for an item it doesn't have. */
  readonly item: (review: ReviewId, item: ItemId) => ItemContent<unknown> | null;
};

type DiveAction = Extract<UserAction, { readonly kind: "answer_dive" | "retry_dive" | "drop_dive" | "remove_dive" | "restore_dive" }>;

/** A dive as it reads now: its row, the phase that follows from it and the last reading of T3, and how it shows. */
type DiveNow = {
  readonly row: DiveRow;
  readonly phase: DivePhase;
  /** A landed dive whose files have changed at the tip since it landed. */
  readonly stale: boolean;
  /** Not dropped, not removed, and nested in no removed dive. */
  readonly visible: boolean;
};

/** The poller's memory of one dive. Nothing in it is stored. */
type DiveWatch = {
  /** Taken from one counter for the whole service, so no two memories ever share one. A reading made under another epoch is thrown away. */
  epoch: number;
  reading: T3Reading | null;
  /** The interval readings in a row that gave this phase kind while it waits on the user. */
  rest: { readonly kind: DivePhase["kind"]; readonly polls: number } | null;
};

/** A dropped dive whose thread is still to be told. */
type Untold = { readonly review: ReviewId; readonly n: DiveN };

/** A dive whose start T3 has yet to answer. */
type Starting = { readonly review: ReviewId; readonly n: DiveN };

const keyOf = (review: ReviewId, n: DiveN): string => `${review}:${n}`;
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const turnsOf = (row: DiveRow): readonly DiveTurn[] => (row.facts.kind === "unstarted" || row.facts.kind === "talking" ? row.facts.turns : []);
const invalid = (issues: readonly Issue[]): { readonly ok: false; readonly error: { readonly code: "validation_failed"; readonly message: string; readonly issues: readonly Issue[] } } => ({
  ok: false,
  error: { code: "validation_failed", message: `${issues.length} problem${issues.length === 1 ? "" : "s"} in ${DIVE_FILE}`, issues },
});

/**
 * What a status call's answer makes the dive's reading. An interval reading that is idle counts one more than the
 * reading before when both are idle on the same run, and 1 otherwise. A reading at once never adds to the count.
 */
function readingOf(result: StatusResult, before: T3Reading | null, interval: boolean): T3Reading {
  if (result.kind !== "ok") return { kind: result.kind };
  if (runState(result.status) !== "idle") return { kind: "ok", status: result.status, idlePolls: 0 };
  const sofar = before?.kind === "ok" && runState(before.status) === "idle" && before.status.latestRunId === result.status.latestRunId ? before.idlePolls : 0;
  return { kind: "ok", status: result.status, idlePolls: interval ? sofar + 1 : sofar };
}

export class Dives {
  readonly #host: DivesHost;
  readonly #store: Store;
  readonly #watch = new Map<string, DiveWatch>();
  /** The last message on its way to each dive's thread, which the next one waits behind. */
  readonly #chains = new Map<string, Promise<void>>();
  readonly #untold = new Set<Untold>();
  /** The starts in flight. `#launch` alone adds one and takes it out. */
  readonly #starting = new Set<Starting>();
  #epochs = 0;
  #polling = false;

  constructor(host: DivesHost) {
    this.#host = host;
    this.#store = host.store;
  }

  /**
   * What an app that closed mid-dive left behind. A start it never heard back from reads as failed, and a send it never
   * heard back from reads as not sent, each with a note to look in T3 first. The app never sends twice by itself.
   */
  reopen(): void {
    this.#store.failUnansweredDiveStarts("Review Assistant closed before T3 answered. Look in T3 before retrying, in case the thread did start.");
    this.#store.failWaitingDiveTurns("Review Assistant closed while sending this. T3 may already have it. Look in T3 before retrying.");
  }

  /**
   * The app doesn't wait at quit for the dropped messages still to send, so the log says which dives never got theirs.
   * It doesn't wait for a start in flight either. A dive still starting reads as failed when the app next opens, with a
   * note to look in T3. One that was dropped, or went with its review, shows nowhere, so the log is its one record.
   */
  close(): void {
    for (const { review, n } of this.#untold) this.#host.log(`couldn't tell dive ${n} of review ${review} that it was dropped: Review Assistant closed first`);
    this.#untold.clear();
    for (const { review, n } of this.#starting) {
      const row = this.#store.dive(review, n);
      if (row !== null && row.facts.kind !== "dropped") continue;
      this.#host.log(`couldn't tell dive ${n} of review ${review} that it was dropped: Review Assistant closed before T3 answered its start, so its thread may have started in T3 and was told nothing`);
    }
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  // ---- reading ----

  #phase(row: DiveRow): DivePhase {
    return divePhase(row.facts, this.#watch.get(keyOf(row.review, row.n))?.reading ?? null);
  }

  /** Every dive of a review as it reads now, by number. Every reader takes a dive's phase from here. `tip` null gives `stale` false. */
  #all(review: ReviewSummary, tip: TipReading | null): DiveNow[] {
    const rows = this.#store.dives(review.id);
    const byN = new Map(rows.map((row) => [row.n, row]));
    const off = (row: DiveRow): boolean => row.facts.kind === "landed" && (row.facts.removedAt !== null || row.facts.goneAt !== null);
    const removed = (row: DiveRow | undefined): boolean => row !== undefined && (off(row) || (row.parent !== null && removed(byN.get(row.parent))));
    const blobs = review.settledAt === null ? (tip?.tipBlobs ?? null) : null;
    return rows.map((row) => ({
      row,
      phase: this.#phase(row),
      stale: blobs !== null && row.facts.kind === "landed" && fingerprint(row.facts.files, blobs) !== row.facts.rev,
      visible: row.facts.kind !== "dropped" && !removed(row),
    }));
  }

  /** An item's dives as its page draws them: the ones that show, by number. */
  views(review: ReviewSummary, item: ItemId, tip: TipReading): DiveView[] {
    return this.#all(review, tip).flatMap(({ row, phase, stale, visible }): DiveView[] => {
      if (!visible || row.item !== item) return [];
      const common = { n: row.n, section: row.section, parent: row.parent, quote: row.quote, diff: row.diff, againOf: row.againOf, link: row.link, createdAt: row.createdAt };
      if (row.facts.kind === "landed") {
        const { content, at } = row.facts;
        return [{ ...common, state: "landed", topic: content.topic, answer: content.answer, detail: content.detail, snippets: content.snippets, stale, landedAt: at }];
      }
      if (!isDiveOpen(phase)) return [];
      const turns = turnsOf(row);
      const sent = turns.findLast((turn) => turn.kind !== "question" && turn.delivery.state === "sent");
      const sentAt = sent !== undefined && sent.kind !== "question" && sent.delivery.state === "sent" ? sent.delivery.at : null;
      // The clock runs from whatever last set the agent going: the start, the user's Retry of it, or a send T3 took.
      const since = [row.createdAt, row.restartedAt, sentAt].reduce<string>((latest, at) => (at !== null && at > latest ? at : latest), row.createdAt);
      return [{ ...common, state: "open", phase, turns, since }];
    });
  }

  /** Each item's most pressing visible dive: one that asks the user, else one in trouble. An item with neither is not in the map. */
  marks(review: ReviewSummary): Map<ItemId, "asking" | "trouble"> {
    const marks = new Map<ItemId, "asking" | "trouble">();
    for (const { row, phase, visible } of this.#all(review, null)) {
      const bucket = diveBucket(phase);
      if (!visible || (bucket !== "you" && bucket !== "trouble")) continue;
      if (bucket === "you" || !marks.has(row.item)) marks.set(row.item, bucket === "you" ? "asking" : "trouble");
    }
    return marks;
  }

  /** What `review context` tells a dive's thread. `content` is the dive's item as it reads now, or null when it was removed. */
  agentDive(row: DiveRow, tip: TipReading, content: ItemContent<unknown> | null): AgentDive {
    const chain: AgentDive["chain"][number][] = [];
    for (let above = row.parent; above !== null; ) {
      const parent = this.#store.dive(row.review, above);
      if (parent === null) break;
      if (parent.facts.kind === "landed") chain.unshift({ n: parent.n, quote: parent.quote, content: parent.facts.content });
      above = parent.parent;
    }
    const before = row.againOf === null ? null : this.#store.dive(row.review, row.againOf);
    return {
      n: row.n,
      state: row.facts.kind === "landed" || row.facts.kind === "dropped" ? row.facts.kind : "open",
      item: row.item,
      section: row.section,
      sectionHeading: SECTION_HEADING[row.section],
      sectionText: content === null ? [] : sectionText(content, row.section),
      quote: row.quote,
      diff: row.diff,
      chain,
      previous: before?.facts.kind === "landed" ? { n: before.n, topic: before.facts.content.topic, answer: before.facts.content.answer } : null,
      question: openQuestion(turnsOf(row)),
      heard: turnsOf(row).some((turn) => turn.kind === "words"),
      topic: row.facts.kind === "landed" ? row.facts.content.topic : null,
      readIn: tip.tipCheckout !== null ? { kind: "checkout", path: tip.tipCheckout } : tip.git.kind === "ok" ? { kind: "git", tipSha: tip.git.tipSha } : { kind: "unknown", reason: tip.git.reason },
    };
  }

  // ---- the user starts a dive ----

  /**
   * The user's start. It writes the dive and starts its thread without waiting for T3, so the window has a row to show at
   * once. `Reviews` runs it in the review's queue. A repeated call makes a second dive, except for Ask again, which
   * answers the dive already asking.
   */
  async start(review: ReviewSummary, project: ProjectRow, from: DiveFrom): Promise<Result<{ readonly dive: DiveN }>> {
    const id = review.id;
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_REFUSAL);
    const all = this.#all(review, null);
    const landed = (n: DiveN): DiveNow | null => all.find((d) => d.row.n === n && d.row.facts.kind === "landed" && d.visible) ?? null;
    let anchor: { readonly item: ItemId; readonly section: SectionId; readonly parent: DiveN | null; readonly quote: string; readonly diff: DiveSpot | null; readonly againOf: DiveN | null };
    if (from.kind === "again") {
      const old = landed(from.dive);
      if (old === null) return fail("invalid_action", `Dive ${from.dive} is not a landed dive on the page, so it can't be asked again.`);
      const asking = all.find((d) => d.row.againOf === from.dive && isDiveOpen(d.phase));
      if (asking !== undefined) return ok({ dive: asking.row.n });
      anchor = { item: old.row.item, section: old.row.section, parent: old.row.parent, quote: old.row.quote, diff: old.row.diff, againOf: old.row.n };
    } else if (from.kind === "dive") {
      const parent = landed(from.parent);
      if (parent === null) return fail("invalid_action", `Dive ${from.parent} is not a landed dive on the page, so no dive can be nested in it.`);
      anchor = { item: parent.row.item, section: parent.row.section, parent: parent.row.n, quote: from.quote, diff: null, againOf: null };
    } else if (from.kind === "diff") {
      const { lines } = from.diff;
      if (lines !== null && lines.from > lines.to) return fail("usage", `a dive's lines run from the first to the last, and ${lines.from} is after ${lines.to}`);
      // A diff belongs to no section of the item, so its dives land under Files, beside the item's own files.
      anchor = { item: from.item, section: "files", parent: null, quote: from.quote, diff: from.diff, againOf: null };
    } else {
      anchor = { item: from.item, section: from.section, parent: null, quote: from.quote, diff: null, againOf: null };
    }
    const noItem = fail("not_found", `review ${id} has no item ${anchor.item}`);
    if (this.#host.item(id, anchor.item) === null) return noItem;
    const quote = anchor.quote.trim();
    if (quote === "" || quote.length > DIVE_QUOTE_MAX) return fail("usage", `a dive's selection is 1 to ${DIVE_QUOTE_MAX.toLocaleString("en-GB")} characters`);
    // The agent reads the tip and the landing is checked against it, so a dive that git can't serve is not started.
    const tip = await this.#host.tip(review, project);
    if (tip.git.kind !== "ok") return fail("git_unavailable", tip.git.reason);
    if (from.kind === "diff" && !tip.files.some((file) => file.path === from.diff.file)) return fail("invalid_action", `The review's diff no longer changes ${from.diff.file}, so no dive can start from it.`);
    // An agent may have removed the item while git answered.
    if (this.#host.item(id, anchor.item) === null) return noItem;
    const n = this.#store.transaction(() => {
      const next = this.#store.nextDiveN(id);
      this.#store.insertDive({ review: id, n: next, item: anchor.item, section: anchor.section, parent: anchor.parent, quote, diff: anchor.diff, againOf: anchor.againOf, createdAt: this.#at() });
      return next;
    });
    this.#launch(id, n);
    this.#host.changed(id);
    return ok({ dive: n });
  }

  /**
   * Starts a dive's thread in T3, off the queue. A dive never gets a worktree: T3 runs the thread in the project's
   * folder, and `review context` tells the agent where to read. The row is read again when T3 answers, since the user may
   * have discarded the dive meanwhile. Until then the start is in `#starting`, where `close` finds it.
   */
  #launch(id: ReviewId, n: DiveN): void {
    const starting: Starting = { review: id, n };
    this.#starting.add(starting);
    const run = async (): Promise<void> => {
      const result = await this.#startInT3(id, n).catch((e: unknown): StartResult => ({ kind: "failed", error: reason(e) }));
      this.#starting.delete(starting);
      if (this.#host.closed() || result === null) return;
      const row = this.#store.dive(id, n);
      if (row === null) {
        // The review was deleted while T3 answered, and its dives went with it. A thread that did start is told all the same.
        if (result.kind === "started") this.#tell(id, n, result.thread);
        return;
      }
      if (row.facts.kind === "dropped") {
        // The thread did start, so it is told, as any dropped dive's thread is.
        if (result.kind === "started" && row.facts.thread === null) {
          this.#store.setDiveThread(id, n, result.thread);
          this.#tell(id, n, result.thread);
        }
        return;
      }
      if (row.facts.kind !== "unstarted") return;
      if (result.kind === "failed") this.#store.setDiveStartError(id, n, result.error);
      else this.#store.setDiveThread(id, n, result.thread);
      this.#forget(id, n);
      this.#host.changed(id);
      if (result.kind === "failed") return;
      // Words the user typed while the dive was starting go now, and wait for no reading of T3.
      this.#deliver(id, n);
      this.#readNow(id, n);
    };
    this.#host.track(run().catch((e: unknown) => this.#host.log(`dive ${n} of review ${id} couldn't record its start: ${reason(e)}`)));
  }

  async #startInT3(id: ReviewId, n: DiveN): Promise<StartResult | null> {
    const review = this.#store.review(id);
    const project = review === null ? null : this.#store.project(review.projectId);
    const row = this.#store.dive(id, n);
    if (review === null || project === null || row === null) return null;
    const content = this.#host.item(id, row.item);
    const chapter = content === null ? null : (this.#store.chapters(id).find((c) => c.n === content.chapter) ?? null);
    const parent = row.parent === null ? null : this.#store.dive(id, row.parent);
    const before = row.againOf === null ? null : this.#store.dive(id, row.againOf);
    return this.#host.start(review, project, {
      // The title is made at each start and never stored. The dive's place among its item's dives never changes, since no dive's row goes while its review stays.
      title: diveTitle(chapter?.title ?? "", row.item, this.#store.diveOrdinal(id, row.item, n)),
      message: formatDiveMessage({
        review: id,
        dive: n,
        item: row.item,
        sectionHeading: SECTION_HEADING[row.section],
        quote: row.quote,
        diff: row.diff,
        parentTopic: parent?.facts.kind === "landed" ? parent.facts.content.topic : null,
        previous: before?.facts.kind === "landed" ? { n: before.n, topic: before.facts.content.topic } : null,
        cli: this.#host.cli,
        home: this.#host.agentHome,
      }),
      worktree: null,
    });
  }

  // ---- messages to a dive's thread ----

  /**
   * Puts `step` behind every message already on its way to the dive's thread. Each dive has one chain, so its messages
   * reach T3 in the order they were written, and a slow T3 keeps no other dive and none of the user's actions waiting.
   */
  #chain(id: ReviewId, n: DiveN, step: () => Promise<void>): void {
    const key = keyOf(id, n);
    const next = (this.#chains.get(key) ?? Promise.resolve()).then(step).catch((e: unknown) => this.#host.log(`a message to dive ${n} of review ${id} was not sent: ${reason(e)}`));
    this.#chains.set(key, next);
    void next.then(() => {
      if (this.#chains.get(key) === next) this.#chains.delete(key);
    });
    this.#host.track(next);
  }

  /** Sends the dive's undelivered turns, in order. A call with nothing it may send does nothing, so calling it twice is harmless. */
  #deliver(id: ReviewId, n: DiveN): void {
    this.#chain(id, n, () => this.#sendWaiting(id, n));
  }

  /**
   * Sends each waiting turn in `seq` order, and stops at one that failed: nothing is ever sent past a failed turn, and
   * only the user's Retry sends one again. It reads no status before it sends. The dive is read again before each send,
   * since a landing or a drop ends the conversation.
   */
  async #sendWaiting(id: ReviewId, n: DiveN): Promise<void> {
    for (;;) {
      if (this.#host.closed()) return;
      const row = this.#store.dive(id, n);
      if (row === null || row.facts.kind !== "talking") return;
      const { thread, turns } = row.facts;
      const turn = turns.find((t) => t.kind !== "question" && t.delivery.state !== "sent");
      if (turn === undefined || turn.kind === "question" || turn.delivery.state === "failed") return;
      const question = turn.kind === "words" ? (turns.find((t) => t.kind === "question" && t.seq === turn.replyTo) ?? null) : null;
      const message = formatDiveReply({
        review: id,
        dive: n,
        turn: turn.kind === "retry" ? { kind: "retry" } : { kind: "words", text: turn.text, question: question?.kind === "question" ? question.number : null },
      });
      const sent = await this.#host.bridge.send(thread, message).catch((e: unknown): SendResult => ({ kind: "failed", error: reason(e) }));
      if (this.#host.closed()) return;
      const wrote = sent.kind === "sent" ? this.#store.markDiveTurnSent(id, n, turn.seq, thread, this.#at()) : this.#store.markDiveTurnFailed(id, n, turn.seq, thread, sent.error);
      // The turn went with a landing or a drop, or the thread was given up as lost, while T3 answered.
      if (!wrote) return;
      this.#forget(id, n);
      this.#host.changed(id);
      if (sent.kind === "failed") return;
      this.#readNow(id, n);
    }
  }

  /**
   * Tells a dropped dive's thread, behind any message already on its way to it. The send starts once the action that
   * dropped the dive has answered. One that fails is logged and dropped, and `close` logs the ones it never started.
   */
  #tell(id: ReviewId, n: DiveN, thread: ThreadId): void {
    const one: Untold = { review: id, n };
    this.#untold.add(one);
    this.#chain(id, n, async () => {
      await new Promise<void>((answered) => setImmediate(answered));
      if (this.#host.closed()) return;
      this.#untold.delete(one);
      const sent = await this.#host.bridge.send(thread, formatDroppedMessage(id, n)).catch((e: unknown): SendResult => ({ kind: "failed", error: reason(e) }));
      if (sent.kind === "failed") this.#host.log(`couldn't tell dive ${n} of review ${id} that it was dropped: ${sent.error}`);
    });
  }

  /**
   * What follows a drop, once its transaction is over. `rows` are the dives as they were just before it. Each one that
   * has a thread is told, and the window hears. A dive whose start is still in flight is told when T3 answers.
   */
  dropped(rows: readonly DiveRow[]): void {
    for (const row of rows) {
      this.#watch.delete(keyOf(row.review, row.n));
      const thread = diveThread(row.facts);
      if (thread !== null) this.#tell(row.review, row.n, thread);
      this.#host.changed(row.review);
    }
  }

  // ---- what the user does to a dive ----

  /** One of the user's five actions on a dive. `Reviews` runs it in the review's queue, and has refused a settled review. It never waits for T3. */
  act(review: ReviewSummary, action: DiveAction): Result<null> {
    const id = review.id;
    const row = this.#store.dive(id, action.dive);
    if (row === null) return fail("not_found", `review ${id} has no dive ${action.dive}`);
    const n = row.n;
    const phase = this.#phase(row);
    switch (action.kind) {
      case "answer_dive": {
        // One click posted twice is one turn, and the second is answered as the first was, whatever the dive did since.
        if (this.#store.hasDiveTurnKey(id, n, action.key)) return ok(null);
        if (!diveActions(phase).answer) return fail("invalid_action", NO_WORDS[phase.kind] ?? "This dive takes no words now.");
        const text = action.text.trim();
        if (text === "" || text.length > WORDS_MAX) return fail("usage", `a message to a dive is 1 to ${WORDS_MAX.toLocaleString("en-GB")} characters`);
        const turns = turnsOf(row);
        const answered = turns.some((t) => t.kind === "words" && t.replyTo === action.replyTo);
        // A question takes one reply. Words that name a question already answered, or none of this dive, go as plain words.
        const replyTo = action.replyTo !== null && !answered && turns.some((t) => t.kind === "question" && t.seq === action.replyTo) ? action.replyTo : null;
        this.#store.insertDiveTurn(id, n, { kind: "words", text, replyTo, key: action.key }, this.#at());
        this.#forget(id, n);
        this.#deliver(id, n);
        break;
      }
      case "retry_dive": {
        if (phase.kind === "start_failed") {
          this.#store.restartDive(id, n, this.#at());
          this.#launch(id, n);
        } else if (phase.kind === "lost") {
          // A new thread for the same selection. The user's words go to it again, in the order they wrote them.
          this.#store.transaction(() => this.#store.resetDiveThread(id, n, this.#at()));
          this.#launch(id, n);
        } else if (phase.kind === "unsent") {
          this.#store.clearDiveTurnErrors(id, n);
          this.#deliver(id, n);
        } else if (phase.kind === "run_failed" || phase.kind === "stopped") {
          if (!this.#store.hasDiveTurnKey(id, n, action.key)) this.#store.insertDiveTurn(id, n, { kind: "retry", key: action.key }, this.#at());
          this.#deliver(id, n);
        } else return ok(null);
        this.#forget(id, n);
        break;
      }
      case "drop_dive": {
        if (!isDiveOpen(phase)) return ok(null);
        this.#store.transaction(() => this.#store.dropDive(id, n, this.#at()));
        this.dropped([row]);
        return ok(null);
      }
      case "remove_dive":
      case "restore_dive": {
        if (row.facts.kind === "unstarted" || row.facts.kind === "talking") return fail("invalid_action", "Discard it instead.");
        if (row.facts.kind !== "landed") return ok(null);
        // A dive whose item was removed stays off the page. Put back, it would show under a later item of the same id.
        if (row.facts.goneAt !== null) return ok(null);
        // Neither touches another row. A dive nested in a binned one is hidden with it, and the sweep drops what is still in progress there once Undo has passed.
        if (action.kind === "remove_dive" && row.facts.removedAt === null) this.#store.setDiveRemoved(id, n, this.#at());
        else if (action.kind === "restore_dive" && row.facts.removedAt !== null) this.#store.setDiveRemoved(id, n, null);
        else return ok(null);
        break;
      }
    }
    this.#host.changed(id);
    return ok(null);
  }

  /** Drops every dive in progress of a review, hidden ones included, inside the caller's transaction. Answers the rows as they were, for `dropped`. */
  dropAll(id: ReviewId, at: string): DiveRow[] {
    const open = this.#store.dives(id).filter((row) => row.facts.kind === "unstarted" || row.facts.kind === "talking");
    for (const row of open) this.#store.dropDive(id, row.n, at);
    return open;
  }

  /**
   * What the removal of items does to their dives, inside the caller's transaction: one in progress is dropped, and a
   * landed one goes with its item for good, binned or not. Answers the dropped rows as they were, for `dropped`.
   */
  itemsRemoved(id: ReviewId, items: readonly ItemId[], at: string): DiveRow[] {
    const dropped: DiveRow[] = [];
    for (const row of this.#store.dives(id)) {
      if (!items.includes(row.item)) continue;
      if (row.facts.kind === "landed") this.#store.setDiveItemGone(id, row.n, at);
      else if (row.facts.kind === "unstarted" || row.facts.kind === "talking") {
        this.#store.dropDive(id, row.n, at);
        dropped.push(row);
      }
    }
    return dropped;
  }

  // ---- what a dive's agent does ----

  /**
   * `review ask`: the agent asks the user. The checks and the write happen with nothing between them, so a settle or a
   * Discard can't come between. A question the dive's log already ends with is written once.
   */
  ask(id: ReviewId, input: { readonly thread: ThreadId | null; readonly question: string; readonly options: readonly string[] }): Result<AskResult> {
    if (input.thread === null) return fail("usage", outsideThread("review ask"));
    const review = this.#store.review(id);
    if (review === null) return fail("not_found", `there is no review ${id}`);
    // The review is looked at before the dive, so a settled one takes nothing whatever state the dive is in.
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_TO_DIVE);
    const row = this.#store.diveByT3(id, input.thread);
    if (row === null) return fail("not_found", `this thread is no dive of review ${id}`);
    if (row.facts.kind === "dropped") return fail("invalid_action", DROPPED_TO_DIVE);
    if (row.facts.kind === "landed") return fail("invalid_action", LANDED_TO_DIVE);
    const question = input.question.trim();
    if (question === "" || question.length > QUESTION_MAX) return fail("usage", `a question is 1 to ${QUESTION_MAX} characters`);
    const options = input.options.map((option) => option.trim());
    if (options.length > OPTIONS_MAX || options.some((option) => option === "" || option.length > OPTION_MAX) || new Set(options).size !== options.length) {
      return fail("usage", `a question takes 0 to ${OPTIONS_MAX} options, each 1 to ${OPTION_MAX} characters, and no two alike`);
    }
    const turns = turnsOf(row);
    const last = turns.at(-1);
    if (last?.kind === "question" && last.text === question && JSON.stringify(last.options) === JSON.stringify(options)) return ok({ dive: row.n, question: last.number, repeated: true });
    this.#store.insertDiveTurn(id, row.n, { kind: "question", text: question, options }, this.#at());
    // A reading from before the question says nothing of the run that follows it, and a dive at rest is polled again.
    this.#forget(id, row.n);
    this.#host.changed(id);
    return ok({ dive: row.n, question: turns.filter((turn) => turn.kind === "question").length + 1, repeated: false });
  }

  /**
   * `review dive`: the agent lands the dive. Git is read first, and each snippet is checked against the tip once, here
   * and never again. Then the checks run again in the write's transaction, since the user may have settled or discarded
   * while git answered. The same words landed twice are written once.
   */
  async land(id: ReviewId, input: { readonly thread: ThreadId | null; readonly text: string }): Promise<Result<DiveResult>> {
    const thread = input.thread;
    if (thread === null) return fail("usage", outsideThread("review dive"));
    const standing = (): Result<{ readonly review: ReviewSummary; readonly project: ProjectRow; readonly row: DiveRow; readonly itemFiles: readonly string[] }> => {
      const review = this.#store.review(id);
      const project = review === null ? null : this.#store.project(review.projectId);
      if (review === null || project === null) return fail("not_found", `there is no review ${id}`);
      if (review.settledAt !== null) return fail("invalid_action", SETTLED_TO_DIVE);
      const row = this.#store.diveByT3(id, thread);
      if (row === null) return fail("not_found", `this thread is no dive of review ${id}`);
      const item = this.#host.item(id, row.item);
      // A landed dive that went with its item stays gone when an item of the same id is written again.
      if (item === null || (row.facts.kind === "landed" && row.facts.goneAt !== null)) return fail("invalid_action", ITEM_GONE_TO_DIVE);
      // A landed dive is not refused: its own thread may land it again, to clear a warning.
      if (row.facts.kind === "dropped") return fail("invalid_action", DROPPED_TO_DIVE);
      return ok({ review, project, row, itemFiles: item.files });
    };
    const first = standing();
    if (!first.ok) return first;
    const parsed = parseDive(input.text);
    if (!parsed.ok) return invalid(parsed.issues);
    const content = parsed.content;

    const tip = await this.#host.tip(first.data.review, first.data.project);
    const blobs = tip.tipBlobs;
    if (tip.git.kind !== "ok" || blobs === null) return fail("git_unavailable", "git can't read the tip now, so the dive can't be checked. Run this again.");
    const at = `the tip (${tip.git.tipSha.slice(0, 8)})`;
    const issues: Issue[] = [];
    for (const [i, snippet] of content.snippets.entries()) {
      const blob = blobs.get(snippet.file);
      const text = blob === undefined ? null : await this.#host.git.text(first.data.project.repoPath, blob);
      if (blob === undefined) issues.push(issue("invalid_dive", `${snippet.file} is not a file at ${at}`, { file: DIVE_FILE, pointer: `/snippets/${i}/file` }));
      else if (text === null) {
        issues.push(issue("invalid_dive", `${snippet.file} can't be read as text at ${at}, so its code can't be checked. Leave this snippet out.`, { file: DIVE_FILE, pointer: `/snippets/${i}/file` }));
      } else if (!snippetInFile(snippet.code, text)) {
        issues.push(
          issue("invalid_dive", `these lines are not next to each other in ${snippet.file} at ${at}. Copy whole lines from the file as it is, with no ellipsis.`, { file: DIVE_FILE, pointer: `/snippets/${i}/code` }),
        );
      }
    }
    if (issues.length > 0) return invalid(issues);
    if (this.#host.closed()) return fail("unavailable", "Review Assistant is closing.");

    const landed = this.#store.transaction((): Result<DiveResult> => {
      const now = standing();
      if (!now.ok) return now;
      const { row, itemFiles } = now.data;
      const result = { dive: row.n, item: row.item, section: row.section, topic: content.topic, warnings: diveIssues(content, DIVE_FILE) };
      if (row.facts.kind === "landed" && diveHash(row.facts.content) === diveHash(content)) return ok({ ...result, landed: "unchanged" });
      // The code the dive was written against: the item's files and the snippets' files, each path once. Storing the
      // paths keeps a later change to the item's own list from turning the dive stale.
      const files = [...new Set([...itemFiles, ...(row.diff === null ? [] : [row.diff.file]), ...content.snippets.map((snippet) => snippet.file)])];
      this.#store.landDive(id, row.n, { content, files, rev: fingerprint(files, blobs), at: this.#at() });
      return ok({ ...result, landed: row.facts.kind === "landed" ? "replaced" : "new" });
    });
    if (landed.ok && landed.data.landed !== "unchanged") {
      this.#forget(id, landed.data.dive);
      this.#host.changed(id);
    }
    return landed;
  }

  // ---- the poller ----

  /**
   * Drops the poller's reading of a dive and gives it a new epoch, so a status call still in flight for it is thrown
   * away, and a dive at rest is polled again. Every write to a dive's rows but a link calls it.
   */
  #forget(id: ReviewId, n: DiveN): DiveWatch {
    const watch: DiveWatch = { epoch: (this.#epochs += 1), reading: null, rest: null };
    this.#watch.set(keyOf(id, n), watch);
    return watch;
  }

  /** One status call at once, after a start answers and after each send T3 took. Nothing waits for it, and it never counts toward a run's end or toward rest. */
  #readNow(id: ReviewId, n: DiveN): void {
    const row = this.#store.dive(id, n);
    if (row === null || row.facts.kind !== "talking") return;
    this.#host.track(this.#read(id, n, row.facts.thread, false).catch((e: unknown) => this.#host.log(`a reading of dive ${n} of review ${id} was lost: ${reason(e)}`)));
  }

  /**
   * Asks T3 for a dive's status and takes the answer as its reading, unless the dive was written to while T3 answered.
   * An answer about a thread the dive no longer has is thrown away too, since a poll takes its rows once and can reach
   * a dive after Retry gave it a new thread. A link is stored from any answer that has one, thrown away or not, since a
   * link says nothing about a run. The store's check on the thread keeps a lost thread's link off the thread Retry
   * started in its place.
   */
  async #read(id: ReviewId, n: DiveN, thread: ThreadId, interval: boolean): Promise<void> {
    const key = keyOf(id, n);
    // A dive with no memory gets one here, so the first poll after the app starts counts.
    const epoch = (this.#watch.get(key) ?? this.#forget(id, n)).epoch;
    const result = await this.#host.bridge.status(thread).catch((e: unknown): StatusResult => ({ kind: "unreachable", error: reason(e) }));
    if (this.#host.closed()) return;
    if (result.kind === "ok" && result.status.link !== null && this.#store.setDiveLink(id, n, thread, result.status.link)) this.#host.changed(id);
    const watch = this.#watch.get(key);
    const row = this.#store.dive(id, n);
    if (watch === undefined || watch.epoch !== epoch || row === null || diveThread(row.facts) !== thread) return;
    const before = divePhase(row.facts, watch.reading);
    watch.reading = readingOf(result, watch.reading, interval);
    const after = divePhase(row.facts, watch.reading);
    if (interval) watch.rest = !waitsOnUser(after) ? null : { kind: after.kind, polls: watch.rest?.kind === after.kind ? watch.rest.polls + 1 : 1 };
    if (JSON.stringify(before) !== JSON.stringify(after)) this.#host.changed(id);
  }

  /**
   * The poller's tick. The sweep comes first and needs no dive to be polled. Then T3 is asked for the status of each
   * dive that is in progress, has a thread, is in a review that is not settled, and is not at rest. A dive is at rest
   * once `REST_POLLS` readings in a row gave it the same phase that waits on the user, and stays so until it is written to.
   * A tick that finds the last one still asking does only the sweep.
   */
  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    this.#sweep();
    if (this.#polling) return;
    this.#polling = true;
    try {
      const rows = this.#store.divesToPoll();
      const polled = new Set(rows.map((row) => keyOf(row.review, row.n)));
      // A dive that landed, was dropped or whose review was settled has left the set, and its memory goes with it.
      for (const key of [...this.#watch.keys()]) if (!polled.has(key)) this.#watch.delete(key);
      const due = rows.filter((row) => (this.#watch.get(keyOf(row.review, row.n))?.rest?.polls ?? 0) < REST_POLLS);
      let next = 0;
      const asker = async (): Promise<void> => {
        for (let row = due[next++]; row !== undefined; row = due[next++]) {
          const thread = diveThread(row.facts);
          if (thread !== null) await this.#read(row.review, row.n, thread, true).catch((e: unknown) => this.#host.log(`a reading of dive ${row?.n} of review ${row?.review} was lost: ${reason(e)}`));
        }
      };
      await Promise.all(Array.from({ length: Math.min(POLLS_AT_ONCE, due.length) }, asker));
    } finally {
      this.#polling = false;
    }
  }

  /** Drops each dive in progress nested in a dive binned over `UNDO_MS` ago, and tells its thread. Until then Undo brings it back whole. */
  #sweep(): void {
    const rows = this.#store.divesUnderRemoved(new Date(this.#host.now().getTime() - UNDO_MS).toISOString());
    if (rows.length === 0) return;
    const at = this.#at();
    this.#store.transaction(() => {
      for (const row of rows) this.#store.dropDive(row.review, row.n, at);
    });
    this.dropped(rows);
  }

  /** One asking for the link of each dive that has a thread and none, as the app starts. A poll's reading gives it too. */
  async askMissingLinks(): Promise<void> {
    for (const row of this.#store.divesWithoutLink()) {
      const thread = diveThread(row.facts);
      if (thread === null) continue;
      const link = await this.#host.bridge.link(thread);
      if (this.#host.closed()) return;
      if (link !== null && this.#store.setDiveLink(row.review, row.n, thread, link)) this.#host.changed(row.review);
    }
  }
}
