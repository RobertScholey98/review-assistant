/**
 * Learn: a document that grows as the user asks. It starts from a selection, or as a copy of a landed dive, which keeps
 * its own words. A small model offers questions meanwhile, and blank words give a general explainer.
 *
 * Every version is kept, and `current` names the one shown. A question's answer is a new version, written only once its
 * session's last message has been read, checked against the code and found to fit. Until then, and after any failure, the
 * version before it stays. Each question gets a read-only session of its own with the document in its message, so a lost
 * session loses nothing and an undo never leaves a session with another document in mind. It reads the committed files of
 * one commit, and its answer is checked against that commit and dated by it, even if the code moved while it was written.
 *
 * The rows are private to the review and no agent's context reads them.
 */
import type { AgentRuntime } from "../agentRuntime";
import { SETTLED_REFUSAL, WORDS_MAX } from "../conversation";
import { type TipReading } from "../tip";
import { fingerprint, type Git } from "../git";
import { CLOSED_BEFORE_START, Lanes, unfinished } from "../lanes";
import { QUIET_POLLS, roundAtRest } from "../machines";
import type { ProjectRow, Store } from "../store";
import {
  DIVE_QUOTE_MAX,
  fail,
  ok,
  reason,
  type AskStatus,
  type ChainAnchor,
  type ItemContent,
  type ItemId,
  type Result,
  type ReviewId,
  type ReviewSummary,
  type Shown,
  type ShownThread,
  type StartResult,
  type ThreadId,
} from "../types";
import { T3Watch, type Watched } from "../watch";
import { cite, fromDive, LEARN_MAX, leftBehind, nearQuotes, readEdits, readSuggestions, readWritten, revised, written, type At, type Change, type Draft, type Edit } from "./document";
import { originOf, seenAt } from "./origin";
import { digest } from "../decisions/ranges";
import { CHAT_BYTES, CHAT_FILES, CHAT_IMAGE_BYTES, chatAnswer, chatWords, isChatImage, sameContent, sameMessage, type ChatFile, type ChatUpload, type ChatMessage, type ChatAction, type ChatThread } from "./chat";
import { chatPrompt, learnPrompt, suggestPrompt, type LearnJob, type Refused, type Subject } from "./prompt";
import { answerOf, deliveredOf, NO_ANSWER, runStand, sourceFor, startReadOnly, type Starter } from "./session";
import type { LearnAction, LearnDocument, LearnN, LearnQuestion, LearnQuote, LearnRevision, LearnSource, LearnStart, LearnView, PrivateSessions, QuestionState, RevisionCause, Source, Suggestions } from "./types";

export type LearnHost = {
  readonly store: Store;
  readonly git: Git;
  readonly bridge: Pick<AgentRuntime, "status">;
  readonly sessions: PrivateSessions;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly closed: () => boolean;
  /** Keeps background work where the service's `idle` can wait for it. `work` never rejects. */
  readonly track: (work: Promise<void>) => void;
  readonly changed: (review: ReviewId) => void;
  readonly shown: (thread: ShownThread, shown: Shown) => void;
  readonly tip: (review: ReviewSummary, project: ProjectRow) => Promise<TipReading>;
  readonly start: Starter;
  readonly item: (review: ReviewId, item: ItemId) => ItemContent<unknown> | null;
};

type Question = Omit<LearnQuestion, "state"> & {
  readonly state: Exclude<QuestionState, { readonly kind: "blocked" }>;
  /** The version it was asked to revise, once it is sent. */
  readonly chat?: ChatMessage;
  readonly base: number | null;
  /** Its one answer that couldn't be used, which a second session is shown. */
  readonly refused: Refused | null;
};
type StoredSuggestions = Exclude<Suggestions, { readonly kind: "working" }> | { readonly kind: "working"; readonly thread: ThreadId | null };
export type Row = {
  /** Chat uses the same private read-only queue, without generating a document or suggestions. */
  readonly chat?: true;
  readonly n: LearnN;
  readonly source: LearnSource;
  readonly suggestions: StoredSuggestions;
  readonly questions: readonly Question[];
  readonly current: number | null;
  /** The next passage's number. It only grows, so an undone passage's id is never given to another. */
  readonly nextPassage: number;
  readonly createdAt: string;
};

const LEARN = "learn";
const REVISION = "learn-revision";
const SUGGESTING = 0;
const NOT_AT_REST = "Only a question that failed or was stopped can be asked again.";
const NOT_CHECKED = "Git can't read the code now, so the answer couldn't be checked. Ask again.";
const keyOf = (review: ReviewId, n: LearnN): string => `${review}:${n}`;
const titled = (words: string): string => {
  const title = `LEARN - ${words.replace(/\s+/g, " ").trim()}`;
  return title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title;
};

/** A commit's files, as a version rests on them. */
type CodeAt = At & { readonly blobs: ReadonlyMap<string, string> };

/** A session a document waits on: one question's, or the suggestions' as question 0. */
type Job = { readonly review: ReviewId; readonly n: LearnN; readonly question: number; readonly thread: ThreadId };

export class Learn {
  readonly #host: LearnHost;
  readonly #store: Store;
  readonly #watch: T3Watch<AskStatus>;
  /** One lane for each document, so its questions are answered in order, each on the version before it. */
  readonly #lanes: Lanes;
  /** The documents with a session at work. The rows decide, and this spares each poll a read of every review. */
  readonly #busy = new Map<string, { readonly review: ReviewId; readonly n: LearnN }>();

  constructor(host: LearnHost) {
    this.#host = host;
    this.#store = host.store;
    this.#watch = new T3Watch<AskStatus>({ bridge: host.bridge, closed: host.closed, track: host.track, log: host.log, rests: roundAtRest, shown: host.shown, restPolls: 1 });
    this.#lanes = new Lanes(host.track);
  }

  /** What an app that closed left behind. A session at work is read again, and a start that never answered has failed. */
  reopen(): void {
    for (const { id, settledAt } of this.#store.reviews()) {
      for (const row of this.#rows(id)) {
        const failed = { kind: "failed", error: CLOSED_BEFORE_START } as const;
        const questions = row.questions.map((question): Question => (question.state.kind === "working" && question.state.thread === null ? { ...question, state: failed } : question));
        this.#save(id, { ...row, questions, suggestions: row.suggestions.kind === "working" && row.suggestions.thread === null ? failed : row.suggestions });
        this.#busy.set(keyOf(id, row.n), { review: id, n: row.n });
        if (settledAt === null) this.#drive(id, row.n);
      }
    }
  }

  // ---- rows ----

  #at(): string {
    return this.#host.now().toISOString();
  }
  #row(id: ReviewId, n: LearnN): Row | null {
    return this.#store.records.get(id, LEARN, String(n));
  }
  #rows(id: ReviewId): Row[] {
    return [...this.#store.records.all(id, LEARN).values()].sort((a, b) => a.n - b.n);
  }
  #save(id: ReviewId, row: Row): void {
    this.#store.records.set(id, LEARN, String(row.n), row);
  }
  #setQuestion(id: ReviewId, n: LearnN, question: number, change: Partial<Question>): void {
    const row = this.#row(id, n);
    if (row !== null) this.#save(id, { ...row, questions: row.questions.map((one) => (one.n === question ? { ...one, ...change } : one)) });
  }
  #revision(id: ReviewId, n: LearnN, revision: number | null): LearnRevision | null {
    return revision === null ? null : this.#store.records.get(id, REVISION, `${n}/${revision}`);
  }
  #revisions(id: ReviewId, n: LearnN): LearnRevision[] {
    const found: LearnRevision[] = [];
    for (let at = this.#revision(id, n, 1); at !== null; at = this.#revision(id, n, at.n + 1)) found.push(at);
    return found;
  }

  /** Writes a version and shows it, inside the caller's transaction. */
  #write(id: ReviewId, row: Row, change: Change, cause: RevisionCause, at: CodeAt | null): LearnRevision {
    const { about } = row.source;
    const files = [...new Set([...(about.kind === "diff" ? [about.diff.file] : []), ...change.document.passages.flatMap((passage) => passage.citations.map((cited) => cited.file))])].sort();
    const blobs = Object.fromEntries((about.kind === "section" || about.kind === "item" ? [...new Set([...files, ...(this.#host.item(id, about.item)?.files ?? [])])] : files).map((file) => [file, at?.blobs.get(file) ?? null]));
    const parent = this.#revision(id, row.n, row.current);
    // A document written whole was checked whole. One that was only edited may keep words about older code.
    const behind = parent === null || cause.kind !== "question" ? [] : leftBehind(parent, change, blobs);
    const revision: LearnRevision = {
      n: this.#revisions(id, row.n).length + 1,
      parent: row.current,
      cause,
      document: change.document,
      added: change.added,
      replaced: change.replaced,
      tip: at?.tip ?? null,
      blobs,
      ...(behind.length === 0 ? {} : { behind }),
      at: this.#at(),
    };
    this.#store.records.set(id, REVISION, `${row.n}/${revision.n}`, revision);
    this.#save(id, { ...row, current: revision.n, nextPassage: change.next });
    return revision;
  }

  // ---- reading ----

  /** A document as its dialog draws it, or null when the review has none by that number. `tip` null leaves `stale` unknown. */
  view(review: ReviewSummary, n: LearnN, tip: TipReading | null): LearnView | null {
    const row = this.#row(review.id, n);
    return row === null || row.chat ? null : this.#viewOf(review, row, tip, true);
  }

  /** Every document of a review, by number, to reopen or to link from the words it began with. */
  list(review: ReviewSummary, tip: TipReading | null): LearnView[] {
    return this.#rows(review.id).filter(row => !row.chat).map((row) => this.#viewOf(review, row, tip));
  }

  chats(review: ReviewSummary): ChatThread[] {
    return this.#rows(review.id).filter(row => row.chat).map(row => ({
      item: row.source.about.kind === "review" ? null : row.source.about.item,
      turns: row.questions.map(q => {
        const blocked = q.state.kind === "working" && q.state.thread && runStand(this.#watch.reading(`${keyOf(review.id, row.n)}:${q.n}`), null) === "blocked" ? q.state.thread : null;
        const promotion=q.chat?.answer && q.chat.suggestion ? digest([review.id,row.n,q.n,q.chat.key,q.chat.answer,q.chat.suggestion,q.read,q.chat.itemRevision]) : undefined;
        return { ...q.chat!, promotion, n: q.n, read: q.read, state: blocked ? { kind: "blocked", thread: blocked } : q.state };
      }),
    }));
  }

  #chat(id: ReviewId, item: ItemId | null) {
    return this.#rows(id).find(row => row.chat && (row.source.about.kind === "review" ? null : row.source.about.item) === item);
  }

  /** Called inside the transaction which adds the pending request. */
  recordComment(id: ReviewId, item: ItemId | null, turn: number, comment: NonNullable<ChatMessage["comment"]>) {
    const row = this.#chat(id, item)!;
    const question = row.questions.find(q => q.n === turn)!;
    this.#setQuestion(id, row.n, turn, { chat: { ...question.chat!, comment } });
  }

  /**
   * The answer to a message whose key the review's chats already hold, or null when the key is new. A key stands for
   * one message. The same one again is answered as sent and nothing is sent. Other parts, files or another model
   * under it, or the same ones in another chat, are another message, which is refused and not sent.
   */
  sentBefore(id: ReviewId, action: Extract<ChatAction, { kind: "send" }>): Result<null> | null {
    for (const row of this.#rows(id)) {
      if (!row.chat) continue;
      const sent = row.questions.find(q => q.chat?.key === action.key)?.chat;
      if (!sent) continue;
      const item = row.source.about.kind === "review" ? null : row.source.about.item;
      return item === action.item && sameMessage(sent, action) ? ok(null)
        : fail("invalid_action", "That message key was already used for a different message, so this one was not sent.");
    }
    return null;
  }

  /**
   * What a file or its removal is answered when its ID was used before, or null when this is the first of either. The
   * file's ID names both. The same file again is answered as attached and nothing is written. Another file under the
   * ID, or the same one for another chat, is refused and the first stays. A removal is final for its ID: without that,
   * an attach that arrives after it would store the file again with nothing left to remove it. Like a message sent
   * again, each is looked for before anything that can have changed since, such as the review being settled.
   */
  fileBefore(id: ReviewId, action: Extract<ChatAction, { kind: "attach" | "detach" }>): Result<null> | null {
    const { records } = this.#store;
    if (action.kind === "detach") return records.get(id, "chat-removed", action.id) ? ok(null) : null;
    const { data, ...file } = action.file;
    const saved = records.get(id, "chat-file", file.id);
    if (saved) {
      return saved.item === action.item && sameContent(saved.file, file) && records.get(id, "chat-bytes", file.id) === data
        ? ok(null) : fail("invalid_action", "That file ID was already used for another file. Choose the file again.");
    }
    return records.get(id, "chat-removed", file.id) ? fail("invalid_action", "This file was removed from the chat. Choose it again to attach it.") : null;
  }

  chat(review: ReviewSummary, action: Exclude<ChatAction, { kind: "comment" }>): Result<null> {
    const { item } = action;
    const id = review.id;
    const found = this.#chat(id, item);
    // Keep bytes out of navigation, review projections, prompts, and the shared source snapshot.
    if (action.kind === "attach") {
      const { data, ...file } = action.file;
      if (item !== null && !this.#store.item(id, item)) return fail("not_found", "This review item no longer exists.");
      const image = isChatImage(file.mimeType);
      if (file.sizeBytes < 1 || file.sizeBytes > (image ? CHAT_IMAGE_BYTES : CHAT_BYTES) || image !== (file.type === "image") ||
          Buffer.from(data, "base64").length !== file.sizeBytes) {
        return fail("usage", "This file could not be attached. Choose it again.");
      }
      this.#store.transaction(() => {
        this.#store.records.set(id, "chat-file", file.id, { item, file });
        this.#store.records.set(id, "chat-bytes", file.id, data);
      });
      return ok(null);
    }
    if (action.kind === "detach") {
      const saved = this.#store.records.get(id, "chat-file", action.id);
      // A file that a message carries stays with it, and so does one of another chat. Any other ID is marked removed,
      // also one that holds no file yet: its attach may still be on its way.
      const stays = saved ? saved.item !== item || this.#rows(id).some(row => row.questions.some(q => q.chat?.files?.some(f => f.id === action.id))) : false;
      if (!stays) {
        this.#store.transaction(() => {
          this.#store.records.set(id, "chat-file", action.id, null);
          this.#store.records.set(id, "chat-bytes", action.id, null);
          this.#store.records.set(id, "chat-removed", action.id, true);
        });
      }
      return ok(null);
    }
    if (action.kind !== "send") {
      if (!found) return fail("not_found", "This conversation no longer exists.");
      if (action.turn !== found.questions.at(-1)?.n) return fail("invalid_action", "Only the latest message can be retried or stopped.");
      return this.act(review, found.n, { kind: action.kind, question: action.turn }, true);
    }
    const before = this.sentBefore(id, action);
    if (before !== null) return before;
    if (found?.questions.some(q => q.state.kind === "working" || q.state.kind === "waiting")) return fail("invalid_action", "Wait for the current answer or stop it first.");
    const files: ChatFile[] = [];
    for (const key of action.files ?? []) {
      const saved = this.#store.records.get(id, "chat-file", key);
      if (!saved || saved.item !== item) return fail("invalid_action", "A file is missing from this chat. Remove it and attach it again.");
      files.push(saved.file);
    }
    if (files.length > CHAT_FILES || files.reduce((sum, file) => sum + file.sizeBytes, 0) > CHAT_BYTES) return fail("usage", "Attach up to 8 files totalling 32 MB.");
    const text = chatWords(action.parts) || (files.length ? "Explain the attached files in the context of this review." : "");
    if (!text || text.length > 32000) return fail("usage", "Send a message of up to 32,000 characters, including citations.");
    const at = this.#at();
    const about: ChainAnchor = item === null ? { kind: "review" } : { kind: "item", item };
    const itemRevision = item === null ? undefined : this.#store.item(id, item)?.revision;
    if (item !== null && itemRevision === undefined) return fail("not_found", "This review item no longer exists.");
    const origin = originOf({ about, seen: null, tip: null, itemRevision: itemRevision ?? null, at });
    const row: Row = found ?? {
      chat: true, n: ((this.#rows(id).at(-1)?.n ?? 0) + 1) as LearnN,
      source: { about, origin, dive: null }, current: null, questions: [], nextPassage: 1, createdAt: at, suggestions: { kind: "none" },
    };
    const chat = { key: action.key, parts: action.parts, itemRevision, model: action.model, files: files.length ? files : undefined };
    const next: Question = { n: row.questions.length + 1, kind: "ask", text, chat, quotes: [], state: { kind: "waiting" }, base: null, refused: null, at };
    this.#save(id, { ...row, questions: [...row.questions, next] });
    this.#drive(id, row.n);
    this.#host.changed(id);
    return ok(null);
  }

  #viewOf(review: ReviewSummary, row: Row, tip: TipReading | null, includePrevious = false): LearnView {
    const revisions = this.#revisions(review.id, row.n);
    const current = revisions.find((revision) => revision.n === row.current) ?? null;
    const previous = includePrevious && current?.parent != null ? revisions.find(r => r.n === current.parent) : undefined;
    const blobs = tip?.tipBlobs ?? null;
    return {
      n: row.n,
      source: row.source,
      suggestions: row.suggestions.kind === "working" ? { kind: "working" } : row.suggestions,
      questions: row.questions.map(({ base: _base, refused: _refused, ...question }): LearnQuestion => {
        const { state } = question;
        if (state.kind !== "working" || state.thread === null) return question;
        const blocked = runStand(this.#watch.reading(`${keyOf(review.id, row.n)}:${question.n}`), null) === "blocked";
        return blocked ? { ...question, state: { kind: "blocked", thread: state.thread } } : question;
      }),
      current,
      ...(previous && { previous }),
      revisions: revisions.map(({ document: _document, blobs: _blobs, ...revision }) => revision),
      canUndo: current !== null && current.parent !== null,
      // Words copied from a dive whose code had already moved name no commit, so they are behind until they are rebuilt.
      stale: current === null || blobs === null ? null : current.tip === null || (current.behind ?? []).length > 0 || Object.entries(current.blobs).some(([file, blob]) => (blobs.get(file) ?? null) !== blob),
      createdAt: row.createdAt,
    };
  }

  // ---- the user ----

  /**
   * Opens a document on a selection, or on a landed dive, whose words are its first version. A dive already opened gives
   * the document it has. `Reviews` runs it in the review's queue.
   */
  async open(review: ReviewSummary, project: ProjectRow, from: LearnStart): Promise<Result<{ readonly learn: LearnN }>> {
    const id = review.id;
    if ("dive" in from) {
      const had = this.#rows(id).find((row) => row.source.dive === from.dive);
      if (had !== undefined) return ok({ learn: had.n });
    }
    if (review.settledAt !== null) return fail("invalid_action", SETTLED_REFUSAL);
    const dive = "dive" in from ? this.#store.dive(id, from.dive) : null;
    const landed = dive?.facts.kind === "landed" && dive.facts.removedAt === null && dive.facts.goneAt === null ? dive.facts : null;
    if ("dive" in from && (dive === null || landed === null)) return fail("invalid_action", `Dive ${from.dive} is not a landed dive on the page, so it can't be opened in Learn.`);
    const about: ChainAnchor = "about" in from ? from.about : dive!.diff !== null ? { kind: "diff", item: dive!.item, diff: dive!.diff, quote: dive!.quote } : { kind: "section", item: dive!.item, section: dive!.section, quote: dive!.quote };
    const noItem = () => (about.kind !== "review" && this.#host.item(id, about.item) === null ? fail("not_found", `review ${id} has no item ${about.item}`) : null);
    const missing = noItem();
    if (missing !== null) return missing;
    if ((about.kind === "section" || about.kind === "diff") && (about.quote.trim() === "" || about.quote.length > DIVE_QUOTE_MAX)) {
      return fail("usage", `a selection is 1 to ${DIVE_QUOTE_MAX.toLocaleString("en-GB")} characters`);
    }
    const tip = await this.#host.tip(review, project).catch(() => null);
    const at = this.#atTip(project, tip);
    const seeded = landed === null ? null : await fromDive(landed.content, at);
    if (this.#host.closed()) return fail("unavailable", "revdoc is closing.");
    const gone = noItem();
    if (gone !== null) return gone;
    // A dive written against other code than the tip's can't say it was read at this commit.
    const fresh = landed !== null && tip?.tipBlobs != null && fingerprint(landed.files, tip.tipBlobs) === landed.rev;
    const now = this.#at();
    const n = this.#store.transaction((): LearnN => {
      const next = ((this.#rows(id).at(-1)?.n ?? 0) + 1) as LearnN;
      const origin = originOf({ about, seen: "about" in from ? seenAt(from.seen) : null, tip: landed === null || fresh ? tip : null, itemRevision: about.kind === "review" ? null : (this.#store.item(id, about.item)?.revision ?? null), at: now });
      const row: Row = { n: next, source: { about, origin, dive: dive?.n ?? null }, suggestions: landed === null ? { kind: "working", thread: null } : { kind: "none" }, questions: [], current: null, nextPassage: 1, createdAt: now };
      this.#save(id, row);
      if (seeded !== null && dive !== null) this.#write(id, row, seeded, { kind: "dive", dive: dive.n }, fresh ? at : null);
      return next;
    });
    if (landed === null) this.#suggest(id, n);
    this.#host.changed(id);
    return ok({ learn: n });
  }

  /** What the user does to a document. `Reviews` runs it in the review's queue. Undo and Restore need no provider, so a settled review allows them. */
  act(review: ReviewSummary, n: LearnN, action: LearnAction, chat = false): Result<null> {
    const id = review.id;
    const row = this.#row(id, n);
    if (row === null || !!row.chat !== chat) return fail("not_found", `review ${id} has no Learn document ${n}`);
    if (review.settledAt !== null && action.kind !== "undo" && action.kind !== "restore" && action.kind !== "stop") return fail("invalid_action", SETTLED_REFUSAL);
    const add = (kind: Question["kind"], text: string, quotes: readonly LearnQuote[], on: number | null = null): void =>
      this.#save(id, { ...row, questions: [...row.questions, { n: (row.questions.at(-1)?.n ?? 0) + 1, kind, text, quotes, on, at: this.#at(), state: { kind: "waiting" }, base: null, refused: null }] });
    switch (action.kind) {
      case "ask": {
        const text = action.text.trim();
        const quotes = (action.quotes ?? []).map((quote) => ({ ...quote, comment: quote.comment.trim() }));
        if (text.length > WORDS_MAX || quotes.some((quote) => quote.comment.length > WORDS_MAX || quote.quote.trim() === "" || quote.quote.length > DIVE_QUOTE_MAX)) {
          return fail("usage", `a question and each comment are at most ${WORDS_MAX.toLocaleString("en-GB")} characters, and each quoted passage 1 to ${DIVE_QUOTE_MAX.toLocaleString("en-GB")}`);
        }
        const on = action.on ?? row.current;
        const passages = new Set((this.#revision(id, n, on)?.document.passages ?? []).map((passage) => passage.id));
        const unknown = quotes.find((quote) => !passages.has(quote.passage));
        if (unknown !== undefined) return fail("invalid_action", `The document ${action.on === undefined ? "shown" : `at version ${action.on}`} has no passage ${unknown.passage}.`);
        const first = row.current === null && !row.questions.some((question) => question.state.kind === "waiting" || question.state.kind === "working");
        if (text === "" && !first && !quotes.some((quote) => quote.comment !== "")) return fail("usage", "Write a question, or a comment on a passage you quoted.");
        add("ask", text, quotes, quotes.length === 0 ? null : on);
        break;
      }
      case "rebuild": {
        if (row.current === null) return fail("invalid_action", "There is no document to rebuild yet. Ask a question first.");
        if (row.questions.some((question) => question.kind === "rebuild" && (question.state.kind === "waiting" || question.state.kind === "working"))) return ok(null);
        add("rebuild", "", []);
        break;
      }
      case "retry": {
        const question = row.questions.find((one) => one.n === action.question);
        if (question === undefined) return fail("not_found", `document ${n} has no question ${action.question}`);
        if (question.state.kind !== "failed" && question.state.kind !== "stopped") return fail("invalid_action", NOT_AT_REST);
        this.#setQuestion(id, n, question.n, { state: { kind: "waiting" }, refused: null, base: null, read: null });
        break;
      }
      case "stop": {
        const question = row.questions.find((one) => one.n === action.question);
        if (question === undefined) return fail("not_found", `document ${n} has no question ${action.question}`);
        if (question.state.kind === "working" && question.state.thread) this.#interrupt(id, question.state.thread);
        if (question.state.kind === "waiting" || question.state.kind === "working") this.#setQuestion(id, n, question.n, { state: { kind: "stopped" } });
        break;
      }
      case "undo": {
        const parent = this.#revision(id, n, row.current)?.parent ?? null;
        if (parent === null) return fail("invalid_action", "There is no earlier version to go back to.");
        this.#save(id, { ...row, current: parent });
        break;
      }
      case "restore": {
        if (this.#revision(id, n, action.revision) === null) return fail("not_found", `document ${n} has no version ${action.revision}`);
        this.#save(id, { ...row, current: action.revision });
        break;
      }
      case "suggest": {
        if (row.suggestions.kind === "working") return ok(null);
        this.#save(id, { ...row, suggestions: { kind: "working", thread: null } });
        this.#suggest(id, n);
        break;
      }
    }
    if (action.kind !== "undo" && action.kind !== "restore") this.#drive(id, n);
    this.#host.changed(id);
    return ok(null);
  }

  // ---- sessions ----

  #atTip(project: ProjectRow, tip: TipReading | null): CodeAt | null {
    const blobs = tip?.tipBlobs ?? null;
    return tip === null || tip.git.kind !== "ok" || blobs === null ? null : this.#codeAt(project, tip.git.tipSha, blobs);
  }
  #codeAt(project: ProjectRow, tip: string, blobs: ReadonlyMap<string, string>): CodeAt {
    return {
      tip,
      blobs,
      text: async (file) => {
        const blob = blobs.get(file);
        return blob === undefined ? null : this.#host.git.text(project.repoPath, blob);
      },
    };
  }

  #found(id: ReviewId, n: LearnN): { readonly review: ReviewSummary; readonly project: ProjectRow; readonly row: Row } | null {
    if (this.#host.closed()) return null;
    const review = this.#store.review(id);
    const project = review === null ? null : this.#store.project(review.projectId);
    const row = this.#row(id, n);
    return review === null || project === null || row === null ? null : { review, project, row };
  }

  #subject(id: ReviewId, { source: { about, origin } }: Row, source: Source): Subject {
    return { about, origin, item: about.kind === "review" ? null : this.#host.item(id, about.item), source };
  }

  #chatRequest(review: ReviewSummary, row: Row, question: Question, source: Source) {
    const subject = this.#subject(review.id, row, source);
    const scope = [review.title];
    if (subject.about.kind === "review") {
      const items = this.#store.items(review.id);
      for (const { id } of items.slice(0, 100)) {
        const content = this.#host.item(review.id, id);
        if (content) scope.push(content.title + " — " + content.summary.slice(0, 320));
      }
      if (items.length > 100) scope.push("Only the first 100 of " + items.length + " review items are listed.");
    }
    const earlier = row.questions.filter(q => q.n < question.n && q.chat?.answer).slice(-16).flatMap(q => [
      "Reviewer: " + q.text,
      "Assistant at " + q.read?.tip + ": " + q.chat?.answer,
      ...(q.chat?.suggestion ? ["Suggestion: " + q.chat.suggestion] : []),
      ...(q.chat?.comment ? ["Comment added: " + q.chat.comment.text] : []),
    ]).join("\n").slice(-48000).split("\n");
    return {
      title: "Chat · " + (subject.item?.title ?? "Overview").slice(0, 80),
      model: question.chat?.model,
      message: chatPrompt(subject, earlier, question.text, scope),
    };
  }

  /** The committed files for one session of a document: what it is about, what it cites and what its words name. */
  async #source(id: ReviewId, project: ProjectRow, { source: { about, origin } }: Row, tip: TipReading, revision: LearnRevision | null, question: Question | null): Promise<Result<Source>> {
    const cited = revision?.document.passages.flatMap((passage) => passage.citations) ?? [];
    return sourceFor(this.#host.sessions, project, tip.git, {
      about, origin, item: about.kind === "review" ? null : this.#host.item(id, about.item),
      files: cited.map((one) => one.file),
      words: question === null ? [] : [question.text, ...question.quotes.flatMap((quote) => [quote.comment, quote.quote])],
      commits: [revision?.tip ?? null, ...cited.map((one) => one.revision)],
    });
  }

  /** Asks the small model for questions. It has no lane, so it never holds up what the user types. */
  #suggest(id: ReviewId, n: LearnN): void {
    const set = (suggestions: StoredSuggestions): void => {
      const row = this.#host.closed() ? null : this.#row(id, n);
      if (row?.suggestions.kind !== "working") return;
      this.#save(id, { ...row, suggestions });
      this.#host.changed(id);
    };
    const run = async (): Promise<void> => {
      const found = this.#found(id, n);
      if (found === null) return;
      const { review, project, row } = found;
      const tip = await this.#host.tip(review, project);
      if (this.#host.closed()) return;
      const source = await this.#source(id, project, row, tip, null, null);
      if (!source.ok) return set({ kind: "failed", error: source.error.message });
      if (this.#found(id, n)?.row.suggestions.kind !== "working") return;
      const message = suggestPrompt(this.#subject(id, row, source.data));
      const started = await startReadOnly(this.#host.sessions, this.#host.start, review, project, "suggest", source.data, { title: titled("suggested questions"), message, learn: n });
      if (this.#host.closed()) return;
      if (started.kind === "failed") return set({ kind: "failed", error: started.error });
      set({ kind: "working", thread: started.thread });
      this.#reads({ review: id, n, question: SUGGESTING, thread: started.thread });
    };
    this.#host.track(run().catch((e: unknown) => set({ kind: "failed", error: unfinished(e) })));
  }

  #interrupt(id: ReviewId, thread: ThreadId) {
    const stop = this.#host.sessions.stop;
    if (stop) this.#host.track(stop(id, thread).catch(() => undefined));
  }

  /** Puts the document's next question behind whatever its lane is doing. Calling it twice is harmless. */
  #drive(id: ReviewId, n: LearnN): void {
    this.#lanes.add(
      keyOf(id, n),
      () => this.#next(id, n),
      (e: unknown) => {
        this.#host.log(`Learn document ${n} of review ${id} couldn't go on: ${reason(e)}`);
        if (this.#host.closed()) return;
        const row = this.#row(id, n);
        for (const question of row?.questions ?? []) if (question.state.kind === "working" && question.state.thread === null) this.#setQuestion(id, n, question.n, { state: { kind: "failed", error: unfinished(e) } });
        this.#host.changed(id);
      },
    );
  }

  /** Starts the oldest waiting question's session, unless one is at work. One that can't start has failed, and the next is tried. */
  async #next(id: ReviewId, n: LearnN): Promise<void> {
    for (;;) {
      const found = this.#found(id, n);
      if (found === null || found.review.settledAt !== null) return;
      const { review, project, row } = found;
      const question = row.questions.find((one) => one.state.kind === "waiting");
      if (question === undefined || row.questions.some((one) => one.state.kind === "working")) return;
      const since = this.#at();
      this.#setQuestion(id, n, question.n, { state: { kind: "working", thread: null, since }, base: row.current });
      this.#host.changed(id);
      const tip = await this.#host.tip(review, project);
      if (this.#host.closed()) return;
      const revision = this.#revision(id, n, row.current);
      const source = await this.#source(id, project, row, tip, revision, question);
      if (this.#host.closed()) return;
      // Stopped, or deleted with its review, while the files were prepared. Nothing is asked, and the next one goes.
      if (this.#row(id, n)?.questions.find((one) => one.n === question.n)?.state.kind !== "working") continue;
      if (source.ok) this.#setQuestion(id, n, question.n, { read: deliveredOf(source.data) });
      const attachments: ChatUpload[] = [];
      for (const file of question.chat?.files ?? []) {
        const data = this.#store.records.get(id, "chat-bytes", file.id);
        if (data) attachments.push({ ...file, data });
      }
      const started: StartResult = attachments.length !== (question.chat?.files?.length ?? 0)
        ? { kind: "failed", error: "An attachment could not be read. Attach it again in a new message." }
        : !source.ok
        ? { kind: "failed", error: source.error.message }
        : await startReadOnly(this.#host.sessions, this.#host.start, review, project, row.chat ? "question" : "learn", source.data,
          row.chat ? { ...this.#chatRequest(review, row, question, source.data), attachments } : {
            learn: n, title: titled(question.kind === "rebuild" ? (revision?.document.title ?? "") : question.text === "" ? "explain" : question.text),
            message: learnPrompt({ subject: this.#subject(id, row, source.data), job: this.#job(id, row, question, revision), refused: question.refused }),
          });
      if (this.#host.closed()) return;
      const now = this.#row(id, n)?.questions.find((one) => one.n === question.n)?.state;
      // The user stopped it, or the review was deleted, while the provider answered.
      if (now?.kind !== "working") {
        if (started.kind === "started") this.#interrupt(id, started.thread);
        if (now === undefined) return;
        continue;
      }
      if (started.kind === "failed") {
        this.#setQuestion(id, n, question.n, { state: { kind: "failed", error: started.error } });
        this.#host.changed(id);
        continue;
      }
      this.#setQuestion(id, n, question.n, { state: { kind: "working", thread: started.thread, since } });
      this.#host.changed(id);
      this.#reads({ review: id, n, question: question.n, thread: started.thread });
      return;
    }
  }

  #job(id: ReviewId, row: Row, question: Question, revision: LearnRevision | null): LearnJob {
    if (revision === null) return { kind: "create", question };
    const before = { document: revision.document, writtenAt: revision.tip, earlier: this.#asked(id, row, revision) };
    return question.kind === "rebuild" ? { kind: "rebuild", ...before } : { kind: "revise", question, quotedIn: this.#quotedIn(id, row.n, question), ...before };
  }
  #quotedIn(id: ReviewId, n: LearnN, question: Question): LearnDocument | null {
    return this.#revision(id, n, question.on ?? null)?.document ?? null;
  }
  /** The questions that made a version what it is, oldest first. One whose answer was undone is none of them. */
  #asked(id: ReviewId, row: Row, revision: LearnRevision): Question[] {
    const made = new Set<number>();
    for (let at: LearnRevision | null = revision; at !== null; at = this.#revision(id, row.n, at.parent)) if (at.cause.kind !== "dive") made.add(at.cause.question);
    return row.questions.filter((question) => made.has(question.n));
  }

  // ---- the poller ----

  #jobs(id: ReviewId, n: LearnN): Job[] {
    const row = this.#row(id, n);
    if (row === null) return [];
    const { suggestions } = row;
    return [
      ...(suggestions.kind === "working" && suggestions.thread !== null ? [{ review: id, n, question: SUGGESTING, thread: suggestions.thread }] : []),
      ...row.questions.flatMap((question) => (question.state.kind === "working" && question.state.thread !== null ? [{ review: id, n, question: question.n, thread: question.state.thread }] : [])),
    ];
  }
  #still(job: Job): boolean {
    return this.#jobs(job.review, job.n).some((one) => one.question === job.question && one.thread === job.thread);
  }

  #reads(job: Job): void {
    this.#busy.set(keyOf(job.review, job.n), { review: job.review, n: job.n });
    const watched = this.#watched(job);
    // A second session for the same question starts with nothing read of the first.
    this.#watch.forget(watched.key);
    this.#watch.readNow(watched);
  }

  #watched(job: Job): Watched<AskStatus> {
    return {
      key: `${keyOf(job.review, job.n)}:${job.question}`,
      thread: job.thread,
      kind: "ask",
      name: `a session of Learn document ${job.n} of review ${job.review}`,
      now: () =>
        this.#still(job)
          ? (reading) => {
              const stand = runStand(reading, null);
              return { kind: stand === "ended" ? "working" : stand };
            }
          : null,
      link: () => false,
      changed: () => this.#host.changed(job.review),
    };
  }

  /** The poller's tick: one reading of each session at work, then what the ended ones said. A settled review's are left alone. */
  async poll(): Promise<void> {
    if (this.#host.closed()) return;
    const due = (): Job[] =>
      [...this.#busy].flatMap(([key, { review, n }]) => {
        const row = this.#row(review, n);
        const jobs = this.#jobs(review, n);
        const waits = row?.questions.some((question) => question.state.kind === "waiting") ?? false;
        if (jobs.length === 0 && !waits) this.#busy.delete(key);
        if (this.#store.review(review)?.settledAt !== null) return [];
        // A question left waiting by a settle goes once the review is brought back.
        if (jobs.every((job) => job.question === SUGGESTING) && waits) this.#drive(review, n);
        return jobs;
      });
    await this.#watch.poll(() => due().map((job) => this.#watched(job)));
    if (this.#host.closed()) return;
    await Promise.all([...this.#busy.values()].flatMap(({ review, n }) => (this.#store.review(review)?.settledAt === null ? this.#jobs(review, n) : [])).map((job) => this.#collect(job).catch((e: unknown) => this.#fail(job, `The answer couldn't be used: ${reason(e)}`))));
  }

  #fail(job: Job, error: string): void {
    if (this.#host.closed() || !this.#still(job)) return;
    if (job.question === SUGGESTING) {
      const row = this.#row(job.review, job.n);
      if (row !== null) this.#save(job.review, { ...row, suggestions: { kind: "failed", error } });
    } else this.#setQuestion(job.review, job.n, job.question, { state: { kind: "failed", error } });
    this.#host.changed(job.review);
    this.#drive(job.review, job.n);
  }

  async #collect(job: Job): Promise<void> {
    const reading = this.#watch.reading(this.#watched(job).key);
    const stand = runStand(reading, null);
    if (stand === "lost") return this.#fail(job, "The session is gone. Ask again to start another.");
    if (stand === "stopped") return this.#fail(job, NO_ANSWER);
    if (stand !== "ended") return;
    const answer = await answerOf(this.#host.sessions, job.thread, reading, job.review);
    if (answer === null || this.#host.closed() || !this.#still(job)) return;
    if (answer.kind === "failed") return this.#fail(job, answer.error);
    if (job.question !== SUGGESTING) return this.#land(job, answer.text);
    const parsed = readSuggestions(answer.text);
    if (!parsed.ok) return this.#fail(job, "No questions could be read from the answer.");
    const row = this.#row(job.review, job.n);
    if (row !== null) this.#save(job.review, { ...row, suggestions: { kind: "ready", questions: parsed.data } });
    this.#host.changed(job.review);
  }

  /** Checks an answer against the code its session was given and writes it as the next version. One that doesn't fit is asked for once more. */
  async #land(job: Job, output: string): Promise<void> {
    const { review: id, n } = job;
    const found = this.#found(id, n);
    const question = found?.row.questions.find((one) => one.n === job.question);
    if (found === null || question === undefined) return;
    if (question.chat) {
      const chat = { ...question.chat, ...chatAnswer(output) };
      const read = question.read;
      const citations = read && await this.#host.sessions.citations?.(id, read, chat.answer!);
      if (this.#host.closed() || !this.#still(job)) return;
      this.#setQuestion(id, n, question.n, { chat, read: read && { ...read, citations: citations ?? undefined }, state: { kind: "done", revision: question.n } });
      this.#host.changed(id);
      this.#drive(id, n);
      return;
    }
    const base = this.#revision(id, n, question.base);
    const { project } = found;
    // A session from before its commit was written down is checked at the tip.
    const commit = question.read?.tip;
    const at = commit === undefined
      ? this.#atTip(project, await this.#host.tip(found.review, project))
      : await this.#host.git.blobs(project.repoPath, commit).then((blobs) => this.#codeAt(project, commit, blobs), () => null);
    if (this.#host.closed()) return;
    if (at === null) {
      // Git may be busy for a moment. The answer is paid for, so it is read again at the next polls before it is given up.
      const reading = this.#watch.reading(this.#watched(job).key);
      return reading?.kind === "ok" && reading.idlePolls < QUIET_POLLS ? undefined : this.#fail(job, NOT_CHECKED);
    }

    const revising = base !== null && question.kind === "ask";
    const parsed = revising ? readEdits(output) : readWritten(output);
    if (!parsed.ok) return this.#refuse(job, question, { output, issues: parsed.issues });
    const drafts: { readonly draft: Draft; readonly pointer: string }[] =
      "edits" in parsed.data ? parsed.data.edits.map((edit, i) => ({ draft: edit.with, pointer: `/edits/${i}/with` })) : parsed.data.passages.map((draft, i) => ({ draft, pointer: `/passages/${i}` }));
    const cited = await Promise.all(drafts.map(({ draft, pointer }) => cite(draft, at, pointer)));
    if (this.#host.closed()) return;
    const issues = cited.flatMap((one) => one.issues);
    if (issues.length > 0) return this.#refuse(job, question, { output, issues });
    const words = drafts.map(({ draft }, i) => ({ heading: draft.heading, text: draft.text, aside: draft.aside, citations: cited[i]!.citations }));
    const { data } = parsed;
    const error = this.#store.transaction((): string | null => {
      const row = this.#row(id, n);
      if (row === null || !this.#still(job) || this.#store.review(id)?.settledAt !== null) return null;
      const shown = this.#revision(id, n, row.current)?.document ?? null;
      let change: Change;
      if ("edits" in data) {
        const near = shown === null ? null : nearQuotes(shown, question.quotes.map((quote) => quote.passage), this.#quotedIn(id, n, question));
        const edits = data.edits.map((edit, i): Edit => ({ ...edit, with: words[i]! }));
        const made = shown === null || base === null ? null : revised(shown, base.document, data.title, edits, near, row.nextPassage);
        if (made === null) return "The document changed while this was written. Ask again.";
        if (!made.ok) return made.error;
        change = made.change;
      } else {
        change = written(data.title, words.map((one, i) => ({ ...one, id: data.passages[i]?.id })), question.kind === "rebuild" ? shown : null, row.nextPassage);
      }
      const revision = this.#write(id, row, change, { kind: question.kind === "rebuild" ? "rebuilt" : "question", question: question.n }, at);
      this.#setQuestion(id, n, question.n, { state: { kind: "done", revision: revision.n }, refused: null });
      return null;
    });
    if (error !== null) return this.#fail(job, error);
    this.#host.changed(id);
    this.#drive(id, n);
  }

  /** An answer that can't be used: the first is sent back to a new session with what was wrong, and the second fails the question. */
  #refuse(job: Job, question: Question, refused: Refused): void {
    const [first] = refused.issues;
    if (question.refused !== null) return this.#fail(job, `The answer couldn't be used, twice: ${first?.message ?? "it did not fit the document"}.`);
    this.#setQuestion(job.review, job.n, question.n, { state: { kind: "waiting" }, refused: { output: refused.output.slice(0, 2 * LEARN_MAX.text), issues: refused.issues } });
    this.#host.changed(job.review);
    this.#drive(job.review, job.n);
  }
}
