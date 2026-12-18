/**
 * The adaptation service: one small read-only run per saved writing preference, whose answer becomes suggestions the
 * window may show over unread items. It never writes an item, git, a read mark or an approval. Suggestions live in
 * memory only; losing them loses nothing the reviewer made.
 */
import { reason, type ItemId, type ReviewId, type ThreadId } from "../types";
import { adaptPrompt, readAnswer } from "./prompt";
import { chooseItems, eligible, proseOf, wantsAdaptation } from "./select";
import type { AdaptRequest, AdaptStand, Adaptation, ItemFacts, Runs, Sent } from "./types";

export type AdaptHost = {
  readonly runs: Runs;
  /** Every item of the review in its own order, or null for a review that is gone or settled. */
  readonly facts: (review: ReviewId) => Promise<readonly ItemFacts[] | null>;
  /** The tip commit now, or null when git can't say. */
  readonly tip: (review: ReviewId) => Promise<string | null>;
  /** A new, empty folder for the run, outside any checkout, and how to remove it. */
  readonly folder: () => Promise<{ readonly path: string; readonly remove: () => Promise<void> }>;
  readonly changed: (review: ReviewId) => void;
  readonly track: (work: Promise<void>) => void;
  readonly closed: () => boolean;
  readonly now: () => string;
  readonly log: (line: string) => void;
};

type Job = {
  readonly review: ReviewId;
  readonly generation: number;
  readonly insight: number;
  readonly batch: readonly Sent[];
  tip: string | null;
  thread: ThreadId | null;
  remove: (() => Promise<void>) | null;
};

export class Adaptations {
  readonly #host: AdaptHost;
  readonly #jobs = new Map<ReviewId, Job>();
  readonly #stands = new Map<ReviewId, AdaptStand>();
  readonly #suggestions = new Map<ReviewId, Map<ItemId, Adaptation>>();
  readonly #latest = new Map<ReviewId, number>();
  readonly #seen = new Map<ReviewId, Set<ItemId>>();
  #generation = 0;

  constructor(host: AdaptHost) {
    this.#host = host;
  }

  stand(review: ReviewId): AdaptStand {
    return this.#stands.get(review) ?? { kind: "idle" };
  }

  suggestions(review: ReviewId): readonly Adaptation[] {
    return [...(this.#suggestions.get(review)?.values() ?? [])];
  }

  /**
   * The window opened an item in this session. It is never reworded after, even if it isn't marked read. Kept in memory
   * only, for this guard, and never reported anywhere.
   */
  seen(review: ReviewId, item: ItemId): void {
    const seen = this.#seen.get(review) ?? this.#seen.set(review, new Set()).get(review)!;
    seen.add(item);
  }

  async #facts(review: ReviewId): Promise<readonly ItemFacts[] | null> {
    const facts = await this.#host.facts(review);
    const seen = this.#seen.get(review);
    return facts === null || seen === undefined ? facts : facts.map((item) => (seen.has(item.id) ? { ...item, read: true } : item));
  }

  dismiss(review: ReviewId, item: ItemId): void {
    if (this.#suggestions.get(review)?.delete(item)) this.#host.changed(review);
  }

  /** Drops everything of a review: on settle, removal or close. */
  forget(review: ReviewId): void {
    this.#cancel(review);
    this.#suggestions.delete(review);
    this.#seen.delete(review);
    this.#latest.delete(review);
    this.#stands.delete(review);
  }

  /** Starts a run for a newly saved preference, replacing any run still at work for the review. */
  async request({ review, insight, open }: AdaptRequest): Promise<AdaptStand> {
    if (!wantsAdaptation(insight) || this.#host.closed()) return this.stand(review);
    const generation = ++this.#generation;
    this.#latest.set(review, generation);
    const facts = await this.#facts(review);
    // A newer preference for the review, saved while these facts were read, has the say.
    if (this.#latest.get(review) !== generation || this.#host.closed()) return this.stand(review);
    const batch = facts === null ? [] : chooseItems(facts, open);
    this.#cancel(review);
    if (batch.length === 0) return this.#set(review, { kind: "skipped", insight: insight.at, why: "No unread item is free to reword." });
    const job: Job = { review, generation, insight: insight.at, batch, tip: null, thread: null, remove: null };
    this.#jobs.set(review, job);
    this.#host.track(this.#start(job, adaptPrompt(insight, batch)).catch((e: unknown) => this.#end(job, { kind: "failed", insight: job.insight, error: reason(e) })));
    return this.#set(review, { kind: "working", insight: insight.at, items: batch.length });
  }

  /** One reading of each run at work, then what the ended ones said. */
  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    const working = [...this.#jobs.values()].filter((job) => job.thread !== null);
    if (working.length === 0) return;
    await this.#host.runs.poll(working.map((job) => ({ review: job.review, thread: job.thread! })));
    await Promise.all(working.map((job) => this.#collect(job).catch((e: unknown) => this.#end(job, { kind: "failed", insight: job.insight, error: reason(e) }))));
  }

  #live(job: Job): boolean {
    return !this.#host.closed() && this.#jobs.get(job.review) === job;
  }

  async #start(job: Job, message: string): Promise<void> {
    job.tip = await this.#host.tip(job.review);
    if (!this.#live(job)) return;
    const folder = await this.#host.folder();
    job.remove = folder.remove;
    if (!this.#live(job)) return void (await folder.remove());
    const started = await this.#host.runs.start(job.review, { title: "Suggested wording", message, cwd: folder.path });
    if (started.kind === "failed") return this.#end(job, { kind: "failed", insight: job.insight, error: started.error });
    if (!this.#live(job)) return void (await this.#host.runs.stop(job.review, started.thread).catch(() => undefined));
    job.thread = started.thread;
  }

  async #collect(job: Job): Promise<void> {
    const outcome = await this.#host.runs.outcome(job.review, job.thread!);
    if (outcome.kind === "working" || !this.#live(job)) return;
    if (outcome.kind === "failed") return this.#end(job, { kind: "failed", insight: job.insight, error: outcome.error });
    const read = readAnswer(outcome.text, job.batch);
    if (!read.ok) return this.#end(job, { kind: "failed", insight: job.insight, error: read.error });
    const tip = await this.#host.tip(job.review);
    if (!this.#live(job)) return;
    // The words were reworded against one commit. If git can't confirm it is still the tip, nothing is kept.
    if (job.tip === null || tip !== job.tip) return this.#end(job, { kind: "failed", insight: job.insight, error: "The code moved while wording was suggested, so nothing was kept." });
    const facts = await this.#facts(job.review);
    if (!this.#live(job)) return;
    const now = new Map((facts ?? []).map((item) => [item.id, item]));
    const kept = new Map(this.#suggestions.get(job.review));
    let dropped = read.dropped;
    for (const sent of job.batch) {
      const changes = read.items.get(sent.key);
      if (changes === undefined) continue;
      const item = now.get(sent.id);
      const prose = item === undefined ? null : proseOf(item.summary, item.story);
      // Fail closed: the item must be as it was sent, and still free of anything the reviewer did.
      const same = item !== undefined && item.revision === sent.revision && eligible(item, null) && changes.every((change) => prose!.get(change.field) === change.from);
      if (!same) { dropped += changes.length; continue; }
      kept.set(sent.id, { item: sent.id, revision: sent.revision, insight: job.insight, changes, at: this.#host.now() });
    }
    this.#suggestions.set(job.review, kept);
    this.#end(job, { kind: "done", insight: job.insight, adapted: [...kept.values()].filter((one) => one.insight === job.insight).length, dropped });
  }

  #end(job: Job, stand: AdaptStand): void {
    if (this.#jobs.get(job.review) !== job) return;
    this.#jobs.delete(job.review);
    if (job.remove) this.#host.track(job.remove().catch(() => undefined));
    if (stand.kind === "failed") this.#host.log(`Suggested wording for review ${job.review} failed: ${stand.error}`);
    if (!this.#host.closed()) this.#set(job.review, stand);
  }

  #cancel(review: ReviewId): void {
    const job = this.#jobs.get(review);
    if (job === undefined) return;
    this.#jobs.delete(review);
    if (job.thread !== null) this.#host.track(this.#host.runs.stop(review, job.thread).catch(() => undefined));
    if (job.remove) this.#host.track(job.remove().catch(() => undefined));
  }

  #set(review: ReviewId, stand: AdaptStand): AdaptStand {
    this.#stands.set(review, stand);
    this.#host.changed(review);
    return stand;
  }
}
