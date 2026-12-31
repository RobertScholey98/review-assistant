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

  it("tells of a parked item and of a file decision as a change to the review, as before", async () => {
    const { ctx, id, save, after } = await listening();
    await good(save({ kind: "park", item: ITEM, value: true }));
    expect(await after()).toEqual(["review"]);
    await good(save({ kind: "park", item: ITEM, value: true }));
    expect(await after()).toEqual(["review"]);

    const file = (await view(ctx, id)).files.find((f) => f.path === "src/app.ts")!;
    await after();
    await good(save({ kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all", previous: [] }));
    expect(await after()).toEqual(["review", "reviews"]);
  });
});
