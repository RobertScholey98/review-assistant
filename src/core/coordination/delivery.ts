/**
 * The coordinator's half that talks to agents. It turns a round's requests into assignments, sends each checkout one at
 * a time, and reads each writer until its run ends. Every step is stored by `Coordinator` before the next is taken, so
 * an app that closes at any point finds out on its return what it knows and what it doesn't. Nothing is sent twice
 * without the user's Retry.
 */
import type { AgentRuntime } from "../agentRuntime";
import { runEnded } from "../bridge/session";
import { digest } from "../decisions/ranges";
import type { TipReading } from "../tip";
import { noTipCheckout, QUIET_POLLS, runState, threadTitle } from "../machines";
import type { ChainRow, ProjectRow, Store } from "../store";
import {
  fail,
  ok,
  reason,
  type ChainN,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type RoundN,
  type RoundStatus,
  type SendResult,
  type StartResult,
  type StatusResult,
  type T3Reading,
  type ThreadId,
  type ThreadN,
  type ThreadStatus,
} from "../types";
import { readingOf, type Since } from "../watch";
import { branchHead, checkoutOf, commitsBetween, headWhen, readCheckout, versionsAt, type CheckoutState, type Commit } from "./checkout";
import type { Coordinator, Ending } from "./coordinator";
import { sharedWords, ref, type Address } from "../requests/types";
import { planningInput, routingCurrent, type Routing, type SendBatch } from "./orchestrator";
import { WRITER_MESSAGE_LIMIT, writerPrompt } from "./prompt";
import { recoveryOf } from "./recovery";
import { accountedFor, neverSent, requestKey, type Assignment, type AssignmentAction, type CoordinationView, type WriterReading, type Intervening, type PlannedRequest, type RequestBasis, type Versions } from "./types";

/** A Send button applies only to the exact changes and checkout that were displayed. */
export function pendingToken(id: ReviewId, tip: TipReading, chains: readonly ChainRow[], store?:Store): string {
  const pending = chains.flatMap(c => c.facts.entries.flatMap(e =>
    e.kind === "request" && e.round === null && !store?.parts.selected(id,{chain:c.n,seq:e.seq}) ?
      [[c.n, e.seq, e.text,store?.sends.version(id,{chain:c.n,seq:e.seq}).version]] : []));
  return digest([id, tip.git, tip.tipCheckout, pending]);
}

/** The longest plan a batch takes. It goes into every writer's message, so it stays short enough to read. */
export const PLAN_LIMIT = 8000;

const CHANGED = "The pending requests changed. Review the batch before sending.";
export const SEND_ALONE = {
  gone: "The pending requests changed: that request is no longer waiting to be sent. Review the batch before sending.",
  sameChain: "The pending requests changed: another request waits on the same conversation. Send them together so none is skipped.",
  notAnswered: "Send now sends one request alone only when it is the only one waiting, or when it follows up a conversation the author already answered. Send the batch instead.",
} as const;

/**
 * Why `only` can't be sent by itself, or null when it can. It can when it is the one request waiting in the review, as
 * before. While others wait, it can only when it follows up a conversation that was sent and that the author answered
 * since, and it is the only request waiting on that conversation. A new conversation, or a second word waiting on the
 * same one, goes with the batch.
 */
export function sendAloneRefusal(chains: readonly ChainRow[], only: { readonly chain: ChainN; readonly seq: number }): string | null {
  const waiting = (c: ChainRow) => c.facts.entries.filter((e) => e.kind === "request" && e.round === null);
  const chain = chains.find((c) => c.n === only.chain);
  const mine = chain === undefined ? [] : waiting(chain);
  if (chain === undefined || !mine.some((e) => e.seq === only.seq)) return SEND_ALONE.gone;
  if (chains.reduce((n, c) => n + waiting(c).length, 0) === 1) return null;
  if (mine.length > 1) return SEND_ALONE.sameChain;
  const { entries } = chain.facts;
  const sent = entries.findLast((e) => e.kind === "request" && e.round !== null && e.seq < only.seq);
  const answered = sent !== undefined && entries.some((e) => e.kind === "reply" && e.by.kind === "author" && e.seq > sent.seq && e.seq < only.seq);
  return answered ? null : SEND_ALONE.notAnswered;
}

export type DeliveryHost = {
  readonly at: () => string;
  readonly pauseRequests?:boolean;
  readonly managed: import("../bridge/registry").WriterSessions;
  readonly store: Store;
  readonly bridge: Pick<AgentRuntime, "status" | "answer">;
  readonly coordination: Coordinator;
  readonly closed: () => boolean;
  readonly log: (line: string) => void;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  readonly changed: (review: ReviewId) => void;
  readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading>;
  /** The round's own first lines, which the skill triggers on. */
  readonly opening: (review: ReviewId, round: RoundN, chains: number) => string;
  /** Writes the row of a session T3 started, and makes it the review's author. Null when the review is gone. */
  readonly started: (review: ReviewId, round: RoundN, title: string, thread: ThreadId) => ThreadN | null;
  /** The round reached a session the review already has, which is its author now. */
  readonly reached: (review: ReviewId, round: RoundN, thread: ThreadN) => void;
  /** Writes a reply the app made up from a commit, inside the caller's transaction, and gives its entry. `thread` is null when the app never learned which session wrote. */
};

/** How often a checkout that moves while a message is being written is read again before its assignment is held. */
const DISPATCH_TRIES = 3;
/** How many readings an unknown writer gets at every poll, and how seldom it is read after them. */
const UNKNOWN_POLLS = 20;
const UNKNOWN_EVERY = 10;

/** `silent` counts the readings in a row T3 gave no answer to. */
type Memory = { reading: T3Reading | null; since: Since; polls: number; silent: number; ended: string | null };

/** T3's words for a session with nothing left to run. Any other, `waiting` above all, may still write. */
const ENDED: ReadonlySet<string> = new Set(["idle", "completed", "failed", "error", "interrupted", "stopped", "cancelled", "rolled_back"]);
const atRest = (status: ThreadStatus): boolean => runState(status) === "idle" && status.pending === 0 && ENDED.has(status.status);

const pick = (versions: Versions, files: readonly string[]): Versions => Object.fromEntries(files.map((file) => [file, versions[file] ?? null]));
const differs = (files: readonly string[], a: Versions, b: Versions): string[] => files.filter((file) => (a[file] ?? null) !== (b[file] ?? null));

/** A whole-review request covers both sides of renames. A file occupying a parent path blocks a write too. */
function requestScope(requests: readonly PlannedRequest[], tip: TipReading): Set<string> {
  const paths = new Set(requests.flatMap(r => r.files ?? []));
  if (requests.some(r => !r.files?.length)) {
    for (const file of tip.files) {
      paths.add(file.path);
      if (file.from) paths.add(file.from);
    }
  }
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    if (slash > 0) paths.add(path.slice(0, slash));
  }
  return paths;
}

/** The final scan records unrelated local work. Only the watched paths can invalidate the request. */
const sameState = (a: CheckoutState, b: CheckoutState, watch: ReadonlySet<string>): boolean =>
  a.head === b.head && a.branch === b.branch && a.unfinished === b.unfinished &&
  JSON.stringify(a.staged) === JSON.stringify(b.staged) && [...watch].every(path => a.dirty[path] === b.dirty[path]);

export class Delivery {
  readonly #host: DeliveryHost;
  readonly #store: Store;
  readonly #book: Coordinator;
  /** One step at a time in each checkout: a dispatch, the end of a run, or the user's action on either. */
  readonly #lanes = new Map<string, Promise<unknown>>();
  readonly #memory = new Map<string, Memory>();
  /** The assignments being read now. One slow answer holds up its own writer and no other. */
  readonly #reading = new Set<number>();

  constructor(host: DeliveryHost) {
    this.#host = host;
    this.#store = host.store;
    this.#book = host.coordination;
  }

  reopen(): void {
    this.#book.recover();
    this.#host.track(this.#book.recoverOperations().catch((e: unknown) => this.#host.log(`couldn't check an interrupted write: ${reason(e)}`)));
  }

  planned(review: ReviewId, round: RoundN): boolean {
    return this.#book.assignments(review, round).length > 0;
  }

  // ---- taking requests ----

  #requests(review: ReviewId, round: RoundN | null, chains: readonly ChainRow[]): (PlannedRequest & { readonly requestedAt: string })[] {
    return chains.flatMap(chain=>{
      const parts=this.#store.parts.forChain(review,chain.n);
      return chain.facts.entries.flatMap(entry=>{
        if(entry.kind!=="request" || entry.round!==round) return [];
        const current=parts.filter(p=>p.seq===entry.seq && p.state!=="superseded");
        const active=current.filter(p=>p.state==="open");
        const targets=[...new Set(active.flatMap(p=>p.targets.map(t=>t.item)))];
        const moved=active.length>0 && (targets.length!==1 || chain.anchor.kind==="review" || chain.anchor.item!==targets[0]);
        const anchor=!moved?chain.anchor:targets.length===1?{kind:"item" as const,item:targets[0]!}:{kind:"review" as const};
        const paths=targets.flatMap(item=>{
          const row=this.#store.item(review,item);
          return row?this.#store.content(review,item,row.revision)?.files??[]:[];
        });
        const files=moved?(paths.length?[...new Set(paths)]:null):this.#filesOf(chain);
        const text=sharedWords(entry.text,current);
        return [{review,chain:chain.n,seq:entry.seq,anchor,files,text,requestedAt:entry.at}];
      });
    });
  }

  planningInput(id: ReviewId, only: SendBatch["only"], send?: { entries: Address[] }) {
    const pending = this.#requests(id, null, this.#store.reviewChains(id));
    const selected=send && new Set(send.entries.map(ref));
    const outgoing = selected ? pending.filter(r=>selected.has(ref(r))) : only ? pending.filter(r => r.chain === only.chain && r.seq === only.seq) : pending;
    return planningInput(id, outgoing, this.#book.openForPlanning(id), this.#host.managed.writerSettings());
  }

  /** The files a chain is about: the one selected in, or its item's. Null when nothing says, as for the whole review. */
  #filesOf({ review, anchor, goneAt }: ChainRow): readonly string[] | null {
    if (anchor.kind === "diff") return [anchor.diff.file];
    if (anchor.kind === "review" || goneAt !== null) return null;
    const row = this.#store.item(review, anchor.item);
    return row === null ? null : (this.#store.content(review, anchor.item, row.revision)?.files ?? null);
  }

  /** Stores the commit each request in the open round was written against, for the ones that have none yet. */
  async noteRequests(review: ReviewSummary, project: ProjectRow): Promise<void> {
    const open = this.#requests(review.id, null, this.#store.reviewChains(review.id)).filter((r) => this.#book.basis(r) === null);
    if (open.length === 0) return;
    const { git } = await this.#host.tip(review, project);
    if (git.kind !== "ok") return;
    const versions = await versionsAt(project.repoPath, git.tipSha, open.flatMap((r) => r.files ?? []));
    if (this.#host.closed()) return;
    for (const request of open) this.#book.noteRequest(request, { head: git.tipSha, versions: pick(versions, request.files ?? []), exact: true });
  }

  /**
   * Takes a round's requests into the queue. `take` writes the round, or names one whose requests were never queued, and
   * with `only` takes that request alone, once `sendAloneRefusal` lets it go alone. `batchToken` is what the user saw,
   * and `plan` the user's reviewed plan for this batch, which each of its writers is given as guidance and no later one.
   */
  async enrol(
    review: ReviewSummary,
    project: ProjectRow,
    from: RoundN | null,
    take: () => RoundN,
    only?: { readonly chain: ChainN; readonly seq: number },
    batchToken?: string,
    plan?: string,
    routing?: Routing,
  ): Promise<Result<null>> {
    const { id } = review;
    const guidance = plan?.trim() || null;
    if (guidance !== null && guidance.length > PLAN_LIMIT) return fail("invalid_action", `The plan is longer than ${PLAN_LIMIT} characters. Shorten it, then send again.`);
    const tip = await this.#host.tip(review, project);
    if (tip.git.kind !== "ok") return fail("git_unavailable", tip.git.reason);
    if (tip.tipCheckout === null) return fail("invalid_action", `${noTipCheckout(review.tip)} Check it out, then send the round again.`);
    const send=routing?.send;
    if(send && (tip.tipCheckout!==send.policy.checkout || send.policy.branch!==review.tip)) return fail("invalid_action",CHANGED);
    const head = tip.git.tipSha;
    let checkout: string;
    let versions: Versions;
    const bases = new Map<string, RequestBasis>();
    const key = (r: PlannedRequest): string => `${r.chain}#${r.seq}`;
    try {
      checkout = await checkoutOf(tip.tipCheckout);
      const requests = this.#requests(id, from, this.#store.reviewChains(id)).filter((r) => send ? send.entries.some(e=>ref(e)===ref(r)) : only === undefined || (r.chain === only.chain && r.seq === only.seq));
      versions = await versionsAt(checkout, head, requests.flatMap((r) => r.files ?? []));
      for (const r of requests) {
        if (this.#book.basis(r) !== null) continue;
        const then = (await headWhen(checkout, review.tip, r.requestedAt)) ?? head;
        bases.set(key(r), { head: then, versions: await versionsAt(checkout, then, r.files ?? []).catch(() => pick(versions, r.files ?? [])), exact: false });
      }
    } catch (e) {
      return fail("git_unavailable", `Git can't read the checkout: ${reason(e)}`);
    }
    if (this.#host.closed()) return fail("unavailable", "revdoc is closing.");
    const refused = this.#store.transaction((): string | null => {
      const chains = this.#store.reviewChains(id);
      if (send && !this.#store.sends.valid(send)) return CHANGED;
      if (!send && batchToken && batchToken !== pendingToken(id, tip, chains,this.#store)) return CHANGED;
      // Git reads above can yield to another window. Compare the actual request identities where
      // we assign the round, including any extra request subsequently made on the same chain.
      const alone = send || only === undefined ? null : sendAloneRefusal(chains, only);
      if (alone !== null) return alone;
      if (routing && !routingCurrent(id, routing, this.planningInput(id, only, send)))
        return "The requests, open work or writer settings changed during planning. Check the batch and send again.";
      if(send) for(const entry of send.entries) {
        const fragments=routing?.fragments?.get(ref(entry));
        if(!fragments) continue;
        const part=this.#store.parts.get(id,ref(entry)+".1");
        if(part && part.state==="open" && part.version===1 && part.origin==="message")
          this.#store.parts.replace(id,[part],fragments,this.#host.at(),"planner");
      }
      const round = take();
      const requests = this.#requests(id, round, this.#store.reviewChains(id)).map((r) => ({
        ...r,
        // One written while git answered was written against the commit it answered with.
        basis: this.#book.basis(r) ?? bases.get(key(r)) ?? { head, versions: pick(versions, r.files ?? []), exact: false },
      }));
      // Send now never carries another request along. The transaction undoes the round if `take` took more.
      if (only !== undefined && requests.some((r) => r.chain !== only.chain || r.seq !== only.seq)) throw new Error("Send now took more than the one request it was given.");
      this.#book.enrol({ review: id, round, checkout, branch: review.tip, head, versions, requests, routing, plan: guidance });
      if(send) {
        const job=send.job && this.#store.readers.get(send.job);
        if(requests.length!==send.entries.length || !job || job.state!=="answered" ||
          !this.#store.sends.finish(send.id,round,null) || !this.#store.readers.set(job,"applied",this.#host.at(),null,job.result))
          throw Error("The send changed before it could be assigned.");
      }
      return null;
    });
    if (refused !== null) return fail("invalid_action", refused);
    this.#pump(checkout);
    this.#host.changed(id);
    return ok(null);
  }

  // ---- sending ----

  #inLane<T>(checkout: string, step: () => Promise<T>): Promise<T> {
    const next = (this.#lanes.get(checkout) ?? Promise.resolve()).then(step);
    const over = next.then(() => undefined, () => undefined);
    this.#lanes.set(checkout, over);
    void over.then(() => {
      if (this.#lanes.get(checkout) === over) this.#lanes.delete(checkout);
    });
    return next;
  }

  /** Sends the checkout's next assignment once nothing holds it, and the one after when that one is held or refused. */
  #pump(checkout: string): void {
    if(this.#host.pauseRequests) return;
    const sending = this.#inLane(checkout, async () => {
      for (;;) {
        if (this.#host.closed()) return;
        const next = this.#book.take(checkout);
        if (next === null) return;
        this.#host.changed(next.review);
        try {
          await this.#dispatch(next);
        } catch (e) {
          if (this.#host.closed()) return;
          // Before the message was stored as on its way, nothing left the app. After, a writer may have it.
          if (this.#book.assignment(next.id)?.state === "preparing") this.#book.hold(next.id, "checkout", `The checkout couldn't be read: ${reason(e)}`);
          else this.#book.uncertain(next.id, `revdoc couldn't finish sending this (${reason(e)}). A writer may have it.`);
        }
        this.#host.changed(next.review);
      }
    });
    this.#host.track(sending.catch((e: unknown) => this.#host.log(`the queue of ${checkout} stopped: ${reason(e)}`)));
  }

  async #dispatch(a: Assignment): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      const review = this.#store.review(a.review);
      const project = review === null ? null : this.#store.project(review.projectId);
      if (review === null || project === null) return void this.#book.cancelTaken(a.id);
      if (review.settledAt !== null) return this.#book.hold(a.id, "settled", "The review was settled before this was sent.");
      const tip = await this.#host.tip(review, project);
      if (this.#host.closed()) return;
      if (tip.git.kind !== "ok") return this.#book.hold(a.id, "checkout", tip.git.reason);
      if (review.tip !== a.branch || tip.tipCheckout === null || (await checkoutOf(tip.tipCheckout)) !== a.checkout) {
        return this.#book.hold(a.id, "checkout", `${a.checkout} no longer has ${review.tip} out. Check it out there, or retry to use the checkout that has it.`);
      }
      // A tagged commit is evidence, never permission to repeat the work.
      const done = a.sentHead === null ? [] : await commitsBetween(a.checkout, a.sentHead, tip.git.tipSha);
      if (this.#host.closed()) return;
      const requests = this.#reconcile(a, done);
      if (requests.length===0 && this.#book.requestsIn(a.id).some(r=>r.outcome==="committed"))
        return this.#book.missingReport(a.id);
      if (requests.length === 0) return this.#book.close(a.id);

      const files = [...new Set(requests.flatMap(r => r.files ?? []))];
      const scope = requestScope(requests, tip);
      const watch = new Set([...scope, ...this.#book.unfinishedPaths(a.checkout)]);
      const state = await readCheckout(a.checkout, { watch });
      if (this.#host.closed()) return;
      if (state.unfinished !== null) return this.#book.hold(a.id, "checkout", `Git is in the middle of ${state.unfinished} in ${a.checkout}. Finish or abort it first.`);
      if (state.branch !== a.branch || state.head !== tip.git.tipSha) return this.#book.hold(a.id, "checkout", "The branch changed while preparing the request. Check the checkout and retry.");
      if (state.staged.length) return this.#book.hold(a.id, "checkout", "The checkout has staged changes. Commit or unstage them before retrying so the writer cannot include them in its commit.");
      const blocking = this.#book.blocking(a.id, state.dirty, scope);
      if (blocking.length > 0) {
        const names = blocking.slice(0, 8).map((f) => (f.reason === null ? f.path : `${f.path} (${f.reason})`)).join(", ");
        const touched = blocking.some((f) => f.touches);
        const message = touched ? "These uncommitted edits are in files the request covers. Commit them or put them away" : "Another writer left unfinished changes. Finish that work or keep the edits before continuing";
        return this.#book.hold(a.id, "edits", `${message}: ${names}${blocking.length > 8 ? ` and ${blocking.length - 8} more` : ""}.`, { files: blocking });
      }
      const versions = await versionsAt(a.checkout, state.head, files);
      const sinceRequest = [...new Set(requests.flatMap((r) => (r.basis === null ? [] : differs(r.files ?? [], r.basis.versions, versions))))];
      const { intervening, untraced } = await this.#intervening(a, requests, state.head);
      const prior = a.fresh ? null : this.#book.lastThread(a.review, a.checkout, new Set(requests.map((r) => r.chain)));
      const session = prior === null ? null : await this.#usable(a.review, prior);
      const last = await readCheckout(a.checkout, { watch });
      if (this.#host.closed()) return;
      if (!sameState(state, last, watch)) {
        if (tries + 1 < DISPATCH_TRIES) continue;
        return this.#book.hold(a.id, "checkout", `${a.checkout} kept changing while the request was being prepared. Retry once it is still.`);
      }
      // The user may have settled a conflict, or approved a chain, while git and T3 answered. Only what is still to do is sent.
      const due = this.#reconcile(a, done);
      if (due.map(requestKey).join() !== requests.map(requestKey).join()) continue;
      const policy=this.#store.sends.policy(a.review,a.round);
      const denied=this.#host.managed.dispatchReason?.(a.review,a,policy?.writer);
      if(denied || this.#store.records.get(a.review,"settings","ownership")==="peer")
        return this.#book.hold(a.id,"checkout",denied??"Only the author can send changes.");
      if(this.#book.waitsFor(a.id).length || this.#book.ledger.scopeChange(a.id))
        return this.#book.hold(a.id,"checkout","The requested work or a prerequisite changed. Check the updated scope in Activity before continuing.");
      const accounted = this.#book.accounted(a.id, last.dirty);
      const own = new Set(accounted.filter(f => f.own).map(f => f.path));
      const prompt = [
        this.#host.opening(a.review, a.round, new Set(requests.map((r) => r.chain)).size),
        "",
        writerPrompt({
          parts:this.#book.ledger.outstanding(a.id),assignment: a, attempt: this.#book.attempts(a.id).length + 1, head: state.head, requests, sinceRequest, intervening, untraced,
          recentFixes: this.#book.recentFixes(a.review, a.id),
          accounted, related: this.#book.related(a.id),
        }),
      ].join("\n");
      if (prompt.length > WRITER_MESSAGE_LIMIT) {
        return this.#book.hold(a.id, "checkout", "The writer message is too long to send. Nothing was sent. Reduce the batch or shorten the instructions before trying again.");
      }
      // The user may have settled the review while git and T3 answered. Nothing waits from here to the send.
      if (this.#store.review(a.review)?.settledAt !== null) return this.#book.hold(a.id, "settled", "The review was settled before this was sent.");
      this.#book.dispatching(a.id, {
        thread: session?.thread ?? null, threadId: session?.threadId ?? null, head: state.head, versions, sinceRequest, sinceAssignment: differs(files, a.versions, versions), prompt,
        protectedWork: {
          untracked: last.protectedPaths,
          edits: Object.fromEntries(Object.entries(last.dirty).filter(([path]) => !own.has(path))),
        },
        // A session about to start has had no run.
        knownRun: session === null ? null : session.run,
      });
      return this.#send(a, review, session, prompt, tip.tipCheckout);
    }
  }

  #approved(review: ReviewId): Set<ChainN> {
    return new Set(this.#store.reviewChains(review).flatMap((chain) => (chain.facts.approvedAt === null ? [] : [chain.n])));
  }

  #reconcile(a:Assignment,commits:readonly Commit[]) {
    return this.#store.transaction(()=>this.#book.reconcile(a.id,commits,this.#approved(a.review)));
  }

  /** The commits on an assignment's branch since it was first sent. Any folder of the repo can say. */
  async #history(folder: string, a: Assignment): Promise<Commit[]> {
    const head = a.sentHead === null ? null : await branchHead(folder, a.branch);
    return a.sentHead === null || head === null ? [] : commitsBetween(folder, a.sentHead, head);
  }

  /** The commits since each request that touch its files, with who made them and why. A request about the whole review hears of them all. */
  async #intervening(a: Assignment, requests: readonly (PlannedRequest & { readonly basis: RequestBasis | null })[], head: string): Promise<{ readonly intervening: Intervening[]; readonly untraced: boolean }> {
    const found = new Map<string, Commit>();
    const all = requests.some((r) => r.files === null);
    const scope = new Set(requests.flatMap((r) => r.files ?? []));
    let untraced = false;
    for (const from of new Set(requests.flatMap((r) => (r.basis === null ? [] : [r.basis.head])))) {
      // Git no longer has the commit once a rewrite of the branch was cleaned up.
      for (const commit of await commitsBetween(a.checkout, from, head).catch(() => ((untraced = true), []))) found.set(commit.sha, commit);
    }
    const order = [...found.values()].filter((commit) => all || commit.files.some((file) => scope.has(file.path)));
    return {
      untraced,
      intervening: order.map((commit) => ({ sha: commit.sha, subject: commit.subject, files: commit.files.map((f) => f.path).filter((path) => all || scope.has(path)), ...this.#book.explain(a.review, a.checkout, commit) })),
    };
  }

  /** A session a follow-up can go back to, with its newest run, or null for one the user closed or T3 can't show. */
  async #usable(review: ReviewId, prior: { readonly thread: ThreadN; readonly threadId: ThreadId }): Promise<{ readonly thread: ThreadN; readonly threadId: ThreadId; readonly run: string | null } | null> {
    if (this.#store.thread(review, prior.thread)?.state !== "started") return null;
    const read = await this.#status(prior.threadId);
    return read.kind === "ok" ? { ...prior, run: read.status.latestRunId } : null;
  }

  #status(thread: ThreadId): Promise<StatusResult> {
    return this.#host.bridge.status(thread).catch((e: unknown): StatusResult => ({ kind: "unreachable", error: reason(e) }));
  }

  async #send(a: Assignment, review: ReviewSummary, session: { readonly thread: ThreadN; readonly threadId: ThreadId; readonly run: string | null } | null, message: string, cwd: string): Promise<void> {
    if (session !== null) {
      const { thread, threadId, run } = session;
      const sent = await this.#host.managed.send(a.review, threadId, message, a).catch((e: unknown): SendResult => ({ kind: "failed", error: `The send broke off: ${reason(e)}` }));
      if (this.#host.closed()) return;
      let accepted = sent.kind === "sent" ? sent.run ?? null : null;
      if (sent.kind === "failed") {
        if (neverSent(sent.error)) return this.#book.undelivered(a.id, sent.error);
        // T3 may have taken it and lost the answer. A run it did not have before says so.
        const read = await this.#status(threadId);
        if (this.#host.closed()) return;
        if (read.kind !== "ok" || read.status.latestRunId === null || read.status.latestRunId === run)
          return this.#book.uncertain(a.id, `${sent.error}. T3 may still have the message.`);
        accepted = read.status.latestRunId;
      }
      if (sent.kind !== "gone") {
        this.#store.transaction(() => {
          this.#host.reached(a.review, a.round, thread);
          this.#book.delivered(a.id, thread, threadId, accepted);
        });
        return;
      }
    }
    const title = threadTitle({ kind: "review", purpose: "rounds" }, null, review.title);
    const started = await this.#host.managed.start(a.review, { cwd, title, message, worktree: null, source: { role: "fix" } }, a).catch((e: unknown): StartResult => ({ kind: "failed", error: `The start broke off: ${reason(e)}` }));
    if (this.#host.closed()) return;
    if (started.kind === "failed") {
      if (neverSent(started.error)) this.#book.undelivered(a.id, started.error);
      else this.#book.uncertain(a.id, `${started.error}. A session may have started that the app doesn't know of.`);
      return;
    }
    this.#store.transaction(() => this.#book.delivered(a.id, this.#host.started(a.review, a.round, title, started.thread), started.thread, started.run ?? null));
    // A send to a session T3 no longer had started this one, which has had no run before.
    this.#memory.set(this.#key(a.id), { reading: null, since: { known: null, ran: false }, polls: 0, silent: 0, ended: null });
  }

  // ---- reading writers ----

  #key(assignment: number): string {
    return `${assignment}:${this.#book.attempts(assignment).at(-1)?.n ?? 0}`;
  }

  #memoryOf(assignment: number): Memory {
    const key = this.#key(assignment);
    const attempt = this.#book.attempts(assignment).at(-1);
    const memory = this.#memory.get(key) ?? { reading: null, since: { known: attempt?.knownRun, ran: attempt?.ran ?? false }, polls: 0, silent: 0, ended: null };
    this.#memory.set(key, memory);
    return memory;
  }

  /** Reads each writer that holds a checkout, whatever became of its review, and sends what waits for a free one. */
  async poll(): Promise<void> {
    const outstanding = this.#book.outstanding();
    const live = new Set(outstanding.map((a) => this.#key(a.id)));
    for (const key of this.#memory.keys()) if (!live.has(key)) this.#memory.delete(key);
    await Promise.all(
      outstanding.map(async (a) => {
        if (this.#reading.has(a.id)) return;
        const memory = this.#memoryOf(a.id);
        if (a.state === "unknown" && (memory.polls += 1) > UNKNOWN_POLLS && memory.polls % UNKNOWN_EVERY !== 0) return;
        this.#reading.add(a.id);
        try {
          await this.#inLane(a.checkout, () => this.#read(a.id));
        } catch (e) {
          this.#host.log(`a reading of assignment ${a.id} was lost: ${reason(e)}`);
        } finally {
          this.#reading.delete(a.id);
        }
      }),
    );
    if (this.#host.closed()) return;
    for (const checkout of this.#book.queuedCheckouts()) if (this.#book.lease(checkout) === null) this.#pump(checkout);
  }

  /** One reading of a writer, and what it means for its assignment. Only the end of its own run gives the checkout back. */
  async #read(id: number): Promise<void> {
    const a = this.#book.assignment(id);
    const thread = this.#book.attempts(id).at(-1)?.threadId ?? null;
    if (a === null || thread === null || (a.state !== "working" && a.state !== "unknown")) return;
    const memory = this.#memoryOf(id);
    const { reading, since } = readingOf(await this.#status(thread), memory.reading, true, memory.since);
    if (this.#host.closed()) return;
    const before = this.#writer(memory.reading);
    Object.assign(memory, { reading, since, silent: reading.kind === "unreachable" ? memory.silent + 1 : 0 });
    this.#book.saw(id, since.known, since.ran);
    let end: { readonly result: Ending["result"]; readonly stopped: boolean } | null = null;
    if (reading.kind === "gone") end = { result: "lost", stopped: false };
    else if (reading.kind === "unreachable") {
      if (memory.silent >= QUIET_POLLS) end = { result: "unreachable", stopped: false };
    } else if (!atRest(reading.status)) {
      if (since.ran) this.#book.seenWorking(id);
    } else if (await this.#ended(id, thread, reading)) end = { result: reading.status.status === "failed" ? "failed" : "stopped", stopped: true };
    else if (reading.idlePolls >= QUIET_POLLS) end = { result: this.#runOf(id, reading) === null ? "never ran" : "unconfirmed", stopped: false };
    if (this.#host.closed()) return;
    if (end === null) {
      memory.ended = null;
      if (before !== this.#writer(reading) || this.#book.assignment(id)?.state !== a.state) this.#host.changed(a.review);
      return;
    }
    if (a.state === "unknown" && memory.ended === end.result) return;
    memory.ended = end.result;
    await this.#finish(a, end.result, end.stopped);
  }

  /** The run that took the last attempt: the one T3 named, or else the first newer than those the session had before. */
  #runOf(id: number, { status }: Extract<T3Reading, { readonly kind: "ok" }>): string | null {
    const attempt = this.#book.attempts(id).at(-1);
    return attempt?.run ?? (attempt?.knownRun === status.latestRunId ? null : status.latestRunId);
  }

  /** An idle session can still be waiting on the last attempt's run receipt. */
  async #ended(id: number, thread: ThreadId, reading: Extract<T3Reading, { readonly kind: "ok" }>): Promise<boolean> {
    const run = this.#runOf(id, reading);
    if (run === null) return false;
    const { bridge } = this.#host;
    const said = await bridge.answer(thread, run).catch(() => null);
    return said?.ok === true && runEnded(said.data);
  }

  async #finish(a: Assignment, result: Ending["result"], stopped: boolean): Promise<void> {
    try {
      const protectedWork = this.#book.protectedWork(a.id);
      const state = await readCheckout(a.checkout, { protected: protectedWork.paths });
      const head = (await branchHead(a.checkout, a.branch)) ?? state.head;
      const commits = a.sentHead === null ? [] : await commitsBetween(a.checkout, a.sentHead, head);
      if (this.#host.closed()) return;
      this.#book.finish(a.id, { result, stopped, state, commits, protectedWork, approved: this.#approved(a.review) });
    } catch (e) {
      if (this.#host.closed()) return;
      // One that stopped before has given its checkout back, so it has no writer to be unsure of.
      if (a.state === "attention") this.#host.log(`assignment ${a.id} couldn't be checked again: ${reason(e)}`);
      else this.#book.uncertain(a.id, `${stopped ? "The writer's run ended" : "The writer's session was lost"}, and what it did couldn't be read: ${reason(e)}`);
    }
    this.#host.changed(a.review);
    if (this.#book.lease(a.checkout) === null) this.#pump(a.checkout);
  }

  /** A reply that came after its assignment stopped or went unknown may be all it was missing. */
  replied(id: number): void {
    const a = this.#book.assignment(id);
    if (a === null || (a.state !== "attention" && a.state !== "unknown")) return;
    this.#host.track(this.#inLane(a.checkout, () => this.#check(a.id)).then(() => undefined, (e: unknown) => this.#host.log(`assignment ${a.id} wasn't checked after a reply: ${reason(e)}`)));
  }

  /** Looks again at an assignment that needs the user, and gives it as it then stands. */
  async #check(id: number): Promise<Assignment | null> {
    const a = this.#book.assignment(id);
    if (a === null) return null;
    if (a.state === "attention") {
      // While another writer has the checkout, its edits can't be told from what this one left. The branch's commits can.
      if (this.#book.lease(a.checkout) === null) await this.#finish(a, (this.#book.attempts(id).at(-1)?.result ?? "stopped") as Ending["result"], true);
      else {
        try {
          const review = this.#store.review(a.review);
          const project = review && this.#store.project(review.projectId);
          const commits = await this.#history(project?.repoPath ?? a.checkout, a);
          if (!this.#host.closed()) this.#book.reconcile(id, commits, this.#approved(a.review), null);
        } catch (e) {
          this.#host.log(`the commits of assignment ${id} couldn't be read again: ${reason(e)}`);
        }
      }
    } else if (a.state === "unknown" || a.state === "working") {
      Object.assign(this.#memoryOf(id), { polls: 0, ended: null });
      // Refresh both the current run and any quiet-poll progress before reporting recovery options.
      await this.#read(id);
      await this.#read(id);
    }
    return this.#book.assignment(id);
  }

  // ---- what the user does ----

  async act(review: ReviewSummary, project: ProjectRow, action: AssignmentAction): Promise<Result<null>> {
    if (action.kind === "resolve_conflict" || action.kind === "account_for_edits") {
      const hold = this.#book.holdById(action.hold);
      if (hold === null || hold.review !== review.id) return fail("not_found", `review ${review.id} has no hold ${action.hold}`);
      const words = action.kind === "account_for_edits" ? action.note : action.resolution.kind === "both" ? action.resolution.guidance : "kept";
      if (words.trim() === "") return fail("usage", "Say how these fit together, in a few words.");
      if (action.kind === "resolve_conflict") {
        if (this.#book.resolveConflict(hold.id, action.resolution) === null) return fail("invalid_action", "That conflict is settled already, or the request isn't part of it.");
        // The other side of it may have waited in another review.
        for (const other of new Set(hold.detail.requests?.map((r) => r.review))) if (other !== review.id) this.#host.changed(other);
      } else {
        const refused = this.#book.accountForEdits(hold.id, action.note);
        if (refused === null) return fail("invalid_action", "That hold is settled already, or isn't about uncommitted edits.");
        if (refused.length > 0) return fail("invalid_action", `The request covers ${refused.join(", ")}, so a writer would mix its work with yours. Commit those edits or put them away, then retry.`);
      }
      return this.#after(hold.checkout, review.id);
    }
    const a = this.#book.assignment(action.assignment);
    if (a === null || a.review !== review.id) return fail("not_found", `review ${review.id} has no assignment ${action.assignment}`);
    switch (action.kind) {
      case "acknowledge":
        return this.#book.acknowledge(a.id, action.note, action.expected) ? this.#after(a.checkout, a.review) : fail("invalid_action", "Only the current assignment whose writer stopped can be closed as it is. Refresh Activity.");
      case "cancel":
        return this.#book.cancel(a.id, action.expected) ? this.#after(a.checkout, a.review) : fail("invalid_action", "This assignment changed, has a writer, may have one, or is over. Refresh Activity.");
      case "check":
        await this.#inLane(a.checkout, () => this.#check(a.id));
        return this.#after(a.checkout, a.review);
      case "retry":
      case "restart":
        return this.#retry(review, project, a, action.kind === "restart", action);
    }
  }

  #after(checkout: string, review: ReviewId): Result<null> {
    this.#host.changed(review);
    this.#pump(checkout);
    return ok(null);
  }

  async #retry(review: ReviewSummary, project: ProjectRow, { id, checkout }: Assignment, fresh: boolean, word: Omit<Extract<AssignmentAction,{kind:"retry"|"restart"}>,"kind"|"assignment">): Promise<Result<null>> {
    if (review.settledAt !== null) return fail("invalid_action", "This review is settled. Bring it back first.");
    const done = await this.#inLane(checkout, async (): Promise<Result<null>> => {
      if (word.attempt !== undefined && word.attempt !== this.#book.attempts(id).at(-1)?.n) return fail("invalid_action", "This assignment was sent again since you looked. Check it once more.");
      if (!this.#book.current(id, word.expected))
        return fail("invalid_action", "The assignment changed. Check the latest attempt in Activity.");
      let now = this.#book.assignment(id);
      if (now?.state === "unknown" || now?.state === "attention") now = await this.#check(id);
      if (now?.state === "unknown") {
        const reading = this.#memoryOf(id).reading;
        if (reading?.kind === "ok" && !atRest(reading.status)) return fail("invalid_action", `T3 shows this assignment's session still at work in ${checkout}. Stop it first.`);
        if (word.confirmedStopped !== true) return fail("invalid_action", `${now.problem ?? "Its writer may still be running."} Check that nothing is still writing in ${checkout}, then confirm it stopped.`);
        await this.#finish(now, "confirmed stopped", true);
        now = this.#book.assignment(id);
        if (now?.state === "unknown") return fail("git_unavailable", now.problem ?? "The checkout can't be read.");
      }
      if (now === null) return fail("not_found", `there is no assignment ${id}`);
      if (now.state === "attention") {
        const before = this.#book.requestsIn(id);
        if (before.some((r) => r.outcome === "committed")) {
          let commits: Commit[];
          try {
            commits = await this.#history(project.repoPath, now);
          } catch (e) {
            return fail("git_unavailable", `Git can't read the branch, so no recovery was recorded: ${reason(e)}`);
          }
          if (this.#host.closed()) return fail("unavailable", "revdoc is closing.");
          const remaining=this.#reconcile(now, commits);
          if(!remaining.length && this.#book.requestsIn(id).some(r=>r.outcome==="committed"))
            return ok(null);
          now = this.#book.assignment(id);
          if (now === null) return fail("not_found", `there is no assignment ${id}`);
        }
        if (now.state === "attention" && this.#book.requestsIn(id).every((r) => accountedFor(r.outcome))) {
          return before.every((r) => accountedFor(r.outcome)) ? fail("invalid_action", `${now.problem ?? ""} No request is left to send. Put this right and check again, or close the assignment as it is.`.trim()) : ok(null);
        }
      }
      if (now.state === "done" || now.state === "queued") return ok(null);
      if (now.state !== "held" && now.state !== "unsent" && now.state !== "attention") return fail("invalid_action", "Its writer is still at work, or it was cancelled.");
      if (this.#book.assignments(review.id).find((a) => a.id === id)?.hold?.kind === "conflict") return fail("invalid_action", "These requests conflict. Choose between them first.");
      const checked = this.#book.assignments(review.id, now.round).find(a => a.id === id)?.expected;
      const tip = await this.#host.tip(review, project);
      if (tip.git.kind !== "ok") return fail("git_unavailable", tip.git.reason);
      if (tip.tipCheckout === null) return fail("invalid_action", `${noTipCheckout(review.tip)} Check it out, then retry.`);
      const home = await checkoutOf(tip.tipCheckout);
      if (this.#host.closed()) return fail("unavailable", "revdoc is closing.");
      const destination = word.destination ?? now;
      if (destination.branch !== review.tip || destination.checkout !== home || this.#store.review(review.id)?.tip !== review.tip)
        return fail("invalid_action", "The destination changed. Check the branch and checkout in Activity before retrying.");
      if (this.#book.ledger.nothingToRepeat(id))
        return fail("invalid_action", "There is no outstanding part to send. Inspect the report and acknowledge the result.");
      if (!this.#store.transaction(() => {
        if (!checked || !this.#book.current(id, checked) || !this.#book.requeue(id, fresh, word.scopeToken)) return false;
        this.#book.rehome(id, home, review.tip);
        return true;
      })) return fail("invalid_action", "The scope or prerequisite changed. Review the assignment in Activity before continuing.");
      return ok(null);
    });
    if (done.ok) this.#after(this.#book.assignment(id)?.checkout ?? checkout, review.id);
    this.#host.changed(review.id);
    return done;
  }

  /** Retry on a round: every assignment of it that can go again without the user deciding anything does. */
  async retryRound(review: ReviewSummary, project: ProjectRow, round: RoundN): Promise<Result<null>> {
    let refused: Result<null> | null = null;
    let went = false;
    for (const a of this.#book.assignments(review.id, round)) {
      if (a.state !== "held" && a.state !== "unsent" && a.state !== "attention" && a.state !== "unknown") continue;
      const done = await this.#retry(review, project, a, false, { expected: a.expected! });
      if (done.ok) went = true;
      else refused ??= done;
    }
    return went ? ok(null) : (refused ?? fail("invalid_action", "Nothing in this round can be sent again now."));
  }

  // ---- what the window reads ----

  #writer(reading: T3Reading | null): WriterReading {
    if (reading === null) return "unread";
    if (reading.kind !== "ok") return reading.kind;
    return reading.status.pending > 0 ? "blocked" : runState(reading.status) === "idle" ? "idle" : "working";
  }

  view(review: ReviewId): CoordinationView {
    const status = this.#book.status(review);
    const paths = new Map<string, Set<string>>();
    if (status.assignments.some(a => a.requests.some(r => r.commits.length))) {
      for (const effect of this.#book.effects({ review })) {
        if (!effect.commit || effect.source.kind !== "assignment") continue;
        const files = paths.get(effect.commit) ?? new Set<string>();
        files.add(effect.path);
        paths.set(effect.commit, files);
      }
    }
    const active = status.assignments.filter((a) => a.state === "working" || a.state === "unknown");
    return {
      ...status,
      assignments: status.assignments.map(a => ({
        ...a,
        requests: a.requests.map(r => r.commits.length ? {
          ...r, commitFiles: Object.fromEntries(r.commits.map(sha => [sha, Array.from(paths.get(sha) ?? [])])),
        } : r),
      })),
      writers: Object.fromEntries(active.map((a) => [a.id, this.#writer(this.#memory.get(this.#key(a.id))?.reading ?? null)])),
      recovery: Object.fromEntries(status.assignments.filter((a) => a.state !== "done" && a.state !== "cancelled").map((a) => [a.id, recoveryOf(a)])),
    };
  }

  /** A changes round as `RoundStatus` has it, from its assignments. Null for a round that was never queued. */
  roundStatus(review: ReviewId, round: RoundN, approved: ReadonlySet<ChainN>, settled: boolean): RoundStatus | null {
    const all = this.#book.assignments(review, round);
    if (all.length === 0) return null;
    const open = all.filter((a) => a.state !== "done" && a.state !== "cancelled" && (a.state === "working" || a.state === "unknown" || a.requests.some((r) => !accountedFor(r.outcome) && !approved.has(r.chain))));
    if (open.length === 0) return { kind: "answered" };
    if (open.some((a) => a.state === "working")) return { kind: "working" };
    if (settled) return { kind: "stopped" };
    if (open.some((a) => a.state === "queued" || a.state === "preparing" || a.state === "dispatching")) return { kind: "sending" };
    const stuck = open.find((a) => a.state === "held" || a.state === "unsent" || a.state === "unknown");
    if (stuck !== undefined) return { kind: "unsent", error: stuck.problem ?? stuck.hold?.message ?? "This needs your decision before it is sent." };
    return open.some((a) => a.attempts.at(-1)?.result === "failed") ? { kind: "failed" } : { kind: "stopped" };
  }
}
