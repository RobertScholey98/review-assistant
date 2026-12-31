import type { Migration } from "../storage/step";

/** Version 22: what the user had read when they decided, and the commits pinned for a review. */
export const RECORD_SCHEMA: Migration = "-- 22. Decision records and commit pins";
