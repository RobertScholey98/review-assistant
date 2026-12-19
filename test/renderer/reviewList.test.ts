import { expect, it } from "vitest";
import type { ReviewListing } from "../../src/core/types";
import { matchingReviews } from "../../src/renderer/navigation/reviewList";

const reviews = [
  { title: "Old report", projectName: "Ledger", tip: "feature", activeAt: "2026-11-14", settledAt: "2026-11-15" },
  { title: "Retire `xls` export", projectName: "Ledger", tip: "reports", base: "main", activeAt: "2026-11-10", settledAt: null },
  { title: "Add settings", projectName: "Fleet", tip: "feature", activeAt: "2026-11-12", settledAt: null },
  { title: "First report", projectName: "Ledger", tip: "reports", activeAt: "2026-11-09", settledAt: "2026-11-16" },
] as ReviewListing[];

it("orders open reviews by activity and archived reviews by archive time without reordering the source", () => {
  const original = [...reviews];
  expect(matchingReviews(reviews, " ")).toEqual([reviews[2], reviews[1], reviews[3], reviews[0]]);
  expect(reviews).toEqual(original);
});

it("matches words across the rendered title, project and both branches", () => {
  expect(matchingReviews(reviews, " MAIN  ledger  xLs  reports ")).toEqual([reviews[1]]);
  expect(matchingReviews(reviews, "ledger missing")).toEqual([]);
});

it("includes archived matches but keeps a matching open review first for Enter", () => {
  expect(matchingReviews(reviews, "feature")).toEqual([reviews[2], reviews[0]]);
  expect(matchingReviews(reviews, "ledger feature")).toEqual([reviews[0]]);
});
