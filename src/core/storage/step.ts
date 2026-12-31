import type { DatabaseSync } from "node:sqlite";

/** One step of the database's upgrade: SQL to run, or a function for a change SQL alone can't make. */
export type Migration = string | ((db: DatabaseSync) => void);
