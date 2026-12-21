import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { cliPath, dbFile } from "../src/server/appData";
import type {
  ChainAnchor,
  ChainN,
  CommitResult,
  ItemId,
  NewReviewResult,
  PullResult,
  ReviewId,
  ReviewListing,
  RoundN,
  ThreadId,
} from "../src/core/types";
import { NOTHING_WAITING, QUIET_POLLS } from "../src/core/machines";
import { git } from "./helpers";
import {
  type Ctx,
  TestGit,
  setup,
  restarted,
  agent,
  ui,
  good,
  bad,
  contextOf,
  act,
  displayed,
  view,
  itemView,
  refused,
  rows,
  refresh,
  manifest,
  itemJson,
  PR,
  CONSTANTS,
  RENAME,
  seeded,
} from "./httpHarness";

describe("comment chains", () => {
  const RISK = "Nothing checks that b fits.";
  const COSTS = [RISK, "The fourth constant has no reader."];
  /** Line 2 of the tip's `src/new-name.ts`, a file the review renames and the first item doesn't list. */
  const HELPER = { file: "src/new-name.ts", lines: { side: "after" as const, from: 2, to: 2 } };
  const ITEM = "app-constants" as ItemId;
  const SETTLED = { status: 409, code: "invalid_action", message: "This review is settled. Bring it back first." };

  /** `seeded`, with costs on the first item so that it has a Risk to select in. */
  async function reviewed(ctx: Ctx): Promise<ReviewId> {
    const id = await seeded(ctx);
    await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: null,
        files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) },
      }),
    );
    return id;
  }
  const underRisk = (quote = RISK): ChainAnchor => ({ kind: "section", item: ITEM, section: "risk", quote });
  const inDiff: ChainAnchor = { kind: "diff", item: ITEM, diff: HELPER, quote: "return 'help';" };
  const startChain = (ctx: Ctx, id: ReviewId, about: ChainAnchor = underRisk(), text = "Say what b must fit.") => ui<{ chain: number }>(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about, text });
  /** The item's chains, each as its number, what it is about, its state, and its entries' seq, kind, words and round. */
  const chainsOf = async (ctx: Ctx, id: ReviewId, item: string = ITEM) =>
    (await itemView(ctx, id, item)).chains.map((c) => [c.n, c.anchor, c.state, c.entries.map((e) => [e.seq, e.kind, e.text, e.kind === "request" ? e.round : null])]);
  const statesOf = async (ctx: Ctx, id: ReviewId) => (await itemView(ctx, id, ITEM)).chains.map((c) => [c.n, c.state]);

  it("starts from a selection in a section, a selection in the diff, the whole item or the whole review, and starts nothing in T3", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    expect(await good(startChain(ctx, id, underRisk(`  ${RISK}\n`)))).toEqual({ chain: 1 });
    expect(await good(startChain(ctx, id, inDiff, "  Why keep the old name?  "))).toEqual({ chain: 2 });
    expect(await good(startChain(ctx, id, { kind: "item", item: ITEM }, "Split this item in two."))).toEqual({ chain: 3 });
    expect(await good(startChain(ctx, id, { kind: "review" }, "Order the chapters by risk."))).toEqual({ chain: 4 });

    expect(await chainsOf(ctx, id)).toEqual([
      [1, { kind: "section", item: ITEM, section: "risk", quote: RISK }, "open", [[1, "request", "Say what b must fit.", null]]],
      [2, { kind: "diff", item: ITEM, diff: HELPER, quote: "return 'help';" }, "open", [[1, "request", "Why keep the old name?", null]]],
      [3, { kind: "item", item: ITEM }, "open", [[1, "request", "Split this item in two.", null]]],
    ]);
    expect(await chainsOf(ctx, id, "rename-helper")).toEqual([]);
    // The review's view carries the chain about the whole of it, which no item's page has.
    expect((await view(ctx, id)).chains.map((c) => [c.n, c.anchor, c.state, c.entries.map((e) => [e.seq, e.kind, e.text])])).toEqual([[4, { kind: "review" }, "open", [[1, "request", "Order the chapters by risk."]]]]);
    // A selection in the diff is stored under Files, and a chain about the whole review names no item.
    expect(rows(ctx, "SELECT n, item_id, section, quote, diff_json FROM chain ORDER BY n")).toEqual([
      { n: 1, item_id: ITEM, section: "risk", quote: RISK, diff_json: null },
      { n: 2, item_id: ITEM, section: "files", quote: "return 'help';", diff_json: JSON.stringify(HELPER) },
      { n: 3, item_id: ITEM, section: null, quote: null, diff_json: null },
      { n: 4, item_id: null, section: null, quote: null, diff_json: null },
    ]);
    expect(rows(ctx, "SELECT chain_n, seq, who, kind, text, round_n, thread_n FROM chain_entry WHERE chain_n = 4")).toEqual([
      { chain_n: 4, seq: 1, who: "user", kind: "request", text: "Order the chapters by risk.", round_n: null, thread_n: null },
    ]);
    // A chain is no thread of the review. Its item reads as commented on until the user approves the chain.
    const v = await view(ctx, id);
    expect([ctx.bridge.started, ctx.bridge.sent, v.threads, v.items.map((i) => i.status)]).toEqual([[], [], [], ["commented", "none"]]);
  });

  it("refuses a start that names nothing it can hang a chain on, or has no words, and writes no row", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await reviewed(ctx);
    expect(await bad(startChain(ctx, id, { kind: "item", item: "no-such-item" as ItemId }))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item no-such-item` });
    expect(await bad(startChain(ctx, id, underRisk(), "  \n "))).toEqual({ status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" });
    expect(await bad(startChain(ctx, id, underRisk(), "x".repeat(4001)))).toEqual({ status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" });
    expect(await bad(startChain(ctx, id, underRisk(" ")))).toEqual({ status: 400, code: "usage", message: "a chain's selection is 1 to 2,000 characters" });
    expect(await bad(startChain(ctx, id, { kind: "diff", item: ITEM, diff: { file: "docs/notes.md", lines: null }, quote: "notes" }))).toEqual({
      status: 409,
      code: "invalid_action",
      message: "The review's diff no longer changes docs/notes.md, so no chain can start from it.",
    });
    expect(await bad(startChain(ctx, id, { kind: "diff", item: ITEM, diff: { file: "src/app.ts", lines: { side: "after", from: 4, to: 2 } }, quote: "b" }))).toEqual({
      status: 400,
      code: "usage",
      message: "a chain's lines run from the first to the last, and 4 is after 2",
    });
    reader.failNext("git is busy");
    expect(await bad(startChain(ctx, id, inDiff))).toMatchObject({ status: 409, code: "git_unavailable" });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "section", item: ITEM, section: "threads", quote: RISK }, text: "Why?" }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "review" } }))).toMatchObject({ status: 400, code: "usage" });
    expect(await bad(ui(ctx, "POST", "/v1/ui/reviews/r_missing1/chains", { about: { kind: "review" }, text: "Why?" }))).toMatchObject({ status: 404, code: "not_found" });
    expect([await chainsOf(ctx, id), rows(ctx, "SELECT n FROM chain"), rows(ctx, "SELECT seq FROM chain_entry")]).toEqual([[], [], []]);
  });

  it("stores a comment on a section the agent added under page: and its key, and refuses a key the agent could not have written", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const change: ChainAnchor = { kind: "section", item: ITEM, section: "page:change", quote: "A banner." };
    expect(await good(startChain(ctx, id, change, "Show the banner's words."))).toEqual({ chain: 1 });
    expect((await chainsOf(ctx, id)).map(([n, about]) => [n, about])).toEqual([[1, change]]);
    for (const section of ["page:Bad Key", "page:", "page:change:2"]) {
      const about = { ...change, section };
      expect(await bad(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about, text: "Why?" })), section).toMatchObject({ status: 400, code: "usage" });
    }
  });

  it("takes a later request, waits on the user after a reply, and clears an approval at the user's next words", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await good(startChain(ctx, id));
    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: " And name the limit in the error. " });
    expect(await chainsOf(ctx, id)).toEqual([
      [
        1,
        underRisk(),
        "open",
        [
          [1, "request", "Say what b must fit.", null],
          [2, "request", "And name the limit in the error.", null],
        ],
      ],
    ]);
    // `review reply` takes a reply only on a chain a round sent, and no round is sent here, so one is written as it writes them.
    const db = new DatabaseSync(dbFile(ctx.home));
    db.prepare("INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, thread_n, created_at) VALUES (?, 1, 3, 'agent', 'reply', 'Done in a1b2c3d.', 1, ?)").run(id, new Date().toISOString());
    db.close();
    expect(await statesOf(ctx, id)).toEqual([[1, "waiting"]]);

    const expected = (await itemView(ctx, id, ITEM)).chains[0]!.expected;
    expect((await refused(ctx, id, { kind: "approve_chain", chain: 1, expected })).message).toMatch(/withdraw/);
    await act(ctx, id, { kind: "withdraw_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    expect(await statesOf(ctx, id)).toEqual([[1, "approved"]]);
    const [approved] = rows(ctx, "SELECT approved_at FROM chain");
    // Approving it again changes nothing.
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    expect(rows(ctx, "SELECT approved_at FROM chain")).toEqual([approved]);

    await act(ctx, id, { kind: "request_chain", chain: 1 as ChainN, text: "One more: log it." });
    expect(await statesOf(ctx, id)).toEqual([[1, "open"]]);
    expect([rows(ctx, "SELECT approved_at FROM chain"), rows(ctx, "SELECT seq, who, kind FROM chain_entry ORDER BY seq")]).toEqual([
      [{ approved_at: null }],
      [
        { seq: 1, who: "user", kind: "request" },
        { seq: 2, who: "user", kind: "request" },
        { seq: 3, who: "agent", kind: "reply" },
        { seq: 4, who: "user", kind: "request" },
      ],
    ]);

    expect(await refused(ctx, id, { kind: "request_chain", chain: 9, text: "Why?" })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await refused(ctx, id, { kind: "approve_chain", chain: 9, expected })).toEqual({ status: 404, code: "not_found", message: `review ${id} has no chain 9` });
    expect(await refused(ctx, id, { kind: "request_chain", chain: 1, text: " " })).toEqual({ status: 400, code: "usage", message: "words in a chain are 1 to 4,000 characters" });
    expect(await refused(ctx, id, { kind: "approve_chain", chain: 0 })).toMatchObject({ status: 400, code: "usage" });
    expect(rows(ctx, "SELECT count(*) AS n FROM chain_entry")).toEqual([{ n: 4 }]);
  });

  it("takes nothing on a settled review, still shows its chains, and takes them again once it is back", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await good(startChain(ctx, id));
    await act(ctx, id, { kind: "settle", settled: true });
    for (const about of [underRisk(), inDiff, { kind: "item", item: ITEM }, { kind: "review" }] as const) expect(await bad(startChain(ctx, id, about)), about.kind).toEqual(SETTLED);
    expect(await refused(ctx, id, { kind: "request_chain", chain: 1, text: "Why?" })).toEqual(SETTLED);
    expect(await refused(ctx, id, { kind: "approve_chain", chain: 1, expected: await displayed(ctx, id, 1) })).toEqual(SETTLED);
    expect(await chainsOf(ctx, id)).toEqual([[1, underRisk(), "open", [[1, "request", "Say what b must fit.", null]]]]);
    expect(rows(ctx, "SELECT count(*) AS n FROM chain_entry")).toEqual([{ n: 1 }]);

    await act(ctx, id, { kind: "settle", settled: false });
    await act(ctx, id, { kind: "withdraw_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    expect(await good(startChain(ctx, id, { kind: "review" }))).toEqual({ chain: 2 });
    expect(await statesOf(ctx, id)).toEqual([[1, "approved"]]);
  });

  it("names on an item each chain whose commits changed its files, lists those items on the chain, whole review's chains too, and shows neither on a settled review or asks git with no chain", async () => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    const id = await reviewed(ctx);
    expect([(await itemView(ctx, id, ITEM)).changedFor, reader.trailed]).toEqual([[], 0]);
    await good(startChain(ctx, id));
    await good(startChain(ctx, id, { kind: "review" }, "Order the chapters by risk."));
    ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.write("src/new-name.ts", "export function helper() {\n  return 'helped';\n}\n");
    ctx.repo.commit(`Say what b must fit\n\nReview-Comment: ${id}/1`);
    ctx.repo.write("src/added.ts", "export const added = false;\n");
    ctx.repo.commit(`Order the chapters by risk\n\nReview-Comment: ${id}/2\nReview-Comment: ${id}/9`);
    await refresh(ctx, id);
    const lines = async () => {
      const [constants, helper] = [await itemView(ctx, id, ITEM), await itemView(ctx, id, "rename-helper")];
      const whole = (await view(ctx, id)).chains;
      return [constants.changedFor, helper.changedFor, constants.chains.map((c) => [c.n, c.alsoChanged]), whole.map((c) => [c.n, c.alsoChanged])];
    };
    expect(await lines()).toEqual([
      [{ chain: 2, item: null }],
      [{ chain: 1, item: { id: ITEM, title: "Constants grow a fourth" } }],
      [[1, [{ id: "rename-helper", title: "The helper's file is renamed" }]]],
      [[2, [{ id: ITEM, title: "Constants grow a fourth" }]]],
    ]);

    await act(ctx, id, { kind: "settle", settled: true });
    expect(await lines()).toEqual([[], [], [[1, []]], [[2, []]]]);
  });

  it("keeps a removed item's chains, stamped, and shows none of them on a later item of the same id", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await good(startChain(ctx, id));
    await good(startChain(ctx, id, { kind: "item", item: "rename-helper" as ItemId }, "Keep the old name."));
    expect(await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: [ITEM] }))).toMatchObject({ removed: [ITEM] });
    expect(rows(ctx, "SELECT n, item_gone_at IS NOT NULL AS gone FROM chain ORDER BY n")).toEqual([
      { n: 1, gone: 1 },
      { n: 2, gone: 0 },
    ]);
    expect(await refused(ctx, id, { kind: "request_chain", chain: 1, text: "Why?" })).toEqual({
      status: 409,
      code: "invalid_action",
      message: "This chain's item was removed from the review, so the chain takes no more words.",
    });
    // It can still be resolved.
    await act(ctx, id, { kind: "withdraw_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    expect(rows(ctx, "SELECT n, approved_at IS NOT NULL AS approved FROM chain WHERE n = 1")).toEqual([{ n: 1, approved: 1 }]);
    expect(await bad(startChain(ctx, id))).toEqual({ status: 404, code: "not_found", message: `review ${id} has no item ${ITEM}` });

    await good(
      agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
        thread: null,
        files: { "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]), "items/app-constants/item.json": itemJson({ ...CONSTANTS, cons: COSTS }) },
      }),
    );
    expect(await chainsOf(ctx, id)).toEqual([]);
    expect((await chainsOf(ctx, id, "rename-helper")).map(([n, , state]) => [n, state])).toEqual([[2, "open"]]);
    expect(await good(startChain(ctx, id))).toEqual({ chain: 3 });
    expect(await statesOf(ctx, id)).toEqual([[3, "open"]]);
  });

  it("lists every item's chains on the review's view, a removed item's among them, and counts an item with a chain the user hasn't approved as commented on", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const listedOf = async () => (await view(ctx, id)).itemChains.map((c) => [c.n, c.anchor.kind, c.anchor.kind === "review" ? null : c.anchor.item, c.state, c.gone, c.entries.map((e) => e.text)]);
    const reviewedOf = async () => {
      const v = await view(ctx, id);
      return [v.items.map((i) => [i.id, i.commented]), v.tally];
    };
    expect(await listedOf()).toEqual([]);
    await good(startChain(ctx, id));
    await good(startChain(ctx, id, { kind: "review" }, "Order the chapters by risk."));
    await good(startChain(ctx, id, { kind: "item", item: "rename-helper" as ItemId }, "Keep the old name."));
    // The chain about the whole review is the overview's, in `chains`, and the list holds the items' chains.
    expect(await listedOf()).toEqual([
      [1, "section", ITEM, "open", false, ["Say what b must fit."]],
      [3, "item", "rename-helper", "open", false, ["Keep the old name."]],
    ]);
    expect((await view(ctx, id)).chains.map((c) => c.n)).toEqual([2]);
    expect(await reviewedOf()).toEqual([
      [
        [ITEM, true],
        ["rename-helper", true],
      ],
      { total: 2, approved: 0, stale: 0, inThread: 0, commented: 2, none: 0 },
    ]);
    // The list counts the same, so Home agrees with the open review.
    expect((await good(ui<ReviewListing[]>(ctx, "GET", "/v1/ui/reviews")))[0]?.tally).toEqual({ total: 2, approved: 0, stale: 0, inThread: 0, commented: 2, none: 0 });

    // An item whose every chain is approved waits on the user's verdict again, and the item reads its approval first.
    await act(ctx, id, { kind: "withdraw_chain", chain: 3 as ChainN, expected: await displayed(ctx, id, 3) });
    await act(ctx, id, { kind: "approve_chain", chain: 3 as ChainN, expected: await displayed(ctx, id, 3) });
    expect(await refused(ctx, id, { kind: "approve", item: ITEM, expected: (await view(ctx, id)).items.find(i => i.id === ITEM)?.decisionToken })).toMatchObject({ code: "invalid_action" });
    await act(ctx, id, { kind: "withdraw_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    await act(ctx, id, { kind: "approve_chain", chain: 1 as ChainN, expected: await displayed(ctx, id, 1) });
    await act(ctx, id, { kind: "approve", item: ITEM });
    expect(await reviewedOf()).toEqual([
      [
        [ITEM, false],
        ["rename-helper", false],
      ],
      { total: 2, approved: 1, stale: 0, inThread: 0, commented: 0, none: 1 },
    ]);

    // A removed item's chains stay on the list, marked, and comment on no later item of the same id.
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: ["rename-helper"] }));
    expect(await listedOf()).toEqual([
      [1, "section", ITEM, "approved", false, ["Say what b must fit."]],
      [3, "item", "rename-helper", "approved", true, ["Keep the old name."]],
    ]);
  });

  it("goes with its review when the review is deleted, and leaves another review's", async () => {
    const ctx = await setup();
    const doomed = await reviewed(ctx);
    const kept = await reviewed(ctx);
    await good(startChain(ctx, doomed));
    await good(startChain(ctx, doomed, { kind: "review" }, "Order the chapters by risk."));
    await act(ctx, doomed, { kind: "request_chain", chain: 1 as ChainN, text: "And name the limit." });
    await good(startChain(ctx, kept));
    await act(ctx, doomed, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    expect(await good(ui<{ deleted: ReviewId }>(ctx, "DELETE", `/v1/ui/reviews/${doomed}`))).toEqual({ deleted: doomed });
    expect(rows(ctx, "SELECT review_id, n FROM chain")).toEqual([{ review_id: kept, n: 1 }]);
    expect(rows(ctx, "SELECT review_id, chain_n, seq FROM chain_entry")).toEqual([{ review_id: kept, chain_n: 1, seq: 1 }]);
    expect(await bad(startChain(ctx, doomed))).toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("rounds", () => {
  const ITEM = "app-constants" as ItemId;
  /** The thread `review new --thread` attached, which writes the review and so is its author. */
  const AUTHOR = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  /** The first thread the fake T3 starts. */
  const STARTED = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const CLOSED_MID_SEND = "revdoc closed while sending this. The message may have arrived. Check Activity before retrying.";
  const T3_ERROR = "t3 did not answer within 15 s";

  /** `seeded` with the author attached, which T3 has, idle. */
  async function authored(ctx: Ctx): Promise<ReviewId> {
    ctx.bridge.statuses.set(AUTHOR, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
    return seeded(ctx, AUTHOR);
  }
  /** Two chains in the open round: one on the first item with two requests, and one about the whole review. */
  const retry = async (ctx: Ctx, id: ReviewId, round: number) => {
    await act(ctx, id, { kind: "retry_round", round: round as RoundN });
    await ctx.server.service.idle();
  };
  const roundsOf = async (ctx: Ctx, id: ReviewId) => (await view(ctx, id)).rounds;
  const poll = (ctx: Ctx) => ctx.server.service.pollRounds();
  const polls = async (ctx: Ctx, count: number) => {
    for (let i = 0; i < count; i += 1) await poll(ctx);
  };
  /** `review reply` from a thread, the author unless another is named. */
  /** A chain's log as the author reads it, without the times. */
  const ending = (ctx: Ctx) => `\nIf \`review\` is not on your PATH, run it as \`node "${cliPath()}"\`.\nSet REVIEW_HOME=${resolve(ctx.home)} on every review command.`;

  describe("a sync or a tighten", () => {
    const NOTHING_TO_SYNC = { status: 409, code: "invalid_action", message: "Every item matches the code, and every changed file has an item, so there is nothing to sync." };
    const NOTHING_TO_TIGHTEN = { status: 409, code: "invalid_action", message: "No item's words draw a warning, the review has a reading order, and its PR description is written and draws none, so there is nothing to tighten." };
    const SYNC_UNDERWAY = { status: 409, code: "invalid_action", message: "A sync round is still being sent or worked on. Send another once the author has finished." };
    const TIGHTEN_UNDERWAY = { status: 409, code: "invalid_action", message: "A tighten round is still being sent or worked on. Send another once the author has finished." };
    const IN_ORDER = [
      { why: "The helper moves", items: ["rename-helper"] },
      { why: "Constants grow", items: ["app-constants"] },
    ];
    const syncMessage = (ctx: Ctx, id: ReviewId, round: number, counts: string) =>
      `[review] review ${id} · round ${round} · sync\nThe tip's code moved since the review last matched it. ${counts}\nBring each item up to date with the code, and cover each file with an item. Change no code.\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
    const NO_ORDER = "This review has no reading order.\nTighten this review: write the reading order. Change no code.";
    const tightenMessage = (ctx: Ctx, id: ReviewId, round: number) =>
      `[review] review ${id} · round ${round} · tighten\n${NO_ORDER}\n\nHandle with the use-review skill: run \`review context ${id}\`.${ending(ctx)}`;
    const ONLY_LEGACY = "No item reads behind the code, and 1 changed file has no item.";
    const sendChore = async (ctx: Ctx, id: ReviewId, kind: "send_sync" | "send_tighten") => {
      await act(ctx, id, { kind });
      await ctx.server.service.idle();
    };
    const chores = async (ctx: Ctx, id: ReviewId) => {
      const v = await view(ctx, id);
      return { sync: v.sync, tighten: v.tighten };
    };
    /** Moves the tip on, so the first item reads behind the code. */
    const moveTip = (ctx: Ctx) => {
      ctx.repo.write("src/app.ts", "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
      ctx.repo.commit("b is 21 now");
    };
    /** Commits both items as they are, or with the renamed helper's item listing the deleted legacy.txt too, and `extra` in review.json. */
    const commitAll = (ctx: Ctx, id: ReviewId, thread: ThreadId | null, cover: boolean, extra: Record<string, unknown> = {}) =>
      good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], extra),
            "items/app-constants/item.json": itemJson(CONSTANTS),
            "items/rename-helper/item.json": itemJson(cover ? { ...RENAME, files: [...RENAME.files, "legacy.txt"] } : RENAME),
          },
        }),
      );
    /** Pulls one item as `review pull --item` does and commits the copy as it came. */
    const commitPulled = async (ctx: Ctx, id: ReviewId, thread: ThreadId, item: string) => {
      const pulled = await good(agent<PullResult>(ctx, "GET", `/v1/agent/reviews/${id}/pull?item=${item}`));
      return good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread, files: pulled.files }));
    };
    const running = (ctx: Ctx, thread: ThreadId) =>
      ctx.bridge.statuses.set(thread, { kind: "ok", status: { status: "running", activeRunId: "run:9", latestRunId: "run:9", pending: 0, link: null, worktreePath: null } });

    it.each(["send_sync", "send_tighten"] as const)("keeps old evidence historical until corrected during %s", async kind => {
      const ctx = await setup(), id = await authored(ctx);
      const root = "/v1/agent/reviews/" + id;
      const file = "items/app-constants/item.json";
      const pull = () => good(agent<PullResult>(ctx, "GET", root + "/pull?item=app-constants"));
      const item = (b: number, summary = "The constants change.") => itemJson({ ...CONSTANTS, summary,
        excerpts: [{ file: "src/app.ts", after: "export const b = " + b + ";" }] });
      const original = await pull();
      await good(agent(ctx, "POST", root + "/commit", { thread: null, basis: original.basis, files: { ...original.files, [file]: item(20) } }));
      moveTip(ctx);
      await refresh(ctx, id);
      await sendChore(ctx, id, kind);
      const { basis, files } = await pull();
      const commit = (content: ReturnType<typeof itemJson>) => agent(ctx, "POST", root + "/commit", { thread: AUTHOR, basis, files: { ...files, [file]: content } });
      const freshness = async () => (await contextOf(ctx, id, AUTHOR)).items.find(i => i.id === ITEM)?.freshness;
      if (kind === "send_sync") {
        expect((await bad(commit(files[file]!))).code).toBe("validation_failed");
        expect(await freshness()).toBe("behind");
        await good(commit(item(21)));
        expect(await freshness()).toBe("current");
      } else {
        expect((await bad(commit(item(99, "Reworded.")))).code).toBe("validation_failed");
        await good(commit(item(20, "Reworded.")));
        expect(await freshness()).toBe("behind");
      }
    });

    it("sends a sync to the author at rest, gives it the work, says what is left after each commit, and reads the round over once the author rests", async () => {
      let ctx = await setup();
      const id = await authored(ctx);
      moveTip(ctx);
      await refresh(ctx, id);
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 1, uncovered: 1, round: null }, tighten: null });

      await sendChore(ctx, id, "send_sync");
      expect(ctx.bridge.sent).toEqual([{ thread: AUTHOR, message: syncMessage(ctx, id, 1, "1 item reads behind the code, and 1 changed file has no item.") }]);
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 1, uncovered: 1, round: { n: 1, status: { kind: "working" } } }, tighten: null });
      // A sync is no changes round, so the window's list of rounds is as it was.
      expect(await roundsOf(ctx, id)).toEqual({ open: [], underway: [] });
      expect(rows(ctx, "SELECT n, kind, author_n, sent_at IS NOT NULL AS sent, over_at FROM round")).toEqual([{ n: 1, kind: "sync", author_n: 1, sent: 1, over_at: null }]);
      expect(ctx.bridge.started).toHaveLength(1);

      const context = await contextOf(ctx, id, AUTHOR);
      expect([context.rounds, context.thread?.author, context.next]).toEqual([
        { rounds: [], chains: [], sync: { behind: [ITEM], uncovered: ["legacy.txt"], unread: null, rounds: [1] }, tighten: null },
        true,
        [`review pull ${id} --item ${ITEM}`, `review pull ${id}`, `review commit ${id} --note "<what changed>"`],
      ]);

      // Each commit from the author says what the sync still asks for. A whole copy committed unchanged says nothing of
      // an item's words, so the item still reads behind. The item pulled alone and committed unchanged says they still
      // hold. A commit from no thread says nothing of the sync.
      expect((await commitAll(ctx, id, AUTHOR, false)).sync).toEqual({ behind: [ITEM], uncovered: ["legacy.txt"], unread: null });
      expect((await commitPulled(ctx, id, AUTHOR, ITEM)).sync).toEqual({ behind: [], uncovered: ["legacy.txt"], unread: null });
      expect((await commitAll(ctx, id, null, true)).sync).toBeNull();
      expect((await commitAll(ctx, id, AUTHOR, true)).sync).toEqual({ behind: [], uncovered: [], unread: null });
      expect(await refused(ctx, id, { kind: "send_sync" })).toEqual(SYNC_UNDERWAY);

      // The author's run comes to rest. Two idle readings say so, and the round is over.
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 0, uncovered: 0, round: null }, tighten: null });
      const [over] = rows(ctx, "SELECT over_at FROM round WHERE n = 1");
      expect(typeof over?.over_at).toBe("string");
      const rested = await contextOf(ctx, id, AUTHOR);
      expect([rested.rounds, rested.todo, rested.next]).toEqual([null, [NOTHING_WAITING], []]);
      expect(await refused(ctx, id, { kind: "send_sync" })).toEqual(NOTHING_TO_SYNC);

      // The author runs again, for the user in T3, and the app restarts. The round stays over, and nothing reads the author for it.
      running(ctx, AUTHOR);
      const asked = ctx.bridge.asked.length;
      await polls(ctx, 2);
      ctx = await restarted(ctx);
      await polls(ctx, 2);
      expect([await chores(ctx, id), ctx.bridge.asked.length, rows(ctx, "SELECT over_at FROM round WHERE n = 1")]).toEqual([
        { sync: { behind: 0, uncovered: 0, round: null }, tighten: null },
        asked,
        [over],
      ]);
    });

    it("starts an author with the sync as its first message when the review has none", async () => {
      const ctx = await setup();
      const id = await seeded(ctx);
      await sendChore(ctx, id, "send_sync");
      expect(ctx.bridge.started.map((s) => [s.title, s.message, s.worktree])).toEqual([["Make the requested changes: Feature work", syncMessage(ctx, id, 1, ONLY_LEGACY), null]]);
      expect([ctx.bridge.sent, rows(ctx, `SELECT author_n FROM review WHERE id = '${id}'`), rows(ctx, "SELECT n, kind, author_n FROM round")]).toEqual([
        [],
        [{ author_n: 1 }],
        [{ n: 1, kind: "sync", author_n: 1 }],
      ]);
      expect((await view(ctx, id)).threads.map((t) => [t.n, t.scope, t.thread])).toEqual([[1, { kind: "review", purpose: "rounds" }, STARTED]]);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
      expect((await contextOf(ctx, id, STARTED)).rounds?.sync).toEqual({ behind: [], uncovered: ["legacy.txt"], unread: null, rounds: [1] });
      // The send started the author, so the round stores that it knew the author had no run before it.
      expect(rows(ctx, "SELECT prior_known, prior_run FROM round")).toEqual([{ prior_known: 1, prior_run: null }]);
    });

    it("refuses a sync with nothing to sync, a tighten with nothing to tighten, and either on a review with no items, and writes no round", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await commitAll(ctx, id, null, true, { path: IN_ORDER });
      expect(await chores(ctx, id)).toEqual({ sync: { behind: 0, uncovered: 0, round: null }, tighten: null });
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "send_tighten" })]).toEqual([NOTHING_TO_SYNC, NOTHING_TO_TIGHTEN]);
      expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent, ctx.bridge.started.length]).toEqual([[], [], 1]);
      // A review with no items is still being written, so each changed file reads as one with no item, and the agent
      // writing it covers them. It has nothing to sync, and nothing to tighten.
      const empty = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Empty", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
      expect((await chores(ctx, empty)).sync.uncovered).toBeGreaterThan(0);
      expect([await refused(ctx, empty, { kind: "send_sync" }), await refused(ctx, empty, { kind: "send_tighten" })]).toEqual([
        { status: 409, code: "invalid_action", message: "This review has no items yet, so there is nothing to sync. The agent that writes it covers every changed file." },
        NOTHING_TO_TIGHTEN,
      ]);
      expect([rows(ctx, "SELECT n FROM round"), ctx.bridge.sent, ctx.bridge.started.length]).toEqual([[], [], 1]);
    });

    it("refuses a sync while git can't be read", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await authored(ctx);
      reader.failNext("git broke");
      expect(await refused(ctx, id, { kind: "send_sync" })).toMatchObject({ status: 409, code: "git_unavailable" });
      expect(rows(ctx, "SELECT n FROM round")).toEqual([]);
    });

    it("keeps the active tighten wording-only while a sync is queued", async () => {
      const ctx = await setup(), id = await authored(ctx);
      await sendChore(ctx, id, "send_tighten");
      moveTip(ctx);
      const path = "/v1/agent/reviews/" + id;
      const pull = () => good(agent<PullResult>(ctx, "GET", path + "/pull?item=app-constants"));
      const copy = await pull();
      await sendChore(ctx, id, "send_sync");
      const files = { ...copy.files, "items/app-constants/item.json": itemJson({ ...CONSTANTS, title: "A clearer title" }) };
      await good(agent(ctx, "POST", path + "/commit", { thread: AUTHOR, basis: copy.basis, files }));
      const freshness = async () => (await contextOf(ctx, id, AUTHOR)).items.find(i => i.id === ITEM)?.freshness;
      expect(await freshness()).toBe("behind");
      ctx.bridge.finish(AUTHOR);
      const sync = await pull();
      await good(agent(ctx, "POST", path + "/commit", { thread: AUTHOR, basis: sync.basis, files: sync.files }));
      expect(await freshness()).toBe("current");
    });

    it("keeps the current sync authorised when a tighten is queued on the same writer", async () => {
      const ctx = await setup(), id = await authored(ctx);
      await sendChore(ctx, id, "send_sync");
      const first = ctx.bridge.grant(AUTHOR)!;
      await sendChore(ctx, id, "send_tighten");
      expect(ctx.bridge.grant(AUTHOR)).toEqual(first);
      await commitAll(ctx, id, AUTHOR, true);
      ctx.bridge.finish(AUTHOR);
      expect(ctx.bridge.grant(AUTHOR)?.run).not.toBe(first.run);
      await commitAll(ctx, id, AUTHOR, true);
      expect(ctx.bridge.sent).toHaveLength(2);
    });

    it("uses a fresh writer for a new sync after bringing a settled review back", async () => {
      const ctx = await setup(), id = await authored(ctx);
      await act(ctx, id, { kind: "settle", settled: true });
      await act(ctx, id, { kind: "settle", settled: false });
      await sendChore(ctx, id, "send_sync");
      const next = ctx.bridge.started.at(-1)!.thread;
      expect(next).not.toBe(AUTHOR);
      await commitAll(ctx, id, next, true);
      expect(ctx.bridge.sent).toEqual([]);
    });

    it("refuses a second sync or tighten while one is underway, and both on a settled review, with the rounds still out read as stopped", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await sendChore(ctx, id, "send_sync");
      await sendChore(ctx, id, "send_tighten");
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "send_tighten" })]).toEqual([SYNC_UNDERWAY, TIGHTEN_UNDERWAY]);
      expect(rows(ctx, "SELECT n, kind FROM round ORDER BY n")).toEqual([
        { n: 1, kind: "sync" },
        { n: 2, kind: "tighten" },
      ]);
      expect((await refused(ctx, id, {kind: "settle", settled: true})).message).toMatch(/session/);
    });

    it("keeps T3's words on a sync it refused, sends it on Retry, and retries a run that failed and an author T3 lost", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendMode = "fail";
      await sendChore(ctx, id, "send_sync");
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT n, author_n, sent_at, send_error FROM round")]).toEqual([
        { n: 1, status: { kind: "unsent", error: T3_ERROR } },
        [{ n: 1, author_n: null, sent_at: null, send_error: T3_ERROR }],
      ]);
      ctx.bridge.sendMode = "deliver";
      await retry(ctx, id, 1);
      const sent = { thread: AUTHOR, message: syncMessage(ctx, id, 1, ONLY_LEGACY) };
      expect([ctx.bridge.sent, (await chores(ctx, id)).sync.round]).toEqual([[sent], { n: 1, status: { kind: "working" } }]);

      ctx.bridge.finish(AUTHOR, true);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at FROM round")]).toEqual([{ n: 1, status: { kind: "failed" } }, [{ over_at: null }]]);
      await retry(ctx, id, 1);
      expect([ctx.bridge.sent, (await chores(ctx, id)).sync.round]).toEqual([[sent, sent], { n: 1, status: { kind: "working" } }]);

      ctx.bridge.gone(AUTHOR);
      await ctx.server.service.pollAsks();
      await poll(ctx);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "lost" } });
      await retry(ctx, id, 1);
      expect((await chores(ctx, id)).sync.round?.status).toMatchObject({ kind: "unsent", error: expect.stringContaining("release") });
      expect(ctx.bridge.started).toHaveLength(1);
      const lease = (await view(ctx, id)).coordination!.leases[0]!;
      expect(await ctx.server.service.coordinate(id, { kind: "release_session", operation: lease.holder.id, confirmedStopped: true })).toMatchObject({ ok: true });
      await retry(ctx, id, 1);
      expect([ctx.bridge.started.slice(1).map((s) => s.message), rows(ctx, "SELECT n, author_n FROM round"), (await chores(ctx, id)).sync.round]).toEqual([
        [sent.message],
        [{ n: 1, author_n: 2 }],
        { n: 1, status: { kind: "working" } },
      ]);
      ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
    });

    it("sends a tighten to the author, gives it the work and validate, and reads the round over once the author rests, after a restart too", async () => {
      let ctx = await setup();
      const id = await authored(ctx);
      await sendChore(ctx, id, "send_tighten");
      expect(ctx.bridge.sent).toEqual([{ thread: AUTHOR, message: tightenMessage(ctx, id, 1) }]);
      expect([(await chores(ctx, id)).tighten, await roundsOf(ctx, id), rows(ctx, "SELECT n, kind, author_n FROM round")]).toEqual([
        { n: 1, status: { kind: "working" } },
        { open: [], underway: [] },
        [{ n: 1, kind: "tighten", author_n: 1 }],
      ]);
      const context = await contextOf(ctx, id, AUTHOR);
      expect([context.rounds, context.next]).toEqual([
        { rounds: [], chains: [], sync: null, tighten: { items: [], hasPath: false, pr: "ok", rounds: [1] } },
        [`review pull ${id}`, `review validate ${id}`, `review commit ${id} --note "<what changed>"`],
      ]);

      // The tip moves while the tighten is out. An author owing a tighten alone reads no code, so an item it rewords
      // with the same files still reads behind the code.
      moveTip(ctx);
      const reworded = await good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread: AUTHOR,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
            "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "The constants grow by one." }),
            "items/rename-helper/item.json": itemJson(RENAME),
          },
        }),
      );
      expect([reworded.changed, (await contextOf(ctx, id, AUTHOR)).items.map((i) => [i.id, i.freshness])]).toEqual([
        ["app-constants"],
        [
          ["app-constants", "behind"],
          ["rename-helper", "current"],
        ],
      ]);

      // The author writes the reading order. Its commit says nothing of a sync, since no sync round is out.
      expect((await commitAll(ctx, id, AUTHOR, false, { path: IN_ORDER })).sync).toBeNull();
      expect(await refused(ctx, id, { kind: "send_tighten" })).toEqual(TIGHTEN_UNDERWAY);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).tighten, (await contextOf(ctx, id, AUTHOR)).rounds]).toEqual([null, null]);
      expect(await refused(ctx, id, { kind: "send_tighten" })).toEqual(NOTHING_TO_TIGHTEN);

      running(ctx, AUTHOR);
      const asked = ctx.bridge.asked.length;
      ctx = await restarted(ctx);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).tighten, ctx.bridge.asked.length, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, asked, [{ over: 1 }]]);
    });

    it("asks for the PR description beside the reading order when the review has none, and has nothing to tighten once the author writes it", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      // The author's commit leaves pr out, which keeps the stored one, so the description is taken off in the store.
      const db = new DatabaseSync(dbFile(ctx.home));
      db.prepare("UPDATE review SET pr_json = NULL WHERE id = ?").run(id);
      db.close();
      await commitAll(ctx, id, null, false, { path: IN_ORDER });
      expect([(await view(ctx, id)).pr, (await view(ctx, id)).needsTightening]).toEqual([null, 0]);
      await sendChore(ctx, id, "send_tighten");
      expect(ctx.bridge.sent.map((s) => s.message.split("\n").slice(0, 3))).toEqual([
        [
          `[review] review ${id} · round 1 · tighten`,
          "This review has no PR description.",
          "Tighten this review: keep the reading order, and place any item it leaves out. Last, write the PR description in review.json's pr, from what the items say. Change no code.",
        ],
      ]);
      expect((await contextOf(ctx, id, AUTHOR)).rounds?.tighten).toEqual({ items: [], hasPath: true, pr: "missing", rounds: [1] });
      // The author writes it, reading no code, and once it rests there is nothing left to tighten.
      expect(await commitAll(ctx, id, AUTHOR, false, { pr: PR })).toMatchObject({ pr: true, warnings: [] });
      expect((await view(ctx, id)).pr).toEqual(PR);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect(await refused(ctx, id, { kind: "send_tighten" })).toEqual(NOTHING_TO_TIGHTEN);
    });

    it("stamps under a sync only an item the author's commit says it read: one it rewrote, or one it committed alone", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      moveTip(ctx);
      ctx.repo.write("src/new-name.ts", "export const renamed = 2;\n");
      ctx.repo.commit("the helper changes");
      await sendChore(ctx, id, "send_sync");
      expect((await contextOf(ctx, id, AUTHOR)).rounds?.sync?.behind).toEqual(["app-constants", "rename-helper"]);
      // A whole copy with one item rewritten: that item is stamped, and the one committed as it was still reads behind.
      const whole = await good(
        agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
          thread: AUTHOR,
          files: {
            "review.json": manifest(id, undefined, ["app-constants", "rename-helper"]),
            "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "b is 21 now." }),
            "items/rename-helper/item.json": itemJson(RENAME),
          },
        }),
      );
      expect([whole.changed, whole.unchanged, whole.sync?.behind]).toEqual([["app-constants"], 1, ["rename-helper"]]);
      // That item pulled alone and committed unchanged says its words still hold.
      const path = "/v1/agent/reviews/" + id;
      const before = await good(agent<PullResult>(ctx, "GET", path + "/pull?item=app-constants"));
      const alone = await commitPulled(ctx, id, AUTHOR, "rename-helper");
      expect([alone.changed, alone.unchanged, alone.sync?.behind]).toEqual([[], 1, []]);
      // Restamping alone invalidates another folder even when no item text changed.
      const stale = await bad(agent(ctx, "POST", path + "/commit", { thread: AUTHOR, basis: before.basis, files: before.files }));
      expect(stale.message).toContain("--out");
    });

    it("stops a sync whose author shows no run after it, without ending it, and sends it again on Retry", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendStartsRun = false;
      await sendChore(ctx, id, "send_sync");
      await polls(ctx, QUIET_POLLS - 1);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
      await poll(ctx);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at FROM round")]).toEqual([{ n: 1, status: { kind: "stopped" } }, [{ over_at: null }]]);
      // The round is not over, so the author still owes its work.
      expect((await contextOf(ctx, id, AUTHOR)).rounds?.sync?.rounds).toEqual([1]);
      ctx.bridge.sendStartsRun = true;
      await retry(ctx, id, 1);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
    });

    it("refuses Retry of a sync a newer sync replaced, and sends the newer one again", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      moveTip(ctx);
      ctx.bridge.sendMode = "fail";
      await sendChore(ctx, id, "send_sync");
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.sendStartsRun = false;
      await sendChore(ctx, id, "send_sync");
      expect(rows(ctx, "SELECT n, kind, sent_at IS NOT NULL AS sent FROM round")).toEqual([
        { n: 1, kind: "sync", sent: 0 },
        { n: 2, kind: "sync", sent: 1 },
      ]);
      expect(await refused(ctx, id, { kind: "retry_round", round: 1 as RoundN })).toEqual({
        status: 409,
        code: "invalid_action",
        message: "A newer sync round was sent after this one and asks for all it did, so only the newer one can be sent again.",
      });
      await polls(ctx, QUIET_POLLS);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 2, status: { kind: "stopped" } });
      ctx.bridge.sendStartsRun = true;
      await retry(ctx, id, 2);
      expect([ctx.bridge.sent.length, (await chores(ctx, id)).sync.round]).toEqual([2, { n: 2, status: { kind: "working" } }]);
    });

    describe("across a restart, from the author's runs the round stored", () => {
      const SEEN = "SELECT prior_known, prior_run, ran_at IS NOT NULL AS ran FROM round";
      /**
       * A sync sent to the author, read once as the send leaves it, and the app restarted. The watch knew nothing of the
       * author before the send, so that reading is what the round stores: the run it shows, and whether it shows one going.
       */
      const sentThenRestarted = async (startsRun: boolean) => {
        let ctx = await setup();
        const id = await authored(ctx);
        moveTip(ctx);
        ctx.bridge.sendStartsRun = startsRun;
        await sendChore(ctx, id, "send_sync");
        expect(rows(ctx, SEEN)).toEqual([startsRun ? { prior_known: 1, prior_run: `run:${AUTHOR}:ordinal:2`, ran: 1 } : { prior_known: 1, prior_run: `run:${AUTHOR}:ordinal:1`, ran: 0 }]);
        ctx = await restarted(ctx);
        return { ctx, id };
      };

      it("reads a sync over whose run ended while the app was closed", async () => {
        const { ctx, id } = await sentThenRestarted(true);
        ctx.bridge.finish(AUTHOR);
        await polls(ctx, 2);
        expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
      });

      it("reads a sync working whose run is still going, then over once it ends", async () => {
        const { ctx, id } = await sentThenRestarted(true);
        await poll(ctx);
        expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
        ctx.bridge.finish(AUTHOR);
        await polls(ctx, 2);
        expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at IS NOT NULL AS over FROM round")]).toEqual([null, [{ over: 1 }]]);
      });

      it("stops a sync whose author shows no run at all, without ending it", async () => {
        const { ctx, id } = await sentThenRestarted(false);
        await polls(ctx, QUIET_POLLS - 1);
        expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "working" } });
        await poll(ctx);
        expect([(await chores(ctx, id)).sync.round, rows(ctx, "SELECT over_at FROM round")]).toEqual([{ n: 1, status: { kind: "stopped" } }, [{ over_at: null }]]);
      });
    });

    it("reports unavailable Git in sync context and refuses a publication without a readable comparison", async () => {
      const reader = new TestGit();
      const ctx = await setup(reader);
      const id = await authored(ctx);
      moveTip(ctx);
      await sendChore(ctx, id, "send_sync");
      reader.failNext("git broke");
      const sync = (await contextOf(ctx, id, AUTHOR)).rounds?.sync;
      expect([sync?.behind, sync?.uncovered, sync?.unread]).toEqual([[], [], expect.stringContaining("git broke")]);
      reader.failNext("git broke");
      const { basis } = await good(agent<PullResult>(ctx, "GET", "/v1/agent/reviews/" + id + "/pull"));
      reader.failNext("git broke");
      expect(await bad(agent(ctx, "POST", "/v1/agent/reviews/" + id + "/commit", {
        basis, thread: AUTHOR, files: { "review.json": manifest(id) },
      }))).toMatchObject({ code: "git_unavailable" });
    });

    it("refuses a sync, and its Retry, while no checkout has the tip out, and sends a tighten all the same", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendMode = "fail";
      await sendChore(ctx, id, "send_sync");
      ctx.bridge.sendMode = "deliver";
      git(ctx.repo.root, "branch", "feature-2", "feature");
      await act(ctx, id, { kind: "set_refs", base: "main", tip: "feature-2" });
      const NO_CHECKOUT = { status: 409, code: "invalid_action", message: "No checkout has feature-2 out, so the author has nowhere to work on it. Check it out, then send the round again." };
      expect([await refused(ctx, id, { kind: "send_sync" }), await refused(ctx, id, { kind: "retry_round", round: 1 })]).toEqual([NO_CHECKOUT, NO_CHECKOUT]);
      await sendChore(ctx, id, "send_tighten");
      expect(rows(ctx, "SELECT n, kind, sent_at IS NOT NULL AS sent FROM round ORDER BY n")).toEqual([
        { n: 1, kind: "sync", sent: 0 },
        { n: 2, kind: "tighten", sent: 1 },
      ]);
    });

    it("asks only for the latest sync: one sent after the last failed takes its place, and only it ends", async () => {
      const ctx = await setup();
      const id = await authored(ctx);
      await sendChore(ctx, id, "send_sync");
      ctx.bridge.finish(AUTHOR, true);
      await polls(ctx, 2);
      expect((await chores(ctx, id)).sync.round).toEqual({ n: 1, status: { kind: "failed" } });
      await sendChore(ctx, id, "send_sync");
      expect([(await contextOf(ctx, id, AUTHOR)).rounds?.sync?.rounds, (await chores(ctx, id)).sync.round]).toEqual([[2], { n: 2, status: { kind: "working" } }]);
      ctx.bridge.finish(AUTHOR);
      await polls(ctx, 2);
      expect(rows(ctx, "SELECT n, over_at IS NOT NULL AS over FROM round ORDER BY n")).toEqual([
        { n: 1, over: 0 },
        { n: 2, over: 1 },
      ]);
      // Nothing is owed now, so the author is not read again.
      const asked = ctx.bridge.asked.length;
      await polls(ctx, 2);
      expect(ctx.bridge.asked.length).toBe(asked);
    });

    it("reads a tighten the app closed while sending as not sent, and sends it on Retry", async () => {
      let ctx = await setup();
      const id = await authored(ctx);
      ctx.bridge.sendMode = "hang";
      await act(ctx, id, { kind: "send_tighten" });
      await vi.waitFor(() => expect(ctx.bridge.held).toBe(1), 10_000);
      expect((await chores(ctx, id)).tighten).toEqual({ n: 1, status: { kind: "sending" } });
      ctx = await restarted(ctx);
      ctx.bridge.sendMode = "deliver";
      ctx.bridge.release();
      expect((await chores(ctx, id)).tighten).toEqual({ n: 1, status: { kind: "unsent", error: CLOSED_MID_SEND } });
      await retry(ctx, id, 1);
      expect([ctx.bridge.sent.at(-1), (await chores(ctx, id)).tighten]).toEqual([{ thread: AUTHOR, message: tightenMessage(ctx, id, 1) }, { n: 1, status: { kind: "working" } }]);
    });
  });
});
