/**
 * Queue questions in order per comment chain. Questions owns the read-only sessions and
 * writes each final answer back to the chain. Reviews owns the review queue and events.
 */
import type { AgentRuntime } from "./agentRuntime";
import { agentChainOf, ITEM_GONE, WORDS_USAGE, wordsOf } from "./chains";
import type { TipReading } from "./tip";
import { Questions, type PrivateQuestions } from "./learning/questions";
import type { Starter } from "./learning/session";
import type { Clarification, Delivered } from "./learning/types";
import { CLOSED_BEFORE_START, CLOSED_MID_SEND, Lanes, unfinished } from "./lanes";
import { asksOwed, roundRetries } from "./machines";
import { SETTLED_TO_AUTHOR } from "./rounds";
import type { ChainRow, Store } from "./store";
import {
  fail,
  ok,
  reason,
  type AgentAsk,
  type AskStatus,
  type ChainN,
  type ChainView,
  type ItemContent,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type Shown,
  type ShownThread,
  type ThreadId,
  type UserAction,
} from "./types";

const NOT_AT_REST = "Only an Ask that was not sent, or that stopped, failed or was lost, can be sent again.";
const SETTLED_FIRST = "The review was settled before this Ask was sent.";
const ANSWERED_BY_ITS_WORDS = "This session's last message is its answer. It is written into the chain by itself, so send no reply.";

/** What the Asks need of the service they are part of. */
export type AsksHost = {
  readonly store: Store;
  readonly bridge: Pick<AgentRuntime, "status">;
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
  /** The provider for read-only question sessions. */
  readonly private: PrivateQuestions;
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

export class Asks {
  readonly #host: AsksHost;
  readonly #store: Store;
  /** The messages on their way to each chain's Ask thread, one lane for each chain. */
  readonly #lanes: Lanes;
  readonly #private: Questions;

  constructor(host: AsksHost) {
    this.#host = host;
    this.#store = host.store;
    this.#lanes = new Lanes(host.track);
    this.#private = new Questions({ ...host, deliver: (review, chain) => this.deliver(review, chain) });
  }

  /**
   * What an app that closed mid-send left behind. A start it never heard back from reads as not sent, and so does a send,
   * each with a note to look in T3 first. The app never sends twice by itself.
   */
  reopen(): void {
    this.#private.reopen(CLOSED_BEFORE_START, CLOSED_MID_SEND);
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  // ---- reading ----

  /** How a chain's Asks stand, or null for a chain with none. A settled review's Ask thread is read no more. */
  status(review: ReviewSummary, chain: ChainRow): AskStatus | null {
    return this.#private.status(review, chain);
  }

  /** A chain's Ask as the window draws it: how its Asks stand, and its thread's page in T3. */
  view(review: ReviewSummary, chain: ChainRow): AskView | null {
    const status = this.status(review, chain);
    if (status === null) return null;
    const view = { status, link: null };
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
    return this.#private.clarification(chain) ?? null;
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
  act(review: ReviewSummary, action: AskAction, clarify = false, inserted?:()=>void): Result<null> {
    const id = review.id;
    const row = this.#store.chain(id, action.chain);
    if (row === null) return fail("not_found", `review ${id} has no chain ${action.chain}`);
    const status = this.status(review, row);
    if (action.kind === "ask_chain") {
      if (row.goneAt !== null) return fail("invalid_action", ITEM_GONE);
      const text = wordsOf(action.text);
      if (text === null) return fail("usage", WORDS_USAGE);
      this.#store.transaction(() => {
        if (row.facts.approvedAt !== null) this.#private.dismiss(row);
        this.#store.insertChainEntry(id, row.n, { kind: "ask", text }, this.#at());
        inserted?.();
        this.#store.setChainApproved(id, row.n, null);
        if (clarify) this.#clarify(id, row.n);
        // A new Ask goes whatever became of the last one, so an Ask at rest is taken up again first.
        if (status !== null && roundRetries(status)) this.#revive(id, row, status, false);
      });
    } else {
      if (status === null) return fail("invalid_action", `Chain ${row.n} has no Ask.`);
      if (!roundRetries(status)) return fail("invalid_action", NOT_AT_REST);
      this.#store.transaction(() => {
        if (row.facts.approvedAt !== null) this.#store.setChainApproved(id, row.n, null);
        this.#revive(id, row, status, true);
      });
    }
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
    if (ask !== undefined) this.#private.clarify(id, chain, ask.seq);
  }

  /** Takes up a chain's Asks again after they came to rest, as `askRevival` says. */
  #revive(id: ReviewId, row: ChainRow, status: AskStatus, again: boolean): void {
    return this.#private.takeUp(row, status);
  }

  // ---- delivery ----

  /**
   * Sends the chain's waiting Asks behind any message already on its way to its thread. Calling it twice is harmless. A
   * send that throws leaves its Ask not sent, with a note to look in T3 first, so it never reads as working for good.
   */
  deliver(id: ReviewId, chain: ChainN): void {
    this.#lanes.add(
      keyOf(id, chain),
      () => this.#private.send(id, chain, SETTLED_FIRST),
      (e: unknown) => {
        // On shutdown the next open accounts for any undelivered words.
        if (this.#host.closed()) return;
        this.#host.log(`an Ask in chain ${chain} of review ${id} was not sent: ${reason(e)}`);
        this.#store.failUnansweredAsks({ review: id, n: chain }, unfinished(e), unfinished(e));
        this.#host.changed(id);
      },
    );
  }

  refuseReply(id: ReviewId): Result<never> {
    const review = this.#store.review(id);
    if (review === null) return fail("not_found", `there is no review ${id}`);
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_TO_AUTHOR);
    return fail("invalid_action", ANSWERED_BY_ITS_WORDS);
  }

  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    return this.#private.poll();
  }
}
