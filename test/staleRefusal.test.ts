import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failureLines } from "../src/cli/lines";
import { decisionDigest, decisionToken } from "../src/core/coverage";
import type { Comparison } from "../src/core/decisions/ranges";
import { ReviewReadings } from "../src/core/review/readings";
import { itemToken, missingExpected, stale, whatMoved } from "../src/core/sync/stale";
import type { CommitResult, GitState, ItemId, NewReviewResult, Result, ReviewId, ReviewView, Stale, StaleReason, UserAction, WorkspaceMark } from "../src/core/types";
import { git } from "./helpers";
import { type Ctx, CONSTANTS, PR, RENAME, act, agent, good, itemJson, itemView, manifest, refused, rows, seeded, setup, ui, view } from "./httpHarness";

const ITEM = "app-constants" as ItemId;
const PATH = "src/app.ts";
const MOVED = "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n";

const SAYS: Record<StaleReason, string> = {
  item_rewritten: "This item was rewritten after you read it. Read it as it is now, then decide again.",
  code_changed: "The code changed after you read it. Check the current code, then decide again.",
  decided_elsewhere: "A decision here was made or undone after you read it. Check how it stands now, then decide again.",
  check_needed: "The questions, requests or code to check on this item changed, or were not checked. Check them as they are now, then decide again.",
  read_again: "You read this before revdoc was updated. Read it as it is now, then decide again.",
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
  const still = ReviewReadings.prototype.stillCurrent;
  vi.spyOn(ReviewReadings.prototype, "stillCurrent").mockImplementationOnce(function (this: ReviewReadings, ...args) {
    commitCode(ctx, MOVED + "export const f = 6;\n");
    return still.apply(this, args);
  });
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
  });

  it("asks a caller that must say what it read for it", () => {
    const usage = (action: UserAction | WorkspaceMark) => {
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
    expect(usage({ kind: "note", item: ITEM, value: "mine", previous: "" })).toBeNull();
    expect(usage({ kind: "park", item: ITEM, value: false, previous: null })).toBeNull();
    // A round sent again compares a missing list as an empty one, and reading an item is nothing to write over.
    expect(usage({ kind: "retry_round", round: 1 as never })).toBeNull();
    expect(usage({ kind: "read", item: ITEM, value: true })).toBeNull();
    expect(usage({ kind: "check" })).toBeNull();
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
    // Two clients read the same item.
    const [one, two] = [listed(await view(ctx, id)), listed(await view(ctx, id))];
    const approved = listed(await act(ctx, id, { kind: "approve", item: ITEM, expected: one.decisionToken }));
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
