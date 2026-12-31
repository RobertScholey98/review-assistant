import { describe, expect, it } from "vitest";
import type { ReviewId, WorkspaceMark } from "../src/core/types";
import { bad, good, seeded, setup, ui, view, type Ctx } from "./httpHarness";

const ITEM = "app-constants";

/** A seeded review, and what the service told of after each thing a test did. */
async function listening(): Promise<{ ctx: Ctx; id: ReviewId; save: (mark: object) => ReturnType<typeof ui>; after: () => Promise<string[]> }> {
  const ctx = await setup();
  const id = await seeded(ctx);
  const heard: string[] = [];
  ctx.server.service.subscribe((event) => heard.push(event.kind));
  const after = async (): Promise<string[]> => {
    await ctx.server.service.idle();
    await new Promise((done) => setTimeout(done, 0));
    return heard.splice(0);
  };
  await after();
  return { ctx, id, save: (mark) => ui(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, mark), after };
}

describe("what a mark tells the other clients", () => {
  it("tells of a read mark only when it changed, and as a change to the marks alone", async () => {
    const { save, after } = await listening();
    await good(save({ kind: "read", item: ITEM, value: true }));
    expect(await after()).toEqual(["marks"]);
    await good(save({ kind: "read", item: ITEM, value: true }));
    expect(await after()).toEqual([]);
    await good(save({ kind: "read", item: ITEM, value: false }));
    expect(await after()).toEqual(["marks"]);
    // Nothing is stored for an item that isn't read, so there is nothing to take away.
    await good(save({ kind: "read", item: ITEM, value: false }));
    expect(await after()).toEqual([]);
  });

  it("tells of a note only when it changed, and not at all when it was refused", async () => {
    const { ctx, id, save, after } = await listening();
    await good(save({ kind: "note", item: ITEM, value: "look again" }));
    expect(await after()).toEqual(["marks"]);
    await good(save({ kind: "note", item: ITEM, value: "look again" }));
    expect(await after()).toEqual([]);

    // Another window wrote "look again", and this one still thinks the note is empty.
    expect(await bad(save({ kind: "note", item: ITEM, value: "mine", previous: "" }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(await after()).toEqual([]);
    await good(save({ kind: "note", item: ITEM, value: "mine", previous: "look again" }));
    expect(await after()).toEqual(["marks"]);
    expect(await good(ui<WorkspaceMark[]>(ctx, "GET", `/v1/ui/reviews/${id}/workspace`))).toContainEqual({ kind: "note", item: ITEM, value: "mine" });

    await good(save({ kind: "note", item: ITEM, value: "" }));
    expect(await after()).toEqual(["marks"]);
    await good(save({ kind: "note", item: ITEM, value: "" }));
    expect(await after()).toEqual([]);
  });

  it("tells of a parked item and of a file decision as a change to the review", async () => {
    const { ctx, id, save, after } = await listening();
    await good(save({ kind: "park", item: ITEM, value: true }));
    expect(await after()).toEqual(["review"]);
    await good(save({ kind: "park", item: ITEM, value: true }));
    expect(await after()).toEqual([]);

    const file = (await view(ctx, id)).files.find((f) => f.path === "src/app.ts")!;
    await after();
    await good(save({ kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all", previous: [] }));
    expect(await after()).toEqual(["review", "reviews"]);
  });
});

describe("a mark that changed since the user saw it", () => {
  const saved = async (ctx: Ctx, id: ReviewId) => (await good(ui<WorkspaceMark[]>(ctx, "GET", `/v1/ui/reviews/${id}/workspace`))).filter((m) => m.kind === "park" || m.kind === "note");
  const changed = { status: 409, code: "invalid_action" };

  it("is a reminder that isn't written over, and tells nobody", async () => {
    const { ctx, id, save, after } = await listening();
    const park = (reminder: object | null, previous?: unknown) => save({ kind: "park", item: ITEM, value: true, ...(reminder && { reminder }), ...(previous !== undefined && { previous }) });
    const [ask, wait] = [{ reason: "ask", text: "Is the lock held?" }, { reason: "waiting", text: "For the storage team." }];

    // The item was parked when this user began to write, and has been taken back since.
    expect(await bad(park(ask, null))).toMatchObject(changed);
    await good(park(null, false));
    await good(park(wait, null));
    await after();
    for (const previous of [false, null, ask]) expect(await bad(park(ask, previous))).toMatchObject(changed);
    expect(await after()).toEqual([]);
    expect(await saved(ctx, id)).toEqual([{ kind: "park", item: ITEM, value: true, reminder: wait }]);

    // What was seen is no part of what is stored, and the order of its fields says nothing.
    expect(await good(park(ask, { text: wait.text, reason: wait.reason }))).toEqual({ kind: "park", item: ITEM, value: true, reminder: ask });
    expect(await saved(ctx, id)).toEqual([{ kind: "park", item: ITEM, value: true, reminder: ask }]);
    expect(await after()).toEqual(["review"]);
    // A click on Unpark says which reminder it saw go.
    const unpark = (previous?: unknown) => save({ kind: "park", item: ITEM, value: false, ...(previous !== undefined && { previous }) });
    for (const previous of [null, wait]) expect(await bad(unpark(previous))).toMatchObject(changed);
    expect(await saved(ctx, id)).toHaveLength(1);
    await good(unpark(ask));
    expect(await saved(ctx, id)).toEqual([]);
    // A client that says nothing of what it saw isn't asked.
    await good(park(wait));
    await good(unpark());
    expect(await saved(ctx, id)).toEqual([]);
  });

  it("is no change when it is what the user is saving, as when the first answer was lost, and tells nobody", async () => {
    const { ctx, id, save, after } = await listening();
    const twice = async (mark: object, again = mark) => {
      const first = await good(save(mark));
      expect((await after()).length).toBe(1);
      expect(await good(save(again))).toEqual(first);
      expect(await after()).toEqual([]);
    };
    const reminder = { reason: "ask", text: "Is the lock held?" };
    await twice({ kind: "park", item: ITEM, value: true, previous: false });
    await twice({ kind: "park", item: ITEM, value: true, reminder, previous: null }, { kind: "park", item: ITEM, value: true, reminder: { text: reminder.text, reason: reminder.reason }, previous: null });
    await twice({ kind: "park", item: ITEM, value: true, previous: reminder });
    await twice({ kind: "park", item: ITEM, value: false, previous: null });

    const text = "Check the lock.";
    const notes = [{ about: { kind: "section", item: ITEM, section: "summary", quote: "one" }, text }];
    await twice({ kind: "note", item: ITEM, value: text, notes, previous: "", previousNotes: [] });
    await twice({ kind: "note", item: ITEM, value: "", notes: [], previous: text, previousNotes: notes });
    expect(await saved(ctx, id)).toEqual([]);
  });

  it("is a note that was moved to other words, though it says the same", async () => {
    const { ctx, id, save, after } = await listening();
    const text = "Check the lock.";
    const at = (quote: string) => [{ about: { kind: "section", item: ITEM, section: "summary", quote }, text }];
    const note = (notes: object[], previousNotes?: object[]) => save({ kind: "note", item: ITEM, value: text, notes, previous: text, ...(previousNotes && { previousNotes }) });
    await good(save({ kind: "note", item: ITEM, value: text, notes: at("one"), previous: "", previousNotes: [] }));
    await good(note(at("two"), at("one")));
    await after();
    expect(await bad(note(at("three"), at("one")))).toMatchObject(changed);
    expect(await after()).toEqual([]);
    expect(await saved(ctx, id)).toEqual([{ kind: "note", item: ITEM, value: text, notes: at("two") }]);
    await good(note(at("three"), at("two")));
    expect(await after()).toEqual(["marks"]);
  });
});
