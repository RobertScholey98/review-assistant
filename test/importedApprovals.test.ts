import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { CommitResult, ImportResult, ItemId, PullResult, ReviewId, ReviewView } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { git } from "./helpers";
import { act, agent, CONSTANTS, good, itemJson, manifest, refresh, rows, setup, view, type Ctx } from "./httpHarness";

const ITEM = "app-constants" as ItemId;
const PATH = "src/app.ts";
/** The helper's file as the reviewed branch has it under its new name, and with one line of it changed. */
const HELPER = "export function helper() {\n  return 'help';\n}\n// one\n// two\n// three\n";
const HELPER_CHANGED = HELPER.replace("'help'", "'no help'");

/** A guide's item about the line that moves, which quotes both sides of it. */
const QUOTED = (before: string, after: string) => ({ ...CONSTANTS, files: [PATH], noEvidence: null, excerpts: [{ file: PATH, caption: "b moves.", before, after }] });
/** A guide's item that lists the helper's file by the name it had before the branch renamed it. */
const OLD_NAME = { title: "The helper moves", files: ["src/old-name.ts"] };

/** A review from a guide written against the reviewed branch as it is now, which says `ITEM` is approved. */
async function imported(ctx: Ctx, item: Record<string, unknown>): Promise<ReviewId> {
  const result = await good(agent<ImportResult>(ctx, "POST", "/v1/agent/import", {
    path: ctx.repo.root, title: "Feature Review Guide", base: "main", tip: "feature", describedAt: ctx.repo.sha("feature"),
    files: { "review.json": manifest("guide", [{ n: 1, title: "Core", blurb: "" }], [ITEM]), [`items/${ITEM}/item.json`]: itemJson(item) },
    verdicts: [{ item: ITEM, state: "approved", note: "" }],
  }));
  expect([result.approved, result.warnings.filter((w) => w.code === "unverified_import")]).toEqual([1, []]);
  return result.review.id;
}

/** The rows an import left before it stored a decision: the approval with the fingerprint of its files at the tip, and nothing else. */
function asImportedBefore(ctx: Ctx, id: ReviewId): void {
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("DELETE FROM review_decision WHERE review_id = ?").run(id);
  } finally {
    db.close();
  }
}

const standing = async (ctx: Ctx, id: ReviewId) => (await refresh(ctx, id)).items.find((i) => i.id === ITEM)!.approval.state;
const decisions = (ctx: Ctx, id: ReviewId) => rows(ctx, `SELECT record_json FROM review_decision WHERE review_id = '${id}' AND scope = 'item' ORDER BY seq`).map((row) => JSON.parse(String(row.record_json)));

/** A second commit on the reviewed branch that moves `b` again, so the base can go on to the first and leave the tip as it is. */
function secondCommit(ctx: Ctx): string {
  const first = ctx.repo.sha("feature");
  ctx.repo.write(PATH, "export const a = 1;\nexport const b = 21;\nexport const c = 3;\nexport const d = 4;\n");
  ctx.repo.commit("b moves again");
  return first;
}

describe("an approval that came with an imported guide", () => {
  it("reads stale once the base side of the code it quotes changes, though the tip is as it was", async () => {
    const ctx = await setup();
    const first = secondCommit(ctx);
    const id = await imported(ctx, QUOTED("export const b = 2;", "export const b = 21;"));
    expect(await standing(ctx, id)).toBe("approved");

    // The base goes on to the branch's first commit. The line now moves from 20 and not from 2, and no file at the tip differs.
    const tip = ctx.repo.sha("feature");
    git(ctx.repo.root, "branch", "-f", "main", first);
    expect(ctx.repo.sha("feature")).toBe(tip);
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("reads stale once a file it lists under its old name changes under its new one", async () => {
    const ctx = await setup();
    const id = await imported(ctx, OLD_NAME);
    expect(await standing(ctx, id)).toBe("approved");

    ctx.repo.write("src/new-name.ts", HELPER_CHANGED);
    ctx.repo.commit("The helper says something else");
    expect((await refresh(ctx, id)).files.find((f) => f.path === "src/new-name.ts")?.from).toBe("src/old-name.ts");
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("reads stale once a file it lists under its old name changes after the rename was merged, and stands while it has not", async () => {
    const ctx = await setup();
    const id = await imported(ctx, OLD_NAME);
    // The base takes the branch in, so the comparison no longer shows the rename, and the old name is on neither side.
    git(ctx.repo.root, "branch", "-f", "main", "feature");
    ctx.repo.write("docs/later.md", "Later.\n");
    ctx.repo.commit("Something else");
    expect((await refresh(ctx, id)).files.map((f) => f.path)).toEqual(["docs/later.md"]);
    expect(await standing(ctx, id)).toBe("approved");

    ctx.repo.write("src/new-name.ts", HELPER_CHANGED);
    ctx.repo.commit("The helper says something else");
    expect((await refresh(ctx, id)).files.find((f) => f.path === "src/new-name.ts")).toMatchObject({ status: "modified", from: null });
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("reads stale once a file it lists under its old name becomes executable after the rename was merged", async () => {
    const ctx = await setup();
    const id = await imported(ctx, OLD_NAME);
    git(ctx.repo.root, "branch", "-f", "main", "feature");
    expect(await standing(ctx, id)).toBe("approved");
    git(ctx.repo.root, "update-index", "--chmod=+x", "src/new-name.ts");
    git(ctx.repo.root, "commit", "-q", "-m", "The helper can be run");
    expect((await refresh(ctx, id)).files.find((f) => f.path === "src/new-name.ts")).toMatchObject({ oldMode: "100644", newMode: "100755" });
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("still stands when a commit lands that touches none of its files, and when the base takes the branch in whole", async () => {
    const ctx = await setup();
    const id = await imported(ctx, QUOTED("export const b = 2;", "export const b = 20;"));
    ctx.repo.write("docs/notes.md", "# Notes\n\nMore of them.\n");
    ctx.repo.commit("More notes");
    expect(await standing(ctx, id)).toBe("approved");
    // Merged: the comparison has no change left, and the files are the ones that were approved.
    git(ctx.repo.root, "branch", "-f", "main", "feature");
    expect(await standing(ctx, id)).toBe("approved");
  });

  it("is stored as a decision of the first revision, bound to the comparison the guide was checked against, with a binding for each file", async () => {
    const ctx = await setup();
    const id = await imported(ctx, QUOTED("export const b = 2;", "export const b = 20;"));
    const base = ctx.repo.sha("main");
    const [decision, ...others] = decisions(ctx, id);
    expect(others).toEqual([]);
    expect(decision).toMatchObject({
      kind: "item", item: ITEM, revision: 1, approved: true,
      comparison: { kind: "ok", baseSha: base, mergeBase: base, tipSha: ctx.repo.sha("feature") },
      scope: { claim: expect.any(String), evidence: expect.any(String) },
      bindings: [{ path: PATH, fingerprint: expect.any(String), anchors: [expect.any(String)] }],
    });
    // Nobody read it in the app, so the row says nothing of a client or of what was on screen.
    expect(rows(ctx, `SELECT client, operation, token, item_revision, tip_sha, restores FROM review_decision WHERE review_id = '${id}'`)).toEqual([
      { client: null, operation: null, token: null, item_revision: null, tip_sha: null, restores: null },
    ]);
    expect(rows(ctx, `SELECT at FROM verdict WHERE review_id = '${id}'`)).toEqual([{ at: decision.at }]);
  });
});

/** A new revision of the item with these words, as its agent publishes one. */
async function publish(ctx: Ctx, id: ReviewId, words: Record<string, unknown>): Promise<void> {
  const root = `/v1/agent/reviews/${id}`;
  const { files } = await good(agent<PullResult>(ctx, "GET", `${root}/pull?item=${ITEM}`));
  await good(agent<CommitResult>(ctx, "POST", `${root}/commit`, { thread: null, files: { ...files, [`items/${ITEM}/item.json`]: itemJson(words) } }));
}

/** Gives every revision of the item, every decision on it and its approval one time, as a host whose clock stood still would have. */
function dateAlike(ctx: Ctx, id: ReviewId): void {
  const at = "2020-07-01T12:00:00.000Z";
  const db = new DatabaseSync(dbFile(ctx.home));
  try {
    db.prepare("UPDATE review SET created_at = ? WHERE id = ?").run(at, id);
    db.prepare("UPDATE item_revision SET created_at = ? WHERE review_id = ?").run(at, id);
    db.prepare("UPDATE verdict SET at = ? WHERE review_id = ?").run(at, id);
    db.prepare("UPDATE review_decision SET record_json = json_set(record_json, '$.at', ?) WHERE review_id = ?").run(at, id);
  } finally {
    db.close();
  }
}

describe("an imported approval and a later revision of its item", () => {
  const CLAIM = { summary: "These constants turn every check off for a signed-out user." };
  const TITLE = { title: "A fourth constant" };

  it("reads stale while the claim is not the one in the guide, and approved again once the guide's words are back, whatever the rows' times say", async () => {
    const ctx = await setup();
    const id = await imported(ctx, CONSTANTS);
    await publish(ctx, id, { ...CONSTANTS, ...CLAIM });
    expect((await refresh(ctx, id)).items.find((i) => i.id === ITEM)).toMatchObject({ approval: { state: "stale" }, reviewCheck: { description: "The explanation or its conditions changed." } });
    // The guide's words come back under a new title. The decision names them, so no time has to say which words were approved.
    await publish(ctx, id, { ...CONSTANTS, ...TITLE });
    expect(await standing(ctx, id)).toBe("approved");
    dateAlike(ctx, id);
    expect(await standing(ctx, id)).toBe("approved");
  });

  it("is put back as its own decision by the quick undo of a later approval, and is then held to the guide's words and code as before", async () => {
    const ctx = await setup();
    const id = await imported(ctx, CONSTANTS);
    const [first] = decisions(ctx, id);
    const item = (await view(ctx, id)).items.find((i) => i.id === ITEM)!;
    const approved = await act(ctx, id, { kind: "approve", item: ITEM, expected: item.decisionToken, advance: true });
    const undone: ReviewView = await act(ctx, id, { kind: "unapprove", ...approved.justApproved!, restore: true });
    expect(undone.items.find((i) => i.id === ITEM)?.approval.state).toBe("approved");
    const [, , put] = decisions(ctx, id);
    const { at: _then, ...said } = first;
    expect(put).toMatchObject(said);
    expect(rows(ctx, `SELECT restores FROM review_decision WHERE review_id = '${id}' AND scope = 'item' ORDER BY seq`).map((row) => row.restores)).toEqual([null, null, 1]);

    await publish(ctx, id, { ...CONSTANTS, ...CLAIM });
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("is withdrawn by a reopening, whose row keeps the comparison and the files the guide's approval was bound to", async () => {
    const ctx = await setup();
    const id = await imported(ctx, CONSTANTS);
    const [first] = decisions(ctx, id);
    const item = (await view(ctx, id)).items.find((i) => i.id === ITEM)!;
    const reopened = await act(ctx, id, { kind: "unapprove", item: ITEM, expected: item.decisionToken });
    expect(reopened.items.find((i) => i.id === ITEM)?.approval.state).toBe("none");
    expect(decisions(ctx, id).at(-1)).toMatchObject({ approved: false, revision: 1, bindings: first.bindings, comparison: first.comparison });
  });
});

describe("an approval imported before an import stored a decision", () => {
  it("reads stale while a file it lists has another name at the tip that the item does not list, since its fingerprint says nothing of that file", async () => {
    const ctx = await setup();
    const id = await imported(ctx, OLD_NAME);
    asImportedBefore(ctx, id);
    expect(decisions(ctx, id)).toEqual([]);
    // Nothing has changed since the import. The fingerprint holds no blob for the old name, so it could not tell if something had.
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("still reads stale once the base has taken that name in, when the comparison no longer says there was one", async () => {
    const ctx = await setup();
    const id = await imported(ctx, OLD_NAME);
    asImportedBefore(ctx, id);
    git(ctx.repo.root, "branch", "-f", "main", "feature");
    expect(await standing(ctx, id)).toBe("stale");
    ctx.repo.write("src/new-name.ts", HELPER_CHANGED);
    ctx.repo.commit("The helper says something else");
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("still stands when the item lists the file under both names, and reads stale once the file changes", async () => {
    const ctx = await setup();
    const id = await imported(ctx, { ...OLD_NAME, files: ["src/old-name.ts", "src/new-name.ts"] });
    asImportedBefore(ctx, id);
    expect(await standing(ctx, id)).toBe("approved");
    ctx.repo.write("src/new-name.ts", HELPER_CHANGED);
    ctx.repo.commit("The helper says something else");
    expect(await standing(ctx, id)).toBe("stale");
  });

  it("still stands for a file the branch deleted, which has no other name", async () => {
    const ctx = await setup();
    const id = await imported(ctx, { title: "The legacy file goes", files: ["legacy.txt"] });
    asImportedBefore(ctx, id);
    expect(await standing(ctx, id)).toBe("approved");
  });
});
