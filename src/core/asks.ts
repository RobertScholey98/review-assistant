/**
 * Asks: the user's questions in a comment chain, answered into the chain by a T3 thread of the chain's own. This is the
 * part of the `Reviews` service that knows Asks. `Reviews` owns the queue, the events and the reading of git, and hands
 * them in. `Chains` writes the user's words, and this sends them.
 *
 * A chain has one Ask thread at most. Its first Ask starts it with no worktree, and each later Ask is sent to it as its
 * next turn, one at a time and in order. An Ask's status is derived on every read from the chain's rows and the poller's
 * last reading of its thread, which lives in memory here.
 *
 * With `private` sessions the same actions go to `learning/questions.ts`, which answers a chain from the last message of
 * a read-only session. Without them an agent answers with `review reply`, as before.
 */
import { agentChainOf, ITEM_GONE, WORDS_USAGE, wordsOf } from "./chains";
import type { TipReading } from "./dives";
import { Questions, type PrivateQuestions } from "./learning/questions";
import type { Starter } from "./learning/session";
import type { Clarification, Delivered } from "./learning/types";
import { CLOSED_BEFORE_START, CLOSED_MID_SEND, Lanes, unfinished, type Tells } from "./lanes";
import { askRevival, asksOwed, askStatus, askTitle, formatAskMessage, formatAskSettledMessage, roundAtRest, roundRetries } from "./machines";
import { SETTLED_TO_AUTHOR } from "./rounds";
import type { ChainRow, ProjectRow, Store } from "./store";
import {
  fail,
  ok,
  reason,
  type AgentAsk,
  type AgentBridge,
  type AskStatus,
  type ChainN,
  type ChainView,
  type Issue,
  type ItemContent,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type Shown,
  type ShownThread,
  type SendResult,
  type StartResult,
  type ThreadId,
  type UserAction,
} from "./types";
import { replyIssues } from "./voice";
import { T3Watch, type Watched } from "./watch";

const NOT_AT_REST = "Only an Ask that was not sent, or that stopped, failed or was lost, can be sent again.";
const SETTLED_FIRST = "The review was settled before this Ask was sent.";
const ANSWERED_BY_ITS_WORDS = "This session's last message is its answer. It is written into the chain by itself, so send no reply.";
const ITEM_GONE_TO_ASK = "This chain's item was removed from the review, so there is nothing to answer. Settle this T3 thread and say so in one line.";

/** What the Asks need of the service they are part of. */
export type AsksHost = {
  readonly store: Store;
  readonly bridge: AgentBridge;
  /** The news of a settle still to send, which bring back cancels. */
  readonly tells: Tells;
  /** The `review` command's own path, and the app's home when it isn't the default, for an Ask's message. */
  readonly cli: string | null;
  readonly agentHome: string | null;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  /** Tells the window a review changed. No list shows an Ask, so the lists are told nothing. */
  readonly changed: (review: ReviewId) => void;
  /** Hears where a thread T3 answered for is, so the window can say when T3 gave it a worktree it did not ask for. */
  readonly shown: (thread: ShownThread, shown: Shown) => void;
  /**
   * Starts a T3 thread from the folders a thread on the tip branch starts from, in the same order. A start that names its
   * own folder, as a private question's does, runs there and nowhere else.
   */
  readonly start: Starter;
  /** An item's words as the review has them now, or null for an item it doesn't have. */
  readonly item: (review: ReviewId, item: ItemId) => ItemContent<unknown> | null;
  /** The private provider. Without it an Ask goes to a T3 thread that answers with `review reply`. */
  readonly private?: PrivateQuestions;
};

/** A chain's Ask as the window draws it. All but the status and link are of a private session alone. */
export type AskView = NonNullable<ChainView["ask"]> & {
  /** Why the last run gave no answer, while the questions wait to be sent again. */
  readonly problem?: string;
  /** The questions each answer answers: the seq of the reply, then those of the Asks. */
  readonly answers?: Readonly<Record<string, readonly number[]>>;
  /** The commits each answer was read at, by the seq of the reply. An answer from before this was kept has none. */
  readonly sources?: Readonly<Record<string, Delivered>>;
  /** The reply that waits for the user to decide. It is gone once they reply, ask for the change or approve the chain. */
  readonly clarification?: Clarification;
  /** The Asks sent to find out what was meant, by seq, settled or not. They label the history and block nothing. */
  readonly clarifying?: readonly number[];
  /** Replies that actually asked the reviewer to decide, including settled ones. */
  readonly clarificationReplies?: readonly number[];
};

type AskAction = Extract<UserAction, { readonly kind: "ask_chain" | "retry_ask" }>;

const keyOf = (review: ReviewId, chain: ChainN): string => `${review}:${chain}`;
const threadOf = (chain: ChainRow): ThreadId | null => (chain.ask.kind === "started" ? chain.ask.thread : null);

export class Asks {
  readonly #host: AsksHost;
  readonly #store: Store;
  /** The poller's last reading of each chain's Ask thread. An Ask at rest is read no more until it is sent again. */
  readonly #watch: T3Watch<AskStatus>;
  /** The messages on their way to each chain's Ask thread, one lane for each chain. */
  readonly #lanes: Lanes;
  readonly #private: Questions | null;

  constructor(host: AsksHost) {
    this.#host = host;
    this.#store = host.store;
    this.#watch = new T3Watch<AskStatus>({ bridge: host.bridge, closed: host.closed, track: host.track, log: host.log, rests: roundAtRest, shown: host.shown, restPolls: 1 });
    this.#lanes = new Lanes(host.track);
    this.#private = host.private === undefined ? null : new Questions({ ...host, private: host.private, deliver: (review, chain) => this.deliver(review, chain) });
  }

  /**
   * What an app that closed mid-send left behind. A start it never heard back from reads as not sent, and so does a send,
   * each with a note to look in T3 first. The app never sends twice by itself.
   */
  reopen(): void {
    if (this.#private !== null) this.#private.reopen(CLOSED_BEFORE_START, CLOSED_MID_SEND);
    else this.#store.failUnansweredAsks(null, CLOSED_BEFORE_START, CLOSED_MID_SEND);
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  // ---- reading ----

  /** How a chain's Asks stand, or null for a chain with none. A settled review's Ask thread is read no more. */
  status(review: ReviewSummary, chain: ChainRow): AskStatus | null {
    if (this.#private !== null) return this.#private.status(review, chain);
    const reading = threadOf(chain) === null ? null : this.#watch.reading(keyOf(review.id, chain.n));
    return askStatus(chain.ask, chain.facts.entries, reading, review.settledAt !== null);
  }

  /** A chain's Ask as the window draws it: how its Asks stand, and its thread's page in T3. */
  view(review: ReviewSummary, chain: ChainRow): AskView | null {
    const status = this.status(review, chain);
    if (status === null) return null;
    const view = { status, link: chain.ask.kind === "started" ? chain.ask.link : null };
    if (this.#private === null) return view;
    const problem = this.#private.problem(review.id, chain.n);
    const clarification = this.#private.clarification(chain);
    return {
      ...view,
      answers: this.#private.answers(review.id, chain.n),
      sources: this.#private.sources(review.id, chain.n),
      ...(problem === null ? {} : { problem }),
      ...(clarification === null ? {} : { clarification }),
      ...this.#private.clarificationHistory(review.id, chain.n),
    };
  }

  /** The reply in a chain that waits for the user to decide, which approving its item must not settle for them. */
  clarification(chain: ChainRow): Clarification | null {
    return this.#private?.clarification(chain) ?? null;
  }

  /** The chain a thread answers Asks in, when it is one of the review's Ask threads. */
  chainOf(review: ReviewId, thread: ThreadId | null): ChainRow | null {
    return thread === null ? null : this.#store.chainByAsk(review, thread);
  }

  /** What `review context` tells a chain's Ask thread. `items` holds the review's items by id. */
  agentAsk(chain: ChainRow, tip: TipReading, items: ReadonlyMap<ItemId, ItemContent<unknown>>): AgentAsk {
    return { ...agentChainOf(chain, tip, items), questions: asksOwed(chain.facts.entries).map((ask) => ask.text) };
  }

  // ---- what the user does ----

  /** The user's Ask in a chain they have, and Retry. `Reviews` runs them in the review's queue, and has refused a settled review. `clarify` asks a private session what the words mean. */
  act(review: ReviewSummary, action: AskAction, clarify = false): Result<null> {
    const id = review.id;
    const row = this.#store.chain(id, action.chain);
    if (row === null) return fail("not_found", `review ${id} has no chain ${action.chain}`);
    const status = this.status(review, row);
    if (action.kind === "ask_chain") {
      if (row.goneAt !== null) return fail("invalid_action", ITEM_GONE);
      const text = wordsOf(action.text);
      if (text === null) return fail("usage", WORDS_USAGE);
      this.#store.transaction(() => {
        if (row.facts.approvedAt !== null) this.#private?.dismiss(row);
        this.#store.insertChainEntry(id, row.n, { kind: "ask", text }, this.#at());
        this.#store.setChainApproved(id, row.n, null);
        if (clarify) this.#clarify(id, row.n);
        // A new Ask goes whatever became of the last one, so an Ask at rest is taken up again first.
        if (status !== null && roundRetries(status)) this.#revive(id, row, status, false);
      });
    } else {
      if (status === null) return fail("invalid_action", `Chain ${row.n} has no Ask.`);
      if (!roundRetries(status)) return fail("invalid_action", NOT_AT_REST);
      this.#store.transaction(() => this.#revive(id, row, status, true));
    }
    // A private run still at work keeps what was read of it. Its answer comes before the new Ask is sent.
    if (this.#private === null) this.#watch.forget(keyOf(id, row.n));
    this.deliver(id, row.n);
    this.#host.changed(id);
    return ok(null);
  }

  /** Sends the first Ask of a chain just made. `clarify` asks a private session what the words mean. */
  begin(id: ReviewId, chain: ChainN, clarify = false): void {
    if (clarify) this.#store.transaction(() => this.#clarify(id, chain));
    this.deliver(id, chain);
  }

  #clarify(id: ReviewId, chain: ChainN): void {
    const ask = this.#store.chain(id, chain)?.facts.entries.findLast((entry) => entry.kind === "ask");
    if (ask !== undefined) this.#private?.clarify(id, chain, ask.seq);
  }

  /** Takes up a chain's Asks again after they came to rest, as `askRevival` says. */
  #revive(id: ReviewId, row: ChainRow, status: AskStatus, again: boolean): void {
    if (this.#private !== null) return this.#private.takeUp(row, status);
    const { dropThread, resend } = askRevival(status, row.facts.entries, again);
    this.#store.clearAskErrors(id, row.n);
    const thread = threadOf(row);
    if (dropThread && thread !== null) this.#store.dropAskThread(id, row.n, thread);
    if (resend !== null) this.#store.resendAsk(id, row.n, resend);
  }

  /**
   * Tells each Ask thread of a review that still owes an answer that the review is settled, once the settle has
   * answered, behind any message on its way to it. A thread whose start is on its way is told once T3 answers.
   */
  settled(review: ReviewId): void {
    // A private session is told nothing, since a message would only start another run.
    if (this.#private !== null) return;
    for (const chain of this.#store.reviewChains(review)) {
      const thread = threadOf(chain);
      if (thread !== null && asksOwed(chain.facts.entries).length > 0) this.#tell(review, chain.n, thread);
    }
  }

  #tell(review: ReviewId, chain: ChainN, thread: ThreadId): void {
    const tell = { review, to: `the Ask thread of chain ${chain} of review ${review}`, news: "that the review is settled" };
    this.#lanes.add(keyOf(review, chain), this.#host.tells.step(tell, thread, formatAskSettledMessage(review, chain), () => true), (e: unknown) =>
      this.#host.log(`a message to the Ask thread of chain ${chain} of review ${review} was not sent: ${reason(e)}`),
    );
  }

  // ---- delivery ----

  /**
   * Sends the chain's waiting Asks behind any message already on its way to its thread. Calling it twice is harmless. A
   * send that throws leaves its Ask not sent, with a note to look in T3 first, so it never reads as working for good.
   */
  deliver(id: ReviewId, chain: ChainN): void {
    this.#lanes.add(
      keyOf(id, chain),
      () => this.#private?.send(id, chain, SETTLED_FIRST) ?? this.#sendWaiting(id, chain),
      (e: unknown) => {
        // On shutdown the next open accounts for any undelivered words.
        if (this.#host.closed()) return;
        this.#host.log(`an Ask in chain ${chain} of review ${id} was not sent: ${reason(e)}`);
        this.#store.failUnansweredAsks({ review: id, n: chain }, unfinished(e), unfinished(e));
        this.#host.changed(id);
      },
    );
  }

  /**
   * Sends each of the chain's waiting Asks, oldest first, and stops at one T3 refused: nothing is sent past it, and only
   * the user's Retry or next Ask sends it again. With no thread, the Ask starts one with itself as the first message. A
   * thread T3 no longer has is let go, and the Ask starts another. The rows are read again before each send.
   */
  async #sendWaiting(id: ReviewId, n: ChainN): Promise<void> {
    for (;;) {
      if (this.#host.closed()) return;
      const review = this.#store.review(id);
      const project = review === null ? null : this.#store.project(review.projectId);
      const row = this.#store.chain(id, n);
      if (review === null || project === null || row === null) return;
      const ask = row.facts.entries.find((entry) => entry.kind === "ask" && entry.delivery.state !== "sent");
      if (ask?.kind !== "ask" || ask.delivery.state === "failed") return;
      if (review.settledAt !== null) {
        this.#store.failAsk(id, n, ask.seq, SETTLED_FIRST);
        this.#host.changed(id);
        return;
      }
      const item = row.anchor.kind === "review" ? null : this.#host.item(id, row.anchor.item);
      const message = formatAskMessage({ review: id, chain: n, about: row.anchor, sections: item?.sections ?? null, story: item?.story, question: ask.text, cli: this.#host.cli, home: this.#host.agentHome });
      const thread = threadOf(row);
      if (thread === null) {
        if (row.ask.kind === "none" && row.ask.error !== null) return;
        const started = await this.#host.start(review, project, { title: askTitle(ask.text), message, worktree: null }).catch((e: unknown): StartResult => ({ kind: "failed", error: reason(e) }));
        if (this.#host.closed()) return;
        if (started.kind === "failed") this.#store.setAskStartError(id, n, started.error);
        // The review was deleted while T3 answered. The thread it started is told nothing, as a deleted review's threads never are.
        else if (!this.#store.setAskThread(id, n, started.thread, ask.seq, this.#at())) return;
        this.#reached(id, n, started.kind === "started" ? started.thread : null);
        if (started.kind === "failed") return;
        // A settle while T3 answered told every Ask thread it had, and this one is told as they were.
        if (this.#store.review(id)?.settledAt !== null) this.#tell(id, n, started.thread);
        continue;
      }
      const sent = await this.#host.bridge.send(thread, message).catch((e: unknown): SendResult => ({ kind: "failed", error: reason(e) }));
      if (this.#host.closed()) return;
      const wrote =
        sent.kind === "sent"
          ? this.#store.markAskSent(id, n, ask.seq, thread, this.#at())
          : sent.kind === "gone"
            ? this.#store.dropAskThread(id, n, thread)
            : this.#store.markAskFailed(id, n, ask.seq, thread, sent.error);
      // The chain's thread was let go, or the chain went with its review, while T3 answered.
      if (!wrote) return;
      this.#reached(id, n, sent.kind === "sent" ? thread : null);
      if (sent.kind === "failed") return;
    }
  }

  /** A start or a send answered: the chain's reading starts again, and one is taken at once of a thread that took the Ask. */
  #reached(id: ReviewId, n: ChainN, thread: ThreadId | null): void {
    this.#watch.forget(keyOf(id, n));
    this.#host.changed(id);
    if (thread !== null) this.#watch.readNow(this.#watched(id, n, thread));
  }

  // ---- what an Ask thread does ----

  /**
   * `review reply` from the Ask thread of `own`, the chain `chainOf` found for it: the answer to every Ask it owes. It
   * answers that chain and no other. The checks and the write happen with nothing between them, so a settle can't come
   * between. A `style` warning never stops a reply.
   */
  reply(id: ReviewId, own: ChainRow, input: { readonly chain: ChainN; readonly text: string }): Result<{ readonly warnings: readonly Issue[] }> {
    const review = this.#store.review(id);
    if (review === null) return fail("not_found", `there is no review ${id}`);
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_TO_AUTHOR);
    if (this.#private !== null) return fail("invalid_action", ANSWERED_BY_ITS_WORDS);
    if (input.chain !== own.n) return fail("invalid_action", `This thread answers the Asks of chain ${own.n}, so it takes no reply on chain ${input.chain}.`);
    if (own.goneAt !== null) return fail("invalid_action", ITEM_GONE_TO_ASK);
    const text = wordsOf(input.text);
    if (text === null) return fail("usage", WORDS_USAGE);
    this.#store.insertChainEntry(id, own.n, { kind: "reply", text, by: { kind: "ask" } }, this.#at());
    this.#watch.forget(keyOf(id, own.n));
    this.#host.changed(id);
    return ok({ warnings: replyIssues(text) });
  }

  // ---- the poller ----

  /** A chain's Ask thread as the poller reads it. An answer about a thread the chain no longer has is thrown away. */
  #watched(id: ReviewId, n: ChainN, thread: ThreadId): Watched<AskStatus> {
    return {
      key: keyOf(id, n),
      thread,
      kind: "ask",
      name: `the Ask thread of chain ${n} of review ${id}`,
      now: () => {
        const review = this.#store.review(id);
        const row = this.#store.chain(id, n);
        if (review === null || row === null || threadOf(row) !== thread) return null;
        return (reading) => askStatus(row.ask, row.facts.entries, reading, review.settledAt !== null) ?? { kind: "answered" };
      },
      link: (link) => this.#store.setAskLink(id, n, thread, link),
      changed: () => this.#host.changed(id),
    };
  }

  /**
   * The poller's tick: one reading of each Ask thread that owes an answer, as `chainsOwingAnswers` picks them, unless it
   * is at rest. Its memory goes once the thread has answered.
   */
  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    if (this.#private !== null) return this.#private.poll();
    await this.#watch.poll(() =>
      this.#store.chainsOwingAnswers().flatMap((row) => {
        const thread = threadOf(row);
        return thread === null ? [] : [this.#watched(row.review, row.n, thread)];
      }),
    );
  }
}
