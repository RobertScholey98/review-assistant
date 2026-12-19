/**
 * A chain's questions on the private provider. `Asks` owns the user's actions and the lanes, and hands over here when
 * its host has private sessions. The session is read-only and runs no `review` command: the last message of its run is
 * written into the chain as the answer, with the commit it was read at.
 *
 * A chain has one run at a time. Questions asked meanwhile wait, and go together once it is answered, so an answer is
 * never taken for that of a later question. Each run answers every question sent and not yet answered.
 *
 * A session reads the committed files of one commit, in a folder it can't leave. Once the code moves, the next question
 * starts another session on the new files, which is given the whole conversation and told what each answer was read at.
 */
import type { AgentRuntime } from "../agentRuntime";
import type { TipReading } from "../tip";
import { askDelivery, askTitle, roundAtRest } from "../machines";
import type { ChainRow, ProjectRow, Store } from "../store";
import {
  reason,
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
  type ThreadId,
} from "../types";
import { T3Watch, type Watched } from "../watch";
import { asksForChange, forbidsChange } from "./intent";
import { closing, questionPrompt } from "./prompt";
import { answerOf, deliveredOf, NO_ANSWER, runStand, sourceFor, startReadOnly, type Starter } from "./session";
import type { Clarification, Delivered, Origin, PrivateSessions } from "./types";

/** The private provider and the reading of git, which a question names its commits from. */
export type PrivateQuestions = PrivateSessions & { readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading> };

export type QuestionsHost = {
  readonly store: Store;
  readonly bridge: Pick<AgentRuntime, "status">;
  readonly private: PrivateQuestions;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  readonly track: (work: Promise<void>) => void;
  readonly changed: (review: ReviewId) => void;
  readonly shown: (thread: ShownThread, shown: Shown) => void;
  readonly start: Starter;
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
  /**
   * The replies to such questions that turned out to be plain answers. Any other reply to one waits for the user, and so
   * does one from before this was kept.
   */
  readonly explained: readonly number[];
  /** The newest entry the user approved the chain at, by seq, kept once new words clear the approval. */
  readonly dismissed: number;
  /** Each answer's questions, by the seq of the reply. */
  readonly answers: Readonly<Record<string, readonly number[]>>;
  /** The folder the session reads, and the commits it holds. Null for a session from before it had one. */
  readonly reads: (Delivered & { readonly cwd: string }) | null;
  /** What each answer was read at, by the seq of the reply. One from before this was kept has none. */
  readonly sources: Readonly<Record<string, Delivered>>;
};
const NOTHING: Asked = { answered: 0, lastRun: null, problem: null, clarify: [], explained: [], dismissed: 0, answers: {}, reads: null, sources: {} };
const ASKED = "question";
export const ORIGIN = "origin";

const REPLY_MAX = 16_000;
const CUT = "\n\n_Cut here, as the answer was too long. The session has the whole of it._";

type AskEntry = Extract<ChainEntry, { readonly kind: "ask" }>;
const keyOf = (review: ReviewId, chain: ChainN): string => `${review}:${chain}`;
const threadOf = (chain: ChainRow): ThreadId | null => (chain.ask.kind === "started" ? chain.ask.thread : null);

/** Every reply that asked the user to decide, oldest first, with the newest question it came from. */
const clarifications = ({ answers, clarify, explained }: Asked): Clarification[] =>
  Object.entries(answers)
    .flatMap(([seq, questions]): Clarification[] => {
      const question = questions.findLast((one) => clarify.includes(one));
      return question === undefined || explained.includes(Number(seq)) ? [] : [{ question, reply: Number(seq) }];
    })
    .sort((a, b) => a.reply - b.reply);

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
    if (asked !== null) return { ...NOTHING, ...asked };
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

  sources(review: ReviewId, chain: ChainN): Asked["sources"] {
    return this.#asked(review, chain).sources;
  }

  /** An ambiguous question may turn out to have a straightforward answer. */
  clarificationHistory(review: ReviewId, chain: ChainN) {
    const asked = this.#asked(review, chain);
    return asked.clarify.length ? {
      clarifying: asked.clarify,
      clarificationReplies: clarifications(asked).map(pair => pair.reply),
    } : {};
  }

  /** The newest reply that asked the user to decide and that nothing has settled since, or null. */
  clarification(chain: ChainRow): Clarification | null {
    if (chain.facts.approvedAt !== null) return null;
    const asked = this.#asked(chain.review, chain.n);
    const { entries } = chain.facts;
    for (const { question, reply } of clarifications(asked).reverse()) {
      // Words written after the reply settle it. Those written while it was on its way do only if they ask for a change,
      // or say to make none: a further question says nothing of a choice its writer hadn't been given.
      const settled = question <= asked.dismissed || entries.some((entry) => entry.kind !== "reply" && (entry.seq > reply || (entry.seq > question && (entry.kind !== "ask" || forbidsChange(entry.text)))));
      if (!settled) return { question, reply };
    }
    return null;
  }

  /** The user approved the chain as it is, and writes in it again. What they approved stays settled. */
  dismiss(chain: ChainRow): void {
    this.#save(chain.review, chain.n, { dismissed: chain.facts.entries.at(-1)?.seq ?? 0 });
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
    while (!this.#host.closed()) {
      const review = this.#store.review(id);
      const project = review === null ? null : this.#store.project(review.projectId);
      if (review === null || project === null) return;
      const waiting = this.#ready(id, n);
      if (waiting === null) return;
      const { entries: said } = waiting.facts;
      const known = this.#asked(id, n).sources;
      const tip = await this.#host.private.tip(review, project);
      if (this.#host.closed()) return;
      const source = await sourceFor(this.#host.private, project, tip.git, {
        about: waiting.anchor,
        origin: this.#store.local<Origin>(id, ORIGIN, String(n)),
        item: this.#itemOf(id, waiting),
        files: [],
        // The newest words first, since only so many of the files they name are looked for.
        words: said.filter((entry) => entry.kind !== "comment").map((entry) => entry.text).reverse(),
        commits: Object.keys(known).map(Number).sort((a, b) => b - a).map((seq) => known[seq]?.tip ?? null),
      });
      // The rows are read again once the files are there. From here to the send nothing waits, so what is sent is what is marked.
      if (this.#host.closed()) return;
      const now = this.#store.review(id);
      const row = this.#ready(id, n);
      if (now === null || row === null) return;
      const asks = this.#owed(row);
      // A question asked meanwhile may name files of its own.
      if (asks.at(-1)?.seq !== this.#owed(waiting).at(-1)?.seq) continue;
      if (now.settledAt !== null) {
        for (const ask of asks) this.#store.failAsk(id, n, ask.seq, settled);
        this.#host.changed(id);
        return;
      }
      const had = threadOf(row);
      if (!source.ok) {
        if (had === null) this.#store.setAskStartError(id, n, source.error.message);
        else for (const ask of asks) this.#store.markAskFailed(id, n, ask.seq, had, source.error.message);
        this.#host.changed(id);
        return;
      }
      const { entries } = row.facts;
      const asked = this.#asked(id, n);
      const reads = { ...deliveredOf(source.data), cwd: source.data.cwd };
      // The discussion survives a revision or model switch. Its old session cannot change
      // the files it sees or the provider it sends to, so only continue a matching reader.
      const inspect = this.#host.private.questionSession;
      const thread = had !== null && asked.reads?.cwd === reads.cwd && (!inspect || inspect(id, had)?.current) ? had : null;
      if (had !== null && thread === null) {
        if (!this.#store.dropAskThread(id, n, had)) return;
        this.forget(id, n);
      }
      // Written down before anything is sent, so an answer found after a crash is never put down to another commit.
      this.#save(id, n, { reads });
      const answeredAt = entries.findLastIndex((entry) => entry.kind === "reply" && entry.by.kind === "ask");
      const owed = new Set(asks.map((ask) => ask.seq));
      const { anchor } = row;
      const message = questionPrompt({
        subject: { about: anchor, origin: this.#store.local<Origin>(id, ORIGIN, String(n)), item: this.#itemOf(id, row), source: source.data },
        fresh: thread === null,
        conversation: entries.filter((entry, i) => !owed.has(entry.seq) && (thread === null || i > answeredAt)),
        clarifying: new Set(clarifications(asked).map((one) => one.reply)),
        commits: new Map(Object.entries(asked.sources).map(([seq, at]) => [Number(seq), at.tip])),
        questions: asks.map((ask) => ({ text: ask.text, clarify: asked.clarify.includes(ask.seq) })),
      });
      const at = (): string => this.#host.now().toISOString();

      if (thread === null) {
        const first = asks[0]!;
        const started = await startReadOnly(this.#host.private, this.#host.start, now, project, "question", source.data, { title: askTitle(first.text), message, chain: n });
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

      const sent = await this.#host.private.send(id, thread, message).catch((e: unknown): SendResult => ({ kind: "failed", error: reason(e) }));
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

  #itemOf(id: ReviewId, { anchor, goneAt }: ChainRow): ItemContent<unknown> | null {
    return anchor.kind === "review" || goneAt !== null ? null : this.#host.item(id, anchor.item);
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
    for (const { review, n, thread } of due()) {
      if (this.#host.closed()) return;
      await this.#collect(review, n, thread);
    }
  }

  /** Writes an ended run's last message into the chain as the answer to the questions it was sent, once. */
  async #collect(id: ReviewId, n: ChainN, thread: ThreadId): Promise<void> {
    const reading = this.#watch.reading(keyOf(id, n));
    if (runStand(reading, this.#asked(id, n).lastRun) !== "ended") return;
    const answer = await answerOf(this.#host.private, thread, reading, id);
    if (answer === null || this.#host.closed()) return;
    const run = reading?.kind === "ok" ? reading.status.latestRunId : null;
    const { text, answered } = closing(answer.kind === "failed" ? "" : answer.text);
    const body = text.length > REPLY_MAX ? text.slice(0, REPLY_MAX) + CUT : text;
    const sent = this.#asked(id, n);
    const cite = this.#host.private.citations;
    const citations = body && sent.reads && cite ? await cite(id, sent.reads, body).catch(() => []) : [];
    if (this.#host.closed()) return;
    const wrote = this.#store.transaction((): boolean => {
      const review = this.#store.review(id);
      const row = this.#store.chain(id, n);
      const asks = row === null || threadOf(row) !== thread ? [] : this.#inFlight(row);
      const last = asks.at(-1);
      if (review === null || review.settledAt !== null || last === undefined) return false;
      const asked = this.#asked(id, n);
      if (asked.lastRun !== sent.lastRun || asked.answered !== sent.answered) return false;
      if (answer.kind === "failed" || text === "") {
        this.#save(id, n, { problem: answer.kind === "failed" ? answer.error : NO_ANSWER, lastRun: run });
        return true;
      }
      this.#store.insertChainEntry(id, n, { kind: "reply", text: body, by: { kind: "ask" } }, this.#host.now().toISOString());
      const reply = this.#store.chain(id, n)?.facts.entries.at(-1)?.seq ?? 0;
      const session = this.#host.private.questionSession?.(id, thread);
      const read = asked.reads === null ? {} : { [reply]: {
        tip: asked.reads.tip, base: asked.reads.base, partial: asked.reads.partial,
        ...(session && { session: session.key }),
        ...(citations.length && { citations }),
      } };
      // A session can call its work done and leave the change it was asked for undecided, so the user's words come first.
      const change = asks.findLast((ask) => asked.clarify.includes(ask.seq) && asksForChange(ask.text));
      const undecided = change !== undefined && !asks.some((ask) => ask.seq > change.seq && forbidsChange(ask.text));
      const explained = answered && !undecided ? [...asked.explained, reply] : asked.explained;
      this.#save(id, n, { answered: last.seq, explained, lastRun: run, problem: null, answers: { ...asked.answers, [reply]: asks.map((ask) => ask.seq) }, sources: { ...asked.sources, ...read } });
      return true;
    });
    if (!wrote) return;
    this.forget(id, n);
    this.#host.changed(id);
    if (answer.kind === "text") this.#host.deliver(id, n);
  }
}
