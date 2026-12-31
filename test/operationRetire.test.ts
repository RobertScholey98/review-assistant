import { afterEach, expect, it, vi } from "vitest";
import { PREPARE_CLOSE, type ItemId, type Result, type ReviewId, type ReviewView, type ThreadId, type UserAction } from "../src/core/types";
import { refresh, rows, seeded, setup, TestGit, view, type Ctx } from "./httpHarness";

const ITEM = "app-constants" as ItemId;
const SYNC = { kind: "send_sync" } as const;
const send = fetch;

/**
 * The page's modules, and what these tests use of them. This file is checked without the DOM's types, which the page's
 * modules need, so they are named here in a way the check does not follow.
 */
const PAGE: Record<"api" | "chainPage", string> = { api: "../src/renderer/api", chainPage: "../src/renderer/chainPage" };
type Page = {
  readonly api: { createApi(token: () => string): { act(id: ReviewId, action: UserAction): Promise<Result<ReviewView>> } };
  readonly chainPage: {
    syncRow(shown: { settled: boolean; items: number; sync: ReviewView["sync"]; tip: string; tipCheckout: string | null }): { readonly label: string; readonly off: string | null } | null;
  };
};

/**
 * The desktop page over a real host, with the answer to its first write lost on the way back. The answer is lost once
 * the host has given it, or, with `early`, while the host is still at work on the write. `ids` holds the operation ID
 * of each write in the order the page sent them, and `answers` what the host answered each. `close` asks the page what
 * the app asks before it quits.
 */
async function lossyPage(ctx: Ctx, early = false) {
  // The page keeps what a close asks about for as long as it lives, so each test has a page of its own.
  vi.resetModules();
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  const ids: string[] = [];
  const answers: Promise<Result<unknown>>[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const sent = send(path.startsWith("/") ? ctx.url + path : path, init);
    const operation = (init?.headers as Record<string, string> | undefined)?.["x-review-operation"];
    if (operation === undefined) return sent;
    ids.push(operation);
    const answer = sent.then((res) => res.clone().json() as Promise<Result<unknown>>);
    // A test that fails before it reads an answer closes the host under it.
    answer.catch(() => {});
    answers.push(answer);
    if (ids.length > 1) return sent;
    if (!early) await answer;
    throw new TypeError("The connection dropped.");
  });
  const { createApi } = (await import(PAGE.api)) as Page["api"];
  const { syncRow } = (await import(PAGE.chainPage)) as Page["chainPage"];
  const close = async (): Promise<boolean> => {
    const waits: Promise<boolean>[] = [];
    window.dispatchEvent(new CustomEvent(PREPARE_CLOSE, { detail: waits }));
    return (await Promise.all(waits)).every((safe) => safe);
  };
  /** The Sync row as the sidebar draws it from a view. */
  const sync = (shown: ReviewView) =>
    syncRow({ settled: shown.review.settledAt !== null, items: shown.items.length, sync: shown.sync, tip: shown.review.tip, tipCheckout: shown.tipCheckout });
  return { api: createApi(() => ctx.server.uiToken), ids, answers, close, sync };
}

/** A review whose author has finished writing it, with a commit since, so that the page offers Sync. */
async function behind(ctx: Ctx): Promise<{ readonly id: ReviewId; readonly author: ThreadId }> {
  const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  ctx.bridge.statuses.set(author, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
  const id = await seeded(ctx, author);
  ctx.repo.write("src/app.ts", "export const a = 100;\n");
  ctx.repo.commit("First edit");
  return { id, author };
}

const rounds = (ctx: Ctx) => rows(ctx, "SELECT n FROM round ORDER BY n");

afterEach(() => vi.unstubAllGlobals());

it("gives a Sync clicked after the page read the review afresh a new ID, so that it starts a second round", async () => {
  const ctx = await setup();
  const { id, author } = await behind(ctx);
  const { api, ids, answers, close, sync } = await lossyPage(ctx);
  expect(sync(await refresh(ctx, id))).toMatchObject({ label: "Sync", off: null });

  // The host sends the round, and its answer never reaches the page.
  expect((await api.act(id, SYNC)).ok).toBe(false);
  await ctx.server.service.idle();
  expect(await answers[0]).toMatchObject({ ok: true });
  expect(rounds(ctx)).toHaveLength(1);
  expect(await close()).toBe(false);

  // The author finishes the round, and then the code changes again.
  ctx.bridge.finish(author);
  await ctx.server.service.pollRounds();
  await ctx.server.service.pollRounds();
  ctx.repo.write("src/app.ts", "export const a = 999;\n");
  ctx.repo.commit("More changes");

  // The page reads the review as the host holds it now: no round at work, and Sync offered again.
  const fresh = await api.act(id, { kind: "check" });
  if (!fresh.ok) throw new Error(fresh.error.message);
  expect(fresh.data.sync?.round).toBeNull();
  expect(sync(fresh.data)).toMatchObject({ label: "Sync", off: null });
  // The first Sync still has no answer of its own, so a close goes on asking.
  expect(await close()).toBe(false);

  const next = await api.act(id, SYNC);
  await ctx.server.service.idle();
  expect(next.ok).toBe(true);
  // With the first one's ID the host would answer the old round again and start nothing.
  expect(rounds(ctx)).toHaveLength(2);
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
  expect(await close()).toBe(true);
});

it("sends a Sync clicked again before any read with the same ID, and the host starts one round", async () => {
  const ctx = await setup();
  const { id } = await behind(ctx);
  const { api, ids, close, sync } = await lossyPage(ctx);
  expect(sync(await refresh(ctx, id))).toMatchObject({ label: "Sync", off: null });

  expect((await api.act(id, SYNC)).ok).toBe(false);
  expect(await close()).toBe(false);
  // Nothing on the page says what became of the first, so this is the same Sync made again.
  const again = await api.act(id, SYNC);
  await ctx.server.service.idle();
  expect(again.ok).toBe(true);
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  expect(rounds(ctx)).toHaveLength(1);
  expect(rows(ctx, "SELECT operation FROM client_operation")).toEqual([{ operation: ids[0] }]);
  expect(await close()).toBe(true);
});

it("keeps the ID of a write the host is still running when the page reads the review, so the same click joins it", async () => {
  const reader = new TestGit();
  const ctx = await setup(reader);
  const id = await seeded(ctx);
  const row = (await view(ctx, id)).items.find((one) => one.id === ITEM)!;
  const approval = { kind: "approve", item: ITEM, expected: row.decisionToken, ...(row.reviewCheck && { confirmed: row.reviewCheck.token }), advance: true } as const;
  const { api, ids, answers, close } = await lossyPage(ctx, true);
  const held = reader.holdNext();
  try {
    // The page stops waiting while the host is still at work on the approval.
    expect((await api.act(id, approval)).ok).toBe(false);
    await held.asked;
    expect(rows(ctx, "SELECT operation, state FROM client_operation")).toEqual([{ operation: ids[0], state: "running" }]);

    // The host answers the read before it has made the approval, and says that it is still running it. The read is the
    // look at git, because a read of the view waits for the reading of git that the test holds back.
    const shown = await api.act(id, { kind: "check" });
    if (!shown.ok) throw new Error(shown.error.message);
    expect(shown.data.items.find((one) => one.id === ITEM)!.approval.state).toBe("none");

    // The page still shows the item unapproved, so the user approves it again.
    const again = api.act(id, approval);
    await vi.waitFor(() => expect(ids).toHaveLength(2));
    expect(ids[1]).toBe(ids[0]);
    held.letGo();
    expect((await again).ok).toBe(true);
    expect(await answers[0]).toMatchObject({ ok: true });
  } finally {
    held.letGo();
  }
  expect(rows(ctx, "SELECT subject, json_extract(record_json, '$.approved') AS approved FROM review_decision WHERE scope = 'item' ORDER BY seq")).toEqual([{ subject: ITEM, approved: 1 }]);
  expect(rows(ctx, "SELECT operation, state FROM client_operation")).toEqual([{ operation: ids[0], state: "done" }]);
  expect(await close()).toBe(true);
});
