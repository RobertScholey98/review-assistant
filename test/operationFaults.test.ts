import { copyFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Delivery } from "../src/core/coordination";
import type { FixPreview } from "../src/core/decisions/fixes";
import { CLOSED_BEFORE_START } from "../src/core/lanes";
import type { Said } from "../src/core/learning/conversation";
import { Learn } from "../src/core/learning/learn";
import { Questions } from "../src/core/learning/questions";
import type { LearnView } from "../src/core/learning/types";
import { ReviewPins } from "../src/core/review/pins";
import { ReviewViews } from "../src/core/review/views";
import { Verification, type Completion } from "../src/core/verification";
import { fail, type ChainN, type CommitResult, type ItemId, type NewReviewResult, type Result, type ReviewId, type ReviewView, type ThreadId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { act, agent, CONSTANTS, gate, good, itemJson, manifest, PR, refresh, RENAME, restarted, rows, seeded, serve, setup, stopServer, TestGit, ui, view, type Ctx } from "./httpHarness";

/**
 * Writes that were made and whose answer went wrong: the view could not be read after the write, the host died between
 * the write and its answer, or the same request came again once the review had moved on. Each is sent as a client
 * sends it, and what it answers and what the database holds are checked.
 */

const ITEM = "app-constants" as ItemId;
const OTHER = "rename-helper" as ItemId;
const ID = "faults:operation-1";
const WORDS = "Change the colour";

type Sent<T> = { status: number; result: Result<T> };
type Body = Record<string, unknown>;

/** A write from the window, with an operation ID in its header when one is given. */
async function send<T = ReviewView>(ctx: Ctx, path: string, body: unknown, operation?: string): Promise<Sent<T>> {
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
const actions = (id: ReviewId) => `${base(id)}/actions`;
const operations = (ctx: Ctx) => rows(ctx, "SELECT operation, kind, state, outcome_json FROM client_operation ORDER BY started_at, operation");
const receipts = (ctx: Ctx) => rows(ctx, "SELECT operation FROM request_operation ORDER BY created_at, operation").map((row) => row.operation);
const count = (ctx: Ctx, sql: string) => Number(rows(ctx, `SELECT count(*) AS n FROM ${sql}`)[0]!.n);
const itemOf = (shown: ReviewView, item: ItemId = ITEM) => shown.items.find((row) => row.id === item)!;

/** The approval of an item as the window sends it, for what the item shows now. */
async function approval(ctx: Ctx, id: ReviewId, item: ItemId = ITEM): Promise<Body> {
  const row = itemOf(await view(ctx, id), item);
  return { kind: "approve", item, expected: row.decisionToken, ...(row.reviewCheck && { confirmed: row.reviewCheck.token }), advance: true };
}

afterEach(() => vi.restoreAllMocks());

/**
 * Makes the view unreadable from the moment `made` finds the write in the database, until `readable` is called. The
 * first reading it fails is the one that would have answered the write. It fails as a review that kept changing under
 * its readers does.
 */
function unreadable(made: () => boolean) {
  const read = ReviewViews.prototype.readView;
  let on = true;
  vi.spyOn(ReviewViews.prototype, "readView").mockImplementation(async function (this: ReviewViews, id) {
    return on && made() ? fail("unavailable", "This review is still changing. Refresh to see the latest version.") : read.call(this, id);
  });
  return { readable: () => void (on = false) };
}

const APPLIED = { status: 503, result: { ok: false, error: { code: "applied", message: expect.stringMatching(/^This was done, but the review couldn't be read afterwards\. Read the review again/) } } };

/** A review whose author's session has ended, so a sync can be sent. */
async function authored(ctx: Ctx): Promise<ReviewId> {
  const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  ctx.bridge.statuses.set(author, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
  return seeded(ctx, author);
}

type Made = {
  readonly kind: string;
  readonly body: (ctx: Ctx, id: ReviewId) => Promise<Body> | Body;
  /** How many times the database holds what the write does. */
  readonly effects: (ctx: Ctx) => number;
  /** Whether a view shows what the write did. */
  readonly shows: (shown: ReviewView) => boolean;
};

const MADE: readonly Made[] = [
  {
    kind: "approve",
    body: (ctx, id) => approval(ctx, id),
    effects: (ctx) => count(ctx, "review_decision WHERE scope = 'item' AND json_extract(record_json, '$.approved') = 1"),
    shows: (shown) => itemOf(shown).approval.state === "approved",
  },
  {
    kind: "rename",
    body: () => ({ kind: "rename", title: "New name" }),
    effects: (ctx) => count(ctx, "review WHERE title = 'New name'"),
    shows: (shown) => shown.review.title === "New name",
  },
  {
    kind: "send_sync",
    body: () => ({ kind: "send_sync" }),
    effects: (ctx) => count(ctx, "round"),
    shows: (shown) => shown.sync.round !== null,
  },
];

describe.each(MADE)("$kind, when the view cannot be read after the write was made", (made) => {
  it("answers that it was done, records it as done, and gives the view to the same ID sent again", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    const body = await made.body(ctx, id);
    const reading = unreadable(() => made.effects(ctx) > 0);

    const first = await send(ctx, actions(id), body, ID);
    expect(first).toMatchObject(APPLIED);
    expect(made.effects(ctx)).toBe(1);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: made.kind, state: "done", outcome_json: '{"ok":true}' }]);

    // While the view still cannot be read, the same ID is answered the same, and nothing runs.
    expect(await send(ctx, actions(id), body, ID)).toEqual(first);
    expect(made.effects(ctx)).toBe(1);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: made.kind, state: "done", outcome_json: '{"ok":true}' }]);

    reading.readable();
    const again = await send(ctx, actions(id), body, ID);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect(made.shows(data(again))).toBe(true);
    expect(made.effects(ctx)).toBe(1);
    expect(operations(ctx)).toHaveLength(1);
    await ctx.server.service.idle();
  });

  it("answers that it was done to a request with no ID too", async () => {
    const ctx = await setup();
    const id = await authored(ctx);
    const body = await made.body(ctx, id);
    const reading = unreadable(() => made.effects(ctx) > 0);
    expect(await send(ctx, actions(id), body)).toMatchObject(APPLIED);
    expect(made.effects(ctx)).toBe(1);
    expect(operations(ctx)).toEqual([]);
    reading.readable();
    expect(made.shows(await view(ctx, id))).toBe(true);
    await ctx.server.service.idle();
  });
});

describe("a check, which writes nothing", () => {
  it("answers the reading's own failure when the view cannot be read", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    unreadable(() => true);
    expect(await send(ctx, actions(id), { kind: "check" })).toMatchObject({ status: 503, result: { ok: false, error: { code: "unavailable" } } });
  });
});

const runs = (ctx: Ctx) => rows(ctx, "SELECT outcome FROM verification_run");

/** A review of a project that has a test command, and the request that runs it as the window sends it. */
async function testable(): Promise<{ ctx: Ctx; id: ReviewId; path: string; body: Body }> {
  const ctx = await setup();
  ctx.repo.write("package.json", JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
  ctx.repo.write("check.cjs", "require('assert').ok(require('fs').existsSync('src/app.ts'));\n");
  ctx.repo.commit("Add a test command");
  const id = await seeded(ctx);
  const path = `${base(id)}/verify`;
  const plan = (await good(ui<Completion>(ctx, "POST", path, { kind: "check" }))).verification!.plans.find((p) => p.purpose === "test")!;
  return { ctx, id, path, body: { kind: "run_tests", plan: plan.id, token: plan.token } };
}

/** Makes the state of the checks throw when it is read, from the moment `made` finds the run, until `readable` is called. */
function checksThrow(made: () => boolean) {
  const read = Verification.prototype.view;
  let on = true;
  vi.spyOn(Verification.prototype, "view").mockImplementation(async function (this: Verification, target) {
    if (on && made()) throw new Error("The checkout could not be read.");
    return read.call(this, target);
  });
  return { readable: () => void (on = false) };
}

const UNREAD = [
  { what: "the review cannot be read", unread: unreadable },
  { what: "the state of the checks cannot be read", unread: checksThrow },
];

describe.each(UNREAD)("a test command that was started, when $what afterwards", ({ unread }) => {
  it("answers that it was done, records it as done, and gives the checks to the same ID sent again without running it again", async () => {
    const { ctx, id, path, body } = await testable();
    const reading = unread(() => runs(ctx).length > 0);

    const first = await send<Completion>(ctx, path, body, ID);
    expect(first).toMatchObject(APPLIED);
    expect(runs(ctx)).toHaveLength(1);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: "run_tests", state: "done", outcome_json: '{"ok":true}' }]);
    expect(ctx.logged.filter((line) => line.includes(`review ${id}: run_tests was done`))).toHaveLength(1);

    // While the checks still cannot be read, the same ID is answered the same, and nothing runs.
    expect(await send<Completion>(ctx, path, body, ID)).toEqual(first);
    expect(runs(ctx)).toHaveLength(1);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: "run_tests", state: "done", outcome_json: '{"ok":true}' }]);

    reading.readable();
    await vi.waitFor(() => expect(runs(ctx)).toEqual([{ outcome: "passed" }]), { timeout: 15_000 });
    const again = await send<Completion>(ctx, path, body, ID);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect(data(again).verification?.tests[0]?.run?.outcome).toBe("passed");
    expect(runs(ctx)).toHaveLength(1);
    expect(operations(ctx)).toHaveLength(1);
  });

  it("answers that it was done to a request with no ID too", async () => {
    const { ctx, path, body } = await testable();
    const reading = unread(() => runs(ctx).length > 0);
    expect(await send<Completion>(ctx, path, body)).toMatchObject(APPLIED);
    expect(runs(ctx)).toHaveLength(1);
    expect(operations(ctx)).toEqual([]);
    reading.readable();
    await vi.waitFor(() => expect(runs(ctx)).toEqual([{ outcome: "passed" }]), { timeout: 15_000 });
  });
});

describe("a test command that could not be started", () => {
  it("is refused and recorded as refused, whether or not the review can be read", async () => {
    const { ctx, path, body } = await testable();
    unreadable(() => true);
    const refused = { status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/changed since it was shown/) } } };
    const first = await send<Completion>(ctx, path, { ...body, token: "wrong" }, ID);
    expect(first).toMatchObject(refused);
    expect(runs(ctx)).toEqual([]);
    const [row] = operations(ctx);
    expect(row).toMatchObject({ operation: ID, kind: "run_tests", state: "done" });
    expect(JSON.parse(String(row!.outcome_json))).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(await send<Completion>(ctx, path, { ...body, token: "wrong" }, ID)).toEqual(first);
    expect(await send<Completion>(ctx, path, { ...body, token: "wrong" })).toMatchObject(refused);
    expect(runs(ctx)).toEqual([]);
  });
});

/** A request on the item that waits to be sent, and the view that shows it. */
async function requested(ctx: Ctx, id: ReviewId): Promise<ReviewView> {
  await good(ui(ctx, "POST", `${base(id)}/chains`, { about: { kind: "item", item: ITEM }, text: WORDS }));
  return view(ctx, id);
}

describe("what only one answer says", () => {
  it("offers the quick undo with the approval's first answer, and never with the same ID sent again", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    const body = await approval(ctx, id);
    const first = data(await send(ctx, actions(id), body, ID));
    expect(first.justApproved?.item).toBe(ITEM);
    // The row keeps nothing of it.
    expect(operations(ctx)).toEqual([{ operation: ID, kind: "approve", state: "done", outcome_json: '{"ok":true}' }]);

    const again = data(await send(ctx, actions(id), body, ID));
    expect(again).toEqual({ ...first, justApproved: undefined });
    expect("justApproved" in again).toBe(false);

    // The next host could not do the undo, and offers none.
    ctx = await restarted(ctx);
    const later = data(await send(ctx, actions(id), body, ID));
    expect("justApproved" in later).toBe(false);
    expect(itemOf(later).approval.state).toBe("approved");
    // The undo the first answer offered is refused there, so nothing a replay could offer would have worked.
    const undo = await send(ctx, actions(id), { kind: "unapprove", ...first.justApproved, restore: true }, "faults:undo-1");
    expect(undo).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/quick undo is no longer available/) } } });
  });

  it("offers no quick undo with an approval's answer once another approval has taken the review's one undo", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const bodies = { first: await approval(ctx, id, ITEM), second: await approval(ctx, id, OTHER) };
    // The first approval is made, and its answer waits where it reads the view.
    const read = ReviewViews.prototype.view;
    const held = gate();
    vi.spyOn(ReviewViews.prototype, "view").mockImplementationOnce(async function (this: ReviewViews, ...args) {
      await held.wait();
      return read.apply(this, args);
    });
    const first = send(ctx, actions(id), bodies.first, ID);
    let second: ReviewView;
    try {
      await held.asked;
      second = data(await send(ctx, actions(id), bodies.second, "faults:operation-2"));
    } finally {
      held.letGo();
    }
    const answer = data(await first);
    expect("justApproved" in answer).toBe(false);
    expect(second.justApproved?.item).toBe(OTHER);
    expect([ITEM, OTHER].map((item) => itemOf(answer, item).approval.state)).toEqual(["approved", "approved"]);

    // The undo that was offered is one the host does, and the first approval stands. Asking whether the first approval's
    // undo was there took nothing away.
    const undone = data(await send(ctx, actions(id), { kind: "unapprove", ...second.justApproved, restore: true }, "faults:undo-2"));
    expect([ITEM, OTHER].map((item) => itemOf(undone, item).approval.state)).toEqual(["approved", "none"]);
  });

  it("offers no quick undo with an approval's answer once a file mark has changed what the undo would put back", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx, { [ITEM]: SHOWN, "rename-helper": RENAME });
    const body = await approval(ctx, id);
    const file = (await view(ctx, id)).files.find((f) => f.path === PATH)!;
    // The approval is made, and its answer waits where it reads the view.
    const read = ReviewViews.prototype.view;
    const held = gate();
    vi.spyOn(ReviewViews.prototype, "view").mockImplementationOnce(async function (this: ReviewViews, ...args) {
      await held.wait();
      return read.apply(this, args);
    });
    const first = send(ctx, actions(id), body, ID);
    try {
      await held.asked;
      // The approval checked the change the item shows. The user checks the file's other change before the answer comes.
      expect(data(await send(ctx, `${base(id)}/workspace`, { kind: "file", path: PATH, fingerprint: file.fingerprint, previous: [0], value: "all" }, "faults:mark-1"))).toMatchObject({ value: "all" });
    } finally {
      held.letGo();
    }
    const answer = data(await first);
    expect(itemOf(answer).approval.state).toBe("approved");
    // The undo would put the file's selection back as it was before the approval, and so take the user's mark with it.
    // The host refuses that, so the answer offers none.
    const undo = await send(ctx, actions(id), { kind: "unapprove", item: ITEM, expected: itemOf(answer).decisionToken, restore: true }, "faults:undo-3");
    expect(undo).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/quick undo is no longer available/) } } });
    expect("justApproved" in answer).toBe(false);
    expect((await view(ctx, id)).files.find((f) => f.path === PATH)!.coverage).toMatchObject({ approved: true });
  });

  it("offers no quick undo with the same ID sent again, though an earlier build's row kept one", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    const body = await approval(ctx, id);
    const first = data(await send(ctx, actions(id), body, ID));
    expect(first.justApproved?.item).toBe(ITEM);
    // What the earlier build kept of an approval's answer.
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("UPDATE client_operation SET outcome_json = ? WHERE operation = ?").run(JSON.stringify({ ok: true, kept: { justApproved: first.justApproved } }), ID);
    } finally {
      db.close();
    }

    // This host could still do the undo, and a replay offers none all the same.
    const again = data(await send(ctx, actions(id), body, ID));
    expect("justApproved" in again).toBe(false);
    expect(itemOf(again).approval.state).toBe("approved");

    // The next host could not do it, and offers none either.
    ctx = await restarted(ctx);
    expect("justApproved" in data(await send(ctx, actions(id), body, ID))).toBe(false);
  });

  it("gives a send's receipt from the review's receipts when the first answer could not be read", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = { kind: "send_round", batchToken: (await requested(ctx, id)).batchToken };
    const reading = unreadable(() => receipts(ctx).length > 0);
    expect(await send(ctx, actions(id), body, ID)).toMatchObject(APPLIED);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: "send_round", state: "done", outcome_json: '{"ok":true}' }]);
    reading.readable();
    const again = data(await send(ctx, actions(id), body, ID));
    expect(again.receipt).toEqual({ operation: ID, entries: [{ chain: 1, seq: 1 }] });
    expect([receipts(ctx), count(ctx, "accepted_send")]).toEqual([[ID], 1]);
    await ctx.server.service.idle();
  });
});

const entries = (ctx: Ctx) => rows(ctx, "SELECT chain_n, seq, kind, text FROM chain_entry ORDER BY chain_n, seq").map((row) => [row.chain_n, row.seq, row.kind, row.text]);
const DONE = '{"ok":true}';

describe("a question whose host stopped before its session started", () => {
  const QUESTION = "Why is this a constant?";
  const asks = (shown: ReviewView) => shown.itemChains.map((chain) => [chain.entries.map((entry) => entry.text), chain.ask?.status]);

  /**
   * Asks a question with an ID, has it answered, and stops the host where its delivery had only begun: the chain's lane
   * has taken the question up and has started no session. The delivery then does nothing more, as in a process that
   * died there. Answers the host that starts next on the same home.
   */
  async function stoppedBeforeTheSession(ctx: Ctx, id: ReviewId, body: Body) {
    const held = gate();
    vi.spyOn(Questions.prototype, "send").mockImplementationOnce(() => held.wait());
    const first = await send<Said>(ctx, `${base(id)}/conversation`, body, ID);
    await held.asked;
    const stopping = stopServer(ctx);
    held.letGo();
    await stopping;
    return { first, next: { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) } };
  }

  it("keeps the question, starts no session for it by itself at the next start, and shows it as not sent", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = { text: QUESTION, access: "read-only", about: { kind: "item", item: ITEM } };
    const { first, next } = await stoppedBeforeTheSession(ctx, id, body);

    // The answer came from the receipt, which is written with the question, before anything is delivered.
    expect(first.status, JSON.stringify(first.result)).toBe(200);
    expect(data(first)).toMatchObject({ chain: 1, route: { kind: "investigate" }, receipt: { operation: ID, entries: [{ chain: 1, seq: 1 }] } });
    expect(operations(next)).toEqual([{ operation: ID, kind: null, state: "done", outcome_json: expect.stringContaining('"ok":true') }]);

    // The next host cannot tell a session that was never asked for from one whose start it never heard of, and it sends
    // nothing twice by itself. So it starts nothing, and says that the question was not sent and where to look.
    await next.server.service.idle();
    expect(ctx.bridge.started).toEqual([]);
    expect(asks(await view(next, id))).toEqual([[[QUESTION], { kind: "unsent", error: CLOSED_BEFORE_START }]]);

    // The request made again with its ID is answered as before and asks nothing more.
    expect(await send<Said>(next, `${base(id)}/conversation`, body, ID)).toEqual(first);
    await next.server.service.idle();
    expect(entries(next)).toEqual([[1, 1, "ask", QUESTION]]);
    expect(ctx.bridge.started).toEqual([]);
  });

  it("sends the question once when the user retries it, however often the Retry is made again with its ID", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { next } = await stoppedBeforeTheSession(ctx, id, { text: QUESTION, access: "read-only", about: { kind: "item", item: ITEM } });
    await next.server.service.idle();
    expect(ctx.bridge.started).toEqual([]);

    const retry = { kind: "retry_ask", chain: 1 };
    expect((await send(next, actions(id), retry, "faults:retry-1")).status).toBe(200);
    await next.server.service.idle();
    expect((await send(next, actions(id), retry, "faults:retry-1")).status).toBe(200);
    await next.server.service.idle();

    expect(ctx.bridge.started).toHaveLength(1);
    expect(ctx.bridge.started[0]!.message.split(QUESTION)).toHaveLength(2);
    expect(ctx.bridge.sent).toEqual([]);
    expect(entries(next)).toEqual([[1, 1, "ask", QUESTION]]);
    expect(asks(await view(next, id))[0]![1]).not.toMatchObject({ kind: "unsent" });
  });
});

/** Fails the next noting of the commit a new request was written against, as a repository that has just gone does. */
function cannotNote() {
  return vi.spyOn(Delivery.prototype, "noteRequests").mockRejectedValueOnce(new Error("The repository could not be read."));
}


describe("a write that was made, when what the host does after it fails", () => {
  it("starts one conversation and answers with it when the commit it was written against cannot be noted", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = { about: { kind: "item", item: ITEM }, text: WORDS };
    const noting = cannotNote();

    const first = await send<{ chain: ChainN }>(ctx, `${base(id)}/chains`, body, ID);
    expect(noting).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ status: 200, result: { ok: true, data: { chain: 1 } } });
    expect(entries(ctx)).toEqual([[1, 1, "request", WORDS]]);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: null, state: "done", outcome_json: '{"ok":true,"kept":{"chain":1}}' }]);
    expect(ctx.logged.filter((line) => line.includes(`review ${id}`) && line.includes("could not be noted"))).toHaveLength(1);

    expect(await send<{ chain: ChainN }>(ctx, `${base(id)}/chains`, body, ID)).toEqual(first);
    expect(entries(ctx)).toEqual([[1, 1, "request", WORDS]]);
    // The next request notes the commit for both, so nothing is left behind.
    data(await send<{ chain: ChainN }>(ctx, `${base(id)}/chains`, { ...body, text: "And the border" }, "faults:operation-2"));
    expect(rows(ctx, "SELECT count(*) AS n FROM coordination_request")).toEqual([{ n: 2 }]);
  });

  it("adds one request to a conversation and answers with the review when the commit cannot be noted", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await requested(ctx, id);
    const body = { kind: "request_chain", chain: 1, text: "And the border" };
    const noting = cannotNote();

    const first = await send(ctx, actions(id), body, ID);
    expect(noting).toHaveBeenCalledTimes(1);
    expect(first.status, JSON.stringify(first.result)).toBe(200);
    expect(data(first).itemChains[0]!.entries.map((entry) => entry.text)).toEqual([WORDS, "And the border"]);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: "request_chain", state: "done", outcome_json: DONE }]);

    expect((await send(ctx, actions(id), body, ID)).status).toBe(200);
    expect(entries(ctx)).toEqual([[1, 1, "request", WORDS], [1, 2, "request", "And the border"]]);
  });

  it("adds one follow-up to a request's part and answers with the review when the commit cannot be noted", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const shown = await requested(ctx, id);
    const part = shown.itemChains[0]!.parts!.find((one) => one.state !== "superseded")!;
    // The body names no operation, so the receipt is kept under the header's.
    const body = { kind: "part", action: "follow_up", key: part.key, expected: part.expected, comparison: shown.requestBasis, text: "A shade lighter." };
    const noting = cannotNote();

    const first = await send(ctx, actions(id), body, ID);
    expect(noting).toHaveBeenCalledTimes(1);
    expect(first.status, JSON.stringify(first.result)).toBe(200);
    expect(operations(ctx)).toEqual([{ operation: ID, kind: "part", state: "done", outcome_json: DONE }]);
    expect(entries(ctx)).toEqual([[1, 1, "request", WORDS], [1, 2, "request", "A shade lighter."]]);

    // The same ID is answered from the row and from the receipt under it, and adds nothing.
    expect((await send(ctx, actions(id), body, ID)).status).toBe(200);
    expect((await send(ctx, actions(id), { ...body, operation: ID })).status).toBe(200);
    expect(entries(ctx)).toHaveLength(2);
    expect(receipts(ctx)).toEqual([ID]);
  });

  it("answers a Learn action as done when the document cannot be read afterwards, records it as done, and asks its question once", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { learn } = data(await send<{ learn: number }>(ctx, `${base(id)}/learn`, { about: { kind: "item", item: ITEM } }));
    const path = `${base(id)}/learn/${learn}`;
    const asked = async () => (await good(ui<LearnView>(ctx, "GET", path))).questions.map((question) => question.text);
    const body = { kind: "ask", text: "What is a constant?" };
    const reading = vi.spyOn(Learn.prototype, "view").mockImplementationOnce(() => {
      throw new Error("The document could not be read.");
    });

    const first = await send<LearnView>(ctx, path, body, ID);
    expect(reading).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ status: 503, result: { ok: false, error: { code: "applied", message: expect.stringMatching(/^This was done, but what it changed couldn't be read afterwards\./) } } });
    expect(await asked()).toEqual([body.text]);
    expect(operations(ctx).filter((row) => row.operation === ID)).toEqual([{ operation: ID, kind: "ask", state: "done", outcome_json: DONE }]);
    expect(ctx.logged.filter((line) => line.includes(`review ${id}: a Learn ask was done`))).toHaveLength(1);

    // The same ID reads the document again and asks nothing.
    const again = await send<LearnView>(ctx, path, body, ID);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect(data(again).questions.map((question) => question.text)).toEqual([body.text]);
    expect(await asked()).toEqual([body.text]);
    // A request with no ID is told the same.
    reading.mockImplementationOnce(() => {
      throw new Error("The document could not be read.");
    });
    expect((await send<LearnView>(ctx, path, { kind: "ask", text: "And a binding?" })).result).toMatchObject({ ok: false, error: { code: "applied" } });
    expect(await asked()).toEqual([body.text, "And a binding?"]);
    await ctx.server.service.idle();
  });
});

const SETTLED = { status: 409, result: { ok: false, error: { code: "invalid_action", message: expect.stringMatching(/settled/i) } } };
const settle = (ctx: Ctx, id: ReviewId) => act(ctx, id, { kind: "settle", settled: true });
const parts = (ctx: Ctx) => rows(ctx, "SELECT state, version FROM request_part ORDER BY key");
const withdrawals = (ctx: Ctx) => count(ctx, "part_event WHERE action = 'withdraw'");

/** The withdrawal of the one part of a request that waits to be sent. */
async function withdrawal(ctx: Ctx, id: ReviewId, operation?: string): Promise<Body> {
  const shown = await requested(ctx, id);
  const part = shown.itemChains[0]!.parts![0]!;
  return { kind: "part", action: "withdraw", key: part.key, comparison: shown.requestBasis, expected: part.expected, ...(operation !== undefined && { operation }) };
}

/** A decision to inspect a whole file directly, once every change in the file is marked as read. */
async function treatment(ctx: Ctx, id: ReviewId, operation: string): Promise<Body> {
  const file = (await view(ctx, id)).files.find((f) => f.path === "src/app.ts")!;
  await good(ui(ctx, "POST", `${base(id)}/workspace`, { kind: "file", path: file.path, fingerprint: file.fingerprint, previous: [], value: "all" }));
  const marked = (await view(ctx, id)).files.find((f) => f.path === file.path)!;
  return { kind: "treatment", decision: "direct", reason: "I inspected all the code.", path: file.path, expected: marked.gap!.expected, operation };
}

/** A send of the one request that waits, with the round it starts run to its end, so the review can be settled. */
async function sentAndFinished(ctx: Ctx, id: ReviewId, operation: string): Promise<{ body: Body; receipt: ReviewView["receipt"] }> {
  const body = { kind: "send_round", batchToken: (await requested(ctx, id)).batchToken, operation };
  const receipt = data(await send(ctx, actions(id), body)).receipt;
  const service = ctx.server.service;
  await service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, '{"groups":[["1.1"]],"conflicts":[]}');
  await service.pollAsks();
  await service.idle();
  const writer = ctx.bridge.started.at(-1)!.thread;
  await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread: writer, chain: 1, text: "No change needed.", outcome: "unchanged" }));
  ctx.bridge.finish(writer);
  for (let n = 0; n < 4; n += 1) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
  return { body, receipt };
}

describe("a write with a receipt, sent again after the review moved on", () => {
  it("answers a withdrawal as made when the code changes while the retry is read", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await seeded(ctx);
    const body = await withdrawal(ctx, id, "faults:withdraw-1");
    expect((await send(ctx, actions(id), body)).status).toBe(200);
    const made = [parts(ctx), withdrawals(ctx), receipts(ctx)];
    expect(made).toEqual([[{ state: "withdrawn", version: 2 }], 1, ["faults:withdraw-1"]]);

    // A commit lands between the two readings of git that a part's action makes before it writes.
    const read = reader.state.bind(reader);
    let readings = 0;
    reader.state = async (...args) => {
      readings += 1;
      if (readings === 2) {
        ctx.repo.write("src/app.ts", "export const a = 999;\n");
        ctx.repo.commit("A change under the retry");
      }
      return read(...args);
    };
    const again = await send(ctx, actions(id), body);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect([parts(ctx), withdrawals(ctx), receipts(ctx)]).toEqual(made);
  });

  it("answers a file's decision as made on a review that was settled since", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const body = await treatment(ctx, id, "faults:treatment-1");
    expect((await send(ctx, actions(id), body)).status).toBe(200);
    const decided = count(ctx, "review_private WHERE namespace = 'direct'");
    expect(decided).toBe(1);
    await settle(ctx, id);

    const again = await send(ctx, actions(id), body);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect(data(again).review.settledAt).not.toBeNull();
    expect([count(ctx, "review_private WHERE namespace = 'direct'"), receipts(ctx)]).toEqual([decided, ["faults:treatment-1"]]);

    // The same ID for another decision is refused as that, and a new ID as any write to a settled review is.
    const other = await send(ctx, actions(id), { ...body, reason: "Another reason." });
    expect(other).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: "That operation belongs to a different decision." } } });
    expect(await send(ctx, actions(id), { ...body, operation: "faults:treatment-2" })).toMatchObject(SETTLED);
    expect(receipts(ctx)).toEqual(["faults:treatment-1"]);
  });

  it("answers a send as made, with its receipt, on a review that was settled since", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { body, receipt } = await sentAndFinished(ctx, id, "faults:send-1");
    expect(receipt).toEqual({ operation: "faults:send-1", entries: [{ chain: 1, seq: 1 }] });
    await settle(ctx, id);

    const again = await send(ctx, actions(id), body);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect(data(again).receipt).toEqual(receipt);
    expect([receipts(ctx), count(ctx, "accepted_send"), count(ctx, "round")]).toEqual([["faults:send-1"], 1, 1]);

    const other = await send(ctx, actions(id), { ...body, plan: "Do the corners first." });
    expect(other).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: "This submission ID was already used for a different action." } } });
    expect(await send(ctx, actions(id), { ...body, operation: "faults:send-2" })).toMatchObject(SETTLED);
    expect([receipts(ctx), count(ctx, "accepted_send")]).toEqual([["faults:send-1"], 1]);
  });

  it("answers a withdrawal as made when its row was left running and the next host settled the review", async () => {
    let ctx = await setup();
    const id = await seeded(ctx);
    // The body names no operation, so the receipt is kept under the header's.
    const body = await withdrawal(ctx, id);
    expect((await send(ctx, actions(id), body, ID)).status).toBe(200);
    const made = [parts(ctx), withdrawals(ctx), receipts(ctx)];
    expect(made).toEqual([[{ state: "withdrawn", version: 2 }], 1, [ID]]);

    // What a host leaves that dies after the withdrawal and its receipt were committed and before the row was marked.
    await stopServer(ctx);
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.exec("UPDATE client_operation SET state = 'running', ended_at = NULL, outcome_json = NULL");
    } finally {
      db.close();
    }
    ctx = { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
    await settle(ctx, id);

    const again = await send(ctx, actions(id), body, ID);
    expect(again.status, JSON.stringify(again.result)).toBe(200);
    expect([parts(ctx), withdrawals(ctx), receipts(ctx)]).toEqual(made);
    expect(operations(ctx).find((row) => row.operation === ID)).toMatchObject({ kind: "part", state: "done", outcome_json: '{"ok":true}' });

    // Under the body's own operation, another action with that ID is refused as that, and a new ID as settled.
    const named = { ...body, operation: ID };
    expect(await send(ctx, actions(id), { ...named, reason: "No longer wanted." })).toMatchObject({ status: 409, result: { ok: false, error: { code: "invalid_action", message: "That operation already belongs to another action." } } });
    expect(await send(ctx, actions(id), { ...named, operation: "faults:withdraw-2" })).toMatchObject(SETTLED);
    expect([parts(ctx), withdrawals(ctx), receipts(ctx)]).toEqual(made);
  });
});

const PATH = "src/app.ts";
/** The item with the line it is about, so approving it marks that line's change in `PATH`. */
const SHOWN = { ...CONSTANTS, noEvidence: null, excerpts: [{ file: PATH, caption: "b moves.", before: "export const b = 2;", after: "export const b = 20;" }] };

async function reviewed(ctx: Ctx, items: Record<string, Record<string, unknown>>): Promise<ReviewId> {
  const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
  const id = made.review.id;
  const files = Object.fromEntries(Object.entries(items).map(([name, item]) => [`items/${name}/item.json`, itemJson(item)]));
  await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, Object.keys(items), { pr: PR }), ...files } }));
  return id;
}

/**
 * Sends a write whose handler holds the review's pins after it has committed, and answers the host that a kill at that
 * point leaves: one that serves the database as it was when the pins were about to be held. The first host is let
 * finish and is stopped, and its database is put back to a copy taken there.
 */
async function killedHoldingPins(ctx: Ctx, path: string, body: Body, operation: string): Promise<Ctx> {
  const file = dbFile(ctx.home);
  const snapshot = `${file}.at-pins`;
  let taken = 0;
  const spy = vi.spyOn(ReviewPins.prototype, "hold").mockImplementationOnce(async () => {
    const db = new DatabaseSync(file);
    try {
      db.prepare("VACUUM INTO ?").run(snapshot);
      taken += 1;
    } finally {
      db.close();
    }
  });
  try {
    const first = await send<unknown>(ctx, path, body, operation);
    expect(first.status, JSON.stringify(first.result)).toBe(200);
  } finally {
    spy.mockRestore();
  }
  expect(taken).toBe(1);
  await stopServer(ctx);
  for (const suffix of ["-wal", "-shm"]) rmSync(file + suffix, { force: true });
  copyFileSync(snapshot, file);
  return { ...ctx, ...(await serve(ctx.home, ctx.bridge, ctx.logged)) };
}

const decided = (ctx: Ctx, operation: string) =>
  rows(ctx, `SELECT scope, subject, json_extract(record_json, '$.approved') AS approved FROM review_decision WHERE client = 'desktop' AND operation = '${operation}' ORDER BY seq`);

/** An approved item with a fix its writer made in one commit, and the action that accepts the fix as its preview shows it. */
async function fixed(ctx: Ctx): Promise<{ id: ReviewId; chain: ChainN; body: Body }> {
  const id = await reviewed(ctx, { [ITEM]: SHOWN, "rename-helper": RENAME });
  const service = ctx.server.service;
  await act(ctx, id, { kind: "approve", item: ITEM });
  const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", `${base(id)}/chains`, { about: { kind: "item", item: ITEM }, text: "Make borders lighter" }));
  await act(ctx, id, { kind: "send_round", operation: "faults:fix-send", batchToken: (await view(ctx, id)).batchToken });
  await service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, '{"groups":[["1.1"]],"conflicts":[]}');
  await service.pollAsks();
  await service.idle();
  const writer = ctx.bridge.started.at(-1)!.thread;
  ctx.repo.write("src/added.ts", 'export const borderColor = "#ccc";\n');
  ctx.repo.commit(`Lighten borders\n\nReview-Comment: ${id}/${chain}`);
  await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread: writer, chain, text: "Lightened borders.", outcome: "changed" }));
  ctx.bridge.finish(writer);
  for (let n = 0; n < 4; n += 1) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
  await refresh(ctx, id);
  const preview = await good(ui<FixPreview>(ctx, "POST", `${base(id)}/fix-preview`, { chain }));
  expect(preview.restore.kind).toBe("restore");
  return { id, chain, body: { kind: "approve_chain", chain, fix: preview.token } };
}

describe("a decision whose host died after it was stored and before it answered", () => {
  it("answers an accepted fix from what was stored with it, and stores nothing twice", async () => {
    let ctx = await setup();
    const { id, chain, body } = await fixed(ctx);
    ctx = await killedHoldingPins(ctx, actions(id), body, ID);
    // The fix put the approval back: the item's decision and one for each of its files, under this operation.
    const stored = decided(ctx, ID);
    expect(stored.filter((row) => row.scope === "item")).toEqual([{ scope: "item", subject: ITEM, approved: 1 }]);
    expect(stored.length).toBeGreaterThan(1);

    const again = await send(ctx, actions(id), body, ID);
    expect(again.result, JSON.stringify(again.result)).toMatchObject({ ok: true });
    expect(again.status).toBe(200);
    expect(data(again).fixAccepted).toEqual({ chain, item: ITEM, restored: true });
    expect(itemOf(data(again)).approval.state).toBe("approved");
    expect(decided(ctx, ID)).toEqual(stored);
    expect(operations(ctx).find((row) => row.operation === ID)).toMatchObject({ kind: "approve_chain", state: "done" });
    expect((await send(ctx, actions(id), body, ID)).status).toBe(200);
    expect(decided(ctx, ID)).toEqual(stored);
  });

  it("answers a reassessment as made, and reopens its consumer once", async () => {
    let ctx = await setup();
    const consumers = ["one", "two"];
    for (const name of consumers) ctx.repo.write(`pages/${name}.tsx`, 'import { b } from "../src/app.js";\nexport const value = b * 2;\n');
    ctx.repo.commit("Two consumers");
    const id = await reviewed(ctx, Object.fromEntries(consumers.map((name) => [name, { title: name, files: [`pages/${name}.tsx`] }])));
    for (const name of consumers) await act(ctx, id, { kind: "approve", item: name as ItemId });
    ctx.repo.write(PATH, "export const a = 1;\nexport const b = 47;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 47 now");
    const impact = (await refresh(ctx, id)).impacts![0]!;
    expect(impact.groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(consumers);
    const path = `${base(id)}/impacts`;
    const body = { token: impact.token, reopen: ["two"] };

    ctx = await killedHoldingPins(ctx, path, body, ID);
    const stored = decided(ctx, ID);
    expect(stored).toEqual([{ scope: "item", subject: "two", approved: 0 }]);

    const again = await send<null>(ctx, path, body, ID);
    expect(again, JSON.stringify(again.result)).toEqual({ status: 200, result: { ok: true, data: null } });
    expect(decided(ctx, ID)).toEqual(stored);
    expect(operations(ctx).find((row) => row.operation === ID)).toMatchObject({ kind: null, state: "done" });
    expect(await send<null>(ctx, path, body, ID)).toEqual(again);
    expect(decided(ctx, ID)).toEqual(stored);
    expect((await view(ctx, id)).items.map((row) => [row.id, row.approval.state])).toEqual([["one", "approved"], ["two", "none"]]);
  });
});

describe("an accepted fix, asked for again with the same ID", () => {
  it("says the approval it put back still stands, and says so no longer once the item was reopened", async () => {
    const ctx = await setup();
    const { id, chain, body } = await fixed(ctx);
    const first = data(await send(ctx, actions(id), body, ID));
    expect(first.fixAccepted).toEqual({ chain, item: ITEM, restored: true });
    expect(data(await send(ctx, actions(id), body, ID)).fixAccepted).toEqual(first.fixAccepted);
    expect(JSON.parse(String(operations(ctx).find((row) => row.operation === ID)!.outcome_json))).toEqual({ ok: true, kept: { fixAccepted: first.fixAccepted } });

    await act(ctx, id, { kind: "unapprove", item: ITEM });
    const later = data(await send(ctx, actions(id), body, ID));
    expect(itemOf(later).approval.state).toBe("none");
    expect(later.fixAccepted).toEqual({ chain, item: ITEM, restored: false, reason: "The approval was put back when this fix was accepted, and it has been taken back since." });
  });

  it("says so no longer once the item was reopened, rewritten and approved by hand, since that approval is not the fix's", async () => {
    const ctx = await setup();
    const { id, chain, body } = await fixed(ctx);
    const first = data(await send(ctx, actions(id), body, ID));
    expect(first.fixAccepted).toEqual({ chain, item: ITEM, restored: true });

    await act(ctx, id, { kind: "unapprove", item: ITEM });
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread: null,
      files: { "review.json": manifest(id, undefined, [ITEM, "rename-helper"], { pr: PR }), [`items/${ITEM}/item.json`]: itemJson({ ...SHOWN, summary: "The constants grow, and b is twenty." }) },
    }));
    await act(ctx, id, { kind: "approve", item: ITEM });
    const stored = decided(ctx, ID);

    // The item stands approved, for other words and by another click. The fix's answer must not take that for its own.
    const later = data(await send(ctx, actions(id), body, ID));
    expect([itemOf(later).approval.state, itemOf(later).sourceRevision]).toEqual(["approved", 2]);
    expect(later.fixAccepted).toEqual({ chain, item: ITEM, restored: false, reason: "The approval was put back when this fix was accepted. The item was decided again since, and the approval it has now is not that one." });
    // Nothing was decided by asking again.
    expect(decided(ctx, ID)).toEqual(stored);
  });

  it("still says so when an undo has put the fix's own approval back", async () => {
    const ctx = await setup();
    const { id, chain, body } = await fixed(ctx);
    expect(data(await send(ctx, actions(id), body, ID)).fixAccepted).toEqual({ chain, item: ITEM, restored: true });
    // The item is approved again by hand and that approval is undone at once, which puts back the decision the fix stored.
    const again = data(await send(ctx, actions(id), await approval(ctx, id), "faults:approve-again"));
    const undone = data(await send(ctx, actions(id), { kind: "unapprove", ...again.justApproved, restore: true }, "faults:undo-4"));
    expect(itemOf(undone).approval.state).toBe("approved");
    expect(data(await send(ctx, actions(id), body, ID)).fixAccepted).toEqual({ chain, item: ITEM, restored: true });
  });
});
