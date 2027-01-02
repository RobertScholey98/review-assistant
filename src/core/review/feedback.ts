import { originOf, seenAt } from "../learning/origin";
import type { Asks } from "../asks";
import type { Conversations, Said } from "../learning/conversation";
import type { ChatAction } from "../learning/chat";
import type { Learn } from "../learning/learn";
import type { LearnAction, LearnN, LearnStart, LearnView, Words } from "../learning/types";
import type { Chains } from "../chains";
import { SETTLED_REFUSAL } from "../conversation";
import type { Rounds } from "../rounds";
import { clientOf, type Origin } from "../sync/client";
import { unread } from "../sync/operations";
import { fail, ok, reason, type ChainFrom, type ChainN, type Result, type ReviewId } from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";

type Host = {
  readonly planning:Pick<import("./planning").ChangePlanning,"prepare"|"wake"|"sizeProblem">;
  readonly rounds: Pick<Rounds, "noteRequests">;
  readonly asks: Pick<Asks, "deliver">;
  readonly chains: Pick<Chains, "start">;
  readonly learn: Pick<Learn, "act" | "chat" | "chats" | "fileBefore" | "list" | "open" | "recordComment" | "sentBefore" | "view">;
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

  /**
   * `origin` says which client sent the words. The receipt kept under `from.operation` is that client's own, so the
   * same ID from another client is another write.
   */
  converse(id: ReviewId, from: Words & (ChainFrom | { chain: ChainN }), origin?: Origin): Promise<Result<Said>> {
    const client = clientOf(origin);
    return this.#ctx.inTurn(id, async () => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;

      const {store}=this.#ctx;
      if (from.now && (from.access!=="change" || !from.operation))
        return fail("invalid_action","Send now needs an explicit change request and a submission ID.");
      if (from.operation) {
        const previous=store.parts.replay<Said>(id,client,from.operation,from);
        if(previous===false) return fail("invalid_action","That submission ID was used for different words.");
        if(previous) return ok(previous);
      }
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const peer = store.records.get(id, "settings", "ownership") === "peer";
      if (peer && from.access === "change") return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      const words = peer ? { ...from, access: "read-only" as const } : from;
      const policy=from.now ? await this.#host.planning.prepare(review,project) : undefined;
      if(policy && !policy.ok) return policy;
      const anchor="chain" in from ? store.chain(id,from.chain)?.anchor : from.about;
      const item=anchor && anchor.kind!=="review" ? store.item(id,anchor.item):null;
      if(from.revision!=null && item?.revision!==from.revision)
        return fail("invalid_action","This item changed. Review the current text before sending.");
      // The entries themselves are immutable. Only the private prefix the
      // reviewer saw may be disclosed by an immediate Send. Replay above
      // still returns the original receipt after another answer arrives.
      if (from.now && "chain" in from) {
        const shared = store.chain(id,from.chain)?.facts.entries.filter(e => e.kind === "ask" ||
          (e.kind === "reply" && e.by.kind === "ask")).map(e => e.seq);
        if (shared && shared.join() !== (from.shared ?? []).join())
          return fail("invalid_action","Private messages changed. Review what will be shared before sending.");
      }
      let saved:Said|undefined;
      // Check the actual inserted entry inside the conversation transaction.
      // An oversized immediate Send must roll back the entry and its receipt.
      let oversized: Error | undefined;
      const inserted=(result:Said)=>{
        const chain=result.chain;
        const seq=store.chain(id,chain)!.facts.entries.at(-1)!.seq;
        const at=this.#ctx.at();
        if("chain" in from && anchor) {
          const about=from.surface==="activity" || !item ? {kind:"review" as const} : {kind:"item" as const,item:item.id};
          const origin=originOf({about,seen:seenAt(from.seen),tip:null,itemRevision:about.kind==="item" ? item!.revision:null,at});
          store.parts.source({review:id,chain,seq},{...origin,about,surface:from.surface??"activity"});
        }
        if(!from.operation) return;
        const receipt={operation:from.operation,entries:[{chain,seq}]};
        if(policy?.ok) {
          const problem = this.#host.planning.sizeProblem(review, receipt.entries);
          if (problem) {
            oversized = new Error(problem);
            throw oversized;
          }
          store.sends.accept(id,client,from.operation,receipt.entries,policy.data,{kind:"send_round",operation:from.operation,only:{chain,seq}},at);
        }
        saved={...result,receipt};
        store.parts.remember(id,client,receipt,from,at,saved);
      };
      let result: Result<Said>;
      try {
        result = "chain" in words ? this.#host.conversations.say(review, words,inserted) : await this.#host.conversations.start(review, project, words,inserted);
      } catch (error) {
        if (oversized && error === oversized) return fail("invalid_action", oversized.message);
        throw error;
      }
      if (result.ok && result.data.route.kind === "change") {
        await this.#host.rounds.noteRequests(review, project);
        if (policy) this.#host.planning.wake(id);
      }
      if(saved) return ok(saved);
      return result;
    });
  }

  chatFile(id: ReviewId, key: string): Result<string> {
    const data = this.#ctx.store.records.get(id, "chat-bytes", key);
    return data ? ok(data) : fail("not_found", "This attachment is unavailable.");
  }

  /**
   * Chat has no write authority. Only a separate window action can create a pending request.
   *
   * None of these writes is in the table of operations. Each names what makes it one write, and is applied once by
   * that: a message by its key, a file and its removal by the file's ID, a comment by the answer it belongs to. One
   * that was made is answered as made when it comes again, before anything that can have changed since is looked at.
   * Other content under a name that was used is refused.
   */
  chat(id: ReviewId, action: ChatAction): Promise<Result<null>> {
    return this.#ctx.inTurn(id, async () => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      const { review, project } = found;

      const thread = action.kind === "comment" ? this.#host.learn.chats(review).find(thread => thread.item === action.item) : undefined;
      if (action.kind === "send") {
        const before = this.#host.learn.sentBefore(id, action);
        if (before !== null) return before;
      } else if (action.kind === "attach" || action.kind === "detach") {
        const before = this.#host.learn.fileBefore(id, action);
        if (before !== null) return before;
      } else if (action.kind === "comment") {
        // The answer may no longer be the latest, and the review may be settled. The comment is on it all the same.
        const made = thread?.turns.find(turn => turn.n === action.turn)?.comment;
        if (made) return made.item === action.target && made.text === action.text ? ok(null) : fail("invalid_action", "That answer already has a comment.");
      }
      if (review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      if (action.kind !== "comment") return this.#host.learn.chat(review, action);
      if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") return fail("invalid_action", "Only the author can request changes here.");
      const { item, target, text } = action;
      const last = thread?.turns.at(-1);
      if (!last?.answer || !last.promotion || last.promotion!==action.expected || last.n !== action.turn || (item !== null && item !== target)) return fail("invalid_action", "Check the latest answer before adding a comment.");
      const live = await this.#reads.liveOf(review, project, true);
      const {git}=live;
      if (git.kind !== "ok" || git.tipSha !== last.read?.tip || git.mergeBase !== last.read.base ||
          !await this.#reads.stillCurrent(review,project,live) ||
          this.#host.learn.chats(review).find(t=>t.item===item)?.turns.at(-1)?.promotion!==action.expected ||
          this.#ctx.store.item(id,target)?.revision!==action.revision ||
          (item !== null && this.#ctx.store.item(id, item)?.revision !== last.itemRevision)) {
        return fail("invalid_action", "The comparison changed. Ask Chat to recheck the suggestion before adding it.");
      }
      const added = await this.#host.chains.start(review, project, {
        about: { kind: "item", item: target }, text, surface:"chat", seen: { tip: git.tipSha, base: git.mergeBase },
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
      const shown = async (): Promise<Result<LearnView>> => {
        const document = this.#host.learn.view(found.review, n, await this.#reads.liveUnlessSettled(found.review, found.project));
        return document ? ok(document) : fail("not_found", "The learning document wasn’t found in this review.");
      };
      if (!action) return shown();
      if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      const result = this.#host.learn.act(found.review, n, action);
      if (!result.ok) return result;
      // The action is made whether or not the document can be read now. A reading that fails must not answer as the
      // action's failure, so the answer says it was done and how to see it.
      let answer: Result<LearnView>;
      try {
        answer = await shown();
      } catch (e) {
        answer = fail("internal", reason(e));
      }
      if (answer.ok) return answer;
      this.#ctx.log(`review ${id}: a Learn ${action.kind} was done, and the document couldn't be read afterwards: ${answer.error.message}`);
      return unread("state");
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
