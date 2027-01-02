import { reportCommits,branchHead } from "../coordination/checkout";
import { validateReport } from "../requests/report";
import { sessionKey } from "../bridge/registry";
import type { Submission } from "../requests/ledger";
import { advanceDocument, currentBasis, publicationBasis, staleDraft } from "./basis";
import { authorTurn, publicationRefusal, permits, denied, type MutationGrant } from "./authority";
import { evidenceIssues } from "./evidence";
import type { Coverage } from "../coverage";
import type { Asks } from "../asks";
import type { Chains } from "../chains";
import type { ReplyOutcome } from "../coordination/types";
import { scopeChange,scopeOf as approvedScope } from "../decisions/scope";
import { digest } from "../decisions/ranges";
import type { ItemDecision, ReviewedRevision } from "../decisions/history";
import { commitsOf } from "../storage/pinRows";
import { WORDS_MAX } from "../conversation";
import { fingerprint } from "../git";
import { callRefusal, commitStamp, contextTurn, readingPath, type AgentCommand } from "../machines";
import type { Rounds } from "../rounds";
import type { ChainRow, ProjectRow, ThreadRow } from "../store";
import {
  fail,
  issue,
  ok,
  type AgentContext,
  type AgentThread,
  type ChainN,
  type CommitInput,
  type CommitResult,
  type ImportInput,
  type ImportResult,
  type Issue,
  type ItemId,
  type PathGroup,
  type PrDescription,
  type PullResult,
  type RemoveInput,
  type RemoveResult,
  type ReplyResult,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type ThreadId,
} from "../types";
import { prStanding } from "../voice";
import { emitWorkingCopy, guideIssues, itemChecks, MANIFEST_FILE, parseWorkingCopy, type ParsedCopy, type ParsedItem } from "../workingCopy";
import { type Live, type Loaded, syncOf, contentsOf, scopeOf, type ReviewReadings } from "./readings";
import { newReviewId, type ReviewProjects } from "./projects";
import type { ReviewContext } from "./context";
import type { ReviewBlobs } from "./blobs";
import { DESKTOP } from "../sync/client";

const NOTE_MAX = 500;
/** What an agent is told when it would change a settled review. */
const SETTLED_TO_AGENT = "This review is settled. The user brings it back before anything more is committed to it.";
/** The thread an agent command comes from, as `Caller` names its kind, with what the review stores of it. */
type CallerOf =
  | { readonly kind: "author" | "thread"; readonly row: ThreadRow }
  | { readonly kind: "ask"; readonly chain: ChainRow }
  | { readonly kind: "retired" | "unknown" };
/** Whether two items list the same files, in any order. */
const sameFiles = (a: readonly string[], b: readonly string[]): boolean => {
  const paths = new Set(a);
  return paths.size === new Set(b).size && b.every((path) => paths.has(path));
};

/** The warning for a review that has items and no PR description, which a commit or an import gives when it leaves one so. */
const noPrWarnings = (pr: PrDescription | null, items: number): Issue[] =>
  pr !== null || items === 0 ? [] : [issue("no_pr_description", "the review has items and no PR description; write review.json's pr last, from what the items say", { file: MANIFEST_FILE, pointer: "/pr", severity: "warning" })];

/** A warning for each of `items` that no group of the reading order names. A review with no reading order draws none. */
const unplacedWarnings = (path: readonly PathGroup[] | null, items: readonly ItemId[]): Issue[] =>
  (readingPath(path, items)?.unplaced ?? []).map((item) =>
    issue("unplaced_item", `no group of the reading order names ${item}; add it to a group of review.json's path`, { file: MANIFEST_FILE, pointer: "/path", severity: "warning" }),
  );

type Host = {
  readonly active: (grant: MutationGrant) => Promise<boolean>;
  readonly coverage: Coverage;
  readonly projects: Pick<ReviewProjects, "prepare">;
  readonly blobs: Pick<ReviewBlobs, "hasBlob">;
  readonly rounds: Pick<Rounds, "forAuthor" | "owes" | "reply" | "sentAny">;
  readonly asks: Pick<Asks, "agentAsk" | "chainOf" | "refuseReply">;
  readonly chains: Pick<Chains, "itemsRemoved">;
};

/** Validates and publishes agent working copies, replies and imported guides. */
export class ReviewPublication {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  async context(id: ReviewId, asked: { thread: ThreadId | null; item: ItemId | null }): Promise<Result<AgentContext>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    const live = await this.#reads.liveUnlessSettled(review, project, true);
    const items = this.#reads.items(id);
    const caller = this.#caller(id, asked.thread);
    if (caller.kind === "retired") return fail("invalid_action", "This conversation has been retired.");
    const row = caller.kind === "author" || caller.kind === "thread" ? caller.row : null;

    const chainRow = caller.kind === "ask" ? caller.chain : null;
    const chainItem = chainRow === null || chainRow.anchor.kind === "review" ? null : chainRow.anchor.item;
    const itemId = asked.item ?? row?.item ?? chainItem;
    const loaded = itemId === null ? null : (items.find((i) => i.row.id === itemId) ?? null);
    if (asked.item !== null && loaded === null) return fail("not_found", `review ${id} has no item ${asked.item}`);
    // The calling thread's own item may have been removed since it started. The thread still gets its context, so its
    // agent learns the thread is closed, or the review settled, and that there is no item left to rewrite.
    const itemGone = itemId !== null && loaded === null;
    const listed = await this.#reads.agentItems(id, project, live, items);
    const toSync = syncOf(items, listed, live);
    const contents = contentsOf(items);
    const rounds = row === null ? null : this.#host.rounds.forAuthor(review, row.n, contents, { sync: toSync, tighten: () => this.#reads.tightenWork(id, items) ?? { items: [], hasPath: false, pr: "missing" } });
    const ask = caller.kind === "ask" ? this.#host.asks.agentAsk(caller.chain, live, contents) : null;
    const byPath = new Map(live.files.map((f) => [f.path, f]));
    const thread: AgentThread | null =
      row === null
        ? null
        : {
            n: row.n,
            scope: scopeOf(row),
            mode: row.mode,
            branch: row.mode === "worktree" ? row.branch : review.tip,
            message: row.message,
            closed: row.state === "closed",
            settles: row.settles,
            roundsSent: this.#host.rounds.sentAny(id, row.n),
            author: caller.kind === "author",
          };
    const { todo, next } = contextTurn(id, caller.kind, {
      settled: review.settledAt !== null,
      itemGone,
      rounds,
      ask,
      dive: null,
      item: loaded?.row.id ?? null,
      thread: thread === null ? null : { scope: thread.scope, roundsSent: thread.roundsSent, settles: thread.settles },
      tip: review.tip,
      hasPath: readingPath(
        this.#ctx.store.path(id),
        listed.map((i) => i.id),
      ) !== null,
      pr: prStanding(this.#ctx.store.pr(id)),
      behind: listed.flatMap((item) => (item.freshness === "behind" ? [item.id] : [])),
    });
    return ok({
      review,
      repoPath: project.repoPath,
      git: live.git,
      chapters: this.#ctx.store.chapters(id),
      items: listed,
      path: readingPath(
        this.#ctx.store.path(id),
        listed.map((i) => i.id),
      ),
      thread,
      item:
        loaded === null
          ? null
          : {
              id: loaded.row.id,
              title: loaded.content.title,
              chapter: loaded.content.chapter,
              freshness: listed.find((l) => l.id === loaded.row.id)?.freshness ?? "unknown",
              files: loaded.content.files.map((path) => ({ path, change: byPath.get(path) ?? null })),
            },
      uncovered: toSync.uncovered,
      tipCheckout: live.tipCheckout,
      todo,
      next,
      dive: null,
      rounds,
      ask,
      discuss: null,
    });
  }

  /** Which kind of thread an agent command comes from. A T3 thread is at most one kind, since each kind's id is its own. */
  #caller(id: ReviewId, thread: ThreadId | null): CallerOf {
    if (thread === null) return { kind: "unknown" };
    const row = this.#ctx.store.threadByT3(id, thread);
    if (row !== null) return { kind: this.#ctx.store.author(id) === row.n ? "author" : "thread", row };
    if (this.#ctx.store.retiredConversation(id, thread)) return { kind: "retired" };
    const ask = this.#host.asks.chainOf(id, thread);
    if (ask !== null) return { kind: "ask", chain: ask };
    return { kind: "unknown" };
  }

  /** `CALLS`' refusal of `caller` for `command` at this point, before a settled review's refusal or after it, or null. */
  #refused(command: AgentCommand, caller: CallerOf, beforeSettled: boolean): ReturnType<typeof fail> | null {
    if (caller.kind === "retired") return fail("invalid_action", "This conversation has been retired.");
    const message = callRefusal(command, caller.kind, beforeSettled);
    return message === null ? null : fail("invalid_action", message);
  }

  /**
   * `review reply`: the author answers a chain, and learns what the round still needs. Git is read for the items behind
   * the code only once no chain owes a reply, since until then the replies come first.
   */
  async reply(id: ReviewId, input: { thread: ThreadId | null; chain: ChainN; text: string; assignment?: number; outcome?: ReplyOutcome; report?:string }, grant?: MutationGrant): Promise<Result<ReplyResult>> {
    const caller = this.#caller(id, input.thread);
    const refused = this.#refused("reply", caller, true);
    if (refused !== null) return refused;
    if (caller.kind === "ask") {
      if (input.assignment != null || input.outcome != null) return fail("invalid_action", "Assignment details belong to a change request. Answer the question without those options.");
      return this.#host.asks.refuseReply(id);
    }
    if (!grant || !await this.#host.active(grant) || !permits(this.#ctx.store, id, input.thread, grant, "reply", input)) return fail("invalid_action", denied);
    const {store}=this.#ctx;
    if(input.report!==undefined) {
      if(input.outcome || !input.assignment || !grant.thread) return fail("usage","Use --report with --assignment and without --outcome.");
      const ledger=store.coordination.ledger;
      const assignment=store.coordination.assignment(input.assignment);
      const attempt=store.coordination.attempts(input.assignment).at(-1);
      const agent=store.records.get(id,"sessions",sessionKey(id,grant.thread))?.view.agent;
      if(!agent || !assignment || assignment.review!==id || !attempt || attempt.run!==grant.run || attempt.threadId!==grant.thread) return fail("invalid_action",denied);
      const previous=ledger.previous(assignment.id,attempt.n);
      const operation="report/"+assignment.id+"/"+attempt.n;
      if(previous && previous.status!=="invalid") {
        const receipt=store.parts.replay<ReplyResult>(id,DESKTOP,operation,input);
        return receipt ? ok(receipt) : fail("invalid_action","This attempt already has a report.");
      }
      const head=await branchHead(assignment.checkout,assignment.branch).catch(()=>null);
      if(!head) return fail("git_unavailable","Cannot verify the branch for this report.");
      const commits=await reportCommits(assignment.checkout,attempt.head,head).catch(()=>null);
      if(!commits) return fail("git_unavailable","Cannot verify this attempt’s commits.");
      const facts=ledger.input(assignment.id,attempt.n,store.items(id).map(i=>i.id),commits.map(c=>c.sha));
      if(!facts.keys.length || !facts.keys.some(k=>k.startsWith(input.chain+"."))) return fail("invalid_action","This attempt has no such part. Use the original reply command for a legacy request.");
      const {valid,errors}=validateReport(input.report,facts);
      const found=this.#ctx.found(id);
      if(!found) return this.#ctx.missing(id);
      const listed=errors.length ? [] : await this.#reads.agentItems(id,found.project,
        await this.#reads.liveUnlessSettled(found.review,found.project,true),this.#reads.items(id));
      if(await branchHead(assignment.checkout,assignment.branch)!==head || !await this.#host.active(grant) || !permits(store,id,input.thread,grant,"reply",input))
        return fail("invalid_action",denied);
      const submission:Submission={review:id,assignment:assignment.id,attempt:attempt.n,chain:input.chain,run:grant.run,raw:input.report,agent,head,errors,valid};
      if(errors.length) {
        store.transaction(()=>ledger.save(submission,null,this.#ctx.at()));
        this.#ctx.changed(id);
        return fail("invalid_action",errors.join(" ").slice(0,2500)+" Valid rows retained. Correct the report in this turn without repeating work.");
      }
      const behind=listed.flatMap(item=>item.freshness==="behind"?[item.id]:[]);
      const result=(warnings:ReplyResult["warnings"]):ReplyResult=>({chain:input.chain,warnings,
        left:behind.length ? {kind:"behind",items:behind}:{kind:"finished"}});
      const replied=this.#host.rounds.reply(id,input,submission,warnings=>
        store.parts.remember(id,DESKTOP,{operation,entries:[]},input,this.#ctx.at(),result(warnings)));
      return replied.ok ? ok(result(replied.data.warnings)) : replied;
    }
    const replied = this.#host.rounds.reply(id, input);
    if (!replied.ok) return replied;
    const { review, warnings, owed } = replied.data;
    const done = { chain: input.chain, warnings };
    if (owed.length > 0) return ok({ ...done, left: { kind: "owed", chains: owed, ...(replied.data.assignment == null ? {} : { assignment: replied.data.assignment }) } });
    const project = this.#ctx.store.project(review.projectId);
    if (project === null) return this.#ctx.missing(id);
    const listed = await this.#reads.agentItems(id, project, await this.#reads.liveUnlessSettled(review, project, true), this.#reads.items(id));
    const behind = listed.flatMap((item) => (item.freshness === "behind" ? [item.id] : []));
    return ok({ ...done, left: behind.length > 0 ? { kind: "behind", items: behind } : { kind: "finished" } });
  }

  async pull(id: ReviewId, only: readonly ItemId[]): Promise<Result<PullResult>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const live = await this.#reads.liveUnlessSettled(found.review, found.project, true);
    if (!this.#ctx.store.review(id)) return this.#ctx.missing(id);
    const items = this.#reads.items(id);
    const unknown = only.filter((item) => !items.some((i) => i.row.id === item));
    if (unknown.length > 0) return fail("not_found", `review ${id} has no item ${unknown.join(", ")}`);
    const picked = only.length === 0 ? items : items.filter((i) => only.includes(i.row.id));
    const order = items.map((i) => i.row.id);
    return ok({
      basis: publicationBasis(this.#ctx.store, id, live, picked.map(i => i.row.id)),
      files: emitWorkingCopy({
        review: found.review,
        chapters: this.#ctx.store.chapters(id),
        order,
        // The groups as they read now, so a copy pulled after an item was removed commits as it is. A commit of them
        // unchanged leaves the stored order alone.
        path: readingPath(this.#ctx.store.path(id), order)?.groups ?? null,
        pr: this.#ctx.store.pr(id),
        guide: this.#ctx.store.records.get(id, "settings", "guide"),
        items: picked.map((i) => ({ id: i.row.id, content: i.content })),
      }),
      items: picked.map((i) => i.row.id),
    });
  }

  validate(id: ReviewId, input: CommitInput, grant?: MutationGrant): Promise<Result<CommitResult>> {
    return this.#commit(id, input, false, grant);
  }
  commit(id: ReviewId, input: CommitInput, grant?: MutationGrant): Promise<Result<CommitResult>> {
    return this.#commit(id, input, true, grant);
  }

  /** An issue for each image a parsed working copy names that isn't stored. */
  #missingImages(parsed: ParsedCopy): Issue[] {
    return parsed.blobs.filter((hash) => !this.#host.blobs.hasBlob(hash)).map((hash) => issue("missing_image", `image ${hash} was named but never uploaded; run the commit again`));
  }

  /**
   * The issues a parsed working copy still has once the store is consulted: images not uploaded, chapters that go while
   * an item stays in them, and a reading order that names an item the review won't have. `items` are the ones it will
   * have: the stored ones and the ones the copy adds.
   */
  #storeIssues(parsed: ParsedCopy, staying: readonly Loaded[], items: ReadonlySet<ItemId>): Issue[] {
    const issues = this.#missingImages(parsed);
    const chapters = new Set<number>(parsed.chapters.map((c) => c.n));
    for (const { row, content } of staying) {
      if (!chapters.has(content.chapter)) {
        issues.push(issue("unknown_chapter", `chapter ${content.chapter} still holds item ${row.id}; keep the chapter, or move or remove the item first`, { file: "review.json", pointer: "/chapters" }));
      }
    }
    (parsed.path ?? []).forEach((group, g) =>
      group.items.forEach((item, i) => {
        if (!items.has(item)) issues.push(issue("invalid_path", `the review has no item ${item}, and this working copy adds none; name an item the review has, or take it out`, { file: MANIFEST_FILE, pointer: `/path/${g}/items/${i}` }));
      }),
    );
    return issues;
  }

  /**
   * The last thing read before a writer's publication or removal is stored. A writer's session is asked about over the
   * network, after the look at git, and a commit can land while T3 answers. What is stored is bound to the two refs, the
   * checkout and the branches that carry work on an item, as its basis names them, so they are all read once more. A run that takes over during this read is still refused: the transaction checks the
   * writer's credential and the stored session where it writes. The local author's session is not asked about, so
   * nothing waits after its look at git.
   */
  async #refsAfterSession(review: ReviewSummary, project: ProjectRow, live: Live, grant: MutationGrant): Promise<boolean> {
    return grant.thread === null || this.#reads.stillCurrent(review, project, live, true);
  }

  async #commit(id: ReviewId, input: CommitInput, write: boolean, grant?: MutationGrant): Promise<Result<CommitResult>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    const caller = this.#caller(id, input.thread);
    const command = write ? "commit" : "validate";
    const refused = this.#refused(command, caller, true) ?? (review.settledAt !== null ? fail("invalid_action", SETTLED_TO_AGENT) : this.#refused(command, caller, false));
    if (refused !== null) return refused;
    if (!permits(this.#ctx.store, id, input.thread, grant, command)) return fail("invalid_action", denied);
    const parsed = parseWorkingCopy(input.files, id);
    if (!parsed.ok) return { ok: false, error: { code: "validation_failed", message: `${parsed.issues.length} problem${parsed.issues.length === 1 ? "" : "s"} in the working copy`, issues: parsed.issues } };
    const copy = parsed.value;
    const live = await this.#reads.liveOf(review, project, true);
    if (!this.#ctx.store.review(id)) return this.#ctx.missing(id);
    if (this.#ctx.store.review(id)?.settledAt) return fail("invalid_action", SETTLED_TO_AGENT);
    if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
    if (!currentBasis(this.#ctx.store, id, live, input.basis)) return fail("invalid_action", staleDraft(id));
    const existing = this.#reads.items(id);
    const byId = new Map(existing.map((i) => [i.row.id, i]));
    const inCopy = new Set(copy.items.map((i) => i.id));
    const checks = new Map(copy.items.map((item) => [item.id, itemChecks(item.content, `items/${item.id}/item.json`, !byId.has(item.id))]));
    const issues = [...this.#storeIssues(copy, existing.filter((i) => !inCopy.has(i.row.id)), new Set([...byId.keys(), ...inCopy])), ...[...checks.values()].flat().filter((i) => i.severity === "error")];
    if (issues.length > 0) return { ok: false, error: { code: "validation_failed", message: `${issues.length} problem${issues.length === 1 ? "" : "s"} in the working copy`, issues } };

    if (copy.items.some(i => byId.has(i.id) && !input.basis.selected.includes(i.id))) return fail("invalid_action", staleDraft(id));
    const thread = input.thread === null ? null : this.#ctx.store.threadByT3(id, input.thread);
    // A queued Sync cannot upgrade an active Tighten into a code-reading turn.
    const kind = authorTurn(this.#ctx.store, id, grant)?.roundKind;
    const owes = thread === null ? null : kind
      ? { changes: kind === "changes", sync: kind === "sync", tighten: kind === "tighten" }
      : this.#host.rounds.owes(review, thread.n);
    const stampOf = (item: ItemId, changed: boolean, sameFiles: boolean) =>
      commitStamp({ changed, sameFiles, ownItem: thread?.item === item, alone: copy.items.length === 1 }, thread === null || owes === null ? null : { purpose: thread.purpose, author: caller.kind === "author", owes });
    // The words describe the code the agent was looking at: its own branch for a worktree thread, else the tip.
    const branchSha = thread !== null && thread.mode === "worktree" && thread.branch !== null ? (live.heads.get(thread.branch) ?? null) : null;
    const describedAt = branchSha ?? (live.git.kind === "ok" ? live.git.tipSha : null);
    // A pull after a rebase may still contain an old citation. Preserve it as
    // historical evidence, but require every new one to be in this comparison.
    const citations = copy.items.filter(i => i.content.whyCommit && i.content.whyCommit !== byId.get(i.id)?.content.whyCommit);
    if (citations.length) {
      if (live.git.kind !== "ok" || describedAt === null) return fail("git_unavailable", "Git must be available to check new citations in whyCommit.");
      const commits = await this.#ctx.git.comparisonCommits(project.repoPath, live.git.mergeBase, describedAt).catch(() => null);
      if (commits === null) return fail("git_unavailable", "Could not check the cited commits. Check the comparison or remove whyCommit.");
      const invalid = citations.flatMap(i => !i.content.whyCommit || commits.has(i.content.whyCommit) ? [] :
        [issue("invalid_item", "Cite a commit in the review comparison or remove whyCommit.", { file: `items/${i.id}/item.json`, pointer: "/whyCommit" })]);
      if (invalid.length) return { ok: false, error: { code: "validation_failed", message: "Check the commit sources for these reasons.", issues: invalid } };
    }
    let blobsAt: ReadonlyMap<string, string> | null = null;
    const changedPaths = new Set<string>(live.files.flatMap((f) => (f.from === null ? [f.path] : [f.path, f.from])));
    try {
      if (describedAt !== null) blobsAt = await this.#ctx.git.blobs(project.repoPath, describedAt);
    } catch {
      blobsAt = null;
    }
    try {
      if (branchSha !== null && live.git.kind === "ok") {
        const from = await this.#ctx.git.mergeBase(project.repoPath, live.git.tipSha, branchSha);
        if (from !== null) for (const f of await this.#ctx.git.changes(project.repoPath, from, branchSha)) changedPaths.add(f.path);
      }
    } catch {
      // What the branch changes only feeds a warning, which then goes by the review's own diff. The words keep their fingerprint.
    }
    const created: ItemId[] = [];
    const changed: ItemId[] = [];
    const restamped: { item: ItemId; n: number; rev: string }[] = [];
    let unchanged = 0;
    const lastGuide = this.#ctx.store.records.get(id, "settings", "guide");
    const guide = copy.guide ?? lastGuide;
    const guideChanged = copy.guide !== null && JSON.stringify(lastGuide) !== JSON.stringify(copy.guide);
    const guideChecks = guide ? guideIssues(guide, new Set([...byId.keys(), ...inCopy]), new Set([
      ...live.tipBlobs?.keys() ?? [], ...live.files.flatMap(f => f.from ? [f.from, f.path] : [f.path]),
    ])) : [];
    const invalid = guideChecks.filter((issue) => issue.severity === "error");
    if (invalid.length) return { ok: false, error: { code: "validation_failed", message: "Correct the shared explanations before saving.", issues: invalid } };
    const warnings: Issue[] = [...copy.warnings, ...guideChecks];
    for (const item of copy.items) {
      const file = `items/${item.id}/item.json`;
      const before = byId.get(item.id);
      const rev = blobsAt === null ? null : fingerprint(item.content.files, blobsAt);
      if (before === undefined) created.push(item.id);
      else if (before.row.hash !== item.hash) changed.push(item.id);
      else {
        unchanged += 1;
        if (stampOf(item.id, false, true) === "stamp" && rev !== null && before.row.describedRev !== rev) restamped.push({ item: item.id, n: before.row.revision, rev });
        continue;
      }
      // An item the commit leaves as it was is not asked for its why or its evidence again.
      warnings.push(...(checks.get(item.id) ?? []).filter((i) => i.severity === "warning"));
      if (live.git.kind === "ok") {
        const strangers = item.content.files.filter((path) => !changedPaths.has(path));
        if (strangers.length > 0) {
          warnings.push(issue("file_not_in_diff", `the review's diff doesn't change ${strangers.slice(0, 5).join(", ")}${strangers.length > 5 ? ` and ${strangers.length - 5} more` : ""}`, { file, pointer: "/files", severity: "warning" }));
        }
      }
      if (thread !== null && thread.item !== null && thread.item !== item.id) {
        warnings.push(issue("out_of_scope", `thread ${thread.n} was started on ${thread.item}; this commit also rewrites ${item.id}`, { file, severity: "warning" }));
      }
    }
    const storedChapters = this.#ctx.store.chapters(id);
    const chapters = JSON.stringify(storedChapters) !== JSON.stringify(copy.chapters);
    if (existing.length === 0 && copy.items.length === 0) warnings.push(issue("empty_review", "the review has no items yet, and this working copy adds none", { severity: "warning" }));
    // The reading order after this commit. A copy that gives none leaves the stored one as it is. So does a copy that
    // gives back what a pull writes now, which leaves out a removed item the stored one still names, so that the item
    // is back in its group when it is written again. An empty one clears it.
    const storedPath = this.#ctx.store.path(id);
    const given = copy.path;
    const pulled = readingPath(
      storedPath,
      existing.map((i) => i.row.id),
    );
    const nextPath = given === null || JSON.stringify(given) === JSON.stringify(pulled?.groups ?? null) ? storedPath : given.length === 0 ? null : given;
    const path = JSON.stringify(nextPath) !== JSON.stringify(storedPath);
    warnings.push(...unplacedWarnings(nextPath, [...existing.map((i) => i.row.id), ...created]));
    // A copy that leaves the description out keeps the stored one.
    const storedPr = this.#ctx.store.pr(id);
    const pr = copy.pr !== null && JSON.stringify(copy.pr) !== JSON.stringify(storedPr);
    warnings.push(...noPrWarnings(copy.pr ?? storedPr, existing.length + created.length));
    // A wording-only Tighten keeps the original code version. It may also
    // keep that version's excerpts. Check every new quote and every restamp.
    const publishing = copy.items.filter(item => {
      const before = byId.get(item.id);
      if (!before || restamped.some(r => r.item === item.id)) return true;
      return changed.includes(item.id) && (
        stampOf(item.id, true, sameFiles(before.content.files, item.content.files)) === "stamp" ||
        JSON.stringify(before.content.excerpts) !== JSON.stringify(item.content.excerpts)
      );
    });
    if (live.git.kind !== "ok" || !blobsAt || (thread?.mode === "worktree" && branchSha === null))
      return fail("git_unavailable", "Check the current comparison and pull again before publishing.");
    const comparison = branchSha && branchSha !== live.git.tipSha
      ? await this.#reads.readLive({ ...review, tip: branchSha }, project) : live;
    if (comparison.git.kind !== "ok") return fail("git_unavailable", "Cannot verify this working copy.");
    const evidence = await evidenceIssues(this.#ctx.git, this.#host.coverage, project.repoPath, comparison, publishing);
    if (evidence.some(i => i.severity === "error"))
      return { ok: false, error: { code: "validation_failed", message: "Check the excerpts against the current comparison.", issues: evidence } };
    warnings.push(...evidence);
    const result: CommitResult = { basis: input.basis, created, changed, unchanged, chapters, path, pr, warnings, sync: null };

    // The items' own order: what review.json lists, then every other item as it was, then new ones it didn't place.
    const all = new Set<ItemId>([...existing.map((i) => i.row.id), ...created]);
    const listed = copy.order.filter((item) => all.has(item));
    const placed = new Set(listed);
    const order = [
      ...listed,
      ...[...existing].sort((a, b) => a.row.position - b.row.position).map((i) => i.row.id).filter((item) => !placed.has(item)),
      ...[...created].sort().filter((item) => !placed.has(item)),
    ];
    const position = new Map(order.map((item, index) => [item, index]));
    const reorder = listed.length > 0 || created.length > 0;
    const at = this.#ctx.at();
    const settles = thread !== null && thread.settles && thread.state !== "closed" && thread.item !== null && copy.items.some((i) => i.id === thread.item);
    const describedRev = (item: ParsedItem): string | null => {
      const before = byId.get(item.id);
      if (before !== undefined && stampOf(item.id, true, sameFiles(before.content.files, item.content.files)) === "keep") return before.row.describedRev;
      return blobsAt === null ? null : fingerprint(item.content.files, blobsAt);
    };
    const saved = await this.#ctx.inTurn(id, async () => {
      const current = this.#ctx.found(id);
      if (!current) return this.#ctx.missing(id);
      if (current.review.settledAt) return fail("invalid_action", SETTLED_TO_AGENT);
      const fresh = await this.#reads.liveOf(current.review, current.project, true);
      if (fresh.git.kind !== "ok") return fail("git_unavailable", fresh.git.reason);
      if (!grant || !await this.#host.active(grant)) return fail("invalid_action", denied);
      if (!await this.#reads.stillCurrent(current.review, current.project, fresh, true)) return fail("invalid_action", staleDraft(id));
      // Bracket the Git read. A queued run can take over without a session poll.
      if (!await this.#host.active(grant)) return fail("invalid_action", denied);
      if (!await this.#refsAfterSession(current.review, current.project, fresh, grant)) return fail("invalid_action", staleDraft(id));
      const comparison = fresh.git;
      const done = this.#ctx.store.transaction(() => {
        if (!currentBasis(this.#ctx.store, id, fresh, input.basis)) return fail("invalid_action", staleDraft(id));
        const refusal = publicationRefusal(this.#ctx.store, id, input.thread, grant, command, fresh.git);
        if (refusal) return fail("invalid_action", refusal);
        const missing = this.#missingImages(copy);
        if (missing.length) return { ok: false, error: { code: "validation_failed", message: "Upload missing images.", issues: missing } } as const;
        if (!write) return ok(result);
        this.#ctx.store.pins.want(id, commitsOf(comparison));
        if (chapters) this.#ctx.store.replaceChapters(id, copy.chapters);
        if (path) this.#ctx.store.setPath(id, nextPath);
        if (pr && copy.pr !== null) {
          this.#ctx.store.setPr(id, copy.pr);
          this.#ctx.store.records.set(id, "settings", "prComparison", digest(live.git));
        }
        if (copy.guide !== null) this.#ctx.store.records.set(id, "settings", "guide", copy.guide);
        for (const item of copy.items) {
          if (!created.includes(item.id) && !changed.includes(item.id)) continue;
          // A verdict whose item's latest decision is no approval has no
          // stored scope for the listing to check. It came with an earlier import,
          // predates decision history or was put back by an undo. Never
          // transfer one to new claims just because the blobs still match.
          const prior=byId.get(item.id);
          if(prior && !this.#ctx.store.decisions.item(id,item.id)?.approved && scopeChange(approvedScope(prior.content),item.content))
            this.#ctx.store.clearVerdict(id,item.id);
          this.#ctx.store.writeRevision({
            review: id,
            item: item.id,
            position: position.get(item.id) ?? order.length,
            hash: item.hash,
            content: item.content,
            describedRev: describedRev(item),
            threadN: thread?.n ?? null,
            note: input.note === null || input.note.trim() === "" ? null : input.note.trim().slice(0, NOTE_MAX),
            at,
          });
        }
        for (const r of restamped) {
          // A verdict with no fingerprint and no approving decision is held to the code its words described, and the
          // stamp overwrites that in place. It was given for the code before, so it is withdrawn here. Left standing,
          // it would read as approved for the new code.
          if (this.#ctx.store.verdicts(id).get(r.item)?.rev === null && !this.#ctx.store.decisions.item(id, r.item)?.approved)
            this.#ctx.store.clearVerdict(id, r.item);
          this.#ctx.store.restamp(id, r.item, r.n, r.rev);
        }
        if (reorder) for (const i of existing) if (position.get(i.row.id) !== i.row.position) this.#ctx.store.setPosition(id, i.row.id, position.get(i.row.id) ?? i.row.position);
        if (thread !== null && (created.length > 0 || changed.length > 0 || restamped.length > 0)) this.#ctx.store.updateThread(id, thread.n, { activeAt: at });
        // An earlier version's Update all started such a thread to rewrite its item, and nobody reads it, so the commit that writes the item is its end.
        if (settles) this.#ctx.store.updateThread(id, thread.n, { state: "closed", closedAt: at });
        if (created.length || changed.length || restamped.length || chapters || path || pr || guideChanged || existing.some(i => position.get(i.row.id) !== i.row.position))
          advanceDocument(this.#ctx.store, id);
        const selected = [...new Set([...input.basis.selected, ...created])];
        return ok({ ...result, basis: publicationBasis(this.#ctx.store, id, fresh, selected) });
      });
      if (done.ok && write) {
        // Before the pins, so that no reading made across the write is shown while git works.
        this.#ctx.changed(id);
        await this.#ctx.pins.hold(id);
      }
      return done;
    });
    if (!saved.ok || !write) return saved;
    // The author of a sync round learns what is left, so it knows when to stop. The tip's reading from before the write still holds.
    if (owes?.sync !== true) return saved;
    return ok({ ...saved.data, sync: await this.#reads.syncWork(id, project, live, this.#reads.items(id)) });
  }

  async remove(id: ReviewId, input: RemoveInput, grant?: MutationGrant): Promise<Result<RemoveResult>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const caller = this.#caller(id, input.thread);
    const refused = this.#refused("remove", caller, true) ?? (found.review.settledAt !== null ? fail("invalid_action", SETTLED_TO_AGENT) : this.#refused("remove", caller, false));
    if (refused !== null) return refused;
    if (!permits(this.#ctx.store, id, input.thread, grant, "remove")) return fail("invalid_action", denied);
    return this.#ctx.inTurn(id, async () => {
      const current = this.#ctx.found(id);
      if (!current) return this.#ctx.missing(id);
      if (current.review.settledAt) return fail("invalid_action", SETTLED_TO_AGENT);
      const live = await this.#reads.liveOf(current.review, current.project, true);
      if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
      if (!grant || !await this.#host.active(grant)) return fail("invalid_action", denied);
      if (!await this.#reads.stillCurrent(current.review, current.project, live, true)) return fail("invalid_action", staleDraft(id));
      if (!await this.#host.active(grant)) return fail("invalid_action", denied);
      if (!await this.#refsAfterSession(current.review, current.project, live, grant)) return fail("invalid_action", staleDraft(id));
      const removed = this.#ctx.store.transaction(() => {
        if (!currentBasis(this.#ctx.store, id, live, input.basis)) return fail("invalid_action", staleDraft(id));
        const refusal = publicationRefusal(this.#ctx.store, id, input.thread, grant, "remove", live.git);
        if (refusal) return fail("invalid_action", refusal);
        const unknown = input.items.filter((item) => this.#ctx.store.item(id, item) === null);
        if (unknown.length > 0) return fail("not_found", `review ${id} has no item ${unknown.join(", ")}`);
        const at = this.#ctx.at();
        if (input.items.some(i => !input.basis.selected.includes(i))) return fail("invalid_action", staleDraft(id));
        for (const item of input.items) this.#ctx.store.deleteItem(id, item);
        const guide = this.#ctx.store.records.get(id, "settings", "guide");
        if (guide?.explainers || guide?.attentionItems) this.#ctx.store.records.set(id, "settings", "guide", { ...guide,
          attentionItems: guide.attentionItems?.filter(item => !input.items.includes(item)),
          explainers: guide.explainers?.map(e => ({ ...e, items: e.items.filter(item => !input.items.includes(item)) })),
        });
        // A thread about an item that is gone has nothing left to show under.
        for (const t of this.#ctx.store.threads(id)) {
          if (t.item !== null && input.items.includes(t.item) && t.state !== "closed") this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
        }
        this.#host.chains.itemsRemoved(id, input.items, at);
        for (const row of this.#ctx.store.dives(id)) {
          if (row.facts.kind === "landed" && input.items.includes(row.item)) this.#ctx.store.setDiveItemGone(id, row.n, at);
        }
        advanceDocument(this.#ctx.store, id);
        return ok({ removed: input.items, basis: publicationBasis(this.#ctx.store, id, live, input.basis.selected.filter(i => !input.items.includes(i))) });
      });
      if (removed.ok) this.#ctx.changed(id);
      return removed;
    });
  }

  /**
   * A whole review from a guide published before the app existed. It only ever makes a new review. An approval comes
   * over as a decision bound to the comparison the guide is checked against here, so code that has moved since on either
   * side shows as changed.
   */
  async importReview(input: ImportInput): Promise<Result<ImportResult>> {
    // The refs needn't resolve: a guide is worth reading even where its branches have gone.
    const prepared = await this.#host.projects.prepare(input, false);
    if (!prepared.ok) return prepared;
    const { project, title } = prepared.data;
    const parsed = parseWorkingCopy(input.files, null);
    if (!parsed.ok) return { ok: false, error: { code: "validation_failed", message: `${parsed.issues.length} problem${parsed.issues.length === 1 ? "" : "s"} in the guide`, issues: parsed.issues } };
    const copy = parsed.value;
    const ids = new Set(copy.items.map((i) => i.id));
    const issues = this.#storeIssues(copy, [], ids);
    if (issues.length > 0) return { ok: false, error: { code: "validation_failed", message: `${issues.length} problem${issues.length === 1 ? "" : "s"} in the guide`, issues } };
    // Every note comes in as a chain about its whole item: a Needs change note as a request in the open round, and any
    // other as a plain comment, so no words the user wrote are lost.
    const notes: { readonly item: ItemId; readonly kind: "request" | "comment"; readonly text: string }[] = [];
    for (const verdict of input.verdicts) {
      const text = verdict.note.trim();
      if (text === "" || !ids.has(verdict.item)) continue;
      const kind = verdict.state === "changes" ? "request" : "comment";
      if (text.length > WORDS_MAX) {
        const what = kind === "request" ? "Needs change note" : "note";
        return fail("usage", `the ${what} on item ${verdict.item} is ${text.length.toLocaleString("en-GB")} characters, and a ${kind} is at most ${WORDS_MAX.toLocaleString("en-GB")}`);
      }
      notes.push({ item: verdict.item, kind, text });
    }

    const review: ReviewSummary = { id: newReviewId(), projectId: project.id, title, base: input.base, tip: input.tip, createdAt: this.#ctx.at(), settledAt: null };
    const repo = project.repoPath;
    // Keep a guide readable when its source has gone. Never substitute the
    // destination branch for an explicitly supplied historical revision.
    const commit = await this.#ctx.git.resolve(repo, input.describedAt ?? input.tip).catch(() => null);
    const blobsAt = commit ? await this.#ctx.git.blobs(repo, commit).catch(() => null) : null;
    // The commits to pin, read here because nothing may wait once the images are checked below.
    const compared = await this.#ctx.git.state(repo, input.base, input.tip).catch(() => null);
    const warnings = [...copy.warnings];
    const unverified = new Set<ItemId>();
    const quoted = copy.items.filter(i => i.content.excerpts.length);
    const approvedThere = copy.items.filter(i => input.verdicts.some(v => v.item === i.id && v.state === "approved"));
    // An approval comes over as a decision, which holds both sides of each file as the guide was checked against them.
    // The fingerprint of the files at the tip alone can't say that the base side moved, or what a renamed file held.
    const given = new Map<ItemId, { readonly decision: ItemDecision; readonly comparison: ReviewedRevision }>();
    if (!commit || !blobsAt) {
      for (const item of copy.items) unverified.add(item.id);
      warnings.push(issue("unverified_import", "The guide's original revision is unavailable. Review its items again before approving.", { severity: "warning" }));
    } else if (quoted.length || approvedThere.length) {
      const source = await this.#reads.readLive({ ...review, tip: commit }, project);
      if (source.git.kind === "ok") {
        const evidence = await evidenceIssues(this.#ctx.git, this.#host.coverage, repo, source, quoted);
        for (const problem of evidence) {
          if (problem.severity === "warning") warnings.push(problem);
          else {
            const item = quoted.find(i => problem.file === `items/${i.id}/item.json`);
            if (item) unverified.add(item.id);
            warnings.push({ ...problem, code: "unverified_import", severity: "warning", message: problem.message + " Review this item again before approving." });
          }
        }
        for (const item of approvedThere) {
          if (unverified.has(item.id)) continue;
          const made = await this.#host.coverage.approve(repo, review.id, source, { row: { id: item.id, revision: 1, hash: item.hash }, content: item.content }).catch(() => null);
          if (made) given.set(item.id, { decision: made.decision, comparison: source.git });
        }
      } else {
        for (const item of quoted) unverified.add(item.id);
        warnings.push(issue("unverified_import", "The original comparison is unavailable. Review items with excerpts again before approving.", { severity: "warning" }));
      }
      // Without the comparison nothing says what an approval was given for, so it stays in the guide.
      for (const item of approvedThere) {
        if (given.has(item.id) || unverified.has(item.id)) continue;
        warnings.push(issue("unverified_import", `The comparison ${item.id} was approved on can't be read. Review this item again before approving.`, { file: `items/${item.id}/item.json`, severity: "warning" }));
      }
    }
    // The delete of a review in that wait may have removed an image this guide names, when only that review's words
    // named it. Nothing below waits, so an image found here is there through the write.
    const removed = this.#missingImages(copy);
    if (removed.length > 0) return { ok: false, error: { code: "validation_failed", message: `${removed.length} problem${removed.length === 1 ? "" : "s"} in the guide`, issues: removed } };
    const listed = copy.order.filter((item) => ids.has(item));
    const order = [...listed, ...copy.items.map((i) => i.id).filter((item) => !listed.includes(item))];
    const path = copy.path === null || copy.path.length === 0 ? null : copy.path;
    const position = new Map(order.map((item, index) => [item, index]));
    warnings.push(...unplacedWarnings(path, order), ...noPrWarnings(copy.pr, copy.items.length));
    const files = new Map(copy.items.map((i) => [i.id, i.content.files]));
    let approved = 0;
    const at = review.createdAt;
    this.#ctx.store.transaction(() => {
      this.#ctx.store.insertReview(review);
      this.#ctx.store.pins.want(review.id, [...(compared?.kind === "ok" ? commitsOf(compared) : []), ...(commit ? [commit] : [])]);
      this.#ctx.store.replaceChapters(review.id, copy.chapters);
      this.#ctx.store.setPath(review.id, path);
      if (copy.pr !== null) this.#ctx.store.setPr(review.id, copy.pr);
      if (copy.guide != null) this.#ctx.store.records.set(review.id, "settings", "guide", copy.guide);
      for (const item of copy.items) {
        this.#ctx.store.writeRevision({
          review: review.id,
          item: item.id,
          position: position.get(item.id) ?? 0,
          hash: item.hash,
          content: item.content,
          describedRev: blobsAt && !unverified.has(item.id) ? fingerprint(item.content.files, blobsAt) : null,
          threadN: null,
          note: !given.has(item.id) && approvedThere.includes(item)
            ? "Approved in the imported guide. Original evidence unverified."
            : "Imported from the published guide",
          at,
        });
      }
      for (const [item, { decision, comparison }] of given) {
        const itemFiles = files.get(item);
        if (!blobsAt || itemFiles === undefined) continue;
        this.#ctx.store.setVerdict(review.id, item, fingerprint(itemFiles, blobsAt), at);
        // Nobody read it in the app, so the row names no client and nothing on screen.
        this.#ctx.store.decisions.record(review.id, comparison, at, decision, { read: null, origin: undefined });
        approved += 1;
      }
      for (const note of notes) this.#ctx.store.insertChain(review.id, { kind: "item", item: note.item }, { kind: note.kind, text: note.text }, at);
    });
    this.#ctx.changed(review.id);
    await this.#ctx.inTurn(review.id, () => this.#ctx.pins.hold(review.id));
    return ok({ review, items: copy.items.length, approved, requests: notes.filter((n) => n.kind === "request").length, comments: notes.filter((n) => n.kind === "comment").length, warnings });
  }
}
