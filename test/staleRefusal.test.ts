import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { failureLines } from "../src/cli/lines";
import { decisionDigest, decisionToken } from "../src/core/coverage";
import type { Comparison } from "../src/core/decisions/ranges";
import { QUIET_POLLS } from "../src/core/machines";
import { Git } from "../src/core/git";
import { ReviewReadings } from "../src/core/review/readings";
import type { ClientId } from "../src/core/sync/client";
import { itemToken, missingExpected, stale, whatMoved } from "../src/core/sync/stale";
import { SETTLED_REFUSAL } from "../src/core/conversation";
import type { ChainAnchor, ChainExpectation, ChainN, CommitResult, GitState, ItemId, NewReviewResult, Result, ReviewId, ReviewView, RoundN, Stale, StaleReason, ThreadId, UserAction, WorkspaceMark } from "../src/core/types";
import { RunHistory } from "../src/core/verification/history";
import type { Completion, VerificationAction } from "../src/core/verification/types";
import { Verification } from "../src/core/verification/verification";
import { dbFile } from "../src/server/appData";
import { git } from "./helpers";
import { type Ctx, CONSTANTS, PR, RENAME, TestGit, act, agent, bad, good, itemJson, itemView, manifest, refresh, refused, rows, seeded, setup, ui, view } from "./httpHarness";

const ITEM = "app-constants" as ItemId;
const PATH = "src/app.ts";
const MOVED = "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n";

const SAYS: Record<StaleReason, string> = {
  item_rewritten: "This item was rewritten after you read it. Read it as it is now, then decide again.",
  code_changed: "The code changed after you read it. Check the current code, then decide again.",
  decided_elsewhere: "A decision here was made or undone after you read it. Check how it stands now, then decide again.",
  check_needed: "The questions, requests or code to check on this item changed, or were not checked. Check them as they are now, then decide again.",
  read_again: "You read this before revdoc was updated. Read it as it is now, then decide again.",
  round_sent: "More than one round of this kind was sent after the one you saw. Check how the review stands now, then send it again if it is still needed.",
  tests_run: "These tests were run more than once after the run you saw. Check the latest result, then run them again if it is still needed.",
};

/** The answer to a write that has to be refused as stale: 409, and what moved. */
async function staleOf(pending: Promise<{ status: number; result: Result<unknown> }>): Promise<Stale> {
  const { status, result } = await pending;
  if (result.ok) throw new Error("expected the request to be refused");
  expect([status, result.error.code]).toEqual([409, "stale"]);
  return result.error as Stale;
}
const post = (ctx: Ctx, id: ReviewId, action: Record<string, unknown>) => ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, action);
const mark = (ctx: Ctx, id: ReviewId, data: Record<string, unknown>) => ui<WorkspaceMark>(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, { kind: "file", path: PATH, ...data });
const decisions = (ctx: Ctx) => rows(ctx, "SELECT * FROM review_decision");
const listed = (v: ReviewView, item: ItemId = ITEM) => v.items.find((i) => i.id === item)!;
const fileOf = (v: ReviewView, path = PATH) => v.files.find((f) => f.path === path)!;
function commitCode(ctx: Ctx, text = MOVED): void {
  ctx.repo.write(PATH, text);
  ctx.repo.commit("someone edited the code");
}
afterEach(() => vi.restoreAllMocks());
/** The comparison moves once, just before the service looks at it a second time. */
function moveAtSecondLook(ctx: Ctx): void {
  const look = ReviewReadings.prototype.lookAgain;
  vi.spyOn(ReviewReadings.prototype, "lookAgain").mockImplementationOnce(function (this: ReviewReadings, ...args) {
    commitCode(ctx, MOVED + "export const f = 6;\n");
    return look.apply(this, args);
  });
}

/** What a file decision is answered when its selection can't be one of the file's. */
const MALFORMED = "a file decision names the file's changes by their place, each once and in order. With `block` it checks or unchecks that one change of the selection in `previous`, and without it `value` is \"all\" or empty";
/** What a decision is answered when git can't be read at the last look before it would be stored. */
const UNREAD = (nothing: "approved" | "changed") => ({
  status: 409, code: "git_unavailable",
  message: `Git couldn't be read just now, so it isn't known whether the code changed. Refresh the comparison and try again. Nothing was ${nothing}.`,
});
/**
 * Git can't be read from the moment the service looks at the comparison a second time, until the function this answers
 * is called. Nothing in the repository changes. `first` runs just before that look.
 */
function unreadableAtSecondLook(first: () => void = () => {}): () => void {
  const state = Git.prototype.state;
  let gone = false;
  vi.spyOn(Git.prototype, "state").mockImplementation(async function (this: Git, ...args) {
    return gone ? { kind: "unavailable", reason: "Git can't read the repository." } : state.apply(this, args);
  });
  const look = ReviewReadings.prototype.lookAgain;
  vi.spyOn(ReviewReadings.prototype, "lookAgain").mockImplementationOnce(function (this: ReviewReadings, ...args) {
    first();
    gone = true;
    return look.apply(this, args);
  });
  return () => void (gone = false);
}

describe("the decision token", () => {
  const item = { id: ITEM, revision: 2, hash: "h" };
  const commits = { baseSha: "b", mergeBase: "m", tipSha: "t" };
  const token = itemToken(item, commits, 3, "f");
  const parts = (t: string) => [t.slice(0, 16), t.slice(16, 32), t.slice(32, 48), t.slice(48)];
  /** Which of the four parts of a token differ from the first one's. */
  const differs = (t: string) => parts(t).map((p, i) => p !== parts(token)[i]);

  it("keeps its form and is what the listing gives", () => {
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    const live = { git: { kind: "ok", ...commits } } as Comparison;
    expect(decisionToken(live, item, 3, "f")).toBe(token);
    expect(decisionToken(live, item)).toBe(itemToken(item, commits, 0, undefined));
    expect(decisionToken({ git: { kind: "unavailable", reason: "gone" } } as Comparison, item)).toBeUndefined();
  });

  it("has one part for each thing a decision rests on", () => {
    expect(differs(itemToken({ ...item, revision: 3 }, commits, 3, "f"))).toEqual([true, false, false, false]);
    expect(differs(itemToken({ ...item, hash: "i" }, commits, 3, "f"))).toEqual([true, false, false, false]);
    for (const moved of [{ baseSha: "x" }, { mergeBase: "x" }, { tipSha: "x" }])
      expect(differs(itemToken(item, { ...commits, ...moved }, 3, "f"))).toEqual([false, true, false, false]);
    expect(differs(itemToken(item, commits, 4, "f"))).toEqual([false, false, true, false]);
    expect(differs(itemToken(item, commits, 3, "g"))).toEqual([false, false, false, true]);
    expect(differs(itemToken(item, commits, 3, undefined))).toEqual([false, false, false, true]);
    // Another item's token differs in every part that names the item.
    expect(differs(itemToken({ ...item, id: "rename-helper" as ItemId }, commits, 3, "f"))).toEqual([true, false, true, true]);
  });

  it("names the first part that moved, in the order words, code, decision, check", () => {
    const rewritten = { ...item, revision: 3 }, pushed = { ...commits, tipSha: "x" };
    expect(whatMoved(token, token)).toBeNull();
    expect(whatMoved(token, null)).toBeNull();
    expect(whatMoved(token, undefined)).toBeNull();
    expect(whatMoved(token, itemToken(rewritten, pushed, 4, "g"))).toBe("item_rewritten");
    expect(whatMoved(token, itemToken(item, pushed, 4, "g"))).toBe("code_changed");
    expect(whatMoved(token, itemToken(item, commits, 4, "g"))).toBe("decided_elsewhere");
    expect(whatMoved(token, itemToken(item, commits, 3, "g"))).toBe("check_needed");
    // A token that is not this item's at all, or not a token, has the user read the item again.
    expect(whatMoved("a".repeat(64), token)).toBe("item_rewritten");
    expect(whatMoved("", token)).toBe("item_rewritten");
    expect(whatMoved(token + "0", token)).toBe("item_rewritten");
    expect(whatMoved(token.slice(0, 48), token)).toBe("check_needed");
  });

  it("tells the token from before it had parts, when it is the one for the item as it stands", () => {
    const git = { kind: "ok", ...commits } as GitState;
    const source = { git, item, sequence: 3, feedback: "f" };
    const old = decisionDigest(git, item, 3, "f")!;
    expect(old).toMatch(/^[a-f0-9]{64}$/);
    expect(whatMoved(old, token, source)).toBe("read_again");
    // With nothing to make the old token from, it is any token that differs.
    expect(whatMoved(old, token)).toBe("item_rewritten");
    expect(whatMoved(old, token, { ...source, git: { kind: "unavailable", reason: "gone" } })).toBe("item_rewritten");
    // An old token for the item as it was before something moved cannot say what moved. It differs in the first part.
    for (const before of [
      decisionDigest(git, { ...item, revision: 1 }, 3, "f"),
      decisionDigest({ ...git, tipSha: "x" } as GitState, item, 3, "f"),
      decisionDigest(git, item, 2, "f"),
      decisionDigest(git, item, 3, undefined),
      decisionDigest(git, { ...item, id: "rename-helper" as ItemId }, 3, "f"),
    ]) expect(whatMoved(before!, token, source)).toBe("item_rewritten");
    // A token with parts reads as it does without the source.
    expect(whatMoved(token, token, source)).toBeNull();
    expect(whatMoved(old, null, source)).toBeNull();
    expect(whatMoved(old, undefined, source)).toBeNull();
    expect(whatMoved(itemToken({ ...item, revision: 1 }, commits, 2, "e"), token, source)).toBe("item_rewritten");
    expect(whatMoved(itemToken(item, { ...commits, tipSha: "x" }, 2, "e"), token, source)).toBe("code_changed");
    expect(whatMoved(itemToken(item, commits, 2, "e"), token, source)).toBe("decided_elsewhere");
    expect(whatMoved(itemToken(item, commits, 3, "e"), token, source)).toBe("check_needed");
    expect(whatMoved("a".repeat(64), token, source)).toBe("item_rewritten");
    expect(whatMoved("", token, source)).toBe("item_rewritten");
  });

  it("says what happened, what to do, and that nothing was decided", () => {
    for (const reason of Object.keys(SAYS) as StaleReason[]) {
      expect(stale(reason, { revision: 2, token }).error).toEqual({ code: "stale", message: SAYS[reason] + " Nothing was approved.", reason, revision: 2, token });
      expect(stale(reason, { revision: null, token: null, check: "c" }, "changed").error)
        .toEqual({ code: "stale", message: SAYS[reason] + " Nothing was changed.", reason, revision: null, token: null, check: "c" });
    }
    expect(failureLines(stale("code_changed", { revision: 2, token }).error)).toEqual([`error stale: code_changed: ${SAYS.code_changed} Nothing was approved.`]);
    expect(failureLines(stale("read_again", { revision: 2, token }, "changed").error)).toEqual([`error stale: read_again: ${SAYS.read_again} Nothing was changed.`]);
    // A round that was not sent and a command that was not run say so, with the last round or run there is now.
    expect(stale("round_sent", { revision: null, token: null, round: 4 as RoundN }, "sent").error)
      .toEqual({ code: "stale", message: SAYS.round_sent + " Nothing was sent.", reason: "round_sent", revision: null, token: null, round: 4 });
    expect(stale("tests_run", { revision: null, token: null, run: "run-2" }, "run").error)
      .toEqual({ code: "stale", message: SAYS.tests_run + " Nothing was run.", reason: "tests_run", revision: null, token: null, run: "run-2" });
  });

  it("asks a caller that must say what it read for it", () => {
    const usage = (action: UserAction | WorkspaceMark | VerificationAction) => {
      const refusal = missingExpected(action);
      return refusal && [refusal.error.code, refusal.error.message];
    };
    expect(usage({ kind: "approve", item: ITEM })).toEqual(["usage", "an approval is sent with `expected`, the decision token read with the item"]);
    expect(usage({ kind: "unapprove", item: ITEM, restore: true })).toEqual(["usage", "a reopening is sent with `expected`, the decision token read with the item"]);
    expect(usage({ kind: "file", path: PATH, fingerprint: token, value: "all" })).toEqual(["usage", "a file decision is sent with `previous`, the changes that were checked when it was made"]);
    expect(usage({ kind: "approve", item: ITEM, expected: token })).toBeNull();
    expect(usage({ kind: "unapprove", item: ITEM, expected: token })).toBeNull();
    expect(usage({ kind: "file", path: PATH, fingerprint: token, value: "all", previous: [] })).toBeNull();
    // A note and a reminder are words another client may have changed, so they say what was read too.
    expect(usage({ kind: "note", item: ITEM, value: "mine" })).toEqual(["usage", "a note is sent with `previous`, the note's text as it was read, which is empty when there was none"]);
    expect(usage({ kind: "park", item: ITEM, value: true, reminder: { reason: "later", text: "Look again" } }))
      .toEqual(["usage", "a reminder is sent with `previous`, the reminder as it was read: null when the item was parked without one, false when it was not parked"]);
    // The words alone do not say which version of the code each note is about, so its sources are named too.
    expect(usage({ kind: "note", item: ITEM, value: "mine", previous: "" }))
      .toEqual(["usage", "a note is sent with `previousNotes`, the notes on the item as they were read, which is empty when there were none"]);
    expect(usage({ kind: "note", item: ITEM, value: "mine", previous: "", previousNotes: [] })).toBeNull();
    expect(usage({ kind: "park", item: ITEM, value: false, previous: null })).toBeNull();
    // A round sent again compares a missing list as an empty one, and reading an item is nothing to write over.
    expect(usage({ kind: "retry_round", round: 1 as never })).toBeNull();
    expect(usage({ kind: "read", item: ITEM, value: true })).toBeNull();
    expect(usage({ kind: "check" })).toBeNull();
    // A Sync, a Tighten and a test run start work, and say which round or run their user saw last. Null says none.
    const round = "a sync or a tighten is sent with `previous`, the number of the review's last round of that kind as it was read, which is null when it had none";
    expect(usage({ kind: "send_sync" })).toEqual(["usage", round]);
    expect(usage({ kind: "send_tighten" })).toEqual(["usage", round]);
    expect(usage({ kind: "run_tests", plan: "test", token: "t" }))
      .toEqual(["usage", "a test run is sent with `previous`, the id of the command's last run as it was read, which is null when it had none"]);
    expect(usage({ kind: "send_sync", previous: null })).toBeNull();
    expect(usage({ kind: "send_tighten", previous: 3 as RoundN })).toBeNull();
    expect(usage({ kind: "run_tests", plan: "test", token: "t", previous: null })).toBeNull();
    // Stopping a run names the run, and the other commands name the one they act on.
    expect(usage({ kind: "stop_tests", run: "r" })).toBeNull();
    expect(usage({ kind: "require_tests", plan: "test", required: true })).toBeNull();
  });
});

/** A review whose author has finished writing it, with a commit since, so a Sync and a Tighten each have work to ask for. */
async function behind(ctx: Ctx) {
  const author = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  ctx.bridge.statuses.set(author, { kind: "ok", status: { status: "completed", activeRunId: null, latestRunId: null, pending: 0, link: null, worktreePath: null } });
  const id = await seeded(ctx, author);
  commitCode(ctx, "export const a = 100;\n");
  /** The author ends the round it was sent, and has changed nothing. */
  const over = async () => {
    await ctx.server.service.idle();
    ctx.bridge.finish(author);
    for (let n = 0; n < 3; n += 1) await ctx.server.service.pollRounds();
    await ctx.server.service.idle();
  };
  return { id, over };
}

describe("a Sync or a Tighten that names the last round its user saw", () => {
  const roundsOf = (ctx: Ctx, kind: string) => rows(ctx, `SELECT n FROM round WHERE kind = '${kind}' ORDER BY n`).map((row) => row.n);

  it.each([["send_sync", "sync"], ["send_tighten", "tighten"]] as const)("%s is sent once for each round it names, answered as made after one more, and refused after two", async (kind, round) => {
    const ctx = await setup();
    const { id, over } = await behind(ctx);
    const send = (previous?: number | null) => post(ctx, id, { kind, ...(previous !== undefined && { previous }) });
    const events: unknown[] = [];
    const dispatched = () => [ctx.bridge.started.length, ctx.bridge.sent.length];

    // The user saw no round of this kind, and there is none: a new round.
    expect((await good(send(null))).lastRound[round]).toBe(1);
    await ctx.server.service.idle();
    const sent = dispatched();
    expect(roundsOf(ctx, round)).toEqual([1]);

    // The same again. One round came after what it names, which is what it asks for. Nothing is sent and nobody is told.
    const off = ctx.server.service.subscribe((event) => events.push(event));
    expect((await good(send(null))).lastRound[round]).toBe(1);
    await over();
    expect((await good(send(null))).lastRound[round]).toBe(1);
    await ctx.server.service.idle();
    expect([roundsOf(ctx, round), dispatched()]).toEqual([[1], sent]);
    expect(events.filter((event) => (event as { kind: string }).kind === "review").length).toBeLessThanOrEqual(1);
    off();

    // The user saw round 1 over, and it is still the last: a new round.
    expect((await good(send(1))).lastRound[round]).toBe(2);
    await ctx.server.service.idle();
    expect(roundsOf(ctx, round)).toEqual([1, 2]);
    // One that still names round 1 is that second round asked for again.
    expect((await good(send(1))).lastRound[round]).toBe(2);

    // One that names no round is two rounds behind. It is refused, and told which round is the last.
    const refusal = await staleOf(send(null));
    expect(refusal).toEqual({ code: "stale", reason: "round_sent", revision: null, token: null, round: 2, message: SAYS.round_sent + " Nothing was sent." });
    // A round the review does not have is not a round that moved.
    expect(await bad(send(7))).toMatchObject({ status: 409, code: "invalid_action", message: `This review has no ${round} round 7. Read the review again, then send it.` });
    // The window's listener takes one that names nothing, and holds it to how the review stands, as before.
    expect(await bad(send())).toMatchObject({ status: 409, code: "invalid_action", message: expect.stringMatching(/still being sent or worked on/) });
    expect(roundsOf(ctx, round)).toEqual([1, 2]);

    // A round that was sent is answered as made on a review that was settled since. A new one is refused as settled.
    await over();
    for (let n = 0; n < 4; n += 1) {
      await ctx.server.service.pollRounds();
      await ctx.server.service.pollAsks();
      await ctx.server.service.idle();
    }
    await act(ctx, id, { kind: "settle", settled: true });
    expect((await good(send(1))).review.settledAt).not.toBeNull();
    expect(await bad(send(2))).toMatchObject({ status: 409, code: "invalid_action", message: SETTLED_REFUSAL });
    expect(roundsOf(ctx, round)).toEqual([1, 2]);
  });

  it("keeps the two kinds apart, so a tighten round sent meanwhile refuses no Sync", async () => {
    const ctx = await setup();
    const { id } = await behind(ctx);
    const shown = await view(ctx, id);
    expect(shown.lastRound).toEqual({ sync: null, tighten: null });
    await good(post(ctx, id, { kind: "send_tighten", previous: shown.lastRound.tighten }));
    // The Sync names no sync round, and there is none, whatever else was sent.
    const synced = await good(post(ctx, id, { kind: "send_sync", previous: shown.lastRound.sync }));
    expect(synced.lastRound).toEqual({ sync: 2, tighten: 1 });
    expect(rows(ctx, "SELECT n, kind FROM round ORDER BY n")).toEqual([{ n: 1, kind: "tighten" }, { n: 2, kind: "sync" }]);
    await ctx.server.service.idle();
  });
});

describe("a run of a test command that names the last run its user saw", () => {
  it("runs once for each run it names, is answered as made after one more, and refused after two", async () => {
    const ctx = await setup();
    ctx.repo.write("package.json", JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
    ctx.repo.write("check.cjs", "require('assert').ok(require('fs').existsSync('src/app.ts'));\n");
    ctx.repo.commit("Add a test command");
    const id = await seeded(ctx);
    const path = `/v1/ui/reviews/${id}/verify`;
    const checks = () => good(ui<Completion>(ctx, "POST", path, { kind: "check" }));
    const plan = (await checks()).verification!.plans.find((one) => one.purpose === "test")!;
    const run = (previous?: string | null, token = plan.token) => ui<Completion>(ctx, "POST", path, { kind: "run_tests", plan: plan.id, token, ...(previous !== undefined && { previous }) });
    const runs = () => rows(ctx, "SELECT id, outcome FROM verification_run ORDER BY seq");
    const ended = (count: number) => vi.waitFor(() => expect(runs().map((row) => row.outcome)).toEqual(Array(count).fill("passed")), { timeout: 20_000, interval: 50 });
    const last = async () => (await checks()).verification!.tests.find((test) => test.plan === plan.id)!.last;
    expect(await last()).toBeNull();

    // The user saw no run, and there is none: a new run.
    await good(run(null));
    await ended(1);
    const first = String(runs()[0]!.id);
    expect(await last()).toBe(first);
    // The same again is that run asked for again, whatever token it carries: nothing is compared and nothing runs.
    const events: unknown[] = [];
    const off = ctx.server.service.subscribe((event) => events.push(event));
    expect((await good(run(null))).verification!.tests[0]!.run!.id).toBe(first);
    expect((await good(run(null, "no longer the token"))).verification!.tests[0]!.run!.id).toBe(first);
    expect(events).toEqual([]);
    off();
    expect(runs()).toHaveLength(1);

    // The user saw the first run, and it is still the last: a new run.
    await good(run(first));
    await ended(2);
    const second = String(runs()[1]!.id);
    expect(await last()).toBe(second);
    await good(run(first));
    expect(runs()).toHaveLength(2);

    // One that names no run is two runs behind. It is refused, and told which run is the last.
    expect(await staleOf(run(null))).toEqual({ code: "stale", reason: "tests_run", revision: null, token: null, run: second, message: SAYS.tests_run + " Nothing was run." });
    // A run the review does not have is not a run that moved.
    expect(await bad(run("no-such-run"))).toMatchObject({ status: 409, code: "invalid_action", message: `This review has no such run of "${plan.id}". Read the checks again, then run the tests.` });
    expect(runs()).toHaveLength(2);
    // The window's listener takes one that names nothing, and runs the command, as before.
    await good(run());
    await ended(3);
  }, 60_000);
});

describe("how many runs of a command came after the one its user saw", () => {
  it("is known after the runs between were deleted, for that command alone", async () => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const other = await seeded(ctx);
    const db = new DatabaseSync(dbFile(ctx.home));
    onTestFinished(() => db.close());
    const history = new RunHistory(db);
    const runs = new Verification(history, () => {});
    let made = 0;
    const run = (plan: string, outcome: "passed" | "failed", review = id) => {
      const name = `run-${++made}`;
      history.start(name, review, plan, "digest", [], { folder: "/shop", branch: "feature", head: "0".repeat(40), inputs: "", uncommitted: 0 });
      history.finish(name, { outcome, exitCode: 0, detail: null, changedDuringRun: false, log: "" });
      return name;
    };
    const failed = run("test", "failed");
    expect(runs.since(id, "test", failed)).toEqual({ kind: "next" });
    const between = run("test", "passed");
    expect(runs.since(id, "test", failed)).toEqual({ kind: "made" });
    run("test", "passed", other);
    const last = run("test", "passed");
    for (let i = 0; i < 100; i++) run("lint", "passed");
    // The pass between is gone, and the failure and the newest pass are kept. Two runs came after the failure all the same.
    expect(db.prepare("SELECT id FROM verification_run WHERE plan = 'test' AND review_id = ? ORDER BY seq").all(id).map((row) => row.id)).toEqual([failed, last]);
    expect(runs.since(id, "test", failed)).toEqual({ kind: "moved", last });
    expect(runs.since(id, "test", null)).toEqual({ kind: "moved", last });
    expect(runs.since(id, "test", between)).toEqual({ kind: "unknown" });
    expect(runs.since(id, "test", last)).toEqual({ kind: "next" });
    expect(runs.since(other, "test", null)).toEqual({ kind: "made" });
    expect(runs.since(other, "test", failed)).toEqual({ kind: "unknown" });
    expect(runs.since(other, "lint", null)).toEqual({ kind: "next" });
  });
});

describe("an approval refused because something moved says what moved", () => {
  it("names the code when the branch moved after the item was read", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = await itemView(ctx, id, ITEM);
    commitCode(ctx);
    const refusal = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }));
    expect(refusal).toMatchObject({ reason: "code_changed", revision: 1, message: SAYS.code_changed + " Nothing was approved." });
    const now = listed(await view(ctx, id));
    expect(now.approval.state).toBe("none");
    expect(decisions(ctx)).toEqual([]);
    // The item's words are behind the code now, so there is something to check, and the refusal says what.
    expect(now.reviewCheck?.token).toMatch(/^[a-f0-9]{64}$/);
    expect([refusal.token, refusal.check]).toEqual([now.decisionToken, now.reviewCheck?.token]);
    expect(refusal.token).not.toBe(read.decisionToken);
    const approved = await good(post(ctx, id, { kind: "approve", item: ITEM, expected: refusal.token, confirmed: refusal.check }));
    expect(listed(approved).approval.state).toBe("approved");
  });

  it("names the code when the branch moved while the approval's evidence was read", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = await itemView(ctx, id, ITEM);
    moveAtSecondLook(ctx);
    const refusal = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }));
    expect(refusal).toMatchObject({ reason: "code_changed", revision: 1 });
    expect(decisions(ctx)).toEqual([]);
    const now = listed(await view(ctx, id));
    expect(now.approval.state).toBe("none");
    expect([refusal.token, refusal.check]).toEqual([now.decisionToken, now.reviewCheck?.token]);
    expect(refusal.token).not.toBe(read.decisionToken);
    expect(listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: refusal.token, confirmed: refusal.check }))).approval.state).toBe("approved");
  });

  it("says that git couldn't be read, and not that the code changed, when the second look can't read it", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = listed(await view(ctx, id));
    const back = unreadableAtSecondLook();
    expect(await bad(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }))).toEqual(UNREAD("approved"));
    back();
    expect(decisions(ctx)).toEqual([]);
    // Nothing had moved, so the item is as it was read and is approved with the same token.
    const now = listed(await view(ctx, id));
    expect([now.approval.state, now.decisionToken]).toEqual(["none", read.decisionToken]);
    expect(listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }))).approval.state).toBe("approved");
  });

  /**
   * A refusal says where things stand, from one reading of git. A commit that lands after that reading is not in it,
   * and a further reading would only move the gap: the answer is old as soon as it is sent. So the token is never
   * believed. It is what the caller sends next, and the next try is compared with git again.
   */
  it("gives a refusal that is a commit behind when one lands while it is built, and refuses the next try for it with nothing stored", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = listed(await view(ctx, id));
    commitCode(ctx);
    // The refusal reads git, and then what there is to check on the item. Another commit lands between the two.
    const listings = ReviewReadings.prototype.listings;
    vi.spyOn(ReviewReadings.prototype, "listings").mockImplementationOnce(function (this: ReviewReadings, ...args) {
      commitCode(ctx, MOVED + "export const f = 6;\n");
      return listings.apply(this, args);
    });
    const behind = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }));
    expect(behind.reason).toBe("code_changed");
    const now = listed(await refresh(ctx, id));
    expect(behind.token).not.toBe(now.decisionToken);

    // The token of the refusal approves nothing. The try made with it is refused in turn, with the token of the code as it is.
    const next = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: behind.token, confirmed: behind.check }));
    expect(next).toMatchObject({ reason: "code_changed", token: now.decisionToken });
    expect(decisions(ctx)).toEqual([]);
    expect(listed(await view(ctx, id)).approval.state).toBe("none");
    expect(listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: next.token, confirmed: next.check }))).approval.state).toBe("approved");
  });

  it("names the item's words when a writer rewrote it after it was read", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = await itemView(ctx, id, ITEM);
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread: null,
      files: {
        "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }),
        "items/app-constants/item.json": itemJson({ ...CONSTANTS, summary: "A fourth constant, and b is twenty." }),
      },
    }));
    const refusal = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }));
    expect(refusal).toMatchObject({ reason: "item_rewritten", revision: 2, message: SAYS.item_rewritten + " Nothing was approved." });
    const now = listed(await view(ctx, id));
    expect([now.sourceRevision, now.approval.state]).toEqual([2, "none"]);
    expect(decisions(ctx)).toEqual([]);
    expect([refusal.token, refusal.check]).toEqual([now.decisionToken, now.reviewCheck?.token]);
    // Rewritten and pushed at once: the words come first, as the user has to read them again whatever else moved.
    commitCode(ctx);
    expect((await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken }))).reason).toBe("item_rewritten");
    expect((await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: refusal.token }))).reason).toBe("code_changed");
    // A token that was never this item's reads the same way.
    const other = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: "a".repeat(64) }));
    expect(other.reason).toBe("item_rewritten");
    expect(listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: other.token, confirmed: other.check }))).approval.state).toBe("approved");
  });

  it("names the decision when another client decided first", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    // Two clients read the same item, and the other one approves it. The window did not make that decision, so its own
    // approval with the same token is not taken for a click made again.
    const [one, two] = [listed(await view(ctx, id)), listed(await view(ctx, id))];
    const first = await ctx.server.service.act(id, { kind: "approve", item: ITEM, expected: one.decisionToken }, { client: "phone-1" as ClientId, operation: "phone:approve-1" });
    if (!first.ok) throw new Error(first.error.message);
    const approved = listed(first.data);
    const before = decisions(ctx);
    expect(before).toHaveLength(1);

    const again = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: two.decisionToken }));
    expect(again).toMatchObject({ reason: "decided_elsewhere", revision: 1, token: approved.decisionToken, message: SAYS.decided_elsewhere + " Nothing was approved." });
    expect(again.check).toBeUndefined();
    // The second client reopens what the first approved, with the token it read before that.
    const reopen = await staleOf(post(ctx, id, { kind: "unapprove", item: ITEM, expected: two.decisionToken }));
    expect(reopen).toMatchObject({ reason: "decided_elsewhere", revision: 1, token: approved.decisionToken, message: SAYS.decided_elsewhere + " Nothing was changed." });
    expect(listed(await view(ctx, id)).approval).toEqual(approved.approval);
    expect(decisions(ctx)).toEqual(before);

    const reopened = listed(await good(post(ctx, id, { kind: "unapprove", item: ITEM, expected: reopen.token })));
    expect(reopened.approval.state).toBe("none");
    // And the first client's token is the old one now.
    const late = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: approved.decisionToken }));
    expect(late).toMatchObject({ reason: "decided_elsewhere", token: reopened.decisionToken });
    expect(listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: late.token }))).approval.state).toBe("approved");
  });

  it("names what there is to check when it was not confirmed", async () => {
    const ctx = await setup();
    const id = (await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }))).review.id;
    await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, {
      thread: null,
      files: {
        "review.json": manifest(id, undefined, ["app-constants", "rename-helper"], { pr: PR }),
        "items/app-constants/item.json": itemJson({ ...CONSTANTS, open: ["Is twenty the right limit?"] }),
        "items/rename-helper/item.json": itemJson(RENAME),
      },
    }));
    const read = listed(await view(ctx, id));
    const check = read.reviewCheck!.token;
    expect(check).toMatch(/^[a-f0-9]{64}$/);
    for (const confirmed of [undefined, "a".repeat(64)]) {
      const refusal = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken, confirmed }));
      expect(refusal).toEqual({ code: "stale", reason: "check_needed", revision: 1, token: read.decisionToken, check, message: SAYS.check_needed + " Nothing was approved." });
    }
    // An item with nothing to check refuses a confirmation of something, and gives no check to send.
    const plain = listed(await view(ctx, id), "rename-helper" as ItemId);
    const none = await staleOf(post(ctx, id, { kind: "approve", item: plain.id, expected: plain.decisionToken, confirmed: check }));
    expect(none).toMatchObject({ reason: "check_needed", revision: 1, token: plain.decisionToken });
    expect(none.check).toBeUndefined();
    expect((await view(ctx, id)).items.map((i) => i.approval.state)).toEqual(["none", "none"]);
    expect(decisions(ctx)).toEqual([]);
    const approved = await good(post(ctx, id, { kind: "approve", item: ITEM, expected: read.decisionToken, confirmed: check }));
    expect(listed(approved).approval.state).toBe("approved");
  });

  it("names what there is to check when a conversation on the item began after it was read", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = listed(await view(ctx, id));
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: "Make d five" }));
    for (const kind of ["approve", "unapprove"]) {
      const refusal = await staleOf(post(ctx, id, { kind, item: ITEM, expected: read.decisionToken }));
      const now = listed(await view(ctx, id));
      expect(refusal).toMatchObject({ reason: "check_needed", revision: 1, token: now.decisionToken, message: `${SAYS.check_needed} Nothing was ${kind === "approve" ? "approved" : "changed"}.` });
      expect(now.approval.state).toBe("none");
    }
    expect(decisions(ctx)).toEqual([]);
  });

  it("refuses a reopening of an item whose code moved, and reopens with what the refusal gave", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const approved = listed(await act(ctx, id, { kind: "approve", item: ITEM }));
    const before = decisions(ctx);
    commitCode(ctx);
    const refusal = await staleOf(post(ctx, id, { kind: "unapprove", item: ITEM, expected: approved.decisionToken }));
    expect(refusal).toMatchObject({ reason: "code_changed", revision: 1, message: SAYS.code_changed + " Nothing was changed." });
    const now = listed(await view(ctx, id));
    expect(refusal.token).toBe(now.decisionToken);
    // The approval is still recorded. It reads as stale only because the code moved under it.
    expect(now.approval).toEqual({ ...approved.approval, state: "stale" });
    expect(decisions(ctx)).toEqual(before);
    expect(listed(await good(post(ctx, id, { kind: "unapprove", item: ITEM, expected: refusal.token }))).approval.state).toBe("none");
  });

  it("asks for the item to be read again when the token is from before revdoc was updated, and says nothing moved", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    /** The token a page loaded before the update holds for the item as it stands: the one hash the token was then. */
    const held = (): string => {
      const [row] = rows(ctx, `SELECT i.revision, r.hash FROM item i JOIN item_revision r ON r.review_id = i.review_id AND r.item_id = i.id AND r.n = i.revision WHERE i.id = '${ITEM}'`);
      const [decided] = rows(ctx, `SELECT MAX(seq) AS seq FROM review_decision WHERE scope = 'item' AND subject = '${ITEM}'`);
      const comparison: GitState = { kind: "ok", baseSha: ctx.repo.sha("main"), mergeBase: git(ctx.repo.root, "merge-base", "main", "feature"), tipSha: ctx.repo.sha("feature") };
      return decisionDigest(comparison, { id: ITEM, revision: Number(row!.revision), hash: String(row!.hash) }, Number(decided?.seq ?? 0))!;
    };
    const read = listed(await view(ctx, id));
    const old = held();
    expect(old).toMatch(/^[a-f0-9]{64}$/);
    expect(old).not.toBe(read.decisionToken);

    const refusal = await staleOf(post(ctx, id, { kind: "approve", item: ITEM, expected: old }));
    expect(refusal).toEqual({ code: "stale", reason: "read_again", revision: 1, token: read.decisionToken, message: SAYS.read_again + " Nothing was approved." });
    expect(refusal.message).not.toMatch(/rewritten|changed after/);
    expect(listed(await view(ctx, id))).toMatchObject({ decisionToken: read.decisionToken, approval: { state: "none" } });
    expect(decisions(ctx)).toEqual([]);
    const approved = listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: refusal.token })));
    expect(approved.approval.state).toBe("approved");
    const before = decisions(ctx);

    // The same page reopens the approved item. Its token is the old one for the item as the approval left it.
    const reopen = await staleOf(post(ctx, id, { kind: "unapprove", item: ITEM, expected: held() }));
    expect(reopen).toEqual({ code: "stale", reason: "read_again", revision: 1, token: approved.decisionToken, message: SAYS.read_again + " Nothing was changed." });
    expect(listed(await view(ctx, id)).approval).toEqual(approved.approval);
    expect(decisions(ctx)).toEqual(before);
    // The old token from before the approval is no longer the item as it stands, so nothing says it is an old one.
    expect(await staleOf(post(ctx, id, { kind: "unapprove", item: ITEM, expected: old }))).toMatchObject({ reason: "item_rewritten", token: approved.decisionToken });
    expect(decisions(ctx)).toEqual(before);
    expect(listed(await good(post(ctx, id, { kind: "unapprove", item: ITEM, expected: reopen.token }))).approval.state).toBe("none");
  });

  it("still refuses a decision sent with no token, as nothing can be compared", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    expect(await refused(ctx, id, { kind: "approve", item: ITEM })).toMatchObject({ status: 409, code: "invalid_action" });
    expect(await refused(ctx, id, { kind: "unapprove", item: ITEM })).toMatchObject({ status: 409, code: "invalid_action" });
    expect(await refused(ctx, id, { kind: "unapprove", item: "no-such-item", expected: "a".repeat(64) })).toMatchObject({ status: 409, code: "invalid_action" });
    expect(decisions(ctx)).toEqual([]);
  });
});

describe("a reopening and a quick undo look again just before they are stored", () => {
  const KINDS = [["a reopening", false], ["a quick undo", true]] as const;
  /** Everything a reopening or an undo would write to. */
  const stored = (ctx: Ctx) => [decisions(ctx), rows(ctx, "SELECT * FROM verdict")];

  /** An item approved a moment ago, and its reopening or quick undo with the token the approval gave. */
  async function approved(undo: boolean, reader?: TestGit) {
    const ctx = await setup(reader), id = await seeded(ctx);
    const { expected } = (await act(ctx, id, { kind: "approve", item: ITEM, advance: true })).justApproved!;
    const reopen = (token: string | null = expected, restore = undo) => post(ctx, id, { kind: "unapprove", item: ITEM, expected: token, ...(restore && { restore }) });
    return { ctx, id, reopen, read: listed(await view(ctx, id)), before: stored(ctx) };
  }

  const CONVERSATION = `
    INSERT INTO chain(review_id, n, item_id, created_at) SELECT review_id, 1, id, '2026-01-01T00:00:00.000Z' FROM item WHERE id = '${ITEM}';
    INSERT INTO chain_entry(review_id, chain_n, seq, who, kind, text, created_at) SELECT review_id, n, 1, 'user', 'comment', 'Is twenty right?', created_at FROM chain;`;
  const DECISION = `
    INSERT INTO review_decision(review_id, scope, subject, record_json)
      SELECT review_id, scope, subject, record_json FROM review_decision WHERE scope = 'item' AND subject = '${ITEM}';`;
  const REWRITTEN = `
    INSERT INTO item_revision(review_id, item_id, n, hash, content_json, described_rev, thread_n, note, created_at)
      SELECT review_id, item_id, n + 1, hash, content_json, described_rev, thread_n, note, created_at FROM item_revision WHERE item_id = '${ITEM}';
    UPDATE item SET revision = revision + 1 WHERE id = '${ITEM}';`;
  /** A write from outside the service, since a review's own writes wait their turn. */
  function writeOutside(ctx: Ctx, sql: string): void {
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }

  /** Something else writes to the review once, just before the service looks a second time. Answers what was stored straight after it. */
  function writeAtSecondLook(ctx: Ctx, sql: string): () => unknown {
    const look = ReviewReadings.prototype.lookAgain;
    let after: unknown;
    vi.spyOn(ReviewReadings.prototype, "lookAgain").mockImplementationOnce(function (this: ReviewReadings, ...args) {
      writeOutside(ctx, sql);
      after = stored(ctx);
      return look.apply(this, args);
    });
    return () => after;
  }

  it.each(KINDS)("refuses %s when a commit lands while the comparison is read", async (_, undo) => {
    const reader = new TestGit();
    const { ctx, id, reopen, read, before } = await approved(undo, reader);
    // Git resolves the branch first and reads its changes after, so a commit made in between is in neither.
    const changes = reader.changes.bind(reader);
    let landed = false;
    reader.changes = (...args) => {
      if (!landed) commitCode(ctx);
      landed = true;
      return changes(...args);
    };
    const refusal = await staleOf(reopen());
    expect(landed).toBe(true);
    const now = listed(await view(ctx, id));
    expect(refusal).toEqual({ code: "stale", reason: "code_changed", revision: 1, token: now.decisionToken, message: SAYS.code_changed + " Nothing was changed." });
    expect(refusal.token).not.toBe(read.decisionToken);
    expect(now.approval).toEqual({ ...read.approval, state: "stale" });
    expect(stored(ctx)).toEqual(before);
    // The undo was offered for the code as it was approved. The item as it is now can still be reopened.
    expect(await refused(ctx, id, { kind: "unapprove", item: ITEM, expected: refusal.token, restore: true }))
      .toMatchObject({ status: 409, code: "invalid_action", message: expect.stringContaining("The quick undo is no longer available.") });
    expect(stored(ctx)).toEqual(before);
    expect(listed(await good(reopen(refusal.token, false))).approval.state).toBe("none");
  });

  it.each(KINDS)("gives %s that the code moved under the token of the item as it is once that code was read", async (_, undo) => {
    const { ctx, id, reopen } = await approved(undo);
    moveAtSecondLook(ctx);
    // Reading new code can reopen a request on the item. Here a conversation begins on it, and a decision is made, while
    // the code is read again.
    const live = ReviewReadings.prototype.liveOf;
    let reads = 0;
    const reading = vi.spyOn(ReviewReadings.prototype, "liveOf").mockImplementation(async function (this: ReviewReadings, ...args) {
      const read = await live.apply(this, args);
      if (++reads === 2) writeOutside(ctx, CONVERSATION + DECISION);
      return read;
    });
    const refusal = await staleOf(reopen());
    reading.mockRestore();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(refusal).toMatchObject({ reason: "code_changed", token: listed(await view(ctx, id)).decisionToken });
  });

  it.each(KINDS)("refuses %s as unreadable, and not as changed code, when git can't be read at the second look", async (_, undo) => {
    const { ctx, id, reopen, read, before } = await approved(undo);
    const back = unreadableAtSecondLook();
    expect(await bad(reopen())).toEqual(UNREAD("changed"));
    back();
    expect(stored(ctx)).toEqual(before);
    expect(listed(await view(ctx, id))).toMatchObject({ decisionToken: read.decisionToken, approval: read.approval });
    // Nothing had moved, so the same request is made once git answers again.
    expect(listed(await good(reopen())).approval.state).toBe("none");
  });

  it("still names the item's words when it was rewritten between the two looks and git can't be read at the second", async () => {
    const { ctx, reopen, read } = await approved(false);
    const back = unreadableAtSecondLook(() => writeOutside(ctx, REWRITTEN));
    const refusal = await staleOf(reopen());
    back();
    // The rewriting is known, whatever became of the code. The token is not at hand while git can't be read.
    expect(refusal).toEqual({ code: "stale", reason: "item_rewritten", revision: 2, token: null, message: SAYS.item_rewritten + " Nothing was changed." });
    expect(refusal.token).not.toBe(read.decisionToken);
  });

  const MOVES: readonly (readonly [StaleReason, number, string, string])[] = [
    ["item_rewritten", 2, "the item is rewritten", REWRITTEN],
    ["decided_elsewhere", 1, "a decision on the item is made", DECISION],
    ["check_needed", 1, "a conversation on the item begins", CONVERSATION],
  ];
  describe.each(KINDS)("%s", (_, undo) => {
    it.each(MOVES)("is refused as %s, with revision %i, when %s between its two looks", async (reason, revision, _what, sql) => {
      const { ctx, id, reopen, read } = await approved(undo);
      const after = writeAtSecondLook(ctx, sql);
      const refusal = await staleOf(reopen());
      const now = listed(await view(ctx, id));
      expect(refusal).toEqual({ code: "stale", reason, revision, token: now.decisionToken, message: SAYS[reason] + " Nothing was changed." });
      expect(refusal.token).not.toBe(read.decisionToken);
      // Nothing was stored after the other write.
      expect(after()).toBeDefined();
      expect(stored(ctx)).toEqual(after());
    });
  });
});

describe("a file approval refused because something moved says what moved", () => {
  it("names the code when the file changed or left the comparison", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = fileOf(await view(ctx, id));
    commitCode(ctx);
    const refusal = await staleOf(mark(ctx, id, { fingerprint: read.fingerprint, previous: [], value: "all" }));
    const now = fileOf(await view(ctx, id));
    expect(refusal).toEqual({ code: "stale", reason: "code_changed", revision: null, token: now.fingerprint, message: SAYS.code_changed + " Nothing was changed." });
    expect(refusal.token).not.toBe(read.fingerprint);
    expect(now.coverage).toMatchObject({ approved: false, selection: [] });
    expect(decisions(ctx)).toEqual([]);
    expect(await good(mark(ctx, id, { fingerprint: refusal.token, previous: [], value: "all" }))).toMatchObject({ fingerprint: refusal.token, value: "all" });

    // The file goes back to what the base has, so there is nothing left of it to approve.
    const before = decisions(ctx);
    commitCode(ctx, git(ctx.repo.root, "show", `main:${PATH}`) + "\n");
    const gone = await staleOf(mark(ctx, id, { fingerprint: refusal.token, previous: "all", value: [] }));
    expect(gone).toMatchObject({ reason: "code_changed", revision: null, token: null });
    expect((await view(ctx, id)).files.some((f) => f.path === PATH)).toBe(false);
    expect(decisions(ctx)).toEqual(before);
  });

  it("names the code when the branch moved while the file's proof was read", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = fileOf(await view(ctx, id));
    moveAtSecondLook(ctx);
    const refusal = await staleOf(mark(ctx, id, { fingerprint: read.fingerprint, previous: [], value: "all" }));
    expect(refusal).toMatchObject({ reason: "code_changed", revision: null, token: null });
    expect(decisions(ctx)).toEqual([]);
    const now = fileOf(await view(ctx, id));
    expect(await good(mark(ctx, id, { fingerprint: now.fingerprint, previous: [], value: "all" }))).toMatchObject({ value: "all" });
  });

  it("says that git couldn't be read, and not that the code changed, when the second look can't read it", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const read = fileOf(await view(ctx, id));
    const back = unreadableAtSecondLook();
    expect(await bad(mark(ctx, id, { fingerprint: read.fingerprint, previous: [], value: "all" }))).toEqual(UNREAD("changed"));
    back();
    expect(decisions(ctx)).toEqual([]);
    expect(fileOf(await view(ctx, id))).toMatchObject({ fingerprint: read.fingerprint, coverage: { approved: false, selection: [] } });
    expect(await good(mark(ctx, id, { fingerprint: read.fingerprint, previous: [], value: "all" }))).toMatchObject({ value: "all" });
  });

  it.each([
    ["a change the file doesn't have", { previous: [], value: [5] }],
    ["a selection read that names a change the file doesn't have", { previous: [9], value: "all" }],
    ["changes out of order", { previous: [1, 0], value: "all" }],
    ["one change twice", { previous: [], value: [0, 0] }],
    ["some of the changes with no one change to check", { previous: [], value: [0] }],
    ["one change to check that the file doesn't have", { block: 7, previous: [], value: [7] }],
    ["a selection that checking the one change would not give", { block: 0, previous: [], value: [1] }],
  ])("refuses a selection that names %s as the caller's mistake, and not as a decision made elsewhere", async (_, selection) => {
    const ctx = await setup(), id = await seeded(ctx);
    // The file has two changes, and none is checked.
    const { fingerprint, coverage } = fileOf(await view(ctx, id));
    expect(coverage).toMatchObject({ approved: false, selection: [] });
    const refusal = await bad(mark(ctx, id, { fingerprint, ...selection }));
    expect(refusal).toEqual({ status: 400, code: "usage", message: MALFORMED });
    expect(decisions(ctx)).toEqual([]);
    expect(fileOf(await view(ctx, id)).coverage).toMatchObject({ approved: false, selection: [] });
    // The file as it was read is still decided by a selection that can be one.
    expect(await good(mark(ctx, id, { fingerprint, block: 0, previous: [], value: [0] }))).toMatchObject({ value: [0] });
  });

  it("names the decision, and not a mistake, when a well-formed selection meets one another client made first", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const { fingerprint } = fileOf(await view(ctx, id));
    // Two clients show nothing checked. One checks the second change, and the window then checks it too.
    const first = await ctx.server.service.mark(id, { kind: "file", path: PATH, fingerprint: fingerprint!, block: 1, previous: [], value: [1] }, { client: "phone-1" as ClientId, operation: "phone:mark-1" });
    expect(first.ok).toBe(true);
    const before = decisions(ctx);
    expect((await staleOf(mark(ctx, id, { fingerprint, block: 1, previous: [], value: [1] }))).reason).toBe("decided_elsewhere");
    // A malformed selection is the caller's mistake whatever stands, so it is not told that a decision was made.
    expect(await bad(mark(ctx, id, { fingerprint, previous: [], value: [5] }))).toMatchObject({ status: 400, code: "usage" });
    expect(decisions(ctx)).toEqual(before);
  });

  it("names the decision when another window changed the file's approvals first", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    const { fingerprint } = fileOf(await view(ctx, id));
    // Two windows show nothing checked. One checks the first change.
    await good(mark(ctx, id, { fingerprint, block: 0, previous: [], value: [0] }));
    const before = decisions(ctx);
    const refusal = await staleOf(mark(ctx, id, { fingerprint, previous: [], value: "all" }));
    expect(refusal).toEqual({ code: "stale", reason: "decided_elsewhere", revision: null, token: fingerprint, message: SAYS.decided_elsewhere + " Nothing was changed." });
    expect(fileOf(await view(ctx, id)).coverage).toMatchObject({ approved: false, selection: [0] });
    expect(decisions(ctx)).toEqual(before);
    // With no selection to compare, nothing is known to have moved.
    expect(await bad409(mark(ctx, id, { fingerprint, value: "all" }))).toBe("invalid_action");
    expect(decisions(ctx)).toEqual(before);
    expect(await good(mark(ctx, id, { fingerprint: refusal.token, previous: [0], value: "all" }))).toMatchObject({ value: "all" });
  });
});

/** What a conversation that needs the code is answered while git can't be read. */
const UNREADABLE = { status: 409, code: "git_unavailable", message: "Couldn't read the current code, so this conversation stays open. Refresh the comparison and try again." };

/** The code of a refusal that is answered 409. */
async function bad409(pending: Promise<{ status: number; result: Result<unknown> }>): Promise<string> {
  const { status, result } = await pending;
  if (result.ok) throw new Error("expected the request to be refused");
  expect(status).toBe(409);
  return result.error.code;
}

describe("other decisions refused because the code moved say so", () => {
  /** A review with one change request on an item, not yet sent. */
  async function requested() {
    const ctx = await setup(), id = await seeded(ctx);
    await good(ui(ctx, "POST", `/v1/ui/reviews/${id}/chains`, { about: { kind: "item", item: ITEM }, text: "Round the corners and darken the background" }));
    const v = await view(ctx, id);
    const part = v.itemChains[0]!.parts!.find((p) => p.state !== "superseded")!;
    const split = (comparison: string | null) => ({
      kind: "part", action: "split", operation: randomUUID(), key: part.key, expected: part.expected, comparison,
      parts: [{ label: "Corners", quote: "Round the corners" }, { label: "Background", quote: "darken the background" }],
    });
    const open = async () => (await view(ctx, id)).itemChains[0]!.parts!.filter((p) => p.state !== "superseded").map((p) => p.quote);
    return { ctx, id, v, part, split, open };
  }

  it("refuses a request decision made on an older comparison, and takes it on the current one", async () => {
    const { ctx, id, v, split, open } = await requested();
    const before = await open();
    commitCode(ctx);
    const refusal = await staleOf(post(ctx, id, split(v.requestBasis!)));
    const now = await view(ctx, id);
    expect(refusal).toEqual({ code: "stale", reason: "code_changed", revision: null, token: now.requestBasis, message: SAYS.code_changed + " Nothing was changed." });
    expect(refusal.token).not.toBe(v.requestBasis);
    expect(await open()).toEqual(before);
    await good(post(ctx, id, split(refusal.token)));
    expect(await open()).toEqual(["Round the corners", "darken the background"]);
  });

  it("refuses a request decision when the branch moves under it, and answers a repeat as it did the first time", async () => {
    const { ctx, id, v, split, open } = await requested();
    const before = await open();
    moveAtSecondLook(ctx);
    expect(await staleOf(post(ctx, id, split(v.requestBasis!)))).toMatchObject({ reason: "code_changed", revision: null, token: null });
    expect(await open()).toEqual(before);
    const basis = (await view(ctx, id)).requestBasis!;
    const action = split(basis);
    await good(post(ctx, id, action));
    commitCode(ctx, MOVED + "export const e = 5;\n");
    // The same write sent again is not a new decision.
    await good(post(ctx, id, action));
    expect((await staleOf(post(ctx, id, { ...action, operation: randomUUID() }))).reason).toBe("code_changed");
  });

  it("refuses a request decision as unreadable, and not as changed code, when git can't be read at the second look", async () => {
    const { ctx, id, v, split, open } = await requested();
    const before = await open();
    const action = split(v.requestBasis!);
    const back = unreadableAtSecondLook();
    expect(await bad(post(ctx, id, action))).toEqual(UNREAD("changed"));
    back();
    expect(await open()).toEqual(before);
    expect((await view(ctx, id)).requestBasis).toBe(v.requestBasis);
    // The refusal kept no receipt, so the same decision is made once git answers again.
    await good(post(ctx, id, action));
    expect(await open()).toEqual(["Round the corners", "darken the background"]);
  });

  it("refuses a direct decision as unreadable, and not as changed code, when git can't be read at the second look", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    for (const file of (await view(ctx, id)).files)
      await good(mark(ctx, id, { path: file.path, fingerprint: file.fingerprint, previous: file.coverage?.selection ?? [], value: "all" }));
    const read = (await view(ctx, id)).files.find((f) => f.gap)!;
    const decide = { kind: "treatment", operation: randomUUID(), expected: read.gap!.expected, path: read.path, decision: "direct", reason: "Read the whole change." };
    const direct = () => rows(ctx, "SELECT name FROM review_private WHERE namespace = 'direct' AND value_json <> 'null'");
    const back = unreadableAtSecondLook();
    expect(await bad(post(ctx, id, decide))).toEqual(UNREAD("changed"));
    back();
    expect(direct()).toHaveLength(0);
    await good(post(ctx, id, decide));
    expect(direct()).toHaveLength(1);
  });

  it("refuses to resolve a conversation whose request was read on an older comparison", async () => {
    const { ctx, id, v, part } = await requested();
    expect(part.state).toBe("open");
    const chain = v.itemChains[0]!;
    commitCode(ctx);
    const refusal = await staleOf(post(ctx, id, { kind: "approve_chain", chain: chain.n, expected: chain.expected }));
    const now = await view(ctx, id);
    expect(refusal).toEqual({ code: "stale", reason: "code_changed", revision: null, token: now.requestBasis, message: SAYS.code_changed + " Nothing was changed." });
    expect(now.itemChains[0]?.state).toBe(chain.state);
    expect(now.itemChains[0]?.parts?.map((p) => p.state)).toEqual(chain.parts?.map((p) => p.state));
    moveAtSecondLook(ctx);
    expect(await staleOf(post(ctx, id, { kind: "approve_chain", chain: chain.n, expected: now.itemChains[0]!.expected }))).toMatchObject({ reason: "code_changed", token: null });
  });

  it("withdraws a request that was never sent, whatever the code is now", async () => {
    const { ctx, id, v } = await requested();
    const chain = v.itemChains[0]!;
    commitCode(ctx);
    await good(post(ctx, id, { kind: "withdraw_chain", chain: chain.n, expected: chain.expected }));
    expect(rows(ctx, "SELECT state FROM request_part")).toEqual([{ state: "withdrawn" }]);
  });

  it("refuses to resolve a request while git can't be read, however it was read", async () => {
    const { ctx, id, v } = await requested();
    const chain = v.itemChains[0]!;
    const resolve = (expected: ChainExpectation | undefined) => bad(post(ctx, id, { kind: "approve_chain", chain: chain.n, expected }));
    rmSync(ctx.repo.root, { recursive: true, force: true });
    expect(await resolve(chain.expected)).toEqual(UNREADABLE);
    const gone = (await view(ctx, id)).itemChains[0]!;
    expect(gone.expected?.comparison).not.toBe(chain.expected?.comparison);
    expect(await resolve(gone.expected)).toEqual(UNREADABLE);
    expect(rows(ctx, "SELECT state FROM request_part")).toEqual([{ state: "open" }]);
  });

  it("refuses a direct decision that was already made or undone, and one the branch moved under", async () => {
    const ctx = await setup(), id = await seeded(ctx);
    for (const file of (await view(ctx, id)).files)
      await good(mark(ctx, id, { path: file.path, fingerprint: file.fingerprint, previous: file.coverage?.selection ?? [], value: "all" }));
    // Two windows read the same unexplained change.
    const read = (await view(ctx, id)).files.find((f) => f.gap)!;
    const path = read.path;
    const gapNow = async () => (await view(ctx, id)).files.find((f) => f.path === path)!.gap!;
    const decide = (expected: string, decision = "direct") => ({ kind: "treatment", operation: randomUUID(), expected, path, decision, reason: "Read the whole change." });
    const direct = () => rows(ctx, "SELECT name FROM review_private WHERE namespace = 'direct' AND value_json <> 'null'");
    await good(post(ctx, id, decide(read.gap!.expected)));
    const made = await gapNow();
    expect(made.treatment?.kind).toBe("direct");
    expect(direct()).toHaveLength(1);

    const again = await staleOf(post(ctx, id, decide(read.gap!.expected, "accepted")));
    expect(again).toEqual({ code: "stale", reason: "decided_elsewhere", revision: null, token: made.expected, message: SAYS.decided_elsewhere + " Nothing was changed." });
    expect((await gapNow()).treatment?.kind).toBe("direct");

    // One window undoes it. The other, which still shows it, undoes it too.
    await good(post(ctx, id, decide(made.expected, "undo")));
    const undone = await gapNow();
    expect(undone.treatment).toBeUndefined();
    expect(await staleOf(post(ctx, id, decide(made.expected, "undo")))).toMatchObject({ reason: "decided_elsewhere", revision: null, token: undone.expected });
    expect(direct()).toHaveLength(0);

    moveAtSecondLook(ctx);
    expect(await staleOf(post(ctx, id, decide(undone.expected)))).toMatchObject({ reason: "code_changed", revision: null, token: null });
    expect(direct()).toHaveLength(0);
  });
});

describe("a question is resolved against the code its answer was read on", () => {
  const ON_ITEM: ChainAnchor = { kind: "item", item: ITEM };
  const ON_REVIEW: ChainAnchor = { kind: "review" };

  /** A private question that has its answer and is not resolved yet. */
  async function answered(about: ChainAnchor = ON_ITEM, reader?: TestGit) {
    const ctx = await setup(reader), id = await seeded(ctx);
    const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", `/v1/ui/reviews/${id}/conversation`, { access: "read-only", about, text: "What does b do?" }));
    await ctx.server.service.idle();
    ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, "b is 20.");
    for (let n = 0; n <= QUIET_POLLS; n += 1) {
      await ctx.server.service.pollAsks();
      await ctx.server.service.idle();
    }
    /** The conversation as the window shows it now, and whether it is stored as resolved. */
    const shown = async () => {
      const v = await view(ctx, id);
      const { state, expected, ask } = [...v.chains, ...v.itemChains].find((c) => c.n === chain)!;
      return { state, ask: ask?.status.kind, expected: expected!, basis: v.requestBasis, resolved: rows(ctx, "SELECT approved_at FROM chain")[0]!.approved_at !== null };
    };
    const resolve = (expected: Partial<ChainExpectation>) => post(ctx, id, { kind: "approve_chain", chain, expected });
    const read = await shown();
    expect(read).toMatchObject({ state: "waiting", ask: "answered", resolved: false, expected: { comparison: read.basis } });
    return { ctx, id, shown, resolve, read };
  }

  it.each([["an item", ON_ITEM], ["the whole review", ON_REVIEW]] as const)("refuses to resolve a question about %s that was answered before the code changed, and resolves it on the current code", async (_, about) => {
    const { ctx, shown, resolve, read } = await answered(about);
    commitCode(ctx);
    const refusal = await staleOf(resolve(read.expected));
    const now = await shown();
    expect(refusal).toEqual({ code: "stale", reason: "code_changed", revision: null, token: now.basis, message: SAYS.code_changed + " Nothing was changed." });
    expect(refusal.token).not.toBe(read.basis);
    expect(now).toEqual({ ...read, basis: now.basis, expected: { ...read.expected, comparison: now.basis } });
    await good(resolve(now.expected));
    expect(await shown()).toMatchObject({ state: "approved", resolved: true });
  });

  it("refuses to resolve a question when the branch moves at the last look", async () => {
    const { ctx, shown, resolve, read } = await answered();
    moveAtSecondLook(ctx);
    expect(await staleOf(resolve(read.expected))).toMatchObject({ reason: "code_changed", revision: null, token: null });
    const now = await shown();
    expect([now.state, now.resolved]).toEqual(["waiting", false]);
    await good(resolve(now.expected));
    expect((await shown()).resolved).toBe(true);
  });

  it("refuses to resolve a question as unreadable, and not as changed code, when git can't be read at the last look", async () => {
    const { shown, resolve, read } = await answered();
    const back = unreadableAtSecondLook();
    expect(await bad(resolve(read.expected))).toEqual(UNREAD("changed"));
    back();
    expect(await shown()).toEqual(read);
    await good(resolve(read.expected));
    expect((await shown()).resolved).toBe(true);
  });

  it("resolves a question that was read while git can't be read, and refuses one that was read before", async () => {
    const { ctx, shown, resolve, read } = await answered();
    rmSync(ctx.repo.root, { recursive: true, force: true });
    expect(await bad(resolve(read.expected))).toEqual(UNREADABLE);
    const gone = await shown();
    expect([gone.state, gone.resolved]).toEqual(["waiting", false]);
    expect(gone.expected.comparison).not.toBe(read.expected.comparison);
    await good(resolve(gone.expected));
    expect((await shown()).resolved).toBe(true);
  });

  it("refuses to resolve a question that was read while git couldn't be read, when the code comes back in the meantime", async () => {
    const reader = new TestGit();
    const { ctx, id, shown, resolve } = await answered(ON_ITEM, reader);
    const base = ctx.repo.sha("main");
    git(ctx.repo.root, "branch", "-D", "main");
    expect((await refresh(ctx, id)).git.kind).toBe("unavailable");
    const gone = await shown();
    // The base is missing when git first looks for it. It comes back, with a new commit on the tip, before that read ends.
    const resolveRef = reader.resolve.bind(reader);
    let back = false;
    reader.resolve = async (repo, ref) => {
      const sha = await resolveRef(repo, ref);
      if (ref === "main" && sha === null && !back) {
        back = true;
        git(ctx.repo.root, "branch", "main", base);
        commitCode(ctx);
      }
      return sha;
    };
    const refusal = await staleOf(resolve(gone.expected));
    expect(back).toBe(true);
    const now = await shown();
    expect(refusal).toMatchObject({ reason: "code_changed", token: now.basis });
    expect([now.state, now.resolved]).toEqual(["waiting", false]);
  });

  /**
   * No look at git sees what happens after it. The code can come back inside the host's last look at a repository it
   * could not read, as a commit can land inside the last look at one it could, and no further look would end that. The
   * question is then closed as it would have been a moment earlier, while the repository was still unreadable. This
   * holds what that leaves: the question closed, as the user asked on what they saw, and nothing decided about code.
   */
  it("closes a question read while git couldn't be read when the code comes back inside the last look, and decides nothing about the code by it", async () => {
    const reader = new TestGit();
    const { ctx, id, shown, resolve } = await answered(ON_ITEM, reader);
    const base = ctx.repo.sha("main");
    git(ctx.repo.root, "branch", "-D", "main");
    expect((await refresh(ctx, id)).git.kind).toBe("unavailable");
    const gone = await shown();
    // The base is missing both times the host looks for it. It is back, with a new commit on the tip, before the second
    // look has ended.
    const resolveRef = reader.resolve.bind(reader);
    let missing = 0;
    reader.resolve = async (repo, ref) => {
      const sha = await resolveRef(repo, ref);
      if (ref === "main" && sha === null && ++missing === 2) {
        git(ctx.repo.root, "branch", "main", base);
        commitCode(ctx);
      }
      return sha;
    };
    await good(resolve(gone.expected));
    expect(missing).toBe(2);
    expect((await refresh(ctx, id)).git.kind).toBe("ok");
    const now = await shown();
    expect([now.state, now.resolved]).toEqual(["approved", true]);
    expect(now.basis).not.toBe(gone.basis);
    // No decision was stored, and the item is approved only with the token of the code as it is now. There was no
    // token to read while git couldn't be read.
    expect(decisions(ctx)).toEqual([]);
    const item = listed(await view(ctx, id));
    expect(item.approval.state).toBe("none");
    expect(await refused(ctx, id, { kind: "approve", item: ITEM })).toMatchObject({ status: 409, code: "invalid_action" });
    expect(listed(await good(post(ctx, id, { kind: "approve", item: ITEM, expected: item.decisionToken, confirmed: item.reviewCheck?.token }))).approval.state).toBe("approved");
  });

  it("refuses to resolve a question when the comparison it was read on is not named", async () => {
    const { shown, resolve, read } = await answered();
    expect(await bad(resolve({ ...read.expected, comparison: undefined }))).toMatchObject({ status: 409, code: "invalid_action" });
    expect(await shown()).toEqual(read);
  });
});
