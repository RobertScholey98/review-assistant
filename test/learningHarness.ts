import type { AgentRuntime } from "../src/core/agentRuntime";
import { join } from "node:path";
import { Asks } from "../src/core/asks";
import { Chains } from "../src/core/chains";
import type { TipReading } from "../src/core/tip";
import { Git } from "../src/core/git";
import { Conversations } from "../src/core/learning/conversation";
import { Learn } from "../src/core/learning/learn";
import type { Starter } from "../src/core/learning/session";
import { SourceCache, type SourceLimits } from "../src/core/learning/source";
import type { FinalAnswer, PrivateRole, PrivateSessions, SourceRequest, StartAgent } from "../src/core/learning/types";
import { Store, type ProjectRow } from "../src/core/store";
import { fail, NOT_WRITTEN, ok, reason, type ChapterN, type ItemContent, type ItemId, type ProjectId, type ReviewId, type ReviewSummary, type ThreadId } from "../src/core/types";
import { FakeRuntime } from "./fakeRuntime";
import { makeReviewedRepo, tempDir, type TestRepo } from "./helpers";

export const ITEM = "app-constants" as ItemId;
export const NOTE = "PRIVATE-NOTE ask Sarah whether the old exports matter";
export const LIGHT: StartAgent = { provider: "codex", model: "configured-light", effort: "low", access: "write" };

/** The private provider: `FakeRuntime`'s runs, with the last message each run ended on. */
export class FakePrivate implements PrivateSessions {
  readonly bridge = new FakeRuntime();
  readonly send = (_review: ReviewId, thread: ThreadId, message: string) => this.bridge.send(thread, message);
  readonly roles: PrivateRole[] = [];
  /** What each run ended with. A run with no entry has written nothing down. */
  readonly finals = new Map<string, FinalAnswer>();
  configured = true;
  /** The committed files each session is given. `rig` sets it, and a test may take it away. */
  source: PrivateSessions["source"];
  /** Runs once each time the files are ready and nothing has been sent, which is when a test moves things. */
  prepared: (() => void) | null = null;

  readonly agent = (role: PrivateRole) => {
    this.roles.push(role);
    return this.configured ? ok(LIGHT) : fail("unavailable", "No model is set up for questions. Choose one in Settings.");
  };
  readonly final = async (thread: ThreadId) => {
    const read = this.bridge.statuses.get(thread);
    return read?.kind === "ok" ? this.finals.get(read.status.latestRunId ?? "") ?? null : null;
  };

  /** Ends a thread's newest run on these words. */
  say(thread: ThreadId, text: string): void {
    this.end(thread, { kind: "text", text });
  }
  end(thread: ThreadId, answer: FinalAnswer | null): void {
    const status = this.bridge.statuses.get(thread);
    if (status?.kind === "ok" && status.status.latestRunId !== null && answer !== null) this.finals.set(status.status.latestRunId, answer);
    this.bridge.finish(thread, answer?.kind === "failed");
  }
  /** The session started `back` starts ago, 0 for the newest. */
  session(back = 0) {
    const started = this.bridge.started.at(-1 - back);
    if (started === undefined) throw new Error("no session started");
    return started as typeof started & { readonly agent?: StartAgent };
  }
  /** Every word any session was ever sent. */
  words(): string {
    return [...this.bridge.started.map((s) => `${s.title}\n${s.message}`), ...this.bridge.sent.map((s) => s.message)].join("\n\n");
  }
}

export type Rig = Awaited<ReturnType<typeof rig>>;

/** A review of a real repo in a real database, with the parts that answer questions over a fake provider. */
export async function rig(options: { readonly repo?: TestRepo; readonly dbPath?: string; readonly provider?: FakePrivate; readonly limits?: Partial<SourceLimits>; readonly sourceDir?: string } = {}) {
  const repo = options.repo ?? makeReviewedRepo();
  const dbPath = options.dbPath ?? join(tempDir("review-learning-"), "review.db");
  const provider = options.provider ?? new FakePrivate();
  const sourceDir = options.sourceDir ?? join(tempDir("review-source-"), "source");
  const cache = new SourceCache({ dir: sourceDir, limits: options.limits });
  provider.source = async (request: SourceRequest) => {
    const made = await cache.prepare(request);
    const moved = provider.prepared;
    provider.prepared = null;
    moved?.();
    return made;
  };
  const store = new Store(dbPath);
  const git = new Git();
  const project: ProjectRow = { id: "p-secret-project" as ProjectId, repoGit: join(repo.root, ".git"), repoPath: repo.root, name: "secret-project" };
  const id = "abcd1234" as ReviewId;
  const content = {
    ...NOT_WRITTEN,
    chapter: 1 as ChapterN, title: "Constants grow", visible: false, ruling: "unruled", partly: false,
    summary: "The constant b is now 20.", why: "The old value was too small.", history: null,
    quotes: [], notRuled: [], pros: [], cons: [], open: [], excerpts: [], tests: [], arch: null, shots: [], noShots: null,
    files: ["src/app.ts"],
  } as unknown as ItemContent<never>;
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const now = (): Date => new Date((clock += 1000));
  if (store.review(id) === null) {
    store.upsertProject(project, now().toISOString());
    store.insertReview({ id, projectId: project.id, title: "Raise b", base: "main", tip: "feature", createdAt: now().toISOString(), settledAt: null });
    store.writeRevision({ review: id, item: ITEM, position: 0, hash: "h", content, describedRev: null, threadN: null, note: null, at: now().toISOString() });
    store.mark(id, { kind: "note", item: ITEM, value: NOTE });
  }
  let closed = false;
  const work = new Set<Promise<void>>();
  const logs: string[] = [];
  const bridge: AgentRuntime = provider.bridge;
  const tip = async (review: ReviewSummary, p: ProjectRow): Promise<TipReading> => {
    const state = await git.state(p.repoPath, review.base, review.tip).catch((e: unknown) => ({ kind: "unavailable" as const, reason: reason(e) }));
    if (state.kind !== "ok") return { git: state, files: [], tipBlobs: null, tipCheckout: null };
    return { git: state, files: await git.changes(p.repoPath, state.mergeBase, state.tipSha), tipBlobs: await git.blobs(p.repoPath, state.tipSha), tipCheckout: null };
  };
  const host = {
    store, git, bridge, now, tip, cli: "/private/cli/review.mjs", agentHome: "/private/home",
    log: (line: string) => void logs.push(line),
    closed: () => closed,
    track: (one: Promise<void>) => {
      work.add(one);
      void one.finally(() => work.delete(one));
    },
    changed: () => {},
    shown: () => {},
    // As the service does: a session that reads is started where it was told to be. The checkout is what any other gets.
    start: ((_review, p, input) => bridge.start({ ...input, cwd: input.cwd ?? p.repoPath })) satisfies Starter,
    item: (review: ReviewId, item: ItemId) => {
      const row = store.item(review, item);
      return row === null ? null : store.content(review, item, row.revision);
    },
  };
  const asks = new Asks({ ...host, private: {
    agent: provider.agent, send: provider.send, final: provider.final, source: (request) => provider.source!(request), tip,
    citations: (_review, delivered, body) => cache.citations(repo.root, delivered, body),
  } });
  const chains = new Chains({ ...host, askStatus: (review, chain) => asks.status(review, chain) });
  const learn = new Learn({ ...host, sessions: provider });
  const talk = new Conversations({ asks, chains, chain: (review, n) => store.chain(review, n) });
  asks.reopen();
  learn.reopen();
  const idle = async (): Promise<void> => {
    while (work.size > 0) await Promise.allSettled([...work]);
  };
  await idle();
  return {
    repo, provider, bridge: provider.bridge, cache, sourceDir, store, asks, chains, learn, talk, id, project, logs, idle,
    review: (): ReviewSummary => store.review(id)!,
    tip: () => tip(store.review(id)!, project),
    polls: async (count = 1) => {
      for (let i = 0; i < count; i += 1) {
        await asks.poll();
        await learn.poll();
        await idle();
      }
    },
    /** The app closes with whatever is in flight, and opens again on the same database. */
    reopened: async () => {
      closed = true;
      // The real service closes SQLite immediately. Do not let a late read or
      // failed send sneak a write in during the test's cleanup.
      store.close();
      provider.bridge.release();
      await idle();
      await cache.close();
      return rig({ repo, dbPath, provider, sourceDir, limits: options.limits });
    },
  };
}
