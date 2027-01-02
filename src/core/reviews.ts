import { guidance, type Advice, type AdviceResult } from "./reading";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plan } from "./planning";
import type { HomeReviews, V1Archive } from "./home";
import {
  type PlannedReview,
  fail,
  reason,
  ok,
  type AgentContext,
  type BlobHash,
  type ChainFrom,
  type ChainN,
  type CommitInput,
  type CommitResult,
  type EditorFiles,
  type FileDiff,
  type WorkspaceMark,
  type ImportInput,
  type ImportResult,
  type ItemId,
  type ItemView,
  type NewReviewInput,
  type NewReviewResult,
  type PullResult,
  type RemoveInput,
  type RemoveResult,
  type ReplyResult,
  type RepoInfo,
  type Result,
  type ReviewId,
  type ReviewListing,
  type ReviewSummary,
  type ReviewView,
  type UserAction,
  type StartResult,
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
import { Coverage } from "./coverage";
import type { FixPreview } from "./decisions/fixes";
import type { ImportIndex, ChangeHistory, HistoryQuery } from "./history/types";
import type { CoordinationAction, ReplyOutcome } from "./coordination/types";
import type { Source } from "./decisions/editor";
import type { Project, ProjectInput } from "./verification/projects";
import type { SetupModel, SetupRun } from "./verification/suggest";
import { type Completion, Verification, type VerificationAction } from "./verification";
import { CLOSED_BEFORE_START } from "./lanes";
import { commentedItems } from "./machines";
import type { UiPrefs, UiPrefsPatch } from "./prefs";
import { Rounds } from "./rounds";
import type { ProjectRow } from "./store";
import { type ReviewsEvent, type ReviewsOptions, ReviewContext } from "./review/context";
import type { Resumed } from "./review/context";
import { standOf, ReviewReadings } from "./review/readings";
import { ReviewProjects } from "./review/projects";
import { ReviewCompletion } from "./review/completion";
import { ReviewSettings } from "./review/settings";
import { ReviewBlobs } from "./review/blobs";
import { SessionActions } from "./review/sessions";
import { ReviewWriters } from "./review/writers";
import { ChangePlanning } from "./review/planning";
import { ReviewHistory } from "./review/history";
import { Operations, type ActionKept } from "./sync/operations";
import { Devices } from "./devices/devices";
import { ephemeralHostKey, loadHostKey, type HostKey } from "./devices/hostKey";
import { WorkspaceMarks } from "./review/workspace";
import { ReviewPositions } from "./review/positions";
import { ReviewFixes } from "./review/fixes";
import { ReviewFeedback } from "./review/feedback";
import { permits, type MutationGrant } from "./review/authority";
import { ReviewPublication } from "./review/publication";
import { ReviewActions, type ActionMade } from "./review/actions";
import { ReviewViews } from "./review/views";
import { ReviewIndex } from "./review/listings";
import { ReviewApprovals } from "./review/approvals";
import type { Origin } from "./sync/client";
import type { ClientId } from "./sync/client";
import type { ReadingPlace, ReadingPosition } from "./sync/place";

export type { ReviewsEvent, ReviewsOptions } from "./review/context";

/** Public entry point for the server and CLI. Wires the feature services and owns their lifecycle. */
export class Reviews {
  readonly #verification: Verification;
  readonly #sessions: ReviewSessions;
  /** The committed files private questions and Learn read, in a folder beside the database that may be deleted. */
  readonly #source: SourceCache;
  readonly #views: ReviewViews;
  readonly #index: ReviewIndex;
  readonly #actions: ReviewActions;
  /** The rounds that take the chains' requests to the review's author, and the poller that reads the author. */
  readonly #rounds: Rounds;
  /** The Asks a chain's own thread answers, and the poller that reads those threads. */
  readonly #asks: Asks;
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
  /** Runs each client's write once, however often it is sent. A listener puts every write that carries an ID through it. */
  readonly operations: Operations;
  /** The paired phones, and how one proves itself. The listener for phones asks it about every request. */
  readonly devices: Devices;
  readonly #history: ReviewHistory;
  readonly #workspace: WorkspaceMarks;
  readonly #positions: ReviewPositions;
  readonly #fixes: ReviewFixes;
  readonly #feedback: ReviewFeedback;
  readonly #publication: ReviewPublication;
  /** The one close, which a signal, a route and an idle exit may each ask for. */
  #closing: Promise<void> | null = null;

  private constructor(options: ReviewsOptions, ctx: ReviewContext) {
    this.#ctx = ctx;
    const coverage = new Coverage(this.#ctx.git, this.#ctx.store.decisions);
    const { store } = this.#ctx;
    this.#verification = new Verification(store.runHistory, id => this.#ctx.changed(id), {
      claim: folder => store.coordination.claimTests(folder),
      project: id => {
        const review = store.review(id);
        return review ? store.environment(review.projectId) ?? undefined : undefined;
      },
    });
    this.#reads = new ReviewReadings(this.#ctx, coverage);
    this.operations = new Operations(store.operations, () => this.#ctx.at(), () => this.#ctx.closed);
    // The key is read when a phone first needs it, so a home that no phone is ever paired with holds none.
    let hostKey: HostKey | null = null;
    this.devices = new Devices({
      book: store.devices,
      effect: (origin, change) => store.effect(origin, change),
      key: () => (hostKey ??= options.deviceKey === undefined ? ephemeralHostKey() : loadHostKey(options.deviceKey)),
      hostName: options.hostName ?? "this computer",
      now: () => this.#ctx.now().getTime(),
    });
    this.#settings = new ReviewSettings(this.#ctx, options.bridge);
    this.#projects = new ReviewProjects(this.#ctx, this.#settings, options.bridge);
    this.#blobs = new ReviewBlobs(this.#ctx, options.blobsDir);
    this.#sessions = new ReviewSessions({
      bridge: options.bridge, store: this.#ctx.store, closed: () => this.#ctx.closed, changed: (id) => this.#ctx.changed(id),
      writerAccess:id=>{
        const current=this.#ctx.found(id);
        return !!current && (!this.#ctx.store.records.get(id,"settings","inheritedWrite") || this.#projects.writerAccess(current.project)==="write");
      },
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
    const chains = new Chains({
      askStatus: (review, chain) => this.#asks.status(review, chain),
      store: this.#ctx.store,
      now: () => this.#ctx.now(),
      changed: (review) => this.#ctx.emit({ kind: "review", review }),
      tip: (review, project) => this.#reads.liveOf(review, project, true),
      item: (review, item) => this.#reads.itemContent(review, item),
    });
    this.#rounds = new Rounds({
      pauseRequests:this.#ctx.recovery.pauseRequests,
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
    const conversations = new Conversations({ chains, asks: this.#asks, chain: (id, n) => this.#ctx.store.chain(id, n) });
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
    });
    this.#index = new ReviewIndex(this.#ctx, this.#reads, {
      sessions: this.#sessions,
    });
    const approvals = new ReviewApprovals(this.#ctx, this.#reads, {
      asks: this.#asks,
      coverage,
    });
    this.#views = new ReviewViews(this.#ctx, this.#reads, {
      asks: this.#asks,
      rounds: this.#rounds,
      coverage,
      sessions: this.#sessions,
      chains,
      learn: this.#learn,
      verification: this.#verification,
      settings: this.#settings,
      adapt: this.#adapt,
      planning: this.#planning,
    });
    this.#completion = new ReviewCompletion(this.#ctx, this.#reads, {
      settings: this.#settings,
      sessions: this.#sessions,
      verification: this.#verification,
      views: this.#views,
      forgetApproval: (id) => approvals.forget(id),
    });
    this.#history = new ReviewHistory(this.#ctx, this.#reads, (id) => this.#views.view(id));
    this.#workspace = new WorkspaceMarks(this.#ctx, this.#reads, coverage);
    this.#positions = new ReviewPositions(this.#ctx);
    this.#fixes = new ReviewFixes(this.#ctx, this.#reads, {
      coverage,
      rounds: this.#rounds,
      asks: this.#asks,
    });
    this.#feedback = new ReviewFeedback(this.#ctx, this.#reads, {
      planning:this.#planning,
      rounds: this.#rounds,
      asks: this.#asks,
      chains,
      learn: this.#learn,
      conversations,
    });
    this.#publication = new ReviewPublication(this.#ctx, this.#reads, {
      active: async grant => {
        if (grant.thread === null) return true;
        const read = await options.bridge.status(grant.thread).catch(() => null);
        return read?.kind === "ok" && read.status.activeRunId === grant.run;
      },
      coverage,
      projects: this.#projects,
      blobs: this.#blobs,
      rounds: this.#rounds,
      asks: this.#asks,
      chains,
    });
    this.#actions = new ReviewActions(this.#ctx, this.#reads, {
      asks: this.#asks,
      rounds: this.#rounds,
      sessions: this.#sessions,
      chains,
      verification: this.#verification,
      adapt: this.#adapt,
      planning: this.#planning,
      writers: this.#writers,
      fixes: this.#fixes,
      blobs: this.#blobs,
      approvals,
      views: this.#views,
    });
  }

  static open(options: ReviewsOptions): Reviews {
    mkdirSync(options.blobsDir, { recursive: true });
    const ctx = new ReviewContext(options);
    let service: Reviews | null = null;
    try {
      service = new Reviews(options, ctx);
      service.#ctx.store.runHistory.recoverInterrupted();
      for (const row of service.#ctx.store.threadsInState("starting")) service.#ctx.store.updateThread(row.review, row.n, { state: "start_failed", error: CLOSED_BEFORE_START });
      // A thread closed while it was starting is such a start too. Every answer T3 gives is written down as an id or an
      // error, so a closed row with neither never had one. It stays closed, and the note shows once the user reopens it.
      for (const row of service.#ctx.store.threadsInState("closed")) {
        if (row.threadId === null && row.error === null) service.#ctx.store.updateThread(row.review, row.n, { error: CLOSED_BEFORE_START });
      }
      service.#rounds.reopen();
      service.#asks.reopen();
      service.#learn.reopen();
      service.#ctx.track(service.#source.sweep().catch((e: unknown) => ctx.log(`old source copies weren't cleared: ${reason(e)}`)), true);
      service.#ctx.track(service.#ctx.pins.sweep(), true);
      return service;
    } catch (e) {
      // The caller never gets the service, so nothing else could close the store. Its own failure is the one to tell of.
      if (service !== null) void service.close().catch(() => undefined);
      else {
        // Building the service writes down what the last run left, so that can fail as well.
        try {
          ctx.close();
        } catch {
          // The advisory service didn't close either. The store still has to.
        }
        ctx.store.close();
      }
      throw e;
    }
  }

  get advisory() { return this.#ctx.advisory; }

  /**
   * Closes every part, whichever of them fail, and then rejects with the first failure. Every call gives the same promise.
   * Nothing starts from the call on, so the host makes it in the tick that decides to stop.
   */
  close(): Promise<void> {
    this.#closing ??= this.#closeAll();
    return this.#closing;
  }

  /** Not `async`: the store must be closed by the time this returns, as callers have always been able to rely on. */
  #closeAll(): Promise<void> {
    const failures: unknown[] = [];
    const attempt = <T>(part: () => T): T | undefined => {
      try {
        return part();
      } catch (e) {
        failures.push(e);
        return undefined;
      }
    };
    attempt(() => this.#ctx.close());
    const parts = [() => this.#verification.close(), () => this.#projects.close(), () => this.#source.close(), () => this.#planning.close(), () => this.#ctx.pins.close()].map((part) => attempt<Promise<unknown>>(part));
    attempt(() => this.#ctx.store.close());
    return Promise.allSettled(parts).then((settled) => {
      for (const part of settled) if (part.status === "rejected") failures.push(part.reason);
      if (failures.length > 0) throw failures[0];
    });
  }

  home(archive?: V1Archive): Promise<Result<HomeReviews>> {
    return this.#index.home(archive);
  }

  settleV1(source: ReviewId): Result<null> {
    return this.#index.settleV1(source);
  }

  list(options?: { includeCheckout?: boolean }): Promise<Result<ReviewListing[]>> {
    return this.#index.list(options);
  }

  listReviews(path: string | null): Promise<Result<ReviewListing[]>> {
    return this.#index.listReviews(path);
  }

  view(id: ReviewId): Promise<Result<ReviewView>> {
    return this.#views.view(id);
  }

  item(id: ReviewId, itemId: ItemId): Promise<Result<ItemView>> {
    return this.#views.item(id, itemId);
  }

  act(id: ReviewId, action: UserAction, origin?: Origin): Promise<Result<ReviewView>> {
    return this.#actions.act(id, action, origin);
  }

  /** The answer of an action that was made, from the review as it is now. See `ReviewActions.shown`. */
  shown(id: ReviewId, action: ActionMade, client: ClientId, kept?: ActionKept): Promise<Result<ReviewView>> {
    return this.#actions.shown(id, action, client, kept);
  }

  deleteReview(id: ReviewId): Promise<Result<{ readonly deleted: ReviewId }>> {
    return this.#actions.deleteReview(id);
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

  pollRounds(): Promise<void> {
    return this.#rounds.poll();
  }

  /** Refresh session outcomes before letting a pending plan dispatch work. */
  async pollAsks(): Promise<void> {
    await Promise.all([this.#asks.poll(), this.#learn.poll(), this.#sessions.poll(), this.#adapt.poll()]);
    await this.#planning.poll();
  }

  session(id: ReviewId, key: string) {
    return this.#sessionActions.session(id, key);
  }

  control(id: ReviewId, key: string | ThreadN, action: import("./bridge/session").DisplayedControl, shown?: "whole") {
    return this.#sessionActions.control(id, key, action, shown);
  }

  topics(id:ReviewId, input:import("./requests/topics").TopicQuery) {
    if (!this.#ctx.store.review(id)) return this.#ctx.missing(id);
    const result=this.#ctx.store.inbox.query(id,input);
    if(result.ok && input.kind==="rename") this.#ctx.changed(id);
    return result;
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

  idle(): Promise<void> {
    return this.#ctx.idle();
  }

  /**
   * Whether stopping now would cut off an agent or a test run, or may. The host asks before it stops, and before it
   * exits for want of anything to do. Work counts from the moment it is accepted until its run has ended and been read.
   * A session that may be at work with nothing to show it counts until the runtime says that nothing runs in it and
   * nothing will: a stopped session the readings gave up on that holds no checkout, a session a message may have
   * reached, and a writer the runtime has after a start whose reply was lost. What can't be asked about yet counts by
   * the time alone: such a start for ten minutes, such a message until its run shows or ten minutes pass, and a setup
   * suggestion that failed while its run may go on until its five minutes are up.
   * An assignment that waits in the queue or on the user doesn't count, since it is stored and goes on at the next
   * start. A running application doesn't either. Nothing counts once the service has closed.
   */
  active(): boolean {
    // The database is closed with the service, and the coordinator reads it.
    if (this.#ctx.closed) return false;
    return this.#ctx.working || this.#ctx.store.coordination.inUse() || this.#sessions.active() || this.#projects.suggesting();
  }

  subscribe(listener: (event: ReviewsEvent, id: string | null) => void): () => void {
    return this.#ctx.subscribe(listener);
  }

  resume(lastId: string | null): Resumed {
    return this.#ctx.resume(lastId);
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

  mayUpload(id: ReviewId, grant: MutationGrant) {
    return permits(this.#ctx.store, id, grant.thread, grant, "upload");
  }

  putBlob(hash: BlobHash, mime: string, bytes: Buffer): Result<{ readonly hash: BlobHash }> {
    return this.#blobs.putBlob(hash, mime, bytes);
  }

  readBlob(hash: BlobHash): { readonly mime: string; readonly bytes: Buffer } | null {
    return this.#blobs.readBlob(hash);
  }

  writerApprovals(id: ReviewId, change: import("./types").WriterApprovalChange) {
    return this.#sessions.writerApprovals(id, change);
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
    return this.#planning.advice(id, job, (review) => this.#views.view(review));
  }

  verify(id: ReviewId, action?: VerificationAction, origin?: Origin): Promise<Result<Completion>> {
    return this.#completion.verify(id, action, origin);
  }

  suggestDraft(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#completion.suggestDraft(id, token);
  }

  finish(id: ReviewId, token: string): Promise<Result<Completion>> {
    return this.#completion.finish(id, token);
  }

  history(id: ReviewId, query: HistoryQuery, within?: "review"): Promise<Result<ChangeHistory>> {
    return this.#history.history(id, query, within);
  }

  revert(id: ReviewId, input: { path: string; commit: string; token: string }): Promise<Result<{ sha: string }>> {
    return this.#history.revert(id, input);
  }

  reassess(id: ReviewId, token: string, reopen: readonly ItemId[], origin?: Origin): Promise<Result<null>> {
    return this.#history.reassess(id, token, reopen, origin);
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

  mark(id: ReviewId, mark: WorkspaceMark, origin?: Origin): Promise<Result<WorkspaceMark>> {
    return this.#workspace.mark(id, mark, origin);
  }

  positions(id: ReviewId, client: ClientId): Result<ReadingPosition[]> {
    return this.#positions.positions(id, client);
  }

  savePosition(id: ReviewId, client: ClientId, place: ReadingPlace, order?: number | null): Result<ReadingPosition[]> {
    return this.#positions.savePosition(id, client, place, order ?? null);
  }

  fixPreview(id: ReviewId, chain: ChainN): Promise<Result<FixPreview>> {
    return this.#fixes.fixPreview(id, chain);
  }

  converse(id: ReviewId, from: Words & (ChainFrom | { chain: ChainN }), origin?: Origin): Promise<Result<Said>> {
    return this.#feedback.converse(id, from, origin);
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

  reply(id: ReviewId, input: { thread: ThreadId | null; chain: ChainN; text: string; assignment?: number; outcome?: ReplyOutcome; report?:string }, grant?: MutationGrant): Promise<Result<ReplyResult>> {
    return this.#ctx.inTurn(id, () => this.#publication.reply(id, input, grant));
  }

  pull(id: ReviewId, only: readonly ItemId[]): Promise<Result<PullResult>> {
    return this.#ctx.consistent(id, () => this.#publication.pull(id, only));
  }

  validate(id: ReviewId, input: CommitInput, grant?: MutationGrant): Promise<Result<CommitResult>> {
    return this.#publication.validate(id, input, grant);
  }

  commit(id: ReviewId, input: CommitInput, grant?: MutationGrant): Promise<Result<CommitResult>> {
    return this.#publication.commit(id, input, grant);
  }

  remove(id: ReviewId, input: RemoveInput, grant?: MutationGrant): Promise<Result<RemoveResult>> {
    return this.#publication.remove(id, input, grant);
  }

  importReview(input: ImportInput): Promise<Result<ImportResult>> {
    return this.#publication.importReview(input);
  }
}
