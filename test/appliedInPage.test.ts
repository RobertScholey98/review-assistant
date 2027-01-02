import { afterEach, describe, expect, it, vi } from "vitest";
import type { ItemId, Result } from "../src/core/types";
import { itemView, seeded, setup, view } from "./httpHarness";
import { elementOf, load, pageGone, press, readingGiven } from "./pageHarness";

/**
 * The callers of a write that stand inside the page's largest parts, each given the answer `applied`: the host made the
 * write and could not read what it changed to answer with it. Each part is drawn over a review as a real host gives it,
 * which is the only way to have all that such a part reads. The write itself is answered by the test.
 *
 * Each clears up as after a success, says "Done, but the review couldn't be read again" without a failure's heading or
 * look, and reads again what the answer would have brought. A refusal clears nothing.
 */
const ITEM = "app-constants" as ItemId;
const applied: Result<never> = { ok: false, error: { code: "applied", message: "This was done, but the review couldn't be read afterwards. Read the review again to see how it stands." } };
const refused: Result<never> = { ok: false, error: { code: "invalid_action", message: "The review changed. Look at it before trying again." } };
const TITLE = "Done, but the review couldn't be read again";
const nothing = () => {};
/** What a part reads of the reader's own marks, when the test is not about them. */
const noMarks = () => {
  readingGiven().now = { notes: new Map(), reminders: new Map(), noteSources: new Map(), decisions: new Map(), read: new Set<ItemId>(), parked: new Set<ItemId>(), ready: true, save: async () => ({ ok: true, value: null }), ownSave: () => false } as never;
};

afterEach(pageGone);

describe("the suggested wording of an item", () => {
  const dismissed = async (answer: Result<never>) => {
    const ctx = await setup();
    const id = await seeded(ctx);
    const read = await itemView(ctx, id, ITEM);
    // A suggestion for the item's words as they stand, which is what offers Dismiss.
    const suggestion = { item: ITEM, revision: read.revision.n, at: "2026-01-01T00:00:00.000Z", changes: [{ field: "summary", from: read.content.summary, to: "Four constants now." }] };
    const review = { ...(await view(ctx, id)), adaptation: { suggestions: [suggestion] } };
    noMarks();
    const refresh = vi.fn();
    const dismissAdaptation = vi.fn(async () => answer);
    const { drawn } = await load("drawn");
    const part = await drawn(() => load("itemPage"), ({ ItemPage }, showNotice) => ItemPage({
      api: { dismissAdaptation }, review, item: read, now: Date.now(), act: async () => true, tell: async () => null, refresh, showNotice, dives: { current: null }, viewer: null,
      onViewer: nothing, onAllDiffs: nothing, chainAsked: null, onChainAsked: nothing, onChain: nothing, onItem: nothing, onShift: nothing, openFolds: [], onFold: nothing,
      position: 0, bar: null, needs: { current: null }, decisionReady: true,
    }));
    const wording = () => elementOf(part.again(), (props) => "data-suggested-wording" in props);
    press(elementOf(wording(), (props) => props["children"] === "Try suggested wording"));
    expect(elementOf(wording(), (props) => props["children"] === "Show original")).toBeDefined();
    press(elementOf(wording(), (props) => props["aria-label"] === "Dismiss suggested wording"));
    return { ...part, refresh, dismissAdaptation, wording, id };
  };

  it("goes back to the item's own words for a dismissal the host made and could not answer with, says so, and reads the item again", async () => {
    const { wording, refresh, showNotice, id } = await dismissed(applied);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(showNotice).toHaveBeenCalledExactlyOnceWith({ review: id, title: TITLE, detail: applied.error.message, tone: "info" });
    // The suggestion is no longer the one shown.
    expect(elementOf(wording(), (props) => props["children"] === "Try suggested wording")).toBeDefined();
  });

  it("leaves the suggested wording shown over a refusal, and reads nothing again", async () => {
    const { wording, refresh, showNotice, dismissAdaptation } = await dismissed(refused);
    await vi.waitFor(() => expect(dismissAdaptation).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 5));
    expect(refresh).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
    expect(elementOf(wording(), (props) => props["children"] === "Show original")).toBeDefined();
  });
});
