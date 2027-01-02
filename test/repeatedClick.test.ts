import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTLED_REFUSAL } from "../src/core/conversation";
import type { TopicPage, TopicQuery } from "../src/core/requests/topics";
import { ReviewViews } from "../src/core/review/views";
import type { ClientId } from "../src/core/sync/client";
import { PREPARE_CLOSE, type ChainAnchor, type ChainN, type CommitResult, type ItemId, type NewReviewResult, type Result, type ReviewId, type ReviewView, type Stale, type ThreadId, type UserAction, type WorkspaceMark } from "../src/core/types";
import type { Completion } from "../src/core/verification";
import type { VerificationAction } from "../src/core/verification/types";
import { tempDir } from "./helpers";
import { act, agent, CONSTANTS, gate, good, itemJson, manifest, PR, refresh, RENAME, restarted, rows, seeded, setup, ui, view, type Ctx } from "./httpHarness";

/**
 * What the host answers a click the user makes again, and what it stores. Each time the host makes the first write and
 * its answer is lost on the way back, so nothing on the page says whether it was made, and the user clicks the same
 * thing again.
 *
 * The page gives every click a new operation ID, so the host takes the second click as a new write. What keeps it from
 * counting twice is in its body: what the user had on screen when they clicked. The first group of cases runs a second
 * time with the IDs taken off the requests, and each case ends the same both ways.
 *
 * A click is made from what the page shows. So each click here is built from a review or from checks that the page
 * has read, and a second click is built from the same ones unless the test has the page read again in between.
 *
 * An approval, a reopening and a file mark are answered as made when the newest decision is the one the first click
 * made. The second group holds what that rule must not take in: another client's request, a token that differs for
 * another reason, and an undo that is no longer live.
 */

const ITEM = "app-constants" as ItemId;
const WORDS = "Change the colour";
const HEADER = "x-review-operation";
const send = fetch;

/**
 * The page's modules, and what these tests use of them. This file is checked without the DOM's types, which the page's
 * modules need, so they are named here in a way the check does not follow.
 */
const PAGE = {
  api: "../src/renderer/api",
  closing: "../src/renderer/closing",
  chainPage: "../src/renderer/chainPage",
  marks: "../src/renderer/workspace/marks",
  delivery: "../src/renderer/feedback/commentDelivery",
  conversation: "../src/renderer/feedback/conversation",
};
type Api = {
  act(id: ReviewId, action: UserAction): Promise<Result<ReviewView>>;
  view(id: ReviewId): Promise<Result<ReviewView>>;
  workspace(id: ReviewId): Promise<Result<WorkspaceMark[]>>;
  mark(id: ReviewId, mark: WorkspaceMark): Promise<Result<WorkspaceMark>>;
  converse(id: ReviewId, words: Record<string, unknown>): Promise<Result<{ readonly chain: ChainN }>>;
  verify(id: ReviewId, action?: VerificationAction): Promise<Result<Completion>>;
  topics(id: ReviewId, input: TopicQuery): Promise<Result<TopicPage>>;
};
type Page = {
  readonly api: { createApi(token: () => string): Api };
  readonly closing: { noAnswer(result: Result<unknown>): boolean };
  readonly chainPage: {
    syncRow(shown: { settled: boolean; items: number; sync: ReviewView["sync"]; tip: string; tipCheckout: string | null }): { readonly label: string; readonly off: string | null } | null;
    choreAction(kind: "sync" | "tighten", shown: Pick<ReviewView, "lastRound">): Extract<UserAction, { kind: "send_sync" | "send_tighten" }>;
  };
  readonly marks: {
    readonly ReviewMarks: new (api: Pick<Api, "workspace" | "mark">, id: ReviewId, notify: (notice: unknown) => void) => {
      open(): () => void;
      state(): { readonly ready: boolean };
      save(mark: WorkspaceMark): Promise<boolean>;
    };
  };
  readonly delivery: { deliveryFor(review: ReviewId): { attempt(key: string, intent: { action: string }): { readonly operation: string } } };
  readonly conversation: {
    converse(
      host: { review: ReviewView; api: Pick<Api, "converse" | "view">; tell: () => Promise<null>; refresh: () => void; showNotice: () => void },
      target: ChainAnchor,
      text: string,
      intent: { access: "change"; now: boolean; operation: string },
    ): Promise<{ readonly refused: { readonly why: string } } | { readonly chain: ChainN }>;
  };
};

/**
 * The desktop page over a real host. `lose` has the answer to the page's next request lost on the way back: once the
 * host has given it, or, with `early`, while the host is still at work on it. `ids` holds the operation ID the page
 * gave each write that got one, in the order it sent them, and `answers` what the host answered each request that was
 * no GET. `close` asks the page what the app asks before it quits. With `bare` the IDs are taken off on the way out.
 */
async function pageOver(ctx: Ctx, bare = false) {
  // The page keeps what a close asks about for as long as it lives, so each test has a page of its own.
  vi.resetModules();
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  const ids: string[] = [];
  const answers: Promise<Result<unknown>>[] = [];
  let losing: "none" | "answered" | "early" = "none";
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const { [HEADER]: operation, ...headers } = init.headers as Record<string, string>;
    if (operation !== undefined) ids.push(operation);
    const sent = send(path.startsWith("/") ? ctx.url + path : path, bare ? { ...init, headers } : init);
    if (init.method === "GET") return sent;
    const answer = sent.then((res) => res.clone().json() as Promise<Result<unknown>>);
    // A test that fails before it reads an answer closes the host under it.
    answer.catch(() => {});
    answers.push(answer);
    if (losing === "none") return sent;
    const early = losing === "early";
    losing = "none";
    if (!early) await answer;
    throw new TypeError("The connection dropped.");
  });
  const load = async <K extends keyof Page>(name: K) => (await import(PAGE[name])) as Page[K];
  const { createApi } = await load("api");
  const { noAnswer } = await load("closing");
  const { syncRow, choreAction } = await load("chainPage");
  const api = createApi(() => ctx.server.uiToken);
  const close = async (): Promise<boolean> => {
    // Whatever just ended has been counted once the page has had a turn.
    await new Promise((turn) => setTimeout(turn, 0));
    const waits: Promise<boolean>[] = [];
    window.dispatchEvent(new CustomEvent(PREPARE_CLOSE, { detail: waits }));
    return (await Promise.all(waits)).every((safe) => safe);
  };
  /** The Sync row as the sidebar draws it from a view. */
  const sync = (shown: ReviewView) =>
    syncRow({ settled: shown.review.settledAt !== null, items: shown.items.length, sync: shown.sync, tip: shown.review.tip, tipCheckout: shown.tipCheckout });
  /** The review's marks as the page holds them, once read. A mark is saved through them, which is where a close counts it. */
  const marks = async (id: ReviewId) => {
    const { ReviewMarks } = await load("marks");
    const held = new ReviewMarks(api, id, () => {});
    held.open();
    await vi.waitFor(() => expect(held.state().ready).toBe(true));
    return held;
  };
  /** What the host kept of each write the page gave an ID, in the order the page sent them. Without IDs it keeps nothing. */
  const kept = () => {
    const all = rows(ctx, "SELECT operation, kind, state, json_extract(outcome_json, '$.ok') AS ok FROM client_operation");
    expect(new Set(ids).size).toBe(ids.length);
    expect(all).toHaveLength(bare ? 0 : ids.length);
    const said = (row: Record<string, unknown>) => (row.state !== "done" ? row.state : row.ok === 1 ? "made" : "refused");
    return bare ? null : ids.map((id) => all.filter((row) => row.operation === id).map((row) => `${row.kind} ${said(row)}`).join());
  };
  /** A click on Sync or Tighten, as the button sends it from the review it was drawn from. */
  const chore = (id: ReviewId, kind: "sync" | "tighten", shown: ReviewView) => api.act(id, choreAction(kind, shown));
  return {
    api, ids, answers, close, sync, chore, marks, kept, load, noAnswer,
    lose: (early = false) => void (losing = early ? "early" : "answered"),
    /** The host's answer to the request the page sent last. */
    last: () => answers.at(-1)!,
  };
}

/** A review whose author has finished writing it, with a commit since, so that the page offers Sync. Tighten is offered too, since nothing says what order to read the items in. */
async function behind(ctx: Ctx) {
  const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  ctx.bridge.statuses.set(author, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
  const id = await seeded(ctx, author);
  ctx.repo.write("src/app.ts", "export const a = 100;\n");
  ctx.repo.commit("First edit");
  /** The author ends the round it was sent, and has changed nothing. */
  const over = async () => {
    await ctx.server.service.idle();
    ctx.bridge.finish(author);
    for (let n = 0; n < 3; n += 1) await ctx.server.service.pollRounds();
    await ctx.server.service.idle();
  };
  const commit = () => {
    ctx.repo.write("src/app.ts", "export const a = 999;\n");
    ctx.repo.commit("More changes");
  };
  return { id, over, commit };
}

/**
 * A review of a project whose test command passes the first time it runs and fails every time after. A run goes on
 * until `letEnd` is called. `started` says how many times the command began.
 */
async function testable(ctx: Ctx) {
  const folder = tempDir("repeated-click-");
  const [ran, go] = [join(folder, "ran"), join(folder, "go")];
  ctx.repo.write("package.json", JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
  ctx.repo.write("check.cjs", [
    `const fs = require("node:fs");`,
    `fs.appendFileSync(${JSON.stringify(ran)}, "ran\\n");`,
    `const first = fs.readFileSync(${JSON.stringify(ran)}, "utf8") === "ran\\n";`,
    `const wait = () => (fs.existsSync(${JSON.stringify(go)}) ? process.exit(first ? 0 : 1) : setTimeout(wait, 20));`,
    `wait();`,
  ].join("\n"));
  ctx.repo.commit("Add a test command");
  const id = await seeded(ctx);
  const plan = (await good(ui<Completion>(ctx, "POST", `/v1/ui/reviews/${id}/verify`, { kind: "check" }))).verification!.plans.find((one) => one.purpose === "test")!;
  if (plan.token === null) throw new Error("The test command can't be run as the checkout stands.");
  const runs = () => rows(ctx, "SELECT outcome FROM verification_run ORDER BY seq").map((row) => row.outcome);
  const token = plan.token;
  return {
    id,
    plan: plan.id,
    token,
    /** Run or Rerun, as the button sends it from the checks the dialog shows: the command, and its last run there. */
    run: (shown: Completion) => ({ kind: "run_tests", plan: plan.id, token, previous: shown.verification!.tests.find((test) => test.plan === plan.id)!.last }) as const,
    /** The checks as the dialog reads them when it opens. */
    checks: () => good(ui<Completion>(ctx, "POST", `/v1/ui/reviews/${id}/verify`, { kind: "check" })),
    runs,
    started: () => (existsSync(ran) ? readFileSync(ran, "utf8").split("\n").length - 1 : 0),
    letEnd: () => writeFileSync(go, ""),
    ended: (outcomes: readonly string[]) => vi.waitFor(() => expect(runs()).toEqual(outcomes), { timeout: 15_000, interval: 50 }),
  };
}

const rounds = (ctx: Ctx) => rows(ctx, "SELECT n, kind, over_at IS NOT NULL AS over FROM round ORDER BY n");
const decisions = (ctx: Ctx) => rows(ctx, "SELECT scope, subject FROM review_decision ORDER BY seq");
const itemOf = (shown: ReviewView) => shown.items.find((one) => one.id === ITEM)!;
/** Sync and Tighten, by the action that sends each and the kind of round it starts. */
const CHORES = [["Sync", "send_sync", "sync"], ["Tighten", "send_tighten", "tighten"]] as const;
/** Every session the runtime was asked to start and every message it was given. A round sent twice would show here. */
const dispatched = (ctx: Ctx) => [ctx.bridge.started.length, ctx.bridge.sent.length];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  { how: "with a new ID for each click", bare: false },
  { how: "with no ID at all, as the desktop was before there were IDs", bare: true },
])("a click made again after its answer was lost, $how", ({ bare }) => {
  it("answers an approval as made, since the newest decision is the one its first click made, and keeps the one approval", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const row = itemOf(await view(ctx, id));
    // What the page held when the user approved, and still holds when they approve again.
    const approval = { kind: "approve", item: ITEM, expected: row.decisionToken, ...(row.reviewCheck && { confirmed: row.reviewCheck.token }), advance: true } as const;
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, approval))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    // Its token is from before the first click's approval. That approval is the newest decision, and this client made it
    // with this token, so the host answers the click it already made.
    const again = await page.api.act(id, approval);
    if (!again.ok) throw new Error(again.error.message);
    expect(itemOf(again.data).approval.state).toBe("approved");
    expect(decisions(ctx)).toEqual([{ scope: "item", subject: ITEM }]);
    expect(page.kept()).toEqual(bare ? null : ["approve made", "approve made"]);
    // The same request succeeded, so the first approval has its answer and a close asks no more.
    expect(await page.close()).toBe(true);
  });

  it("answers a reopening as made, since the newest decision is the one its first click made, and keeps the one reopening", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await act(ctx, id, { kind: "approve", item: ITEM });
    // What the page held when the user reopened the item, and still holds when they reopen it again.
    const reopening = { kind: "unapprove", item: ITEM, expected: itemOf(await view(ctx, id)).decisionToken } as const;
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, reopening))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    const again = await page.api.act(id, reopening);
    if (!again.ok) throw new Error(again.error.message);
    expect(itemOf(again.data).approval.state).toBe("none");
    // The approval, and the one reopening.
    expect(decisions(ctx)).toEqual([{ scope: "item", subject: ITEM }, { scope: "item", subject: ITEM }]);
    expect(page.kept()).toEqual(bare ? null : ["unapprove made", "unapprove made"]);
    expect(await page.close()).toBe(true);
  });

  it("answers a file's mark as made, since the newest decision is the one its first click made, and keeps the one decision", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const file = (await view(ctx, id)).files.find((one) => one.path === "src/app.ts")!;
    const mark = { kind: "file", path: file.path, fingerprint: file.fingerprint!, previous: [], value: "all" } as const;
    const page = await pageOver(ctx, bare);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(mark)).toBe(false);
    expect(await page.last()).toMatchObject({ ok: true, data: { value: "all" } });
    expect(await page.close()).toBe(false);

    expect(await marks.save(mark)).toBe(true);
    expect(await page.last()).toEqual({ ok: true, data: { kind: "file", path: file.path, fingerprint: file.fingerprint, value: "all" } });
    expect(decisions(ctx)).toEqual([{ scope: "file", subject: file.path }]);
    expect(await good(ui<WorkspaceMark[]>(ctx, "GET", `/v1/ui/reviews/${id}/workspace`))).toMatchObject([{ kind: "file", path: file.path, value: "all" }]);
    expect(page.kept()).toEqual(bare ? null : ["file made", "file made"]);
    expect(await page.close()).toBe(true);
  });

  it("answers a note as saved, and keeps the one note", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const words = "Check the names.";
    const note = { kind: "note", item: ITEM, value: words, notes: [{ about: { kind: "item", item: ITEM }, text: words }], previous: "", previousNotes: [] } as const;
    const page = await pageOver(ctx, bare);
    const marks = await page.marks(id);

    page.lose();
    expect(await marks.save(note)).toBe(false);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    // What the note said it saw is no longer what is stored. The host finds the note standing as asked.
    expect(await marks.save(note)).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true, data: { kind: "note", value: words } });
    expect(await good(ui<WorkspaceMark[]>(ctx, "GET", `/v1/ui/reviews/${id}/workspace`))).toMatchObject([{ kind: "note", item: ITEM, value: words }]);
    expect(page.kept()).toEqual(bare ? null : ["note made", "note made"]);
    expect(await page.close()).toBe(true);
  });

  it("answers a comment with the comment it made, by the ID kept with its draft", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const page = await pageOver(ctx, bare);
    const { deliveryFor } = await page.load("delivery");
    const { converse } = await page.load("conversation");
    const host = { review: await view(ctx, id), api: page.api, tell: async () => null, refresh: () => {}, showNotice: () => {} };
    // The box asks for its draft's attempt at each click, as `WordsBox` does, and gets the same ID while the words stand.
    const say = () => converse(host, { kind: "item", item: ITEM }, WORDS, { access: "change", now: false, ...deliveryFor(id).attempt("box", { action: "change/save" }) });

    page.lose();
    expect(await say()).toMatchObject({ refused: { why: expect.stringMatching(/didn't answer/) } });
    expect(await page.last()).toMatchObject({ ok: true, data: { chain: 1 } });
    expect(await page.close()).toBe(false);

    expect(await say()).toEqual({ chain: 1 });
    expect(rows(ctx, "SELECT chain_n, seq, kind, text FROM chain_entry")).toEqual([{ chain_n: 1, seq: 1, kind: "request", text: WORDS }]);
    expect(rows(ctx, "SELECT operation FROM request_operation")).toEqual([{ operation: deliveryFor(id).attempt("box", { action: "change/save" }).operation }]);
    // Its body named the ID, so the page gave it none.
    expect(page.ids).toEqual([]);
    expect(page.kept()).toEqual(bare ? null : []);
    expect(await page.close()).toBe(true);
  });

  it("answers a batch with the receipt of the send it made, by the ID in its body", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: WORDS }));
    // The batch as the page saw it, and the ID the page keeps until the send is accepted.
    const batch = { kind: "send_round", batchToken: (await view(ctx, id)).batchToken, operation: crypto.randomUUID() } as const;
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, batch))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    const again = await page.api.act(id, batch);
    if (!again.ok) throw new Error(again.error.message);
    expect(again.data.receipt).toEqual({ operation: batch.operation, entries: [{ chain: 1, seq: 1 }] });
    expect(rows(ctx, "SELECT operation FROM accepted_send")).toEqual([{ operation: batch.operation }]);
    expect(page.ids).toEqual([]);
    expect(page.kept()).toEqual(bare ? null : []);
    expect(await page.close()).toBe(true);
    await ctx.server.service.idle();
  });

  // The Pending panel makes the ID in a batch's body anew for each click, so its second click is no copy of the first.
  it("refuses a batch sent again with a new ID in its body, as the Pending panel sends it, and keeps the one send", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: WORDS }));
    const batchToken = (await view(ctx, id)).batchToken;
    const page = await pageOver(ctx, bare);
    const send = () => page.api.act(id, { kind: "send_round", batchToken, operation: crypto.randomUUID() });

    page.lose();
    expect(page.noAnswer(await send())).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });

    const again = await send();
    expect(again).toEqual({ ok: false, error: { code: "invalid_action", message: "The pending requests changed. Review the batch before sending." } });
    expect(rows(ctx, "SELECT operation FROM accepted_send")).toHaveLength(1);
    await ctx.server.service.idle();
  });

  it.each(CHORES)("answers a %s as made while the round it sent is still at work, and sends nothing more", async (_name, kind, round) => {
    const ctx = await setup();
    const { id } = await behind(ctx);
    const page = await pageOver(ctx, bare);
    // What the page shows when the user clicks, and still shows when they click again.
    const shown = await view(ctx, id);
    expect(shown.lastRound[round]).toBeNull();

    page.lose();
    expect(page.noAnswer(await page.chore(id, round, shown))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await ctx.server.service.idle();
    expect(await page.close()).toBe(false);
    const sent = dispatched(ctx);

    // The click names no round, and one round of this kind has been sent since. That is the round it asks for.
    expect(await page.chore(id, round, shown)).toMatchObject({ ok: true, data: { lastRound: { [round]: 1 } } });
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 0 }]);
    expect(dispatched(ctx)).toEqual(sent);
    expect(page.kept()).toEqual(bare ? null : [`${kind} made`, `${kind} made`]);
    // The second click is an answer for the first, so a close stops asking.
    expect(await page.close()).toBe(true);
  });

  it.each(CHORES)("answers a %s as made once the round it sent is over, when the page has not shown that round, and starts no second round", async (_name, kind, round) => {
    const ctx = await setup();
    const { id, over } = await behind(ctx);
    const page = await pageOver(ctx, bare);
    const shown = await view(ctx, id);

    page.lose();
    expect(page.noAnswer(await page.chore(id, round, shown))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await over();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }]);
    expect(await page.close()).toBe(false);
    const sent = dispatched(ctx);

    // The review still has work of this kind, and the host would send a round for it. The click says its user never
    // saw round 1, so it is the click that sent round 1, made again.
    expect(await page.chore(id, round, shown)).toMatchObject({ ok: true, data: { lastRound: { [round]: 1 } } });
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }]);
    expect(dispatched(ctx)).toEqual(sent);
    expect(page.kept()).toEqual(bare ? null : [`${kind} made`, `${kind} made`]);
    expect(await page.close()).toBe(true);
  });

  it.each(CHORES)("starts a second round for a %s made after the page showed the first round over", async (_name, kind, round) => {
    const ctx = await setup();
    const { id, over } = await behind(ctx);
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.chore(id, round, await view(ctx, id)))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await over();
    expect(await page.close()).toBe(false);

    // The page reads the review: round 1 was sent and is over. Its reading answers for the click whose answer was lost.
    const read = await page.api.view(id);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.data.lastRound[round]).toBe(1);
    expect(await page.close()).toBe(true);

    // A click made now names round 1, which is still the last, so it asks for another.
    expect((await page.chore(id, round, read.data)).ok).toBe(true);
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }, { n: 2, kind: round, over: 0 }]);
    expect(page.kept()).toEqual(bare ? null : [`${kind} made`, `${kind} made`]);
    expect(await page.close()).toBe(true);
  });

  it.each(CHORES)("stops a close asking about a %s whose answer was lost once the page reads the review and shows its round", async (_name, _kind, round) => {
    const ctx = await setup();
    const { id } = await behind(ctx);
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.chore(id, round, await view(ctx, id)))).toBe(true);
    await ctx.server.service.idle();
    expect(await page.close()).toBe(false);

    // The button is off while the round is at work, so no second click can answer for the first. What the page reads does.
    const read = await page.api.view(id);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.data.lastRound[round]).toBe(1);
    expect(await page.close()).toBe(true);
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 0 }]);
  });

  it("answers a Rerun of the tests as made while the run it started is still going, and starts nothing", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx, bare);
    // What the dialog shows when the user clicks, and still shows when they click again.
    const shown = await tests.checks();

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run(shown)))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(tests.started()).toBe(1), { timeout: 15_000, interval: 50 });
    expect(await page.close()).toBe(false);

    const again = await page.api.verify(tests.id, tests.run(shown));
    if (!again.ok) throw new Error(again.error.message);
    expect(again.data.verification!.tests[0]!.run!.outcome).toBe("running");
    expect(tests.runs()).toEqual(["running"]);
    expect(page.kept()).toEqual(bare ? null : ["run_tests made", "run_tests made"]);
    expect(await page.close()).toBe(true);
    tests.letEnd();
    await tests.ended(["passed"]);
    expect(tests.started()).toBe(1);
  });

  it("answers a Rerun as made once the run it started has ended, when the dialog has not shown that run, and runs nothing", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx, bare);
    const shown = await tests.checks();
    tests.letEnd();

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run(shown)))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await tests.ended(["passed"]);
    expect(await page.close()).toBe(false);

    // The command would fail if it ran again. The click says its user saw no run, so it is the first click made again.
    const again = await page.api.verify(tests.id, tests.run(shown));
    if (!again.ok) throw new Error(again.error.message);
    expect(again.data.verification!.tests[0]!.run!.outcome).toBe("passed");
    expect(tests.runs()).toEqual(["passed"]);
    expect(tests.started()).toBe(1);
    expect(page.kept()).toEqual(bare ? null : ["run_tests made", "run_tests made"]);
    expect(await page.close()).toBe(true);
  });

  it("runs the tests again for a Rerun made after the dialog showed the first run, and stops a close asking once it shows it", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx, bare);
    const shown = await tests.checks();
    tests.letEnd();

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run(shown)))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await tests.ended(["passed"]);
    expect(await page.close()).toBe(false);

    // The dialog reads the checks and shows the pass. Its reading answers for the click whose answer was lost.
    const read = await page.api.verify(tests.id);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.data.verification!.tests[0]!.last).not.toBeNull();
    expect(await page.close()).toBe(true);

    expect((await page.api.verify(tests.id, tests.run(read.data))).ok).toBe(true);
    await tests.ended(["passed", "failed"]);
    expect(tests.started()).toBe(2);
    expect(page.kept()).toEqual(bare ? null : ["run_tests made", "run_tests made"]);
    expect(await page.close()).toBe(true);
  });

  it("renames the review again to the same title", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const rename = { kind: "rename", title: "Feature work, renamed" } as const;
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, rename))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    expect(await page.api.act(id, rename)).toMatchObject({ ok: true, data: { review: { title: rename.title } } });
    expect(page.kept()).toEqual(bare ? null : ["rename made", "rename made"]);
    expect(await page.close()).toBe(true);
  });

  it("refuses a conversation's rename, since its name is no longer the one that was read, and keeps the new name", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: WORDS }));
    const page = await pageOver(ctx, bare);
    const listed = await page.api.topics(id, { kind: "list" });
    if (!listed.ok || listed.data.kind !== "list") throw new Error("The conversations were not listed.");
    const topic = listed.data.topics[0]!;
    const rename = { kind: "rename", chain: topic.chain, expected: topic.title, title: "Input borders" } as const;

    page.lose();
    expect(page.noAnswer(await page.api.topics(id, rename))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    expect(await page.api.topics(id, rename)).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/subject changed/) } });
    expect(rows(ctx, "SELECT heading, manual FROM topic_heading")).toEqual([{ heading: rename.title, manual: 1 }]);
    expect(page.kept()).toEqual(bare ? null : ["rename made", "rename refused"]);
    expect(await page.close()).toBe(false);
  });

  it("answers a Settle as done, and leaves the review settled as it was", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const settle = { kind: "settle", settled: true } as const;
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, settle))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    const at = (await view(ctx, id)).review.settledAt;
    expect(at).not.toBeNull();
    expect(await page.close()).toBe(false);

    expect(await page.api.act(id, settle)).toMatchObject({ ok: true, data: { review: { settledAt: at } } });
    expect(page.kept()).toEqual(bare ? null : ["settle made", "settle made"]);
    expect(await page.close()).toBe(true);
  });
});

describe("an approval, a reopening or a file mark sent again is answered as made only when the newest decision is that request's own", () => {
  const PHONE = "phone-1" as ClientId;
  const OTHER = "rename-helper" as ItemId;
  const PATH = "src/app.ts";
  type Body = Record<string, unknown>;
  let clicks = 0;
  /** A write from the window, with a new operation ID, as the page gives each click. */
  async function post<T>(ctx: Ctx, path: string, body: unknown): Promise<Result<T>> {
    const res = await send(`${ctx.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", [HEADER]: `repeated:click-${++clicks}` },
      body: JSON.stringify(body),
    });
    return (await res.json()) as Result<T>;
  }
  const approve = (ctx: Ctx, id: ReviewId, body: Body) => post<ReviewView>(ctx, `/v1/ui/reviews/${id}/actions`, body);
  const markFile = (ctx: Ctx, id: ReviewId, body: Body) => post<WorkspaceMark>(ctx, `/v1/ui/reviews/${id}/workspace`, { kind: "file", path: PATH, ...body });
  /** What a write was answered, in a word: that it was made, or why it was refused. */
  const said = (result: Result<unknown>) => (result.ok ? "made" : result.error.code === "stale" ? (result.error as Stale).reason : result.error.code);
  const shown = (result: Result<ReviewView>): ReviewView => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  const listed = (v: ReviewView, item: ItemId = ITEM) => v.items.find((one) => one.id === item)!;
  /** Everything a decision writes and tells: its rows, the events clients hear, and the commits to keep. Events are recorded a moment after the write. */
  async function written(ctx: Ctx) {
    await new Promise((done) => setTimeout(done, 50));
    return {
      decisions: rows(ctx, "SELECT * FROM review_decision ORDER BY seq"),
      verdicts: rows(ctx, "SELECT * FROM verdict"),
      events: rows(ctx, "SELECT seq, kind, review_id FROM host_event ORDER BY seq"),
      pins: rows(ctx, "SELECT * FROM review_pin ORDER BY review_id, sha"),
    };
  }
  /** The approval of an item as the page sends it, for what the item shows now. */
  async function approvalOf(ctx: Ctx, id: ReviewId, item: ItemId = ITEM, advance = true): Promise<Body> {
    const row = listed(await view(ctx, id), item);
    return { kind: "approve", item, expected: row.decisionToken, ...(row.reviewCheck && { confirmed: row.reviewCheck.token }), ...(advance && { advance: true }) };
  }
  /** An item that one click approved, and that click's body, which is what the page still holds. */
  async function approvedOnce(ctx: Ctx, advance = true) {
    const id = await seeded(ctx);
    const approval = await approvalOf(ctx, id, ITEM, advance);
    return { id, approval, first: shown(await approve(ctx, id, approval)) };
  }
  /** A file whose every change one click checked, and that click's body. */
  async function markedOnce(ctx: Ctx) {
    const id = await seeded(ctx);
    const { fingerprint } = (await view(ctx, id)).files.find((one) => one.path === PATH)!;
    const mark = { fingerprint, previous: [], value: "all" };
    expect(said(await markFile(ctx, id, mark))).toBe("made");
    return { id, mark, fingerprint: fingerprint! };
  }
  function commitCode(ctx: Ctx): void {
    ctx.repo.write(PATH, "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("someone edited the code");
  }

  it("stores nothing and tells nobody when it answers an approval as made", async () => {
    const ctx = await setup();
    const { id, approval, first } = await approvedOnce(ctx);
    const before = await written(ctx);
    const again = shown(await approve(ctx, id, approval));
    expect(listed(again)).toEqual(listed(first));
    expect(await written(ctx)).toEqual(before);
    // However often the click is made.
    expect(said(await approve(ctx, id, approval))).toBe("made");
    expect(await written(ctx)).toEqual(before);
  });

  it("stores nothing and tells nobody when it answers a file's mark as made", async () => {
    const ctx = await setup();
    const { id, mark, fingerprint } = await markedOnce(ctx);
    const before = await written(ctx);
    expect(await markFile(ctx, id, mark)).toEqual({ ok: true, data: { kind: "file", path: PATH, fingerprint, value: "all" } });
    expect(await written(ctx)).toEqual(before);
  });

  it("answers the unchecking of a whole file as made when it is sent again, and refuses it once a change of the file was checked since", async () => {
    const ctx = await setup();
    const { id, fingerprint } = await markedOnce(ctx);
    const reopened = { fingerprint, previous: "all", value: [] };
    expect(said(await markFile(ctx, id, reopened))).toBe("made");
    const before = await written(ctx);
    expect(await markFile(ctx, id, reopened)).toEqual({ ok: true, data: { kind: "file", path: PATH, fingerprint, value: [] } });
    expect(await written(ctx)).toEqual(before);
    // Another client has no part in it, and a later check is another decision.
    expect(said(await ctx.server.service.mark(id, { kind: "file", path: PATH, ...reopened } as WorkspaceMark, { client: PHONE, operation: "phone:mark-1" }))).toBe("decided_elsewhere");
    expect(said(await markFile(ctx, id, { fingerprint, previous: [], value: [0], block: 0 }))).toBe("made");
    expect(said(await markFile(ctx, id, reopened))).toBe("decided_elsewhere");
  });

  it("refuses an approval with the same token from another client, which did not make the decision", async () => {
    const ctx = await setup();
    const { id, approval } = await approvedOnce(ctx);
    const before = await written(ctx);
    const other = await ctx.server.service.act(id, approval as UserAction, { client: PHONE, operation: "phone:approve-1" });
    expect(said(other)).toBe("decided_elsewhere");
    // A caller that says nothing of who it is can't be the one that made it either.
    expect(said(await ctx.server.service.act(id, approval as UserAction))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
    // The client that made it is still answered.
    expect(said(await approve(ctx, id, approval))).toBe("made");
  });

  it("refuses the window's approval with the token another client approved with", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const approval = await approvalOf(ctx, id);
    expect(said(await ctx.server.service.act(id, approval as UserAction, { client: PHONE, operation: "phone:approve-1" }))).toBe("made");
    const before = await written(ctx);
    expect(said(await approve(ctx, id, approval))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
    expect(said(await ctx.server.service.act(id, approval as UserAction, { client: PHONE, operation: "phone:approve-2" }))).toBe("made");
  });

  it("refuses a file's mark with the same selection from another client, which did not make the decision", async () => {
    const ctx = await setup();
    const { id, mark } = await markedOnce(ctx);
    const before = await written(ctx);
    const sent = { kind: "file", path: PATH, ...mark } as WorkspaceMark;
    expect(said(await ctx.server.service.mark(id, sent, { client: PHONE, operation: "phone:mark-1" }))).toBe("decided_elsewhere");
    expect(said(await ctx.server.service.mark(id, sent))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
    expect(said(await markFile(ctx, id, mark))).toBe("made");
  });

  it("refuses an approval sent again as before when its token differs for any other reason", async () => {
    const ctx = await setup();
    const { id, approval } = await approvedOnce(ctx);
    // A token that was never this item's, and the approval's own token with another check confirmed.
    expect(said(await approve(ctx, id, { ...approval, expected: "a".repeat(64) }))).toBe("item_rewritten");
    expect(said(await approve(ctx, id, { ...approval, confirmed: "b".repeat(64) }))).toBe("decided_elsewhere");
    // The code moves after the approval. The first click was made for the code before it.
    commitCode(ctx);
    const before = await written(ctx);
    expect(said(await approve(ctx, id, approval))).toBe("code_changed");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("refuses a file's mark sent again as before when the code moved since", async () => {
    const ctx = await setup();
    const { id, mark } = await markedOnce(ctx);
    commitCode(ctx);
    const before = await written(ctx);
    expect(said(await markFile(ctx, id, mark))).toBe("code_changed");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("refuses an approval sent again once the item was reopened, approved again by hand, or rewritten in between", async () => {
    const ctx = await setup();
    const { id, approval } = await approvedOnce(ctx);
    await act(ctx, id, { kind: "unapprove", item: ITEM });
    expect(said(await approve(ctx, id, approval))).toBe("decided_elsewhere");
    expect(listed(await view(ctx, id)).approval.state).toBe("none");

    // The user reads the item again and approves it. That approval is another click's, made with another token.
    await act(ctx, id, { kind: "approve", item: ITEM });
    const byHand = await written(ctx);
    expect(said(await approve(ctx, id, approval))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(byHand.decisions);

    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread: null,
      files: { "review.json": manifest(id, undefined, [ITEM, OTHER], { pr: PR }), [`items/${ITEM}/item.json`]: itemJson({ ...CONSTANTS, summary: "A fourth constant, and b is twenty." }) },
    }));
    expect(said(await approve(ctx, id, approval))).toBe("item_rewritten");
    expect((await written(ctx)).decisions).toEqual(byHand.decisions);
  });

  it("refuses an approval sent again when the newest decision is that approval put back by an undo", async () => {
    const ctx = await setup();
    const { id, approval } = await approvedOnce(ctx, false);
    // The item is approved a second time and that approval is undone, which puts the first back as a new decision. It
    // holds the first approval's token and this client, and the click did not make it.
    const second = shown(await approve(ctx, id, await approvalOf(ctx, id)));
    shown(await approve(ctx, id, { kind: "unapprove", ...second.justApproved, restore: true }));
    const [newest] = rows(ctx, "SELECT token, client, restores, json_extract(record_json, '$.approved') AS approved FROM review_decision WHERE scope = 'item' ORDER BY seq DESC LIMIT 1");
    expect(newest).toMatchObject({ token: approval.expected, client: "desktop", approved: 1 });
    expect(newest!.restores).not.toBeNull();
    const before = await written(ctx);
    expect(said(await approve(ctx, id, approval))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("stores nothing and tells nobody when it answers a reopening as made, and refuses the same reopening from another client", async () => {
    const ctx = await setup();
    const { id } = await approvedOnce(ctx, false);
    const reopening = { kind: "unapprove", item: ITEM, expected: listed(await view(ctx, id)).decisionToken };
    expect(said(await approve(ctx, id, reopening))).toBe("made");
    const before = await written(ctx);
    expect(listed(shown(await approve(ctx, id, reopening))).approval.state).toBe("none");
    expect(await written(ctx)).toEqual(before);
    expect(said(await ctx.server.service.act(id, reopening as UserAction, { client: PHONE, operation: "phone:reopen-1" }))).toBe("decided_elsewhere");
    expect(said(await ctx.server.service.act(id, reopening as UserAction))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("refuses a reopening sent again once the item was approved again since, and leaves that approval", async () => {
    const ctx = await setup();
    const { id } = await approvedOnce(ctx, false);
    const reopening = { kind: "unapprove", item: ITEM, expected: listed(await view(ctx, id)).decisionToken };
    expect(said(await approve(ctx, id, reopening))).toBe("made");
    await act(ctx, id, { kind: "approve", item: ITEM });
    const before = await written(ctx);
    expect(said(await approve(ctx, id, reopening))).toBe("decided_elsewhere");
    expect(listed(await view(ctx, id)).approval.state).toBe("approved");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("still refuses a quick undo sent again, and leaves the item as the first undo left it", async () => {
    const ctx = await setup();
    const { id, first } = await approvedOnce(ctx);
    const undo = { kind: "unapprove", ...first.justApproved, restore: true };
    expect(listed(shown(await approve(ctx, id, undo))).approval.state).toBe("none");
    const before = await written(ctx);
    // What an undo stores is the earlier decision put back, which does not say that this click stored it.
    expect(said(await approve(ctx, id, undo))).toBe("decided_elsewhere");
    expect(listed(await view(ctx, id)).approval.state).toBe("none");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("offers the quick undo with the answer to an approval sent again while that undo is live, and the host then does it", async () => {
    const ctx = await setup();
    const { id, approval, first } = await approvedOnce(ctx);
    const again = shown(await approve(ctx, id, approval));
    expect(again.justApproved).toEqual({ item: ITEM, expected: listed(again).decisionToken });
    expect(again.justApproved).toEqual(first.justApproved);
    const undone = shown(await approve(ctx, id, { kind: "unapprove", ...again.justApproved, restore: true }));
    expect(listed(undone).approval.state).toBe("none");
  });

  it("offers no quick undo with the answer to an approval sent again once the undo is no longer live", async () => {
    let ctx = await setup();
    const { id, approval, first } = await approvedOnce(ctx);
    // Another approval in the review takes its one undo.
    const other = shown(await approve(ctx, id, await approvalOf(ctx, id, OTHER)));
    expect(other.justApproved?.item).toBe(OTHER);
    const again = shown(await approve(ctx, id, approval));
    expect(listed(again).approval.state).toBe("approved");
    expect("justApproved" in again).toBe(false);
    // The host would have refused the undo the first answer offered, so offering it again would have been untrue.
    expect(await approve(ctx, id, { kind: "unapprove", ...first.justApproved, restore: true })).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/quick undo is no longer available/) } });

    // The next host has no undo at all, and still knows the click by its decision.
    ctx = await restarted(ctx);
    const later = shown(await approve(ctx, id, approval));
    expect(listed(later).approval.state).toBe("approved");
    expect("justApproved" in later).toBe(false);
  });

  it("offers no quick undo with the answer to an approval sent again that asked for none", async () => {
    const ctx = await setup();
    const { id, approval, first } = await approvedOnce(ctx, false);
    expect("justApproved" in first).toBe(false);
    expect("justApproved" in shown(await approve(ctx, id, approval))).toBe(false);
  });

  it("refuses a block's mark sent again once another decision on the file was made since", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { fingerprint } = (await view(ctx, id)).files.find((one) => one.path === PATH)!;
    const first = { fingerprint, block: 0, previous: [], value: [0] };
    expect(said(await markFile(ctx, id, first))).toBe("made");
    expect(said(await markFile(ctx, id, first))).toBe("made");
    // The user checks the file's other change. The newest decision is that one now.
    expect(await markFile(ctx, id, { fingerprint, block: 1, previous: [0], value: "all" })).toMatchObject({ ok: true, data: { value: "all" } });
    const before = await written(ctx);
    expect(said(await markFile(ctx, id, first))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });

  it("answers a block's mark as made when another block was checked before its first click, which the page had not read", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const { fingerprint } = (await view(ctx, id)).files.find((one) => one.path === PATH)!;
    // Another window checks the second change. This page still shows nothing checked, and checks the first.
    expect(said(await ctx.server.service.mark(id, { kind: "file", path: PATH, fingerprint: fingerprint!, block: 1, previous: [], value: [1] }, { client: PHONE, operation: "phone:mark-1" }))).toBe("made");
    const mark = { fingerprint, block: 0, previous: [], value: [0] };
    expect(await markFile(ctx, id, mark)).toMatchObject({ ok: true, data: { value: "all" } });
    const before = await written(ctx);
    expect(await markFile(ctx, id, mark)).toEqual({ ok: true, data: { kind: "file", path: PATH, fingerprint, value: "all" } });
    expect(await written(ctx)).toEqual(before);
    // Unchecking it is another thing to ask for, and is decided as any mark is.
    expect(await markFile(ctx, id, { fingerprint, block: 0, previous: "all", value: [1] })).toMatchObject({ ok: true, data: { value: [1] } });
  });

  it("refuses a mark of a change that an approval checked, since the approval's decision is not the mark's own", async () => {
    const ctx = await setup();
    // The item shows the file's first change, so approving it checks that change.
    const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
    const id = made.review.id;
    const evidence = { ...CONSTANTS, noEvidence: null, excerpts: [{ file: PATH, caption: "b moves.", before: "export const b = 2;", after: "export const b = 20;" }] };
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread: null,
      files: { "review.json": manifest(id, undefined, [ITEM, OTHER], { pr: PR }), [`items/${ITEM}/item.json`]: itemJson(evidence), [`items/${OTHER}/item.json`]: itemJson(RENAME) },
    }));
    const { fingerprint } = (await view(ctx, id)).files.find((one) => one.path === PATH)!;
    shown(await approve(ctx, id, await approvalOf(ctx, id)));
    expect((await view(ctx, id)).files.find((one) => one.path === PATH)!.coverage).toMatchObject({ selection: [0] });
    const before = await written(ctx);
    // A page that still shows nothing checked checks the same change. The decision that stands is the approval's.
    expect(said(await markFile(ctx, id, { fingerprint, block: 0, previous: [], value: [0] }))).toBe("decided_elsewhere");
    expect((await written(ctx)).decisions).toEqual(before.decisions);
  });
});

/** Holds back the host's next reading of a review for an answer. `asked` resolves once the host wants it, and `letGo` lets it through. */
function holdView() {
  const { asked, letGo, wait } = gate();
  const read = ReviewViews.prototype.view;
  vi.spyOn(ReviewViews.prototype, "view").mockImplementationOnce(async function (this: ReviewViews, ...args: Parameters<ReviewViews["view"]>) {
    await wait();
    return read.apply(this, args);
  });
  return { asked, letGo };
}

describe("the sequences in which two reviews found the page's earlier rules wrong", () => {
  it("starts a second round for a Sync clicked after its first round ended and the page read the review", async () => {
    const ctx = await setup();
    const { id, over, commit } = await behind(ctx);
    const page = await pageOver(ctx);
    const first = await refresh(ctx, id);
    expect(page.sync(first)).toMatchObject({ label: "Sync", off: null });

    // The host sends the round, and its answer never reaches the page.
    page.lose();
    expect(page.noAnswer(await page.chore(id, "sync", first))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    // The author finishes the round, and then the code changes again.
    await over();
    commit();

    // The page reads the review as the host holds it now: no round at work, and Sync offered again.
    const fresh = await page.api.act(id, { kind: "check" });
    if (!fresh.ok) throw new Error(fresh.error.message);
    expect(fresh.data.sync.round).toBeNull();
    expect(fresh.data.lastRound.sync).toBe(1);
    expect(page.sync(fresh.data)).toMatchObject({ label: "Sync", off: null });
    // The review it read shows the round the first Sync sent, so a close has nothing left to ask.
    expect(await page.close()).toBe(true);

    expect((await page.chore(id, "sync", fresh.data)).ok).toBe(true);
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: "sync", over: 1 }, { n: 2, kind: "sync", over: 0 }]);
    expect(page.kept()).toEqual(["send_sync made", "send_sync made"]);
    expect(await page.close()).toBe(true);
  });

  it("runs the command again for a Rerun clicked after the dialog showed the first run's pass", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx);
    const before = await tests.checks();
    tests.letEnd();

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run(before)))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await tests.ended(["passed"]);

    // The dialog reads the checks after a failure, and shows the pass and the same command to run.
    const shown = await page.api.verify(tests.id);
    if (!shown.ok) throw new Error(shown.error.message);
    const passed = shown.data.verification!.tests[0]!.run!;
    expect(passed.outcome).toBe("passed");
    expect(shown.data.verification!.plans.find((plan) => plan.id === tests.plan)!.token).toBe(tests.token);

    const rerun = await page.api.verify(tests.id, tests.run(shown.data));
    if (!rerun.ok) throw new Error(rerun.error.message);
    // Another run, where the first rule answered the pass again and ran nothing.
    expect(rerun.data.verification!.tests[0]!.run!.id).not.toBe(passed.id);
    await tests.ended(["passed", "failed"]);
    expect(tests.started()).toBe(2);
    expect(await page.close()).toBe(true);
  });

  it.each(CHORES)("starts a second round for a %s clicked while the answer to the first is still being built", async (_name, kind, round) => {
    const ctx = await setup();
    const { id, over, commit } = await behind(ctx);
    const page = await pageOver(ctx);
    const before = await view(ctx, id);
    const held = holdView();
    try {
      // The page stops waiting. The host has written the round, and is reading the review to answer.
      page.lose(true);
      expect(page.noAnswer(await page.chore(id, round, before))).toBe(true);
      const first = page.last();
      await held.asked;
      await over();
      commit();
      expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }]);

      // The page shows the round over and the same work to ask for, so it offers the button again.
      const shown = await page.api.act(id, { kind: "check" });
      if (!shown.ok) throw new Error(shown.error.message);
      if (kind === "send_sync") expect(page.sync(shown.data)).toMatchObject({ label: "Sync", off: null });
      else expect(shown.data.tighten).toBeNull();

      expect((await page.chore(id, round, shown.data)).ok).toBe(true);
      await ctx.server.service.idle();
      expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }, { n: 2, kind: round, over: 0 }]);
      held.letGo();
      expect(await first).toMatchObject({ ok: true });
      expect(page.kept()).toEqual([`${kind} made`, `${kind} made`]);
      expect(await page.close()).toBe(true);
    } finally {
      held.letGo();
    }
  });

  it("refuses a Sync as settled once another window has settled the review, and does not answer that it was made", async () => {
    const ctx = await setup();
    const { id, over, commit } = await behind(ctx);
    const page = await pageOver(ctx);
    const before = await view(ctx, id);
    const held = holdView();
    let shown: ReviewView;
    try {
      page.lose(true);
      expect(page.noAnswer(await page.chore(id, "sync", before))).toBe(true);
      const first = page.last();
      await held.asked;
      await over();
      commit();
      const read = await page.api.act(id, { kind: "check" });
      if (!read.ok) throw new Error(read.error.message);
      shown = read.data;
      expect(page.sync(shown)).toMatchObject({ label: "Sync", off: null });
      held.letGo();
      expect(await first).toMatchObject({ ok: true });
    } finally {
      held.letGo();
    }
    for (let n = 0; n < 4; n += 1) {
      await ctx.server.service.pollRounds();
      await ctx.server.service.pollAsks();
      await ctx.server.service.idle();
    }
    // Another window settles the review, and this page still offers Sync.
    await act(ctx, id, { kind: "settle", settled: true });

    // The click names round 1, which the page showed, so it asks for a new round, and a settled review takes none.
    expect(await page.chore(id, "sync", shown)).toEqual({ ok: false, error: { code: "invalid_action", message: SETTLED_REFUSAL } });
    expect(rounds(ctx)).toEqual([{ n: 1, kind: "sync", over: 1 }]);
    expect(page.kept()).toEqual(["send_sync made", "send_sync refused"]);
    // The first Sync is no longer unknown, since the page read its round. The refusal is on the page.
    expect(await page.close()).toBe(true);
  });

  /**
   * Whether this click runs a second time turns on what the page had read, and the click now says what that was. The
   * round the first click sent is over, the author changed nothing, and the review is as far behind the code as it
   * was. A page that has read that round sends a Sync that names it, which starts another. A page that has not sends
   * the first click again, which starts nothing: the case "answers a Sync as made once the round it sent is over".
   */
  it.each([
    ["the review", (api: Api, id: ReviewId) => api.view(id)],
    ["git again", (api: Api, id: ReviewId) => api.act(id, { kind: "check" })],
  ] as const)("starts a second round for a Sync made again after its round ended with no new commit, when the page read %s between", async (_what, read) => {
    const ctx = await setup();
    const { id, over } = await behind(ctx);
    const page = await pageOver(ctx);

    page.lose();
    expect(page.noAnswer(await page.chore(id, "sync", await view(ctx, id)))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await over();
    const shown = await read(page.api, id);
    if (!shown.ok) throw new Error(shown.error.message);

    expect((await page.chore(id, "sync", shown.data)).ok).toBe(true);
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: "sync", over: 1 }, { n: 2, kind: "sync", over: 0 }]);
    expect(page.kept()).toEqual(["send_sync made", "send_sync made"]);
    expect(await page.close()).toBe(true);
  });
});
