/**
 * A chain's questions on the private provider. `Asks` owns the user's actions and the lanes, and hands over here when
 * its host has private sessions. The session is read-only and runs no `review` command: the last message of its run is
 * written into the chain as the answer.
 *
 * A chain has one run at a time. Questions asked meanwhile wait, and go together once it is answered, so an answer is
 * never taken for that of a later question. Each run answers every question sent and not yet answered.
 */
import type { TipReading } from "../dives";
import { askDelivery, askTitle, roundAtRest } from "../machines";
import type { ChainRow, ProjectRow, Store } from "../store";
import {
  reason,
  type AgentBridge,
  type AskStatus,
  type ChainEntry,
  type ChainN,
  type ItemContent,
  type ItemId,
  type ReviewId,
  type ReviewSummary,
  type SendResult,
  type Shown,
  type ShownThread,
  type StartInput,
  type StartResult,
  type ThreadId,
} from "../types";
import { T3Watch, type Watched } from "../watch";
import { questionPrompt } from "./prompt";
import { answerOf, runStand, startReadOnly } from "./session";
import type { Origin, PrivateSessions } from "./types";

/** The private provider and the reading of git, which a question names its commits from. */
export type PrivateQuestions = PrivateSessions & { readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading> };

export type QuestionsHost = {
  readonly store: Store;
  readonly bridge: AgentBridge;
  readonly private: PrivateQuestions;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  readonly track: (work: Promise<void>) => void;
  readonly changed: (review: ReviewId) => void;
  readonly shown: (thread: ShownThread, shown: Shown) => void;
  readonly start: (review: ReviewSummary, project: ProjectRow, input: Omit<StartInput, "cwd">) => Promise<StartResult>;
  readonly item: (review: ReviewId, item: ItemId) => ItemContent<unknown> | null;
  /** Sends what waits in a chain, in its lane. */
  readonly deliver: (review: ReviewId, chain: ChainN) => void;
};

/** What the chain's rows can't say of its questions. */
type Asked = {
  /** The last question answered, by seq. */
  readonly answered: number;
  /** The newest run the session had when the words now with it were sent. */
  readonly lastRun: string | null;
  /** Why the last run gave no answer. It stands until the questions are sent again. */
  readonly problem: string | null;
  /** The questions that were sent to find out what was meant. */
  readonly clarify: readonly number[];
  /** Each answer's questions, by the seq of the reply. */
  readonly answers: Readonly<Record<string, readonly number[]>>;
};
const NOTHING: Asked = { answered: 0, lastRun: null, problem: null, clarify: [], answers: {} };
const ASKED = "question";
export const ORIGIN = "origin";

const REPLY_MAX = 16_000;
const CUT = "\n\n_Cut here, as the answer was too long. The session has the whole of it._";

type AskEntry = Extract<ChainEntry, { readonly kind: "ask" }>;
const keyOf = (review: ReviewId, chain: ChainN): string => `${review}:${chain}`;
const threadOf = (chain: ChainRow): ThreadId | null => (chain.ask.kind === "started" ? chain.ask.thread : null);

export class Questions {
  readonly #host: QuestionsHost;
  readonly #store: Store;
  readonly #watch: T3Watch<AskStatus>;
  /** The chains with a run that may owe an answer. The rows decide, and this spares each poll a read of every chain. */
  readonly #sent = new Map<string, { readonly review: ReviewId; readonly n: ChainN }>();

  constructor(host: QuestionsHost) {
    this.#host = host;
    this.#store = host.store;
    this.#watch = new T3Watch<AskStatus>({ bridge: host.bridge, closed: host.closed, track: host.track, log: host.log, rests: roundAtRest, shown: host.shown, restPolls: 1 });
  }

  /**
   * Takes up what an app that closed left behind. A run at work went on without it, so its answer may be there already,
   * and the questions behind it were never sent. Any other waiting question may have been, and says so.
   */
  reopen(unstarted: string, unsent: string): void {
    for (const review of this.#store.reviews()) {
      for (const chain of this.#store.reviewChains(review.id)) {
        if (this.#inFlight(chain).length > 0) this.#sent.set(keyOf(review.id, chain.n), { review: review.id, n: chain.n });
        else this.#store.failUnansweredAsks({ review: review.id, n: chain.n }, unstarted, unsent);
      }
    }
  }

  #asked(id: ReviewId, n: ChainN): Asked {
    const asked = this.#store.local<Asked>(id, ASKED, String(n));
    if (asked !== null) return asked;
    // A chain from before private sessions answered by themselves: its last reply answered every question above it.
    const entries = this.#store.chain(id, n)?.facts.entries ?? [];
    const reply = entries.findLastIndex((entry) => entry.kind === "reply" && entry.by.kind === "ask");
    return { ...NOTHING, answered: entries.findLast((entry, i) => i < reply && entry.kind === "ask")?.seq ?? 0 };
  }
  #save(id: ReviewId, n: ChainN, change: Partial<Asked>): void {
    this.#store.setLocal(id, ASKED, String(n), { ...this.#asked(id, n), ...change });
  }

  /** The chain's questions with no answer, oldest first. */
  #owed(chain: ChainRow, asked = this.#asked(chain.review, chain.n)): AskEntry[] {
    return chain.facts.entries.filter((entry): entry is AskEntry => entry.kind === "ask" && entry.seq > asked.answered);
  }
  #inFlight(chain: ChainRow): AskEntry[] {
    return this.#owed(chain).filter((ask) => ask.delivery.state === "sent");
  }

  /** How the chain's questions stand: what was refused first, then the run at work, then what waits behind it. */
  status(review: ReviewSummary, chain: ChainRow): AskStatus | null {
    const delivery = askDelivery(chain.ask, chain.facts.entries);
    if (delivery === null) return null;
    const asked = this.#asked(review.id, chain.n);
    const owed = this.#owed(chain, asked);
    if (owed.length === 0) return { kind: "answered" };
    if (delivery.state === "failed") return { kind: "unsent", error: delivery.error };
    if (!owed.some((ask) => ask.delivery.state === "sent")) return { kind: "sending" };
    if (asked.problem !== null) return { kind: "failed" };
    if (review.settledAt !== null) return { kind: "stopped" };
    const stand = runStand(this.#watch.reading(keyOf(review.id, chain.n)), asked.lastRun);
    // A run that ended is at work still until its last message is written into the chain.
    return { kind: stand === "ended" ? "working" : stand };
  }

  problem(review: ReviewId, chain: ChainN): string | null {
    return this.#asked(review, chain).problem;
  }
  answers(review: ReviewId, chain: ChainN): Asked["answers"] {
    return this.#asked(review, chain).answers;
  }

  /** Marks a question as one to clarify. */
  clarify(id: ReviewId, n: ChainN, seq: number): void {
    this.#save(id, n, { clarify: [...this.#asked(id, n).clarify, seq] });
  }

  /**
   * Makes every question with no answer wait to be sent again, inside the caller's transaction, once the run that had
   * them came to rest. The run it had is remembered, so its old message is never read as the new answer.
   */
  takeUp(chain: ChainRow, status: AskStatus): void {
    const { review, n } = chain;
    const thread = threadOf(chain);
    const reading = this.#watch.reading(keyOf(review, n));
    this.#store.clearAskErrors(review, n);
    const lost = status.kind === "lost" && thread !== null;
    if (lost) this.#store.dropAskThread(review, n, thread);
    for (const ask of this.#inFlight(chain)) this.#store.resendAsk(review, n, ask.seq);
    this.#save(review, n, { problem: null, ...(lost ? { lastRun: null } : reading?.kind === "ok" ? { lastRun: reading.status.latestRunId } : {}) });
  }

  forget(review: ReviewId, chain: ChainN): void {
    this.#watch.forget(keyOf(review, chain));
  }

  /**
   * Sends the chain's waiting questions in one message, unless a run still has some or T3 refused one. It runs in the
   * chain's lane. `settled` is what a question on a settled review is refused with.
   */
  async send(id: ReviewId, n: ChainN, settled: string): Promise<void> {
    for (;;) {
      const review = this.#store.review(id);
      const project = review === null ? null : this.#store.project(review.projectId);
      if (this.#host.closed() || review === null || project === null) return;
      const tip = this.#ready(id, n) === null ? null : await this.#host.private.tip(review, project);
      // The rows are read again once git answers. From here to the send nothing waits, so what is sent is what is marked.
      const now = this.#store.review(id);
      const row = this.#ready(id, n);
      if (this.#host.closed() || tip === null || now === null || row === null) return;
      const asks = this.#owed(row);
      if (now.settledAt !== null) {
        for (const ask of asks) this.#store.failAsk(id, n, ask.seq, settled);
        this.#host.changed(id);
        return;
      }
      const thread = threadOf(row);
      const { entries } = row.facts;
      const asked = this.#asked(id, n);
      const answeredAt = entries.findLastIndex((entry) => entry.kind === "reply" && entry.by.kind === "ask");
      const owed = new Set(asks.map((ask) => ask.seq));
      const { anchor } = row;
      const message = questionPrompt({
        subject: { about: anchor, origin: this.#store.local<Origin>(id, ORIGIN, String(n)), item: anchor.kind === "review" || row.goneAt !== null ? null : this.#host.item(id, anchor.item), git: tip.git },
        fresh: thread === null,
        conversation: entries.filter((entry, i) => !owed.has(entry.seq) && (thread === null || i > answeredAt)),
        questions: asks.map((ask) => ({ text: ask.text, clarify: asked.clarify.includes(ask.seq) })),
      });
      const at = (): string => this.#host.now().toISOString();

      if (thread === null) {
        const first = asks[0]!;
        const started = await startReadOnly(this.#host.private, this.#host.start, now, project, "question", { title: askTitle(first.text), message, chain: n });
        if (this.#host.closed()) return;
        if (started.kind === "failed") {
          this.#store.setAskStartError(id, n, started.error);
          this.#host.changed(id);
          return;
        }
        if (!this.#store.setAskThread(id, n, started.thread, first.seq, at())) return;
        this.#store.transaction(() => {
          for (const ask of asks.slice(1)) this.#store.markAskSent(id, n, ask.seq, started.thread, at());
          this.#save(id, n, { lastRun: null, problem: null });
        });
        this.#working(id, n, started.thread);
        return;
      }

      const sent = await (this.#host.private.send?.(id, thread, message) ?? this.#host.bridge.send(thread, message)).catch((e: unknown): SendResult => ({ kind: "failed", error: reason(e) }));
      if (this.#host.closed()) return;
      if (sent.kind === "gone") {
        // A new session is given the whole conversation, so nothing is lost with the old one.
        if (!this.#store.dropAskThread(id, n, thread)) return;
        this.forget(id, n);
        continue;
      }
      const wrote = this.#store.transaction(() => asks.map((ask) => (sent.kind === "sent" ? this.#store.markAskSent(id, n, ask.seq, thread, at()) : this.#store.markAskFailed(id, n, ask.seq, thread, sent.error))).every(Boolean));
      if (!wrote) return;
      if (sent.kind === "sent") this.#working(id, n, thread);
      else this.#host.changed(id);
      return;
    }
  }

  /** The chain, when it has questions that may be sent now: each waits, none was refused and no run has others. */
  #ready(id: ReviewId, n: ChainN): ChainRow | null {
    const row = this.#store.chain(id, n);
    if (row === null || (row.ask.kind === "none" && row.ask.error !== null)) return null;
    const owed = this.#owed(row);
    return owed.length > 0 && owed.every((ask) => ask.delivery.state === "waiting") ? row : null;
  }

  #working(id: ReviewId, n: ChainN, thread: ThreadId): void {
    this.#sent.set(keyOf(id, n), { review: id, n });
    this.forget(id, n);
    this.#host.changed(id);
    this.#watch.readNow(this.#watched(id, n, thread));
  }

  #watched(id: ReviewId, n: ChainN, thread: ThreadId): Watched<AskStatus> {
    return {
      key: keyOf(id, n),
      thread,
      kind: "ask",
      name: `the session of chain ${n} of review ${id}`,
      now: () => {
        const review = this.#store.review(id);
        const row = this.#store.chain(id, n);
        if (review === null || row === null || threadOf(row) !== thread) return null;
        return () => this.status(review, row) ?? { kind: "answered" };
      },
      link: (link) => this.#store.setAskLink(id, n, thread, link),
      changed: () => this.#host.changed(id),
    };
  }

  /** The poller's tick: one reading of each session that owes an answer, then the answers of the runs that ended. */
  async poll(): Promise<void> {
    const due = (): { readonly review: ReviewId; readonly n: ChainN; readonly thread: ThreadId }[] =>
      [...this.#sent].flatMap(([key, { review, n }]) => {
        const row = this.#store.chain(review, n);
        const thread = row === null ? null : threadOf(row);
        if (row === null || thread === null || this.#inFlight(row).length === 0) {
          this.#sent.delete(key);
          return [];
        }
        // A settled review's runs are left alone, and read again if the user brings it back.
        return this.#store.review(review)?.settledAt !== null || this.#asked(review, n).problem !== null ? [] : [{ review, n, thread }];
      });
    await this.#watch.poll(() => due().map(({ review, n, thread }) => this.#watched(review, n, thread)));
    if (this.#host.closed()) return;
    for (const { review, n, thread } of due()) await this.#collect(review, n, thread);
  }

  /** Writes an ended run's last message into the chain as the answer to the questions it was sent, once. */
  async #collect(id: ReviewId, n: ChainN, thread: ThreadId): Promise<void> {
    const reading = this.#watch.reading(keyOf(id, n));
    if (runStand(reading, this.#asked(id, n).lastRun) !== "ended") return;
    const answer = await answerOf(this.#host.private, thread, reading, id);
    if (answer === null || this.#host.closed()) return;
    const run = reading?.kind === "ok" ? reading.status.latestRunId : null;
    const wrote = this.#store.transaction((): boolean => {
      const review = this.#store.review(id);
      const row = this.#store.chain(id, n);
      const asks = row === null || threadOf(row) !== thread ? [] : this.#inFlight(row);
      const last = asks.at(-1);
      if (review === null || review.settledAt !== null || last === undefined) return false;
      if (answer.kind === "failed") {
        this.#save(id, n, { problem: answer.error, lastRun: run });
        return true;
      }
      const text = answer.text.trim();
      this.#store.insertChainEntry(id, n, { kind: "reply", text: text.length > REPLY_MAX ? text.slice(0, REPLY_MAX) + CUT : text, by: { kind: "ask" } }, this.#host.now().toISOString());
      const reply = this.#store.chain(id, n)?.facts.entries.at(-1)?.seq ?? 0;
      this.#save(id, n, { answered: last.seq, lastRun: run, problem: null, answers: { ...this.#asked(id, n).answers, [reply]: asks.map((ask) => ask.seq) } });
      return true;
    });
    if (!wrote) return;
    this.forget(id, n);
    this.#host.changed(id);
    if (answer.kind === "text") this.#host.deliver(id, n);
  }
}
