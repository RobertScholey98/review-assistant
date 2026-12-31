import type { Migration } from "../storage/step";

/** Version 20: the record of events a client can resume from, and where each client was reading. */
export const EVENT_SCHEMA: Migration = "-- 20. Event cursors and reading positions";
