import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ui as routes } from "../src/core/http/ui";
import type { Said } from "../src/core/learning/conversation";
import { requestDigest } from "../src/core/sync/operations";
import type { ItemId, Result, ReviewId, ReviewView, WorkspaceMark } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { WRITE_ROUTES } from "../src/server/operations";
import { good, restarted, rows, seeded, setup, TestGit, ui, view, type Ctx } from "./httpHarness";

const ITEM = "app-constants" as ItemId;
const OTHER = "rename-helper" as ItemId;
const ID = "b0a6d4c2-1f6e-4d51-9d3c-2f1f6f3f9a10";
const SECOND = "operation:second.1";
const WORDS = "Round the corners and darken the background";

type Sent<T> = { status: number; result: Result<T> };

/** A write from the window, with an operation ID in its header when one is given. */
async function send<T>(ctx: Ctx, method: "POST" | "DELETE", path: string, body?: unknown, operation?: string): Promise<Sent<T>> {
  const res = await fetch(`${ctx.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", ...(operation !== undefined && { "x-review-operation": operation }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, result: (await res.json()) as Result<T> };
}

const data = <T>(sent: Sent<T>): T => {
  if (!sent.result.ok) throw new Error(`${sent.status} ${sent.result.error.code}: ${sent.result.error.message}`);
  return sent.result.data;
};

const base = (id: ReviewId) => `/v1/ui/reviews/${id}`;
const actions = (id: ReviewId) => `${base(id)}/actions`;
const operations = (ctx: Ctx) => rows(ctx, "SELECT client, operation, method, path, kind, state, outcome_json FROM client_operation ORDER BY started_at, operation");
const receipts = (ctx: Ctx) => rows(ctx, "SELECT operation FROM request_operation ORDER BY created_at, operation").map((row) => row.operation);
const itemDecisions = (ctx: Ctx) => rows(ctx, "SELECT subject, json_extract(record_json, '$.approved') AS approved FROM review_decision WHERE scope = 'item' ORDER BY seq");
const stateOf = async (ctx: Ctx, id: ReviewId, item: ItemId) => (await view(ctx, id)).items.find((row) => row.id === item)!.approval.state;

/** The approval of an item as the window sends it, for what the item shows now. */
async function approval(ctx: Ctx, id: ReviewId, item: ItemId) {
  const row = (await view(ctx, id)).items.find((one) => one.id === item)!;
  return { kind: "approve", item, expected: row.decisionToken, ...(row.reviewCheck && { confirmed: row.reviewCheck.token }), advance: true };
}

/**
 * Sends one write twice under one ID and says what the first answered. Both must be the same success, but for the quick
 * undo of an approval, which only the first answer offers.
 */
async function twice<T>(ctx: Ctx, method: "POST" | "DELETE", path: string, body: unknown, operation: string): Promise<T> {
  const first = await send<T>(ctx, method, path, body, operation);
  const again = await send<T>(ctx, method, path, body, operation);
  expect(first.status, JSON.stringify(first.result)).toBe(200);
  const answered = data(first);
  const replayed = typeof answered === "object" && answered !== null && "justApproved" in answered ? { ...answered, justApproved: undefined } : answered;
  expect(again).toEqual({ status: 200, result: { ok: true, data: replayed } });
  expect(operations(ctx).find((row) => row.operation === operation)).toMatchObject({ client: "desktop", method, path, state: "done" });
  return data(first);
}

/** The row a host leaves when it dies while it runs a write, or after the write's effect and before its answer. */
function leftBy(ctx: Ctx, state: "running" | "applied", operation: string, path: string, body: unknown): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("INSERT INTO client_operation(client,operation,digest,method,path,kind,state,started_at) VALUES ('desktop',?,?,'POST',?,?,?,?)")
      .run(operation, requestDigest("POST", path, body), path, (body as { kind: string }).kind, state, new Date().toISOString());
  } finally {
    db.close();
  }
}

describe("the table of writes", () => {
  it("covers exactly the POST and DELETE routes of the UI listener", () => {
    const writes = Object.entries(routes).filter(([, route]) => route.method !== "GET").map(([name]) => name);
    expect([...WRITE_ROUTES].sort()).toEqual(writes.sort());
    expect(writes.length).toBeGreaterThan(30);
  });
});

describe("a write sent again with the same ID", () => {
  it("approves once, and answers again with the view and without the quick undo", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    const body = await approval(ctx, id, ITEM);
    const first = await send<ReviewView>(ctx, "POST", actions(id), body, ID);
    expect(first.status).toBe(200);
    const approved = data(first);
    expect(approved.justApproved?.item).toBe(ITEM);
    expect(approved.items.find((row) => row.id === ITEM)?.approval.state).toBe("approved");
    // What the first request expected is behind now, so a second run of it would be refused.
    expect(approved.justApproved?.expected).not.toBe(body.expected);

    // Only the first answer offers the quick undo, which the process that made the approval alone can do.
    const { justApproved: _, ...shown } = approved;
    const again = { status: 200, result: { ok: true, data: shown } };
    expect(await send<ReviewView>(ctx, "POST", actions(id), body, ID)).toEqual(again);
    // The same body with its keys in another order is the same request.
    expect(await send<ReviewView>(ctx, "POST", actions(id), Object.fromEntries(Object.entries(body).reverse()), ID)).toEqual(again);
    expect(itemDecisions(ctx)).toEqual([{ subject: ITEM, approved: 1 }]);

    // The row says who asked for what and how it ended. It holds no view and nothing of the body but its kind.
    const [row] = operations(ctx);
    expect(row).toMatchObject({ client: "desktop", operation: ID, method: "POST", path: actions(id), kind: "approve", state: "done" });
    expect(JSON.parse(String(row!.outcome_json))).toEqual({ ok: true });
    expect(operations(ctx)).toHaveLength(1);

    // The next host answers the same from the row.
    ctx = await restarted(ctx);
    const later = data(await send<ReviewView>(ctx, "POST", actions(id), body, ID));
    expect(later.justApproved).toBeUndefined();
    expect(later.items.find((row) => row.id === ITEM)?.approval.state).toBe("approved");
    expect(itemDecisions(ctx)).toEqual([{ subject: ITEM, approved: 1 }]);
  });

  it("gives a refusal again, without asking the service a second time", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = { ...(await approval(ctx, id, ITEM)), expected: "0".repeat(64) };
    const first = await send<ReviewView>(ctx, "POST", actions(id), body, ID);
    expect(first.result.ok).toBe(false);
    expect(await send<ReviewView>(ctx, "POST", actions(id), body, ID)).toEqual(first);
    expect(operations(ctx)).toMatchObject([{ operation: ID, kind: "approve", state: "done" }]);
    expect(JSON.parse(String(operations(ctx)[0]!.outcome_json))).toEqual({ ok: false, error: first.result.ok ? null : first.result.error });
    expect(await stateOf(ctx, id, ITEM)).toBe("none");
  });

  it("is refused with another body, and nothing of that body is applied", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const first = await send<ReviewView>(ctx, "POST", actions(id), await approval(ctx, id, ITEM), ID);
    expect(first.status).toBe(200);
    const other = await send<ReviewView>(ctx, "POST", actions(id), await approval(ctx, id, OTHER), ID);
    expect(other).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/already used for a different request/) } } });
    const renamed = await send<ReviewView>(ctx, "POST", actions(id), { kind: "rename", title: "Another title" }, ID);
    expect(renamed).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action" } } });
    // Another route under the same ID is another request too.
    expect((await send(ctx, "POST", `${base(id)}/workspace`, { kind: "read", item: ITEM, value: true }, ID)).status).toBe(409);
    const now = await view(ctx, id);
    expect([now.review.title, await stateOf(ctx, id, OTHER)]).toEqual(["Feature work", "none"]);
    expect(await good(ui<WorkspaceMark[]>(ctx, "GET", `${base(id)}/workspace`))).toEqual([]);
    expect(operations(ctx)).toHaveLength(1);
    expect(await send<ReviewView>(ctx, "POST", actions(id), { kind: "rename", title: "Another title" }, SECOND)).toMatchObject({ status: 200 });
  });

  it("waits for the first while it is still running, and both get one answer", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    const body = await approval(ctx, id, ITEM);
    const held = reader.holdNext();
    const first = send<ReviewView>(ctx, "POST", actions(id), body, ID);
    await held.asked;
    expect(operations(ctx)).toMatchObject([{ operation: ID, state: "running", outcome_json: null }]);
    const second = send<ReviewView>(ctx, "POST", actions(id), body, ID);
    let answered = false;
    void second.then(() => (answered = true));
    // The same ID with another body is refused at once, while the first goes on.
    expect((await send(ctx, "POST", actions(id), { kind: "rename", title: "Another title" }, ID)).status).toBe(409);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answered).toBe(false);
    held.letGo();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200);
    expect(b).toEqual(a);
    expect(data(a).justApproved?.item).toBe(ITEM);
    expect(itemDecisions(ctx)).toEqual([{ subject: ITEM, approved: 1 }]);
    expect(operations(ctx)).toMatchObject([{ operation: ID, state: "done" }]);
    expect((await view(ctx, id)).review.title).toBe("Feature work");
  });
});

describe("the header", () => {
  it("is refused in another form before anything runs", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    for (const bad of ["short", "has a space in it", "x".repeat(129), "semi;colon;here"]) {
      const refused = await send(ctx, "POST", actions(id), { kind: "rename", title: "Another title" }, bad);
      expect(refused).toMatchObject({ status: 400, result: { ok: false, error: { code: "usage", message: expect.stringMatching(/x-review-operation must be 8 to 128 characters/) } } });
    }
    // A route that is no operation is held to the same form.
    expect((await send(ctx, "POST", actions(id), { kind: "check" }, "short")).status).toBe(400);
    expect((await view(ctx, id)).review.title).toBe("Feature work");
    expect(operations(ctx)).toEqual([]);
  });

  it("must name the same ID as the body's operation where a body has one", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const words = { text: WORDS, access: "change", about: { kind: "review" } };
    const differs = { status: 400, result: { ok: false, error: { code: "usage", message: expect.stringMatching(/header and the body's operation must be the same ID/) } } };
    expect(await send(ctx, "POST", `${base(id)}/conversation`, { ...words, operation: SECOND }, ID)).toMatchObject(differs);
    expect(await send(ctx, "POST", actions(id), { kind: "send_round", operation: SECOND, batchToken: "0".repeat(64) }, ID)).toMatchObject(differs);
    expect([(await view(ctx, id)).chains, operations(ctx), receipts(ctx)]).toEqual([[], [], []]);
    // The same ID in both is one ID.
    const said = data(await send<Said>(ctx, "POST", `${base(id)}/conversation`, { ...words, operation: ID }, ID));
    expect(said.receipt?.operation).toBe(ID);
    expect(receipts(ctx)).toEqual([ID]);
  });

  it("gives its ID to the receipts the service keeps for a conversation, a send and a request's part", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const words = { text: WORDS, access: "change", about: { kind: "item", item: ITEM } };

    // A conversation. Its body names no operation, so the receipt is kept under the header's.
    const said = await twice<Said>(ctx, "POST", `${base(id)}/conversation`, words, "converse-1");
    expect(said.receipt).toEqual({ operation: "converse-1", entries: [{ chain: 1, seq: 1 }] });
    expect(receipts(ctx)).toEqual(["converse-1"]);
    expect((await view(ctx, id)).itemChains).toHaveLength(1);

    // A part of the request. Without the header's ID in its body it would not parse.
    const before = await view(ctx, id);
    const part = before.itemChains[0]!.parts!.find((p) => p.state !== "superseded")!;
    const split = {
      kind: "part", action: "split", key: part.key, expected: part.expected, comparison: before.requestBasis,
      parts: [{ label: "Corners", quote: "Round the corners" }, { label: "Background", quote: "darken the background" }],
    };
    const parted = await twice<ReviewView>(ctx, "POST", actions(id), split, "part-0001");
    expect(parted.itemChains[0]!.parts!.filter((p) => p.state !== "superseded").map((p) => p.label)).toEqual(["Corners", "Background"]);
    expect(receipts(ctx)).toEqual(["converse-1", "part-0001"]);
    expect((await send(ctx, "POST", actions(id), { ...split, kind: "part" }, undefined)).status).toBe(400);

    // A send. Its receipt comes back with the first answer and with the replay, whose view is the review as it is by
    // then, with the planning the send started. The row keeps none of it: the receipt is read from the review's own.
    const batchToken = (await view(ctx, id)).batchToken;
    const sent = data(await send<ReviewView>(ctx, "POST", actions(id), { kind: "send_round", batchToken }, "send-0001"));
    expect(sent.receipt).toMatchObject({ operation: "send-0001" });
    await ctx.server.service.idle();
    const replayed = data(await send<ReviewView>(ctx, "POST", actions(id), { kind: "send_round", batchToken }, "send-0001"));
    expect(replayed.receipt).toEqual(sent.receipt);
    expect(replayed.sessions?.map((session) => session.role)).toEqual(["planner"]);
    expect(receipts(ctx)).toEqual(["converse-1", "part-0001", "send-0001"]);
    expect(rows(ctx, "SELECT operation FROM accepted_send")).toEqual([{ operation: "send-0001" }]);
    expect(operations(ctx).map((row) => [row.operation, row.kind])).toEqual([["converse-1", null], ["part-0001", "part"], ["send-0001", "send_round"]]);
    expect(JSON.parse(String(operations(ctx)[2]!.outcome_json))).toEqual({ ok: true });
    await ctx.server.service.idle();
  });
});

describe("a write with no ID", () => {
  it("runs as it did before and leaves no row", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = await approval(ctx, id, ITEM);
    expect(data(await send<ReviewView>(ctx, "POST", actions(id), body)).justApproved?.item).toBe(ITEM);
    // Sent again, it is run again, and the service refuses what is behind.
    expect((await send<ReviewView>(ctx, "POST", actions(id), body)).result.ok).toBe(false);
    await good(ui(ctx, "POST", `${base(id)}/workspace`, { kind: "read", item: ITEM, value: true }));

    // A body's own operation is the service's receipt, as it was.
    const words = { text: WORDS, access: "change", about: { kind: "review" }, operation: ID };
    const said = await send<Said>(ctx, "POST", `${base(id)}/conversation`, words);
    expect(await send<Said>(ctx, "POST", `${base(id)}/conversation`, words)).toEqual(said);
    expect((await send<Said>(ctx, "POST", `${base(id)}/conversation`, { ...words, text: "Other words" })).status).toBe(409);
    expect([receipts(ctx), (await view(ctx, id)).chains.length]).toEqual([[ID], 1]);
    expect(operations(ctx)).toEqual([]);
  });
});

describe("each kind of write, sent twice with one ID", () => {
  it("saves a mark of each kind once and answers the mark as the workspace holds it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const path = `${base(id)}/workspace`;
    const file = (await view(ctx, id)).files.find((f) => f.path === "src/app.ts")!;

    expect(await twice(ctx, "POST", path, { kind: "read", item: ITEM, value: true }, "mark-read")).toEqual({ kind: "read", item: ITEM, value: true });
    expect(await twice(ctx, "POST", path, { kind: "park", item: OTHER, value: true }, "mark-park")).toEqual({ kind: "park", item: OTHER, value: true });
    // A second run of either would be refused, since what it says was there before is no longer so.
    expect(await twice(ctx, "POST", path, { kind: "note", item: ITEM, value: "Check the fourth constant", previous: "" }, "mark-note")).toEqual({ kind: "note", item: ITEM, value: "Check the fourth constant" });
    const selected = await twice<WorkspaceMark>(ctx, "POST", path, { kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all", previous: [] }, "mark-file");
    expect(selected).toMatchObject({ kind: "file", path: file.path, fingerprint: file.fingerprint });
    expect((selected.value as number[]).length).toBeGreaterThan(0);

    const held = await good(ui<WorkspaceMark[]>(ctx, "GET", path));
    expect(held).toHaveLength(4);
    expect(held).toContainEqual(selected);
    expect(rows(ctx, "SELECT count(*) AS n FROM review_decision WHERE scope = 'file'")).toEqual([{ n: 1 }]);
    expect(operations(ctx).map((row) => [row.operation, row.kind, row.outcome_json])).toEqual([
      ["mark-read", "read", '{"ok":true}'], ["mark-park", "park", '{"ok":true}'], ["mark-note", "note", '{"ok":true}'], ["mark-file", "file", '{"ok":true}'],
    ]);

    // A mark that was taken off is answered as off, which the workspace keeps as no mark at all.
    expect(await twice(ctx, "POST", path, { kind: "read", item: ITEM, value: false }, "mark-unread")).toEqual({ kind: "read", item: ITEM, value: false });
    // The first mark's ID still answers, with the mark as it is now.
    expect(data(await send(ctx, "POST", path, { kind: "read", item: ITEM, value: true }, "mark-read"))).toEqual({ kind: "read", item: ITEM, value: false });
    expect(await good(ui<WorkspaceMark[]>(ctx, "GET", path))).toHaveLength(3);
  });

  it("approves and reopens an item once each", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = await approval(ctx, id, ITEM);
    expect((await twice<ReviewView>(ctx, "POST", actions(id), body, "approve-1")).justApproved?.item).toBe(ITEM);
    const approved = (await view(ctx, id)).items.find((row) => row.id === ITEM)!;
    const reopened = await twice<ReviewView>(ctx, "POST", actions(id), { kind: "unapprove", item: ITEM, expected: approved.decisionToken }, "reopen-1");
    expect(reopened.items.find((row) => row.id === ITEM)?.approval.state).toBe("none");
    expect(itemDecisions(ctx)).toEqual([{ subject: ITEM, approved: 1 }, { subject: ITEM, approved: 0 }]);
    // The approval's ID answers still. It approves nothing again, and offers no undo of an approval that is gone.
    const again = data(await send<ReviewView>(ctx, "POST", actions(id), body, "approve-1"));
    expect([again.justApproved, again.items.find((row) => row.id === ITEM)?.approval.state]).toEqual([undefined, "none"]);
    expect(itemDecisions(ctx)).toHaveLength(2);
  });

  it("renames, settles and deletes a review once each, and never applies an older write over a newer one", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    expect((await twice<ReviewView>(ctx, "POST", actions(id), { kind: "rename", title: "First title" }, "rename-1")).review.title).toBe("First title");
    expect((await twice<ReviewView>(ctx, "POST", actions(id), { kind: "rename", title: "Second title" }, "rename-2")).review.title).toBe("Second title");
    // The first rename sent once more answers the view as it is now, and puts no old title back.
    expect(data(await send<ReviewView>(ctx, "POST", actions(id), { kind: "rename", title: "First title" }, "rename-1")).review.title).toBe("Second title");
    expect((await view(ctx, id)).review.title).toBe("Second title");

    expect((await twice<ReviewView>(ctx, "POST", actions(id), { kind: "settle", settled: true }, "settle-1")).review.settledAt).not.toBeNull();
    expect((await twice<ReviewView>(ctx, "POST", actions(id), { kind: "settle", settled: false }, "settle-2")).review.settledAt).toBeNull();
    expect(data(await send<ReviewView>(ctx, "POST", actions(id), { kind: "settle", settled: true }, "settle-1")).review.settledAt).toBeNull();

    await twice<ReviewView>(ctx, "POST", actions(id), { kind: "settle", settled: true }, "settle-3");
    // A second run of the delete would find no review.
    expect(await twice(ctx, "DELETE", base(id), undefined, "delete-1")).toEqual({ deleted: id });
    expect(rows(ctx, "SELECT count(*) AS n FROM review")).toEqual([{ n: 0 }]);
    expect(operations(ctx).map((row) => [row.operation, row.method, row.kind])).toEqual([
      ["rename-1", "POST", "rename"], ["rename-2", "POST", "rename"], ["settle-1", "POST", "settle"], ["settle-2", "POST", "settle"], ["settle-3", "POST", "settle"],
      ["delete-1", "DELETE", null],
    ]);
  });

  it("starts one comment, and saves the preferences once", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const comment = { about: { kind: "item", item: ITEM }, text: WORDS };
    expect(await twice(ctx, "POST", `${base(id)}/chains`, comment, "comment-1")).toEqual({ chain: 1 });
    expect((await view(ctx, id)).itemChains).toHaveLength(1);
    // With another ID the same words are a second comment, as they are with none.
    expect(await twice(ctx, "POST", `${base(id)}/chains`, comment, "comment-2")).toEqual({ chain: 2 });

    const saved = await twice<{ inOrder: boolean }>(ctx, "POST", "/v1/ui/prefs", { inOrder: false }, "prefs-001");
    expect(saved.inOrder).toBe(false);
    await twice(ctx, "POST", "/v1/ui/prefs", { inOrder: true }, "prefs-002");
    // The older save sent again answers the preferences as they are, and changes nothing.
    expect(data(await send<{ inOrder: boolean }>(ctx, "POST", "/v1/ui/prefs", { inOrder: false }, "prefs-001")).inOrder).toBe(true);
    expect(operations(ctx).map((row) => [row.operation, row.outcome_json])).toEqual([
      ["comment-1", '{"ok":true,"kept":{"chain":1}}'], ["comment-2", '{"ok":true,"kept":{"chain":2}}'], ["prefs-001", '{"ok":true}'], ["prefs-002", '{"ok":true}'],
    ]);
  });

  it("writes no row for a request that is no operation, and runs it every time", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    for (let i = 0; i < 2; i += 1) {
      expect((await send(ctx, "POST", actions(id), { kind: "check" }, ID)).status).toBe(200);
      expect((await send(ctx, "POST", `${base(id)}/navigation`, { place: i }, ID)).status).toBe(200);
      expect((await send(ctx, "POST", `${base(id)}/verify`, { kind: "check" }, ID)).status).toBe(200);
      expect((await send(ctx, "POST", `${base(id)}/topics`, { kind: "list" }, ID)).status).toBe(200);
    }
    expect(await good(ui<Record<string, unknown>>(ctx, "GET", `${base(id)}/navigation`))).toMatchObject({ place: 1 });
    expect(operations(ctx)).toEqual([]);
  });
});

describe("a row a dead host left", () => {
  it("refuses a plain write for good and never runs it", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = { kind: "rename", title: "Another title" };
    leftBy(ctx, "running", ID, actions(id), body);
    const refused = await send(ctx, "POST", actions(id), body, ID);
    expect(refused).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/revdoc stopped while it was doing this.*may or may not have been done.*Look at the review/) } } });
    expect(await send(ctx, "POST", actions(id), body, ID)).toEqual(refused);
    expect((await view(ctx, id)).review.title).toBe("Feature work");
    expect(operations(ctx)).toMatchObject([{ operation: ID, state: "interrupted" }]);
  });

  it("runs an approval whose effect never landed, and answers one whose effect did from the review as it is", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = await approval(ctx, id, ITEM);
    leftBy(ctx, "running", ID, actions(id), body);
    expect(data(await send<ReviewView>(ctx, "POST", actions(id), body, ID)).justApproved?.item).toBe(ITEM);
    expect(itemDecisions(ctx)).toEqual([{ subject: ITEM, approved: 1 }]);

    // The row says the effect is committed, so nothing runs. Here nothing was written, which shows that it did not.
    const other = await approval(ctx, id, OTHER);
    leftBy(ctx, "applied", SECOND, actions(id), other);
    const answered = data(await send<ReviewView>(ctx, "POST", actions(id), other, SECOND));
    expect([answered.justApproved, answered.items.find((row) => row.id === OTHER)?.approval.state]).toEqual([undefined, "none"]);
    const mark = { kind: "read", item: ITEM, value: true };
    leftBy(ctx, "applied", "mark-read", `${base(id)}/workspace`, mark);
    expect(data(await send(ctx, "POST", `${base(id)}/workspace`, mark, "mark-read"))).toEqual({ kind: "read", item: ITEM, value: false });
    expect(itemDecisions(ctx)).toEqual([{ subject: ITEM, approved: 1 }]);
    expect(operations(ctx).map((row) => [row.operation, row.state, row.outcome_json])).toEqual(expect.arrayContaining([[SECOND, "done", '{"ok":true}'], ["mark-read", "done", '{"ok":true}']]));
  });
});

describe("the writes this host is running", () => {
  /** A read by the window's token, and the IDs its answer says are still running. */
  async function running(ctx: Ctx, path: string): Promise<string | null> {
    const res = await fetch(`${ctx.url}${path}`, { headers: { authorization: `Bearer ${ctx.server.uiToken}` } });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    return res.headers.get("x-review-running");
  }

  it("are named on every answer to the window while they run, and no longer once they have ended", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    // Setting the refs asks git about them before it writes, in a reading of its own that no view waits on.
    const body = { kind: "set_refs", base: "main", tip: "feature" };
    expect(await running(ctx, base(id))).toBeNull();

    const held = reader.holdNext();
    const first = send<ReviewView>(ctx, "POST", actions(id), body, ID);
    await held.asked;
    expect(await running(ctx, base(id))).toBe(ID);
    expect(await running(ctx, "/v1/ui/prefs")).toBe(ID);
    // A write names the ones that were running when it came, which its own is not.
    const saved = await fetch(`${ctx.url}/v1/ui/prefs`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", "x-review-operation": SECOND },
      body: JSON.stringify({ inOrder: false }),
    });
    expect([saved.status, saved.headers.get("x-review-running")]).toEqual([200, ID]);
    // A write with no ID is none a page could be waiting on.
    const unnamed = send(ctx, "POST", actions(id), { kind: "rename", title: "Another title" });

    held.letGo();
    expect((await first).status).toBe(200);
    expect((await unnamed).status).toBe(200);
    expect(await running(ctx, base(id))).toBeNull();
    // The agent's token is told nothing of the window's writes.
    const agent = await fetch(`${ctx.url}/v1/agent/reviews/${id}/context`, { headers: { authorization: `Bearer ${ctx.agentToken}` } });
    expect(agent.headers.get("x-review-running")).toBeNull();
  });
});
