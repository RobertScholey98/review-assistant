import type { ReviewListing } from "./types";

/** Home can retire or replace these summaries. No v1 review content enters v2. */
export type V1Review = Pick<ReviewListing, "id" | "title" | "projectName" | "base" | "tip" | "activeAt" | "settledAt"> & {
  readonly path: string;
};
export type V1Archive = { readonly reviews: readonly V1Review[]; readonly problem?: string };

export type HomeReviews = {
  readonly reviews: readonly ReviewListing[];
  readonly legacy?: V1Archive;
};
