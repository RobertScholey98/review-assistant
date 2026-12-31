import { createContext, useContext, useSyncExternalStore } from "react";
import { type AddedSection, type ChainAnchor, type ChainN, type ChainView, type ItemId, type ItemView, type ReviewId, type ReviewView, type RoundN, type UserAction } from "../../core/types";
import { returnedWork } from "../navigation/handback";
import { converse, type CommentIntent } from "./conversation";
import type { Api } from "../api";
import { deliveryFor, type Refusal } from "./commentDelivery";
import { addedLine, pressWords, startedLine, chainSection, roundBlocked, type ChainLayout, type Press } from "../chainPage";
import { failedTitle, madeNotice, type Notice } from "../notice";
import { notMade } from "../closing";
import { plainHeading } from "../sections";
import type { Act } from "../api";

export type { Refusal } from "./commentDelivery";

/** The notice that says words were refused where no box shows the reason, and quotes the words, which wait in their box. */
export const refusedNotice = (review: ReviewId, refusal: Refusal, text: string): Notice => ({ review, title: refusal.title, detail: `${refusal.why}
${text}` });

/** A change approved on this page, whose evidence stays open until the reader closes it. */
export type Kept = { readonly chain: ChainN; readonly seq: number };

/** What the page's parts ask of the chain layer. */
export type Submission = Press | CommentIntent;
export type Chains = ReturnType<typeof useSends> & {
  readonly inComments?: (chain: ChainView) => boolean;
  readonly openPrompt?: (question: string) => void;
  readonly returned: ReturnType<typeof returnedWork>;
  readonly kept?: Kept | null;
  readonly keep?: (kept: Kept | null) => void;
  readonly host: ChainHost;
  /** True on a settled review, whose chains are read and take nothing. */
  readonly settled: boolean;
  readonly showNotice: (notice: Notice) => void;
  /** Each of these answers why the server refused the words, or null once it has them. */
  readonly start: (about: ChainAnchor, text: string, as: Submission) => Promise<Refusal | null>;
  readonly add: (n: ChainN, text: string, as: Submission) => Promise<Refusal | null>;
  readonly approve: (chain: ChainView, refused: (message: string) => void) => Promise<boolean>;
  /**
   * Sends a round that was not sent, stopped, failed or was lost again, unless `retryBlocked` says why it can't go, from
   * chain `n`'s card.
   */
  readonly retry: (round: RoundN, n: ChainN) => Promise<boolean>;
  readonly retryBlocked: string | null;
  /** Sends a chain's Ask that was not sent, stopped, failed or was lost again. */
  readonly retryAsk: (n: ChainN) => Promise<boolean>;
  readonly openItem: (item: ItemId) => void;
};

export const ChainContext = createContext<Chains | null>(null);

export function useOpenPrompt() {
  return useContext(ChainContext)?.openPrompt;
}

/** What a page that draws chains hands the actions they share: the review, how to act on it, what a screen reader is told, and how the page lays chains out now. */
export type ChainHost = {
  /** A link into a resolved conversation must reveal its entries before focus moves. */
  readonly asked?: ChainN | null;
  readonly api: Api;
  readonly review: ReviewView;
  readonly act: Act;
  readonly sends: ReturnType<typeof useSends>;
  readonly showNotice: (notice: Notice) => void;
  /** Sends an action and answers why the server refused it, or null. It raises no notice, since the box shows the reason. */
  readonly tell: (action: UserAction) => Promise<string | null>;
  readonly refresh: () => void;
  readonly say: (text: string) => void;
  readonly layout: () => ChainLayout;
  readonly openItem: (item: ItemId) => void;
  readonly showComment?: (n: ChainN) => void;
  /** The added sections of the item the page shows, which name a section its agent added. Null on the overview. */
  readonly sections: readonly AddedSection[] | null;
  readonly story?: ItemView["content"]["story"];
};

/**
 * Starts a chain with a comment or an Ask, and answers why the server refused it, or the chain's number. The number is
 * null for a chain the server started and could not answer with.
 */
export async function beginChain(host: ChainHost, about: ChainAnchor, text: string, as: Submission): Promise<{ readonly refused: Refusal } | { readonly chain: ChainN | null }> {
  if (typeof as !== "string") return converse(host, about, text, as);
  const result = await host.api[pressWords(as).starts](host.review.review.id, { about, text });
  const refused = notMade(result);
  if (refused) return { refused: { title: failedTitle(pressWords(as).start), why: refused.message } };
  if (!result.ok) {
    // The chain was started, and the answer names no chain to go to. Its words leave the box as after any comment, or
    // the same words would start a second chain. The notice says so, and the review is read for the chain.
    host.showNotice(madeNotice(result.error, host.review.review.id));
    host.refresh();
    return { chain: null };
  }
  host.say(startedLine(as, about.kind === "section" || about.kind === "diff" ? plainHeading(chainSection(about), host.sections, host.story) : null, host.layout()));
  host.refresh();
  return { chain: result.data.chain };
}

/**
 * What a chain's boxes and buttons do, the same on an item's page and on the overview. The item's layer adds where the
 * focus goes when a card in the margin folds.
 */
export function chainActions(host: ChainHost): Chains {
  const { review, act, tell, say } = host;
  return {
    host,
    settled: review.review.settledAt !== null,
    returned: returnedWork(review),
    ...host.sends,
    showNotice: host.showNotice,
    start: async (about, text, as) => {
      const done = await beginChain(host, about, text, as);
      return "refused" in done ? done.refused : null;
    },
    add: async (n, text, as) => {
      if (typeof as !== "string") {
        const done = await converse(host, n, text, as);
        return "refused" in done ? done.refused : null;
      }
      const action: UserAction = { kind: pressWords(as).action, chain: n, text };
      const why = await tell(action);
      if (why !== null) return { title: failedTitle(action), why };
      say(addedLine(as, text));
      return null;
    },
    approve: async (chain, refused) => {
      const why = chain.expected ? await tell({ kind: "approve_chain", chain: chain.n, expected: chain.expected })
        : "Refresh the conversation before resolving it.";
      if (why) {
        refused(why);
        host.refresh();
        return false;
      }
      say("Conversation resolved.");
      return true;
    },
    retry: (round) => act({ kind: "retry_round", round,
      expected: review.coordination?.assignments.filter(a => a.round === round).flatMap(a => a.expected ?? []) }),
    retryBlocked: roundBlocked(review.review.tip, review.tipCheckout),
    retryAsk: (n) => act({ kind: "retry_ask", chain: n }),
    openItem: host.openItem,
  };
}

/** Subscribe each placement to the same per-review draft and delivery state. */
export function useSends(review: ReviewId) {
  const delivery = deliveryFor(review);
  const sent = useSyncExternalStore(delivery.subscribe, delivery.snapshot);
  return { delivery, sent, drafts: delivery.drafts };
}
