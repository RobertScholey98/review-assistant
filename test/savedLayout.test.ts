import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ReviewId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { bad, good, rows, seeded, setup, ui, type Ctx } from "./httpHarness";

/**
 * The layout and the drafts a window saves for a review, field by field. The page stamps each save, and the host keeps
 * a field's value with the higher stamp. A save can be sent again, arrive after a later one, or come from a page whose
 * clock has gone back since the page before it saved. None of these may put older text over newer.
 */

const route = (id: ReviewId) => `/v1/ui/reviews/${id}/navigation`;
const save = (ctx: Ctx, id: ReviewId, patch: Record<string, unknown>) => good(ui(ctx, "POST", route(id), patch));
const held = (ctx: Ctx, id: ReviewId) => good(ui<Record<string, unknown>>(ctx, "GET", route(id)));
const stored = (ctx: Ctx) => rows(ctx, "SELECT field, saved_at, value_json FROM review_navigation ORDER BY field");

describe("a saved layout", () => {
  it("is as it was after any save is sent again, also one that shares its stamp with another", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const saves = [
      { _writtenAt: 40, draft: "first", page: "one" },
      // Two pages that gave their saves the same stamp. Whichever arrives first stays.
      { _writtenAt: 40, draft: "second" },
      { _writtenAt: 41, page: "two" },
    ];
    for (const patch of saves) await save(ctx, id, patch);
    const after = stored(ctx);
    expect(after).toEqual([{ field: "draft", saved_at: 40, value_json: '"first"' }, { field: "page", saved_at: 41, value_json: '"two"' }]);
    // Each of them again, in every order, changes nothing.
    for (const patch of [...saves, ...saves.toReversed(), saves[1]!, saves[0]!]) {
      await save(ctx, id, patch);
      expect(stored(ctx), JSON.stringify(patch)).toEqual(after);
    }
  });

  it("keeps the newer text when the older save arrives after it or is sent again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await save(ctx, id, { _writtenAt: 41, draft: "newer" });
    await save(ctx, id, { _writtenAt: 40, draft: "older", tab: "files" });
    await save(ctx, id, { _writtenAt: 40, draft: "older", tab: "files" });
    expect(await held(ctx, id)).toEqual({ draft: "newer", tab: "files", _writtenAt: 41 });
  });

  it("tells the page the highest stamp it holds, and none for a review with nothing saved", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect(await held(ctx, id)).toEqual({});
    await save(ctx, id, { _writtenAt: 40.25, draft: "words" });
    await save(ctx, id, { _writtenAt: 12, tab: "files" });
    expect(await held(ctx, id)).toEqual({ draft: "words", tab: "files", _writtenAt: 40.25 });
    // The stamp is never a field of its own.
    expect(stored(ctx).map((row) => row.field)).toEqual(["draft", "tab"]);
  });

  it("takes a save stamped above the highest it holds when that is far ahead of its clock, as after the clock went back", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    // A page saved this while the clock was an hour ahead of where it is now.
    const then = Date.now() + 3_600_000;
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT INTO review_navigation(review_id, field, saved_at, value_json) VALUES (?, 'draft', ?, ?)").run(id, then, '"written before the clock went back"');
    } finally {
      db.close();
    }
    expect(await held(ctx, id)).toEqual({ draft: "written before the clock went back", _writtenAt: then });
    // The page that was loaded since numbers its saves from that stamp, so its newer text is the newer value.
    await save(ctx, id, { _writtenAt: then + 0.001, draft: "written after it" });
    expect((await held(ctx, id)).draft).toBe("written after it");
    // A stamp at the clock is below the one held, and is the older value, as any late save is.
    await save(ctx, id, { _writtenAt: Date.now(), draft: "stamped by the clock alone" });
    expect((await held(ctx, id)).draft).toBe("written after it");
  });

  it("refuses a stamp more than a minute ahead of both its clock and the highest it holds", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await save(ctx, id, { _writtenAt: Date.now() + 30_000, draft: "a little ahead" });
    const far = { status: 400, code: "usage", message: "Invalid workspace data or timestamp." };
    expect(await bad(ui(ctx, "POST", route(id), { _writtenAt: Date.now() + 200_000, draft: "far ahead" }))).toEqual(far);
    expect(await bad(ui(ctx, "POST", route(id), { _writtenAt: 9999999999999999, draft: "never" }))).toEqual(far);
    expect((await held(ctx, id)).draft).toBe("a little ahead");
  });
});
