/**
 * The one composer of a conversation: the user's words go to a read-only session or into the open round, as `routeWords`
 * says. A change can follow a question in the same chain, answered, approved or not. Nothing here sends a round.
 */
import type { Asks } from "../asks";
import type { Chains } from "../chains";
import type { ChainRow, ProjectRow } from "../store";
import { fail, ok, type ChainAnchor, type ChainN, type Result, type ReviewId, type ReviewSummary } from "../types";
import { routeWords } from "./intent";
import type { Route, Seen, Words } from "./types";

export type Said = { readonly chain: ChainN; readonly route: Route };

export class Conversations {
  readonly #chains: Chains;
  readonly #asks: Asks;
  readonly #chain: (review: ReviewId, chain: ChainN) => ChainRow | null;

  constructor(parts: { readonly chains: Chains; readonly asks: Asks; readonly chain: (review: ReviewId, chain: ChainN) => ChainRow | null }) {
    this.#chains = parts.chains;
    this.#asks = parts.asks;
    this.#chain = parts.chain;
  }

  /** A new conversation. `Reviews` runs it in the review's queue. */
  async start(review: ReviewSummary, project: ProjectRow, from: Words & { readonly about: ChainAnchor; readonly seen?: Seen }): Promise<Result<Said>> {
    const route = routeWords(from.text, from.access);
    const started = await this.#chains.start(review, project, from, route.kind === "change" ? "request" : "ask");
    if (!started.ok) return started;
    if (route.kind !== "change") this.#asks.begin(review.id, started.data.chain, route.kind === "clarify");
    return ok({ chain: started.data.chain, route });
  }

  /** The user's next words in a conversation. `Reviews` runs it in the review's queue, and has refused a settled review. */
  say(review: ReviewSummary, said: Words & { readonly chain: ChainN }): Result<Said> {
    const { chain, text } = said;
    const row = this.#chain(review.id, chain);
    if (row === null) return fail("not_found", `review ${review.id} has no chain ${chain}`);
    const route = routeWords(text, said.access, row.facts.entries.some((entry) => entry.kind === "reply"));
    const done = route.kind === "change" ? this.#chains.act(review, { kind: "request_chain", chain, text }) : this.#asks.act(review, { kind: "ask_chain", chain, text }, route.kind === "clarify");
    return done.ok ? ok({ chain, route }) : done;
  }
}
