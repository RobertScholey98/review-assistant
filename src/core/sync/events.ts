import { randomBytes } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { ReviewId } from "../types";

/** A change that is written down when it is announced, so a client that was away can be told of it later. */
export type RecordedEvent =
  | { readonly kind: "review"; readonly review: ReviewId }
  | { readonly kind: "marks"; readonly review: ReviewId }
  | { readonly kind: "position"; readonly review: ReviewId }
  | { readonly kind: "reviews" };

/** An event a client did not hear, with the ID it would have come with. */
export type MissedEvent = { readonly id: string; readonly event: RecordedEvent };

/** How many of the newest events are kept. A client further behind than that reads everything again. */
const KEPT = 1000;
/** The old rows go once in this many, so most writes delete nothing. */
const PRUNE_EVERY = 100;

const newEpoch = (): string => randomBytes(9).toString("base64url");

/**
 * The events a client can resume from. An event's ID is `<epoch>.<seq>`. The epoch names one run of the log and is
 * kept in memory only, so an ID from before a restart, or from another copy of the database, is never taken for one
 * of this run's. The epoch also changes during a run when the log can no longer say what was announced: an event could
 * not be written, or another connection has committed to the database. A client holding an ID of an older epoch is
 * told `reset`, and reads everything again.
 */
export class EventLog {
  readonly #db: DatabaseSync;
  readonly #log: (line: string) => void;
  readonly #insert: StatementSync;
  readonly #prune: StatementSync;
  readonly #between: StatementSync;
  readonly #sequence: StatementSync;
  readonly #dataVersion: StatementSync;
  #epoch = newEpoch();
  /** The seq of the last event written. AUTOINCREMENT never gives a seq again, also after the rows have gone. */
  #head: number;
  /** `PRAGMA data_version` as last read. It moves when another connection commits, and never for this one's own. */
  #version: number;

  constructor(db: DatabaseSync, log: (line: string) => void) {
    this.#db = db;
    this.#log = log;
    this.#insert = db.prepare("INSERT INTO host_event(kind, review_id, at) VALUES (?, ?, ?)");
    this.#prune = db.prepare("DELETE FROM host_event WHERE seq <= ?");
    this.#between = db.prepare("SELECT seq, kind, review_id FROM host_event WHERE seq > ? AND seq <= ? ORDER BY seq");
    this.#sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'host_event'");
    this.#dataVersion = db.prepare("PRAGMA data_version");
    this.#head = this.#storedHead();
    this.#version = this.#readVersion();
  }

  /** Where a client that has heard everything so far resumes from. */
  get cursor(): string {
    return `${this.#epoch}.${this.#head}`;
  }

  #storedHead(): number {
    return Number(this.#sequence.get()?.seq ?? 0);
  }

  #readVersion(): number {
    return Number(this.#dataVersion.get()?.data_version);
  }

  /**
   * Whether another connection has committed since the log last looked. If so the epoch is renewed, since that
   * connection announced nothing here, and the head is read again, since it may have written events of its own.
   */
  renewedForOthers(): boolean {
    const version = this.#readVersion();
    if (version === this.#version) return false;
    // Read before anything is taken over. If it fails, the next look finds the commit again and tells of it then.
    const head = this.#storedHead();
    this.#version = version;
    this.#epoch = newEpoch();
    this.#head = head;
    return true;
  }

  /**
   * Writes the events down in one transaction and answers their IDs in order. Answers null when it renewed the epoch
   * instead, because the events could not be written or another connection had committed. It never throws: the changes
   * the events tell of are already committed.
   */
  record(events: readonly RecordedEvent[], at: string): string[] | null {
    let began = false;
    try {
      this.#db.exec("BEGIN IMMEDIATE");
      began = true;
      // No other connection can commit from here to the commit, so the version read now holds for these rows.
      if (this.renewedForOthers()) {
        this.#db.exec("COMMIT");
        return null;
      }
      let head = this.#head;
      const ids = events.map((event) => {
        head = Number(this.#insert.run(event.kind, event.kind === "reviews" ? null : event.review, at).lastInsertRowid);
        return `${this.#epoch}.${head}`;
      });
      if (Math.floor(head / PRUNE_EVERY) > Math.floor(this.#head / PRUNE_EVERY)) this.#prune.run(head - KEPT);
      this.#db.exec("COMMIT");
      this.#head = head;
      return ids;
    } catch (e) {
      try {
        // SQLite has already rolled back after some failures, a full disk among them.
        if (began && this.#db.isTransaction) this.#db.exec("ROLLBACK");
      } catch {
        // The database is closed, or the rollback failed as the write did. Either way no row of these is kept.
      }
      this.#epoch = newEpoch();
      this.#log(`Couldn't record ${events.length === 1 ? "an event" : `${events.length} events`} for clients to resume from, so each client reads everything again: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  /**
   * The events written after `lastId`, in order. `"reset"` when the ID is not one this epoch gave, or when some of
   * the events after it are no longer kept.
   */
  missed(lastId: string): readonly MissedEvent[] | "reset" {
    const dot = lastId.lastIndexOf(".");
    const text = lastId.slice(dot + 1);
    const seq = Number(text);
    if (dot === -1 || lastId.slice(0, dot) !== this.#epoch || !Number.isSafeInteger(seq) || seq < 0 || String(seq) !== text || seq > this.#head) return "reset";
    const rows = this.#between.all(seq, this.#head);
    if (rows.length !== this.#head - seq) return "reset";
    return rows.map((row) => {
      const kind = String(row.kind) as RecordedEvent["kind"];
      return { id: `${this.#epoch}.${Number(row.seq)}`, event: kind === "reviews" ? { kind } : { kind, review: String(row.review_id) as ReviewId } };
    });
  }
}
