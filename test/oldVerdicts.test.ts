import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { fingerprint, Git } from "../src/core/git";
import { reviewMigrations } from "../src/core/storage/reviewSchema";
import type { CommitResult, ItemContent, ItemId, PullResult, ReviewId, StoredImage, ThreadId, WireFile } from "../src/core/types";
import { parseWorkingCopy } from "../src/core/workingCopy";
import { checkReviewHome, dbFile } from "../src/server/appData";
import { FakeRuntime } from "./fakeRuntime";
import { makeReviewedRepo, tempDir } from "./helpers";
import { act, agent, CONSTANTS, good, itemJson, manifest, refresh, rows, seeded, serve, setup, type Ctx } from "./httpHarness";

const REVIEW = "r_8f2k3a" as ReviewId;
const ITEM = "app-constants" as ItemId;
const PATH = "src/app.ts";
/** The fields an item had in the build of schema 14, which is every field its `content_json` held. */
const FIELDS_THEN = ["chapter", "title", "visible", "ruling", "partly", "summary", "why", "history", "quotes", "notRuled", "pros", "cons", "open", "excerpts", "tests", "arch", "shots", "noShots", "steps", "evidenceLead", "noEvidence", "files", "fileNotes", "sections"];
const minutes = (n: number): string => new Date(Date.parse("2026-03-01T09:00:00.000Z") + n * 60_000).toISOString();

type Verdict = { readonly rev: string | null; readonly at: string };
type Revision = { readonly words: Record<string, unknown>; readonly at: string; readonly describedRev?: string | null };

/**
 * A home whose database is as the build of schema 14 left it, the last before a decision was stored with an approval. It
 * has the tables of that version and the rows that build wrote for one review of a real repository: its item's revisions,
 * in order, and the approval. That build stored an approval as a row of `verdict` alone. `rev` was the fingerprint of the
 * item's files at the tip, or null when git could not be read at that moment. A revision's `describedRev` is the
 * fingerprint of its files at the tip as it is when this runs, unless one is given.
 */
async function homeOfSchema14(revisions: readonly Revision[], verdict: (tipRev: string) => Verdict, createdAt = revisions[0]!.at): Promise<Ctx> {
  const repo = makeReviewedRepo();
  const home = tempDir("review-home-");
  // The server takes a home only with this runtime's marker in it, which is written while the home is still empty.
  checkReviewHome(home, true);
  const blobs = await new Git().blobs(repo.root, repo.sha("feature"));
  const db = new DatabaseSync(dbFile(home));
  try {
    db.exec(reviewMigrations.slice(0, 14).join("\n"));
    db.exec("PRAGMA user_version = 14");
    db.prepare("INSERT INTO project(id, repo_git, repo_path, name, created_at) VALUES ('p_0123456789ab', ?, ?, 'shop', ?)").run(join(repo.root, ".git"), repo.root, createdAt);
    db.prepare("INSERT INTO review(id, project_id, title, base, tip, created_at) VALUES (?, 'p_0123456789ab', 'Feature work', 'main', 'feature', ?)").run(REVIEW, createdAt);
    db.prepare("INSERT INTO chapter(review_id, n, title, blurb) VALUES (?, 1, 'Core', 'The app''s own code.')").run(REVIEW);
    db.prepare("INSERT INTO item(review_id, id, position, revision) VALUES (?, ?, 0, ?)").run(REVIEW, ITEM, revisions.length);
    const insert = db.prepare("INSERT INTO item_revision(review_id, item_id, n, hash, content_json, described_rev, thread_n, note, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)");
    revisions.forEach(({ words, at, describedRev }, i) => {
      const parsed = parseWorkingCopy({ "review.json": manifest(REVIEW, undefined, [ITEM]), [`items/${ITEM}/item.json`]: itemJson(words) }, REVIEW);
      if (!parsed.ok) throw new Error(parsed.issues.map((issue) => issue.message).join("\n"));
      const { content, hash } = parsed.value.items[0]!;
      const then = Object.fromEntries(FIELDS_THEN.map((field) => [field, (content as ItemContent<StoredImage> & Record<string, unknown>)[field]]));
      insert.run(REVIEW, ITEM, i + 1, hash, JSON.stringify(then), describedRev === undefined ? fingerprint(content.files, blobs) : describedRev, at);
    });
    const { rev, at } = verdict(fingerprint(CONSTANTS.files, blobs));
    db.prepare("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, ?, ?)").run(REVIEW, ITEM, rev, at);
  } finally {
    db.close();
  }
  const bridge = new FakeRuntime();
  const logged: string[] = [];
  return { repo, home, bridge, logged, ...(await serve(home, bridge, logged)) };
}

const listed = async (ctx: Ctx) => (await refresh(ctx, REVIEW)).items.find((i) => i.id === ITEM)!;
const standing = async (ctx: Ctx) => (await listed(ctx)).approval.state;

/** A new revision that changes the item's title and nothing else, as its agent publishes one: the words are pulled, and go back with the title changed. */
async function retitle(ctx: Ctx, title: string): Promise<void> {
  const root = `/v1/agent/reviews/${REVIEW}`;
  const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=${ITEM}`));
  const file = `items/${ITEM}/item.json`;
  const words = JSON.parse((files[file] as Extract<WireFile, { text: string }>).text) as Record<string, unknown>;
  const committed = await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: null, files: { ...files, [file]: { text: JSON.stringify({ ...words, title }) } } }));
  expect(committed.changed).toEqual([ITEM]);
}

function changeCode(ctx: Ctx): void {
  ctx.repo.write(PATH, "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
  ctx.repo.commit("The constants change");
}

describe("an approval the build of schema 14 stored while git could not be read, which has no fingerprint of its code", () => {
  const unread = (): Verdict => ({ rev: null, at: minutes(2) });

  it("comes up approved while the code is as the approved words described it", async () => {
    const ctx = await homeOfSchema14([{ words: CONSTANTS, at: minutes(1) }], unread);
    expect(rows(ctx, "PRAGMA user_version")).toEqual([{ user_version: 23 }]);
    expect(rows(ctx, "SELECT rev FROM verdict")).toEqual([{ rev: null }]);
    expect(rows(ctx, "SELECT count(*) AS n FROM review_decision")).toEqual([{ n: 0 }]);
    expect(await listed(ctx)).toMatchObject({ approval: { state: "approved" }, freshness: "current" });
  });

  it("reads stale once its code changes, and still does after a revision that changes only the title is published on the new code", async () => {
    const ctx = await homeOfSchema14([{ words: CONSTANTS, at: minutes(1) }], unread);
    changeCode(ctx);
    expect(await listed(ctx)).toMatchObject({ approval: { state: "stale" }, freshness: "behind" });

    // The new revision describes the code as it is now, so the item's words are no longer behind. The approval was given for the code before.
    await retitle(ctx, "A fourth constant");
    expect(rows(ctx, "SELECT rev FROM verdict")).toEqual([{ rev: null }]);
    expect(await listed(ctx)).toMatchObject({ title: "A fourth constant", approval: { state: "stale" }, freshness: "current", reviewCheck: { changed: true } });
  });

  it("still stands after a revision that changes only the title while the code is as it was", async () => {
    const ctx = await homeOfSchema14([{ words: CONSTANTS, at: minutes(1) }], unread);
    await retitle(ctx, "A fourth constant");
    expect(await listed(ctx)).toMatchObject({ title: "A fourth constant", approval: { state: "approved" } });
    changeCode(ctx);
    expect(await standing(ctx)).toBe("stale");
  });

  it("reads stale when the words it was given for name no code either, since nothing says what it was given for", async () => {
    const ctx = await homeOfSchema14([{ words: CONSTANTS, at: minutes(1), describedRev: null }], unread);
    expect(await listed(ctx)).toMatchObject({ approval: { state: "stale" }, freshness: "unknown" });
  });
});

describe("an approval the build of schema 14 stored on an item that was rewritten, which no row says was given for the words as they stand", () => {
  const CLAIM = { ...CONSTANTS, summary: "These constants turn every check off for a signed-out user." };
  /** The words, then a rewrite of what they claim, and the approval dated after both. */
  const rewritten = [{ words: CONSTANTS, at: minutes(1) }, { words: CLAIM, at: minutes(2) }];
  const after = (tipRev: string): Verdict => ({ rev: tipRev, at: minutes(3) });

  /**
   * A known limit, and not a reading to rely on. Three histories leave these same rows. In one the user approved the
   * rewritten words, and the approval is sound. In another they approved the first words while the clock ran fast, so the
   * approval is dated after a rewrite that came later. In the third that build read the item, was still reading git when
   * the rewrite was published, and then stored the approval with the time git answered. A verdict holds a fingerprint and
   * a time and not the revision that was on screen, which is what a decision stores now. To read all three as stale, every
   * approval from before decisions would have to read stale on any item whose claim or evidence was ever rewritten.
   */
  it("stands when every time is in the order the rows were written, which places it after the rewrite, though the rows can't say it was not given for the words before", async () => {
    const ctx = await homeOfSchema14(rewritten, after, minutes(0));
    expect(await standing(ctx)).toBe("approved");
  });

  it("reads stale when the review is dated later than its own first revision, since the clock changed and the times no longer say which words it was given for", async () => {
    // The review's row is written before any revision of its items. One dated after them was dated by another clock.
    const ctx = await homeOfSchema14(rewritten, after, minutes(5));
    expect(await listed(ctx)).toMatchObject({ approval: { state: "stale" }, reviewCheck: { description: "The explanation or its conditions changed." } });
  });

  it("stands in such a review while no revision changed the claim or the evidence", async () => {
    const ctx = await homeOfSchema14([{ words: CONSTANTS, at: minutes(1) }, { words: { ...CONSTANTS, title: "A fourth constant" }, at: minutes(2) }], after, minutes(5));
    expect(await standing(ctx)).toBe("approved");
  });
});

describe("an approval with no fingerprint and no decision, on an item whose words its author stamps again", () => {
  /** The first thread the fake T3 starts, which writes the review. */
  const AUTHOR = "f0000000-0000-4000-8000-000000000001" as ThreadId;
  const described = (ctx: Ctx) => rows(ctx, `SELECT n, described_rev FROM item_revision WHERE item_id = '${ITEM}'`);

  it("is withdrawn by the stamp, which overwrites the only record of the code it was given for", async () => {
    const ctx = await setup();
    const id = await seeded(ctx, AUTHOR);
    const state = async () => (await refresh(ctx, id)).items.find((i) => i.id === ITEM)!.approval.state;
    // The row is made by hand, in the shape the tests above bring up from a database of schema 14, which has no author's session.
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, NULL, ?)").run(id, ITEM, new Date().toISOString());
    } finally {
      db.close();
    }
    expect(await state()).toBe("approved");
    changeCode(ctx);
    expect(await state()).toBe("stale");
    const before = described(ctx);

    // In a sync round the author pulls the one item and commits it as it is, which says its words hold for the code as it is now.
    await act(ctx, id, { kind: "send_sync" });
    await ctx.server.service.idle();
    const root = `/v1/agent/reviews/${id}`;
    const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=${ITEM}`));
    expect(await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: AUTHOR, files }))).toMatchObject({ changed: [], unchanged: 1 });
    // The same revision now names the new code, and nothing is left that names the old.
    expect(described(ctx).map((row) => row.n)).toEqual(before.map((row) => row.n));
    expect(described(ctx)).not.toEqual(before);
    expect(await state()).toBe("none");
    expect(rows(ctx, "SELECT count(*) AS n FROM verdict")).toEqual([{ n: 0 }]);
  });

  it("is not put back by the quick undo of a later approval once the stamp was made, since nothing names its code any more", async () => {
    const ctx = await setup();
    const id = await seeded(ctx, AUTHOR);
    const item = async () => (await refresh(ctx, id)).items.find((i) => i.id === ITEM)!;
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("INSERT INTO verdict(review_id, item_id, rev, at) VALUES (?, ?, NULL, ?)").run(id, ITEM, new Date().toISOString());
    } finally {
      db.close();
    }
    changeCode(ctx);
    expect((await item()).approval.state).toBe("stale");
    await act(ctx, id, { kind: "send_sync" });
    await ctx.server.service.idle();

    // The user approves the new code while the author is at work, and the author then commits the item as it is.
    const approved = await act(ctx, id, { kind: "approve", item: ITEM, advance: true });
    const root = `/v1/agent/reviews/${id}`;
    const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=${ITEM}`));
    await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: AUTHOR, files }));
    expect((await item()).approval.state).toBe("approved");

    // The undo takes the new approval away. The old one was given for the code before, which the stamp wrote over.
    await act(ctx, id, { kind: "unapprove", ...approved.justApproved!, restore: true });
    expect((await item()).approval.state).toBe("none");
    expect(rows(ctx, "SELECT count(*) AS n FROM verdict")).toEqual([{ n: 0 }]);
  });
});
