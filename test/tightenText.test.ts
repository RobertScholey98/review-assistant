import { expect, it } from "vitest";
import type { CommitResult, ItemId, ReviewId, ReviewView, WireFile } from "../src/core/types";
import { act, agent, good, itemJson, itemView, manifest, RENAME, seeded, setup, view, type Ctx } from "./httpHarness";

/**
 * What the overview says a tighten does to an approval, held against what the host does with one. A tighten rewrites an
 * item's words and leaves its files as they are, and that is a new claim: the approval given for the old words does not
 * cover it. Only a revision that changes nothing but the item's title or place leaves the approval standing.
 */

const ITEM = "rename-helper" as ItemId;
/** The page's module, named in a way the check does not follow, since this file is checked without the DOM's types. */
const CHAIN_PAGE = "../src/renderer/chainPage";
type ChainPage = { tightenOffer(shown: Record<string, unknown>): { readonly keeps: string } | null };

const commit = (ctx: Ctx, id: ReviewId, files: Record<string, WireFile>) => good(agent<CommitResult>(ctx, "POST", `/v1/agent/reviews/${id}/commit`, { thread: null, files }));
/** The line under the overview's offer to tighten, as the page draws it for a review. */
async function line(shown: ReviewView): Promise<string> {
  const { tightenOffer } = (await import(CHAIN_PAGE)) as ChainPage;
  return tightenOffer({ settled: false, items: shown.items.length, needsTightening: shown.needsTightening, hasPath: shown.path !== null, pr: "ok", round: shown.tighten, writerOpen: false })!.keeps;
}

it("says what a tighten does to an approval as the host does it: a rewritten item asks again, a retitled one does not", async () => {
  const ctx = await setup();
  const id = await seeded(ctx);
  await act(ctx, id, { kind: "approve", item: ITEM });
  const said = await line(await view(ctx, id));

  // A new title alone, which is how the item is shown and not what it claims.
  await commit(ctx, id, { "review.json": manifest(id), [`items/${ITEM}/item.json`]: itemJson({ ...RENAME, title: "The helper has a clearer name" }) });
  expect((await itemView(ctx, id, ITEM)).approval.state).toBe("approved");
  // Another chapter, which is where it is read and not what it claims.
  await commit(ctx, id, { "review.json": manifest(id), [`items/${ITEM}/item.json`]: itemJson({ ...RENAME, title: "The helper has a clearer name", chapter: 2 }) });
  expect((await itemView(ctx, id, ITEM)).approval.state).toBe("approved");

  // The words rewritten, as a tighten does, with the item's files as they were.
  const rewritten = await commit(ctx, id, { "review.json": manifest(id), [`items/${ITEM}/item.json`]: itemJson({ ...RENAME, title: "The helper has a clearer name", chapter: 2, summary: "Its file is src/new-name.ts now." }) });
  expect(rewritten.changed).toEqual([ITEM]);
  const after = await itemView(ctx, id, ITEM);
  expect(after.content.files).toEqual(RENAME.files);
  expect(after.approval.state).toBe("stale");

  expect(said).toBe("It changes no code. An item it rewrites asks for your approval again, and one it only retitles or moves keeps it.");
  // The files staying the same is not what keeps an approval.
  expect(said).not.toMatch(/files stay the same/);
});
