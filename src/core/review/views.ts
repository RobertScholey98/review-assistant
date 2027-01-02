import { digest } from "../decisions/ranges";
import {
  fail,
  ok,
  type ChainN,
  type ChainExpectation,
  type ChangedFor,
  type ChapterView,
  type FileChange,
  type FileView,
  type ItemId,
  type ItemRevision,
  type ItemView,
  type Result,
  type ReviewId,
  type ReviewView,
} from "../types";
import type { ReviewSessions } from "../bridge/registry";
import type { Asks } from "../asks";
import type { Learn } from "../learning/learn";
import type { Adaptations } from "../adaptation/adaptations";
import type { Chains } from "../chains";
import { locateEvidence } from "../evidence";
import { type Coverage } from "../coverage";
import { changesSinceApproval } from "../history/inspection";
import { scanImpacts } from "../history/impacts";
import { pendingToken } from "../coordination/delivery";
import { agentSetup, withCurrentWriters } from "../bridge/choices";
import { fileIdentity } from "../decisions/ranges";
import type { Verification } from "../verification";
import { isOpen, commentedItems, readingPath, tally } from "../machines";
import type { Rounds } from "../rounds";
import { voiceIssues } from "../voice";
import type { ReviewContext } from "./context";
import { syncOf, standOf, titlesOf, contentsOf, type ReviewReadings, type Live, type Loaded } from "./readings";
import { verificationTarget, decisionState } from "./readiness";
import type { ReviewSettings } from "./settings";
import type { ChangePlanning } from "./planning";
import { reviewAttention } from "./attention";
import { requestBatch } from "./requests";

type Host = {
  readonly asks: Pick<Asks, "clarification" | "status" | "view">;
  readonly rounds: Pick<Rounds, "chore" | "coordination" | "last" | "statuses" | "view">;
  readonly coverage: Pick<Coverage, "citedSource" | "cachedSource" | "files">;
  readonly sessions: Pick<ReviewSessions, "key" | "list">;
  readonly chains: Pick<Chains, "listed" | "origin" | "views">;
  readonly learn: Pick<Learn, "chats" | "list">;
  readonly verification: Pick<Verification, "hasRuns" | "view">;
  readonly settings: Pick<ReviewSettings, "agent" | "current" | "orchestrator">;
  readonly adapt: Pick<Adaptations, "stand" | "suggestions">;
  readonly planning: Pick<ChangePlanning, "planningState">;
};

/** Assembles the overview and item pages. Each read retries as a unit if publication crosses an await. */
export class ReviewViews {
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #host: Host;

  constructor(ctx: ReviewContext, reads: ReviewReadings, host: Host) {
    this.#ctx = ctx;
    this.#reads = reads;
    this.#host = host;
  }

  #origin<T extends { n: ChainN }>(id: ReviewId, row: T): T {
    const origin = this.#host.chains.origin(id, row.n);
    return origin ? { ...row, origin } : row;
  }

  view(id: ReviewId): Promise<Result<ReviewView>> {
    return this.#ctx.consistent(id, () => this.readView(id));
  }

  async #structure(id: ReviewId, repo: string, live: Live, items: Loaded[]) {
    const covers = new Map<string, ItemId[]>();
    for (const { row, content } of items) for (const path of content.files) (covers.get(path) ?? covers.set(path, []).get(path)!).push(row.id);
    const chapterOf = new Map(items.map(({ row, content }) => [row.id, content.chapter]));
    const coverage = await this.#host.coverage.files(repo, id, live, items, this.#ctx.store.workspace(id));
    const files: FileView[] = live.files.map((change) => ({
      ...change,
      fingerprint: fileIdentity(change, live),
      coverage: coverage.get(change.path),
      items: [...new Set([...(covers.get(change.path) ?? []), ...(change.from === null ? [] : (covers.get(change.from) ?? []))])],
    }));
    const chapters: ChapterView[] = this.#ctx.store.chapters(id).map((c) => ({
      ...c,
      ready: items.some((i) => i.content.chapter === c.n),
      files: files.filter((f) => f.items.some((item) => chapterOf.get(item) === c.n)).length,
    }));
    // Use the same part versions for file evidence and the conversation list.
    const parts = this.#ctx.store.parts.all(id);
    return { files: await this.#reads.reconciliation.files(id, repo, live, files, parts), chapters, parts };
  }

  /** One pass. Completion includes this in a larger consistent read. */
  async readView(id: ReviewId): Promise<Result<ReviewView>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt === null) this.#reads.watch(id);
    const live = await this.#reads.liveUnlessSettled(review, project);
    const items = this.#reads.items(id);
    const threads = await this.#reads.threads(id, project.repoPath, live);
    const chains = this.#ctx.store.reviewChains(id);
    const listings = await this.#reads.listings(id, project.repoPath, live, items, threads, commentedItems(this.#ctx.store.itemChainStands(id)));

    const [{ files, chapters, parts }, { impacts, notes: impactNotes }] = await Promise.all([
      this.#structure(id, project.repoPath, live, items),
      scanImpacts(this.#ctx.store, this.#ctx.git, project.repoPath, id, live, listings,
        (path, blob) => this.#host.coverage.cachedSource(project.repoPath, live, path, blob)),
    ]);
    const toSync = syncOf(items, listings, live);
    const titles = titlesOf(items);
    const statuses = this.#host.rounds.statuses(review, chains);
    const agent = this.#host.settings.agent(id);
    const runState = review.settledAt === null && this.#host.verification.hasRuns(id)
      ? await this.#host.verification.view(verificationTarget(review, live, project)).catch(() => null) : null;
    const sessions = this.#host.sessions.list(id);
    const coordination = withCurrentWriters(this.#host.rounds.coordination(id), sessions);
    const setup = !review.settledAt
      ? agentSetup(this.#ctx.store, id, live.git, agent.ok ? agent.data : null, sessions, coordination) : undefined;
    const attention = reviewAttention(this.#ctx.store, this.#host.asks, this.#host.sessions, {
      review, chains, sessions, coordination, setup, runState, files, listings,
    });
    // The overview's chains list the items their commits touched, which git is asked for only when the review has one.
    const whole = chains.some((chain) => chain.anchor.kind === "review") ? (await this.#reads.touched(id, project.repoPath, live, items, chains)).touched : new Map<ChainN, readonly ItemId[]>();
    const orchestrator = this.#host.settings.orchestrator(id);
    const planning = this.#ctx.store.openRequests(id) ? this.#host.planning.planningState(id) : null;
    const batch = requestBatch(this.#ctx.store, id, chains, parts);
    const origins = this.#ctx.store.records.all(id, "origin");
    const comparison = digest(live.git);
    const decorate = <T extends { n: ChainN; expected?: ChainExpectation }>(row: T) => {
      const origin = origins.get(String(row.n));
      return { ...row, expected: { ...row.expected!, comparison }, ...(origin && { origin }) };
    };
    const view: ReviewView = {
      ...(this.#ctx.advisory && review.settledAt === null && this.#ctx.store.records.get(id, "settings", "ownership") !== "peer" && { advisoryAvailable: true }),
      ...(this.#ctx.recovery.classicActivity && {classicActivity:true}),
      ...(this.#ctx.recovery.pauseRequests && {requestsPaused:true}),
      requestBasis: comparison,
      review,
      project: { id: project.id, name: project.name, repoPath: project.repoPath },
      ...(orchestrator?.ok && { orchestrator: orchestrator.data }),
      ...(planning && { batchPlanning: planning }),
      privateRuntime: true,
      sessions,
      agentSetup: setup,
      batchToken: pendingToken(id, live, chains,this.#ctx.store),
      ...(agent.ok ? { agent: agent.data } : {}),
      learning: this.#host.learn.list(review, live),
      chats: this.#host.learn.chats(review),
      adaptation: {
        stand: this.#host.adapt.stand(id),
        suggestions: this.#host.adapt.suggestions(id).filter(s => this.#host.settings.current().settings.insights?.some(entry => entry.at === s.insight)),
      },
      ownership: this.#ctx.store.records.get(id, "settings", "ownership") ?? "mine",
      ...(runState?.service ? { service: runState.service } : {}),
      ...(runState?.tests.length ? { tests: runState.tests } : {}),
      ...(impacts.length ? { impacts } : {}),
      ...(impactNotes.length ? { impactNotes } : {}),
      ...(coordination ? { coordination } : {}),
      ...(attention.length ? { attention } : {}),
      git: live.git,
      chapters,
      items: listings,
      path: readingPath(
        this.#ctx.store.path(id),
        listings.map((i) => i.id),
      ),
      needsTightening: items.filter(({ row, content }) => voiceIssues(content, `items/${row.id}/item.json`).length > 0).length,
      pr: this.#ctx.store.pr(id),
      guide: this.#ctx.store.records.get(id, "settings", "guide") ?? undefined,
      files,
      threads: this.#reads.threadViews(review, threads),
      tally: tally(listings),
      tipCheckout: live.tipCheckout,
      rounds: this.#host.rounds.view(review, chains, statuses, titles, (chain) => this.#host.asks.status(review, chain)),
      chains: this.#host.chains.views(
        chains,
        null,
        statuses,
        (chain) => this.#host.asks.view(review, chain),
        (chain) => (whole.get(chain) ?? []).map((item) => ({ id: item, title: titles.get(item) ?? item })),
        batch,
      ).map(decorate),
      itemChains: this.#host.chains.listed(chains, statuses, (chain) => this.#host.asks.view(review, chain), contentsOf(items), batch).map(decorate),
      sync: { behind: toSync.behind.length, uncovered: toSync.uncovered.length, round: this.#host.rounds.chore(review, "sync") },
      tighten: this.#host.rounds.chore(review, "tighten"),
      lastRound: { sync: this.#host.rounds.last(id, "sync"), tighten: this.#host.rounds.last(id, "tighten") },
    };
    // Reuse the snapshot already read for the overview. Only the dedicated
    // Finish path rechecks Git and issues a token or returns private text.
    if (runState && live.git.kind === "ok") {
      const saved = this.#ctx.store.records.get(id, "settings", "completed");
      if (saved?.token && saved.token === decisionState(this.#ctx, this.#host.sessions, view, runState, live.git).token)
        return ok({ ...view, completedAt: saved.at });
    }
    return ok(view);
  }

  item(id: ReviewId, itemId: ItemId): Promise<Result<ItemView>> {
    return this.#ctx.consistent(id, () => this.#item(id, itemId));
  }

  async #item(id: ReviewId, itemId: ItemId): Promise<Result<ItemView>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    const row = this.#ctx.store.item(id, itemId);
    if (row === null) return fail("not_found", `review ${id} has no item ${itemId}`);
    if (review.settledAt === null) this.#reads.watch(id);
    const live = await this.#reads.liveUnlessSettled(review, project);
    const content = this.#reads.content(id, row);
    const all = await this.#reads.threads(id, project.repoPath, live);
    const chains = this.#ctx.store.reviewChains(id);
    const [listing] = await this.#reads.listings(id, project.repoPath, live, [{ row, content }], all, commentedItems(this.#ctx.store.itemChainStands(id)));
    if (listing === undefined) return fail("internal", "the item could not be read");
    const threads = this.#reads.threadViews(
      review,
      all.filter((t) => t.row.item === itemId),
    );
    const byPath = new Map<string, FileChange>();
    for (const change of live.files) {
      byPath.set(change.path, change);
      if (change.from !== null && !byPath.has(change.from)) byPath.set(change.from, change);
    }
    const items = this.#reads.items(id);
    const titles = titlesOf(items);
    const titled = (item: ItemId) => ({ id: item, title: titles.get(item) ?? item });
    const { owners, touched } = await this.#reads.touched(id, project.repoPath, live, items, chains);
    const changedFor: ChangedFor[] = [...touched].flatMap(([chain, hit]) => {
      const own = owners.get(chain) ?? null;
      return hit.includes(itemId) ? [{ chain, item: own === null ? null : titled(own) }] : [];
    });
    const history: ItemRevision[] = this.#ctx.store.revisions(id, itemId).map((r) => ({ n: r.n, at: r.at, thread: r.threadN, note: r.note }));
    const revision = history.find((r) => r.n === row.revision) ?? { n: row.revision, at: row.createdAt, thread: row.threadN, note: row.note };
    return ok({
      id: itemId,
      ...(listing.approval.state === "stale" && {
        sinceApproval: await changesSinceApproval(this.#ctx.git, project.repoPath, live, this.#ctx.store.decisions.item(id, itemId), content.files),
      }),
      ...(content.whyCommit ? { reasonSource: await this.#ctx.git.reasonSource(project.repoPath, live.git, content.whyCommit) } : {}),
      ...(live.git.kind === "ok" && live.tipBlobs ? {
        locations: await locateEvidence(content, live.git.tipSha, live.tipBlobs,
          (blob, path) => this.#host.coverage.citedSource(project.repoPath, live, path, blob)),
      } : {}),
      decisionToken: listing.decisionToken,
      content,
      revision,
      history: history.filter((r) => r.n !== row.revision),
      approval: listing.approval,
      freshness: listing.freshness,
      status: listing.status,
      files: content.files.map((path) => ({ path, change: byPath.get(path) ?? null })),
      threads: [...threads.filter((t) => isOpen(t.phase.kind)), ...threads.filter((t) => !isOpen(t.phase.kind))],
      dives: [],
      lastDive: this.#ctx.store.lastDiveN(id),
      chains: this.#host.chains.views(
        chains,
        itemId,
        this.#host.rounds.statuses(review, chains),
        (chain) => this.#host.asks.view(review, chain),
        (chain) => (touched.get(chain) ?? []).map(titled),
      ).map((c) => this.#origin(id, { ...c, expected: { ...c.expected!, comparison: digest(live.git) } })),
      changedFor,
    });
  }
}
