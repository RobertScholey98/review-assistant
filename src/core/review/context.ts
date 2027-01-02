import type { AgentRuntime } from "../agentRuntime";
import { Git } from "../git";
import { unaskedWorktree, UNASKED_CLASS } from "../machines";
import { ReviewPins } from "./pins";
import { Store, type ProjectRow } from "../store";
import type { MissedEvent, RecordedEvent } from "../sync/events";
import { fail, reason, type Result, type ReviewId, type ReviewSummary, type Shown, type ShownThread, type UnaskedClass, type UnaskedThread } from "../types";

/** Which events of one microtask stand for each other: the last of a key is the one heard. */
function eventKey(event: EmittedEvent): string {
  switch (event.kind) {
    case "review":
    case "marks":
    case "position":
      return `${event.kind}:${event.review}`;
    case "worktree":
      return `worktree:${UNASKED_CLASS[event.thread]}`;
    case "reviews":
      return "reviews";
  }
}

/**
 * What changed: a review, only its read marks and notes, only where its readers are, the list, or the news that T3
 * gave a thread of this kind a worktree it did not ask for. `reset` says that changes may have gone untold, so a
 * listener reads everything again.
 */
export type ReviewsEvent = RecordedEvent | { readonly kind: "worktree"; readonly thread: UnaskedThread } | { readonly kind: "reset" };
/** What a part of the service can say. `reset` comes from the event log alone. */
export type EmittedEvent = Exclude<ReviewsEvent, { readonly kind: "reset" }>;
/** Hears each event with the ID a client resumes from after it. The ID is null for an event that is not recorded. */
export type ReviewsListener = (event: ReviewsEvent, id: string | null) => void;
/** What a returning client is owed: the events it missed, or `reset`, and where a client that is up to date resumes from. */
export type Resumed = { readonly cursor: string; readonly missed: readonly MissedEvent[] | "reset" };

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
  /**
   * The file that holds the host's own signing key, which phones are paired against. The server passes one in the home.
   * With none, a key is made that lasts as long as this service, which is enough where no phone outlives it.
   */
  readonly deviceKey?: string;
  /** What to call this computer on a paired phone. */
  readonly hostName?: string;
};

/** One instance per open store. Every feature shares the same action queue, publication versions and event delivery. */
export class ReviewContext {
  readonly #listeners = new Set<ReviewsListener>();
  readonly #pending = new Map<string, EmittedEvent>();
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
  readonly pins: ReviewPins;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  constructor(options: Pick<ReviewsOptions, "advisory" | "dbPath" | "sharedCase" | "git" | "now" | "log" | "recovery">) {
    this.recovery=options.recovery??{};
    this.store = new Store(options.dbPath, options.sharedCase, (line) => this.log(line));
    this.git = options.git ?? new Git();
    this.pins = new ReviewPins(this);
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

  subscribe(listener: ReviewsListener): () => void {
    this.#listeners.add(listener);
    this.#sayUnasked();
    return () => this.#listeners.delete(listener);
  }

  /**
   * What a client that last heard `lastId` missed, or `reset` when the log can't say. A client that gives null has
   * heard nothing and is owed nothing. Another connection's commit is looked for first, and every listener is told
   * `reset` when there was one. A caller that subscribes in the same tick misses nothing in between.
   */
  resume(lastId: string | null): Resumed {
    const { events } = this.store;
    if (events.renewedForOthers()) this.#tell({ kind: "reset" }, events.cursor);
    const missed = lastId === null ? [] : events.missed(lastId);
    return { cursor: events.cursor, missed };
  }

  /** A listener that throws keeps no other from hearing, and stops nothing that led to the event. */
  #tell(event: ReviewsEvent, id: string | null): void {
    for (const listener of this.#listeners) {
      try {
        listener(event, id);
      } catch (e) {
        this.log(`Couldn't tell a listener of an event: ${reason(e)}`);
      }
    }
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

  /**
   * Listeners hear a review once per microtask, however many writes made it change. The events that are recorded are
   * written to the log first, and each is heard with its ID. When the log could not take them, listeners hear one
   * `reset` in their place.
   */
  emit(event: EmittedEvent): void {
    if (event.kind === "review") this.invalidateRead(event.review);
    const key = eventKey(event);
    if (this.#pending.size === 0) {
      queueMicrotask(() => {
        const events = [...this.#pending.values()];
        this.#pending.clear();
        // The store closes in the same tick as the context, which is before this runs.
        if (this.#closed) return;
        const recorded = events.filter((e) => e.kind !== "worktree");
        const ids = recorded.length === 0 ? [] : this.store.events.record(recorded, this.at());
        if (ids === null) this.#tell({ kind: "reset" }, this.store.events.cursor);
        let next = 0;
        for (const e of events) {
          if (e.kind === "worktree") this.#tell(e, null);
          else if (ids !== null) this.#tell(e, ids[next++]!);
        }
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
