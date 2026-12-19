import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { type AddedSection, type ChainAnchor, type ChainN, type ChainView, type ItemId, type ItemView, type ReviewId, type ReviewView, type RoundN, type UserAction } from "../../core/types";
import { returnedWork } from "../navigation/handback";
import { converse, type CommentIntent } from "./conversation";
import type { Api } from "../api";
import { commentDraftsOf } from "../chainDrafts";
import { addedLine, pressWords, startedLine, chainSection, roundBlocked, type ChainLayout, type Press } from "../chainPage";
import { failedTitle, type Notice } from "../notice";
import { plainHeading } from "../sections";
import type { Act } from "../api";

/** Why the server refused a box's words: what failed, as a notice's title, and the server's reason. */
export type Refusal = { readonly title: string; readonly why: string };

/** Where a box's words stand with the server: on their way, or refused. A box with neither has no entry. */
type Sent = { readonly kind: "sending" } | { readonly kind: "refused"; readonly refusal: Refusal };

/** The notice that says words were refused where no box shows the reason, and quotes the words, which wait in their box. */
export const refusedNotice = (refusal: Refusal, text: string): Notice => ({ title: refusal.title, detail: `${refusal.why}
${text}` });

/** What the page's parts ask of the chain layer. */
export type Submission = Press | CommentIntent;
export type Chains = {
  readonly inComments?: (chain: ChainView) => boolean;
  readonly openPrompt?: (question: string) => void;
  readonly returned: ReturnType<typeof returnedWork>;
  readonly host: ChainHost;
  /** True on a settled review, whose chains are read and take nothing. */
  readonly settled: boolean;
  /** The words left in each box of the review, by `draftKey`. */
  readonly drafts: Map<string, string>;
  /**
   * Where the words of each box stand with the server, by `draftKey`. The page keeps it, not the box, so a box drawn
   * anew for words on their way takes no second send, and one drawn anew for words the server refused shows why.
   */
  readonly sent: ReadonlyMap<string, Sent>;
  readonly setSent: (key: string, to: Sent | null) => void;
  /**
   * Counts a box drawn for a draft key until the cleanup it answers runs, so a send that lands once no box shows its
   * words can say a refusal in a notice. `drawn` says whether any box shows them now.
   */
  readonly draw: (key: string) => () => void;
  readonly drawn: (key: string) => boolean;
  readonly showNotice: (notice: Notice) => void;
  /** Each of these answers why the server refused the words, or null once it has them. */
  readonly start: (about: ChainAnchor, text: string, as: Submission) => Promise<Refusal | null>;
  readonly add: (n: ChainN, text: string, as: Submission) => Promise<Refusal | null>;
  readonly approve: (n: ChainN) => Promise<boolean>;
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
  readonly sends: Pick<Chains, "sent" | "setSent" | "draw" | "drawn">;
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

/** Starts a chain with a comment or an Ask, and answers why the server refused it, or the chain's number. */
export async function beginChain(host: ChainHost, about: ChainAnchor, text: string, as: Submission): Promise<{ readonly refused: Refusal } | { readonly chain: ChainN }> {
  if (typeof as !== "string") return converse(host, about, text, as);
  const result = await host.api[pressWords(as).starts](host.review.review.id, { about, text });
  if (!result.ok) return { refused: { title: failedTitle(pressWords(as).start), why: result.error.message } };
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
    drafts: commentDraftsOf(review.review.id),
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
    approve: async (n) => {
      const done = await act({ kind: "approve_chain", chain: n });
      if (done) say("Conversation resolved.");
      return done;
    },
    retry: (round) => act({ kind: "retry_round", round }),
    retryBlocked: roundBlocked(review.review.tip, review.tipCheckout),
    retryAsk: (n) => act({ kind: "retry_ask", chain: n }),
    openItem: host.openItem,
  };
}

/** Where each box's words stand with the server, for one review, and what redraws once that changes. */
type Sends = { all: ReadonlyMap<string, Sent>; readonly listeners: Set<() => void>; readonly boxes: Map<string, number> };
const SENDS = new Map<ReviewId, Sends>();
const sendsOf = (review: ReviewId): Sends => {
  const known = SENDS.get(review);
  if (known !== undefined) return known;
  const made: Sends = { all: new Map(), listeners: new Set(), boxes: new Map() };
  SENDS.set(review, made);
  return made;
};

/**
 * The window's record of where each box's words stand with the server, for one review, which `Chains.sent` reads. It
 * lives as long as the window, as the drafts do, so a box drawn again on another visit to its item, or after the panel
 * opened or closed, takes no second send of words still on their way and still shows why the server refused them.
 */
export function useSends(review: ReviewId): Pick<Chains, "sent" | "setSent" | "draw" | "drawn"> {
  const sends = sendsOf(review);
  const sent = useSyncExternalStore(
    useCallback(
      (redraw: () => void) => {
        sends.listeners.add(redraw);
        return () => sends.listeners.delete(redraw);
      },
      [sends],
    ),
    () => sends.all,
  );
  const setSent = useCallback(
    (key: string, to: Sent | null) => {
      const next = new Map(sends.all);
      if (to === null) next.delete(key);
      else next.set(key, to);
      sends.all = next;
      for (const redraw of sends.listeners) redraw();
    },
    [sends],
  );
  const draw = useCallback(
    (key: string) => {
      sends.boxes.set(key, (sends.boxes.get(key) ?? 0) + 1);
      return () => {
        const left = (sends.boxes.get(key) ?? 1) - 1;
        if (left > 0) sends.boxes.set(key, left);
        else sends.boxes.delete(key);
      };
    },
    [sends],
  );
  const drawn = useCallback((key: string) => sends.boxes.has(key), [sends]);
  return { sent, setSent, draw, drawn };
}
