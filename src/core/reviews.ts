import { guidance, type Advice, type AdviceResult } from "./reading";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plan, ReviewGuide } from "./planning";
import type { HomeReviews, V1Archive } from "./home";
import {
  type PlannedReview,
  fail,
  reason,
  ok,
  REF_PATTERN,
  type AgentContext,
  type BlobHash,
  type ChainFrom,
  type ChainN,
  type ChangedFor,
  type ChapterView,
  type CommitInput,
  type CommitResult,
  type EditorFiles,
  type FileChange,
  type FileDiff,
  type WorkspaceMark,
  type FileView,
  type ImportInput,
  type ImportResult,
  type ItemContent,
  type ItemId,
  type ItemRevision,
  type ItemView,
  type NewReviewInput,
  type NewReviewResult,
  type PullResult,
  type ReplyResult,
  type RepoInfo,
  type Result,
  type ReviewId,
  type ReviewListing,
  type ReviewSummary,
  type ReviewView,
  type UserAction,
  type StartResult,
  type StoredImage,
  type ThreadId,
  type ThreadN,
  type SessionActivity,
  type Shown,
  type ShownThread,
} from "./types";
import { ReviewSessions } from "./bridge/registry";
import type { SessionControl } from "./bridge/session";
import { Asks } from "./asks";
import { Conversations, type Said } from "./learning/conversation";
import type { ChatAction } from "./learning/chat";
import { Learn } from "./learning/learn";
import type { Starter } from "./learning/session";
import { Adaptations } from "./adaptation/adaptations";
import { emptyFolder, privateRuns } from "./adaptation/runs";
import type { AdaptStand, ItemFacts } from "./adaptation/types";
import { SourceCache } from "./learning/source";
import type { LearnAction, LearnN, LearnStart, LearnView, PrivateSessions, Words } from "./learning/types";
import { Chains } from "./chains";
import { locateEvidence } from "./evidence";
import { Coverage, decisionToken } from "./coverage";
import { beforeApproval, type ApprovalUndo } from "./decisions/undo";
import type { FixAccepted, FixPreview } from "./decisions/fixes";
import { changesSinceApproval } from "./history/inspection";
import { scanImpacts } from "./history/impacts";
import type { ImportIndex, ChangeHistory, HistoryQuery } from "./history/types";
import { pendingToken } from "./coordination/delivery";
import type { CoordinationAction, ReplyOutcome } from "./coordination/types";
import type { Source } from "./decisions/editor";
import { agentSetup, retryProblem, sessionBusy, withCurrentWriters } from "./bridge/choices";
import { fileIdentity } from "./decisions/ranges";
import type { Project, ProjectInput } from "./verification/projects";
import type { SetupModel, SetupRun } from "./verification/suggest";
import type { Completion, Verification, VerificationAction } from "./verification";
import { SETTLED_REFUSAL } from "./conversation";
import { fingerprint } from "./git";
import { CLOSED_BEFORE_START } from "./lanes";
import { ALLOWED_WHEN_SETTLED, isOpen, commentedItems, mergedIntoBase, readingPath, tally } from "./machines";
import { type UiPrefs, type UiPrefsPatch } from "./prefs";
import { Rounds } from "./rounds";
import type { ProjectRow, ThreadRow } from "./store";
import { voiceIssues } from "./voice";
import { imagesOf } from "./workingCopy";
import { type ReviewsEvent, type ReviewsOptions, ReviewContext } from "./review/context";
import { syncOf, standOf, titlesOf, contentsOf, underWay, ReviewReadings } from "./review/readings";
import { TITLE_MAX, projectIdOf, ReviewProjects } from "./review/projects";
import { type SavedDecision, ReviewCompletion } from "./review/completion";
import { ReviewSettings } from "./review/settings";
import { ReviewBlobs } from "./review/blobs";
import { SessionActions } from "./review/sessions";
import { ReviewWriters } from "./review/writers";
import { ChangePlanning } from "./review/planning";
import { ReviewHistory } from "./review/history";
import { WorkspaceMarks } from "./review/workspace";
import { ReviewFixes } from "./review/fixes";
import { ReviewFeedback } from "./review/feedback";
import { ReviewPublication } from "./review/publication";

export type { ReviewsEvent, ReviewsOptions } from "./review/context";

/** Public entry point for the server and CLI. Composes feature services, review views and user actions. */
export class Reviews {
  readonly #coverage: Coverage;
  readonly #verification: Verification;
  readonly #sessions: ReviewSessions;
  /** The committed files private questions and Learn read, in a folder beside the database that may be deleted. */
  readonly #source: SourceCache;
  readonly #recentApprovals = new Map<ReviewId, ApprovalUndo>();
  /** The user's comment chains. */
  readonly #chains: Chains;
  /** The rounds that take the chains' requests to the review's author, and the poller that reads the author. */
  readonly #rounds: Rounds;
  /** The Asks a chain's own thread answers, and the poller that reads those threads. */
  readonly #asks: Asks;
  readonly #conversations: Conversations;
  readonly #learn: Learn;
  /** Suggested wording after a saved writing preference. Private runtime only. */
  readonly #adapt: Adaptations;
  readonly #ctx: ReviewContext;
  readonly #reads: ReviewReadings;
  readonly #settings: ReviewSettings;
  readonly #projects: ReviewProjects;
  readonly #blobs: ReviewBlobs;
  readonly #sessionActions: SessionActions;
  readonly #writers: ReviewWriters;
  readonly #planning: ChangePlanning;
  readonly #completion: ReviewCompletion;
  readonly #history: ReviewHistory;
  readonly #workspace: WorkspaceMarks;
  readonly #fixes: ReviewFixes;
  readonly #feedback: ReviewFeedback;
  readonly #publication: ReviewPublication;

  private constructor(options: ReviewsOptions) {
    this.#ctx = new ReviewContext(options);
    this.#coverage = new Coverage(this.#ctx.git, this.#ctx.store.decisions);
    this.#verification = this.#ctx.store.openVerification((id) => this.#ctx.changed(id));
    this.#reads = new ReviewReadings(this.#ctx, this.#coverage);
    this.#settings = new ReviewSettings(this.#ctx, options.bridge);
    this.#projects = new ReviewProjects(this.#ctx, this.#settings, options.bridge);
    this.#blobs = new ReviewBlobs(this.#ctx, options.blobsDir);
    this.#sessions = new ReviewSessions({
      bridge: options.bridge, store: this.#ctx.store, closed: () => this.#ctx.closed, changed: (id) => this.#ctx.changed(id),
      writerSettings: () => {
        const { allowedWriters, modelGuidance } = this.#settings.current().settings;
        return { allowedWriters, modelGuidance };
      },
      agent: (id) => this.#settings.agent(id), at: () => this.#ctx.at(),
    });
    // Shared session dependencies for questions, learning, and review work.
    const threads = {
      store: this.#ctx.store,
      bridge: options.bridge,
      cli: options.cli ?? null,
      agentHome: options.agentHome ?? null,
      now: () => this.#ctx.now(),
      log: (line: string) => this.#ctx.log(line),
      closed: () => this.#ctx.closed,
      track: (work: Promise<void>) => this.#ctx.track(work),
      changed: (review: ReviewId) => this.#ctx.emit({ kind: "review", review }),
      shown: (thread: ShownThread, shown: Shown) => this.#ctx.shown(thread, shown),
      start: (async (review, project, input): Promise<StartResult> => {
        // A question, Learn or suggestion names the folder of its committed files. A checkout never stands in for it.
        const reads = input.source?.role === "question" || input.source?.role === "learn" || input.source?.role === "suggest";
        if (reads && input.cwd === undefined) return { kind: "failed", error: "A read-only question needs the committed files, and has none." };
        const cwd = input.cwd ?? await this.#ctx.git.checkoutOf(project.repoPath, review.tip) ?? project.repoPath;
        return this.#sessions.start(review.id, { ...input, cwd });
      }) satisfies Starter,
    };
    this.#source = new SourceCache({ dir: join(dirname(options.dbPath), "source"), now: () => this.#ctx.now(), log: threads.log });
    this.#chains = new Chains({
      store: this.#ctx.store,
      now: () => this.#ctx.now(),
      changed: (review) => this.#ctx.emit({ kind: "review", review }),
      tip: (review, project) => this.#reads.liveOf(review, project, true),
      item: (review, item) => this.#reads.itemContent(review, item),
    });
    this.#rounds = new Rounds({
      guidance: id => {
        const review = this.#ctx.store.review(id);
        return review ? guidance(this.#settings.current().settings, review.projectId) : "";
      },
      managed: this.#sessions,
      store: this.#ctx.store,
      bridge: options.bridge,
      cli: options.cli ?? null,
      agentHome: options.agentHome ?? null,
      now: () => this.#ctx.now(),
      log: (line) => this.#ctx.log(line),
      closed: () => this.#ctx.closed,
      track: (work) => this.#ctx.track(work),
      changed: (review) => this.#ctx.changed(review),
      tip: (review, project) => this.#reads.liveOf(review, project, true),
      sync: async (review, project) => {
        const live = await this.#reads.liveOf(review, project, true);
        return { git: live.git, work: await this.#reads.syncWork(review.id, project, live, this.#reads.items(review.id)), tipCheckout: live.tipCheckout };
      },
      tighten: (review) => this.#reads.tightenWork(review.id, this.#reads.items(review.id)),
      start: threads.start,
      shown: (thread, shown) => this.#ctx.shown(thread, shown),
    });
    const sessions: PrivateSessions = {
      agent: (role, id) => role === "suggest" ? ok(this.#settings.textAgent(id)) : this.#settings.agent(id),
      questionSession: (id, thread) => this.#sessions.questionSession(id, thread),
      final: (thread, id) => this.#sessions.final(id, thread),
      send: (id, thread, message) => this.#sessions.send(id, thread, message),
      stop: (id, thread) => this.#sessions.stop(id, thread),
      source: (request) => this.#source.prepare(request),
      citations: async (id, source, answer) => {
        const found = this.#ctx.found(id);
        return found ? this.#source.citations(found.project.repoPath, source, answer) : [];
      },
    };
    const privateHost = {
      ...sessions,
      tip: (review: ReviewSummary, project: ProjectRow) => this.#reads.liveOf(review, project, true),
    };
    this.#asks = new Asks({ ...threads, item: (review, item) => this.#reads.itemContent(review, item),
      private: privateHost,
    });
    this.#conversations = new Conversations({ chains: this.#chains, asks: this.#asks, chain: (id, n) => this.#ctx.store.chain(id, n) });
    this.#learn = new Learn({ ...threads, git: this.#ctx.git, sessions, item: (id, item) => this.#reads.itemContent(id, item), tip: privateHost.tip });
    // Read-only, light text model, in an empty folder: rewording needs no code. It never writes an item, a mark or an approval.
    this.#adapt = new Adaptations({
      runs: privateRuns({ ...threads, sessions, found: (id) => this.#ctx.found(id), changed: (id) => this.#ctx.emit({ kind: "review", review: id }) }),
      facts: (id) => this.#adaptFacts(id),
      tip: async (id) => {
        const found = this.#ctx.found(id);
        if (found === null || found.review.settledAt !== null) return null;
        const live = await this.#reads.liveOf(found.review, found.project, true);
        return live.git.kind === "ok" ? live.git.tipSha : null;
      },
      folder: emptyFolder,
      changed: (id) => this.#ctx.emit({ kind: "review", review: id }),
      track: (work) => this.#ctx.track(work),
      closed: () => this.#ctx.closed,
      now: () => this.#ctx.at(),
      log: (line) => this.#ctx.log(line),
    });
    this.#sessionActions = new SessionActions(this.#ctx, this.#sessions, this.#rounds);
    this.#writers = new ReviewWriters(this.#ctx, this.#reads, {
      settings: this.#settings,
      projects: this.#projects,
      rounds: this.#rounds,
      sessions: this.#sessions,
      command: { cli: options.cli, agentHome: options.agentHome },
    });
    this.#planning = new ChangePlanning(this.#ctx, this.#reads, {
      settings: this.#settings,
      source: this.#source,
      rounds: this.#rounds,
      sessions: this.#sessions,
      view: (id) => this.view(id),
    });
    this.#completion = new ReviewCompletion(this.#ctx, this.#reads, {
      settings: this.#settings,
      sessions: this.#sessions,
      verification: this.#verification,
      readView: (id) => this.#view(id),
      forgetApproval: (id) => this.#recentApprovals.delete(id),
    });
    this.#history = new ReviewHistory(this.#ctx, this.#reads, id => this.view(id));
    this.#workspace = new WorkspaceMarks(this.#ctx, this.#reads, this.#coverage);
    this.#fixes = new ReviewFixes(this.#ctx, this.#reads, {
      coverage: this.#coverage,
      rounds: this.#rounds,
      asks: this.#asks,
    });
    this.#feedback = new ReviewFeedback(this.#ctx, this.#reads, {
      rounds: this.#rounds,
      asks: this.#asks,
      chains: this.#chains,
      learn: this.#learn,
      conversations: this.#conversations,
    });
    this.#publication = new ReviewPublication(this.#ctx, this.#reads, {
      projects: this.#projects,
      blobs: this.#blobs,
      rounds: this.#rounds,
      asks: this.#asks,
      chains: this.#chains,
    });
  }

  static open(options: ReviewsOptions): Reviews {
    mkdirSync(options.blobsDir, { recursive: true });
    const service = new Reviews(options);
    for (const row of service.#ctx.store.threadsInState("starting")) service.#ctx.store.updateThread(row.review, row.n, { state: "start_failed", error: CLOSED_BEFORE_START });
    // A thread closed while it was starting is such a start too. Every answer T3 gives is written down as an id or an
    // error, so a closed row with neither never had one. It stays closed, and the note shows once the user reopens it.
    for (const row of service.#ctx.store.threadsInState("closed")) {
      if (row.threadId === null && row.error === null) service.#ctx.store.updateThread(row.review, row.n, { error: CLOSED_BEFORE_START });
    }
    service.#rounds.reopen();
    service.#asks.reopen();
    service.#learn.reopen();
    service.#ctx.track(service.#source.sweep().catch((e: unknown) => service.#ctx.log(`old source copies weren't cleared: ${reason(e)}`)));
    return service;
  }

  close(): Promise<void> {
    if (this.#ctx.closed) return this.#verification.close();
    this.#ctx.close();
    const ended = Promise.all([this.#verification.close(), this.#projects.close(), this.#source.close(), this.#planning.close()]).then(() => {});
    this.#ctx.store.close();
    return ended;
  }

  async home(archive?: V1Archive): Promise<Result<HomeReviews>> {
    const list = await this.list({ includeCheckout: true });
    if (!list.ok) return list;
    if (!archive) return ok({ reviews: list.data });
    const decisions = this.#ctx.store.v1Resolutions();
    const reviews = archive.reviews.flatMap(review => {
      const decision = decisions.get(review.id);
      if (decision?.replacement) return [];
      return [decision ? { ...review, settledAt: decision.settledAt } : review];
    });
    return ok({ reviews: list.data, legacy: { ...archive, reviews } });
  }

  settleV1(source: ReviewId): Result<null> {
    this.#ctx.store.resolveV1(source, this.#ctx.at(), null);
    this.#ctx.emit({ kind: "reviews" });
    return ok(null);
  }

  async list({ includeCheckout = false }: { includeCheckout?: boolean } = {}): Promise<Result<ReviewListing[]>> {
    const listings: ReviewListing[] = [];
    for (const review of this.#ctx.store.reviews()) {
      const listing = await this.#listing(review, includeCheckout);
      if (listing !== null) listings.push(listing);
    }
    return ok(listings.sort((a, b) => (a.activeAt < b.activeAt ? 1 : a.activeAt > b.activeAt ? -1 : 0)));
  }

  async #listing(review: ReviewSummary, includeCheckout: boolean): Promise<ReviewListing | null> {
    const project = this.#ctx.store.project(review.projectId);
    if (project === null) return null;
    const live = await this.#reads.liveUnlessSettled(review, project);
    const items = this.#reads.items(review.id);
    const threads = await this.#reads.threads(review.id, project.repoPath, live, true);
    const listings = await this.#reads.listings(review.id, project.repoPath, live, items, threads, commentedItems(this.#ctx.store.itemChainStands(review.id)));
    const moments = [review.createdAt, this.#ctx.store.latestRevisionAt(review.id), ...threads.map((t) => t.row.activeAt), ...[...this.#ctx.store.verdicts(review.id).values()].map((v) => v.at)];
    const counts = tally(listings);
    const sessions = this.#sessions.list(review.id);
    const busy = sessions?.filter(sessionBusy);
    return {
      ...review,
      ...(busy && { activity: { active: busy.length, waiting: busy.filter((s) => s.pending || s.status === "unreachable").length } }),
      projectName: project.name,
      ...(includeCheckout && {
        checkoutPath: this.#ctx.store.local<{ checkout?: string }>(review.id, "settings", "plan")?.checkout ?? project.repoPath,
      }),
      tally: counts,
      threads: { open: threads.filter(underWay).length, failed: threads.filter((t) => t.phase.kind === "start_failed").length },
      generating: items.length === 0 && (sessions?.some((s) => s.role === "writer")
        ? !!busy?.some((s) => s.role === "writer") : threads.some((t) => underWay(t) && t.row.purpose === "generate")),
      merged: mergedIntoBase(review.settledAt !== null, live.git, counts),
      activeAt: moments.reduce<string>((latest, at) => (at !== null && at > latest ? at : latest), review.createdAt),
    };
  }

  #origin<T extends { n: ChainN }>(id: ReviewId, row: T): T {
    const origin = this.#chains.origin(id, row.n);
    return origin ? { ...row, origin } : row;
  }

  view(id: ReviewId): Promise<Result<ReviewView>> {
    return this.#ctx.consistent(id, () => this.#view(id));
  }

  async #view(id: ReviewId): Promise<Result<ReviewView>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    const { review, project } = found;
    if (review.settledAt === null) this.#reads.watch(id);
    const live = await this.#reads.liveUnlessSettled(review, project);
    const items = this.#reads.items(id);
    const threads = await this.#reads.threads(id, project.repoPath, live);
    const chains = this.#ctx.store.reviewChains(id);
    const listings = await this.#reads.listings(id, project.repoPath, live, items, threads, commentedItems(chains.flatMap(standOf)));

    const covers = new Map<string, ItemId[]>();
    for (const { row, content } of items) for (const path of content.files) (covers.get(path) ?? covers.set(path, []).get(path)!).push(row.id);
    const chapterOf = new Map(items.map(({ row, content }) => [row.id, content.chapter]));
    const coverage = await this.#coverage.files(project.repoPath, id, live, items, this.#ctx.store.workspace(id));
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
    const toSync = syncOf(items, listings, live);
    const titles = titlesOf(items);
    const statuses = this.#rounds.statuses(review, chains);
    const agent = this.#settings.agent(id);
    const runState = review.settledAt === null && this.#verification.hasRuns(id)
      ? await this.#verification.view(this.#completion.target(review, live, project)).catch(() => null) : null;
    const { impacts, notes: impactNotes } = await scanImpacts(this.#ctx.store, this.#ctx.git, project.repoPath, id, live, listings);
    const sessions = this.#sessions.list(id);
    const coordination = withCurrentWriters(this.#rounds.coordination(id), sessions);
    const attention: Array<NonNullable<ReviewView["attention"]>[number]> = [];
    for (const chain of chains) {
      if (!chain.facts.entries.some(e => e.kind === "ask")) continue;
      const clarification = this.#asks.clarification(chain);
      if (!clarification) continue;
      const reply = chain.facts.entries.find(e => e.seq === clarification.reply);
      const text = reply?.text.trim().replace(/\s+/g, " ") ?? "";
      attention.push({
        id: "clarify/" + chain.n + "/" + clarification.reply, kind: "question", chain: chain.n,
        title: "A clarification needs your reply",
        detail: text.length > 180 ? text.slice(0, 179) + "…" : text,
        ...(chain.anchor.kind !== "review" && !chain.goneAt ? { item: chain.anchor.item } : {}),
        at: reply?.at ?? chain.createdAt,
      });
    }
    const setup = !review.settledAt
      ? agentSetup(this.#ctx.store, id, live.git, agent.ok ? agent.data : null, sessions, coordination) : undefined;
    const heldSessions = coordination?.leases.filter(l => l.session === id && l.state === "unknown") ?? [];
    if (setup?.retry && !(setup.retry.blocked && heldSessions.length)) attention.push({
      target: { kind: "agent" },
      id: "writer/" + setup.retry.thread + "/" + setup.token, kind: "request", title: "The review writer needs you",
      detail: setup.retry.blocked ?? setup.retry.reason, at: this.#ctx.store.thread(id, setup.retry.thread)?.activeAt ?? review.createdAt,
    });
    const unknown = heldSessions.length ? this.#ctx.store.coordination.sessions().filter(s => s.review === id && s.state === "unknown") : [];
    const releaseKeys = new Set<string>();
    for (const held of heldSessions) {
      const thread = unknown.find(s => s.id === held.holder.id)?.thread;
      const session = thread ? sessions.find(s => s.key === this.#sessions.key(id, thread)) : undefined;
      if (session) releaseKeys.add(session.key);
      attention.push({
        id: "release/" + held.holder.id, kind: "request", title: "Check this session",
        target: { kind: "release", operation: held.holder.id, sessionKey: session?.key },
        detail: session?.error ? session.title + " · " + session.error
          : "A writer may still have access to this checkout. Check that it stopped, then release it in Activity.",
        at: held.since,
      });
    }
    for (const s of sessions) {
      // A terminal failure is recorded in Activity. Any work still owed has its own assignment
      // or unanswered conversation. Historical failures must not permanently block a resolved review.
      if (!s.pending && !(s.status === "unreachable" && s.agent?.access !== "read-only" && !releaseKeys.has(s.key))) continue;
      attention.push({
        id: "session/" + s.key + "/" + s.at, kind: "request", title: s.pending ? "Session needs a response" : "Check this session",
        target: { kind: "session", key: s.key },
        detail: s.title + (s.error ? " · " + s.error : ""), at: s.at,
      });
    }
    for (const a of coordination?.assignments ?? []) {
      if (!["held", "unknown", "unsent", "attention"].includes(a.state) && coordination?.writers[a.id] !== "blocked") continue;
      const thread = a.attempts.at(-1)?.thread;
      if (thread != null && sessions.some(s => s.thread === thread && s.pending)) continue;
      attention.push({
        id: `assignment/${a.id}/${a.state}/${a.attempts.length}`, kind: "assignment",
        target: { kind: "assignment", id: a.id },
        title: a.hold?.kind === "conflict" ? "Conflicting requests" : "An assignment needs you",
        detail: a.hold?.message ?? a.problem ?? "Open Activity to review the request.",
        at: a.hold?.createdAt ?? a.endedAt ?? a.attempts.at(-1)?.startedAt ?? a.createdAt,
      });
    }
    for (const t of runState?.tests ?? []) {
      if (!t.offered || !t.run || t.run.outcome === "running" || (!t.stale.length && t.run.outcome === "passed")) continue;
      attention.push({
        id: "test/" + t.run.id + "/" + t.stale.join("-"), kind: "test",
        title: t.stale.length ? "Tests need another run" : "Tests didn’t pass",
        detail: t.plan, at: t.run.finishedAt ?? t.run.startedAt,
      });
    }
    if (runState?.service?.state.kind === "failed") {
      const s = runState.service;
      attention.push({ id: "service/" + s.run, kind: "test", title: "Application stopped", detail: runState.service.state.reason, at: runState.service.state.at });
    }
    for (const f of files) if (f.coverage?.changed) {
      attention.push({
        id: `file/${f.path}/${f.fingerprint}`, kind: "changed", title: "Changed since approval",
        detail: f.path, item: f.items.find((id) => listings.some((i) => i.id === id && i.approval.state === "stale")),
        at: f.coverage.reviewedAt ?? review.createdAt,
      });
    }
    // The overview's chains list the items their commits touched, which git is asked for only when the review has one.
    const whole = chains.some((chain) => chain.anchor.kind === "review") ? (await this.#reads.touched(id, project.repoPath, live, items, chains)).touched : new Map<ChainN, readonly ItemId[]>();
    const orchestrator = this.#settings.orchestrator(id);
    const planning = this.#ctx.store.openRequests(id) ? this.#planning.planningState(id) : null;
    const view: ReviewView = {
      review,
      project: { id: project.id, name: project.name, repoPath: project.repoPath },
      ...({
        ...(orchestrator?.ok && { orchestrator: orchestrator.data }),
        ...(planning && { batchPlanning: planning }),
        privateRuntime: true, sessions, agentSetup: setup, batchToken: pendingToken(id, live, chains), ...(agent.ok ? { agent: agent.data } : {}), learning: this.#learn.list(review, live), chats: this.#learn.chats(review),
      }),
      adaptation: {
        stand: this.#adapt.stand(id),
        suggestions: this.#adapt.suggestions(id).filter(s => this.#settings.current().settings.insights?.some(entry => entry.at === s.insight)),
      },
      ownership: this.#ctx.store.local<"mine" | "peer">(id, "settings", "ownership") ?? "mine",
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
      guide: this.#ctx.store.local<ReviewGuide>(id, "settings", "guide") ?? undefined,
      files,
      threads: this.#reads.threadViews(review, threads),
      tally: tally(listings),
      tipCheckout: live.tipCheckout,
      rounds: this.#rounds.view(review, chains, statuses, titles, (chain) => this.#asks.status(review, chain)),
      chains: this.#chains.views(
        chains,
        null,
        statuses,
        (chain) => this.#asks.view(review, chain),
        (chain) => (whole.get(chain) ?? []).map((item) => ({ id: item, title: titles.get(item) ?? item })),
      ).map((c) => this.#origin(id, c)),
      itemChains: this.#chains.listed(chains, statuses, (chain) => this.#asks.view(review, chain), contentsOf(items)).map((c) => this.#origin(id, c)),
      sync: { behind: toSync.behind.length, uncovered: toSync.uncovered.length, round: this.#rounds.chore(review, "sync") },
      tighten: this.#rounds.chore(review, "tighten"),
    };
    // Reuse the snapshot already read for the overview. Only the dedicated
    // Finish path rechecks Git and issues a token or returns private text.
    if (runState && live.git.kind === "ok") {
      const saved = this.#ctx.store.local<SavedDecision>(id, "settings", "completed");
      if (saved?.token && saved.token === this.#completion.decisionState(view, runState, live.git).token)
        return ok({ ...view, completedAt: saved.at });
    }
    return ok(view);
  }

  item(id: ReviewId, itemId: ItemId): Promise<Result<ItemView>> {
    return this.#ctx.consistent(id, () => this.#item(id, itemId));
  }

  /**
   * Suggests wording for a few unread items after the reviewer saved a writing preference. Only a preference already
   * stored in settings is used, found by when it was saved; the window can't send words of its own.
   */
  async adaptWriting(id: ReviewId, at: number, open: ItemId | null): Promise<Result<AdaptStand>> {
    const found = this.#ctx.found(id);
    if (found === null) return this.#ctx.missing(id);
    if (found.review.settledAt !== null) return fail("invalid_action", "This review is settled.");
    const insight = (this.#settings.current().settings.insights ?? []).findLast((one) => one.at === at && one.scope === "writing");
    if (insight === undefined) return fail("not_found", "No saved writing preference matches.");
    return ok(await this.#adapt.request({ review: id, insight, open }));
  }

  /** The window opened an item: it is never reworded in this session. Held in memory for that guard only. */
  adaptSeen(id: ReviewId, item: ItemId): void {
    this.#adapt.seen(id, item);
  }

  adaptDismiss(id: ReviewId, item: ItemId): Result<null> {
    if (this.#ctx.found(id) === null) return this.#ctx.missing(id);
    this.#adapt.dismiss(id, item);
    return ok(null);
  }

  /**
   * What adaptation may know of each item. Anything of the reviewer's on an item counts as an anchor: a chain, a thread,
   * a dive, a private note or a Learn document. An item without a listing is treated as taken.
   */
  async #adaptFacts(id: ReviewId): Promise<ItemFacts[] | null> {
    const found = this.#ctx.found(id);
    if (found === null || found.review.settledAt !== null) return null;
    const { review, project } = found;
    const live = await this.#reads.liveOf(review, project, true);
    const items = this.#reads.items(id);
    const threads = await this.#reads.threads(id, project.repoPath, live);
    const chains = this.#ctx.store.reviewChains(id);
    const listings = new Map((await this.#reads.listings(id, project.repoPath, live, items, threads, commentedItems(chains.flatMap(standOf)))).map((one) => [one.id, one]));
    const marks = this.#ctx.store.workspace(id);
    const read = new Set(marks.flatMap((m) => (m.kind === "read" && m.value ? [m.item] : [])));
    const anchored = new Set<ItemId>([
      ...marks.flatMap((m) => (m.kind === "note" && (m.value.trim() !== "" || (m.notes?.length ?? 0) > 0) ? [m.item] : [])),
      ...chains.flatMap((chain) => (chain.anchor.kind === "review" ? [] : [chain.anchor.item])),
      ...this.#learn.list(review, null).flatMap((doc) => (doc.source.about.kind === "review" ? [] : [doc.source.about.item])),
    ]);
    return items.map(({ row, content }) => {
      const listing = listings.get(row.id);
      return {
        id: row.id, revision: row.revision, summary: content.summary, ...(content.story ? { story: content.story } : {}),
        read: read.has(row.id),
        approved: listing === undefined || listing.approval.state !== "none",
        anchored: listing === undefined || anchored.has(row.id) || listing.commented || listing.threads.length > 0 || listing.dive !== null,
        current: listing?.freshness === "current",
      };
    });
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
    const [listing] = await this.#reads.listings(id, project.repoPath, live, [{ row, content }], all, commentedItems(chains.flatMap(standOf)));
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
          (blob, path) => this.#coverage.citedSource(project.repoPath, live, path, blob)),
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
      chains: this.#chains.views(
        chains,
        itemId,
        this.#rounds.statuses(review, chains),
        (chain) => this.#asks.view(review, chain),
        (chain) => (touched.get(chain) ?? []).map(titled),
      ).map((c) => this.#origin(id, c)),
      changedFor,
    });
  }

  pollRounds(): Promise<void> {
    return this.#rounds.poll();
  }

  /** Refresh session outcomes before letting a pending plan dispatch work. */
  async pollAsks(): Promise<void> {
    await Promise.all([this.#asks.poll(), this.#learn.poll(), this.#sessions.poll(), this.#adapt.poll()]);
    await this.#planning.poll();
  }

  /**
   * The user's actions on one review run one at a time, in the order they arrive. Some wait on git before they write, and one
   * that overtook another there would write over what the other was about to decide. A `check` writes nothing, so it
   * runs at once and waits in no queue, and a slow git never keeps a write waiting behind it.
   */
  async act(id: ReviewId, action: UserAction): Promise<Result<ReviewView>> {
    const run = async () => {
      const found = this.#ctx.found(id);
      return found === null ? this.#ctx.missing(id) : this.#act(found.review, found.project, action);
    };
    const done = await (action.kind === "check" ? run() : this.#ctx.inTurn(id, run));
    if (!done.ok) return done;
    const view = await this.view(id);
    if (!view.ok || !done.data) return view;
    if ("restored" in done.data) return ok({ ...view.data, fixAccepted: done.data });
    const { item, expected } = done.data;
    return view.data.items.some(i => i.id === item && i.decisionToken === expected && i.approval.state === "approved")
      ? ok({ ...view.data, justApproved: { item, expected } }) : view;
  }

  async #act(review: ReviewSummary, project: ProjectRow, action: UserAction): Promise<Result<null | ApprovalUndo | FixAccepted>> {
    const id = review.id;
    const threadRow = (n: ThreadN): ThreadRow | null => this.#ctx.store.thread(id, n);
    const noThread = (n: ThreadN) => fail("not_found", `review ${id} has no thread ${n}`);
    if (review.settledAt !== null && !ALLOWED_WHEN_SETTLED[action.kind]) return fail("invalid_action", SETTLED_REFUSAL);
    if (this.#ctx.store.local(id, "settings", "ownership") === "peer" && action.kind === "request_chain")
      return fail("invalid_action", "Draft feedback for the author instead of editing this branch.");
    switch (action.kind) {
      case "approve": {
        const row = this.#ctx.store.item(id, action.item);
        if (row === null) return fail("not_found", `review ${id} has no item ${action.item}`);
        const live = await this.#reads.liveOf(review, project, true);
        if (live.git.kind !== "ok" || !live.tipBlobs) return fail("git_unavailable", "Reopen the comparison before approving this change.");
        const comparison = live.git;
        // The older external client did not send a token. The private app always requires one.
        const sequence = this.#ctx.store.decisions.sequence(id, "item", row.id);
        if ((action.expected !== decisionToken(live, row, sequence))) {
          this.#ctx.changed(id);
          return fail("invalid_action", "The item or its code changed. Review the current version before approving.");
        }
        const content = this.#reads.content(id, row);
        const rev = fingerprint(content.files, live.tipBlobs);
        {
          const threads = await this.#reads.threads(id, project.repoPath, live, true);
          const [listing] = await this.#reads.listings(id, project.repoPath, live, [{ row, content }], threads, new Set());
          if (action.confirmed !== listing?.reviewCheck?.token)
            return fail("invalid_action", "Check the questions and current code on this item before approving.");
        }
        const evidence = await this.#coverage.approve(project.repoPath, id, live, { row, content }).catch(() => null);
        if (!evidence) return fail("git_unavailable", "Couldn't verify the code for this item. Refresh the comparison and try again.");
        if (!await this.#reads.stillCurrent(review, project, live) || this.#ctx.store.item(id, action.item)?.revision !== row.revision ||
          this.#ctx.store.decisions.sequence(id, "item", row.id) !== sequence)
          return fail("invalid_action", "The review changed while you were approving it. Check the latest version.");
        const questions: ChainN[] = [];
        for (const chain of this.#ctx.store.reviewChains(id)) {
          if (chain.anchor.kind === "review" || chain.anchor.item !== row.id || chain.goneAt || chain.facts.approvedAt) continue;
          const entries = chain.facts.entries;
          const reply = entries.at(-1);
          if (this.#asks.clarification(chain))
            return fail("invalid_action", "Reply to the clarification on this item or resolve it before approving.");
          if (entries.some((entry) => entry.kind === "request"))
            return fail("invalid_action", "Resolve the change request on this item before approving it.");
          if (entries.some((entry) => entry.kind === "ask")) {
            if (this.#asks.status(review, chain)?.kind !== "answered" || reply?.kind !== "reply" || reply.by.kind !== "ask")
              return fail("invalid_action", "A question on this item is still waiting for an answer.");
            questions.push(chain.n);
          }
        }
        const at = this.#ctx.at();
        const restore = action.advance
          ? beforeApproval(this.#ctx.store, id, comparison, evidence.decision, evidence.files, questions, at) : null;
        this.#ctx.store.transaction(() => {
          this.#ctx.store.setVerdict(id, action.item, rev, at);
          this.#ctx.store.decisions.record(id, comparison, at, { ...evidence.decision, ...(action.confirmed && { confirmed: action.confirmed }) });
          for (const file of evidence.files) this.#ctx.store.decisions.record(id, comparison, at, file);
          for (const n of questions) this.#ctx.store.setChainApproved(id, n, at);
          // Approving says the user is done with the item, so its threads are done with too.
          for (const t of this.#ctx.store.threads(id)) {
            if (t.item === action.item && t.state !== "closed") this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
          }
        });
        const undo = restore?.(decisionToken(live, row, this.#ctx.store.decisions.sequence(id, "item", row.id))!) ?? null;
        for (const [reviewId, previous] of this.#recentApprovals) if (previous.expires < Date.now()) this.#recentApprovals.delete(reviewId);
        if (undo) this.#recentApprovals.set(id, undo);
        this.#ctx.changed(id);
        return ok(undo);
      }
      case "unapprove": {
        {
          const live = await this.#reads.liveOf(review, project, true);
          const row = this.#ctx.store.item(id, action.item);
          const sequence = this.#ctx.store.decisions.sequence(id, "item", action.item);
          if (!row || !action.expected || action.expected !== decisionToken(live, row, sequence)) {
            this.#ctx.changed(id);
            return fail("invalid_action", "This decision or the code has changed. Check the current item before reopening it.");
          }
        }
        if (action.restore) {
          const undo = this.#recentApprovals.get(id);
          if (!undo || undo.item !== action.item || undo.expected !== action.expected || !this.#ctx.store.transaction(() => undo.restore(this.#ctx.at())))
            return fail("invalid_action", "The quick undo is no longer available. Open the item to check the latest decisions. Nothing was changed.");
          this.#recentApprovals.delete(id);
          this.#ctx.changed(id);
          return ok(null);
        }
        const previous = this.#ctx.store.decisions.item(id, action.item);
        this.#ctx.store.transaction(() => {
          this.#ctx.store.clearVerdict(id, action.item);
          if (previous) this.#ctx.store.decisions.record(id, previous.comparison, this.#ctx.at(), {
            kind: "item", item: action.item, revision: previous.revision, bindings: previous.bindings, approved: false,
          });
        });
        this.#ctx.changed(id);
        return ok(null);
      }
      case "retry_start": {
        const row = threadRow(action.thread);
        if (row === null) return noThread(action.thread);
        if (row.purpose !== "generate" || row.item !== null) return fail("invalid_action", "Only a review writer can be restarted.");
        if (row.state !== "start_failed") return fail("invalid_action", "Only a thread that failed to start can be started again.");
        const live = await this.#reads.liveOf(review, project, true);
        if (live.git.kind !== "ok") return fail("git_unavailable", live.git.reason);
        const conflict = retryProblem(this.#ctx.store, id, row, live.git);
        if (conflict) return fail("invalid_action", conflict);
        if (this.#ctx.store.items(id).length) return fail("invalid_action", "The review already has items. Continue from the overview.");
        this.#ctx.store.updateThread(id, row.n, { state: "starting", error: null, startSha: live.git.tipSha, activeAt: this.#ctx.at() });
        this.#writers.launch(id, row.n);
        this.#ctx.changed(id);
        return ok(null);
      }
      case "close_thread": {
        const row = threadRow(action.thread);
        if (row === null) return noThread(action.thread);
        if (row.state !== "closed") this.#ctx.store.updateThread(id, row.n, { state: "closed", closedAt: this.#ctx.at() });
        this.#ctx.changed(id);
        return ok(null);
      }
      case "reopen_thread": {
        const row = threadRow(action.thread);
        if (row === null) return noThread(action.thread);
        // Removing an item closes its threads for good, and only a page that is out of date still offers one for reopening.
        if (row.item !== null && this.#ctx.store.item(id, row.item) === null) return fail("invalid_action", `Thread ${row.n}'s item was removed, so it can't be reopened.`);
        // It goes back to what it was. That is started when T3 has a thread for it, starting while its start still waits
        // on T3, and otherwise a start that failed. A start in flight must not read as failed, since Retry would then
        // ask T3 for a second thread.
        const was = row.threadId !== null ? "started" : this.#writers.isStarting(id, row.n) ? "starting" : "start_failed";
        if (row.state === "closed") this.#ctx.store.updateThread(id, row.n, { state: was, closedAt: null });
        this.#ctx.changed(id);
        return ok(null);
      }
      case "check": {
        if (review.settledAt === null) await this.#reads.liveOf(review, project, true);
        return ok(null);
      }
      case "set_refs": {
        for (const ref of [action.base, action.tip]) {
          if (!REF_PATTERN.test(ref)) return fail("usage", `"${ref}" is not a branch, tag or commit name the app can use`);
        }
        const state = await this.#ctx.git.state(project.repoPath, action.base, action.tip);
        if (state.kind !== "ok") return fail("git_unavailable", state.reason);
        this.#ctx.store.updateReview(id, { base: action.base, tip: action.tip });
        this.#reads.invalidate(id);
        this.#ctx.changed(id);
        return ok(null);
      }
      case "rename": {
        const title = action.title.trim();
        if (title === "" || title.length > TITLE_MAX) return fail("usage", `a review's title is 1 to ${TITLE_MAX} characters`);
        this.#ctx.store.updateReview(id, { title });
        this.#ctx.changed(id);
        return ok(null);
      }
      case "settle": {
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
        const busy = this.#rounds.coordination(id)?.assignments.some((a) => ["preparing", "dispatching", "working", "unknown"].includes(a.state));
        if (busy) return fail("invalid_action", "Stop active assignments before archiving this review.");
        if ((this.#ctx.store.coordination.sessions().some((s) => s.review === id)
          || this.#sessions.list(id).some(sessionBusy) || this.#ctx.store.threads(id).some((t) => t.state === "starting")))
          return fail("invalid_action", "A session is still active. Open Activity to finish or stop it before archiving.");
        await this.#verification.stopFor(id);
        this.#ctx.store.transaction(() => {
          this.#ctx.store.updateReview(id, { settledAt: at });
          // A thread that reads merged is stored as started, so it closes too.
          const open = this.#ctx.store.threads(id).filter((t) => t.state !== "closed");
          for (const t of open) this.#ctx.store.updateThread(id, t.n, { state: "closed", closedAt: at });
        });
        this.#ctx.changed(id);
        return ok(null);
      }
      case "request_chain": {
        const result = await this.#chains.act(review, action);
        if (result.ok) await this.#rounds.noteRequests(review, project);
        return result;
      }
      case "approve_chain": {
        // An explicit fix token accepts the shown commits and may restore the item's approval. Without one it only resolves.
        const fix = action.fix;
        if (fix === undefined) return this.#chains.act(review, action);
        if (typeof fix !== "string" || fix === "") return fail("usage", "a fix is accepted with the token its preview gave");
        return this.#fixes.acceptFix(review, project, action.chain, fix);
      }
      case "withdraw_chain":
        return this.#chains.act(review, action);
      case "send_round":
      case "retry_round":
      case "send_sync":
      case "send_tighten":
        if (this.#ctx.store.local(id, "settings", "ownership") === "peer" && (action.kind === "send_round" || action.kind === "retry_round"))
          return fail("invalid_action", "This review is read-only. Copy your proposed feedback for the author.");
        if (action.kind === "send_round") return this.#planning.planBatch(review, project, action);
        return this.#rounds.act(review, project, action);
      case "ask_chain":
      case "retry_ask":
        return this.#asks.act(review, action);
    }
  }
  /**
   * Deletes a settled review for good: every row it has, then each image its words named that no other review's words
   * name, as a row and as a file. It waits its turn behind the user's actions on the review, so a settle sent just before it
   * counts. Git and T3 are never touched, and the review's project stays.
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
        this.#recentApprovals.delete(id);
        this.#adapt.forget(id);
        const kept = named(this.#ctx.store.revisionContents(null));
        const gone = [...mine].filter((hash) => !kept.has(hash));
        for (const hash of gone) this.#ctx.store.deleteBlob(hash);
        return gone;
      });
      for (const hash of unused) this.#blobs.removeFile(hash, id);
      this.#reads.forget(id);
      this.#ctx.invalidateRead(id);
      this.#ctx.emit({ kind: "reviews" });
      return ok({ deleted: id });
    });
  }

  session(id: ReviewId, key: string) {
    return this.#sessionActions.session(id, key);
  }

  control(id: ReviewId, key: string | ThreadN, action: SessionControl) {
    return this.#sessionActions.control(id, key, action);
  }

  journal(id: ReviewId, before?: number) {
    return this.#sessionActions.journal(id, before);
  }

  activity(id: ReviewId, n: ThreadN): Promise<Result<SessionActivity>> {
    return this.#sessionActions.activity(id, n);
  }

  coordinate(id: ReviewId, action: CoordinationAction): Promise<Result<null>> {
    return this.#sessionActions.coordinate(id, action);
  }

  /** Reviews in the project a folder is in, or every review when no folder is given. */
  async listReviews(path: string | null): Promise<Result<ReviewListing[]>> {
    const all = await this.list();
    if (!all.ok || path === null) return all;
    const repo = existsSync(path) ? await this.#ctx.git.repoOf(path) : null;
    if (repo === null) return fail("not_found", `${path} is not inside a git repository`);
    const project = projectIdOf(repo.gitDir);
    return ok(all.data.filter((r) => r.projectId === project));
  }

  idle(): Promise<void> {
    return this.#ctx.idle();
  }

  subscribe(listener: (event: ReviewsEvent) => void): () => void {
    return this.#ctx.subscribe(listener);
  }

  editorFiles(id: ReviewId, itemId: ItemId): Promise<Result<EditorFiles>> {
    return this.#reads.editorFiles(id, itemId);
  }

  imports(id: ReviewId, path: string, revision: string): Promise<Result<ImportIndex>> {
    return this.#reads.imports(id, path, revision);
  }

  diff(id: ReviewId, path: string, threadN: ThreadN | null, full = false, fresh = false): Promise<Result<FileDiff>> {
    return this.#reads.diff(id, path, threadN, full, fresh);
  }

  tick(): Promise<void> {
    return this.#reads.tick();
  }

  prefs(): Result<UiPrefs> {
    return this.#settings.prefs();
  }

  setPrefs(patch: UiPrefsPatch): Result<UiPrefs> {
    return this.#settings.setPrefs(patch);
  }

  models(start = false): Promise<Result<import("./bridge/models").ModelCatalog>> {
    return this.#settings.models(start);
  }

  agentDefaults(): Result<import("./types").AgentChoice> {
    return this.#settings.agentDefaults();
  }

  setupModel(): Promise<Result<SetupModel>> {
    return this.#settings.setupModel();
  }

  projects(): Result<Project[]> {
    return this.#projects.projects();
  }

  saveProject(input: ProjectInput): Promise<Result<Project>> {
    return this.#projects.saveProject(input);
  }

  suggestSetup(path: string): Promise<Result<SetupRun>> {
    return this.#projects.suggestSetup(path);
  }

  readSetup(key: string): Promise<Result<SetupRun>> {
    return this.#projects.readSetup(key);
  }

  cancelSetup(key: string): Result<null> {
    return this.#projects.cancelSetup(key);
  }

  repo(path: string): Promise<Result<RepoInfo>> {
    return this.#projects.repo(path);
  }

  missingBlobs(hashes: readonly string[]): Result<{ readonly missing: readonly BlobHash[] }> {
    return this.#blobs.missingBlobs(hashes);
  }

  putBlob(hash: BlobHash, mime: string, bytes: Buffer): Result<{ readonly hash: BlobHash }> {
    return this.#blobs.putBlob(hash, mime, bytes);
  }

  readBlob(hash: BlobHash): { readonly mime: string; readonly bytes: Buffer } | null {
    return this.#blobs.readBlob(hash);
  }

  changeAgent(id: ReviewId, change: import("./types").AgentChange): Promise<Result<null>> {
    return this.#writers.changeAgent(id, change);
  }

  newReview(input: { title: string; base: string; tip: string; thread: ThreadId | null; path: string }): Promise<Result<NewReviewResult>> {
    return this.#writers.newReview(input);
  }

  createPlan(request: PlannedReview): Promise<Result<{ readonly review: ReviewId }>> {
    return this.#writers.createPlan(request);
  }

  createReview(input: NewReviewInput, settings?: Pick<PlannedReview, "agent" | "ownership" | "regeneratedFrom"> & { plan: Plan }): Promise<Result<{ readonly review: ReviewId }>> {
    return this.#writers.createReview(input, settings);
  }

  advice(id: ReviewId, job: Advice | { key: string }): Promise<Result<AdviceResult>> {
    return this.#planning.advice(id, job);
  }

  verify(id: ReviewId, action?: VerificationAction): Promise<Result<Completion>> {
    return this.#completion.verify(id, action);
  }

  suggestDraft(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#completion.suggestDraft(id, token);
  }

  finish(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#completion.finish(id, token);
  }

  history(id: ReviewId, query: HistoryQuery): Promise<Result<ChangeHistory>> {
    return this.#history.history(id, query);
  }

  revert(id: ReviewId, input: { path: string; commit: string; token: string }): Promise<Result<{ sha: string }>> {
    return this.#history.revert(id, input);
  }

  reassess(id: ReviewId, token: string, reopen: readonly ItemId[]): Promise<Result<null>> {
    return this.#history.reassess(id, token, reopen);
  }

  source(id: ReviewId, path: string, expected: string): Promise<Result<Source>> {
    return this.#history.source(id, path, expected);
  }

  saveSource(id: ReviewId, path: string, revision: string, text: string, subject?: string): Promise<Result<{ sha: string }>> {
    return this.#history.saveSource(id, path, revision, text, subject);
  }

  navigation(id: ReviewId): Result<Record<string, unknown>> {
    return this.#workspace.navigation(id);
  }

  saveNavigation(id: ReviewId, patch: Record<string, unknown>): Result<null> {
    return this.#workspace.saveNavigation(id, patch);
  }

  workspace(id: ReviewId): Promise<Result<WorkspaceMark[]>> {
    return this.#workspace.workspace(id);
  }

  mark(id: ReviewId, mark: WorkspaceMark): Promise<Result<WorkspaceMark>> {
    return this.#workspace.mark(id, mark);
  }

  fixPreview(id: ReviewId, chain: ChainN): Promise<Result<FixPreview>> {
    return this.#fixes.fixPreview(id, chain);
  }

  converse(id: ReviewId, from: Words & (ChainFrom | { chain: ChainN })): Promise<Result<Said>> {
    return this.#feedback.converse(id, from);
  }

  chatFile(id: ReviewId, key: string): Result<string> {
    return this.#feedback.chatFile(id, key);
  }

  chat(id: ReviewId, action: ChatAction): Promise<Result<null>> {
    return this.#feedback.chat(id, action);
  }

  openLearn(id: ReviewId, input: LearnStart): Promise<Result<{ learn: LearnN }>> {
    return this.#feedback.openLearn(id, input);
  }

  learnList(id: ReviewId): Promise<Result<LearnView[]>> {
    return this.#feedback.learnList(id);
  }

  learn(id: ReviewId, n: LearnN, action?: LearnAction): Promise<Result<LearnView>> {
    return this.#feedback.learn(id, n, action);
  }

  startChain(id: ReviewId, from: ChainFrom, kind: "request" | "ask"): Promise<Result<{ readonly chain: ChainN }>> {
    return this.#feedback.startChain(id, from, kind);
  }

  context(id: ReviewId, asked: { thread: ThreadId | null; item: ItemId | null }): Promise<Result<AgentContext>> {
    return this.#publication.context(id, asked);
  }

  reply(id: ReviewId, input: { thread: ThreadId | null; chain: ChainN; text: string; assignment?: number; outcome?: ReplyOutcome }): Promise<Result<ReplyResult>> {
    return this.#publication.reply(id, input);
  }

  pull(id: ReviewId, only: readonly ItemId[]): Promise<Result<PullResult>> {
    return this.#publication.pull(id, only);
  }

  validate(id: ReviewId, input: CommitInput): Promise<Result<CommitResult>> {
    return this.#publication.validate(id, input);
  }

  commit(id: ReviewId, input: CommitInput): Promise<Result<CommitResult>> {
    return this.#publication.commit(id, input);
  }

  remove(id: ReviewId, input: { thread: ThreadId | null; items: readonly ItemId[] }): Promise<Result<{ readonly removed: readonly ItemId[] }>> {
    return this.#publication.remove(id, input);
  }

  importReview(input: ImportInput): Promise<Result<ImportResult>> {
    return this.#publication.importReview(input);
  }
}
