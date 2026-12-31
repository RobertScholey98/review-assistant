import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { requestDigest } from "../src/core/sync/operations";
import type { ItemId, Result, ReviewId, WorkspaceMark } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { bad, good, rows, seeded, setup, ui, type Ctx } from "./httpHarness";

// A note and a reminder are the two marks that hold the user's words. A save of one that is sent again with the same
// operation ID is answered with the mark as the host holds it now, which can be another client's words. These tests say
// what a client must expect of that, and why no words are lost by it: the first save was stored, and the write that
// replaced it had to name those words as what its user saw.
//
// The first client here sends its own IDs, as the window does: the same ID for the same request made again before it
// was answered, and a new one for any other body (`once` in src/renderer/api.ts, test/renderer/operationIds.test.ts).
// An answer that was lost is one the test does not act on.

const ITEM = "app-constants" as ItemId;
const HEADER = "x-review-operation";

type Sources = NonNullable<Extract<WorkspaceMark, { kind: "note" }>["notes"]>;
const about = (words: string | null): Sources => (words ? [{ about: { kind: "item", item: ITEM }, text: words }] : []);
const reminder = (words: string) => ({ reason: "later", text: words }) as const;

/** One kind of mark that holds words. Null for the words is no note, or an item that isn't parked. */
type Kind = {
  readonly name: string;
  /** The mark as a client sends it, with what its user saw before. */
  readonly save: (words: string | null, saw: string | null) => WorkspaceMark;
  /** The mark as the host holds it, which is what it answers. */
  readonly held: (words: string | null) => WorkspaceMark;
  /** What the host says to a save whose user saw other words than the ones that are held. */
  readonly conflict: string;
};

const KINDS: readonly Kind[] = [
  {
    name: "a note",
    save: (words, saw) => ({ kind: "note", item: ITEM, value: words ?? "", notes: about(words), previous: saw ?? "", previousNotes: about(saw) }),
    held: (words) => (words === null ? { kind: "note", item: ITEM, value: "" } : { kind: "note", item: ITEM, value: words, notes: about(words) }),
    conflict: "Your notes changed in another window. Keep your draft and reopen the review before saving.",
  },
  {
    name: "a reminder",
    save: (words, saw) => ({ kind: "park", item: ITEM, value: words !== null, ...(words !== null && { reminder: reminder(words) }), previous: saw === null ? false : reminder(saw) }),
    held: (words) => (words === null ? { kind: "park", item: ITEM, value: false } : { kind: "park", item: ITEM, value: true, reminder: reminder(words) }),
    conflict: "This reminder changed in another window. Check it before you try again.",
  },
];

const MINE = "Look at the control flow";
const MORE = "Look at the control flow, and at the tests";
const THEIRS = "Inspect the tests";
const FIRST = "mark-replay:first";
const SECOND = "mark-replay:second";
const REUSED = "That operation ID was already used for a different request, so this one was not run.";

const path = (id: ReviewId) => `/v1/ui/reviews/${id}/workspace`;
/** Every mark the host holds for the review. */
const stored = (ctx: Ctx, id: ReviewId) => good(ui<WorkspaceMark[]>(ctx, "GET", path(id)));
/** A save by another client, which sends no operation ID here. */
const other = (ctx: Ctx, id: ReviewId, mark: WorkspaceMark) => ui<WorkspaceMark>(ctx, "POST", path(id), mark);
const operations = (ctx: Ctx) => rows(ctx, "SELECT operation, kind, state FROM client_operation ORDER BY started_at, operation");

type Answer = { status: number; result: Result<WorkspaceMark> };

/** A save by the first client, under the operation ID it gives it. */
async function send(ctx: Ctx, id: ReviewId, mark: WorkspaceMark, operation: string): Promise<Answer> {
  const res = await fetch(`${ctx.url}${path(id)}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", [HEADER]: operation },
    body: JSON.stringify(mark),
  });
  return { status: res.status, result: (await res.json()) as Result<WorkspaceMark> };
}

const saved = (mark: WorkspaceMark): Answer => ({ status: 200, result: { ok: true, data: mark } });
const refused = (message: string) => ({ status: 409, result: { ok: false, error: { code: "invalid_action", message } } });

/** The row a host leaves when it dies after it took a save and before it stored anything of it. */
function leftRunning(ctx: Ctx, id: ReviewId, mark: WorkspaceMark, operation: string): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("INSERT INTO client_operation(client,operation,digest,method,path,kind,state,started_at) VALUES ('desktop',?,?,'POST',?,?,'running',?)")
      .run(operation, requestDigest("POST", path(id), mark), path(id), mark.kind, new Date().toISOString());
  } finally {
    db.close();
  }
}

/** The row a host leaves when it dies after it stored a save and before it recorded the answer. */
function leftApplied(ctx: Ctx, operation: string): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("UPDATE client_operation SET state = 'applied', ended_at = NULL, outcome_json = NULL WHERE operation = ?").run(operation);
  } finally {
    db.close();
  }
}

for (const kind of KINDS) {
  const mine = kind.save(MINE, null);

  describe(`${kind.name} saved again with the same ID after its answer was lost`, () => {
    it("is answered as saved, with the words another client put there after reading the first", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      // The host took the save and stored the words, once.
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(MINE)));
      expect(await stored(ctx, id)).toEqual([kind.held(MINE)]);
      expect(operations(ctx)).toEqual([{ operation: FIRST, kind: mine.kind, state: "done" }]);

      // A client that has not read those words cannot replace them. The one that does names them as what its user saw.
      expect(await bad(other(ctx, id, kind.save(THEIRS, null)))).toEqual({ status: 409, code: "invalid_action", message: kind.conflict });
      expect(await stored(ctx, id)).toEqual([kind.held(MINE)]);
      expect(await good(other(ctx, id, kind.save(THEIRS, MINE)))).toEqual(kind.held(THEIRS));

      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(THEIRS)));
      // The second arrival wrote nothing, however often it comes.
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(THEIRS)));
      expect(await stored(ctx, id)).toEqual([kind.held(THEIRS)]);
      expect(operations(ctx)).toEqual([{ operation: FIRST, kind: mine.kind, state: "done" }]);
    });

    it("is answered as saved with nothing there, when another client took the words away after reading them", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      await send(ctx, id, mine, FIRST);
      await good(other(ctx, id, kind.save(null, MINE)));
      expect(await stored(ctx, id)).toEqual([]);
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(null)));
      expect(await stored(ctx, id)).toEqual([]);
    });

    it("is answered with the first client's own words when the other client's save was refused", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      await send(ctx, id, mine, FIRST);
      expect((await bad(other(ctx, id, kind.save(THEIRS, null)))).message).toBe(kind.conflict);
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(MINE)));
      expect(await stored(ctx, id)).toEqual([kind.held(MINE)]);
    });
  });

  describe(`${kind.name} saved again after the user typed more`, () => {
    const more = kind.save(MORE, null);

    it("is refused as a conflict under its new ID, and the other client's words are left as they are", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      await send(ctx, id, mine, FIRST);
      await good(other(ctx, id, kind.save(THEIRS, MINE)));

      // Other words are another request. The window gives it another ID, and the host runs it.
      expect(await send(ctx, id, more, SECOND)).toEqual(refused(kind.conflict));
      expect(await stored(ctx, id)).toEqual([kind.held(THEIRS)]);
      // A client that sent it under the first ID would have nothing run at all.
      expect(await send(ctx, id, more, FIRST)).toEqual(refused(REUSED));
      expect(await stored(ctx, id)).toEqual([kind.held(THEIRS)]);
      expect(operations(ctx)).toEqual([{ operation: FIRST, kind: mine.kind, state: "done" }, { operation: SECOND, kind: mine.kind, state: "done" }]);
    });

    it("is refused as a conflict with the user's own first save, though nobody else wrote", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      await send(ctx, id, mine, FIRST);
      // The client had no answer, so it still says that its user saw nothing there. The host holds the first words.
      expect(await send(ctx, id, more, SECOND)).toEqual(refused(kind.conflict));
      expect(await stored(ctx, id)).toEqual([kind.held(MINE)]);
      // Once it has read the first words, the longer ones replace them.
      expect(await send(ctx, id, kind.save(MORE, MINE), "mark-replay:third")).toEqual(saved(kind.held(MORE)));
    });
  });

  describe(`${kind.name} whose first save never took effect`, () => {
    it("is refused over another client's words when the first never reached the host", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      // The other client saw nothing there, which was so.
      await good(other(ctx, id, kind.save(THEIRS, null)));
      expect(await send(ctx, id, mine, FIRST)).toEqual(refused(kind.conflict));
      // The refusal is what that ID answers from then on.
      await good(other(ctx, id, kind.save(null, THEIRS)));
      expect(await send(ctx, id, mine, FIRST)).toEqual(refused(kind.conflict));
      expect(await stored(ctx, id)).toEqual([]);
    });

    it("is run again and refused over another client's words when a host died before it stored anything", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      leftRunning(ctx, id, mine, FIRST);
      await good(other(ctx, id, kind.save(THEIRS, null)));
      expect(await send(ctx, id, mine, FIRST)).toEqual(refused(kind.conflict));
      expect(await stored(ctx, id)).toEqual([kind.held(THEIRS)]);
      expect(operations(ctx)).toEqual([{ operation: FIRST, kind: mine.kind, state: "done" }]);
    });
  });

  describe(`${kind.name} whose host died after it stored the save and before it answered`, () => {
    it("is answered from what is held now, and is not stored a second time over another client's words", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(MINE)));
      leftApplied(ctx, FIRST);
      expect(operations(ctx)).toEqual([{ operation: FIRST, kind: mine.kind, state: "applied" }]);
      await good(other(ctx, id, kind.save(THEIRS, MINE)));
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(THEIRS)));
      expect(await stored(ctx, id)).toEqual([kind.held(THEIRS)]);
      expect(operations(ctx)).toEqual([{ operation: FIRST, kind: mine.kind, state: "done" }]);
    });
  });

  // KNOWN LIMIT of the window's listener, pinned so that it is seen and not because it is wanted. Everything above
  // rests on the write that replaces the first client's words naming them as `previous`. The window's listener does not
  // ask a note or a reminder for `previous`, and compares nothing when it is missing. The window always sends it. A
  // client that left it out would write over words its user never saw, and the first client's retry would be answered as
  // saved with those words. A listener that asks its callers what they read refuses such a save: `missingExpected`.
  describe(`${kind.name} written over by a client that says nothing of what it saw`, () => {
    it("LOSES the first client's words unseen, and answers the first client's retry as saved", async () => {
      const ctx = await setup(), id = await seeded(ctx);
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(MINE)));
      // The mark as it is held has no `previous`, so this is a save that says nothing of what its user saw.
      expect(await good(other(ctx, id, kind.held(THEIRS)))).toEqual(kind.held(THEIRS));
      expect(await send(ctx, id, mine, FIRST)).toEqual(saved(kind.held(THEIRS)));
      expect(await stored(ctx, id)).toEqual([kind.held(THEIRS)]);
    });
  });
}
