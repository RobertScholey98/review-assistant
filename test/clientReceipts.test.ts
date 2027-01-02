import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Said } from "../src/core/learning/conversation";
import { DESKTOP, type ClientId, type Origin } from "../src/core/sync/client";
import type { ItemId, Result, ReviewId, ReviewView } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { runWrite } from "../src/server/operations";
import { good, rows, seeded, serve, setup, stopServer, ui, view, type Ctx } from "./httpHarness";
import { backToVersion22 } from "./olderData";

/**
 * The receipts of the writes that put words in front of an agent, with two clients. A receipt is kept under the ID its
 * client gave the write, and a second client can give another write the same ID. Each client's write is made once, and
 * each is answered from its own receipt. The device listener does not exist yet, so the second client calls the
 * service as that listener will: with the `Origin` it worked out from how the caller proved itself.
 */

const PHONE = "device-phone" as ClientId;
const ITEM = "app-constants" as ItemId;
const OTHER = "rename-helper" as ItemId;
const ID = "receipts:operation-1";
const PLANNER = "Plan change requests";

const from = (client: ClientId): Origin => ({ client, operation: null });
const base = (id: ReviewId) => `/v1/ui/reviews/${id}`;

function made<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

const receipts = (ctx: Ctx) => rows(ctx, "SELECT client, operation FROM request_operation ORDER BY client, operation");
const accepted = (ctx: Ctx) => rows(ctx, "SELECT client, operation FROM accepted_send ORDER BY id");
const entries = (ctx: Ctx) => rows(ctx, "SELECT chain_n, seq, kind, text FROM chain_entry ORDER BY chain_n, seq").map((row) => [row.chain_n, row.seq, row.kind, row.text]);
const BOTH = [{ client: DESKTOP, operation: ID }, { client: PHONE, operation: ID }];

async function settled(ctx: Ctx): Promise<void> {
  await ctx.server.service.idle();
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
}

/** A request that waits to be sent. It starts nothing. */
const pending = (ctx: Ctx, id: ReviewId, item: ItemId, text: string) => good(ui(ctx, "POST", `${base(id)}/chains`, { about: { kind: "item", item }, text }));

describe("two clients that give different writes the same ID", () => {
  it("each have their comment made once, and each is answered from its own receipt when it sends again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { service } = ctx.server;
    const desk = { text: "The desktop's words", access: "change", about: { kind: "review" }, operation: ID } as const;
    const phone = { text: "The phone's words", access: "change", about: { kind: "item", item: ITEM }, operation: ID } as const;

    const first = made(await service.converse(id, desk, from(DESKTOP)));
    const second = made(await service.converse(id, phone, from(PHONE)));
    expect([first.chain, second.chain]).toEqual([1, 2]);
    expect([first.receipt, second.receipt]).toEqual([{ operation: ID, entries: [{ chain: 1, seq: 1 }] }, { operation: ID, entries: [{ chain: 2, seq: 1 }] }]);
    const written = [[1, 1, "request", "The desktop's words"], [2, 1, "request", "The phone's words"]];
    expect(entries(ctx)).toEqual(written);
    expect(receipts(ctx)).toEqual(BOTH);

    // The same client and ID again: its own receipt, and nothing more is written.
    expect(made(await service.converse(id, phone, from(PHONE)))).toEqual(second);
    expect(made(await service.converse(id, desk, from(DESKTOP)))).toEqual(first);
    // A caller with no origin is the desktop.
    expect(made(await service.converse(id, desk))).toEqual(first);
    expect(entries(ctx)).toEqual(written);

    // A client that uses its own ID for other words is still refused, and the other client's words are not its own.
    const refused = await service.converse(id, { ...phone, text: "The desktop's words", about: { kind: "review" } }, from(PHONE));
    expect(refused).toMatchObject({ ok: false, error: { code: "invalid_action", message: "That submission ID was used for different words." } });
    expect(entries(ctx)).toEqual(written);
  });

  it("each have the same words made once when the two writes are alike in everything but their client", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { service } = ctx.server;
    const words = { text: "Round the corners", access: "change", about: { kind: "review" }, operation: ID } as const;
    const first = made(await service.converse(id, words, from(DESKTOP)));
    // Before receipts named their client, this one was answered with the desktop's receipt and never made.
    const second = made(await service.converse(id, words, from(PHONE)));
    expect([first.chain, second.chain]).toEqual([1, 2]);
    expect(entries(ctx).map(([chain, seq]) => [chain, seq])).toEqual([[1, 1], [2, 1]]);
    expect(receipts(ctx)).toEqual(BOTH);
  });

  it("each have their request sent at once, under one accepted send each", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { service } = ctx.server;
    const now = { now: true, access: "change", operation: ID } as const;
    const first = made(await service.converse(id, { ...now, text: "The desktop's request", about: { kind: "review" } }, from(DESKTOP)));
    const second = made(await service.converse(id, { ...now, text: "The phone's request", about: { kind: "item", item: ITEM } }, from(PHONE)));
    expect([first.receipt?.entries, second.receipt?.entries]).toEqual([[{ chain: 1, seq: 1 }], [{ chain: 2, seq: 1 }]]);
    expect(accepted(ctx)).toEqual(BOTH);
    expect(receipts(ctx)).toEqual(BOTH);

    // Sent again by each, nothing is accepted a second time.
    expect(made(await service.converse(id, { ...now, text: "The phone's request", about: { kind: "item", item: ITEM } }, from(PHONE)))).toEqual(second);
    expect(made(await service.converse(id, { ...now, text: "The desktop's request", about: { kind: "review" } }, from(DESKTOP)))).toEqual(first);
    await settled(ctx);
    expect(accepted(ctx)).toEqual(BOTH);
    expect(entries(ctx).map(([chain, seq]) => [chain, seq])).toEqual([[1, 1], [2, 1]]);
  });

  it("each have their batch of waiting requests sent, and each answer carries its own receipt", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { service } = ctx.server;
    await pending(ctx, id, ITEM, "Darken the background");
    const desk = { kind: "send_round", operation: ID, batchToken: (await view(ctx, id)).batchToken } as const;
    const first = made(await service.act(id, desk, from(DESKTOP)));
    expect(first.receipt).toEqual({ operation: ID, entries: [{ chain: 1, seq: 1 }] });

    await pending(ctx, id, OTHER, "Name the helper after what it does");
    const phone = { kind: "send_round", operation: ID, batchToken: (await view(ctx, id)).batchToken } as const;
    const second = made(await service.act(id, phone, from(PHONE)));
    expect(second.receipt).toEqual({ operation: ID, entries: [{ chain: 2, seq: 1 }] });
    expect(accepted(ctx)).toEqual(BOTH);

    // Each client's send again is answered as made, with its own receipt, and accepts nothing more.
    expect(made(await service.act(id, phone, from(PHONE))).receipt).toEqual(second.receipt);
    expect(made(await service.act(id, desk, from(DESKTOP))).receipt).toEqual(first.receipt);
    await settled(ctx);
    expect(accepted(ctx)).toEqual(BOTH);
    expect(ctx.bridge.started.filter((session) => session.title === PLANNER).length).toBeGreaterThan(0);
  });

  it("each have their follow-up on a request's part made once", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { service } = ctx.server;
    await pending(ctx, id, ITEM, "Darken the background");
    const followUp = async (text: string) => {
      const shown = await view(ctx, id);
      const part = shown.itemChains[0]!.parts!.find((one) => one.seq === 1 && one.state !== "superseded")!;
      return { kind: "part", action: "follow_up", operation: ID, key: part.key, expected: part.expected, comparison: shown.requestBasis!, text } as const;
    };
    const desk = await followUp("A shade lighter.");
    made(await service.act(id, desk, from(DESKTOP)));
    const phone = await followUp("And the border too.");
    made(await service.act(id, phone, from(PHONE)));
    const written = [[1, 1, "request", "Darken the background"], [1, 2, "request", "A shade lighter."], [1, 3, "request", "And the border too."]];
    expect(entries(ctx)).toEqual(written);

    // Both are answered as made when sent again, although the part each named has changed since.
    made(await service.act(id, desk, from(DESKTOP)));
    made(await service.act(id, phone, from(PHONE)));
    expect(entries(ctx)).toEqual(written);
    expect(receipts(ctx)).toEqual(BOTH);
  });

  it("each have their write run once when the ID comes in the header, as a device sends it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { service } = ctx.server;
    const path = `${base(id)}/conversation`;
    const words = (text: string) => ({ text, access: "change", about: { kind: "review" } });
    /** The phone's write, run as a listener for devices will run it: its own client, and the ID required. */
    const device = (body: unknown) => runWrite({
      service, name: "converse", client: PHONE, header: ID, required: true, method: "POST", path,
      input: { params: { review: id }, body },
      handle: ({ body: asked, origin }: { body: unknown; origin?: Origin }) => service.converse(id, asked as Parameters<typeof service.converse>[1], origin),
    }) as Promise<Result<Said>>;
    const window = (body: unknown) => fetch(`${ctx.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", "x-review-operation": ID },
      body: JSON.stringify(body),
    }).then(async (res) => made((await res.json()) as Result<Said>));

    const first = await window(words("The desktop's words"));
    const second = made(await device(words("The phone's words")));
    expect([first.chain, second.chain]).toEqual([1, 2]);
    expect(await window(words("The desktop's words"))).toEqual(first);
    expect(made(await device(words("The phone's words")))).toEqual(second);
    expect(entries(ctx).map(([chain, seq, , text]) => [chain, seq, text])).toEqual([[1, 1, "The desktop's words"], [2, 1, "The phone's words"]]);
    expect(receipts(ctx)).toEqual(BOTH);
    expect(rows(ctx, "SELECT client, operation, state FROM client_operation ORDER BY client")).toEqual(BOTH.map((row) => ({ ...row, state: "done" })));
  });
});

describe("a desktop receipt from before receipts named their client", () => {
  it("still answers the same ID after the upgrade, and nothing is made a second time", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    const comment = { text: "Round the corners", access: "change", about: { kind: "review" }, operation: ID };
    const send = { now: true, text: "Darken the background", access: "change", about: { kind: "item", item: ITEM }, operation: "receipts:operation-2" };
    const first = await good(ui<Said>(ctx, "POST", `${base(id)}/conversation`, comment));
    const sent = await good(ui<Said>(ctx, "POST", `${base(id)}/conversation`, send));
    await pending(ctx, id, OTHER, "Name the helper after what it does");
    const batch = { kind: "send_round", operation: "receipts:operation-3", batchToken: (await view(ctx, id)).batchToken };
    const round = await good(ui<ReviewView>(ctx, "POST", `${base(id)}/actions`, batch));
    const before = entries(ctx);
    const SENDS = "SELECT id, review_id, operation, state, selection_json, policy_json, plan, job, round_n, problem, created_at FROM accepted_send ORDER BY id";
    const CHOSEN = "SELECT review_id, chain_n, seq, batch FROM selected_entry ORDER BY chain_n, seq";

    // The database as the build before left it: the two tables keyed by review and ID alone.
    await stopServer(ctx);
    const kept = [rows(ctx, SENDS), rows(ctx, CHOSEN)];
    // Both sends are still with the planner, so each has what was chosen for it: the request sent at once, and the two
    // that waited for the batch.
    expect(kept.map((table) => table.length)).toEqual([2, 3]);
    backToVersion22(dbFile(ctx.home));
    const old = new DatabaseSync(dbFile(ctx.home), { readOnly: true });
    expect(old.prepare("SELECT name FROM pragma_table_info('request_operation')").all().map((c) => c.name)).not.toContain("client");
    expect(old.prepare("SELECT count(*) AS n FROM request_operation").get()?.n).toBe(3);
    old.close();

    ctx = { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
    expect(rows(ctx, "PRAGMA user_version")).toEqual([{ user_version: 23 }]);
    expect(rows(ctx, "SELECT DISTINCT client FROM request_operation")).toEqual([{ client: DESKTOP }]);
    expect(rows(ctx, "SELECT DISTINCT client FROM accepted_send")).toEqual([{ client: DESKTOP }]);
    expect([rows(ctx, SENDS), rows(ctx, CHOSEN)]).toEqual(kept);

    expect(await good(ui<Said>(ctx, "POST", `${base(id)}/conversation`, comment))).toEqual(first);
    expect(await good(ui<Said>(ctx, "POST", `${base(id)}/conversation`, send))).toEqual(sent);
    expect((await good(ui<ReviewView>(ctx, "POST", `${base(id)}/actions`, batch))).receipt).toEqual(round.receipt);
    await settled(ctx);
    expect(entries(ctx)).toEqual(before);
    expect(rows(ctx, "SELECT count(*) AS n FROM request_operation")).toEqual([{ n: 3 }]);
    expect(rows(ctx, "SELECT count(*) AS n FROM accepted_send")).toEqual([{ n: 2 }]);
  });
});
