/**
 * Comment chains: the user's words about a selection, an item or the whole review, and every reply to them. This is the
 * part of the `Reviews` service that knows chains. `Reviews` owns the queue, the events and the reading of git, and
 * hands them in. Nothing here talks to T3: a request goes in a round (`rounds.ts`), and an Ask to the chain's own thread
 * (`asks.ts`), and Discuss in T3 starts a disposable thread (`disposables.ts`). A chain's rows store facts only, and `chainState` derives its state on each read.
 */
import { requestState, type RequestBatch } from "./review/requests";
import { SETTLED_REFUSAL, WORDS_MAX } from "./conversation";
import { readInOf, type TipReading } from "./tip";
import { originOf, seenAt } from "./learning/origin";
import { ORIGIN } from "./learning/questions";
import type { Origin, Seen } from "./learning/types";
import { anchorHeading, chainRound, chainState, disposableThread } from "./machines";
import type { ChainRow, ProjectRow, Store } from "./store";
import {
  DIVE_QUOTE_MAX,
  fail,
  ok,
  type AgentDiscuss,
  type AskStatus,
  type ChainAnchor,
  type ChainFacts,
  type ChainFrom,
  type ChainN,
  type ChainState,
  type ChainView,
  type ItemContent,
  type ItemId,
  type ListedChain,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type RoundN,
  type RoundStatus,
  type UserAction,
} from "./types";

/** What a chain's words that are empty or too long are refused with, the user's and the author's alike. */
export const WORDS_USAGE = `words in a chain are 1 to ${WORDS_MAX.toLocaleString("en-GB")} characters`;
export const ITEM_GONE = "This chain's item was removed from the review, so the chain takes no more words.";

/** A chain's item as the review has it now, or null for a chain about the whole review or one whose item was removed. */
export const chainItem = <C>({ anchor, goneAt }: Pick<ChainRow, "anchor" | "goneAt">, items: ReadonlyMap<ItemId, C>): C | null =>
  anchor.kind === "review" || goneAt !== null ? null : (items.get(anchor.item) ?? null);

/** What `review context` tells a chain's own thread of its chain, an Ask's or a disposable one. `items` holds the review's items by id. */
export function agentChainOf(chain: ChainRow, tip: TipReading, items: ReadonlyMap<ItemId, ItemContent<unknown>>): AgentDiscuss {
  const { anchor } = chain;
  const item = chainItem(chain, items);
  return {
    n: chain.n,
    about: anchor,
    itemTitle: item?.title ?? null,
    sectionHeading: anchorHeading(anchor, item),
    entries: chain.facts.entries,
    gone: chain.goneAt !== null,
    readIn: readInOf(tip),
  };
}

/** The sent round of a chain's latest request, and how it stands. Null while that request waits in the open round, or the chain has none. */
function roundOf(chain: ChainRow, rounds: ReadonlyMap<RoundN, RoundStatus>): ChainView["round"] {
  const round = chainRound(chain.facts.entries);
  const status = round === null ? null : (rounds.get(round) ?? null);
  return round === null || status === null ? null : { n: round, status };
}

/**
 * A chain's state. A private session can answer one question while a later one is already written, and then the reply is
 * last in the log with a question still owed. Such a chain waits on the agent, or is open when the question is at rest.
 */
function stateOf(facts: ChainFacts, round: RoundStatus | null, ask: AskStatus | null): ChainState {
  const last = facts.entries.at(-1);
  const owed = facts.approvedAt === null && last?.kind === "reply" && last.by.kind === "ask" && ask !== null && ask.kind !== "answered";
  if (!owed) return chainState(facts, round, ask);
  return ask.kind === "sending" || ask.kind === "working" || ask.kind === "blocked" ? "working" : "open";
}

/** What the chains need of the service they are part of. */
export type ChainsHost = {
  readonly askStatus?: (review: ReviewSummary, chain: ChainRow) => AskStatus | null;
  readonly store: Store;
  readonly now: () => Date;
  /** Tells the window a review changed. No list shows a chain, so the lists are told nothing. */
  readonly changed: (review: ReviewId) => void;
  /** Reads git for a review now. */
  readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading>;
  /** An item's words as the review has them now, or null for an item it doesn't have. */
  readonly item: (review: ReviewId, item: ItemId) => ItemContent<unknown> | null;
};

type ChainAction = Extract<UserAction, { readonly kind: "request_chain" | "approve_chain" | "withdraw_chain" }>;

/** Words for a chain, trimmed, or null when there are none or too many. */
export const wordsOf = (text: string): string | null => {
  const words = text.trim();
  return words === "" || words.length > WORDS_MAX ? null : words;
};

export class Chains {
  readonly #host: ChainsHost;
  readonly #store: Store;

  constructor(host: ChainsHost) {
    this.#host = host;
    this.#store = host.store;
  }

  #at(): string {
    return this.#host.now().toISOString();
  }

  /**
   * The chains of an item's page, or with `item` null those of the overview, which are about the whole review, by
   * number, picked from `rows`, every chain of the review. Each is read against how the review's rounds stand, how its
   * Asks stand, and the items its commits touched. A chain whose item was removed shows on no later item of the same id.
   */
  views(
    rows: readonly ChainRow[],
    item: ItemId | null,
    rounds: ReadonlyMap<RoundN, RoundStatus>,
    ask: (chain: ChainRow) => ChainView["ask"],
    alsoChanged: (chain: ChainN) => ChainView["alsoChanged"],
    batch?: RequestBatch,
  ): ChainView[] {
    const shown = rows.filter(({ anchor, goneAt }) => (item === null ? anchor.kind === "review" : anchor.kind !== "review" && anchor.item === item && goneAt === null));
    return shown.map((chain): ChainView => {
      const { n, anchor, facts, createdAt } = chain;
      const round = roundOf(chain, rounds);
      const asked = ask(chain);
      const { expected, outstanding, parts } = requestState(this.#store, chain, undefined, batch);
      const visible = outstanding ? { ...facts, approvedAt: null } : facts;
      return {
        n,
        anchor,
        expected, ...(parts.length && {parts}),
        state: stateOf(visible, round?.status ?? null, asked?.status ?? null),
        entries: facts.entries,
        round,
        ask: asked,
        discuss: disposableThread(chain.discuss),
        createdAt,
        alsoChanged: alsoChanged(n),
      };
    });
  }

  /**
   * Every chain about an item as the Comments page lists it, by number, picked from `rows`, every chain of the review.
   * A chain whose item was removed is listed too, and says so. Each state is read as `views` reads it.
   */
  listed(rows: readonly ChainRow[], rounds: ReadonlyMap<RoundN, RoundStatus>, ask: (chain: ChainRow) => ChainView["ask"], items: ReadonlyMap<ItemId, ItemContent<unknown>>, batch?: RequestBatch): ListedChain[] {
    return rows.flatMap((chain): ListedChain[] => {
      const { n, anchor, facts, goneAt } = chain;
      if (anchor.kind === "review") return [];
      const asked = ask(chain);
      const { expected, outstanding, parts } = requestState(this.#store, chain, undefined, batch);
      const visible = outstanding ? { ...facts, approvedAt: null } : facts;
      return [{
        n, anchor, expected, ...(parts.length && {parts}), state: stateOf(visible, roundOf(chain, rounds)?.status ?? null, asked?.status ?? null),
        entries: facts.entries, gone: goneAt !== null, sectionHeading: anchorHeading(anchor, chainItem(chain, items)),
        ...(asked?.answers ? { ask: asked } : {}),
      }];
    });
  }

  /**
   * The user's start of a chain, with their first words as a request in the open round, as an Ask that `Asks` then
   * sends, or as a plain comment that a disposable thread then discusses. `Reviews` runs it in the review's queue. A
   * start posted twice makes two chains. The exact selection and the commit it was made at are kept beside the chain.
   */
  async start(review: ReviewSummary, project: ProjectRow, from: ChainFrom & { readonly seen?: Seen; readonly surface?: import("./requests/types").EntrySource["surface"] }, kind: "request" | "ask" | "comment", onInsert?: (chain: ChainN) => void): Promise<Result<{ readonly chain: ChainN }>> {
    const id = review.id;
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_REFUSAL);
    const text = wordsOf(from.text);
    if (text === null) return fail("usage", WORDS_USAGE);
    const anchor = await this.#checked(review, project, from.about);
    if (!anchor.ok) return anchor;
    const { about } = from;
    const seen = seenAt(from.seen);
    // Git that can't be read leaves the commit unknown, which refuses nobody's words.
    const tip = seen === null ? await this.#host.tip(review, project).catch(() => null) : null;
    if (about.kind !== "review" && this.#host.item(id, about.item) === null) return fail("not_found", `review ${id} has no item ${about.item}`);
    const at = this.#at();
    const origin = originOf({ about, seen, tip, itemRevision: about.kind === "review" ? null : (this.#store.item(id, about.item)?.revision ?? null), at });
    const n = this.#store.transaction(() => {
      const made = this.#store.insertChain(id, anchor.data, { kind, text }, at);
      this.#store.records.set(id, ORIGIN, String(made), origin);
      this.#store.parts.source({review:id,chain:made,seq:1},{...origin,about,surface:from.surface ?? (about.kind==="review"?"review":"item")});
      onInsert?.(made);
      return made;
    });
    this.#host.changed(id);
    return ok({ chain: n });
  }

  /** The exact words the user selected and the commit they saw, or null for a chain from before this was kept. */
  origin(id: ReviewId, chain: ChainN): Origin | null {
    return this.#store.records.get(id, ORIGIN, String(chain));
  }

  /** What a chain is about, once the review is found to have it, with the selection trimmed. */
  async #checked(review: ReviewSummary, project: ProjectRow, about: ChainAnchor): Promise<Result<ChainAnchor>> {
    const id = review.id;
    if (about.kind === "review") return ok(about);
    const noItem = fail("not_found", `review ${id} has no item ${about.item}`);
    if (this.#host.item(id, about.item) === null) return noItem;
    if (about.kind === "item") return ok(about);
    const quote = about.quote.trim();
    if (quote === "" || quote.length > DIVE_QUOTE_MAX) return fail("usage", `a chain's selection is 1 to ${DIVE_QUOTE_MAX.toLocaleString("en-GB")} characters`);
    if (about.kind === "section") return ok({ ...about, quote });
    const { file, lines } = about.diff;
    if (lines !== null && lines.from > lines.to) return fail("usage", `a chain's lines run from the first to the last, and ${lines.from} is after ${lines.to}`);
    const tip = await this.#host.tip(review, project);
    if (tip.git.kind !== "ok") return fail("git_unavailable", tip.git.reason);
    if (!tip.files.some((change) => change.path === file)) return fail("invalid_action", `The review's diff no longer changes ${file}, so no chain can start from it.`);
    // An agent may have removed the item while git answered.
    return this.#host.item(id, about.item) === null ? noItem : ok({ ...about, quote });
  }

  /** One of the user's actions on a chain. `Reviews` runs it in the review's queue, and has refused a settled review. */
  act(review: ReviewSummary, action: ChainAction, inserted?:(chain: ChainN)=>void): Result<null> {
    const id = review.id;
    const row = this.#store.chain(id, action.chain);
    if (row === null) return fail("not_found", `review ${id} has no chain ${action.chain}`);
    switch (action.kind) {
      case "request_chain": {
        if (row.goneAt !== null) return fail("invalid_action", ITEM_GONE);
        const text = wordsOf(action.text);
        if (text === null) return fail("usage", WORDS_USAGE);
        const at = this.#at();
        this.#store.transaction(() => {
          this.#store.insertChainEntry(id, row.n, { kind: "request", text }, at);
          inserted?.(row.n);
          this.#store.setChainApproved(id, row.n, null);
        });
        break;
      }
      case "approve_chain":
      case "withdraw_chain": {
        const result = this.#store.transaction(() => {
          const current = this.#store.chain(id, row.n)!;
          const { expected, blocked, outstanding, disposition, open } = requestState(this.#store, current, this.#host.askStatus?.(review, current));
          const seen = action.expected;
          if (!seen || seen.seq !== expected.seq || seen.version !== expected.version ||
              seen.requests.join() !== expected.requests.join() || seen.pending.join() !== expected.pending.join())
            return fail("invalid_action", "This conversation changed. Check the latest messages and try again.");
          if (action.kind === "withdraw_chain") {
            if (!expected.pending.length) return fail("invalid_action", "There are no pending requests to withdraw.");
            this.#store.withdrawChain(id, row.n, expected.pending, this.#at());
          } else {
            if (blocked) return fail("invalid_action", blocked);
            if (open.length > 1) return fail("invalid_action","Choose one request to resolve. Other requests will stay open.");
            this.#store.parts.resolve(id,row.n,this.#at());
            inserted?.(row.n);
            if (current.facts.approvedAt !== null && !outstanding) return ok(null);
            if (outstanding) this.#store.records.set(id, "disposition", String(row.n), disposition);
            this.#store.setChainApproved(id, row.n, this.#at());
          }
          return ok(null);
        });
        if (!result.ok) return result;
        break;
      }
    }
    this.#host.changed(id);
    return ok(null);
  }

  /** Stamps the chains of removed items, inside the caller's transaction. They are kept, and show on no later item of the same id. */
  itemsRemoved(id: ReviewId, items: readonly ItemId[], at: string): void {
    for (const item of items) this.#store.setChainsItemGone(id, item, at);
  }
}
