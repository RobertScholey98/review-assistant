import { describe, expect, it } from "vitest";
import type { Said } from "../src/core/learning/conversation";
import type { ItemId, Result, ReviewId, ReviewView } from "../src/core/types";
import { good, restarted, rows, seeded, setup, TestGit, ui, view, type Ctx } from "./httpHarness";

/**
 * The writes that put the user's words in front of an agent, sent again under one operation ID in the request header.
 * Each is a `receipt` write: the header's ID is put into the body's `operation`, and the service's own receipt keeps it
 * from being made twice. The fake runtime records every session start and every message, so a second dispatch would
 * show. A follow-up starts nothing by itself. It is one more request for the next send, which is where a second one
 * would show.
 */

const ITEM = "app-constants" as ItemId;
const ID = "writers:operation-1";
const WORDS = "Round the corners and darken the background";
const PLANNER = "Plan change requests";
const DIFFERENT = { status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/already used for a different request/) } } };

type Sent<T> = { status: number; result: Result<T> };
type Body = Record<string, unknown>;
/** What both kinds of answer say of the write: a conversation's receipt and chain, or a view's receipt. */
type Answer = Partial<Pick<Said, "chain" | "receipt">> & Partial<Pick<ReviewView, "receipt">>;

/** A write from the window, with an operation ID in its header when one is given. */
async function send<T = Answer>(ctx: Ctx, path: string, body: unknown, operation?: string): Promise<Sent<T>> {
  const res = await fetch(`${ctx.url}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", ...(operation !== undefined && { "x-review-operation": operation }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}

function data<T>(sent: Sent<T>): T {
  if (!sent.result.ok) throw new Error(`${sent.status} ${sent.result.error.code}: ${sent.result.error.message}`);
  return sent.result.data;
}

const base = (id: ReviewId) => `/v1/ui/reviews/${id}`;
const receipts = (ctx: Ctx) => rows(ctx, "SELECT operation FROM request_operation ORDER BY created_at, operation").map((row) => row.operation);
const accepted = (ctx: Ctx) => rows(ctx, "SELECT operation FROM accepted_send ORDER BY id").map((row) => row.operation);
const entries = (ctx: Ctx) => rows(ctx, "SELECT chain_n, seq, kind FROM chain_entry ORDER BY chain_n, seq").map((row) => [row.chain_n, row.seq, row.kind]);
const operations = (ctx: Ctx) => rows(ctx, "SELECT operation, state FROM client_operation ORDER BY started_at, operation");
/** Every session the runtime was asked to start, by its title, and how many messages it was given for one that runs. */
const dispatched = (ctx: Ctx) => ({ started: ctx.bridge.started.map((session) => session.title), sent: ctx.bridge.sent.length });

/** Lets what a write set going run to its end: the work the service tracks, and one look at the sessions. */
async function settled(ctx: Ctx): Promise<void> {
  await ctx.server.service.idle();
  await ctx.server.service.pollAsks();
  await ctx.server.service.idle();
}

type Case = {
  readonly name: string;
  /** Makes what the write needs, and says what to send and the same request with other words in it. */
  readonly prepare: (ctx: Ctx, id: ReviewId) => Promise<{ readonly path: string; readonly body: Body; readonly other: Body }>;
  /** The chain entries once the write was made once, as `[chain, seq, kind]`. */
  readonly entries: readonly (readonly [number, number, string])[];
  /** Whether the write is a send, which is kept in `accepted_send`. */
  readonly sends: boolean;
  /** The sessions the write starts, by title. */
  readonly starts: readonly string[];
  /** Set when the answer carries no receipt. A part's action answers the view alone. */
  readonly unreceipted?: true;
};

/** A request that waits to be sent. It starts nothing. */
const pending = (ctx: Ctx, id: ReviewId, about: Body) => good(ui(ctx, "POST", `${base(id)}/chains`, { about, text: WORDS }));

const CASES: readonly Case[] = [
  {
    name: "a conversation that sends its request now",
    // Send now is refused without an operation, so this one runs only because the header's ID reaches the body.
    prepare: async (_ctx, id) => {
      const body = { now: true, text: WORDS, access: "change", about: { kind: "review" } };
      return { path: `${base(id)}/conversation`, body, other: { ...body, text: "Other words" } };
    },
    entries: [[1, 1, "request"]],
    sends: true,
    starts: [PLANNER],
  },
  {
    name: "a conversation that asks the reviewing agent a question",
    prepare: async (_ctx, id) => {
      const body = { text: "What does b do?", access: "read-only", about: { kind: "item", item: ITEM } };
      return { path: `${base(id)}/conversation`, body, other: { ...body, text: "What does c do?" } };
    },
    entries: [[1, 1, "ask"]],
    sends: false,
    starts: ["COMM - What does b do?"],
  },
  {
    name: "a send of the requests that wait",
    prepare: async (ctx, id) => {
      await pending(ctx, id, { kind: "review" });
      const body = { kind: "send_round", batchToken: (await view(ctx, id)).batchToken };
      return { path: `${base(id)}/actions`, body, other: { ...body, plan: "Do the corners first." } };
    },
    entries: [[1, 1, "request"]],
    sends: true,
    starts: [PLANNER],
  },
  {
    name: "a follow-up on a request's part",
    // A follow-up is one more request in the conversation, which waits to be sent. It starts no session and messages none.
    prepare: async (ctx, id) => {
      await pending(ctx, id, { kind: "item", item: ITEM });
      const shown = await view(ctx, id);
      const part = shown.itemChains[0]!.parts!.find((one) => one.state !== "superseded")!;
      const body = { kind: "part", action: "follow_up", key: part.key, expected: part.expected, comparison: shown.requestBasis, text: "A shade lighter." };
      return { path: `${base(id)}/actions`, body, other: { ...body, text: "A shade darker." } };
    },
    entries: [[1, 1, "request"], [1, 2, "request"]],
    sends: false,
    starts: [],
    unreceipted: true,
  },
];

/** The write was made once: one receipt under the ID, one send where it is a send, its entries once, and one dispatch. */
async function madeOnce(ctx: Ctx, c: Case): Promise<void> {
  await settled(ctx);
  expect(receipts(ctx)).toEqual([ID]);
  expect(accepted(ctx)).toEqual(c.sends ? [ID] : []);
  expect(entries(ctx)).toEqual(c.entries);
  expect(dispatched(ctx)).toEqual({ started: c.starts, sent: 0 });
}

describe.each(CASES)("$name, with an operation ID in the header", (c) => {
  it("is made once when the identical request is sent again", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { path, body } = await c.prepare(ctx, id);
    const first = await send(ctx, path, body, ID);
    expect(first.status, JSON.stringify(first.result)).toBe(200);
    expect(data(first).receipt?.operation).toBe(c.unreceipted ? undefined : ID);
    await madeOnce(ctx, c);

    const again = await send(ctx, path, body, ID);
    expect(again.status).toBe(200);
    expect(data(again).receipt).toEqual(data(first).receipt);
    await madeOnce(ctx, c);
    expect(operations(ctx)).toEqual([{ operation: ID, state: "done" }]);
  });

  it("is made once when the identical request arrives while the first is still running", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    const { path, body } = await c.prepare(ctx, id);
    // Each of these writes reads git before it writes, so holding that reading back keeps the first in flight.
    const held = reader.holdNext();
    const first = send(ctx, path, body, ID);
    await held.asked;
    expect(operations(ctx)).toEqual([{ operation: ID, state: "running" }]);
    expect(receipts(ctx)).toEqual([]);
    const second = send(ctx, path, body, ID);
    let answered = false;
    void second.then(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answered).toBe(false);
    held.letGo();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status, JSON.stringify(a.result)).toBe(200);
    expect(b).toEqual(a);
    await madeOnce(ctx, c);
  });

  it("is made once when the server is restarted between the two", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    const { path, body } = await c.prepare(ctx, id);
    const first = await send(ctx, path, body, ID);
    expect(first.status, JSON.stringify(first.result)).toBe(200);
    await madeOnce(ctx, c);

    // The runtime outlives the server, as T3 does, so a second dispatch from the next server would show in it.
    ctx = await restarted(ctx);
    await settled(ctx);
    const again = await send(ctx, path, body, ID);
    expect(again.status).toBe(200);
    expect(data(again).receipt).toEqual(data(first).receipt);
    await madeOnce(ctx, c);
  });

  it("is refused with a different body under the same ID, and dispatches nothing more", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { path, body, other } = await c.prepare(ctx, id);
    expect((await send(ctx, path, body, ID)).status).toBe(200);
    await madeOnce(ctx, c);
    expect(await send(ctx, path, other, ID)).toMatchObject(DIFFERENT);
    await madeOnce(ctx, c);
  });
});

/** The planner's answer for the one request there is: one group, sent to one writer. */
async function planned(ctx: Ctx): Promise<void> {
  ctx.bridge.finish(ctx.bridge.started.find((session) => session.title === PLANNER)!.thread, false, JSON.stringify({ groups: [["1.1"]], conflicts: [] }));
  await settled(ctx);
}

const writers = (ctx: Ctx) => ctx.bridge.started.filter((session) => session.agent?.access !== "read-only");

describe.each(CASES.filter((c) => c.sends))("$name, sent three times with one ID", (c) => {
  it("starts one planner and then one writer, before and after the plan comes back", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { path, body } = await c.prepare(ctx, id);
    for (let n = 0; n < 2; n += 1) expect((await send(ctx, path, body, ID)).status).toBe(200);
    await madeOnce(ctx, c);
    expect(writers(ctx)).toHaveLength(0);

    await planned(ctx);
    expect(writers(ctx)).toHaveLength(1);
    expect((await send(ctx, path, body, ID)).status).toBe(200);
    await settled(ctx);
    expect(ctx.bridge.started.filter((session) => session.title === PLANNER)).toHaveLength(1);
    expect(writers(ctx)).toHaveLength(1);
    expect(ctx.bridge.sent).toEqual([]);
    expect([receipts(ctx), accepted(ctx), entries(ctx)]).toEqual([[ID], [ID], c.entries]);
  });
});

describe("a follow-up sent twice with one ID", () => {
  // A follow-up dispatches nothing by itself. What a second one would do is go out twice with the next send.
  it("is one request in the next send, which starts one planner", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const followUp = CASES.find((c) => c.unreceipted)!;
    const { path, body } = await followUp.prepare(ctx, id);
    for (let n = 0; n < 2; n += 1) expect((await send(ctx, path, body, ID)).status).toBe(200);
    await madeOnce(ctx, followUp);

    const batch = { kind: "send_round", batchToken: (await view(ctx, id)).batchToken };
    for (let n = 0; n < 2; n += 1) expect((await send(ctx, path, batch, "writers:operation-2")).status).toBe(200);
    await settled(ctx);
    expect(dispatched(ctx)).toEqual({ started: [PLANNER], sent: 0 });
    const asked = JSON.parse(ctx.bridge.started[0]!.message.split("\n").at(-1)!) as { outgoing: { id: string }[] };
    expect(asked.outgoing.map((request) => request.id)).toEqual(["1.1", "1.2"]);
    expect([receipts(ctx), accepted(ctx), entries(ctx)]).toEqual([[ID, "writers:operation-2"], ["writers:operation-2"], followUp.entries]);
  });
});

describe("a write whose body names its own operation", () => {
  const words = { now: true, text: WORDS, access: "change", about: { kind: "review" } };

  it("is made once with no header, as before, and leaves no row", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = { ...words, operation: ID };
    const first = await send<Said>(ctx, `${base(id)}/conversation`, body);
    expect(first.status, JSON.stringify(first.result)).toBe(200);
    expect(await send<Said>(ctx, `${base(id)}/conversation`, body)).toEqual(first);
    await settled(ctx);
    expect([receipts(ctx), accepted(ctx), entries(ctx)]).toEqual([[ID], [ID], [[1, 1, "request"]]]);
    expect(dispatched(ctx)).toEqual({ started: [PLANNER], sent: 0 });
    expect(operations(ctx)).toEqual([]);
  });

  it("is refused when the header names another ID, and nothing is written or dispatched", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const differs = { status: 400, result: { ok: false, error: { code: "usage", message: expect.stringMatching(/header and the body's operation must be the same ID/) } } };
    expect(await send(ctx, `${base(id)}/conversation`, { ...words, operation: "writers:operation-2" }, ID)).toMatchObject(differs);
    await pending(ctx, id, { kind: "review" });
    const batchToken = (await view(ctx, id)).batchToken;
    expect(await send(ctx, `${base(id)}/actions`, { kind: "send_round", operation: "writers:operation-2", batchToken }, ID)).toMatchObject(differs);
    await settled(ctx);
    expect([receipts(ctx), accepted(ctx), entries(ctx), operations(ctx)]).toEqual([[], [], [[1, 1, "request"]], []]);
    expect(dispatched(ctx)).toEqual({ started: [], sent: 0 });
  });
});
