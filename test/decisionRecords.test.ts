import { renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { FixPreview } from "../src/core/decisions/fixes";
import { DECISION_SCHEMA, DecisionHistory, type Provenance } from "../src/core/decisions/history";
import { DESKTOP, type ClientId, type Origin } from "../src/core/sync/client";
import { OPERATION_HEADER } from "../src/core/sync/operations";
import { RECORD_SCHEMA } from "../src/core/sync/recordSchema";
import type { ChainN, CommitResult, ImportResult, ItemId, NewReviewResult, PullResult, ReviewId, ReviewView, UserAction } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { commitFiles, git } from "./helpers";
import { TestGit, act, agent, CONSTANTS, good, itemJson, itemView, manifest, PR, refresh, RENAME, rows, setup, ui, view, type Ctx } from "./httpHarness";
import { pin, pinned as refs, stored, unpin } from "./pinsHarness";

const ITEM = "app-constants" as ItemId;
const PATH = "src/app.ts";
const PHONE = "phone-1" as ClientId;
const TABLET = "tablet-2" as ClientId;
const from = (client: ClientId, operation: string | null): Origin => ({ client, operation });

/** The item with the line it is about, so approving it marks that line's change in `PATH`. The file's other change, the new `d`, stays the user's to mark. */
const SHOWN = { ...CONSTANTS, noEvidence: null, excerpts: [{ file: PATH, caption: "b moves.", before: "export const b = 2;", after: "export const b = 20;" }] };

async function reviewed(ctx: Ctx, items: Record<string, Record<string, unknown>> = { [ITEM]: SHOWN, "rename-helper": RENAME }): Promise<ReviewId> {
  const made = await good(agent<NewReviewResult>(ctx, "POST", "/v1/agent/reviews", { title: "Feature work", base: "main", tip: "feature", thread: null, path: ctx.repo.root }));
  const id = made.review.id;
  const files = Object.fromEntries(Object.entries(items).map(([name, item]) => [`items/${name}/item.json`, itemJson(item)]));
  await good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files: { "review.json": manifest(id, undefined, Object.keys(items), { pr: PR }), ...files } }));
  return id;
}

/** The three commits the review compares now, read from the repository and named as a decision's columns name them. */
function commits(ctx: Ctx) {
  const base = ctx.repo.sha("main");
  return { base_sha: base, merge_base: base, tip_sha: ctx.repo.sha("feature") };
}
type Commits = ReturnType<typeof commits>;
/** The same commits as a decision's JSON and `provenance` hold them. */
const comparison = (at: Commits) => ({ kind: "ok", baseSha: at.base_sha, mergeBase: at.merge_base, tipSha: at.tip_sha });

/** An item's current revision and that revision's hash, as the database has them. */
function revisionOf(ctx: Ctx, id: ReviewId, item: string) {
  const [row] = rows(ctx, `SELECT i.revision, r.hash FROM item i JOIN item_revision r ON r.review_id = i.review_id AND r.item_id = i.id AND r.n = i.revision WHERE i.review_id = '${id}' AND i.id = '${item}'`);
  return { item_revision: Number(row!.revision), content_hash: String(row!.hash) };
}

const fingerprintOf = async (ctx: Ctx, id: ReviewId, path = PATH) => (await view(ctx, id)).files.find((f) => f.path === path)!.fingerprint!;

type Stored = {
  seq: number; scope: string; subject: string; record: Record<string, unknown>;
  client: string | null; operation: string | null; token: string | null; item_revision: number | null; content_hash: string | null;
  base_sha: string | null; merge_base: string | null; tip_sha: string | null; restores: number | null;
};
/** Every decision of a review, oldest first. */
function decisions(ctx: Ctx, id: ReviewId): Stored[] {
  return rows(ctx, `SELECT * FROM review_decision WHERE review_id = '${id}' ORDER BY seq`).map(({ record_json, review_id: _, ...row }) => ({ ...row, record: JSON.parse(String(record_json)) }) as Stored);
}
/** What a row says of the version read and of who sent it: every column but the decision itself. */
const made = ({ seq: _seq, scope: _scope, subject: _subject, record: _record, ...columns }: Stored) => columns;
/** A stored decision's JSON without its time, which an undo that puts the decision back sets anew. */
const said = ({ at: _, ...decision }: Record<string, unknown>) => decision;

function provenance(ctx: Ctx, id: ReviewId, kind: "item" | "file", subject: string): Provenance | undefined {
  const db = new DatabaseSync(dbFile(ctx.home), { readOnly: true });
  try {
    return new DecisionHistory(db).provenance(id, kind, subject);
  } finally {
    db.close();
  }
}

const pinned = (ctx: Ctx, id: ReviewId) => rows(ctx, `SELECT sha FROM review_pin WHERE review_id = '${id}'`).map((row) => row.sha);

/**
 * Runs a decision with every ref under refs/revdoc/ deleted before it, and checks that it leaves one for each commit the
 * review lists. Without that, refs from the publication or an earlier decision would hide a decision that writes none.
 */
async function pinning<T>(ctx: Ctx, id: ReviewId, decide: () => Promise<T>): Promise<T> {
  unpin(ctx.repo.root);
  expect(refs(ctx.repo.root)).toEqual([]);
  const answer = await decide();
  const listed = stored(ctx, id);
  expect(new Set(Object.values(listed))).toEqual(new Set(["held"]));
  expect(refs(ctx.repo.root)).toEqual(Object.keys(listed).map((sha) => pin(id, sha)).sort());
  return answer;
}

type Press = Extract<UserAction, { kind: "approve" | "unapprove" }>;
/** An approval or a reopening as the window sends it, with the token the item shows now, sent as `origin`. Answers the view and that token. */
async function press(ctx: Ctx, id: ReviewId, action: Press, origin?: Origin): Promise<{ shown: ReviewView; token: string }> {
  const item = (await view(ctx, id)).items.find((i) => i.id === action.item)!;
  const token = action.expected ?? item.decisionToken!;
  const result = await ctx.server.service.act(id, { ...action, expected: token, ...(action.kind === "approve" && { confirmed: item.reviewCheck?.token }) }, origin);
  if (!result.ok) throw new Error(result.error.message);
  return { shown: result.data, token };
}

/** A commit on the reviewed branch that touches no file of an item. */
async function moveTip(ctx: Ctx, id: ReviewId): Promise<void> {
  ctx.repo.write("docs/notes.md", "# Notes\n\nMore of them.\n");
  ctx.repo.commit("More notes");
  await refresh(ctx, id);
}

/** Empties what every decision says was read, which leaves each row as the upgrade leaves one stored before it. */
function asBeforeUpgrade(ctx: Ctx): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.exec("UPDATE review_decision SET client = NULL, operation = NULL, token = NULL, item_revision = NULL, content_hash = NULL, base_sha = NULL, merge_base = NULL, tip_sha = NULL, restores = NULL");
  } finally {
    db.close();
  }
}
const UNREAD = { token: null, item_revision: null, content_hash: null, base_sha: null, merge_base: null, tip_sha: null };

/**
 * A review from an imported guide that says the item is approved, as an import left it before it stored a decision: a
 * verdict and no decision. `test/importedApprovals.test.ts` has what an import stores now.
 */
async function imported(ctx: Ctx): Promise<ReviewId> {
  const id = (await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
    path: ctx.repo.root, title: "Feature Review Guide", base: "main", tip: "feature", describedAt: ctx.repo.sha("feature"),
    files: { "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], [ITEM, "rename-helper"]), [`items/${ITEM}/item.json`]: itemJson(CONSTANTS), "items/rename-helper/item.json": itemJson(RENAME) },
    verdicts: [{ item: ITEM, state: "approved", note: "" }],
  }))).review.id;
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("DELETE FROM review_decision WHERE review_id = ?").run(id);
  } finally {
    db.close();
  }
  return id;
}

/** The approval the `A` key sends, which goes on to the next item and can be undone at once. */
const approveAndGoOn = async (ctx: Ctx, id: ReviewId, origin?: Origin) => (await press(ctx, id, { kind: "approve", item: ITEM, advance: true }, origin)).shown.justApproved!;
/** The quick undo of that approval. */
async function undo(ctx: Ctx, id: ReviewId, approved: NonNullable<ReviewView["justApproved"]>, origin?: Origin): Promise<ReviewView> {
  const result = await ctx.server.service.act(id, { kind: "unapprove", ...approved, restore: true }, origin);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

/** An approved item, a change the user asked for on it, the one commit a writer made for that, and what accepting it would do. */
async function fixed(ctx: Ctx, id: ReviewId): Promise<{ chain: ChainN; preview: FixPreview }> {
  const { service } = ctx.server;
  const root = `/v1/ui/reviews/${id}`;
  await press(ctx, id, { kind: "approve", item: ITEM }, from(PHONE, "approve-1"));
  const { chain } = await good(ui<{ chain: ChainN }>(ctx, "POST", `${root}/chains`, { about: { kind: "item", item: ITEM }, text: "Make borders lighter" }));
  await act(ctx, id, { kind: "send_round", operation: crypto.randomUUID(), batchToken: (await view(ctx, id)).batchToken });
  await service.idle();
  ctx.bridge.finish(ctx.bridge.started.at(-1)!.thread, false, '{"groups":[["1.1"]],"conflicts":[]}');
  await service.pollAsks();
  await service.idle();
  const writer = ctx.bridge.started.at(-1)!.thread;
  ctx.repo.write("src/added.ts", 'export const borderColor = "#ccc";\n');
  ctx.repo.commit(`Lighten borders\n\nReview-Comment: ${id}/${chain}`);
  await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/reply`, { thread: writer, chain, text: "Lightened borders.", outcome: "changed" }));
  ctx.bridge.finish(writer);
  for (let i = 0; i < 4; i++) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
  await refresh(ctx, id);
  const preview = await good(ui<FixPreview>(ctx, "POST", `${root}/fix-preview`, { chain }));
  expect(preview.restore.kind).toBe("restore");
  return { chain, preview };
}

describe("what a decision's row says the user had read", () => {
  it("stores the item's revision and hash, the comparison, the token and the sender for an approval", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const { token } = await pinning(ctx, id, () => press(ctx, id, { kind: "approve", item: ITEM }, from(PHONE, "approve-1")));

    const [item, ...others] = decisions(ctx, id).filter((d) => d.scope === "item");
    expect(others).toEqual([]);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(made(item!)).toEqual({ client: PHONE, operation: "approve-1", token, ...revisionOf(ctx, id, ITEM), ...commits(ctx), restores: null });
    expect(item!.record).toMatchObject({ item: ITEM, approved: true, revision: 1, comparison: comparison(commits(ctx)) });
    expect(provenance(ctx, id, "item", ITEM)).toEqual({
      read: { comparison: comparison(commits(ctx)), revision: 1, hash: revisionOf(ctx, id, ITEM).content_hash, token },
      origin: from(PHONE, "approve-1"),
      restores: null,
    });
    expect(provenance(ctx, id, "item", "rename-helper")).toBeUndefined();
  });

  it("stores the item's revision and token with the file's own fingerprint for each file an approval marks", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const fingerprint = await fingerprintOf(ctx, id);
    const { token } = await press(ctx, id, { kind: "approve", item: ITEM }, from(PHONE, "approve-1"));

    const files = decisions(ctx, id).filter((d) => d.scope === "file");
    expect(files.map((f) => [f.subject, f.record.via, f.record.value, f.record.fingerprint])).toEqual([[PATH, ITEM, [0], fingerprint]]);
    expect(made(files[0]!)).toEqual({ client: PHONE, operation: "approve-1", token, item_revision: 1, content_hash: fingerprint, ...commits(ctx), restores: null });
    expect(fingerprint).not.toBe(revisionOf(ctx, id, ITEM).content_hash);
    expect(files[0]!.record.comparison).toEqual(comparison(commits(ctx)));
  });

  it("stores the fingerprint as hash and token and no revision for a mark, on the newer comparison when another file changed since the file was read", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const fingerprint = await fingerprintOf(ctx, id);
    const read = commits(ctx);
    ctx.repo.write("docs/notes.md", "# Notes\n\nMore of them.\n");
    ctx.repo.commit("More notes");
    const marked = await pinning(ctx, id, () => ctx.server.service.mark(id, { kind: "file", path: PATH, fingerprint, value: "all", previous: [] }, from(PHONE, "mark-1")));
    expect(marked).toEqual({ ok: true, data: { kind: "file", path: PATH, fingerprint, value: "all" } });

    const [file, ...others] = decisions(ctx, id);
    expect(others).toEqual([]);
    expect(commits(ctx).tip_sha).not.toBe(read.tip_sha);
    expect(made(file!)).toEqual({ client: PHONE, operation: "mark-1", token: fingerprint, item_revision: null, content_hash: fingerprint, ...commits(ctx), restores: null });
    expect(file!.record).toMatchObject({ kind: "file", path: PATH, via: "file", value: "all", comparison: comparison(commits(ctx)) });
    expect(provenance(ctx, id, "file", PATH)?.read).toEqual({ comparison: comparison(commits(ctx)), revision: null, hash: fingerprint, token: fingerprint });
  });

  it("stores what is on screen for a reopening, and keeps what the withdrawn approval was bound to in the JSON", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM }, from(PHONE, "approve-1"));
    const approved = { at: commits(ctx), ...revisionOf(ctx, id, ITEM), record: decisions(ctx, id)[0]!.record };
    // The branch moves and the item is reworded, so the version reopened is not the one approved.
    const root = `/v1/agent/reviews/${id}`;
    const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=${ITEM}`));
    await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: null, files: { ...files, [`items/${ITEM}/item.json`]: itemJson({ ...SHOWN, summary: "Reworded since." }) } }));
    await moveTip(ctx, id);
    const now = { at: commits(ctx), ...revisionOf(ctx, id, ITEM) };
    expect([now.at.tip_sha === approved.at.tip_sha, now.item_revision, now.content_hash === approved.content_hash]).toEqual([false, 2, false]);

    const { shown, token } = await pinning(ctx, id, () => press(ctx, id, { kind: "unapprove", item: ITEM }, from(TABLET, "reopen-1")));
    expect(shown.items.find((i) => i.id === ITEM)?.approval.state).toBe("none");
    const reopening = decisions(ctx, id).at(-1)!;
    expect([reopening.scope, reopening.subject]).toEqual(["item", ITEM]);
    expect(made(reopening)).toEqual({ client: TABLET, operation: "reopen-1", token, item_revision: 2, content_hash: now.content_hash, ...now.at, restores: null });
    expect(said(reopening.record)).toEqual({ kind: "item", item: ITEM, revision: 1, bindings: approved.record.bindings, approved: false, comparison: comparison(approved.at) });
    expect(provenance(ctx, id, "item", ITEM)).toEqual({
      read: { comparison: comparison(now.at), revision: 2, hash: now.content_hash, token },
      origin: from(TABLET, "reopen-1"),
      restores: null,
    });
    // Both the version reopened and the one that had been approved are kept.
    expect(pinned(ctx, id)).toEqual(expect.arrayContaining([approved.at.base_sha, approved.at.tip_sha, now.at.tip_sha]));
  });

  it("stores the fix token with the item's hash and with each file's fingerprint when an accepted fix restores the approval", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const { chain, preview } = await fixed(ctx, id);
    const before = decisions(ctx, id).length;
    const fingerprint = await fingerprintOf(ctx, id);

    const accepted = await pinning(ctx, id, () => ctx.server.service.act(id, { kind: "approve_chain", chain, fix: preview.token }, from(TABLET, "accept-1")));
    expect(accepted.ok && accepted.data.items.find((i) => i.id === ITEM)?.approval.state).toBe("approved");
    const [item, file, ...others] = decisions(ctx, id).slice(before);
    expect(others).toEqual([]);
    const sent = { client: TABLET, operation: "accept-1", token: preview.token, ...commits(ctx), restores: null };
    expect([item!.scope, item!.record.approved, item!.record.comparison]).toEqual(["item", true, comparison(commits(ctx))]);
    expect(made(item!)).toEqual({ ...sent, ...revisionOf(ctx, id, ITEM) });
    expect([file!.scope, file!.subject, file!.record.via]).toEqual(["file", PATH, ITEM]);
    expect(made(file!)).toEqual({ ...sent, item_revision: 1, content_hash: fingerprint });
  });

  it.each([
    ["a commit lands on the reviewed branch", (ctx: Ctx) => {
      ctx.repo.write(PATH, "export const b = 21;\n");
      ctx.repo.commit("The constants change");
    }],
    ["the base gains a commit", (ctx: Ctx) => commitFiles(ctx.repo, "main", "main", { "docs/later.md": "Later.\n" })],
    ["the base goes back a commit", (ctx: Ctx) => void git(ctx.repo.root, "branch", "-f", "main", "main~1")],
    ["the base moves to the reviewed branch", (ctx: Ctx) => void git(ctx.repo.root, "branch", "-f", "main", "feature")],
  ])("stores nothing for an accepted fix when %s while the checkout is looked up again", async (_, move) => {
    const reader = new TestGit();
    const ctx = await setup(reader);
    commitFiles(ctx.repo, "main", "main", { "docs/base.md": "The base went on.\n" });
    const id = await reviewed(ctx);
    const { chain, preview } = await fixed(ctx, id);
    const before = decisions(ctx, id);
    const look = reader.moveAtEndOf(2, () => move(ctx));
    const accepted = await ctx.server.service.act(id, { kind: "approve_chain", chain, fix: preview.token });
    expect(look.moved).toBe(true);
    expect(accepted).toMatchObject({ ok: false, error: { message: "The review changed while you were accepting this fix. Check the latest version." } });
    expect(decisions(ctx, id)).toEqual(before);
    expect((await refresh(ctx, id)).itemChains.find((c) => c.n === chain)?.state).not.toBe("approved");
  });

  it("stores what is on screen and the dependency's token for each item reopened after a dependency changed", async () => {
    const ctx = await setup();
    const consumers = ["one", "two"];
    for (const name of consumers) ctx.repo.write(`pages/${name}.tsx`, 'import { b } from "../src/app.js";\nexport const value = b * 2;\n');
    ctx.repo.commit("Two consumers");
    const id = await reviewed(ctx, Object.fromEntries(consumers.map((name) => [name, { title: name, files: [`pages/${name}.tsx`] }])));
    for (const name of consumers) await press(ctx, id, { kind: "approve", item: name as ItemId });
    const approved = commits(ctx);
    ctx.repo.write(PATH, "export const a = 1;\nexport const b = 47;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 47 now");
    const changed = await refresh(ctx, id);
    const impact = changed.impacts![0]!;
    expect(impact.groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(consumers);
    const before = decisions(ctx, id);

    expect(await pinning(ctx, id, () => ctx.server.service.reassess(id, impact.token, ["two" as ItemId], from(PHONE, "reassess-1")))).toEqual({ ok: true, data: null });
    const [reopening, ...others] = decisions(ctx, id).slice(before.length);
    expect(others).toEqual([]);
    expect(made(reopening!)).toEqual({ client: PHONE, operation: "reassess-1", token: impact.token, ...revisionOf(ctx, id, "two"), ...commits(ctx), restores: null });
    const withdrawn = before.find((d) => d.subject === "two")!.record;
    expect(said(reopening!.record)).toEqual({ kind: "item", item: "two", revision: 1, bindings: withdrawn.bindings, approved: false, comparison: comparison(approved) });
    expect(commits(ctx).tip_sha).not.toBe(approved.tip_sha);
    expect((await view(ctx, id)).items.map((i) => [i.id, i.approval.state])).toEqual([["one", "approved"], ["two", "none"]]);
  });

  it("refuses a dependency's token once an item it names has a new revision or the base moved, so no reopening says the user read what they didn't", async () => {
    const ctx = await setup();
    ctx.repo.write("pages/one.tsx", 'import { b } from "../src/app.js";\nexport const value = b * 2;\n');
    ctx.repo.commit("A consumer");
    const consumer = { title: "one", files: ["pages/one.tsx"] };
    const id = await reviewed(ctx, { one: consumer });
    await press(ctx, id, { kind: "approve", item: "one" as ItemId });
    ctx.repo.write(PATH, "export const a = 1;\nexport const b = 47;\nexport const c = 3;\nexport const d = 4;\n");
    ctx.repo.commit("b is 47 now");
    const token = async () => (await refresh(ctx, id)).impacts![0]!.token;
    const first = await token();
    expect(await token()).toBe(first);
    const before = decisions(ctx, id);
    const refused = async (old: string) => {
      const answer = await ctx.server.service.reassess(id, old, ["one" as ItemId]);
      expect(answer).toMatchObject({ ok: false, error: { code: "invalid_action" } });
      expect(decisions(ctx, id)).toEqual(before);
    };

    // In another chapter the item is a new revision whose approval stands, so the dependency still lists it, with the same title and files.
    const root = `/v1/agent/reviews/${id}`;
    const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=one`));
    await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: null, files: { ...files, "items/one/item.json": itemJson({ ...consumer, chapter: 2 }) } }));
    await refused(first);
    const second = await token();
    commitFiles(ctx.repo, "main", ctx.repo.sha("main"), { "docs/later.md": "# Later\n" });
    await refused(second);

    const last = await token();
    expect(new Set([first, second, last]).size).toBe(3);
    expect(await ctx.server.service.reassess(id, last, ["one" as ItemId])).toEqual({ ok: true, data: null });
    const now = { base_sha: ctx.repo.sha("main"), tip_sha: ctx.repo.sha("feature") };
    expect(made(decisions(ctx, id).at(-1)!)).toMatchObject({ token: last, ...revisionOf(ctx, id, "one"), ...now });
    expect(revisionOf(ctx, id, "one").item_revision).toBe(2);
  });

  it("leaves the client and the operation empty when the caller sent no origin, and the operation alone when the origin has none", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const fingerprint = await fingerprintOf(ctx, id);
    // Straight to the service, as a caller that says nothing of where the write came from. Every listener says it.
    const { token } = await press(ctx, id, { kind: "approve", item: ITEM });
    const marked = await ctx.server.service.mark(id, { kind: "file", path: "src/added.ts", fingerprint: await fingerprintOf(ctx, id, "src/added.ts"), value: "all", previous: [] });
    expect(marked.ok).toBe(true);
    const [item, file, mark] = decisions(ctx, id);
    expect(made(item!)).toEqual({ client: null, operation: null, token, ...revisionOf(ctx, id, ITEM), ...commits(ctx), restores: null });
    expect(made(file!)).toEqual({ client: null, operation: null, token, item_revision: 1, content_hash: fingerprint, ...commits(ctx), restores: null });
    expect(made(mark!)).toMatchObject({ client: null, operation: null, item_revision: null, ...commits(ctx) });
    expect(provenance(ctx, id, "item", ITEM)).toMatchObject({ origin: null, read: { token, revision: 1 } });

    await press(ctx, id, { kind: "unapprove", item: ITEM }, from(DESKTOP, null));
    expect(made(decisions(ctx, id).at(-1)!)).toMatchObject({ client: "desktop", operation: null, item_revision: 1, ...commits(ctx) });
    expect(provenance(ctx, id, "item", ITEM)?.origin).toEqual({ client: "desktop", operation: null });
  });
});

describe("a decision that came over the window's own routes", () => {
  /** A write to a UI route, with the operation ID the client gave it. */
  const write = async (ctx: Ctx, path: string, body: unknown, operation?: string): Promise<void> => {
    const res = await fetch(`${ctx.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", ...(operation !== undefined && { [OPERATION_HEADER]: operation }) },
      body: JSON.stringify(body),
    });
    const result = (await res.json()) as { ok: boolean; error?: { message: string } };
    if (!result.ok) throw new Error(result.error?.message);
  };

  it("names the desktop, and the operation when the request carried an ID", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const token = (await itemView(ctx, id, ITEM)).decisionToken!;
    await write(ctx, `/v1/ui/reviews/${id}/actions`, { kind: "approve", item: ITEM, expected: token });
    for (const row of decisions(ctx, id)) expect(made(row)).toMatchObject({ client: "desktop", operation: null });
    expect(provenance(ctx, id, "item", ITEM)?.origin).toEqual({ client: "desktop", operation: null });

    const operation = "decision-records-0001";
    await write(ctx, `/v1/ui/reviews/${id}/workspace`, { kind: "file", path: "src/added.ts", fingerprint: await fingerprintOf(ctx, id, "src/added.ts"), value: "all", previous: [] }, operation);
    expect(made(decisions(ctx, id).at(-1)!)).toMatchObject({ client: "desktop", operation });
    expect(provenance(ctx, id, "file", "src/added.ts")?.origin).toEqual({ client: "desktop", operation });
  });
});

describe("approving an item that is approved already", () => {
  it("keeps the check of the writer's questions that the first approval confirmed, so the item still reads approved", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx, { [ITEM]: { ...SHOWN, open: ["Is twenty the right limit?"] }, "rename-helper": RENAME });
    const listed = async () => (await view(ctx, id)).items.find((row) => row.id === ITEM)!;
    const asked = await listed();
    const check = asked.reviewCheck!.token;
    expect(check).toMatch(/^[a-f0-9]{64}$/);
    // The user reads the question and approves. The item then has nothing left to check.
    await good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "approve", item: ITEM, expected: asked.decisionToken, confirmed: check }));
    const approved = await listed();
    expect([approved.approval.state, approved.reviewCheck]).toEqual(["approved", undefined]);

    // The same item approved again, as a second window or a key pressed twice sends it: with nothing to confirm, since
    // nothing is asked.
    await good(ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "approve", item: ITEM, expected: approved.decisionToken }));
    const again = await listed();
    expect([again.approval.state, again.reviewCheck]).toEqual(["approved", undefined]);
    const stored = decisions(ctx, id).filter((row) => row.scope === "item");
    expect(stored.map((row) => [row.record.approved, row.record.confirmed])).toEqual([[true, check], [true, check]]);
  });

  it("keeps no check for an approval that had none, and none from an approval that was withdrawn since", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx, { [ITEM]: { ...SHOWN, open: ["Is twenty the right limit?"] }, "rename-helper": RENAME });
    const listed = async () => (await view(ctx, id)).items.find((row) => row.id === ITEM)!;
    const confirmed = () => decisions(ctx, id).filter((row) => row.scope === "item").map((row) => [row.subject, row.record.approved, row.record.confirmed ?? null]);
    // An item with no question is approved twice, and neither approval says anything was checked.
    await act(ctx, id, { kind: "approve", item: "rename-helper" as ItemId });
    await act(ctx, id, { kind: "approve", item: "rename-helper" as ItemId });
    expect(confirmed()).toEqual([["rename-helper", true, null], ["rename-helper", true, null]]);

    // The item with the question is approved and reopened. Its question is asked again, and an approval that does not
    // confirm it is refused, whatever the withdrawn approval had confirmed.
    const asked = await listed();
    await act(ctx, id, { kind: "approve", item: ITEM });
    await act(ctx, id, { kind: "unapprove", item: ITEM });
    const reopened = await listed();
    expect(reopened.reviewCheck?.token).toMatch(/^[a-f0-9]{64}$/);
    const refusal = await ui<ReviewView>(ctx, "POST", `/v1/ui/reviews/${id}/actions`, { kind: "approve", item: ITEM, expected: reopened.decisionToken });
    expect(refusal).toMatchObject({ status: 409, result: { ok: false, error: { code: "stale", reason: "check_needed" } } });
    expect(confirmed().slice(2)).toEqual([[ITEM, true, asked.reviewCheck!.token], [ITEM, false, null]]);
  });
});

describe("reopening an approval that has no decision", () => {
  it("stores one for an approval that came with an imported guide, bound to what is on screen, and the item can be approved again", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    expect((await itemView(ctx, id, ITEM)).approval.state).toBe("approved");
    expect(decisions(ctx, id)).toEqual([]);

    const { shown, token } = await press(ctx, id, { kind: "unapprove", item: ITEM }, from(PHONE, "reopen-1"));
    const reopened = shown.items.find((i) => i.id === ITEM)!;
    expect([reopened.approval.state, reopened.decisionToken === token]).toEqual(["none", false]);
    const [reopening, ...others] = decisions(ctx, id);
    expect(others).toEqual([]);
    expect(said(reopening!.record)).toEqual({ kind: "item", item: ITEM, revision: 1, bindings: [], approved: false, comparison: comparison(commits(ctx)) });
    expect(made(reopening!)).toEqual({ client: PHONE, operation: "reopen-1", token, ...revisionOf(ctx, id, ITEM), ...commits(ctx), restores: null });
    expect(pinned(ctx, id)).toEqual(expect.arrayContaining([commits(ctx).base_sha, commits(ctx).tip_sha]));

    const again = await press(ctx, id, { kind: "approve", item: ITEM });
    expect(again.shown.items.find((i) => i.id === ITEM)?.approval.state).toBe("approved");
    expect(decisions(ctx, id).map((d) => d.record.approved)).toEqual([false, true]);
  });

  it("stores none for an item that had no approval to withdraw", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    const { shown } = await press(ctx, id, { kind: "unapprove", item: "rename-helper" as ItemId }, from(PHONE, "reopen-1"));
    expect(shown.items.map((i) => [i.id, i.approval.state])).toEqual([[ITEM, "approved"], ["rename-helper", "none"]]);
    expect(decisions(ctx, id)).toEqual([]);
  });
});

describe("the quick undo of an approval", () => {
  it("stores a withdrawal of what the first approval was made on, with the undo's token and sender", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const fingerprint = await fingerprintOf(ctx, id);
    const approved = await approveAndGoOn(ctx, id, from(PHONE, "approve-1"));
    const [approval] = decisions(ctx, id);
    expect(approved.expected).not.toBe(approval!.token);

    const after = await pinning(ctx, id, () => undo(ctx, id, approved, from(TABLET, "undo-1")));
    expect(after.items.find((i) => i.id === ITEM)?.approval.state).toBe("none");
    const [item, file, ...others] = decisions(ctx, id).slice(2);
    expect(others).toEqual([]);
    const sent = { client: TABLET, operation: "undo-1", token: approved.expected, ...commits(ctx), restores: null };
    expect(said(item!.record)).toEqual({ ...said(approval!.record), approved: false });
    expect(made(item!)).toEqual({ ...sent, ...revisionOf(ctx, id, ITEM) });
    expect([file!.subject, file!.record.value, file!.record.anchors]).toEqual([PATH, [], []]);
    expect(made(file!)).toEqual({ ...sent, item_revision: 1, content_hash: fingerprint });
  });

  it("puts an earlier approval of an older version back with what was read for it, the place it had and the undo's sender", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM }, from(PHONE, "approve-1"));
    const [first, firstFile] = decisions(ctx, id);
    const older = commits(ctx);
    // The file grows away from the line the item shows, so the approval marks that line again in a newer version of the file.
    ctx.repo.write(PATH, "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\n");
    ctx.repo.commit("A fifth constant");
    await refresh(ctx, id);
    const approved = await approveAndGoOn(ctx, id, from(PHONE, "approve-2"));
    const [second, secondFile] = decisions(ctx, id).slice(2);
    expect([second!.tip_sha, secondFile!.content_hash === firstFile!.content_hash]).toEqual([commits(ctx).tip_sha, false]);

    await undo(ctx, id, approved, from(TABLET, "undo-1"));
    const [item, file, ...others] = decisions(ctx, id).slice(4);
    expect(others).toEqual([]);
    expect(said(item!.record)).toEqual(said(first!.record));
    expect(made(item!)).toEqual({ ...made(first!), client: TABLET, operation: "undo-1", restores: first!.seq });
    expect([item!.tip_sha, item!.token, item!.record.comparison]).toEqual([older.tip_sha, first!.token, comparison(older)]);
    expect(said(file!.record)).toEqual(said(firstFile!.record));
    expect(made(file!)).toEqual({ ...made(firstFile!), client: TABLET, operation: "undo-1", restores: firstFile!.seq });
    expect(provenance(ctx, id, "item", ITEM)).toEqual({
      read: { comparison: comparison(older), revision: 1, hash: first!.content_hash, token: first!.token },
      origin: from(TABLET, "undo-1"),
      restores: first!.seq,
    });
    expect(older.tip_sha).not.toBe(commits(ctx).tip_sha);
  });

  it("puts a decision from before the upgrade back with nothing said of what was read, the place it had and the undo's sender", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM }, from(PHONE, "approve-1"));
    asBeforeUpgrade(ctx);
    const [first, firstFile] = decisions(ctx, id);
    const approved = await approveAndGoOn(ctx, id, from(PHONE, "approve-2"));

    const after = await undo(ctx, id, approved, from(TABLET, "undo-1"));
    expect(after.items.find((i) => i.id === ITEM)?.approval.state).toBe("approved");
    const [item, file, ...others] = decisions(ctx, id).slice(4);
    expect(others).toEqual([]);
    expect(said(item!.record)).toEqual(said(first!.record));
    expect(made(item!)).toEqual({ ...UNREAD, client: TABLET, operation: "undo-1", restores: first!.seq });
    expect(said(file!.record)).toEqual(said(firstFile!.record));
    expect(made(file!)).toEqual({ ...UNREAD, client: TABLET, operation: "undo-1", restores: firstFile!.seq });
    expect(provenance(ctx, id, "item", ITEM)).toEqual({ read: null, origin: from(TABLET, "undo-1"), restores: first!.seq });
  });

  it("puts back the mark the user had made on a file the approval changed, as it was read", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const fingerprint = await fingerprintOf(ctx, id);
    // The user marks the new `d`. The approval then adds the line the item shows, which makes the file whole.
    const marked = await ctx.server.service.mark(id, { kind: "file", path: PATH, fingerprint, block: 1, previous: [], value: [1] }, from(PHONE, "mark-1"));
    expect(marked.ok).toBe(true);
    const [mark] = decisions(ctx, id);
    const approved = await approveAndGoOn(ctx, id, from(PHONE, "approve-1"));
    expect(decisions(ctx, id).slice(1).map((d) => [d.scope, d.record.value])).toEqual([["item", undefined], ["file", "all"]]);

    await undo(ctx, id, approved, from(TABLET, "undo-1"));
    const [item, file, ...others] = decisions(ctx, id).slice(3);
    expect(others).toEqual([]);
    expect([item!.record.approved, item!.restores, item!.token]).toEqual([false, null, approved.expected]);
    expect(said(file!.record)).toEqual(said(mark!.record));
    expect(file!.record).toMatchObject({ via: "block", value: [1] });
    expect(made(file!)).toEqual({ client: TABLET, operation: "undo-1", token: fingerprint, item_revision: null, content_hash: fingerprint, ...commits(ctx), restores: mark!.seq });
    expect((await view(ctx, id)).files.find((f) => f.path === PATH)?.coverage).toMatchObject({ selection: [1], approved: false });
  });

  it("adds to a file's mark kept from before decisions were stored, and puts that mark back, with nothing said of what was read for it", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    const fingerprint = await fingerprintOf(ctx, id);
    // The app kept a file's mark with its other marks then. The user had checked the new `d`.
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT INTO ui_pref(key, value_json) VALUES (?, ?)").run(`workspace:${id}:file:${PATH}`, JSON.stringify({ kind: "file", path: PATH, fingerprint, value: [1] }));
    } finally {
      db.close();
    }
    const coverage = async () => (await view(ctx, id)).files.find((f) => f.path === PATH)?.coverage;
    expect(await coverage()).toMatchObject({ selection: [1], approved: false });

    const approved = await approveAndGoOn(ctx, id, from(PHONE, "approve-1"));
    expect(decisions(ctx, id).map((d) => [d.scope, d.record.value])).toEqual([["item", undefined], ["file", "all"]]);
    expect(await coverage()).toMatchObject({ selection: "all", approved: true });

    await undo(ctx, id, approved, from(TABLET, "undo-1"));
    const file = decisions(ctx, id).at(-1)!;
    expect(file.record).toMatchObject({ via: "block", value: [1], fingerprint });
    expect(made(file)).toEqual({ ...UNREAD, client: TABLET, operation: "undo-1", restores: null });
    expect(await coverage()).toMatchObject({ selection: [1], approved: false });
  });
});

describe("an approval and a later revision of its item", () => {
  /** The item's file as the reviewed branch has it, and with the line the item is about changed. */
  const FILE = "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n";
  const FILE_CHANGED = "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n";
  /** Words that change what the item claims, and words that change only how it is presented. */
  const CLAIM = { summary: "These constants turn every check off for a signed-out user." };
  const EVIDENCE = { steps: { ...CONSTANTS.steps, see: "Every check is off." } };
  const TITLE = { title: "A fourth constant" };

  /** The item as it reads after a fresh look at git. */
  const listed = async (ctx: Ctx, id: ReviewId) => (await refresh(ctx, id)).items.find((i) => i.id === ITEM)!;
  const standing = async (ctx: Ctx, id: ReviewId) => (await listed(ctx, id)).approval.state;
  /** Whether each item decision stored so far approves, oldest first. */
  const approvals = (ctx: Ctx, id: ReviewId) => decisions(ctx, id).filter((d) => d.scope === "item").map((d) => d.record.approved);
  function commitFile(ctx: Ctx, text: string): void {
    ctx.repo.write(PATH, text);
    ctx.repo.commit("The constants change");
  }
  /** A new revision of the item with these words, as its agent publishes one. */
  async function publish(ctx: Ctx, id: ReviewId, words: Record<string, unknown>): Promise<void> {
    const root = `/v1/agent/reviews/${id}`;
    const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=${ITEM}`));
    await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: null, files: { ...files, [`items/${ITEM}/item.json`]: itemJson(words) } }));
  }
  /**
   * An imported approval that the quick undo of a later approval put back. The file changes so that the item can be
   * approved again, and is as it was by the end, so the item reads approved with a withdrawal as its latest decision.
   */
  async function putBackByUndo(ctx: Ctx): Promise<ReviewId> {
    const id = await imported(ctx);
    commitFile(ctx, FILE_CHANGED);
    expect(await standing(ctx, id)).toBe("stale");
    await undo(ctx, id, await approveAndGoOn(ctx, id));
    expect(await standing(ctx, id)).toBe("stale");
    commitFile(ctx, FILE);
    expect(await standing(ctx, id)).toBe("approved");
    expect(approvals(ctx, id)).toEqual([true, false]);
    return id;
  }

  it.each([
    ["has no decision", "claim", imported, CLAIM],
    ["has no decision", "evidence", imported, EVIDENCE],
    ["was put back by the quick undo of a later approval", "claim", putBackByUndo, CLAIM],
    ["was put back by the quick undo of a later approval", "evidence", putBackByUndo, EVIDENCE],
  ] as const)("that came with an imported guide and %s is withdrawn by a revision that changes the %s", async (_, _what, given, words) => {
    const ctx = await setup();
    const id = await given(ctx);
    expect(await standing(ctx, id)).toBe("approved");
    await publish(ctx, id, { ...CONSTANTS, ...words });
    expect(await standing(ctx, id)).toBe("none");
  });

  /**
   * What an earlier version did when these words were published: it kept an approval that has no decision, which this
   * version clears, and the approval goes on as it was given.
   */
  async function publishAndKeep(ctx: Ctx, id: ReviewId, words: Record<string, unknown>): Promise<void> {
    const [verdict] = rows(ctx, "SELECT * FROM verdict");
    await publish(ctx, id, words);
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT OR REPLACE INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, ?, ?)").run(id, ITEM, verdict!.rev as string, verdict!.at as string);
    } finally {
      db.close();
    }
  }

  it.each([
    ["with no decision", "claim", imported, CLAIM, "The explanation or its conditions changed."],
    ["with no decision", "evidence", imported, EVIDENCE, "The files, excerpts or supporting evidence changed."],
    ["that an undo put back", "claim", putBackByUndo, CLAIM, "The explanation or its conditions changed."],
    ["that an undo put back", "evidence", putBackByUndo, EVIDENCE, "The files, excerpts or supporting evidence changed."],
  ] as const)("%s, which an earlier version left standing when the %s changed, reads stale with and without git, and says why", async (_, _what, given, words, description) => {
    const ctx = await setup();
    const id = await given(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...words });
    expect(await listed(ctx, id)).toMatchObject({ approval: { state: "stale" }, reviewCheck: { description } });
    await publish(ctx, id, { ...CONSTANTS, ...words, ...TITLE });
    expect(await listed(ctx, id)).toMatchObject({ approval: { state: "stale" }, reviewCheck: { description } });
    await act(ctx, id, { kind: "settle", settled: true });
    expect(await standing(ctx, id)).toBe("stale");
    await act(ctx, id, { kind: "settle", settled: false });
    await press(ctx, id, { kind: "approve", item: ITEM });
    expect(await standing(ctx, id)).toBe("approved");
  });

  /**
   * Puts the times an older host could have left on the rows, in minutes: each of the item's revisions' and decisions',
   * oldest first, and the approval's. The review was made at the first revision's time, as an import makes it.
   */
  type Times = { revisions: number[]; approval: number; decisions?: number[] };
  function date(ctx: Ctx, { revisions, approval, decisions: decided = [] }: Times): void {
    const at = (minutes: number) => new Date(Date.parse("2020-07-01T12:00:00.000Z") + minutes * 60_000).toISOString();
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      const numbers = db.prepare("SELECT n FROM item_revision WHERE item_id = ? ORDER BY n").all(ITEM).map((r) => Number(r.n));
      const sequence = db.prepare("SELECT seq FROM review_decision WHERE scope = 'item' AND subject = ? ORDER BY seq").all(ITEM).map((r) => Number(r.seq));
      expect([numbers.length, sequence.length]).toEqual([revisions.length, decided.length]);
      db.prepare("UPDATE review SET created_at = ?").run(at(revisions[0]!));
      db.prepare("UPDATE verdict SET at = ?").run(at(approval));
      numbers.forEach((n, i) => db.prepare("UPDATE item_revision SET created_at = ? WHERE item_id = ? AND n = ?").run(at(revisions[i]!), ITEM, n));
      sequence.forEach((seq, i) => db.prepare("UPDATE review_decision SET record_json = json_set(record_json, '$.at', ?) WHERE seq = ?").run(at(decided[i]!), seq));
    } finally {
      db.close();
    }
  }
  /** Checks what the item's approval reads as with each of these times on the rows. */
  async function reads(ctx: Ctx, id: ReviewId, cases: Record<string, Times & { as: "approved" | "stale" }>): Promise<void> {
    const read: Record<string, string> = {};
    for (const [name, times] of Object.entries(cases)) {
      date(ctx, times);
      read[name] = await standing(ctx, id);
    }
    expect(read).toEqual(Object.fromEntries(Object.entries(cases).map(([name, { as }]) => [name, as])));
  }

  it.each([
    // Nothing on the rows says that this one is older than the revisions dated no later than it.
    ["has no decision", imported, [], "stale"],
    // The approval that was undone was of the first revision, and this one is older.
    ["was put back by the quick undo of a later approval", putBackByUndo, [0.1, 0.2], "approved"],
  ] as const)("that came with an imported guide and %s never holds for rewritten words, whatever the clock said when they were rewritten", async (_, given, decided, back) => {
    const decisions = [...decided];
    const ctx = await setup();
    const id = await given(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    await reads(ctx, id, {
      "a minute later": { revisions: [0, 1], approval: 0, decisions, as: "stale" },
      "at the same time": { revisions: [0, 0], approval: 0, decisions, as: "stale" },
      "a minute earlier": { revisions: [0, -1], approval: 0, decisions, as: "stale" },
    });
    expect((await listed(ctx, id)).reviewCheck?.description).toBe("The explanation or its conditions changed.");
    await act(ctx, id, { kind: "settle", settled: true });
    expect(await standing(ctx, id)).toBe("stale");
    await act(ctx, id, { kind: "settle", settled: false });

    // The imported words come back under a new title.
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...TITLE });
    await reads(ctx, id, {
      "each a minute later": { revisions: [0, 1, 2], approval: 0, decisions, as: "approved" },
      "all at the same time": { revisions: [0, 0, 0], approval: 0, decisions, as: back },
      "each a minute earlier": { revisions: [0, -1, -2], approval: 0, decisions, as: back },
    });
  });

  it("with no decision reads stale on rewritten words unless the rows' times say it was given for them", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    await reads(ctx, id, {
      "given before the rewrite": { revisions: [1, 3], approval: 2, as: "stale" },
      "given after the rewrite": { revisions: [1, 2], approval: 3, as: "approved" },
      "given after two revisions of one time": { revisions: [1, 1], approval: 2, as: "approved" },
      "given at the rewrite's time": { revisions: [1, 2], approval: 2, as: "stale" },
      "given at the time of both revisions": { revisions: [1, 1], approval: 1, as: "stale" },
      "given after a rewrite dated before the words it replaced": { revisions: [2, 1], approval: 3, as: "stale" },
      "given between a rewrite and the later date of the words it replaced": { revisions: [3, 1], approval: 2, as: "stale" },
      "given before every revision": { revisions: [2, 3], approval: 1, as: "stale" },
    });
    // The first words come back. An approval given for the ones between them is not one of these.
    await publishAndKeep(ctx, id, CONSTANTS);
    await reads(ctx, id, {
      "given for the first": { revisions: [1, 3, 4], approval: 2, as: "approved" },
      "given for the second": { revisions: [1, 2, 4], approval: 3, as: "stale" },
      "given for the third": { revisions: [1, 2, 3], approval: 4, as: "approved" },
      "given for the second or the third": { revisions: [1, 2, 3], approval: 3, as: "stale" },
    });
  });

  it("with no decision stands whatever the rows' times say while no revision changed the claim or the evidence", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    await reads(ctx, id, {
      "given after it": { revisions: [1], approval: 2, as: "approved" },
      "given at its time": { revisions: [1], approval: 1, as: "approved" },
      "given before it": { revisions: [2], approval: 1, as: "approved" },
    });
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...TITLE });
    await reads(ctx, id, {
      "given between them": { revisions: [1, 3], approval: 2, as: "approved" },
      "given at the time of both": { revisions: [1, 1], approval: 1, as: "approved" },
      "given with the later one dated earlier": { revisions: [2, 1], approval: 3, as: "approved" },
      "given before both": { revisions: [2, 3], approval: 1, as: "approved" },
    });
  });

  it("that an undo put back is no approval of a revision later than the first one approved and undone over it", async () => {
    const ctx = await setup();
    const id = await putBackByUndo(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    await reads(ctx, id, { "given after the rewrite, by its time": { revisions: [0, 1], approval: 2, decisions: [0.1, 0.2], as: "stale" } });
    // The rewritten words are approved too, and that is undone.
    await undo(ctx, id, await approveAndGoOn(ctx, id));
    expect(approvals(ctx, id)).toEqual([true, false, true, false]);
    await reads(ctx, id, { "given after the rewrite, by its time": { revisions: [0, 1], approval: 2, decisions: [0.1, 0.2, 3, 4], as: "stale" } });
    // The first words come back, dated before the rewrite. The times say nothing, and only the first revision is left.
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...TITLE });
    await reads(ctx, id, { "with the later times out of order": { revisions: [0, 8, 6], approval: 5, decisions: [6, 7, 12, 13], as: "approved" } });
  });

  it("that an undo put back on rewritten words holds for them only if every time is in the order the rows were written", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    await undo(ctx, id, await approveAndGoOn(ctx, id));
    await reads(ctx, id, {
      "in order": { revisions: [0, 2], approval: 5, decisions: [6, 7], as: "approved" },
      "dated later than the approval made over it": { revisions: [0, 2], approval: 5, decisions: [3, 6], as: "stale" },
      "dated later than both that approval and its undo": { revisions: [0, 2], approval: 5, decisions: [3, 4], as: "stale" },
      "with an undo dated before the approval it took back": { revisions: [0, 2], approval: 5, decisions: [6, 4], as: "stale" },
    });
    // The words change once more, and the rewritten ones come back.
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...EVIDENCE });
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    await reads(ctx, id, {
      "in order": { revisions: [0, 2, 8, 9], approval: 5, decisions: [6, 7], as: "approved" },
      "dated later than a revision after the undo": { revisions: [0, 2, 4, 9], approval: 5, decisions: [6, 7], as: "stale" },
    });
    // A second undo puts the first withdrawal back, with its own time.
    await undo(ctx, id, await approveAndGoOn(ctx, id));
    expect(decisions(ctx, id).filter((d) => d.scope === "item").map((d) => [d.record.revision, d.record.approved])).toEqual([[2, true], [2, false], [4, true], [2, false]]);
    await reads(ctx, id, {
      "in order": { revisions: [0, 2, 8, 9], approval: 5, decisions: [6, 7, 10, 11], as: "approved" },
      "dated later than the first approval made over it": { revisions: [0, 2, 4, 8], approval: 5, decisions: [3, 3.1, 9, 10], as: "stale" },
      "with an approval dated before the words it was made on": { revisions: [0, 2, 8, 10], approval: 5, decisions: [6, 7, 9, 11], as: "stale" },
    });
  });

  it("that undos put back a hundred times over is still held to the first of them", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    await undo(ctx, id, await approveAndGoOn(ctx, id));
    const again = 100;
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      const copy = db.prepare("INSERT INTO review_decision(review_id, scope, subject, record_json) SELECT review_id, scope, subject, record_json FROM review_decision WHERE scope = 'item' AND subject = ? ORDER BY seq LIMIT 2");
      for (let i = 0; i < again; i++) copy.run(ITEM);
    } finally {
      db.close();
    }
    const later = Array.from({ length: again * 2 }, (_, i) => 10 + i);
    await reads(ctx, id, {
      "in order": { revisions: [0, 2], approval: 5, decisions: [6, 7, ...later], as: "approved" },
      "dated later than the first approval made over it": { revisions: [0, 2], approval: 5, decisions: [3, 4, ...later], as: "stale" },
    });
  });

  it("that an undo put back on words it was not given for reads stale on them, and approved once its own words are back", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    await publishAndKeep(ctx, id, { ...CONSTANTS, ...CLAIM });
    // The withdrawal the undo stores names the rewritten words. The approval it puts back was given for the first ones.
    await undo(ctx, id, await approveAndGoOn(ctx, id));
    expect(approvals(ctx, id)).toEqual([true, false]);
    expect(await standing(ctx, id)).toBe("stale");
    await publishAndKeep(ctx, id, CONSTANTS);
    expect(await standing(ctx, id)).toBe("approved");
  });

  it("that an undo put back stands through a revision that changes only the title, and is withdrawn by the next one that changes the claim", async () => {
    const ctx = await setup();
    const id = await putBackByUndo(ctx);
    await publish(ctx, id, { ...CONSTANTS, ...TITLE });
    expect([(await listed(ctx, id)).title, await standing(ctx, id)]).toEqual([TITLE.title, "approved"]);
    await publish(ctx, id, { ...CONSTANTS, ...TITLE, ...CLAIM });
    expect(await standing(ctx, id)).toBe("none");
  });

  it("that the user withdrew stays withdrawn when the claim is rewritten and when the old words come back", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM });
    await press(ctx, id, { kind: "unapprove", item: ITEM });
    expect(await standing(ctx, id)).toBe("none");
    await publish(ctx, id, { ...SHOWN, ...CLAIM });
    expect(await standing(ctx, id)).toBe("none");
    await publish(ctx, id, SHOWN);
    expect(await standing(ctx, id)).toBe("none");
    expect(approvals(ctx, id)).toEqual([true, false]);
  });

  it("reads stale while the claim is not the one approved, and approved again once the old words are back", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM });
    await publish(ctx, id, { ...SHOWN, ...CLAIM });
    expect(await listed(ctx, id)).toMatchObject({ approval: { state: "stale" }, reviewCheck: { description: "The explanation or its conditions changed." } });
    await publish(ctx, id, SHOWN);
    expect(await standing(ctx, id)).toBe("approved");
  });

  it("that an undo put back is reopened with a decision bound to what is on screen, not to the approval that was undone", async () => {
    const ctx = await setup();
    const id = await putBackByUndo(ctx);
    const undone = decisions(ctx, id)[0]!;
    await publish(ctx, id, { ...CONSTANTS, ...TITLE });
    await press(ctx, id, { kind: "unapprove", item: ITEM });
    expect(await standing(ctx, id)).toBe("none");
    const reopening = decisions(ctx, id).at(-1)!;
    expect(said(reopening.record)).toEqual({ kind: "item", item: ITEM, revision: 2, bindings: [], approved: false, comparison: comparison(commits(ctx)) });
    expect([reopening.item_revision, reopening.tip_sha]).toEqual([2, commits(ctx).tip_sha]);
    expect([undone.item_revision, undone.tip_sha === reopening.tip_sha]).toEqual([1, false]);
  });

  it("made after an undone one over an imported approval reads stale once the claim is rewritten", async () => {
    const ctx = await setup();
    const id = await putBackByUndo(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM });
    expect(await standing(ctx, id)).toBe("approved");
    await publish(ctx, id, { ...CONSTANTS, ...CLAIM });
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("that the undo of an approval of rewritten words put back reads stale, since it was given for the old words", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await press(ctx, id, { kind: "approve", item: ITEM });
    await publish(ctx, id, { ...SHOWN, ...CLAIM });
    expect(await standing(ctx, id)).toBe("stale");
    const again = await approveAndGoOn(ctx, id);
    expect(await standing(ctx, id)).toBe("approved");
    await undo(ctx, id, again);
    expect(await standing(ctx, id)).toBe("stale");
    expect(approvals(ctx, id)).toEqual([true, true, true]);
  });

  it.each([
    ["the review is settled", async (ctx: Ctx, id: ReviewId) => void (await act(ctx, id, { kind: "settle", settled: true }))],
    ["the repository has moved and git can't be read", async (ctx: Ctx) => {
      const { root } = ctx.repo;
      renameSync(root, `${root}-moved`);
      onTestFinished(() => renameSync(`${root}-moved`, root));
    }],
  ])("of a rewritten item still reads stale, and one of an item left as it was still reads approved, when %s", async (_, stopGit) => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    for (const item of [ITEM, "rename-helper" as ItemId]) await press(ctx, id, { kind: "approve", item });
    await publish(ctx, id, { ...SHOWN, ...CLAIM });
    const states = (shown: ReviewView) => shown.items.map((i) => [i.id, i.approval.state]);
    const read = [[ITEM, "stale"], ["rename-helper", "approved"]];
    expect(states(await refresh(ctx, id))).toEqual(read);

    await stopGit(ctx, id);
    const without = await refresh(ctx, id);
    expect(without.git.kind).toBe("unavailable");
    expect(states(without)).toEqual(read);
  });

  it("with no decision, on an item whose words are behind the code, asks for the same check before a new approval and after its quick undo", async () => {
    const ctx = await setup();
    const id = await imported(ctx);
    commitFile(ctx, FILE_CHANGED);
    // As a verdict that an earlier build stored while git could not be read, which names no code. It is held to the code its words described.
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.exec("UPDATE verdict SET rev = NULL");
    } finally {
      db.close();
    }
    /** What the item reads as and what it asks the user to check. The check's token goes with the decisions and is left out. */
    const asked = async () => {
      const { approval, freshness, reviewCheck } = await listed(ctx, id);
      const { token: _, ...check } = reviewCheck ?? { token: null };
      return { state: approval.state, freshness, check };
    };
    const before = await asked();
    expect(before).toEqual({ state: "stale", freshness: "behind", check: { tip: ctx.repo.sha("feature"), questions: [], outdated: true, changed: true, files: CONSTANTS.files } });

    const approved = await approveAndGoOn(ctx, id);
    expect(await asked()).toEqual({ state: "approved", freshness: "behind", check: {} });
    await undo(ctx, id, approved);
    expect(approvals(ctx, id)).toEqual([true, false]);
    expect(await asked()).toEqual(before);
  });
});

describe("a decision stored before the upgrade", () => {
  it("says nothing of what was read or who sent it, and is approved over, undone to and reopened as any other", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await act(ctx, id, { kind: "approve", item: ITEM });
    asBeforeUpgrade(ctx);
    const [old] = decisions(ctx, id);
    expect(provenance(ctx, id, "item", ITEM)).toEqual({ read: null, origin: null, restores: null });
    expect(provenance(ctx, id, "file", PATH)).toEqual({ read: null, origin: null, restores: null });
    expect((await itemView(ctx, id, ITEM)).approval.state).toBe("approved");

    // Approved over: the new decision says what was read.
    const approved = (await press(ctx, id, { kind: "approve", item: ITEM, advance: true }, from(PHONE, "approve-2"))).shown;
    expect(approved.items.find((i) => i.id === ITEM)?.approval.state).toBe("approved");
    expect(provenance(ctx, id, "item", ITEM)?.read?.comparison).toEqual(comparison(commits(ctx)));
    // Undone to: the old approval holds again.
    const undone = await ctx.server.service.act(id, { kind: "unapprove", ...approved.justApproved!, restore: true }, from(PHONE, "undo-1"));
    expect(undone.ok && undone.data.items.find((i) => i.id === ITEM)?.approval.state).toBe("approved");
    expect(provenance(ctx, id, "item", ITEM)).toEqual({ read: null, origin: from(PHONE, "undo-1"), restores: old!.seq });
    // Reopened: the row says what is on screen and keeps what the old approval was bound to.
    const { shown, token } = await press(ctx, id, { kind: "unapprove", item: ITEM }, from(PHONE, "reopen-1"));
    expect(shown.items.find((i) => i.id === ITEM)?.approval.state).toBe("none");
    const reopening = decisions(ctx, id).at(-1)!;
    expect(made(reopening)).toEqual({ client: PHONE, operation: "reopen-1", token, ...revisionOf(ctx, id, ITEM), ...commits(ctx), restores: null });
    expect(said(reopening.record)).toEqual({ ...said(old!.record), approved: false, scope: undefined, confirmed: undefined });
  });
});

describe("the commits a decision needs", () => {
  it("are listed with it or not at all: a reopening that fails part-way leaves neither its row nor the newer commit, and the approval stands", async () => {
    const ctx = await setup();
    const id = await reviewed(ctx);
    await act(ctx, id, { kind: "approve", item: ITEM });
    const approved = commits(ctx);
    await moveTip(ctx, id);
    const now = commits(ctx);
    const before = { decisions: decisions(ctx, id), pinned: pinned(ctx, id) };
    expect(before.pinned).not.toContain(now.tip_sha);
    // The database refuses the newer tip, which is the last thing the reopening's transaction lists.
    const db = new DatabaseSync(dbFile(ctx.home));
    onTestFinished(() => db.close());
    db.exec(`CREATE TRIGGER refuse_tip BEFORE INSERT ON review_pin WHEN NEW.sha = '${now.tip_sha}' BEGIN SELECT RAISE(ABORT, 'no room for this commit'); END`);
    const token = (await itemView(ctx, id, ITEM)).decisionToken!;
    await expect(ctx.server.service.act(id, { kind: "unapprove", item: ITEM, expected: token })).rejects.toThrow("no room for this commit");
    expect(decisions(ctx, id)).toEqual(before.decisions);
    expect(pinned(ctx, id)).toEqual(before.pinned);
    expect((await itemView(ctx, id, ITEM)).approval.state).toBe("approved");

    db.exec("DROP TRIGGER refuse_tip");
    await press(ctx, id, { kind: "unapprove", item: ITEM });
    expect(decisions(ctx, id)).toHaveLength(before.decisions.length + 1);
    expect(pinned(ctx, id)).toEqual(expect.arrayContaining([approved.base_sha, approved.tip_sha, now.tip_sha]));
  });

  it("are those of what it is bound to and of what was read, listed in the transaction that stores it", () => {
    const review = "r_8ch32s" as ReviewId;
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    db.exec(`CREATE TABLE review(id TEXT PRIMARY KEY); INSERT INTO review VALUES ('${review}');${DECISION_SCHEMA}`);
    RECORD_SCHEMA(db);
    const history = new DecisionHistory(db);
    const sha = (digit: string) => digit.repeat(40);
    const bound = { kind: "ok", baseSha: sha("a"), mergeBase: sha("b"), tipSha: sha("c") } as const;
    const read = { comparison: { kind: "ok", baseSha: sha("d"), mergeBase: sha("b"), tipSha: sha("e") }, revision: 2, hash: "h", token: "t" } as const;
    const reopen = () => history.record(review, bound, "then", { kind: "item", item: ITEM, revision: 1, bindings: [], approved: false }, { read, origin: undefined });
    const stored = () => [db.prepare("SELECT count(*) AS n FROM review_decision").get()?.n, db.prepare("SELECT sha, state FROM review_pin ORDER BY sha").all()];

    db.exec("BEGIN");
    reopen();
    expect(stored()).toEqual([1, ["a", "b", "c", "d", "e"].map((digit) => ({ sha: sha(digit), state: "wanted" }))]);
    db.exec("ROLLBACK");
    expect(stored()).toEqual([0, []]);
    reopen();
    expect(stored()).toEqual([1, ["a", "b", "c", "d", "e"].map((digit) => ({ sha: sha(digit), state: "wanted" }))]);
  });
});
