import type { ReviewSessions } from "../bridge/registry";
import {digest} from "../decisions/ranges";
import type { DisplayedControl } from "../bridge/session";
import { SETTLED_REFUSAL } from "../conversation";
import type { CoordinationAction } from "../coordination/types";
import type { Rounds } from "../rounds";
import { fail, ok, type Result, type ReviewId, type SessionActivity, type ThreadN } from "../types";
import type { ReviewContext } from "./context";

/** Resolves review-scoped controls and journal requests before dispatching to the session and round owners. */
export class SessionActions {
  readonly #ctx: ReviewContext;
  readonly #sessions: ReviewSessions;
  readonly #rounds: Rounds;

  constructor(ctx: ReviewContext, sessions: ReviewSessions, rounds: Rounds) {
    this.#ctx = ctx;
    this.#sessions = sessions;
    this.#rounds = rounds;
  }

  async session(id: ReviewId, key: string):Promise<Result<SessionActivity>> {
    const read=await this.#sessions.activity(id,key);
    if(!read.ok || !read.data.session?.requests.length) return read;
    const {session}=read.data;
    const {store}=this.#ctx;
    const active=session.activeRun??session.runs[0]?.id;
    const assignments=store.coordination.assignments(id).flatMap(a=>{
      const attempt=store.coordination.attempts(a.id).at(-1);
      if(!attempt?.threadId || this.#sessions.key(id,attempt.threadId)!==key || (active && attempt.run && attempt.run!==active)) return [];
      return [{assignment:a.id,attempt:attempt.n,run:attempt.run,state:a.state,
        requests:store.coordination.requestsIn(a.id).map(r=>({chain:r.chain,seq:r.seq,
          versions:store.parts.forChain(id,r.chain).filter(p=>p.seq===r.seq).map(p=>p.expected)}))}];
    });
    const topics=[...new Set(assignments.flatMap(a=>a.requests.map(r=>r.chain)))];
    const requests=session.requests.map(r=>{
      const run=r.run??active;
      const answerable=r.answerable && !!run && (!active || run===active);
      return {...r,answerable,topics,expected:digest([id,key,active,run,r,assignments,store.review(id)?.settledAt])};
    });
    return ok({...read.data,session:{...session,requests}});
  }

  /**
   * `shown` is `whole` for a caller whose user must have had the whole of a request on screen to allow it. What is cut
   * off or hidden could be anything, and text in a repository can push the part that matters there.
   */
  async control(id: ReviewId, key: string | ThreadN, action: DisplayedControl, shown?: "whole") {
    if (typeof key === "number") {
      const thread = this.#ctx.store.thread(id, key)?.threadId;
      if (!thread) return fail("not_found", "This session does not belong to this review.");
      key = this.#sessions.key(id, thread);
    }
    if(action.action==="interrupt") return this.#sessions.control(id,key,action);
    const {expected,...control}=action;
    const latest=await this.session(id,key);
    if(!latest.ok) return latest;
    const request=latest.data.session?.requests.find(r=>r.id===action.request);
    if(!request?.answerable || request.expected!==expected ||
      (control.action==="answer")!==(request.kind==="question"))
      return fail("invalid_action","The run, request or affected work changed. Check the latest prompt in Work.");
    if (shown === "whole" && control.action === "approve_once" && request.partial)
      return fail("invalid_action", "Part of this request is hidden or cut short, so it can't be allowed from here. Look at it on the computer, or deny it.");
    return this.#sessions.control(id, key, control);
  }

  journal(id: ReviewId, before?: number) {
    if (!this.#ctx.store.review(id)) return this.#ctx.missing(id);
    const journal = this.#ctx.store.coordination;
    const rows = journal.journal({ review: id, newest: true, before, limit: 101 });
    const events = rows.slice(0, 100);
    return ok({
      events,
      ...(rows.length > events.length && { older: events.at(-1)!.seq }),
      // Effects are shared across requests and events. Only send them with the initial page.
      effects: before === undefined ? journal.effects({ review: id }) : [],
    });
  }

  async activity(id: ReviewId, n: ThreadN): Promise<Result<SessionActivity>> {
    // Look up the id on this review. A request cannot supply an arbitrary provider session.
    const row = this.#ctx.store.thread(id, n);
    if (!row?.threadId) return fail("not_found", "This review has no running or recorded session for that thread.");
    return this.session(id, this.#sessions.key(id, row.threadId));
  }

  async coordinate(id: ReviewId, action: CoordinationAction): Promise<Result<null>> {
    return this.#ctx.inTurn(id, async (): Promise<Result<null>> => {
      const found = this.#ctx.found(id);
      if (!found) return this.#ctx.missing(id);
      if (found.review.settledAt) return fail("invalid_action", SETTLED_REFUSAL);
      if (action.kind === "release_session") {
        const held = this.#ctx.store.coordination.sessions().find((s) => s.id === action.operation && s.review === id);
        if (!held) return fail("not_found", "This review has no such session holding the checkout.");
        if (action.confirmedStopped !== true || held.state !== "unknown")
          return fail("invalid_action", "Confirm the session stopped before freeing this checkout.");
        return this.#sessions.release(held.id);
      }
      if (this.#ctx.store.records.get(id, "settings", "ownership") === "peer" && !["cancel", "check"].includes(action.kind))
        return fail("invalid_action", "This review cannot dispatch changes on the author’s branch.");
      const result = await this.#rounds.coordinate(found.review, found.project, action);
      this.#ctx.changed(id);
      return result;
    });
  }
}
