/**
 * Disposable threads: a T3 thread that Discuss in T3 starts on a comment chain, for the user to talk the chain through
 * before they decide what to ask for. This is the part of the `Reviews` service that knows them. `Reviews` owns the
 * queue, the events and the reading of git, and hands them in.
 *
 * A disposable thread writes nothing, and the user settles it in T3. After its start the app asks T3 for its link and
 * nothing more: it never polls one and never sends one a message, a settle's included. Each press is kept, so every
 * thread the app ever started for talk stays one, and the chain shows its latest.
 */
import { agentChainOf, ITEM_GONE, WORDS_USAGE, wordsOf } from "./chains";
import { readInOf, type TipReading } from "./dives";
import { CLOSED_BEFORE_START } from "./lanes";
import { discussTitle, disposableThread, formatDiscussMessage, readInText } from "./machines";
import type { ChainRow, ProjectRow, Store } from "./store";
import {
  fail,
  ok,
  reason,
  type AgentBridge,
  type AgentDiscuss,
  type ChainN,
  type ItemContent,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type Shown,
  type ShownThread,
  type StartInput,
  type StartResult,
  type ThreadId,
  type UserAction,
} from "./types";

/** Why Discuss in T3 waits while the chain's last start is out: a second start would leave the first unanswered. */
export const DISCUSS_STARTING = "A thread is still starting in T3 for this chain. Press again once it has started or failed.";
const SETTLED_FIRST = "The review was settled before the thread started.";

/** What the disposable threads need of the service they are part of. */
export type DisposablesHost = {
  readonly store: Store;
  readonly bridge: AgentBridge;
  /** The `review` command's own path, and the app's home when it isn't the default, for the first message. */
  readonly cli: string | null;
  readonly agentHome: string | null;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  /** Tells the window a review changed. No list shows a disposable thread, so the lists are told nothing. */
  readonly changed: (review: ReviewId) => void;
  /** Hears where a thread T3 answered for is, so the window can say when T3 gave it a worktree it did not ask for. */
  readonly shown: (thread: ShownThread, shown: Shown) => void;
  /** Reads git for a review, unless it is settled. A reading a moment old will do. */
  readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading>;
  /** An item's words as the review has them now, or null for an item it doesn't have. */
  readonly item: (review: ReviewId, item: ItemId) => ItemContent<unknown> | null;
  /** Starts a T3 thread from the folders a thread on the tip branch starts from, in the same order. */
  readonly start: (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => Promise<StartResult>;
};

type DiscussAction = Extract<UserAction, { readonly kind: "discuss_chain" }>;

export class Disposables {
  readonly #host: DisposablesHost;
  readonly #store: Store;

  constructor(host: DisposablesHost) {
    this.#host = host;
    this.#store = host.store;
  }

  /** A start the app never heard back from reads as failed, with a note to look in T3 first. */
  reopen(): void {
    this.#store.failUnansweredDisposables(CLOSED_BEFORE_START);
  }

  /** The chain a thread discusses, when it is any disposable thread the review ever started, the chain's latest or not. */
  chainOf(review: ReviewId, thread: ThreadId | null): ChainRow | null {
    return thread === null ? null : this.#store.chainByDisposable(review, thread);
  }

  /** What `review context` tells a chain's disposable thread. `items` holds the review's items by id. */
  agentDiscuss(chain: ChainRow, tip: TipReading, items: ReadonlyMap<ItemId, ItemContent<unknown>>): AgentDiscuss {
    return agentChainOf(chain, tip, items);
  }

  /**
   * The user's Discuss in T3 on a chain they have. Words go in first as a plain comment, which clears the chain's
   * approval as any new words do, and empty words start the thread on the chain so far. `Reviews` runs it in the
   * review's queue, and has refused a settled review.
   */
  act(review: ReviewSummary, action: DiscussAction): Result<null> {
    const id = review.id;
    const row = this.#store.chain(id, action.chain);
    if (row === null) return fail("not_found", `review ${id} has no chain ${action.chain}`);
    if (row.goneAt !== null) return fail("invalid_action", ITEM_GONE);
    if (disposableThread(row.discuss).kind === "starting") return fail("invalid_action", DISCUSS_STARTING);
    const said = action.text.trim() !== "";
    const text = wordsOf(action.text);
    if (said && text === null) return fail("usage", WORDS_USAGE);
    const at = this.#at();
    const n = this.#store.transaction(() => {
      if (text !== null) {
        this.#store.insertChainEntry(id, row.n, { kind: "comment", text }, at);
        this.#store.setChainApproved(id, row.n, null);
      }
      return this.#store.insertDisposable(id, row.n, at);
    });
    this.#launch(id, row.n, n);
    return ok(null);
  }

  /** Starts a chain's disposable thread on the chain as it stands, for a chain Discuss in T3 has just made. */
  begin(id: ReviewId, chain: ChainN): void {
    this.#launch(id, chain, this.#store.insertDisposable(id, chain, this.#at()));
  }

  #launch(id: ReviewId, chain: ChainN, n: number): void {
    this.#host.track(
      this.#start(id, chain, n).catch((e: unknown) => {
        this.#host.log(`the disposable thread of chain ${chain} of review ${id} did not start: ${reason(e)}`);
        if (this.#store.setDisposableError(id, chain, n, reason(e))) this.#host.changed(id);
      }),
    );
    this.#host.changed(id);
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  /** The start of the chain's disposable thread `n`, with the chain as it stands once git has said where its code is. */
  async #start(id: ReviewId, chain: ChainN, n: number): Promise<void> {
    const found = this.#store.review(id);
    const project = found === null ? null : this.#store.project(found.projectId);
    if (found === null || project === null) return;
    const tip = await this.#host.tip(found, project);
    const review = this.#store.review(id);
    const row = this.#store.chain(id, chain);
    if (this.#host.closed() || review === null || row === null) return;
    if (review.settledAt !== null) {
      if (this.#store.setDisposableError(id, chain, n, SETTLED_FIRST)) this.#host.changed(id);
      return;
    }
    const { anchor, facts } = row;
    const item = anchor.kind === "review" ? null : this.#host.item(id, anchor.item);
    const message = formatDiscussMessage({
      review: id,
      chain,
      about: anchor,
      itemTitle: item?.title ?? null,
      sections: item?.sections ?? null,
      story: item?.story,
      entries: facts.entries,
      readIn: readInText(readInOf(tip), review.tip),
      cli: this.#host.cli,
      home: this.#host.agentHome,
    });
    const title = discussTitle(facts.entries[0]?.text ?? "");
    const started = await this.#host.start(review, project, { title, message, worktree: null }).catch((e: unknown): StartResult => ({ kind: "failed", error: reason(e) }));
    if (this.#host.closed()) return;
    if (started.kind === "failed") {
      if (this.#store.setDisposableError(id, chain, n, started.error)) this.#host.changed(id);
      return;
    }
    if (!this.#store.setDisposableThread(id, chain, n, started.thread)) return;
    this.#host.changed(id);
    await this.#storeLink(id, started.thread);
  }

  /** One `thread show`, since `thread start` doesn't print the link. A link T3 gives is stored and the window is told. */
  async #storeLink(id: ReviewId, thread: ThreadId): Promise<void> {
    const shown = await this.#host.bridge.show(thread);
    if (shown === null || this.#host.closed()) return;
    this.#host.shown("disposable", shown);
    if (shown.link !== null && this.#store.setDisposableLink(id, thread, shown.link)) this.#host.changed(id);
  }

  /** As the app starts: the link of each chain's latest disposable thread that has an id and none, one at a time. */
  async askMissingLinks(): Promise<void> {
    for (const row of this.#store.disposablesWithoutLink()) {
      if (this.#host.closed()) return;
      await this.#storeLink(row.review, row.thread);
    }
  }
}
