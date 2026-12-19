import type { Asks } from "../asks";
import type { Conversations, Said } from "../learning/conversation";
import type { ChatAction } from "../learning/chat";
import type { Learn } from "../learning/learn";
import type { LearnAction, LearnN, LearnStart, LearnView, Words } from "../learning/types";
import type { Chains } from "../chains";
import { SETTLED_REFUSAL } from "../conversation";
import type { Rounds } from "../rounds";
import { fail, ok, type ChainFrom, type ChainN, type Result, type ReviewId } from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";

type Host = {
  readonly rounds: Pick<Rounds, "noteRequests">;
  readonly asks: Pick<Asks, "deliver">;
  readonly chains: Pick<Chains, "start">;
  readonly learn: Pick<Learn, "act" | "chat" | "chats" | "list" | "open" | "recordComment" | "view">;
  readonly conversations: Pick<Conversations, "say" | "start">;
};

/** Routes discussion, learning and feedback through the review queue. */
export class ReviewFeedback {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  converse(id: ReviewId, from: Words & (ChainFrom | { chain: ChainN })): Promise<Result<Said>> {
    return this.#ctx.inTurn(id, async () => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;

      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const peer = this.#ctx.store.records.get(id, "settings", "ownership") === "peer";
      if (peer && from.access === "change") return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      const words = peer ? { ...from, access: "read-only" as const } : from;
      const result = "chain" in words ? this.#host.conversations.say(review, words) : await this.#host.conversations.start(review, project, words);
      if (result.ok && result.data.route.kind === "change") await this.#host.rounds.noteRequests(review, project);
      return result;
    });
  }

  chatFile(id: ReviewId, key: string): Result<string> {
    const data = this.#ctx.store.records.get(id, "chat-bytes", key);
    return data ? ok(data) : fail("not_found", "This attachment is unavailable.");
  }

  /** Chat has no write authority. Only a separate window action can create a pending request. */
  chat(id: ReviewId, action: ChatAction): Promise<Result<null>> {
    return this.#ctx.inTurn(id, async () => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;

      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      if (action.kind !== "comment") return this.#host.learn.chat(review, action);
      if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") return fail("invalid_action", "Only the author can request changes here.");
      const { item, target, text } = action;
      const last = this.#host.learn.chats(review).find(thread => thread.item === item)?.turns.at(-1);
      if (!last?.answer || last.n !== action.turn || (item !== null && item !== target)) return fail("invalid_action", "Check the latest answer before adding a comment.");
      if (last.comment) return last.comment.item === target && last.comment.text === text
        ? ok(null) : fail("invalid_action", "That answer already has a comment.");
      const { git } = await this.#reads.liveOf(review, project, true);
      if (git.kind !== "ok" || git.tipSha !== last.read?.tip || git.mergeBase !== last.read.base ||
          (item !== null && this.#ctx.store.item(id, item)?.revision !== last.itemRevision)) {
        return fail("invalid_action", "The comparison changed. Ask Chat to recheck the suggestion before adding it.");
      }
      const added = await this.#host.chains.start(review, project, {
        about: { kind: "item", item: target }, text, seen: { tip: git.tipSha, base: git.mergeBase },
      }, "request", chain => this.#host.learn.recordComment(id, item, last.n, { chain, text, item: target }));
      if (!added.ok) return added;
      await this.#host.rounds.noteRequests(review, project);
      return ok(null);
    });
  }

  openLearn(id: ReviewId, input: LearnStart): Promise<Result<{ learn: LearnN }>> {
    return this.#ctx.inTurn(id, async () => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);

      return this.#host.learn.open(found.review, found.project, input);
    });
  }

  async learnList(id: ReviewId): Promise<Result<LearnView[]>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    return ok(this.#host.learn.list(found.review, await this.#reads.liveUnlessSettled(found.review, found.project)));
  }

  async learn(id: ReviewId, n: LearnN, action?: LearnAction): Promise<Result<LearnView>> {
    const read = async (): Promise<Result<LearnView>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      if (action) {

        if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
        const result = this.#host.learn.act(found.review, n, action);
        if (!result.ok) return result;
      }
      const document = this.#host.learn.view(found.review, n, await this.#reads.liveUnlessSettled(found.review, found.project));
      return document ? ok(document) : fail("not_found", "The learning document wasn’t found in this review.");
    };
    return action ? this.#ctx.inTurn(id, read) : read();
  }

  startChain(id: ReviewId, from: ChainFrom, kind: "request" | "ask"): Promise<Result<{ readonly chain: ChainN }>> {
    return this.#ctx.inTurn(id, async () => {
      const found = this.#ctx.found(id);
      if (found === null) return this.#ctx.missing(id);
      if (kind === "request" && this.#ctx.store.records.get(id, "settings", "ownership") === "peer")
        return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      const started = await this.#host.chains.start(found.review, found.project, from, kind);
      if (started.ok && kind === "request") await this.#host.rounds.noteRequests(found.review, found.project);
      if (started.ok && kind === "ask") this.#host.asks.deliver(id, started.data.chain);
      return started;
    });
  }
}
