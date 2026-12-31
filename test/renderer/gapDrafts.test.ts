import { expect, it, vi } from "vitest";
import type { Gap } from "../../src/core/review/treatments";
import type { ReviewView } from "../../src/core/types";
import { GapDrafts } from "../../src/renderer/inspection/gapDrafts";

const gap = (key: string, treated = false): Gap => ({
  key, expected: "e", blocks: [0], metadata: [], reason: "Changes 1 lack a complete explanation.", category: "unexplained", parts: [],
  ...(treated && { treatment: { at: "2026-06-01T09:00:00Z", path: "a.ts", reason: "Read it.", kind: "direct", blocks: [0], metadata: [] } }),
});
const review = (gaps: readonly (Gap | undefined)[], settledAt: string | null = null) =>
  ({ review: { settledAt }, files: gaps.map((gap) => ({ gap })) }) as unknown as ReviewView;

it("keeps what was chosen and written about each gap apart from the others", () => {
  const drafts = new GapDrafts();
  const heard = vi.fn();
  const stop = drafts.subscribe(heard);
  drafts.change("one", { reason: "Checked the callers." });
  drafts.change("one", { decision: "limited" });
  drafts.change("two", { busy: true });
  expect(drafts.of("one")).toEqual({ reason: "Checked the callers.", decision: "limited", error: "", busy: false });
  expect(drafts.of("two")).toEqual({ reason: "", error: "", busy: true });
  // Read on every draw, so it has to be the same object until it changes.
  expect(drafts.of("one")).toBe(drafts.of("one"));
  expect(drafts.of("three")).toBe(drafts.of("three"));
  expect(heard).toHaveBeenCalledTimes(3);
  stop();
  drafts.change("two", { busy: false });
  expect(heard).toHaveBeenCalledTimes(3);
});

it("has something to lose while a reason isn't saved and its gap is still open", () => {
  const drafts = new GapDrafts();
  const open = review([undefined, gap("one"), gap("two")]);
  drafts.change("one", { decision: "accepted", reason: "  \n" });
  expect(drafts.unsaved(open)).toBe(false);
  drafts.change("one", { reason: "Checked the callers." });
  expect(drafts.unsaved(open)).toBe(true);
  // The code changed under it, a decision was recorded elsewhere, or the review was settled: the form is gone.
  expect(drafts.unsaved(review([gap("two")]))).toBe(false);
  expect(drafts.unsaved(review([gap("one", true)]))).toBe(false);
  expect(drafts.unsaved(review([gap("one")], "2026-06-01T09:00:00Z"))).toBe(false);
  // Recorded, before the review that says so has arrived. Another word is one more to save.
  drafts.change("one", { recorded: "Checked the callers." });
  expect(drafts.unsaved(open)).toBe(false);
  drafts.change("one", { reason: "Checked the callers twice." });
  expect(drafts.unsaved(open)).toBe(true);
});
