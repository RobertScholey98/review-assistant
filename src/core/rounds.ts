/**
 * Rounds: what the review's author is sent, one message each. A changes round is the user's requests in comment chains.
 * A sync round asks the author to bring the review up to the code, and a tighten round to tighten its words and order.
 * This is the part of the `Reviews` service that knows rounds. `Reviews` owns the queue, the events and the reading of
 * git, and hands them in.
 *
 * The open round has no row: it is every request no send has taken. A send writes the round's row, and for a changes
 * round stamps its requests in the same transaction, then delivers. A round's status is derived on every read from its
 * row, its requests' replies and the poller's last reading of the author's thread, which lives in memory here. A sync or
 * tighten round gets no reply, so the poller stores when the author's run came to rest after it, which ends it.
 *
 * With a private runtime a changes round takes another way: `coordination/` splits it into assignments, gives each
 * checkout one writer at a time across every review, and says how the round stands. Everything else here is the same.
 */
import type { Routing, SendBatch } from "./coordination/orchestrator";
import { accountedFor, Delivery, requestKey, type CoordinatedRequest, type AssignmentAction, type CoordinationView, type Coordinator, type ReplyOutcome } from "./coordination";
import { chainItem, WORDS_USAGE, wordsOf } from "./chains";
import { outsideThread } from "./conversation";
import { type TipReading } from "./tip";
import {
  anchorHeading,
  asksAbout,
  authorRun,
  chainReply,
  chainRound,
  chainState,
  choreOwed,
  commentTrailer,
  formatRoundMessage,
  latestOfKind,
  noTipCheckout,
  roundAtRest,
  roundRetries,
  roundStatus,
  roundWords,
  reviewThreadKind,
  threadTitle,
  tighteningNeeded,
  unanswered,
  type Owes,
  type RoundFacts,
} from "./machines";
import type { ChainRow, ProjectRow, RoundRow, Store, ThreadRow } from "./store";
import {
  fail,
  ok,
  reason,
  type AgentBridge,
  type AgentRounds,
  type AskStatus,
  type ItemContent,
  type ChainFacts,
  type ChainN,
  type ChoreRound,
  type GitState,
  type Issue,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewRounds,
  type ReviewSummary,
  type Shown,
  type ShownThread,
  type RoundChain,
  type RoundKind,
  type RoundN,
  type RoundStatus,
  type StartInput,
  type StartResult,
  type SyncWork,
  type ThreadId,
  type ThreadN,
  type TightenWork,
  type UserAction,
} from "./types";
import { CLOSED_MID_SEND, Lanes, unfinished } from "./lanes";
import { replyIssues } from "./voice";
import { T3Watch, type Watched } from "./watch";

const EMPTY = "The open round has no requests to send.";
const NOT_AT_REST = "Only a round that was not sent, or that stopped, failed or was lost, can be sent again.";
const SETTLED_FIRST = "The review was settled before this round was sent.";
/** What Retry of a sync or tighten round says once a newer round of its kind was sent, which asks for all it did. */
const REPLACED: Readonly<Record<Exclude<RoundKind, "changes">, string>> = {
  sync: "A newer sync round was sent after this one and asks for all it did, so only the newer one can be sent again.",
  tighten: "A newer tighten round was sent after this one and asks for all it did, so only the newer one can be sent again.",
};
const NOTHING_TO_SYNC = "Every item matches the code, and every changed file has an item, so there is nothing to sync.";
/** What Sync is told while the review is still being written: each changed file counts as one with no item until then. */
const NO_ITEMS_TO_SYNC = "This review has no items yet, so there is nothing to sync. The agent that writes it covers every changed file.";
const NOTHING_TO_TIGHTEN = "No item's words draw a warning, the review has a reading order, and its PR description is written and draws none, so there is nothing to tighten.";
/** What a second press is told while the author has the last one, by the kind of round. */
const UNDERWAY: Readonly<Record<Exclude<RoundKind, "changes">, string>> = {
  sync: "A sync round is still being sent or worked on. Send another once the author has finished.",
  tighten: "A tighten round is still being sent or worked on. Send another once the author has finished.",
};
const NO_COORDINATOR = "This copy of Review Assistant can't hand out changes one writer at a time, so it sends none.";
/** What `review reply` is told on a settled review, from the author or an Ask's thread. */
export const SETTLED_TO_AUTHOR = "This review is settled, so it takes no reply. Settle this T3 thread and stop.";

/** What the rounds need of the service they are part of. */
export type RoundsHost = {
  readonly guidance?: (review: ReviewId) => string;
  readonly managed?: import("./bridge/registry").ReviewSessions;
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
  /** Reads git for what a sync round asks for now. The work is empty while git can't be read. */
  readonly sync: (review: ReviewSummary, project: ProjectRow) => Promise<{ readonly git: GitState; readonly work: SyncWork; readonly tipCheckout: string | null }>;
  /** What a tighten round asks for now, from the stored words. Null while the review has no items, which leaves nothing to tighten. */
  readonly tighten: (review: ReviewSummary) => TightenWork | null;
  /** Starts a T3 thread from the folders a thread on the tip branch starts from, in the same order. */
  readonly start: (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => Promise<StartResult>;
  /** Asks T3 where a thread's page is and stores it. It never rejects. */
  readonly link: (review: ReviewId, n: ThreadN, thread: ThreadId) => Promise<void>;
  /** Tells an author a settle closed that the review is settled, as the settle tells each thread it closes. */
  readonly settled: (review: ReviewId, closed: ThreadRow) => void;
};


type RoundAction = Extract<UserAction, { readonly kind: "send_round" | "retry_round" | "send_sync" | "send_tighten" }>;

/** What `roundStatus` reads of a round's row, with how many of a changes round's requests no reply follows. */
const factsOf = (round: RoundRow, chains: readonly ChainFacts[]): RoundFacts =>
  round.kind === "changes" ? { kind: "changes", delivery: round.delivery, unanswered: unanswered(chains, round.n) } : { kind: round.kind, delivery: round.delivery, overAt: round.overAt };

/** Whether a writer still owes a reply to a request it was given: it sent none, or the one it sent claims a change no commit has. */
const owesReply = ({ outcome, replySeq }: CoordinatedRequest): boolean => !accountedFor(outcome) && (replySeq === null || outcome === "unverified");

/** A reading is of the author's thread, so every round sent to one author shares it. */
const keyOf = (review: ReviewId, author: ThreadN): string => `${review}:${author}`;

export class Rounds {
  readonly #host: RoundsHost;
  readonly #store: Store;
  /** The poller's last reading of each author a sent round owes replies. A round at rest is read no more until it is sent again. */
  readonly #watch: T3Watch<RoundStatus>;
  /** The deliveries on their way, one lane for each review, so its rounds reach T3 in order. */
  readonly #lanes: Lanes;
  /** A private runtime's changes rounds, one writer to a checkout. Null for external T3, whose rounds go to the author whole. */
  readonly #delivery: Delivery | null;
  readonly #coordination: Coordinator | null;

  constructor(host: RoundsHost) {
    this.#host = host;
    this.#store = host.store;
    this.#watch = new T3Watch<RoundStatus>({ bridge: host.bridge, closed: host.closed, track: host.track, log: host.log, rests: roundAtRest, shown: host.shown, restPolls: 1 });
    this.#lanes = new Lanes(host.track);
    this.#coordination = host.bridge.runtimeKind === "private" ? host.store.coordination : null;
    this.#delivery =
      this.#coordination === null
        ? null
        : new Delivery({
            store: host.store,
            bridge: host.bridge,
            managed: host.managed,
            coordination: this.#coordination,
            closed: host.closed,
            log: host.log,
            track: host.track,
            changed: host.changed,
            tip: host.tip,
            opening: (review, round, chains) => [
              formatRoundMessage({ review, round, cli: host.cli, home: host.agentHome, kind: "changes", chains }),
              host.guidance?.(review),
            ].filter(Boolean).join("\n\n"),
            started: (review, round, title, thread) => this.#writerStarted(review, round, title, thread),
            reached: (review, round, thread) => this.#handTo(review, round, thread),
            recovered: (review, chain, thread, text) => this.#recovered(review, chain, thread, text),
          });
  }

  /** A round the app never heard back about reads as not sent, with a note to look in T3 first. The app never sends twice by itself. */
  reopen(): void {
    const delivery = this.#delivery;
    if (delivery === null) return this.#store.failSendingRounds(CLOSED_MID_SEND);
    // The coordinator knows which of its rounds were on their way, so only the others read as not sent.
    for (const { id } of this.#store.reviews()) for (const round of this.#store.roundsToSend(id)) if (!delivery.planned(id, round.n)) this.#store.markRoundFailed(id, round.n, CLOSED_MID_SEND);
    delivery.reopen();
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  // ---- reading ----

  /** How each round of a review stands now, by number, from `chains`, every chain of the review, or read afresh when null. A settled review's author is read no more. */
  statuses(review: ReviewSummary, chains: readonly ChainRow[] | null = null): Map<RoundN, RoundStatus> {
    const rounds = this.#store.rounds(review.id);
    if (rounds.length === 0) return new Map();
    const rows = chains ?? this.#store.reviewChains(review.id);
    const facts = rows.map((chain) => chain.facts);
    const approved = new Set(rows.flatMap((chain) => (chain.facts.approvedAt === null ? [] : [chain.n])));
    const settled = review.settledAt !== null;
    return new Map(rounds.map((round) => [round.n, (round.kind === "changes" ? this.#delivery?.roundStatus(review.id, round.n, approved, settled) : null) ?? roundStatus(factsOf(round, facts), round.author === null ? null : this.#watch.reading(keyOf(review.id, round.author)), settled)]));
  }

  /** The review's latest round of a kind while it is not over, with how it stands. Null when there is none. */
  chore(review: ReviewSummary, kind: Exclude<RoundKind, "changes">): ChoreRound | null {
    const all = this.#store.rounds(review.id);
    const latest = all.findLast((round) => round.kind === kind);
    if (latest === undefined || (latest.delivery.state === "sent" && !choreOwed(latest, all))) return null;
    const status = roundStatus(factsOf(latest, []), latest.author === null ? null : this.#watch.reading(keyOf(review.id, latest.author)), review.settledAt !== null);
    return status.kind === "answered" ? null : { n: latest.n, status };
  }

  /**
   * The open round and each round underway, as the window lists them, from every chain of the review and how each round
   * stands, as `statuses` read them. `titles` names the review's items by id, and `ask` gives how a chain's Asks stand,
   * which its state reads too.
   */
  view(review: ReviewSummary, chains: readonly ChainRow[], statuses: ReadonlyMap<RoundN, RoundStatus>, titles: ReadonlyMap<ItemId, string>, ask: (chain: ChainRow) => AskStatus | null): ReviewRounds {
    const assigned = this.#coordination?.assignments(review.id).flatMap((assignment) => assignment.requests) ?? [];
    const owed = ({ n, facts }: ChainRow, round: RoundN): boolean => {
      const mine = assigned.filter((request) => request.chain === n && request.round === round);
      return mine.length === 0 ? chainReply(facts, new Set([round])) === "owed" : facts.approvedAt === null && mine.some(owesReply);
    };
    const rows = (round: RoundN | null): RoundChain[] =>
      chains.flatMap((chain): RoundChain[] => {
        const request = chain.facts.entries.findLast((entry) => entry.kind === "request" && entry.round === round);
        if (request === undefined) return [];
        const { anchor } = chain;
        const latest = chainRound(chain.facts.entries);
        const item = anchor.kind === "review" ? null : { id: anchor.item, title: chain.goneAt === null ? (titles.get(anchor.item) ?? null) : null };
        const state = chainState(chain.facts, latest === null ? null : (statuses.get(latest) ?? null), ask(chain));
        return [{ chain: chain.n, item, words: roundWords(request.text), state, owed: round !== null && owed(chain, round) }];
      });
    const changes = new Set(this.#store.rounds(review.id).flatMap((round) => (round.kind === "changes" ? [round.n] : [])));
    return {
      open: rows(null),
      underway: [...statuses].filter(([n, status]) => changes.has(n) && status.kind !== "answered").map(([n, status]) => ({ n, status, chains: rows(n) })),
    };
  }

  // ---- what the author does ----

  /** The rounds a thread was sent whole, by number. A Retry that reaches another author makes it that author's round. */
  #sentTo(review: ReviewId, thread: ThreadN): Set<RoundN> {
    return new Set(this.#store.rounds(review).flatMap((round) => (round.author === thread && this.#delivery?.planned(review, round.n) !== true ? [round.n] : [])));
  }

  /** The requests a thread was assigned and no later ones, so that a chain's newer words wait for their own turn. */
  #assignedTo(review: ReviewId, thread: ThreadN, assignment: number | null = null): readonly CoordinatedRequest[] {
    const approved = new Set(this.#store.reviewChains(review).flatMap((chain) => (chain.facts.approvedAt === null ? [] : [chain.n])));
    return (this.#coordination?.requestsOf(review, thread, assignment) ?? []).filter((request) => !approved.has(request.chain));
  }

  /** Whether a round was ever sent to a thread. Its work is then on the tip, whatever mode it was started in. */
  sentAny(review: ReviewId, thread: ThreadN): boolean {
    return this.#sentTo(review, thread).size > 0 || this.#coordination?.wrote(review, thread) === true;
  }

  /** The sync or tighten round among `rounds` sent to a thread that it still owes work on, as `choreOwed` decides. At most one. */
  static #choresOwed(rounds: readonly RoundRow[], thread: ThreadN, kind: Exclude<RoundKind, "changes">): RoundN[] {
    return rounds.flatMap((round) => (round.kind === kind && round.author === thread && choreOwed(round, rounds) ? [round.n] : []));
  }

  /**
   * Whether a thread's rounds still count: it is the author, or a coordinated writer became the author while this one
   * was on a sync or tighten round.
   */
  #answers(review: ReviewId, thread: ThreadN, rounds: readonly RoundRow[]): boolean {
    return this.#store.author(review) === thread || (this.#delivery !== null && (["sync", "tighten"] as const).some((kind) => Rounds.#choresOwed(rounds, thread, kind).length > 0));
  }

  /**
   * Which kinds of round a thread owes work on now: a changes round sent to it with a request no reply follows, and a
   * sync or tighten round `choreOwed` says it owes. Only the author of a review that is not settled owes any.
   */
  owes(review: ReviewSummary, thread: ThreadN): Owes {
    const all = this.#store.rounds(review.id);
    if (review.settledAt !== null || !this.#answers(review.id, thread, all)) return { changes: false, sync: false, tighten: false };
    const facts = this.#store.reviewChains(review.id).map((chain) => chain.facts);
    return {
      changes: this.#assignedTo(review.id, thread).some(owesReply) || [...this.#sentTo(review.id, thread)].some((n) => unanswered(facts, n) > 0),
      sync: Rounds.#choresOwed(all, thread, "sync").length > 0,
      tighten: Rounds.#choresOwed(all, thread, "tighten").length > 0,
    };
  }

  /**
   * What the rounds ask of a thread while it is the review's author: each changes round sent to it that still owes a
   * reply with every chain those rounds ask about, and each sync and tighten round sent to it that is not over, with
   * `work`, what they ask for as the review stands now. A tighten's work is read only when one is owed. Null for any other
   * thread, on a settled review, and once no round sent to it owes anything. `items` holds the review's items by id.
   */
  forAuthor(review: ReviewSummary, thread: ThreadN, items: ReadonlyMap<ItemId, ItemContent<unknown>>, work: { readonly sync: SyncWork; readonly tighten: () => TightenWork }): AgentRounds | null {
    const all = this.#store.rounds(review.id);
    if (review.settledAt !== null || !this.#answers(review.id, thread, all)) return null;
    const chains = this.#store.reviewChains(review.id);
    const facts = chains.map((chain) => chain.facts);
    const whole = this.#sentTo(review.id, thread);
    const assigned = this.#assignedTo(review.id, thread);
    const owedNow = assigned.filter(owesReply);
    const rounds = [
      ...new Set([...all.flatMap((round) => (round.kind === "changes" && whole.has(round.n) && unanswered(facts, round.n) > 0 ? [round.n] : [])), ...owedNow.flatMap((request) => request.round ?? [])]),
    ];
    const sync = Rounds.#choresOwed(all, thread, "sync");
    const tighten = Rounds.#choresOwed(all, thread, "tighten");
    if (rounds.length === 0 && sync.length === 0 && tighten.length === 0) return null;
    const owing = new Set(rounds);
    const [given] = assigned;
    const withheld = new Set(given?.assignment == null ? [] : this.#coordination?.withheld(review.id, given.assignment).map(requestKey));
    return {
      ...(given?.assignment == null ? {} : { assignment: given.assignment }),
      rounds,
      sync: sync.length === 0 ? null : { rounds: sync, ...work.sync },
      tighten: tighten.length === 0 ? null : { rounds: tighten, ...work.tighten() },
      chains: chains
        .filter((chain) => (assigned.length > 0 ? owedNow.some((request) => request.chain === chain.n) : asksAbout(chain.facts, owing)))
        .map((chain) => ({ chain, item: chainItem(chain, items), last: Math.max(...assigned.filter((request) => request.chain === chain.n).map((request) => request.seq)) }))
        .map(({ chain: { n, anchor, facts }, item, last }) => ({
          n,
          about: anchor,
          itemTitle: item?.title ?? null,
          sectionHeading: anchorHeading(anchor, item),
          // The explicit change carries its preceding conversation. Leave private imported notes,
          // later unsent messages, answers to subsequent questions and the requests that are
          // set aside or wait for another writer out of the assignment.
          entries: assigned.length > 0
            ? facts.entries.filter(entry => entry.kind !== "comment" && !withheld.has(requestKey({ review: review.id, chain: n, seq: entry.seq })) && (entry.seq <= last ||
                (entry.kind === "reply" && entry.by.kind === "author" && entry.by.thread === thread)))
            : facts.entries,
          reply: assigned.length > 0 ? "owed" : chainReply(facts, owing),
          trailer: commentTrailer(review.id, n),
        })),
    };
  }

  /**
   * `review reply`: the author answers a chain a round sent it. It waits in no queue. The checks and the write happen with
   * nothing between them, so a settle can't come between. A `style` warning never stops a reply. It answers with the
   * chains the rounds sent to the author still owe a reply, by number.
   *
   * `outcome` is what the author says it did, and `assignment` the number in the message it answers. A coordinated writer
   * can give both, and neither has to: without `outcome` the words are read for it with care, and without `assignment`
   * the reply answers the thread's latest work on the chain.
   */
  reply(
    id: ReviewId,
    input: { readonly thread: ThreadId | null; readonly chain: ChainN; readonly text: string; readonly outcome?: ReplyOutcome | null; readonly assignment?: number | null },
  ): Result<{ readonly review: ReviewSummary; readonly warnings: readonly Issue[]; readonly owed: readonly ChainN[]; readonly assignment?: number }> {
    if (input.thread === null) return fail("usage", outsideThread("review reply", "the review's author thread"));
    const review = this.#store.review(id);
    if (review === null) return fail("not_found", `there is no review ${id}`);
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_TO_AUTHOR);
    const caller = this.#store.threadByT3(id, input.thread);
    const assignment = input.assignment ?? null;
    const assigned = caller === null ? [] : this.#assignedTo(id, caller.n, assignment);
    if (caller !== null && assignment !== null && !assigned.some((request) => request.chain === input.chain)) {
      return fail("invalid_action", `Assignment ${assignment} doesn't wait for this thread's reply on chain ${input.chain}. Nothing was saved. Use the number in the message you are answering.`);
    }
    if (caller === null || (caller.n !== this.#store.author(id) && assigned.length === 0)) return fail("not_found", `this thread is not the author of review ${id}`);
    const chains = this.#store.reviewChains(id);
    const chain = chains.find((c) => c.n === input.chain);
    if (chain === undefined) return fail("not_found", `review ${id} has no chain ${input.chain}`);
    const sent = this.#sentTo(id, caller.n);
    const mine = assigned.some((request) => request.chain === chain.n);
    if (!mine && !asksAbout(chain.facts, sent)) return fail("invalid_action", `No round sent to this thread asks about chain ${chain.n}, so it takes no reply from here.`);
    const text = wordsOf(input.text);
    if (text === null) return fail("usage", WORDS_USAGE);
    const took = this.#store.transaction(() => {
      this.#store.insertChainEntry(id, chain.n, { kind: "reply", text, by: { kind: "author", thread: caller.n } }, this.#at());
      return mine ? (this.#coordination?.reply(id, caller.n, chain.n, this.#store.chain(id, chain.n)?.facts.entries.at(-1)?.seq ?? 0, text, input.outcome ?? null, assignment) ?? null) : null;
    });
    if (took !== null) this.#delivery?.replied(took);
    this.#host.changed(id);
    // The reply answers every request before it, so its own chain owes nothing now.
    const owed = chains.flatMap(({ n, facts }) => (n !== chain.n && (chainReply(facts, sent) === "owed" || assigned.some((request) => request.chain === n && owesReply(request))) ? [n] : []));
    return ok({ review, warnings: replyIssues(text), owed, ...(assigned[0]?.assignment == null ? {} : { assignment: assigned[0].assignment }) });
  }

  planningInput(id: ReviewId, only: SendBatch["only"]) {
    return this.#delivery?.planningInput(id, only);
  }

  // ---- what the user does ----

  /**
   * Send changes, Sync, Tighten and Retry. `Reviews` runs them in the review's queue, and has refused a settled review.
   * Each writes the round as waiting and answers, and the send goes on behind any other of the review's rounds still on
   * its way, whatever their kinds.
   */
  async act(review: ReviewSummary, project: ProjectRow, action: RoundAction, routing?: Routing): Promise<Result<null>> {
    if (action.kind === "send_sync" || action.kind === "send_tighten") return this.#sendChore(review, project, action.kind === "send_sync" ? "sync" : "tighten");
    const id = review.id;
    if (action.kind === "send_round" && this.#store.openRequests(id) === 0) return fail("invalid_action", EMPTY);
    if (action.kind === "send_round" && this.#host.bridge.runtimeKind === "private") {
      // Send now takes its one request alone, which `enrol` checks may go alone before anything is written.
      if (this.#host.managed && !routing) return fail("invalid_action", "Plan the requests before assigning them.");
      const { only, batchToken } = action;
      const plan = action.plan;
      return this.#delivery === null ? fail("unavailable", NO_COORDINATOR) : this.#delivery.enrol(review, project, null, () => this.#store.takeOpenRound(id, this.#at(), only), only, batchToken, plan, routing);
    }
    if (action.kind === "retry_round" && this.#delivery?.planned(id, action.round)) return this.#delivery.retryRound(review, project, action.round);
    if (action.kind === "retry_round") {
      const all = this.#store.rounds(id);
      const round = all.find((r) => r.n === action.round);
      const status = this.statuses(review).get(action.round);
      if (round === undefined || status === undefined) return fail("not_found", `review ${id} has no round ${action.round}`);
      if (round.kind !== "changes" && !latestOfKind(round, all)) return fail("invalid_action", REPLACED[round.kind]);
      if (!roundRetries(status)) return fail("invalid_action", NOT_AT_REST);
      // A round from before the coordinator is queued now, rather than sent whole to a session that may be in another folder.
      if (round.kind === "changes" && this.#host.bridge.runtimeKind === "private") {
        return this.#delivery === null ? fail("unavailable", NO_COORDINATOR) : this.#delivery.enrol(review, project, action.round, () => action.round);
      }
      // A tighten round reads no code, so it needs no checkout of the tip. A sync reads the tip's code, as a changes round changes it.
      if (round.kind === "tighten") return this.#queued(id, () => this.#store.resendRound(id, action.round));
    }
    const tip = await this.#host.tip(review, project);
    if (tip.git.kind !== "ok") return fail("git_unavailable", tip.git.reason);
    if (tip.tipCheckout === null) return fail("invalid_action", `${noTipCheckout(review.tip)} Check it out, then send the round again.`);
    const at = this.#at();
    return this.#queued(id, () => (action.kind === "send_round" ? this.#store.transaction(() => this.#store.takeOpenRound(id, at)) : this.#store.resendRound(id, action.round)));
  }

  /**
   * Sync or Tighten: a round of that kind, sent behind every round of the review still on its way. It is refused while
   * the last one of its kind is still being sent or worked on, when there is nothing for it to ask, and while the review
   * has no items, so is still being written. A changes round underway refuses neither, since the lane keeps them in order.
   */
  async #sendChore(review: ReviewSummary, project: ProjectRow, kind: Exclude<RoundKind, "changes">): Promise<Result<null>> {
    const id = review.id;
    const last = this.chore(review, kind);
    if (last !== null && (last.status.kind === "sending" || last.status.kind === "working")) return fail("invalid_action", UNDERWAY[kind]);
    if (kind === "sync") {
      if (this.#store.items(id).length === 0) return fail("invalid_action", NO_ITEMS_TO_SYNC);
      const { git, work, tipCheckout } = await this.#host.sync(review, project);
      if (git.kind !== "ok") return fail("git_unavailable", git.reason);
      if (tipCheckout === null) return fail("invalid_action", `${noTipCheckout(review.tip)} Check it out, then send the round again.`);
      if (work.behind.length === 0 && work.uncovered.length === 0) return fail("invalid_action", NOTHING_TO_SYNC);
    } else {
      const work = this.#host.tighten(review);
      if (work === null || tighteningNeeded(work.items.length, work.hasPath, work.pr) === null) return fail("invalid_action", NOTHING_TO_TIGHTEN);
    }
    const at = this.#at();
    return this.#queued(id, () => this.#store.addRound(id, kind, at));
  }

  /** Writes a round as waiting with `write`, puts its send in the review's lane, and answers. */
  #queued(id: ReviewId, write: () => unknown): Result<null> {
    write();
    this.#deliver(id);
    this.#host.changed(id);
    return ok(null);
  }

  // ---- one writer to a checkout ----

  /** A review's assignments, their requests, attempts and holds, and who has its checkouts. Null with external T3. */
  coordination(review: ReviewId): CoordinationView | null {
    return this.#delivery?.view(review) ?? null;
  }

  /** What the user does about an assignment or a hold. `Reviews` runs it in the review's queue. */
  coordinate(review: ReviewSummary, project: ProjectRow, action: AssignmentAction): Promise<Result<null>> {
    return this.#delivery?.act(review, project, action) ?? Promise.resolve(fail("unavailable", NO_COORDINATOR));
  }

  /** Stores the commit the open round's requests were written against. `Reviews` calls it after each new request. */
  async noteRequests(review: ReviewSummary, project: ProjectRow): Promise<void> {
    await this.#delivery?.noteRequests(review, project);
  }

  /** Makes a thread the review's author and the round's, inside the caller's transaction. A round's next group may go to another thread. */
  #handTo(id: ReviewId, n: RoundN, thread: ThreadN): void {
    this.#store.setAuthor(id, thread);
    this.#store.resendRound(id, n);
    this.#store.markRoundSent(id, n, thread, this.#at());
  }

  /**
   * Stores a reply the app made from a commit. It counts as the author's, since it answers a request, and its words say
   * where it came from. With no session known to have written the commit it takes the author's number, or 0 for none.
   */
  #recovered(id: ReviewId, n: ChainN, thread: ThreadN | null, text: string): number {
    this.#store.insertChainEntry(id, n, { kind: "reply", text, by: { kind: "author", thread: thread ?? this.#store.author(id) ?? (0 as ThreadN) } }, this.#at());
    return this.#store.chain(id, n)?.facts.entries.at(-1)?.seq ?? 0;
  }

  #writerStarted(id: ReviewId, n: RoundN, title: string, thread: ThreadId): ThreadN | null {
    const written = this.#authorRow(id, title, thread);
    if (written === null) return null;
    this.#handTo(id, n, written.author);
    this.#host.track(this.#host.link(id, written.author, thread));
    const row = written.settled ? this.#store.thread(id, written.author) : null;
    if (row !== null) this.#host.settled(id, row);
    return written.author;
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
      const round = this.#store.roundsToSend(id).find(({ n }) => this.#delivery?.planned(id, n) !== true);
      const review = this.#store.review(id);
      const project = review === null ? null : this.#store.project(review.projectId);
      if (round === undefined || review === null || project === null) return;
      await this.#send(review, project, round).catch((e: unknown) => this.#failed(id, round.n, unfinished(e)));
    }
  }

  /**
   * A round's message, as the review stands when it is sent. A sync round reads git for its counts, and a git that can't
   * answer leaves it not sent with git's reason.
   */
  async #message(review: ReviewSummary, project: ProjectRow, round: RoundRow): Promise<{ readonly text: string } | { readonly error: string }> {
    const common = { review: review.id, round: round.n, cli: this.#host.cli, home: this.#host.agentHome };
    if (round.kind === "changes") return { text: formatRoundMessage({ ...common, kind: "changes", chains: this.#store.roundChains(review.id, round.n) }) };
    if (round.kind === "tighten") {
      const work = this.#host.tighten(review);
      return { text: formatRoundMessage({ ...common, kind: "tighten", items: work?.items.length ?? 0, hasPath: work?.hasPath ?? false, pr: work?.pr ?? "missing" }) };
    }
    const { git, work } = await this.#host.sync(review, project);
    return git.kind === "ok" ? { text: formatRoundMessage({ ...common, kind: "sync", behind: work.behind.length, uncovered: work.uncovered.length }) } : { error: git.reason };
  }

  /** One round to the author. With no author, or one T3 no longer has, it starts one with the round as its first message. */
  async #send(review: ReviewSummary, project: ProjectRow, round: RoundRow): Promise<void> {
    const id = review.id;
    const n = round.n;
    if (review.settledAt !== null) return this.#failed(id, n, SETTLED_FIRST);
    const written = await this.#message(review, project, round);
    if (this.#host.closed()) return;
    // The user may have settled the review while git answered.
    if (this.#store.review(id)?.settledAt !== null) return this.#failed(id, n, SETTLED_FIRST);
    if ("error" in written) return this.#failed(id, n, written.error);
    const message = written.text;
    const author = this.#store.author(id);
    const thread = author === null ? null : (this.#store.thread(id, author)?.threadId ?? null);
    if (author !== null && thread !== null) {
      const sent = await (this.#host.managed?.send(id, thread, message) ?? this.#host.bridge.send(thread, message));
      if (this.#host.closed()) return;
      if (sent.kind === "sent") {
        if (this.#store.markRoundSent(id, n, author, this.#at())) this.#reached(id, n, author, thread);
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
    // A private session starts where it is told, so it is told the tip's own checkout when there is one.
    const cwd = this.#host.bridge.runtimeKind === "private" ? (await this.#host.tip(review, project)).tipCheckout : null;
    if (this.#host.closed()) return;
    const input = { title, message, worktree: null, source: { role: "writer" as const } };
    const started = await (cwd === null ? this.#host.start(review, project, input)
      : this.#host.managed?.start(id, { ...input, cwd }) ?? this.#host.bridge.start({ cwd, title, message, worktree: null }));
    if (this.#host.closed()) return;
    if (started.kind === "failed") return this.#failed(id, n, started.error);
    const written = this.#store.transaction(() => {
      const row = this.#authorRow(id, title, started.thread);
      if (row === null) return null;
      this.#store.setAuthor(id, row.author);
      this.#store.markRoundSent(id, n, row.author, this.#at());
      return row;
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
    this.#reached(id, n, written.author, started.thread, true);
  }

  /** Writes the row of an author T3 started, inside the caller's transaction. A settle while T3 answered leaves it closed. Null once the review is deleted. */
  #authorRow(id: ReviewId, title: string, thread: ThreadId): { readonly author: ThreadN; readonly settled: boolean } | null {
    const now = this.#store.review(id);
    if (now === null) return null;
    const at = this.#at();
    const author = this.#store.nextThreadN(id);
    const settled = now.settledAt !== null;
    this.#store.insertThread({
      review: id,
      n: author,
      item: null,
      purpose: "rounds",
      threadId: thread,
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
    return { author, settled };
  }

  /**
   * A send reached the author: its reading starts again, and one is taken at once. The round stores the author's latest
   * run as the watch knew it, when it knew it. `started` is an author the send started, which had none.
   */
  #reached(id: ReviewId, n: RoundN, author: ThreadN, thread: ThreadId, started = false): void {
    const memory = this.#watch.forget(keyOf(id, author), started);
    this.#store.markRoundSeen(id, n, memory.since, this.#at());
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
      changed: () => {
        this.#overIfRested(id, author);
        this.#host.changed(id);
      },
      // What the watch saw of the author's runs belongs to the last round sent to it, since each send starts it again.
      since: () => this.#lastSent(id, author)?.seen ?? null,
      saw: (since) => {
        const last = this.#lastSent(id, author);
        if (last !== null && this.#store.thread(id, author)?.threadId === thread) this.#store.markRoundSeen(id, last.n, since, this.#at());
      },
    };
  }

  /** The round sent to an author most recently, which each send to it reads after. */
  #lastSent(id: ReviewId, author: ThreadN): RoundRow | null {
    return this.#store.rounds(id).findLast((round) => round.author === author && round.delivery.state === "sent") ?? null;
  }

  /**
   * Stores the end of each sync and tighten round the author owes once `roundStatus` reads it as answered. Each send
   * that reaches the author drops the reading, so this reading came after every such round reached it. The fact is
   * stored so a restart never reads the author again for a round that is over.
   */
  #overIfRested(id: ReviewId, author: ThreadN): void {
    const review = this.#store.review(id);
    if (review === null || review.settledAt !== null) return;
    const reading = this.#watch.reading(keyOf(id, author));
    const all = this.#store.rounds(id);
    const at = this.#at();
    for (const round of all) {
      if (round.author !== author || !choreOwed(round, all)) continue;
      if (roundStatus(factsOf(round, []), reading, false).kind === "answered") this.#store.markRoundOver(id, round.n, at);
    }
  }

  /**
   * The poller's tick: one reading of each author that a sent round in a review that is not settled still owes work,
   * unless the author is at rest. Its memory goes once no round owes it anything.
   */
  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    await this.#delivery?.poll();
    if (this.#host.closed()) return;
    await this.#watch.poll(() => this.#owed().map(({ review, author, thread }) => this.#watched(review, author, thread)));
  }

  /** The authors to read. A writer the coordinator reads is left out, unless it owes the review a sync or tighten round too. */
  #owed(): ReturnType<Store["authorsOwed"]> {
    const owed = this.#store.authorsOwed();
    if (this.#delivery === null) return owed;
    return owed.filter(({ review, author }) => {
      const all = this.#store.rounds(review);
      return Rounds.#choresOwed(all, author, "sync").length > 0 || Rounds.#choresOwed(all, author, "tighten").length > 0 || this.#sentTo(review, author).size > 0;
    });
  }
}
