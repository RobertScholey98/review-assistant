import { ShortTasks } from "./shortTasks";
import { Reader } from "./reader";
import { digest } from "../decisions/ranges";
import type { Policy,Send } from "../requests/queue";
import type { Receipt } from "../requests/types";
import { READER_INPUT_LIMIT, type Job } from "../requests/journal";
import { guidance, advicePrompt, type Advice, type AdviceResult } from "../reading";
import { randomBytes } from "node:crypto";
import type { ReviewSessions } from "../bridge/registry";
import { emptyFolder } from "../adaptation/runs";
import type { SourceCache } from "../learning/source";
import { pendingToken, PLAN_LIMIT, sendAloneRefusal } from "../coordination/delivery";
import { parseRouting, routingPrompt, type PlanningInput, type SendBatch } from "../coordination/orchestrator";
import { textAgent } from "../verification/drafts";
import type { Rounds } from "../rounds";
import type { ProjectRow } from "../store";
import {
  fail,
  reason,
  ok,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type ReviewView,
  type PlanningState,
  type ThreadId,
} from "../types";
import type { ReviewContext } from "./context";
import type { ReviewReadings } from "./readings";
import type { ReviewSettings } from "./settings";

type PlanData={batch:number;input:PlanningInput};

type Host = {
  readonly settings: Pick<ReviewSettings, "agent" | "current" | "orchestrator" | "providerModel" | "textAgent">;
  readonly source: Pick<SourceCache, "prepare">;
  readonly rounds: Pick<Rounds, "act" | "planningInput">;
  readonly sessions: Pick<ReviewSessions, "poll" | "result" | "start" | "recordedRun">;
};

/** Plans batches of change requests and owns the temporary folder for advice. */
export class ChangePlanning {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;
  readonly #reader:Reader;
  readonly #short:ShortTasks;
  readonly #draining=new Set<ReviewId>();
  #feedbackFolder?: ReturnType<typeof emptyFolder>;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
    this.#short=new ShortTasks(ctx,host.settings);
    this.#reader=new Reader(ctx,host.sessions,{
      current:job=>job.task.role==="planner"?this.#matches(job):this.#short.current(job),
      errors:(job,text)=>{
        if(job.task.role!=="planner") return this.#short.errors(job,text);
        const {input}=job.task.data as PlanData;
        const errors:string[]=[];
        if(parseRouting(text,input,job.review,errors)) return [];
        return [...errors,"The plan did not account for the exact requests. Check groups, conflicts, prerequisite order and one allowed writer per group.",
          "groups must contain each outgoing id exactly once: "+input.requests.map(r=>r.id).join(", ")];
      },
      finish:job=>job.task.role==="planner"?this.#finish(job):this.#short.finish(job),
    });
  }

  planningState(id:ReviewId):PlanningState|null {
    const first=this.#ctx.store.sends.first(id);
    if(first) return {state:"planning",agent:first.policy.agent,batch:first.action};
    const last=this.#ctx.store.records.get(id,"orchestration","batch");
    return last?.state==="planning" ? {...last,state:"failed",problem:"Check the pending requests before sending again."} : last;
  }

  #scope(review:ReviewSummary) {
    const settings=this.#host.settings.current().settings;
    return digest([review.projectId,review.base,review.tip,settings.allowedWriters,settings.modelGuidance,
      guidance(settings,review.projectId),this.#ctx.store.records.get(review.id,"settings","authorityEpoch")]);
  }

  async prepare(review:ReviewSummary,project:ProjectRow):Promise<Result<Policy>> {
    if(this.#ctx.recovery.pauseRequests) return fail("invalid_action","Request delivery is paused. Keep this change pending.");
    const live=await this.#reads.liveOf(review,project,true);
    if(this.#ctx.closed) return fail("unavailable","revdoc is closing.");
    if(live.git.kind!=="ok") return fail("git_unavailable",live.git.reason);
    if(!live.tipCheckout) return fail("invalid_action","Check out the reviewed branch before sending changes.");
    const writer=this.#host.settings.agent(review.id);
    if(!writer.ok) return writer;
    const agent=this.#host.settings.orchestrator(review.id);
    if(!agent.ok) return agent;
    return ok({agent:agent.data,writer:writer.data,scope:this.#scope(review),checkout:live.tipCheckout,branch:review.tip});
  }

  sizeProblem(review: ReviewSummary, entries: Receipt["entries"], plan?: string) {
    const input = this.#host.rounds.planningInput(review.id, undefined, { entries });
    if (routingPrompt(review.title, input, plan).length > READER_INPUT_LIMIT)
      return "This batch is too large to plan. Send fewer requests together or wait for earlier work to finish.";
  }

  async planBatch(review:ReviewSummary,project:ProjectRow,action:SendBatch):Promise<Result<null>> {
    const {id}=review, {store}=this.#ctx;
    const operation=action.operation;
    if(!operation || !action.batchToken) return fail("invalid_action","The pending requests changed or their selection is missing. Refresh the pending list before sending.");
    const repeat=store.parts.replay<Receipt>(id,operation,action);
    if(repeat===false) return fail("invalid_action","This submission ID was already used for a different action.");
    if(repeat) return ok(null);
    if((action.plan?.trim().length??0)>PLAN_LIMIT) return fail("invalid_action","Shorten the plan before sending.");
    const policy=await this.prepare(review,project);
    if(!policy.ok) return policy;
    const live=await this.#reads.liveOf(review,project,true);
    const chains=store.reviewChains(id);
    const token=pendingToken(id,live,chains,store);
    if(action.batchToken!==undefined && action.batchToken!==token)
      return fail("invalid_action","The pending requests changed. Review the batch before sending.");
    const refusal=action.only && sendAloneRefusal(chains,action.only);
    if(refusal) return fail("invalid_action",refusal);
    const entries=chains.flatMap(c=>c.facts.entries.flatMap(e=>e.kind==="request" && e.round===null &&
      (!action.only || (action.only.chain===c.n && action.only.seq===e.seq)) &&
      !store.parts.selected(id,{chain:c.n,seq:e.seq}) ? [{chain:c.n,seq:e.seq}] : []));
    if(!entries.length) return fail("invalid_action",store.sends.first(id)?"The review orchestrator is already planning these requests.":"There are no pending requests to plan.");
    const problem = this.sizeProblem(review, entries, action.plan);
    if (problem) return fail("invalid_action", problem);
    const at=this.#ctx.at();
    store.transaction(()=>{
      store.sends.accept(id,operation,entries,policy.data,{...action,operation,batchToken:token},at);
      store.parts.remember(id,{operation,entries},action,at);
    });
    this.wake(id);
    return ok(null);
  }

  wake(id:ReviewId) {
    this.#ctx.changed(id);
    this.#ctx.track(this.#drain(id).catch(e=>this.#ctx.log(reason(e))));
  }

  #current(review:ReviewSummary,send:Send) {
    const writer=this.#host.settings.agent(review.id),agent=this.#host.settings.orchestrator(review.id);
    return !review.settledAt && this.#ctx.store.records.get(review.id,"settings","ownership")!=="peer" &&
      writer.ok && agent.ok && digest([writer.data,agent.data])===digest([send.policy.writer,send.policy.agent]) &&
      this.#scope(review)===send.policy.scope && this.#ctx.store.sends.valid(send);
  }

  async #drain(id:ReviewId) {
    if(this.#ctx.recovery.pauseRequests || this.#draining.has(id)) return;
    this.#draining.add(id);
    const {store}=this.#ctx;
    try {
      while(!this.#ctx.closed) {
        const send=store.sends.first(id);
        const found=this.#ctx.found(id);
        if(!send || !found) break;
        if(!this.#current(found.review,send)) {
          this.#failed(send,"The selected requests or writer settings changed. Check pending requests before sending.");
          continue;
        }
        let job=send.job;
        if(!job) {
          const input=this.#host.rounds.planningInput(id,send.action.only,send);
          const message=routingPrompt(found.review.title,input,send.action.plan);
          const live=await this.#reads.liveOf(found.review,found.project,true);
          if(this.#ctx.closed) break;
          if(live.git.kind!=="ok" || live.tipCheckout!==send.policy.checkout || !store.sends.valid(send)) {
            this.#failed(send,"The checkout or the selected requests changed. Check pending work.");
            continue;
          }
          job=store.transaction(()=>{
            const key=store.readers.add(id,{role:"planner",version:2,data:{batch:send.id,input},
              title:"Plan change requests",message,comparison:digest(live.git),document:digest(store.records.get(id,"settings","documentVersion")),
              targets:digest(send.entries),exclusions:["private","other reviews","unselected pending","repository"]},send.policy.agent,this.#ctx.at());
            store.sends.attach(send.id,key);
            return key;
          });
        }
        await this.#reader.step(job);
        if(this.#ctx.closed || store.sends.first(id)?.id===send.id) break;
      }
    } finally { this.#draining.delete(id); }
  }

  #failed(send:Send,problem:string) {
    const {store}=this.#ctx;
    store.transaction(()=>{
      if(store.sends.finish(send.id,null,problem)) {
        store.records.set(send.review,"orchestration","batch",{state:"failed",agent:send.policy.agent,batch:send.action,problem:problem.slice(0,600)});
        const job=send.job && store.readers.get(send.job);
        if(job && !["failed","lost","stale","cancelled"].includes(job.state)) store.readers.set(job,"stale",this.#ctx.at(),problem);
      }
    });
    this.#ctx.changed(send.review);
  }

  #matches(job:Job) {
    const send=this.#ctx.store.sends.first(job.review);
    const review=this.#ctx.store.review(job.review);
    return !!review && !!send && send.job===job.id && this.#current(review,send);
  }

  async #finish(job:Job) {
    const {review:id}=job;
    await this.#ctx.inTurn(id,async()=>{
      if(this.#ctx.closed) return;
      const send=this.#ctx.store.sends.first(id);
      const found=this.#ctx.found(id);
      if(!found || !send || send.job!==job.id) return;
      if(job.state!=="answered" || !job.result || !this.#matches(job))
        return this.#failed(send,job.problem??"Planning stopped. Check pending requests.");
      const parsed=parseRouting(job.result,(job.task.data as PlanData).input,id);
      if(!parsed) return this.#failed(send,"The plan doesn't match the requested work.");
      const sent=await this.#host.rounds.act(found.review,found.project,send.action,{...parsed,send});
      if(!sent.ok) return this.#failed(send,sent.error.message);
      this.#ctx.store.records.set(id,"orchestration","batch",null);
      this.#ctx.changed(id);
    });
  }

  async advice(id: ReviewId, job: Advice | { key: string }, view: (id: ReviewId) => Promise<Result<ReviewView>>): Promise<Result<AdviceResult>> {
    const found = this.#ctx.found(id);
    if (!found) return this.#ctx.missing(id);
    if (found.review.settledAt) return fail("invalid_action", "This review is not active in the private runtime.");
    if ("key" in job) {
      const row = this.#ctx.store.records.get(id, "advice", job.key);
      if (!row) return fail("not_found", "No such suggestion in this review.");
      const answer = await this.#host.sessions.result(id, row.thread);
      if (answer?.kind === "failed") return fail("unavailable", answer.error);
      return ok({key:job.key, model:row.model, text:answer?.text.slice(0, 6000)});
    }
    const {review, project} = found;
    const live = await this.#reads.liveOf(review, project, true);
    if (live.git.kind !== "ok") return fail("git_unavailable", "Check the current comparison before asking.");
    let context: unknown;
    let wanted: string[] = [];
    let agent = this.#host.settings.textAgent(id);
    let title = "Suggest writing preferences";
    if (job.kind === "plan") {
      const v = await view(id);
      if (!v.ok) return v;
      if (v.data.ownership === "peer" || !v.data.rounds.open.length || job.batch !== v.data.batchToken)
        return fail("invalid_action", "The pending changes have moved. Check the batch again.");
      const requests = [...v.data.chains,...v.data.itemChains].flatMap(c => c.entries.flatMap(e => e.kind === "request" && e.round === null && !this.#ctx.store.parts.selected(id,{chain:c.n,seq:e.seq})
        ? [{chain:c.n, anchor:c.anchor, text:this.#ctx.store.parts.publicWords(id,c.n,e.seq,e.text)}] : []));
      if (JSON.stringify(requests).length > 48000) return fail("invalid_action", "Too much text for one plan. Send a smaller batch.");
      for (const r of v.data.rounds.open) if (r.item) wanted.push(...(this.#reads.itemContent(id,r.item.id)?.files ?? []));
      context = {review: review.title, requests, files:[...new Set(wanted)].slice(0,100)};
      title = "Plan requested changes";
      const configured = this.#host.settings.orchestrator(id);
      if (!configured.ok) return configured;
      agent = configured.data;
    } else if (job.kind === "feedback") {
      const item = this.#reads.itemContent(id, job.item);
      if (!item) return fail("not_found", "This item was removed.");
      context = {title:item.title, summary:item.summary, passage:job.text};
    } else {
      const current = this.#host.settings.agent(id);
      const provider = job.provider ?? (current.ok && current.data.provider === "codex" ? "claudeAgent" : "codex");
      agent = textAgent(this.#host.settings.providerModel(this.#host.settings.current().settings, provider, job.model, job.effort));
      title = "Independent second opinion";
      context = {question:job.text, file:job.file};
      if (job.file) wanted = [job.file];
    }
    let cwd: string;
    if (job.kind === "feedback") {
      // The small model only needs the selected words and their immediate context.
      const folder = await (this.#feedbackFolder ??= emptyFolder()).catch(() => null);
      if (!folder) return fail("unavailable", "Couldn’t prepare a private folder for the suggestion.");
      cwd = folder.path;
    } else {
      const snapshot = await this.#host.source.prepare({ repo: project.repoPath, base: live.git.mergeBase, tip: live.git.tipSha, wanted, earlier: [] });
      if (!snapshot.ok) return snapshot;
      cwd = snapshot.data.cwd;
    }
    if (this.#ctx.closed || this.#ctx.store.review(id)?.settledAt !== null) return fail("invalid_action","This review is no longer open.");
    const started = await this.#host.sessions.start(id, {
      agent, source: { role: "suggest" }, cwd, worktree: null, title,
      message:advicePrompt(job, context, job.kind === "plan" ? guidance(this.#host.settings.current().settings, project.id) : ""),
    });
    if (started.kind === "failed") return fail("unavailable", started.error);
    const key = randomBytes(16).toString("hex");
    this.#ctx.store.records.set(id, "advice", key, {thread:started.thread,model:agent.model});
    return ok({key,model:agent.model});
  }

  async poll(): Promise<void> {
    await Promise.all(this.#ctx.store.sends.pending().map(id=>this.#drain(id)));
    if(this.#ctx.closed) return;
    if(this.#ctx.recovery.pauseRequests) return;
    await this.#short.schedule();
    if(this.#ctx.closed) return;
    const readers=this.#ctx.store.readers;
    await Promise.all(readers.pending().filter(id=>readers.get(id)?.task.role!=="planner").map(id=>this.#reader.step(id)));
  }

  close() {
    return Promise.all([this.#reader.close(),this.#feedbackFolder?.then(folder => folder.remove()).catch(() => {})]);
  }
}
