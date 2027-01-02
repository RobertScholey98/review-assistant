import { afterEach, expect, it, vi } from "vitest";
import type { ItemId, Result, ReviewId, ReviewView, WorkspaceMark } from "../../src/core/types";
import { NO_ANSWER } from "../../src/renderer/closing";
import { removalUnsettled, ReviewMarks } from "../../src/renderer/workspace/marks";

const review = "r_example1" as ReviewId;
const pencil = "pencil" as ItemId;
const pen = "pen" as ItemId;
const read = (item: ItemId, value = true): WorkspaceMark => ({ kind: "read", item, value });
const note = (value: string, item = pencil): WorkspaceMark => ({ kind: "note", item, value });
const park = (value: boolean, item = pencil): WorkspaceMark => ({ kind: "park", item, value });
const ok = <T>(data: T): Result<T> => ({ ok: true, data });
const gone: Result<never> = { ok: false, error: { code: "unavailable", message: "No answer." } };
const refused: Result<never> = { ok: false, error: { code: "invalid_action", message: "The item changed." } };
const applied: Result<never> = { ok: false, error: { code: "applied", message: "The mark was saved. Read the review again." } };
const turn = () => new Promise<void>((done) => setTimeout(done, 0));

/**
 * The marks of a review whose server the test answers by hand: `reads` and `writes` hold what was asked, in order, and
 * `answer` and `wrote` answer the oldest one still waiting. A write is answered with the mark it sent unless told otherwise.
 */
function page() {
  const reads: ((result: Result<WorkspaceMark[]>) => void)[] = [];
  const writes: { mark: WorkspaceMark; answer: (result: Result<WorkspaceMark>) => void }[] = [];
  let read = 0;
  let written = 0;
  const workspace = vi.fn(() => new Promise<Result<WorkspaceMark[]>>((answer) => void reads.push(answer)));
  const mark = vi.fn((_id: ReviewId, sent: WorkspaceMark) => new Promise<Result<WorkspaceMark>>((answer) => void writes.push({ mark: sent, answer })));
  const notify = vi.fn();
  const refreshReview = vi.fn();
  const marks = new ReviewMarks({ workspace, mark }, review, notify, refreshReview);
  const changes = vi.fn();
  marks.subscribe(changes);
  return {
    marks, workspace, mark, notify, refreshReview, changes, writes,
    answer: async (result: Result<WorkspaceMark[]> | WorkspaceMark[]) => {
      reads[read++]!(Array.isArray(result) ? ok(result) : result);
      await turn();
    },
    wrote: async (result?: Result<WorkspaceMark>) => {
      // A write is sent a moment after it is made, behind the one before it.
      await turn();
      const write = writes[written++]!;
      write.answer(result ?? ok(write.mark));
      await turn();
    },
    /** Answers every write that waits, and each one the answers bring, with the same result. */
    wroteAll: async (result: Result<WorkspaceMark>) => {
      await turn();
      while (written < writes.length) {
        writes[written++]!.answer(result);
        await turn();
      }
    },
    shown: () => [...marks.state().marks.values()],
  };
}

/** The same, with the saved marks already read. */
async function opened(saved: WorkspaceMark[] = []) {
  const at = page();
  at.marks.open();
  await at.answer(saved);
  return at;
}

afterEach(() => vi.useRealTimers());

it("asks for the saved marks until the server answers, and says once that it couldn't", async () => {
  vi.useFakeTimers();
  const { marks, workspace, notify, answer } = page();
  marks.open();
  void answer(gone);
  await vi.advanceTimersByTimeAsync(1000);
  void answer(gone);
  await vi.advanceTimersByTimeAsync(1000);
  expect(marks.state().ready).toBe(false);
  void answer([read(pencil)]);
  await vi.advanceTimersByTimeAsync(0);
  expect(marks.state()).toEqual({ ready: true, marks: new Map([["read:pencil", read(pencil)]]) });
  expect(workspace).toHaveBeenCalledTimes(3);
  expect(notify.mock.calls).toEqual([[{ title: "Couldn't read your review progress", detail: "No answer." }]]);
});

it("takes what the server says when asked to read again, so a mark removed elsewhere goes", async () => {
  const { marks, answer, shown, changes } = await opened([read(pencil), note("Check the lock."), park(true, pen)]);
  changes.mockClear();
  marks.reload();
  await answer([note("Check the lock, and the retry."), read(pen)]);
  expect(shown()).toEqual([note("Check the lock, and the retry."), read(pen)]);
  expect(changes).toHaveBeenCalledTimes(1);
});

it("reads once more, whatever number of times it is asked while a read is under way", async () => {
  const { marks, workspace, answer, shown } = await opened();
  for (let n = 0; n < 5; n++) marks.reload();
  expect(workspace).toHaveBeenCalledTimes(2);
  await answer([read(pencil)]);
  // What was asked for meanwhile may be newer than what that read answered with.
  expect(workspace).toHaveBeenCalledTimes(3);
  for (let n = 0; n < 5; n++) marks.reload();
  await answer([read(pen)]);
  expect(workspace).toHaveBeenCalledTimes(4);
  await answer([note("Last.")]);
  expect(workspace).toHaveBeenCalledTimes(4);
  expect(shown()).toEqual([note("Last.")]);
});

it("reads again after the first read when the marks changed while it was under way", async () => {
  const { marks, workspace, answer, shown } = page();
  marks.open();
  marks.reload();
  await answer([]);
  expect(workspace).toHaveBeenCalledTimes(2);
  await answer([read(pen)]);
  expect(shown()).toEqual([read(pen)]);
});

it("keeps the marks and says nothing when a later read fails", async () => {
  const { marks, workspace, notify, answer, shown } = await opened([note("Check the lock.")]);
  marks.reload();
  await answer(gone);
  expect(shown()).toEqual([note("Check the lock.")]);
  expect(marks.state().ready).toBe(true);
  expect(notify).not.toHaveBeenCalled();
  expect(workspace).toHaveBeenCalledTimes(2);
});

it("keeps what is being written over what a read says of it, and reads again as each write has its answer", async () => {
  const { marks, workspace, notify, answer, wrote, shown } = await opened([note("Old."), park(true), read(pen)]);
  // One write waits when the read begins, and another is made during it.
  void marks.save(note("Mine."));
  marks.reload();
  void marks.save(park(false));
  // The server answered before either write reached it, and another client has marked an item unread since.
  await answer([note("Old."), park(true)]);
  expect(shown()).toEqual([note("Old."), park(true)]);
  expect(workspace).toHaveBeenCalledTimes(2);

  await wrote();
  expect(shown()).toEqual([note("Mine."), park(true)]);
  expect(workspace).toHaveBeenCalledTimes(3);
  await answer([note("Mine."), park(true)]);
  // The second write is refused, so the server holds something other than what the user chose.
  await wrote(refused);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't save your review progress" }));
  expect(workspace).toHaveBeenCalledTimes(4);
  await answer([note("Mine."), park(true, pen)]);
  expect(shown()).toEqual([note("Mine."), park(true, pen)]);
  expect(workspace).toHaveBeenCalledTimes(4);
});

it("goes on reading what changes elsewhere while a write has no answer, and reads once more when it has one", async () => {
  const { marks, workspace, answer, wrote, shown } = await opened([note("Old.")]);
  const saved = marks.save(note("Mine."));
  for (const theirs of [park(true), park(false, pen), park(true, pen)]) {
    marks.reload();
    await answer([note("Theirs."), theirs]);
    expect(shown()).toEqual([note("Old."), theirs]);
  }
  // Nothing is read over and over meanwhile.
  await turn();
  expect(workspace).toHaveBeenCalledTimes(4);
  await wrote(gone);
  expect(await saved).toBe(false);
  expect(workspace).toHaveBeenCalledTimes(5);
  await answer([note("Mine."), park(true, pen)]);
  expect(shown()).toEqual([note("Mine."), park(true, pen)]);
  await turn();
  expect(workspace).toHaveBeenCalledTimes(5);
});

it("shows what the server holds after a refusal, though a write behind it has no answer yet", async () => {
  const { marks, workspace, answer, wrote, shown } = await opened([park(true)]);
  const refusal = marks.save(park(false));
  void marks.save(read(pen));
  // Another client changed the reminder, so the first write is refused.
  const theirs: WorkspaceMark = { kind: "park", item: pencil, value: true, reminder: { reason: "later", text: "Ask first." } };
  marks.reload();
  await answer([theirs]);
  expect(shown()).toEqual([park(true)]);
  await wrote(refused);
  expect(await refusal).toBe(false);
  await answer([theirs]);
  expect(shown()).toEqual([theirs]);
  // The other write is still on its way, and is read after once too.
  expect(workspace).toHaveBeenCalledTimes(3);
  await wrote();
  await answer([theirs, read(pen)]);
  expect(shown()).toEqual([theirs, read(pen)]);
  expect(workspace).toHaveBeenCalledTimes(4);
});

it("keeps a mark made before the saved marks were read", async () => {
  const { marks, answer, wrote, shown } = page();
  marks.open();
  const saved = marks.save(park(true));
  await wrote();
  expect(await saved).toBe(true);
  expect(marks.state()).toEqual({ ready: false, marks: new Map([["park:pencil", park(true)]]) });
  await answer([read(pen)]);
  expect(marks.state().ready).toBe(true);
  expect(shown()).toEqual([read(pen), park(true)]);
});

it("reads a couple of times at most for a burst of writes, each of which the server announces", async () => {
  const { marks, workspace, mark, answer, wrote, shown } = await opened();
  const items = Array.from({ length: 10 }, (_, n) => ("item" + n) as ItemId);
  for (const item of items) void marks.save(note("Seen.", item));
  for (const item of items) {
    await wrote();
    marks.reload();
    expect(shown()).toContainEqual(note("Seen.", item));
  }
  // The first of those reads began when one write had reached the server.
  await answer([note("Seen.", items[0])]);
  expect(shown()).toEqual(items.map((item) => note("Seen.", item)));
  await answer(items.map((item) => note("Seen.", item)));
  expect(shown()).toEqual(items.map((item) => note("Seen.", item)));
  expect(workspace).toHaveBeenCalledTimes(3);
  // Reading again writes nothing.
  expect(mark).toHaveBeenCalledTimes(10);
});

it("marks the open item read once each time it is opened, and never because the marks were read again", async () => {
  const { marks, mark, writes, answer, wrote, shown } = page();
  marks.visit(pencil);
  marks.open();
  await turn();
  expect(mark).not.toHaveBeenCalled();
  await answer([read(pen)]);
  expect(writes.map((write) => write.mark)).toEqual([read(pencil)]);
  await wrote();
  expect(shown()).toEqual([read(pen), read(pencil)]);

  // Another client marks it unread while it is open here.
  marks.reload();
  await answer([read(pen)]);
  marks.reload();
  await answer([read(pen), read(pencil, false)]);
  marks.visit(pencil);
  await turn();
  expect(shown()).toEqual([read(pen), read(pencil, false)]);
  expect(mark).toHaveBeenCalledTimes(1);

  // An item that is read already is left alone, and coming back to the other is a new visit.
  marks.visit(pen);
  marks.visit(undefined);
  await turn();
  expect(mark).toHaveBeenCalledTimes(1);
  marks.visit(pencil);
  await turn();
  expect(writes.map((write) => write.mark)).toEqual([read(pencil), read(pencil)]);
});

it("changes nothing with an answer that comes after the review was left", async () => {
  vi.useFakeTimers();
  const { marks, workspace, changes, answer } = page();
  const leave = marks.open();
  leave();
  void answer(gone);
  await vi.advanceTimersByTimeAsync(5000);
  expect(workspace).toHaveBeenCalledTimes(1);

  const next = page();
  const leaveNext = next.marks.open();
  void next.answer([]);
  await vi.advanceTimersByTimeAsync(0);
  next.marks.reload();
  leaveNext();
  next.changes.mockClear();
  void next.answer([read(pencil)]);
  await vi.advanceTimersByTimeAsync(0);
  next.marks.reload();
  expect(next.shown()).toEqual([]);
  expect(next.changes).not.toHaveBeenCalled();
  expect(next.workspace).toHaveBeenCalledTimes(2);
  expect(changes).not.toHaveBeenCalled();

  // Nor is anything read for a review that was left with no read under way.
  const idle = page();
  const leaveIdle = idle.marks.open();
  void idle.answer([]);
  await vi.advanceTimersByTimeAsync(0);
  leaveIdle();
  idle.marks.reload();
  expect(idle.workspace).toHaveBeenCalledTimes(1);
});

const file = (path: string, value: "all" | number[]): WorkspaceMark => ({ kind: "file", path, fingerprint: "f-" + path, value });
const covered = (path: string, selection: "all" | number[], changed = false) => ({ path, fingerprint: "f-" + path, coverage: { selection, changed } });
const files = (...all: ReturnType<typeof covered>[]) => all as unknown as ReviewView["files"];

it("keeps what the user has just decided in a file when the marks are read again before the review is", async () => {
  const { marks, answer, wrote, shown } = await opened();
  marks.project(files(covered("a.ts", []), covered("b.ts", "all")));
  void marks.save(file("a.ts", "all"));
  void marks.save(file("b.ts", []));
  await wrote();
  await wrote();
  expect(shown()).toEqual([file("a.ts", "all")]);
  marks.reload();
  await answer([file("a.ts", "all"), read(pencil)]);
  expect(shown()).toEqual([file("a.ts", "all"), read(pencil)]);
  // The review says it too once it has been read, and also when it is undone elsewhere.
  marks.project(files(covered("a.ts", []), covered("b.ts", [])));
  expect(shown()).toEqual([read(pencil)]);
});

it("has the review read again when it told of a file whose write was still unanswered, since either may be the newer", async () => {
  const { marks, refreshReview, wrote, shown } = await opened();
  void marks.save(file("a.ts", "all"));
  void marks.save(file("b.ts", "all"));
  // The write of a.ts was stored and undone elsewhere, and the review has been read since. Its answer comes last.
  marks.project(files(covered("a.ts", [])));
  await wrote();
  expect(shown()).toEqual([file("a.ts", "all")]);
  expect(refreshReview).toHaveBeenCalledTimes(1);
  marks.project(files(covered("a.ts", [])));
  expect(shown()).toEqual([]);
  // The review said nothing of b.ts.
  await wrote();
  expect(refreshReview).toHaveBeenCalledTimes(1);

  // A write whose answer comes before the review is read needs no second look, and neither does one that failed.
  void marks.save(file("a.ts", "all"));
  await wrote();
  marks.project(files(covered("a.ts", "all")));
  void marks.save(file("a.ts", []));
  marks.project(files(covered("a.ts", "all")));
  await wrote(refused);
  void marks.save(file("a.ts", []));
  await wrote();
  expect(refreshReview).toHaveBeenCalledTimes(1);
});

it("lays the review's file coverage over the marks, and keeps it over what a later read says", async () => {
  const { marks, answer, shown } = page();
  marks.open();
  marks.project(files(covered("a.ts", "all"), covered("b.ts", []), covered("c.ts", [], true)));
  await answer([file("a.ts", [1]), file("b.ts", [2]), file("c.ts", [3]), read(pencil)]);
  const projected = [file("a.ts", "all"), file("c.ts", [3]), read(pencil)];
  expect(shown()).toEqual(projected);
  marks.reload();
  await answer([file("a.ts", [1]), file("b.ts", [2]), file("c.ts", [3]), read(pencil)]);
  expect(shown()).toEqual(projected);
  marks.project(files(covered("a.ts", [4]), covered("c.ts", [], true)));
  expect(shown()).toEqual([file("a.ts", [4]), file("c.ts", [3]), read(pencil)]);
});

it("remembers a reminder's removal that had no answer until a write of that item has one, also after the review is left", async () => {
  const reminder = { reason: "later", text: "Ask about the timeout." } as const;
  const removal: WorkspaceMark = { kind: "park", item: pencil, value: true, previous: reminder };
  const { marks, wrote, wroteAll } = await opened([{ ...park(true), reminder } as WorkspaceMark]);
  const send = async (mark: WorkspaceMark, result?: Result<WorkspaceMark>) => {
    void marks.save(mark);
    // A refused save goes on to name each of the page's own unanswered saves, and the server refuses those too.
    if (result === refused) await wroteAll(result);
    else await wrote(result);
    return removalUnsettled(review, pencil);
  };
  // None of these had a reminder to take away, whatever became of them.
  expect(await send({ kind: "park", item: pencil, value: true, previous: false }, NO_ANSWER)).toBe(false);
  expect(await send({ kind: "park", item: pencil, value: true, reminder, previous: null }, NO_ANSWER)).toBe(false);
  expect(await send({ kind: "park", item: pencil, value: false, previous: reminder }, NO_ANSWER)).toBe(false);
  // Refused, so the reminder is still there.
  expect(await send(removal, refused)).toBe(false);
  expect(await send(removal, NO_ANSWER)).toBe(true);
  expect(removalUnsettled(review, pen)).toBe(false);
  // A second try that is refused says nothing of the first. Another page of the same review knows too.
  expect(await send(removal, refused)).toBe(true);
  const later = await opened([park(true)]);
  void later.marks.save({ kind: "park", item: pencil, value: true, previous: null });
  await later.wrote();
  expect(removalUnsettled(review, pencil)).toBe(false);
  expect(await send(removal, NO_ANSWER)).toBe(true);
  expect(await send(park(false))).toBe(false);
});

it("takes a mark the server saved and could not read back as saved, and reads the saved marks again", async () => {
  const { marks, workspace, notify, refreshReview, answer, wrote, shown } = await opened([note("Old.")]);
  const saved = marks.save(note("Mine."));
  await wrote(applied);
  expect(await saved).toBe(true);
  expect(notify).not.toHaveBeenCalled();
  // The answer brought no mark, so the one shown is the old one until the read answers.
  expect(shown()).toEqual([note("Old.")]);
  expect(workspace).toHaveBeenCalledTimes(2);
  await answer([note("Mine.")]);
  expect(shown()).toEqual([note("Mine.")]);
  // A note is nothing the review speaks for.
  expect(refreshReview).not.toHaveBeenCalled();
  await turn();
  expect(workspace).toHaveBeenCalledTimes(2);
});

it("has the review read again too when the mark it could not read back decides a file", async () => {
  const { marks, workspace, notify, refreshReview, wrote } = await opened();
  const saved = marks.save({ kind: "file", path: "src/a.ts", fingerprint: "f1", value: "all" });
  await wrote(applied);
  expect(await saved).toBe(true);
  expect(notify).not.toHaveBeenCalled();
  expect(workspace).toHaveBeenCalledTimes(2);
  expect(refreshReview).toHaveBeenCalledTimes(1);
});

it("settles a reminder's removal with a mark the server saved and could not read back", async () => {
  const { marks, wrote } = await opened([park(true)]);
  const reminder = { reason: "later", text: "Ask first." } as const;
  const removal: WorkspaceMark = { kind: "park", item: pencil, value: true, previous: reminder };
  void marks.save(removal);
  await wrote(NO_ANSWER);
  expect(removalUnsettled(review, pencil)).toBe(true);
  void marks.save(removal);
  await wrote(applied);
  expect(removalUnsettled(review, pencil)).toBe(false);
});

/** A note as a form saves it: the words, and the words it opened with. */
const worded = (item: ItemId, value: string, previous: string): WorkspaceMark => ({ kind: "note", item, value, previous, previousNotes: [] });
const elsewhere: Result<never> = { ok: false, error: { code: "invalid_action", message: "Your notes changed in another window." } };

it("names its own unanswered save as what was read when a later save is refused as it stands, and raises no notice", async () => {
  const item = "eraser" as ItemId;
  const { marks, notify, writes, wrote, shown } = await opened();
  void marks.save(worded(item, "One.", ""));
  await wrote(NO_ANSWER);
  notify.mockClear();
  expect(marks.ownSave("note", item)).toBe(false);

  const saved = marks.save(worded(item, "One, two.", ""));
  await wrote(elsewhere);
  await wrote();
  expect(await saved).toBe(true);
  expect(writes.map(({ mark }) => mark)).toEqual([
    worded(item, "One.", ""), worded(item, "One, two.", ""),
    { kind: "note", item, value: "One, two.", previous: "One.", previousNotes: [] },
  ]);
  expect(notify).not.toHaveBeenCalled();
  expect(shown()).toEqual([{ kind: "note", item, value: "One, two.", previous: "One.", previousNotes: [] }]);
});

it("names each of its unanswered saves in turn, the newest first, and says what the server says when none is what is stored", async () => {
  const item = "ruler" as ItemId;
  const { marks, notify, writes, wrote, wroteAll } = await opened();
  for (const words of ["One.", "Two."]) {
    void marks.save(worded(item, words, ""));
    await wrote(NO_ANSWER);
  }
  notify.mockClear();
  const saved = marks.save(worded(item, "Three.", ""));
  await wroteAll(elsewhere);
  expect(await saved).toBe(false);
  expect(writes.slice(2).map(({ mark }) => (mark as { previous?: string }).previous)).toEqual(["", "Two.", "One."]);
  expect(notify).toHaveBeenCalledExactlyOnceWith({ review, title: "Couldn't save your review progress", detail: "Your notes changed in another window." });
});

it("sends a refused save once when no save of its own went unanswered, and when it says nothing of what was read", async () => {
  const item = "stapler" as ItemId;
  const { marks, writes, wrote } = await opened();
  const first = marks.save(worded(item, "One.", ""));
  await wrote(elsewhere);
  expect(await first).toBe(false);
  expect(writes).toHaveLength(1);

  void marks.save(worded(item, "One.", ""));
  await wrote(NO_ANSWER);
  // A save that names no `previous` is compared with nothing, so a refusal of it is about something else.
  const bare = marks.save(note("Two.", item));
  await wrote(elsewhere);
  expect(await bare).toBe(false);
  expect(writes).toHaveLength(3);
});

it("names its own save for a refusal of the save as it stands only, and not when the item has gone or nothing answered", async () => {
  const item = "compass" as ItemId;
  const { marks, writes, wrote } = await opened();
  void marks.save(worded(item, "One.", ""));
  await wrote(NO_ANSWER);
  for (const answer of [{ ok: false, error: { code: "not_found", message: "This item is no longer in the review." } } as Result<never>, gone, NO_ANSWER]) {
    const saved = marks.save(worded(item, "Two.", ""));
    await wrote(answer);
    expect(await saved).toBe(false);
  }
  expect(writes).toHaveLength(4);
});

it("forgets its unanswered saves once a save of the same mark is answered as made", async () => {
  const item = "protractor" as ItemId;
  const { marks, writes, wrote } = await opened();
  void marks.save(worded(item, "One.", ""));
  await wrote(NO_ANSWER);
  void marks.save(worded(item, "One.", ""));
  await wrote();
  const later = marks.save(worded(item, "Two.", ""));
  await wrote(elsewhere);
  expect(await later).toBe(false);
  expect(writes).toHaveLength(3);
});

it("names no more than four of its unanswered saves, the newest ones", async () => {
  const item = "sharpener" as ItemId;
  const { marks, writes, wrote, wroteAll } = await opened();
  for (const words of ["One.", "Two.", "Three.", "Four.", "Five.", "Six."]) {
    void marks.save(worded(item, words, ""));
    await wrote(NO_ANSWER);
  }
  void marks.save(worded(item, "Seven.", ""));
  await wroteAll(elsewhere);
  expect(writes.slice(6).map(({ mark }) => (mark as { previous?: string }).previous)).toEqual(["", "Six.", "Five.", "Four.", "Three."]);
});

it("tells that what it last read as stored is its own unanswered save, for a note and for a park", async () => {
  const item = "crayon" as ItemId;
  const reminder = { reason: "later", text: "Ask first." } as const;
  const { marks, wrote, answer } = await opened([note("Old.", item)]);
  void marks.save(worded(item, "Mine.", "Old."));
  await wrote(NO_ANSWER);
  void marks.save({ kind: "park", item, value: true, reminder, previous: false });
  await wrote(NO_ANSWER);
  // Until the marks are read again, what is held is what was read before.
  expect(marks.ownSave("note", item)).toBe(false);
  expect(marks.ownSave("park", item)).toBe(false);
  // The server's event has them read. It holds the fields in another order than the page sent them.
  marks.reload();
  await answer([{ kind: "note", item, value: "Mine." }, { item, reminder: { text: "Ask first.", reason: "later" }, value: true, kind: "park" }]);
  expect(marks.ownSave("note", item)).toBe(true);
  expect(marks.ownSave("park", item)).toBe(true);
  expect(marks.ownSave("note", pen)).toBe(false);
  // Another window writes other words, and they are read.
  marks.reload();
  await answer([{ kind: "note", item, value: "Theirs." }, { kind: "park", item, value: true }]);
  expect(marks.ownSave("note", item)).toBe(false);
  expect(marks.ownSave("park", item)).toBe(false);
});
