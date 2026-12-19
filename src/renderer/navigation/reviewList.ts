import type { ReviewListing } from "../../core/types";
import { plainLabel } from "./copy";

type Searchable = Pick<ReviewListing, "title" | "projectName" | "tip" | "base" | "settledAt" | "activeAt">;

export function matchingReviews<T extends Searchable>(reviews: readonly T[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return reviews.filter(review => {
    if (!terms.length) return true;
    const text = [plainLabel(review.title), review.projectName, review.tip, review.base].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }).sort((a, b) =>
    Number(a.settledAt !== null) - Number(b.settledAt !== null) ||
    (b.settledAt ?? b.activeAt).localeCompare(a.settledAt ?? a.activeAt));
}
