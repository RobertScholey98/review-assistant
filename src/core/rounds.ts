/**
 * Rounds: the user's requests in comment chains, sent to the review's author as one message. This is the part of the
 * `Reviews` service that knows rounds. `Reviews` owns the queue, the events and the reading of git, and hands them in.
 *
 * The open round has no row: it is every request no send has taken. A send writes the round's row and stamps its
 * requests in one transaction, then delivers. A round's status is derived on every read from its row, its requests'
 * replies and the poller's last reading of the author's thread, which lives in memory here.
 */
import { WORDS_USAGE, wordsOf } from "./chains";
import { outsideThread, type TipReading } from "./dives";
import {
  asksAbout,
  authorRun,
  chainReply,
  chainRound,
  chainState,
  commentTrailer,
  formatRoundMessage,
  noTipCheckout,
  roundAtRest,
  roundRetries,
  roundStatus,
  roundWords,
  reviewThreadKind,
  threadTitle,
  unanswered,
} from "./machines";
import type { ChainRow, ProjectRow, Store, ThreadRow } from "./store";
import {
  fail,
  ok,
  reason,
  type AgentBridge,
  type AgentRounds,
  type AskStatus,
  type ChainN,
  type Issue,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewRounds,
  type ReviewSummary,
  type Shown,
  type ShownThread,
  type RoundChain,
  type RoundN,
  type RoundStatus,
  type StartInput,
  type StartResult,
  type ThreadId,
  type ThreadN,
  type UserAction,
} from "./types";
import { CLOSED_MID_SEND, Lanes, unfinished } from "./lanes";
import { replyIssues } from "./voice";
import { T3Watch, type Watched } from "./watch";

const EMPTY = "The open round has no requests to send.";
const NOT_AT_REST = "Only a round that was not sent, or that stopped, failed or was lost, can be sent again.";
const SETTLED_FIRST = "The review was settled before this round was sent.";
/** What `review reply` is told on a settled review, from the author or an Ask's thread. */
export const SETTLED_TO_AUTHOR = "This review is settled, so it takes no reply. Settle this T3 thread and stop.";

/** What the rounds need of the service they are part of. */
export type RoundsHost = {
  readonly store: Store;
  readonly bridge: AgentBridge;
  /** The `review` command's own path, and the app's home when it isn't the default, for the round's message. */
  readonly cli: string | null;
  readonly agentHome: string | null;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  /** Tells the window a review changed, and its lists too, since an author a send starts is one more thread. */
  readonly changed: (review: ReviewId) => void;
  /** Hears where a thread T3 answered for is, so the window can say when T3 gave it a worktree it did not ask for. */
  readonly shown: (thread: ShownThread, shown: Shown) => void;
  /** Reads git for a review now. */
  readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading>;
  /** Starts a T3 thread from the folders a thread on the tip branch starts from, in the same order. */
  readonly start: (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => Promise<StartResult>;
  /** Asks T3 where a thread's page is and stores it. It never rejects. */
  readonly link: (review: ReviewId, n: ThreadN, thread: ThreadId) => Promise<void>;
  /** Tells an author a settle closed that the review is settled, as the settle tells each thread it closes. */
  readonly settled: (review: ReviewId, closed: ThreadRow) => void;
};

type RoundAction = Extract<UserAction, { readonly kind: "send_round" | "retry_round" }>;

/** A reading is of the author's thread, so every round sent to one author shares it. */
const keyOf = (review: ReviewId, author: ThreadN): string => `${review}:${author}`;

export class Rounds {
  readonly #host: RoundsHost;
  readonly #store: Store;
  /** The poller's last reading of each author a sent round owes replies. A round at rest is read no more until it is sent again. */
  readonly #watch: T3Watch<RoundStatus>;
  /** The deliveries on their way, one lane for each review, so its rounds reach T3 in order. */
  readonly #lanes: Lanes;

  constructor(host: RoundsHost) {
    this.#host = host;
    this.#store = host.store;
    this.#watch = new T3Watch<RoundStatus>({ bridge: host.bridge, closed: host.closed, track: host.track, log: host.log, rests: roundAtRest, shown: host.shown, restPolls: 1 });
    this.#lanes = new Lanes(host.track);
  }

  /** A round the app never heard back about reads as not sent, with a note to look in T3 first. The app never sends twice by itself. */
  reopen(): void {
    this.#store.failSendingRounds(CLOSED_MID_SEND);
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  // ---- reading ----

  /** How each round of a review stands now, by number. A settled review's author is read no more. */
  statuses(review: ReviewSummary, chains: readonly ChainRow[] | null = null): Map<RoundN, RoundStatus> {
    const rounds = this.#store.rounds(review.id);
    if (rounds.length === 0) return new Map();
    const facts = (chains ?? this.#store.reviewChains(review.id)).map((chain) => chain.facts);
    const settled = review.settledAt !== null;
    return new Map(
      rounds.map((round) => [
        round.n,
        roundStatus(round.delivery, unanswered(facts, round.n), round.author === null ? null : this.#watch.reading(keyOf(review.id, round.author)), settled),
      ]),
    );
  }

  /**
   * The open round and each round underway, as the window lists them. `titles` names the review's items by id, and `ask`
   * gives how a chain's Asks stand, which its state reads too.
   */
  view(review: ReviewSummary, titles: ReadonlyMap<ItemId, string>, ask: (chain: ChainRow) => AskStatus | null): ReviewRounds {
    const chains = this.#store.reviewChains(review.id);
    const statuses = this.statuses(review, chains);
    const rows = (round: RoundN | null): RoundChain[] =>
      chains.flatMap((chain): RoundChain[] => {
        const request = chain.facts.entries.findLast((entry) => entry.kind === "request" && entry.round === round);
        if (request === undefined) return [];
        const { anchor } = chain;
        const latest = chainRound(chain.facts.entries);
        const item = anchor.kind === "review" ? null : { id: anchor.item, title: chain.goneAt === null ? (titles.get(anchor.item) ?? null) : null };
        const state = chainState(chain.facts, latest === null ? null : (statuses.get(latest) ?? null), ask(chain));
        return [{ chain: chain.n, item, words: roundWords(request.text), state, owed: round !== null && chainReply(chain.facts, new Set([round])) === "owed" }];
      });
    return {
      open: rows(null),
      underway: [...statuses].filter(([, status]) => status.kind !== "answered").map(([n, status]) => ({ n, status, chains: rows(n) })),
    };
  }

  // ---- what the author does ----

  /** The rounds a thread was sent, by number. A Retry that reaches another author makes it that author's round. */
  #sentTo(review: ReviewId, thread: ThreadN): Set<RoundN> {
    return new Set(this.#store.rounds(review).flatMap((round) => (round.author === thread ? [round.n] : [])));
  }

  /** Whether a round was ever sent to a thread. Its work is then on the tip, whatever mode it was started in. */
  sentAny(review: ReviewId, thread: ThreadN): boolean {
    return this.#sentTo(review, thread).size > 0;
  }

  /**
   * What the rounds ask of a thread while it is the review's author: each round sent to it that still owes a reply, and
   * every chain those rounds ask about. Null for any other thread, on a settled review, and once no round sent to it owes
   * a reply. `titles` names the review's items by id.
   */
  forAuthor(review: ReviewSummary, thread: ThreadN, titles: ReadonlyMap<ItemId, string>): AgentRounds | null {
    if (review.settledAt !== null || this.#store.author(review.id) !== thread) return null;
    const chains = this.#store.reviewChains(review.id);
    const facts = chains.map((chain) => chain.facts);
    const rounds = [...this.#sentTo(review.id, thread)].filter((n) => unanswered(facts, n) > 0);
    if (rounds.length === 0) return null;
    const owing = new Set(rounds);
    return {
      rounds,
      chains: chains
        .filter((chain) => asksAbout(chain.facts, owing))
        .map(({ n, anchor, goneAt, facts }) => ({
          n,
          about: anchor,
          itemTitle: anchor.kind === "review" || goneAt !== null ? null : (titles.get(anchor.item) ?? null),
          entries: facts.entries,
          reply: chainReply(facts, owing),
          trailer: commentTrailer(review.id, n),
        })),
    };
  }

  /**
   * `review reply`: the author answers a chain a round sent it. It waits in no queue. The checks and the write happen with
   * nothing between them, so a settle can't come between. A `style` warning never stops a reply. It answers with the
   * chains the rounds sent to the author still owe a reply, by number.
   */
  reply(
    id: ReviewId,
    input: { readonly thread: ThreadId | null; readonly chain: ChainN; readonly text: string },
  ): Result<{ readonly review: ReviewSummary; readonly warnings: readonly Issue[]; readonly owed: readonly ChainN[] }> {
    if (input.thread === null) return fail("usage", outsideThread("review reply", "the review's author thread"));
    const review = this.#store.review(id);
    if (review === null) return fail("not_found", `there is no review ${id}`);
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_TO_AUTHOR);
    const caller = this.#store.threadByT3(id, input.thread);
    if (caller === null || caller.n !== this.#store.author(id)) return fail("not_found", `this thread is not the author of review ${id}`);
    const chains = this.#store.reviewChains(id);
    const chain = chains.find((c) => c.n === input.chain);
    if (chain === undefined) return fail("not_found", `review ${id} has no chain ${input.chain}`);
    const sent = this.#sentTo(id, caller.n);
    if (!asksAbout(chain.facts, sent)) return fail("invalid_action", `No round sent to this thread asks about chain ${chain.n}, so it takes no reply from here.`);
    const text = wordsOf(input.text);
    if (text === null) return fail("usage", WORDS_USAGE);
    this.#store.insertChainEntry(id, chain.n, { kind: "reply", text, by: { kind: "author", thread: caller.n } }, this.#at());
    this.#host.changed(id);
    // The reply answers every request before it, so its own chain owes nothing now.
    const owed = chains.flatMap(({ n, facts }) => (n !== chain.n && chainReply(facts, sent) === "owed" ? [n] : []));
    return ok({ review, warnings: replyIssues(text), owed });
  }

  // ---- what the user does ----

  /**
   * Send and Retry. `Reviews` runs them in the review's queue, and has refused a settled review. Either one writes the
   * round as waiting and answers, and the send goes on behind any other of the review's rounds still on its way.
   */
  async act(review: ReviewSummary, project: ProjectRow, action: RoundAction): Promise<Result<null>> {
    const id = review.id;
    if (action.kind === "send_round" && this.#store.openRequests(id) === 0) return fail("invalid_action", EMPTY);
    if (action.kind === "retry_round") {
      const status = this.statuses(review).get(action.round);
      if (status === undefined) return fail("not_found", `review ${id} has no round ${action.round}`);
      if (!roundRetries(status)) return fail("invalid_action", NOT_AT_REST);
    }
    const tip = await this.#host.tip(review, project);
    if (tip.git.kind !== "ok") return fail("git_unavailable", tip.git.reason);
    if (tip.tipCheckout === null) return fail("invalid_action", `${noTipCheckout(review.tip)} Check it out, then send the round again.`);
    if (action.kind === "send_round") {
      const at = this.#at();
      this.#store.transaction(() => this.#store.takeOpenRound(id, at));
    } else this.#store.resendRound(id, action.round);
    this.#deliver(id);
    this.#host.changed(id);
    return ok(null);
  }

  // ---- delivery ----

  #deliver(id: ReviewId): void {
    this.#lanes.add(id, () => this.#sendWaiting(id), (e: unknown) => this.#host.log(`a round of review ${id} was not sent: ${reason(e)}`));
  }

  /**
   * Sends each waiting round, oldest first. Every send ends with the round sent or not sent, so one that fails keeps none
   * after it waiting, and one that throws reads as not sent with a note to look in T3.
   */
  async #sendWaiting(id: ReviewId): Promise<void> {
    for (;;) {
      if (this.#host.closed()) return;
      const [round] = this.#store.roundsToSend(id);
      const review = this.#store.review(id);
      const project = review === null ? null : this.#store.project(review.projectId);
      if (round === undefined || review === null || project === null) return;
      await this.#send(review, project, round.n).catch((e: unknown) => this.#failed(id, round.n, unfinished(e)));
    }
  }

  /** One round to the author. With no author, or one T3 no longer has, it starts one with the round as its first message. */
  async #send(review: ReviewSummary, project: ProjectRow, n: RoundN): Promise<void> {
    const id = review.id;
    if (review.settledAt !== null) return this.#failed(id, n, SETTLED_FIRST);
    const message = formatRoundMessage({ review: id, round: n, chains: this.#store.roundChains(id, n), cli: this.#host.cli, home: this.#host.agentHome });
    const author = this.#store.author(id);
    const thread = author === null ? null : (this.#store.thread(id, author)?.threadId ?? null);
    if (author !== null && thread !== null) {
      const sent = await this.#host.bridge.send(thread, message);
      if (this.#host.closed()) return;
      if (sent.kind === "sent") {
        if (this.#store.markRoundSent(id, n, author, this.#at())) this.#reached(id, author, thread);
        return;
      }
      if (sent.kind === "failed") return this.#failed(id, n, sent.error);
    }
    await this.#startAuthor(review, project, n, message);
  }

  /**
   * Starts an author with the round as its first message, in the project's folder with no worktree. It becomes the
   * review's author once T3 gives its id, and a start that fails leaves the round not sent.
   */
  async #startAuthor(review: ReviewSummary, project: ProjectRow, n: RoundN, message: string): Promise<void> {
    const id = review.id;
    const title = threadTitle({ kind: "review", purpose: "rounds" }, null, review.title);
    const started = await this.#host.start(review, project, { title, message, worktree: null });
    if (this.#host.closed()) return;
    if (started.kind === "failed") return this.#failed(id, n, started.error);
    const at = this.#at();
    const written = this.#store.transaction(() => {
      const now = this.#store.review(id);
      if (now === null) return null;
      const author = this.#store.nextThreadN(id);
      const settled = now.settledAt !== null;
      this.#store.insertThread({
        review: id,
        n: author,
        item: null,
        purpose: "rounds",
        threadId: started.thread,
        title,
        // Empty, not null, since null marks a thread `review new --thread` attached, and `review context` tells an author the app started where the tip is.
        message: "",
        mode: "tip",
        branch: null,
        startSha: null,
        state: settled ? "closed" : "started",
        settles: false,
        createdAt: at,
      });
      if (settled) this.#store.updateThread(id, author, { closedAt: at });
      this.#store.setAuthor(id, author);
      this.#store.markRoundSent(id, n, author, at);
      return { author, settled };
    });
    // The review was deleted while T3 answered. The thread it started is told nothing, as a deleted review's threads never are.
    if (written === null) return;
    this.#host.track(this.#host.link(id, written.author, started.thread));
    // A settle while T3 answered closed every thread it had, and this one is told as they were.
    if (written.settled) {
      this.#host.changed(id);
      const row = this.#store.thread(id, written.author);
      if (row !== null) this.#host.settled(id, row);
      return;
    }
    this.#reached(id, written.author, started.thread);
  }

  /** A send reached the author: its reading starts again, and one is taken at once. */
  #reached(id: ReviewId, author: ThreadN, thread: ThreadId): void {
    this.#watch.forget(keyOf(id, author));
    this.#host.changed(id);
    this.#watch.readNow(this.#watched(id, author, thread));
  }

  #failed(id: ReviewId, n: RoundN, error: string): void {
    if (this.#store.markRoundFailed(id, n, error)) this.#host.changed(id);
  }

  // ---- the poller ----

  /** An author as the poller reads it. An answer about a thread the author row no longer has is thrown away. */
  #watched(id: ReviewId, author: ThreadN, thread: ThreadId): Watched<RoundStatus> {
    const row = this.#store.thread(id, author);
    return {
      key: keyOf(id, author),
      thread,
      // A row that is gone is never checked, as an attached thread isn't.
      kind: row === null ? "attached" : reviewThreadKind(row),
      name: `thread ${author} of review ${id}`,
      now: () => (this.#store.thread(id, author)?.threadId === thread ? authorRun : null),
      link: (link) => {
        const row = this.#store.thread(id, author);
        if (row === null || row.threadId !== thread || row.link !== null) return false;
        this.#store.updateThread(id, author, { link });
        return true;
      },
      changed: () => this.#host.changed(id),
    };
  }

  /**
   * The poller's tick: one reading of each author that a sent round in a review that is not settled still owes a reply,
   * unless the author is at rest. Its memory goes once no round owes it a reply.
   */
  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    await this.#watch.poll(() => this.#store.authorsOwed().map(({ review, author, thread }) => this.#watched(review, author, thread)));
  }
}
