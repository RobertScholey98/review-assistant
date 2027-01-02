import type { ItemId, PrivateNote, Reminder, Result, ReviewId, ReviewView, WorkspaceMark } from "../../core/types";
import { answered, type Api } from "../api";
import { confirming, made, NO_ANSWER, noAnswer } from "../closing";
import type { Notice } from "../notice";

type Marks = ReadonlyMap<string, WorkspaceMark>;
/** `ready` once the saved marks have been read. A mark written before that shows before it. */
export type MarksState = { readonly ready: boolean; readonly marks: Marks };

export function markKey(mark: WorkspaceMark): string {
  return mark.kind + ":" + (mark.kind === "file" ? mark.path : mark.item);
}

/**
 * What a mark asks for, by which one that succeeds answers for one that had no answer. A block's mark owns that block
 * only, whatever else was marked when it was made. A note and a reminder are stored whole, so a later one on the same
 * item takes the place of the one before it.
 */
export function markAsk(id: ReviewId, mark: WorkspaceMark): string {
  const what = mark.kind !== "file" ? []
    : mark.block === undefined ? [mark.value]
    : [mark.block, mark.value === "all" || mark.value.includes(mark.block)];
  return JSON.stringify(["mark", id, markKey(mark), ...what]);
}

/**
 * The reminders whose removal had no answer, by `markAsk`. Kept for as long as the page is, like the question a close
 * asks about them, since the user can leave the item or the review before they try again.
 */
const removals = new Set<string>();

/** A mark that says what the user saw, which the server holds against what is stored. */
type Worded = Extract<WorkspaceMark, { kind: "note" | "park" }>;
/** How a save says what the user saw of a note or of a park: the `previous` it names. */
type Seen = { readonly previous: string; readonly previousNotes: readonly PrivateNote[] } | { readonly previous: Reminder | null | false };

const worded = (mark: WorkspaceMark | undefined): mark is Worded => mark?.kind === "note" || mark?.kind === "park";

/** What a save leaves stored, as a later save names it to say that the user saw it. */
const leaves = (mark: Worded): Seen =>
  mark.kind === "note" ? { previous: mark.value, previousNotes: mark.notes ?? [] } : { previous: mark.value ? mark.reminder ?? null : false };

/** What two stored values are compared by. The order of an object's fields says nothing, and neither does a field with no value. */
const flat = (value: unknown): string => JSON.stringify(value, (_name, part: unknown) =>
  part !== null && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part);

/**
 * What this page asked to have stored in the saves of a note or a park that had no answer, by `markAsk`, oldest first.
 * Any of them may be what is stored now, and then nobody else has changed the mark. So a later save that the server
 * refuses, because its form opened before them, names each in turn as what the user saw, which it is: they wrote it.
 * Kept for as long as the page is, like the question a close asks about such a save, and until a save of the same mark
 * is answered as made.
 */
const unanswered = new Map<string, Seen[]>();
/** The most of them a save goes on to name. A page that was long without a server then sends no run of requests. */
const OWN_MAX = 4;

function keepUnanswered(ask: string, stored: Seen): void {
  const rest = (unanswered.get(ask) ?? []).filter((own) => flat(own) !== flat(stored));
  unanswered.set(ask, [...rest, stored].slice(-OWN_MAX));
}

/** Whether a mark takes away a reminder. A plain Park has none to take away, and says that it saw an item not parked. */
const removes = (mark: WorkspaceMark): boolean =>
  mark.kind === "park" && mark.value && !mark.reminder && mark.previous !== undefined && mark.previous !== false;

/** Whether nobody knows if this item's reminder was removed. A later write of the item that succeeds settles it. */
export const removalUnsettled = (id: ReviewId, item: ItemId): boolean => removals.has(markAsk(id, { kind: "park", item, value: true }));

/** Whether the review itself says what is decided in a file. A mark it calls obsolete is kept for its banner. */
const tells = ({ coverage, fingerprint }: ReviewView["files"][number]): boolean =>
  !!coverage && !!fingerprint && (coverage.selection.length > 0 || !coverage.changed);

// An item approval, an edit, or another window can change coverage without a write from here.
// Use the same projection as the guide. Keep private local state (and an obsolete mark for its banner).
function projected(marks: Marks, files: ReviewView["files"]): Marks {
  const next = new Map(marks);
  for (const { path, coverage, fingerprint } of files) {
    if (!coverage || !fingerprint) continue;
    if (coverage.selection.length) {
      next.set("file:" + path, { kind: "file", path, fingerprint, value: coverage.selection === "all" ? "all" : [...coverage.selection] });
    } else if (!coverage.changed) next.delete("file:" + path);
  }
  return next;
}

/**
 * The user's marks on one review: what is read, parked, noted and decided. Another client can change them, so they are
 * read again whenever the server says they changed, and what is being written here is never taken back by such a read.
 */
export class ReviewMarks {
  readonly #api: Pick<Api, "workspace" | "mark">;
  readonly #id: ReviewId;
  readonly #notify: (notice: Notice) => void;
  readonly #refreshReview: () => void;
  readonly #listeners = new Set<() => void>();
  #state: MarksState = { ready: false, marks: new Map() };
  #files: ReviewView["files"] = [];
  /** The page that reads. None before `open` and after the review is left, and then no answer changes anything. */
  #reader: object | null = null;
  #reading = false;
  #again = false;
  #writes: Promise<void> = Promise.resolve();
  /** How many writes of each key wait or are under way. */
  readonly #writing = new Map<string, number>();
  /** The files whose write was under way when the review last said what is decided in them. */
  readonly #overtaken = new Set<string>();
  /** The keys written while a read is under way. Null between reads. */
  #crossed: Set<string> | null = null;
  /** The keys that a read left as they are here because their write was still under way. Each is read again once it is over. */
  readonly #skipped = new Set<string>();
  #visiting: ItemId | undefined;
  /** This visit to the open item has still to mark it read. */
  #arriving = false;

  /** `refreshReview` has the review read again, for when it isn't known whether what it says of a file is newer than a write. */
  constructor(api: Pick<Api, "workspace" | "mark">, id: ReviewId, notify: (notice: Notice) => void, refreshReview: () => void = () => {}) {
    this.#api = api;
    this.#id = id;
    this.#notify = notify;
    this.#refreshReview = refreshReview;
  }

  readonly state = (): MarksState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  /** Reads the saved marks, asking until the server answers. The function it gives back is for when the review is left. */
  open(): () => void {
    const reader = (this.#reader = {});
    this.#reading = false;
    this.#skipped.clear();
    void this.#read(reader);
    return () => { if (this.#reader === reader) this.#reader = null; };
  }

  /** The marks may have changed elsewhere. One read runs at a time, and all that is asked for meanwhile is one more. */
  reload(): void {
    if (this.#reader === null) return;
    if (this.#reading) this.#again = true;
    else void this.#read(this.#reader);
  }

  /** What the review says of each file's coverage, laid over the marks. */
  project(files: ReviewView["files"]): void {
    this.#files = files;
    for (const { path } of files) if (this.#writing.has("file:" + path)) this.#overtaken.add("file:" + path);
    if (this.#state.ready) this.#set({ ready: true, marks: projected(this.#state.marks, files) });
  }

  /**
   * The item that is open. It is marked read once for each time it is opened, so an item that another client marks
   * unread stays unread while it is open.
   */
  visit(item: ItemId | undefined): void {
    if (item === this.#visiting) return;
    this.#visiting = item;
    this.#arriving = item !== undefined;
    this.#arrive();
  }

  /**
   * Whether what is stored of an item's note or park, as this page last read it, is what the page itself sent in a save
   * that had no answer. A form that opened before that save can then tell its own words from a change made elsewhere.
   */
  readonly ownSave = (kind: Worded["kind"], item: ItemId): boolean => {
    const held = this.#state.marks.get(`${kind}:${item}`);
    const stored = flat(worded(held) ? leaves(held) : kind === "note" ? { previous: "", previousNotes: [] } : { previous: false });
    const ask = markAsk(this.#id, kind === "note" ? { kind, item, value: "" } : { kind, item, value: true });
    return (unanswered.get(ask) ?? []).some((own) => flat(own) === stored);
  };

  /**
   * Sends a mark. A note or a park that is refused as it stands is sent again for each unanswered save of this page,
   * newest first, naming that save as what the user saw. The server compares the name with what is stored in the same
   * transaction as the write, so a save is taken only when what it writes over is what this page wrote. The refusal has
   * one code for every reason, so a save that is refused for another reason is sent again too, and refused the same. A
   * refused save wrote nothing, so this sends no write twice. `as` hears each form the mark is sent in.
   */
  async #send(mark: WorkspaceMark, ask: string, as: (sent: WorkspaceMark) => void): Promise<Result<WorkspaceMark>> {
    let result = await this.#api.mark(this.#id, mark);
    if (!worded(mark) || mark.previous === undefined) return result;
    const named = new Set([flat({ previous: mark.previous, ...(mark.kind === "note" && { previousNotes: mark.previousNotes }) })]);
    for (const own of [...(unanswered.get(ask) ?? [])].reverse()) {
      if (result.ok || result.error.code !== "invalid_action") break;
      if (named.has(flat(own))) continue;
      named.add(flat(own));
      const sent = { ...mark, ...own } as WorkspaceMark;
      as(sent);
      result = await this.#api.mark(this.#id, sent);
    }
    return result;
  }

  readonly save = (mark: WorkspaceMark): Promise<boolean> => {
    const key = markKey(mark);
    const ask = markAsk(this.#id, mark);
    // A mark that threw on its way had no answer, like one the server never got.
    let last = mark;
    const sent = this.#writes.then(() => this.#send(mark, ask, (as) => { last = as; })).catch((): Result<WorkspaceMark> => NO_ANSWER);
    // Counted from here and not from its turn, or a close would pass a mark that waits behind another. The app marks an
    // item read by itself when it opens, which is nothing the user would miss.
    const request = mark.kind === "read" ? sent : confirming(ask, sent);
    this.#writes = request.then(() => {});
    this.#writing.set(key, (this.#writing.get(key) ?? 0) + 1);
    this.#crossed?.add(key);
    return request.then((r) => {
      const left = this.#writing.get(key)! - 1;
      if (left > 0) this.#writing.set(key, left);
      else this.#writing.delete(key);
      const overtaken = left <= 0 && this.#overtaken.delete(key);
      if (left <= 0 && this.#skipped.delete(key)) this.reload();
      if (made(r)) removals.delete(ask);
      // By the form it was sent in last, which can name a reminder of this page's own as the one it takes away.
      else if (removes(last) && noAnswer(r)) removals.add(ask);
      if (worded(mark)) {
        if (made(r)) unanswered.delete(ask);
        else if (noAnswer(r)) keepUnanswered(ask, leaves(mark));
      }
      if (!r.ok) {
        if (r.error.code !== "applied") {
          this.#notify({ review: this.#id, title: "Couldn't save your review progress", detail: r.error.message });
          return false;
        }
        // Saved, and the server could not read the mark back to answer with it. What is shown stays as it was until the
        // saved marks are read, and the review too for a file, which the review speaks for.
        this.reload();
        if (overtaken || mark.kind === "file") this.#refreshReview();
        return true;
      }
      const marks = new Map(this.#state.marks).set(key, r.data);
      if (r.data.kind === "file" && !r.data.value.length) marks.delete(key);
      this.#set({ ready: this.#state.ready, marks });
      // The review may already have told of a later decision made elsewhere, which this answer has just covered.
      if (overtaken) this.#refreshReview();
      return true;
    });
  };

  async #read(reader: object): Promise<void> {
    const live = () => this.#reader === reader;
    this.#reading = true;
    do {
      this.#again = false;
      const crossed = (this.#crossed = new Set(this.#writing.keys()));
      const read = () => this.#api.workspace(this.#id);
      const saved = this.#state.ready
        // The stream reader has everything read again after a read that failed, so this one is not asked twice.
        ? await read().then((r) => (r.ok ? r.data : null), () => null)
        : await answered(read, live, (detail) => this.#notify({ title: "Couldn't read your review progress", detail }));
      if (!live()) return;
      this.#crossed = null;
      if (saved !== null) {
        const first = !this.#state.ready;
        this.#take(saved, crossed);
        if (first) this.#arrive();
      }
      // What was written meanwhile was kept as it is here. The server may hold something else if a write failed. A write
      // can be long without an answer, and holds up neither the reads nor the other keys until it has one.
      for (const key of crossed) {
        if (this.#writing.has(key)) this.#skipped.add(key);
        else this.#again = true;
      }
    } while (this.#again);
    this.#reading = false;
  }

  /**
   * The answer takes the place of the marks, so one removed elsewhere goes. A key written meanwhile keeps what is here.
   * So does a file that the review itself speaks for: the review is read after the same change and says it then, while
   * the one held now may be older than what the user has just decided.
   */
  #take(saved: readonly WorkspaceMark[], crossed: ReadonlySet<string>): void {
    const { ready, marks: held } = this.#state;
    const marks = new Map(saved.map((mark) => [markKey(mark), mark]));
    const kept = ready ? this.#files.filter(tells).map((file) => "file:" + file.path) : [];
    for (const key of [...crossed, ...kept]) {
      const local = held.get(key);
      if (local === undefined) marks.delete(key);
      else marks.set(key, local);
    }
    this.#set({ ready: true, marks: ready ? marks : projected(marks, this.#files) });
  }

  #arrive(): void {
    const item = this.#visiting;
    if (!this.#state.ready || !this.#arriving || item === undefined) return;
    this.#arriving = false;
    if (this.#state.marks.get("read:" + item)?.value !== true) void this.save({ kind: "read", item, value: true });
  }

  #set(state: MarksState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
}
