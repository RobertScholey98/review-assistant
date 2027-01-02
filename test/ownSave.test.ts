import { afterEach, describe, expect, it, vi } from "vitest";
import type { ItemId, ReviewId, WorkspaceMark } from "../src/core/types";
import { good, itemView, seeded, setup, ui, view, type Ctx } from "./httpHarness";
import { alertIn, elementOf, load, pageGone, pageOver, press, readingGiven, type, type Tree } from "./pageHarness";

/**
 * A note, a reminder and a park saved again with other words, after the host stored the page's first save and the
 * answer was lost. The form still names what it opened with as what the user saw, which is no longer what is stored.
 * What is stored is what this page sent, so nobody else changed it: the page names its own save as what was read, the
 * host stores the second, and nothing says that another window changed anything.
 */

const ITEM = "app-constants" as ItemId;
const ABOUT = { kind: "item", item: ITEM } as const;
const ELSEWHERE = /changed in another window/;

type Note = Extract<WorkspaceMark, { kind: "note" }>;
type Park = Extract<WorkspaceMark, { kind: "park" }>;
const note = (words: string, saw: string): Note =>
  ({ kind: "note", item: ITEM, value: words, notes: words ? [{ about: ABOUT, text: words }] : [], previous: saw, previousNotes: saw ? [{ about: ABOUT, text: saw }] : [] });
const reminder = (text: string) => ({ reason: "later", text }) as const;
const parked = (words: string | null, saw: string | null | false): Park =>
  ({ kind: "park", item: ITEM, value: true, ...(words !== null && { reminder: reminder(words) }), previous: saw === false || saw === null ? saw : reminder(saw) });

const stored = (ctx: Ctx, id: ReviewId) => good(ui<WorkspaceMark[]>(ctx, "GET", `/v1/ui/reviews/${id}/workspace`));
const write = (ctx: Ctx, id: ReviewId, mark: WorkspaceMark) => good(ui<WorkspaceMark>(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, mark));
const unanswered = (id: ReviewId) => ({ review: id, title: "Couldn't save your review progress", detail: expect.stringMatching(/didn't answer/) });

afterEach(pageGone);

describe("a save whose `previous` is from before the page's own unanswered save", () => {
  it("stores a note's second words, and says nothing of another window", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const page = await pageOver(ctx);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(note("Check the names.", ""))).toBe(false);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    // The dialog is still open on the empty note it opened with, and the user has written more.
    expect(await marks.save(note("Check the names, and their order.", ""))).toBe(true);
    expect(await stored(ctx, id)).toMatchObject([{ kind: "note", item: ITEM, value: "Check the names, and their order." }]);
    // The host refused the save as the form sent it, and took the one that named the page's own first save.
    expect((await Promise.all(page.answers)).map((answer) => answer.ok)).toEqual([true, false, true]);
    expect(page.bodies.at(-1)).toMatchObject({ previous: "Check the names.", previousNotes: [{ about: ABOUT, text: "Check the names." }] });
    expect(marks.notices).toEqual([unanswered(id)]);
    expect(marks.state().marks.get("note:" + ITEM)).toMatchObject({ value: "Check the names, and their order." });
    expect(await page.close()).toBe(true);
  });

  it("stores a reminder's second words", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const page = await pageOver(ctx);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(parked("Ask Sam.", false))).toBe(false);
    expect(await page.last()).toMatchObject({ ok: true });

    expect(await marks.save(parked("Ask Sam about the fourth.", false))).toBe(true);
    expect(await stored(ctx, id)).toMatchObject([{ kind: "park", item: ITEM, value: true, reminder: reminder("Ask Sam about the fourth.") }]);
    expect(marks.notices).toEqual([unanswered(id)]);
    expect(await page.close()).toBe(true);
  });

  it("stores a new reminder after the page's own removal of the one before", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await write(ctx, id, parked("Ask Sam.", false));
    const page = await pageOver(ctx);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(parked(null, "Ask Sam."))).toBe(false);
    expect(await page.last()).toMatchObject({ ok: true });
    expect((await stored(ctx, id))[0]).not.toHaveProperty("reminder");

    // The form still holds the reminder it opened with.
    expect(await marks.save(parked("Ask Priya.", "Ask Sam."))).toBe(true);
    expect(await stored(ctx, id)).toMatchObject([{ kind: "park", item: ITEM, value: true, reminder: reminder("Ask Priya.") }]);
    expect(marks.notices).toEqual([unanswered(id)]);
  });

  it("parks an item with no reminder over the page's own reminder, when the user presses Park on what still reads as not parked", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const page = await pageOver(ctx);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(parked("Ask Sam.", false))).toBe(false);
    expect(await marks.save({ kind: "park", item: ITEM, value: true, previous: false })).toBe(true);
    expect(await stored(ctx, id)).toEqual([{ kind: "park", item: ITEM, value: true }]);
    expect(marks.notices).toEqual([unanswered(id)]);
  });

  it("still refuses a note that another window changed since, and says so as the host does", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const page = await pageOver(ctx);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(note("Check the names.", ""))).toBe(false);
    // Another window, which had read the first save, writes over it.
    await write(ctx, id, note("Names are fine.", "Check the names."));

    expect(await marks.save(note("Check the names, and their order.", ""))).toBe(false);
    expect(await stored(ctx, id)).toMatchObject([{ kind: "note", value: "Names are fine." }]);
    expect(marks.notices).toEqual([unanswered(id), { review: id, title: "Couldn't save your review progress", detail: expect.stringMatching(ELSEWHERE) }]);
    // The page's own first save was named once, and refused like the form's.
    expect((await Promise.all(page.answers)).map((answer) => answer.ok)).toEqual([true, false, false]);
  });

  it("sends a save once when the page has no unanswered save of its own, whatever the host answers", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await write(ctx, id, note("Names are fine.", ""));
    const page = await pageOver(ctx);
    const marks = await page.marks(id);
    // Another window changes the note after this page read it.
    await write(ctx, id, note("Names are fine. So is the order.", "Names are fine."));

    expect(await marks.save(note("Check the names.", "Names are fine."))).toBe(false);
    expect(page.answers).toHaveLength(1);
    expect(marks.notices).toEqual([{ review: id, title: "Couldn't save your review progress", detail: expect.stringMatching(ELSEWHERE) }]);
  });
});

describe("a form that is open over the page's own unanswered save", () => {
  /** The open review's marks as its parts read them, read again whenever `again` is called. */
  async function reading(ctx: Ctx, id: ReviewId) {
    const page = await pageOver(ctx);
    const given = readingGiven();
    const { drawn } = await load("drawn");
    const notices: unknown[] = [];
    let turn = 0;
    return {
      page, given, notices,
      again: () => void (turn += 1),
      /** Draws `part` under that reading, once the marks are read. */
      draw: <M>(module: () => Promise<M>, part: (loaded: M) => Tree) => drawn(async () => ({ loaded: await module(), hook: await load("reading"), api: await page.apiNow() }), ({ loaded, hook, api }) => {
        given.now = hook.useReviewReading(api, id, undefined, (notice) => void notices.push(notice), undefined, String(turn));
        return given.now.ready ? { tree: part(loaded) } : undefined;
      }, { follow: true }),
    };
  }

  it("saves a note's second words once the page has read its own first save, and does not say the notes changed elsewhere", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { page, given, again, draw } = await reading(ctx, id);
    const close = vi.fn();
    const host = { review: await view(ctx, id), api: page.api, tell: async () => null, refresh: () => {}, showNotice: () => {} };
    const drawing = await draw(() => load("promotion"), ({ NoteDialog }) => NoteDialog({ about: ABOUT, host, close }));
    const dialog = () => drawing.again()!.tree;
    const words = () => elementOf(dialog(), (props) => props["aria-label"] === "Note");
    const save = () => press(elementOf(dialog(), (props) => "data-save-note" in props));

    type(words(), "Check the names.");
    dialog();
    page.lose();
    save();
    await vi.waitFor(() => expect(alertIn(dialog())).toBe("Couldn’t save. Your edits are still here."));
    expect(await page.last()).toMatchObject({ ok: true });

    // The host's event has the page read the marks again, and they hold what the page itself sent.
    again();
    await vi.waitFor(() => {
      dialog();
      expect(given.now!.notes.get(ITEM)).toBe("Check the names.");
    });
    type(words(), "Check the names, and their order.");
    dialog();
    save();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(alertIn(dialog())).toBeUndefined();
    expect(await stored(ctx, id)).toMatchObject([{ kind: "note", value: "Check the names, and their order." }]);
    // The dialog named the page's own save as what it saw, so the host refused nothing.
    expect((await Promise.all(page.answers)).map((answer) => answer.ok)).toEqual([true, true]);
  });

  it("still says the notes changed elsewhere when another window wrote over them", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { page, given, again, draw } = await reading(ctx, id);
    const close = vi.fn();
    const host = { review: await view(ctx, id), api: page.api, tell: async () => null, refresh: () => {}, showNotice: () => {} };
    const drawing = await draw(() => load("promotion"), ({ NoteDialog }) => NoteDialog({ about: ABOUT, host, close }));
    const dialog = () => drawing.again()!.tree;
    const words = () => elementOf(dialog(), (props) => props["aria-label"] === "Note");

    type(words(), "Check the names.");
    dialog();
    page.lose();
    press(elementOf(dialog(), (props) => "data-save-note" in props));
    await vi.waitFor(() => expect(alertIn(dialog())).toBeDefined());
    // It names the words it read and not their sources, which the dialog stamped with the commits it saw.
    await write(ctx, id, { kind: "note", item: ITEM, value: "Names are fine.", notes: [{ about: ABOUT, text: "Names are fine." }], previous: "Check the names." });
    again();
    await vi.waitFor(() => {
      dialog();
      expect(given.now!.notes.get(ITEM)).toBe("Names are fine.");
    });
    type(words(), "Check the names, and their order.");
    dialog();
    press(elementOf(dialog(), (props) => "data-save-note" in props));
    expect(alertIn(dialog())).toBe("Your notes changed elsewhere. Copy your edits before reopening.");
    expect(close).not.toHaveBeenCalled();
    expect(page.answers).toHaveLength(1);
  });

  it("saves a reminder's second words once the page has read its own first save, and does not say it changed elsewhere", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await write(ctx, id, { kind: "park", item: ITEM, value: true, previous: false });
    const { page, given, again, draw } = await reading(ctx, id);
    const review = await view(ctx, id);
    const item = await itemView(ctx, id, ITEM);
    const drawing = await draw(() => load("reminder"), ({ ReminderBar }) => ReminderBar({ review, item }));
    const bar = () => drawing.again()!.tree;
    const words = () => elementOf(bar(), (props) => props["maxLength"] === 2000);
    const save = () => press(elementOf(bar(), (props) => "data-reminder-save" in props));

    press(elementOf(bar(), (props) => "data-reminder-open" in props));
    type(words(), "Ask Sam.");
    bar();
    page.lose();
    save();
    await vi.waitFor(() => expect(alertIn(bar())).toBe("Couldn’t save. Your reminder is still here. Try again."));
    expect(await page.last()).toMatchObject({ ok: true });

    again();
    await vi.waitFor(() => {
      bar();
      expect(given.now!.reminders.get(ITEM)?.text).toBe("Ask Sam.");
    });
    type(words(), "Ask Sam about the fourth.");
    bar();
    save();
    // The form closes over a reminder that was saved.
    await vi.waitFor(() => expect(words()).toBeUndefined());
    expect(alertIn(bar())).toBeUndefined();
    expect(await stored(ctx, id)).toMatchObject([{ kind: "park", value: true, reminder: reminder("Ask Sam about the fourth.") }]);
    expect((await Promise.all(page.answers)).map((answer) => answer.ok)).toEqual([true, true]);
  });
});
