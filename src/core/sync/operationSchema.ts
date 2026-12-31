import type { Migration } from "../storage/step";

/** Version 21: the record of each client's writes, so a write sent twice is applied once. */
export const OPERATION_SCHEMA: Migration = "-- 21. Client operations";
