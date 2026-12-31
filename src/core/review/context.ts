import type { AgentRuntime } from "../agentRuntime";
import { Git } from "../git";
import { unaskedWorktree, UNASKED_CLASS } from "../machines";
import { Store, type ProjectRow } from "../store";
import { fail, type Result, type ReviewId, type ReviewSummary, type Shown, type ShownThread, type UnaskedClass, type UnaskedThread } from "../types";

/** Which events of one microtask stand for each other: the last of a key is the one heard. */
function eventKey(event: ReviewsEvent): string {
  switch (event.kind) {
    case "review":
      return `review:${event.review}`;
    case "worktree":
      return `worktree:${UNASKED_CLASS[event.thread]}`;
    case "reviews":
      return "reviews";
  }
}

/** What changed: a review, the list, or the news that T3 gave a thread of this kind a worktree it did not ask for. */
export type ReviewsEvent = { readonly kind: "review"; readonly review: ReviewId } | { readonly kind: "reviews" } | { readonly kind: "worktree"; readonly thread: UnaskedThread };

export type AdvisoryFactory = (ctx: ReviewContext) => import("../assessment/advisoryTypes").AdvisoryService;

export type ReviewsOptions = {
  readonly advisory?: AdvisoryFactory;
  readonly recovery?:{pauseRequests?:boolean;disableHeadings?:boolean;classicActivity?:boolean};
  readonly dbPath: string;
  readonly sharedCase?: boolean;
  /** The folder images are kept in, one file per hash. */
  readonly blobsDir: string;
  readonly bridge: AgentRuntime;
  readonly git?: Git;
  /** The `review` command's own path, named in a thread's first message; null leaves the line out. */
  readonly cli?: string | null;
  /** The app's home when it isn't the default, which an agent must be told since T3 gives it its own environment. */
  readonly agentHome?: string | null;
  readonly now?: () => Date;
  /** Takes a line for the server log. The server passes one that writes `server.log`. With none, the line goes to stderr. */
  readonly log?: (line: string) => void;
};

/** One instance per open store. Every feature shares the same action queue, publication versions and event delivery. */
export class ReviewContext {
  readonly #listeners = new Set<(event: ReviewsEvent) => void>();
  readonly #pending = new Map<string, ReviewsEvent>();
  readonly #readers = new Map<ReviewId, { active: number; version: number }>();
  readonly #launches = new Set<Promise<void>>();
  /** How many of the launches are work, which closing the app would cut off. */
  #work = 0;
  /** The last of the user's actions, or a delete, still running or waiting on each review, which the next one waits for. A `check` is never among them. */
  readonly #acting = new Map<ReviewId, Promise<unknown>>();
  /**
   * For each class, the first thread T3 gave a worktree it did not ask for, and whether a window has been told. The window
   * is told once of each class in each run of the app, however many threads read so. A finding with no window to hear it
   * waits for the next one.
   */
  readonly #unasked = new Map<UnaskedClass, { readonly thread: UnaskedThread; said: boolean }>();
  readonly advisory?: import("../assessment/advisoryTypes").AdvisoryService;
  readonly recovery:NonNullable<ReviewsOptions["recovery"]>;
  readonly store: Store;
  readonly git: Git;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  constructor(options: Pick<ReviewsOptions, "advisory" | "dbPath" | "sharedCase" | "git" | "now" | "log" | "recovery">) {
    this.recovery=options.recovery??{};
    this.store = new Store(options.dbPath, options.sharedCase);
    this.git = options.git ?? new Git();
    try {
      this.advisory = options.advisory?.(this);
    } catch (e) {
      // Nobody gets this context, so nobody else could close the store it has just opened.
      this.store.close();
      throw e;
    }
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? ((line) => console.error(line));
  }

  /** Resolves once all tracked background work is complete. Tests wait on it; the server never needs to. */
  async idle(): Promise<void> {
    while (this.#launches.size > 0) await Promise.allSettled([...this.#launches]);
  }

  /**
   * Keeps background work where `idle` can wait for it. `work` never rejects. `upkeep` is tidying that loses nothing
   * when it is cut off, so `working` leaves it out.
   */
  track(work: Promise<void>, upkeep = false): void {
    this.#launches.add(work);
    if (!upkeep) this.#work += 1;
    void work.finally(() => {
      this.#launches.delete(work);
      if (!upkeep) this.#work -= 1;
    });
  }

  /** Whether tracked work is under way. It covers work from the moment it is accepted, before any session or lease shows it. */
  get working(): boolean {
    return this.#work > 0;
  }

  subscribe(listener: (event: ReviewsEvent) => void): () => void {
    this.#listeners.add(listener);
    this.#sayUnasked();
    return () => this.#listeners.delete(listener);
  }

  /** Where a thread T3 answered for is. The first of each class that asked for no worktree and has one is news for the window. */
  shown(thread: ShownThread, shown: Shown): void {
    const unasked = unaskedWorktree(thread, shown);
    if (unasked === null || this.#unasked.has(UNASKED_CLASS[unasked])) return;
    this.#unasked.set(UNASKED_CLASS[unasked], { thread: unasked, said: false });
    this.#sayUnasked();
  }

  #sayUnasked(): void {
    if (this.#listeners.size === 0) return;
    for (const finding of this.#unasked.values()) {
      if (finding.said) continue;
      finding.said = true;
      this.emit({ kind: "worktree", thread: finding.thread });
    }
  }

  /** Listeners hear a review once per microtask, however many writes made it change. */
  emit(event: ReviewsEvent): void {
    if (event.kind === "review") this.invalidateRead(event.review);
    const key = eventKey(event);
    if (this.#pending.size === 0) {
      queueMicrotask(() => {
        const events = [...this.#pending.values()];
        this.#pending.clear();
        for (const e of events) for (const listener of this.#listeners) listener(e);
      });
    }
    this.#pending.set(key, event);
  }
  changed(review: ReviewId): void {
    this.emit({ kind: "review", review });
    this.emit({ kind: "reviews" });
  }

  invalidateRead(id: ReviewId) {
    const readers = this.#readers.get(id);
    if (readers) ++readers.version;
  }

  /** SQL reads on either side of an await can belong to different publications. Never hold
   * a transaction open over Git or a provider call. Repeat a crossed read with fresh rows.
   * A busy review must not spin forever or starve a writer on a different review. */
  async consistent<T>(id: ReviewId, read: () => Promise<Result<T>>): Promise<Result<T>> {
    const readers = this.#readers.get(id) ?? { active: 0, version: 0 };
    this.#readers.set(id, readers);
    ++readers.active;
    try {
      for (let pass = 0; pass < 4; ++pass) {
        const start = readers.version;
        const result = await read();
        if (readers.version === start) return result;
      }
      return fail("unavailable", "This review is still changing. Refresh to see the latest version.");
    } finally {
      if (!--readers.active) this.#readers.delete(id);
    }
  }

  at(): string {
    return this.now().toISOString();
  }

  found(id: ReviewId): { readonly review: ReviewSummary; readonly project: ProjectRow } | null {
    const review = this.store.review(id);
    const project = review === null ? null : this.store.project(review.projectId);
    return review === null || project === null ? null : { review, project };
  }
  missing(id: ReviewId) {
    return fail("not_found", `there is no review ${id}`);
  }

  /** Runs `run` once everything already waiting on the review is over, and holds the next in line behind it. */
  inTurn<T>(id: ReviewId, run: () => Promise<T>): Promise<T> {
    const turn = (this.#acting.get(id) ?? Promise.resolve()).then(run);
    const over = turn.catch(() => undefined);
    this.#acting.set(id, over);
    void over.then(() => {
      if (this.#acting.get(id) === over) this.#acting.delete(id);
    });
    return turn;
  }

  /**
   * Starts nothing more. From here on everything that asks `closed` reads true, as it does once `close` has run, while
   * the store stays open for what is already under way to finish reading. It may be called twice.
   */
  halt(): void {
    this.#closed = true;
  }

  /** The advisory service closes first, since it writes to the store. The rest happens even when that throws. */
  close(): void {
    try {
      this.advisory?.close();
    } finally {
      this.#closed = true;
      this.#listeners.clear();
    }
  }
}
