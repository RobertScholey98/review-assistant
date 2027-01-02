import { digest } from "../decisions/ranges";
import { actOnPart } from "../requests/actions";
import { advanceDocument } from "./basis";
import {
  fail,
  ok,
  reason,
  REF_PATTERN,
  type BlobHash,
  type ItemContent,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type ReviewView,
  type UserAction,
  type StoredImage,
} from "../types";
import type { ReviewSessions } from "../bridge/registry";
import type { Asks } from "../asks";
import type { Adaptations } from "../adaptation/adaptations";
import type { Chains } from "../chains";
import type { ApprovalUndo } from "../decisions/undo";
import type { FixAccepted } from "../decisions/fixes";
import { sessionBusy } from "../bridge/choices";
import type { Verification } from "../verification";
import { SETTLED_REFUSAL } from "../conversation";
import { ALLOWED_WHEN_SETTLED } from "../machines";
import type { Rounds } from "../rounds";
import type { ProjectRow } from "../store";
import { imagesOf } from "../workingCopy";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import { TITLE_MAX } from "./projects";
import type { ReviewBlobs } from "./blobs";
import type { ReviewWriters } from "./writers";
import type { ChangePlanning } from "./planning";
import type { ReviewFixes } from "./fixes";
import type { ReviewViews } from "./views";
import type { ReviewApprovals } from "./approvals";
import { clientOf, type ClientId, type Origin } from "../sync/client";
import { unread, type ActionKept } from "../sync/operations";
import { lookedAgain, stale } from "../sync/stale";
import type { Receipt } from "../requests/types";

type ByKind = { [A in UserAction as A["kind"]]: A };
type Kind = keyof ByKind;
type Outcome = Result<null | ApprovalUndo | FixAccepted>;
type Handlers = {
  [K in Kind]: (review: ReviewSummary, project: ProjectRow, action: ByKind[K], origin?: Origin) => Outcome | Promise<Outcome>;
};

/** An action that was made, as far as its answer depends on it. A request's body that was accepted as an action is one. */
export type ActionMade = { readonly kind: string; readonly operation?: unknown; readonly fix?: unknown };
/** What an action says of itself beside the view. The quick undo is only ever offered by the approval's first answer. */
type Beside = ActionKept & { readonly justApproved?: { readonly item: ItemId; readonly expected: string } };

/** The actions whose handler keeps a receipt under the action's `operation`, and what each says to that ID with another payload. */
const RECEIPT_USED = {
  part: "That operation already belongs to another action.",
  treatment: "That operation belongs to a different decision.",
  send_round: "This submission ID was already used for a different action.",
} as const;

/** Why a fix that put an approval back no longer says so, by how the item stands now. */
const NOT_RESTORED = {
  none: "The approval was put back when this fix was accepted, and it has been taken back since.",
  stale: "The approval was put back when this fix was accepted, and it no longer covers the item as it is now.",
  other: "The approval was put back when this fix was accepted. The item was decided again since, and the approval it has now is not that one.",
} as const;

type Host = {
  readonly asks: Pick<Asks, "act">;
  readonly rounds: Pick<Rounds, "act" | "coordination" | "noteRequests" | "since">;
  readonly sessions: Pick<ReviewSessions, "list">;
  readonly chains: Pick<Chains, "act">;
  readonly verification: Pick<Verification, "stopFor">;
  readonly adapt: Pick<Adaptations, "forget">;
  readonly planning: Pick<ChangePlanning, "planBatch">;
  readonly writers: Pick<ReviewWriters, "retryStart" | "closeThread" | "reopenThread">;
  readonly fixes: Pick<ReviewFixes, "acceptFix">;
  readonly blobs: Pick<ReviewBlobs, "removeFile">;
  readonly approvals: Pick<ReviewApprovals, "approve" | "forget" | "holdsUndo" | "unapprove">;
  readonly views: Pick<ReviewViews, "view">;
};

/** Serializes writes and applies common review policies before dispatching each typed action. */
export class ReviewActions {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  /**
   * The user's actions on one review run one at a time, in the order they arrive. Some wait on git before they write, and one
   * that overtook another there would write over what the other was about to decide. A `check` writes nothing, so it
   * runs at once and waits in no queue, and a slow git never keeps a write waiting behind it.
   */
  async act(id: ReviewId, action: UserAction, origin?: Origin): Promise<Result<ReviewView>> {
    const check = action.kind === "check";
    const run = async () => {
      const found = this.#ctx.found(id);
      if (found === null) return this.#ctx.missing(id);
      const made = await this.#dispatch(found.review, found.project, action, origin);
      // The write is made, so its row says so now, whatever becomes of the answer. A decision's own transaction has
      // said it already, and this then changes nothing.
      if (made.ok && origin && !check) this.#ctx.store.operations.applied(origin);
      return made;
    };
    const done = await (check ? run() : this.#ctx.inTurn(id, run));
    if (!done.ok) return done;
    // A check wrote nothing, so a reading that fails after it says so itself.
    if (check) return this.shown(id, action, clientOf(origin));
    const beside: Beside = done.data === null ? {} : "restored" in done.data ? { fixAccepted: done.data } : { justApproved: done.data };
    // The write stands whether or not the review can be read now. A reading that fails must not answer as the write's
    // failure, so the answer says the write was done and how to see it.
    let answer: Result<ReviewView>;
    try {
      answer = await this.shown(id, action, clientOf(origin), beside);
    } catch (e) {
      answer = fail("internal", reason(e));
    }
    if (answer.ok) return answer;
    // The client is told only that the write was done. Why the review couldn't be read is for the server log.
    this.#ctx.log(`review ${id}: ${action.kind} was done, and the review couldn't be read afterwards: ${answer.error.message}`);
    return unread();
  }

  /**
   * The answer of an action that was made: the view as it is now, with what the action says of itself. It writes
   * nothing, so the first answer and the answer to the same request sent again are both built here. `beside` is what
   * the action's handler answered, or what the operation's row kept of that. `client` is who made the action, whose
   * receipt a send's answer carries.
   */
  async shown(id: ReviewId, action: ActionMade, client: ClientId, beside: Beside = {}): Promise<Result<ReviewView>> {
    const view = await this.#host.views.view(id);
    if (!view.ok) return view;
    const { fixAccepted: fix, justApproved: undo } = beside;
    const standing = (item: ItemId) => view.data.items.find((row) => row.id === item);
    const fixed = fix?.restored ? this.#restoredStill(id, fix.item, action.fix, standing(fix.item)?.approval.state ?? "none") : "approved";
    // A send's receipt is in the review's own receipts, under its client and the ID its header or its body gave. The
    // action was made, so the receipt its client has under its ID is its own.
    const receipt = action.kind === "send_round" && typeof action.operation === "string" ? this.#ctx.store.operations.receipt<Receipt>(id, client, action.operation) : null;
    return ok({
      ...view.data,
      ...(receipt !== null && { receipt }),
      // A fix that put the approval back says so only while that approval is the one that stands.
      ...(fix && { fixAccepted: fixed === "approved" ? fix : { chain: fix.chain, item: fix.item, restored: false, reason: NOT_RESTORED[fixed] } }),
      // The quick undo is offered only while the item still stands as that approval left it, and while the review's one
      // undo is still this approval's. Another approval made while this answer was read has taken it.
      ...(undo && standing(undo.item)?.decisionToken === undo.expected && standing(undo.item)?.approval.state === "approved"
        && this.#host.approvals.holdsUndo(id, undo.item, undo.expected) && { justApproved: { item: undo.item, expected: undo.expected } }),
    });
  }

  /**
   * How the approval that an accepted fix put back stands now: `approved` only while the item reads approved and the
   * approval it has is the one the fix stored. The fix's decision holds the fix token as what it was sent with, and the
   * token names one acceptance, so the newest decision on the item says whose the approval is. An undo that put the
   * fix's decision back copies what it was made on, and that is the fix's approval again. An approval the user gave
   * since, for the same words or for others, is not: it is `other`.
   */
  #restoredStill(id: ReviewId, item: ItemId, token: unknown, state: "approved" | "stale" | "none"): keyof typeof NOT_RESTORED | "approved" {
    if (state !== "approved") return state;
    const [newest] = this.#ctx.store.decisions.newest(id, "item", item, 1);
    return newest?.approved && typeof token === "string" && newest.made.read?.token === token ? "approved" : "other";
  }

  /**
   * The answer to an action whose receipt the review already holds for its client, or null when it holds none under
   * that ID. The same action is answered as made. Another action of that client under the same ID is refused. What
   * another client did under the same ID is not looked at.
   */
  #receipted(id: ReviewId, action: UserAction, client: ClientId): Result<null> | null {
    if ((action.kind !== "part" && action.kind !== "treatment" && action.kind !== "send_round") || typeof action.operation !== "string") return null;
    const receipt = this.#ctx.store.parts.replay(id, client, action.operation, action);
    return receipt === null ? null : receipt === false ? fail("invalid_action", RECEIPT_USED[action.kind]) : ok(null);
  }

  /**
   * The answer to a Sync or a Tighten that comes after the round it names as the last one its user saw, or null when
   * that round is still the last and the action is a new one. Exactly one round of its kind after that one is the round
   * this action asks for, whoever sent it, so the action is answered as made: nothing is sent and nobody is told. More
   * than one is refused, since the review has moved further than one click. An action that names no round is not held
   * to any, as the window's listener allows.
   */
  #sentSince(id: ReviewId, action: UserAction): Result<null> | null {
    if ((action.kind !== "send_sync" && action.kind !== "send_tighten") || action.previous === undefined) return null;
    const kind = action.kind === "send_sync" ? "sync" : "tighten";
    const since = this.#host.rounds.since(id, kind, action.previous);
    switch (since.kind) {
      case "next":
        return null;
      case "made":
        return ok(null);
      case "moved":
        return stale("round_sent", { revision: null, token: null, round: since.last }, "sent");
      case "unknown":
        return fail("invalid_action", `This review has no ${kind} round ${action.previous}. Read the review again, then send it.`);
    }
  }

  async #dispatch<K extends Kind>(review: ReviewSummary, project: ProjectRow, action: ByKind[K] & { kind: K }, origin?: Origin): Promise<Outcome> {
    const { id } = review;
    if (!Object.hasOwn(this.#handlers, action.kind)) return fail("invalid_action", "Unknown review action.");
    // A write that was made is answered as made before anything that can have changed since is checked: whether the
    // review is settled, whose it is, where git stands. Those hold a new write only.
    const receipted = this.#receipted(id, action, clientOf(origin)) ?? this.#sentSince(id, action);
    if (receipted !== null) return receipted;
    if (review.settledAt !== null && !ALLOWED_WHEN_SETTLED[action.kind]) return fail("invalid_action", SETTLED_REFUSAL);
    if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer") {
      if (action.kind === "request_chain" || action.kind==="part" && "action" in action && action.action==="follow_up") return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
      if (action.kind === "send_round" || action.kind === "retry_round")
        return fail("invalid_action", "This review is read-only. Copy your proposed feedback for the author.");
    }
    return this.#handlers[action.kind](review, project, action, origin);
  }

  readonly #handlers: Handlers = {
    approve: (review, project, action, origin) => this.#host.approvals.approve(review, project, action, origin),
    unapprove: (review, project, action, origin) => this.#host.approvals.unapprove(review, project, action, origin),

    retry_start: (review, project, action) => this.#host.writers.retryStart(review, project, action.thread),
    close_thread: ({ id }, _, action) => this.#host.writers.closeThread(id, action.thread),
    reopen_thread: ({ id }, _, action) => this.#host.writers.reopenThread(id, action.thread),

    check: async (review, project) => {
      if (review.settledAt === null) await this.#reads.liveOf(review, project, true);
      return ok(null);
    },

    set_refs: async ({ id, base, tip }, project, action) => {
      for (const ref of [action.base, action.tip]) {
        if (!REF_PATTERN.test(ref)) return fail("usage", `"${ref}" is not a branch, tag or commit name the app can use`);
      }
      const state = await this.#ctx.git.state(project.repoPath, action.base, action.tip);
      if (state.kind !== "ok") return fail("git_unavailable", state.reason);
      this.#ctx.store.transaction(() => {
        this.#ctx.store.updateReview(id, { base: action.base, tip: action.tip });
        if (base !== action.base || tip !== action.tip) advanceDocument(this.#ctx.store, id);
      });
      this.#reads.invalidate(id);
      this.#ctx.changed(id);
      return ok(null);
    },

    rename: ({ id }, _, action) => {
      const title = action.title.trim();
      if (title === "" || title.length > TITLE_MAX) return fail("usage", `a review's title is 1 to ${TITLE_MAX} characters`);
      this.#ctx.store.updateReview(id, { title });
      this.#ctx.changed(id);
      return ok(null);
    },

    settle: async (review, _, action) => {
      const { id } = review;
      // Settling a settled review, or bringing back one that isn't, changes nothing and tells no thread anything.
      if (action.settled === (review.settledAt !== null)) return ok(null);
      if (!action.settled) {
        this.#ctx.store.updateReview(id, { settledAt: null });
        // Git is read for it again, and the tracker's first look at it says so. No thread reopens.
        this.#reads.invalidate(id);
        this.#reads.resetWatch(id);
        this.#ctx.changed(id);
        return ok(null);
      }
      const at = this.#ctx.at();
      const busy = this.#host.rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state));
      if (busy) return fail("invalid_action", "Stop active assignments before archiving this review.");
      if ((this.#ctx.store.coordination.sessions().some((s) => s.review === id)
        || this.#host.sessions.list(id).some(sessionBusy) || this.#ctx.store.threads(id).some((t) => t.state === "starting")))
        return fail("invalid_action", "A session is still active. Open Work to finish or stop it before archiving.");
      await this.#host.verification.stopFor(id);
      this.#ctx.store.transaction(() => {
        this.#ctx.store.records.set(id, "settings", "authorityEpoch", (this.#ctx.store.records.get(id, "settings", "authorityEpoch") ?? 0) + 1);
        this.#ctx.store.updateReview(id, { settledAt: at });
        // A thread that reads merged is stored as started, so it closes too.
        const open = this.#ctx.store.threads(id).filter((t) => t.state !== "closed");
        for (const t of open) this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
      });
      this.#ctx.changed(id);
      return ok(null);
    },

    treatment:async(review,project,action,origin)=>{
      const {id}=review,{store}=this.#ctx;
      const live=await this.#reads.liveOf(review,project,true);
      const viewed=await this.#host.views.view(id);
      if(!viewed.ok) return viewed;
      const file=viewed.data.files.find(f=>f.path===action.path);
      const gap=file?.gap;
      if(!file || !gap || live.git.kind!=="ok") return fail("invalid_action","The change or its explanation moved. Inspect it again.");
      const first=await this.#reads.lookAgain(review,project,live);
      if(first!=="same") return lookedAgain(first);
      // A decision is stored under the file's changes as they are now. One that is already there was made after the user
      // read them. One to undo that is not there was undone, unless it is still stored for the changes as they were.
      const decided=action.decision==="undo"
        ? !gap.treatment && ![...store.records.all(id,"direct").values()].some(t=>t?.path===action.path) : !!gap.treatment;
      if(decided) return stale("decided_elsewhere",{revision:null,token:gap.expected},"changed");
      // The token is one hash of the code, the file's decisions and the document, so it cannot say which of them moved.
      if(gap.expected!==action.expected || (action.decision==="undo")!==!!gap.treatment)
        return fail("invalid_action","The change or its explanation moved. Inspect it again.");
      if(action.decision!=="undo" && !file.coverage?.approved) return fail("invalid_action","Inspect the entire change before recording a direct decision.");
      const next=(await this.#reads.reconciliation.files(id,project.repoPath,live,[{...file,gap:undefined}]))[0]?.gap;
      if(next?.expected!==action.expected) return fail("invalid_action","The inspection changed. Check the current evidence.");
      const last=await this.#reads.lookAgain(review,project,live);
      if(last!=="same") return lookedAgain(last);
      const at=this.#ctx.at();
      store.transaction(()=>{
        store.records.set(id,"direct",gap.key,action.decision==="undo"?null:{
          path:file.path,blocks:gap.blocks,metadata:gap.metadata,at,kind:action.decision,reason:action.reason,
        });
        store.parts.remember(id,clientOf(origin),{operation:action.operation,entries:[]},action,at);
        store.advanceDecision(id);
      });
      this.#ctx.changed(id);
      return ok(null);
    },
    part: async (review,project,action,origin) => {
      const live = await this.#reads.liveOf(review,project,true);
      const look=live.git.kind==="ok" ? await this.#reads.lookAgain(review,project,live) : "same";
      if(look!=="same") return lookedAgain(look);
      const {store}=this.#ctx;
      if(live.git.kind==="ok" && action.comparison!==digest(live.git))
        return stale("code_changed",{revision:null,token:digest(live.git)},"changed");
      const result = store.transaction(() => {
        const previous=store.parts.get(review.id,action.key);
        const result=actOnPart(store,review.id,clientOf(origin),action,live.git,this.#ctx.at());
        const next=store.parts.get(review.id,action.key);
        if(result.ok && next && next.version!==previous?.version) this.#reads.reconciliation.resolved(review.id,next,live);
        return result;
      });
      if (result.ok) {
        this.#ctx.changed(review.id);
        if (action.action === "follow_up") await this.#host.rounds.noteRequests(review,project);
      }
      return result;
    },
    request_chain: async (review, project, action) => {
      const result = await this.#host.chains.act(review, action);
      if (result.ok) await this.#host.rounds.noteRequests(review, project);
      return result;
    },

    approve_chain: async (review, project, action, origin) => {
      // An explicit fix token accepts the shown commits and may restore the item's approval. Without one it only resolves.
      const fix = action.fix;
      if (fix === undefined) {
        // A conversation is resolved against the comparison it was read on, whether it holds a request or a question:
        // an answer is about the code, and an item's approval counts a resolved question as settled.
        const read=action.expected.comparison;
        if (read === undefined) return fail("invalid_action", "This doesn't say which code the conversation was read on. Read it again before resolving it.");
        let live=await this.#reads.liveOf(review,project,true);
        const part=this.#ctx.store.parts.forChain(review.id,action.chain).find(p=>p.state==="open");
        // With no code to read, a question that was read in the same state can still be closed. A request cannot. The
        // code can come back while it is read, so it is read again first.
        if (live.git.kind !== "ok" && !part && read === digest(live.git)) live=await this.#reads.liveOf(review,project,true);
        if (live.git.kind !== "ok") {
          if (part || read !== digest(live.git))
            return fail("git_unavailable", "Couldn't read the current code, so this conversation stays open. Refresh the comparison and try again.");
        } else {
          if (read !== digest(live.git)) return stale("code_changed", { revision: null, token: digest(live.git) }, "changed");
          const look = await this.#reads.lookAgain(review, project, live);
          if (look !== "same") return lookedAgain(look);
        }
        return this.#host.chains.act(review,action,part && (()=>{
          const decided=this.#ctx.store.parts.get(review.id,part.key);
          if(decided) this.#reads.reconciliation.resolved(review.id,decided,live);
        }));
      }
      if (typeof fix !== "string" || fix === "") return fail("usage", "a fix is accepted with the token its preview gave");
      return this.#host.fixes.acceptFix(review, project, action.chain, fix, origin);
    },

    withdraw_chain: (review, _, action) => this.#host.chains.act(review, action),
    ask_chain: (review, _, action) => this.#host.asks.act(review, action),
    retry_ask: (review, _, action) => this.#host.asks.act(review, action),
    send_round: (review, project, action, origin) => this.#host.planning.planBatch(review, project, action, clientOf(origin)),
    retry_round: (review, project, action) => {
      const tasks = this.#ctx.store.coordination.assignments(review.id, action.round);
      if (tasks.length && digest(tasks.flatMap(a => a.expected ?? [])) !== digest(action.expected ?? []))
        return fail("invalid_action", "The assignment changed. Check the latest attempt in Work.");
      return this.#host.rounds.act(review, project, action);
    },
    send_sync: (review, project, action) => this.#host.rounds.act(review, project, action),
    send_tighten: (review, project, action) => this.#host.rounds.act(review, project, action),
  };

  /**
   * Deletes a settled review for good: every row it has, then each image its words named that no other review's words
   * name, as a row and as a file. It waits its turn behind the user's actions on the review, so a settle sent just before it
   * counts. T3 is never touched, and the review's project stays. In git only the review's pins go: their removal starts
   * here and ends after the answer, and a repository that can't be written now is tried again at the next start.
   */
  deleteReview(id: ReviewId): Promise<Result<{ readonly deleted: ReviewId }>> {
    return this.#ctx.inTurn(id, async () => {
      const review = this.#ctx.store.review(id);
      if (review === null) return this.#ctx.missing(id);
      if (review.settledAt === null) return fail("invalid_action", "Only a settled review can be deleted. Settle it first.");
      const named = (contents: readonly ItemContent<StoredImage>[]): Set<BlobHash> => new Set(contents.flatMap(imagesOf).map((image) => image.blob));
      const unused = this.#ctx.store.transaction(() => {
        const mine = named(this.#ctx.store.revisionContents(id));
        this.#ctx.store.deleteReview(id);
        this.#host.approvals.forget(id);
        this.#host.adapt.forget(id);
        const kept = named(this.#ctx.store.revisionContents(null));
        const gone = [...mine].filter((hash) => !kept.has(hash));
        for (const hash of gone) this.#ctx.store.deleteBlob(hash);
        return gone;
      });
      for (const hash of unused) this.#host.blobs.removeFile(hash, id);
      this.#ctx.track(this.#ctx.pins.release(), true);
      this.#reads.forget(id);
      this.#ctx.invalidateRead(id);
      this.#ctx.emit({ kind: "reviews" });
      return ok({ deleted: id });
    });
  }
}
