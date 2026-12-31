import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTLED_REFUSAL } from "../src/core/conversation";
import type { TopicPage, TopicQuery } from "../src/core/requests/topics";
import { ReviewViews } from "../src/core/review/views";
import { PREPARE_CLOSE, type ChainAnchor, type ChainN, type ItemId, type Result, type ReviewId, type ReviewView, type ThreadId, type UserAction, type WorkspaceMark } from "../src/core/types";
import type { Completion } from "../src/core/verification";
import type { VerificationAction } from "../src/core/verification/types";
import { tempDir } from "./helpers";
import { act, gate, good, refresh, rows, seeded, setup, ui, view, type Ctx } from "./httpHarness";

/**
 * What the host answers a click the user makes again, and what it stores. Each time the host makes the first write and
 * its answer is lost on the way back, so nothing on the page says whether it was made, and the user clicks the same
 * thing again.
 *
 * The page gives every click a new operation ID, so the host takes the second click as a new write. What keeps it from
 * counting twice is in its body. The first group of cases runs a second time with the IDs taken off the requests, which
 * is the desktop as it was before there were IDs, and each case ends the same both ways.
 */

const ITEM = "app-constants" as ItemId;
const WORDS = "Change the colour";
const HEADER = "x-review-operation";
const SYNC = { kind: "send_sync" } as const;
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
  const { syncRow } = await load("chainPage");
  const api = createApi(() => ctx.server.uiToken);
  const close = async (): Promise<boolean> => {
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
  return {
    api, ids, answers, close, sync, marks, kept, load, noAnswer,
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
  return {
    id,
    run: { kind: "run_tests", plan: plan.id, token: plan.token } as const,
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  { how: "with a new ID for each click", bare: false },
  { how: "with no ID at all, as the desktop was before there were IDs", bare: true },
])("a click made again after its answer was lost, $how", ({ bare }) => {
  it("refuses an approval, since the item was decided after it was read, and keeps the one approval", async () => {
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

    expect(await page.api.act(id, approval)).toMatchObject({ ok: false, error: { code: "stale", reason: "decided_elsewhere" } });
    expect(decisions(ctx)).toEqual([{ scope: "item", subject: ITEM }]);
    expect(itemOf(await view(ctx, id)).approval.state).toBe("approved");
    expect(page.kept()).toEqual(bare ? null : ["approve made", "approve refused"]);
    // The refusal is no answer for the first approval, so a close goes on asking.
    expect(await page.close()).toBe(false);
  });

  it("refuses a file's mark, since the file was decided after it was read, and keeps the one decision", async () => {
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

    expect(await marks.save(mark)).toBe(false);
    expect(await page.last()).toMatchObject({ ok: false, error: { code: "stale", reason: "decided_elsewhere" } });
    expect(decisions(ctx)).toEqual([{ scope: "file", subject: file.path }]);
    expect(await good(ui<WorkspaceMark[]>(ctx, "GET", `/v1/ui/reviews/${id}/workspace`))).toMatchObject([{ kind: "file", path: file.path, value: "all" }]);
    expect(page.kept()).toEqual(bare ? null : ["file made", "file refused"]);
    expect(await page.close()).toBe(false);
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

  it.each(CHORES)("refuses a %s while the round it sent is still at work", async (_name, kind, round) => {
    const ctx = await setup();
    const { id } = await behind(ctx);
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, { kind }))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await ctx.server.service.idle();
    expect(await page.close()).toBe(false);

    expect(await page.api.act(id, { kind })).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/still being sent or worked on/) } });
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 0 }]);
    expect(page.kept()).toEqual(bare ? null : [`${kind} made`, `${kind} refused`]);
    expect(await page.close()).toBe(false);
  });

  it.each(CHORES)("starts a second round for a %s once the round it sent is over", async (_name, kind, round) => {
    const ctx = await setup();
    const { id, over } = await behind(ctx);
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, { kind }))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await over();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }]);
    expect(await page.close()).toBe(false);

    // Nothing in the request says which round the user saw, and the review still has work of this kind. The host cannot
    // tell this click from one made on purpose after the first round, so it runs.
    expect((await page.api.act(id, { kind })).ok).toBe(true);
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: round, over: 1 }, { n: 2, kind: round, over: 0 }]);
    expect(page.kept()).toEqual(bare ? null : [`${kind} made`, `${kind} made`]);
    expect(await page.close()).toBe(true);
  });

  it("refuses a Rerun of the tests while the run it started is still going, and starts nothing", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx, bare);

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(tests.started()).toBe(1), { timeout: 15_000, interval: 50 });
    expect(await page.close()).toBe(false);

    expect(await page.api.verify(tests.id, tests.run)).toMatchObject({ ok: false, error: { code: "invalid_action", message: expect.stringMatching(/already running/) } });
    tests.letEnd();
    await tests.ended(["passed"]);
    expect(tests.started()).toBe(1);
    expect(page.kept()).toEqual(bare ? null : ["run_tests made", "run_tests refused"]);
    expect(await page.close()).toBe(false);
  });

  it("runs the tests again for a Rerun once the run it started has ended", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx, bare);
    tests.letEnd();

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await tests.ended(["passed"]);
    expect(await page.close()).toBe(false);

    expect((await page.api.verify(tests.id, tests.run)).ok).toBe(true);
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
    expect(page.sync(await refresh(ctx, id))).toMatchObject({ label: "Sync", off: null });

    // The host sends the round, and its answer never reaches the page.
    page.lose();
    expect(page.noAnswer(await page.api.act(id, SYNC))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    expect(await page.close()).toBe(false);

    // The author finishes the round, and then the code changes again.
    await over();
    commit();

    // The page reads the review as the host holds it now: no round at work, and Sync offered again.
    const fresh = await page.api.act(id, { kind: "check" });
    if (!fresh.ok) throw new Error(fresh.error.message);
    expect(fresh.data.sync.round).toBeNull();
    expect(page.sync(fresh.data)).toMatchObject({ label: "Sync", off: null });
    // The first Sync still has no answer of its own, so a close goes on asking.
    expect(await page.close()).toBe(false);

    expect((await page.api.act(id, SYNC)).ok).toBe(true);
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: "sync", over: 1 }, { n: 2, kind: "sync", over: 0 }]);
    expect(page.kept()).toEqual(["send_sync made", "send_sync made"]);
    expect(await page.close()).toBe(true);
  });

  it("runs the command again for a Rerun clicked after the dialog showed the first run's pass", async () => {
    const ctx = await setup();
    const tests = await testable(ctx);
    const page = await pageOver(ctx);
    tests.letEnd();

    page.lose();
    expect(page.noAnswer(await page.api.verify(tests.id, tests.run))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await tests.ended(["passed"]);

    // The dialog reads the checks after a failure, and shows the pass and the same command to run.
    const shown = await page.api.verify(tests.id);
    if (!shown.ok) throw new Error(shown.error.message);
    const passed = shown.data.verification!.tests[0]!.run!;
    expect(passed.outcome).toBe("passed");
    expect(shown.data.verification!.plans.find((plan) => plan.id === tests.run.plan)!.token).toBe(tests.run.token);

    const rerun = await page.api.verify(tests.id, tests.run);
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
    const held = holdView();
    try {
      // The page stops waiting. The host has written the round, and is reading the review to answer.
      page.lose(true);
      expect(page.noAnswer(await page.api.act(id, { kind }))).toBe(true);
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

      expect((await page.api.act(id, { kind })).ok).toBe(true);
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
    const held = holdView();
    try {
      page.lose(true);
      expect(page.noAnswer(await page.api.act(id, SYNC))).toBe(true);
      const first = page.last();
      await held.asked;
      await over();
      commit();
      const shown = await page.api.act(id, { kind: "check" });
      if (!shown.ok) throw new Error(shown.error.message);
      expect(page.sync(shown.data)).toMatchObject({ label: "Sync", off: null });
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

    // With the first Sync's ID the host answered for the first one, which it had made.
    expect(await page.api.act(id, SYNC)).toEqual({ ok: false, error: { code: "invalid_action", message: SETTLED_REFUSAL } });
    expect(rounds(ctx)).toEqual([{ n: 1, kind: "sync", over: 1 }]);
    expect(page.kept()).toEqual(["send_sync made", "send_sync refused"]);
    expect(await page.close()).toBe(false);
  });

  /**
   * The second rule gave up the ID at a read, so whether this click ran twice turned on what the page had read. Now it
   * always runs, as it did before there were IDs: a plain write clicked again runs again. The round the first click
   * sent is over, the author changed nothing, and the review is as far behind the code as it was, so the host has the
   * same work to send and nothing to tell this click from a Sync the user means.
   */
  it.each([
    ["the review", (api: Api, id: ReviewId) => api.view(id)],
    ["git again", (api: Api, id: ReviewId) => api.act(id, { kind: "check" })],
  ] as const)("starts a second round for a Sync made again after its round ended with no new commit, when the page read %s between", async (_what, read) => {
    const ctx = await setup();
    const { id, over } = await behind(ctx);
    const page = await pageOver(ctx);

    page.lose();
    expect(page.noAnswer(await page.api.act(id, SYNC))).toBe(true);
    expect(await page.last()).toMatchObject({ ok: true });
    await over();
    expect((await read(page.api, id)).ok).toBe(true);

    expect((await page.api.act(id, SYNC)).ok).toBe(true);
    await ctx.server.service.idle();
    expect(rounds(ctx)).toEqual([{ n: 1, kind: "sync", over: 1 }, { n: 2, kind: "sync", over: 0 }]);
    expect(page.kept()).toEqual(["send_sync made", "send_sync made"]);
    expect(await page.close()).toBe(true);
  });
});
