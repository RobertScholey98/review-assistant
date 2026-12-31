import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ReviewContext, type ReviewsEvent } from "../src/core/review/context";
import { EventLog } from "../src/core/sync/events";
import { ok, type ReviewId } from "../src/core/types";
import { disposeTemps, tempDir } from "./helpers";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});
afterAll(disposeTemps);

const review = (n: number) => `r_${n}` as ReviewId;
/** Long enough for the microtask that tells of what was emitted. */
const told = () => Promise.resolve();
const epochOf = (id: string) => id.slice(0, id.lastIndexOf("."));
const seqOf = (id: string) => Number(id.slice(id.lastIndexOf(".") + 1));

/** A context on a database file, with everything its listener heard and everything it logged. */
function context(path = join(tempDir("event-log-"), "review.db")) {
  const logged: string[] = [];
  const ctx = new ReviewContext({ dbPath: path, log: (line) => logged.push(line) });
  closers.push(() => {
    ctx.close();
    // A test may have closed the store already, which a second close would complain of.
    try {
      ctx.store.close();
    } catch {}
  });
  const heard: [ReviewsEvent, string | null][] = [];
  ctx.subscribe((event, id) => heard.push([event, id]));
  return { ctx, path, logged, heard, log: ctx.store.events };
}

/** A second connection to the same file, as another process has one. */
function another(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  closers.push(() => db.close());
  return db;
}

describe("the event log", () => {
  it("gives each recorded event the next ID and answers exactly what came after any of them", async () => {
    const { ctx, heard, log } = context();
    const start = log.cursor;
    expect(start).toMatch(/^[\w-]{12}\.0$/);
    const epoch = epochOf(start);

    ctx.changed(review(1));
    ctx.emit({ kind: "marks", review: review(1) });
    ctx.emit({ kind: "position", review: review(2) });
    await told();
    expect(heard).toEqual([
      [{ kind: "review", review: review(1) }, `${epoch}.1`],
      [{ kind: "reviews" }, `${epoch}.2`],
      [{ kind: "marks", review: review(1) }, `${epoch}.3`],
      [{ kind: "position", review: review(2) }, `${epoch}.4`],
    ]);
    expect(log.cursor).toBe(`${epoch}.4`);

    ctx.changed(review(2));
    await told();
    expect(heard.slice(4).map(([, id]) => id)).toEqual([`${epoch}.5`, `${epoch}.6`]);

    const all = heard.map(([event, id]) => ({ id, event }));
    expect(log.missed(start)).toEqual(all);
    expect(log.missed(`${epoch}.4`)).toEqual(all.slice(4));
    expect(log.missed(log.cursor)).toEqual([]);
  });

  it("neither records nor numbers the news of an unasked worktree", async () => {
    const { ctx, heard, log } = context();
    const start = log.cursor;
    ctx.emit({ kind: "worktree", thread: "ask" });
    ctx.emit({ kind: "reviews" });
    await told();
    expect(heard).toEqual([[{ kind: "worktree", thread: "ask" }, null], [{ kind: "reviews" }, `${epochOf(start)}.1`]]);
    expect(log.missed(start)).toEqual([{ id: `${epochOf(start)}.1`, event: { kind: "reviews" } }]);
  });

  it("tells of a review's marks apart from the review, and repeats no read for them", async () => {
    const { ctx, heard } = context();
    let reads = 0;
    const read = ctx.consistent(review(1), async () => ok(++reads));
    ctx.emit({ kind: "marks", review: review(1) });
    ctx.emit({ kind: "position", review: review(1) });
    ctx.emit({ kind: "marks", review: review(1) });
    expect(await read).toEqual(ok(1));
    expect(heard.map(([event]) => event.kind)).toEqual(["marks", "position"]);

    ctx.emit({ kind: "marks", review: review(1) });
    ctx.emit({ kind: "review", review: review(1) });
    await told();
    expect(heard.slice(2).map(([event]) => event.kind)).toEqual(["marks", "review"]);
  });

  it("keeps the newest thousand events, and resets a client that needs one it no longer has", async () => {
    const { ctx, path, log } = context();
    const epoch = epochOf(log.cursor);
    for (let n = 1; n <= 1250; n += 1) ctx.emit({ kind: "review", review: review(n) });
    await told();
    const kept = () => another(path).prepare("SELECT count(*) AS n, min(seq) AS oldest FROM host_event").get();
    expect(kept()).toEqual({ n: 1000, oldest: 251 });

    // An ID right before the oldest kept event is owed every one that is kept.
    const fromOldest = log.missed(`${epoch}.250`);
    expect(fromOldest).toHaveLength(1000);
    expect(fromOldest[0]).toMatchObject({ id: `${epoch}.251` });
    expect(log.missed(`${epoch}.251`)).toHaveLength(999);
    expect(log.missed(`${epoch}.249`)).toBe("reset");
    expect(log.missed(`${epoch}.0`)).toBe("reset");

    // The old rows go in batches, so a few more than a thousand are kept in between and none is lost early.
    for (let n = 1; n <= 49; n += 1) {
      ctx.emit({ kind: "reviews" });
      await told();
    }
    expect(kept()).toEqual({ n: 1049, oldest: 251 });
    expect(log.missed(`${epoch}.250`)).toHaveLength(1049);
    ctx.emit({ kind: "reviews" });
    await told();
    expect(kept()).toEqual({ n: 1000, oldest: 301 });
    expect(log.missed(`${epoch}.250`)).toBe("reset");
    expect(log.missed(`${epoch}.300`)).toHaveLength(1000);
  });

  it("resets for an ID it never gave", async () => {
    const { ctx, log } = context();
    ctx.changed(review(1));
    await told();
    const epoch = epochOf(log.cursor);
    expect(log.missed(`${epoch}.1`)).toHaveLength(1);
    for (const id of [
      "", ".", "1", epoch, `${epoch}.`, `.1`, `AAAAAAAAAAAA.1`, `${epoch}.3`, `${epoch}.99999999999999999999999`, `${epoch}.9007199254740993`,
      `${epoch}.-1`, `${epoch}.1.5`, `${epoch}.1e0`, `${epoch}.01`, `${epoch}. 1`, `${epoch}.1 `, `${epoch}.0x1`, `${epoch}.NaN`, `${epoch}.Infinity`,
    ]) expect(log.missed(id), JSON.stringify(id)).toBe("reset");
  });

  it("starts a new epoch on a database it has opened before, and never gives a number again", async () => {
    const first = context();
    first.ctx.changed(review(1));
    await told();
    const old = first.log.cursor;
    first.ctx.close();
    first.ctx.store.close();
    // The numbering outlives the rows.
    another(first.path).exec("DELETE FROM host_event");

    const second = context(first.path);
    expect(epochOf(second.log.cursor)).not.toBe(epochOf(old));
    expect(seqOf(second.log.cursor)).toBe(2);
    expect(second.log.missed(old)).toBe("reset");
    second.ctx.emit({ kind: "reviews" });
    await told();
    expect(second.heard).toEqual([[{ kind: "reviews" }, `${epochOf(second.log.cursor)}.3`]]);
  });

  it("tells the other listeners of an event that one of them failed on", async () => {
    const { ctx, heard, logged, log } = context();
    ctx.subscribe(() => { throw new Error("no filter for that"); });
    const last: (string | null)[] = [];
    ctx.subscribe((_event, id) => last.push(id));
    ctx.changed(review(1));
    await told();
    expect(heard).toHaveLength(2);
    expect(last).toEqual([heard[0]![1], log.cursor]);
    expect(logged).toEqual(Array(2).fill("Couldn't tell a listener of an event: no filter for that"));
  });

  it("tells nobody and records nothing once the context has closed, though the change was emitted before", async () => {
    const { ctx, path, heard, logged } = context();
    ctx.changed(review(1));
    // The service closes its context and its store in one tick.
    ctx.close();
    ctx.store.close();
    await told();
    expect(heard).toEqual([]);
    expect(logged).toEqual([]);
    expect(another(path).prepare("SELECT count(*) AS n FROM host_event").get()).toEqual({ n: 0 });
  });
});

describe("an event the log could not record", () => {
  it("is told as one reset in a new epoch when the database is busy, and the next events are recorded again", async () => {
    const { ctx, path, heard, logged, log } = context();
    ctx.changed(review(1));
    await told();
    const before = log.cursor;
    heard.length = 0;

    const other = another(path);
    other.exec("BEGIN IMMEDIATE");
    ctx.changed(review(2));
    ctx.emit({ kind: "worktree", thread: "ask" });
    await told();
    other.exec("ROLLBACK");

    expect(epochOf(log.cursor)).not.toBe(epochOf(before));
    expect(seqOf(log.cursor)).toBe(2);
    expect(heard).toEqual([[{ kind: "reset" }, log.cursor], [{ kind: "worktree", thread: "ask" }, null]]);
    expect(logged).toEqual([expect.stringMatching(/^Couldn't record 2 events .*: database is locked$/)]);
    expect(log.missed(before)).toBe("reset");
    expect(log.missed(log.cursor)).toEqual([]);

    const renewed = log.cursor;
    ctx.changed(review(3));
    await told();
    expect(heard.slice(2)).toEqual([[{ kind: "review", review: review(3) }, `${epochOf(renewed)}.3`], [{ kind: "reviews" }, `${epochOf(renewed)}.4`]]);
    expect(log.missed(renewed)).toHaveLength(2);
    expect(logged).toHaveLength(1);
  });

  it("keeps no row of a batch that failed part of the way through", async () => {
    const { ctx, path, heard, logged, log } = context();
    const other = another(path);
    other.exec("CREATE TRIGGER full BEFORE INSERT ON host_event WHEN NEW.kind = 'reviews' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
    // The trigger came from another connection, which is a reason of its own to start again. That is over before the failure.
    ctx.resume(null);
    const before = log.cursor;
    heard.length = 0;

    ctx.changed(review(4));
    await told();
    expect(heard).toEqual([[{ kind: "reset" }, log.cursor]]);
    expect(epochOf(log.cursor)).not.toBe(epochOf(before));
    expect(logged).toEqual([expect.stringMatching(/database or disk is full$/)]);
    expect(log.missed(before)).toBe("reset");
    // The connection's next write is committed by itself, which it would not be inside a transaction left open.
    ctx.store.setPref("after-the-failure", 1);
    expect(other.prepare("SELECT (SELECT count(*) FROM host_event) AS events, (SELECT count(*) FROM ui_pref WHERE key = 'after-the-failure') AS prefs").get()).toEqual({ events: 0, prefs: 1 });
  });
});

describe("a commit by another connection", () => {
  it("renews the epoch at the next event, which is told as a reset, and logs nothing", async () => {
    const { ctx, path, heard, logged, log } = context();
    ctx.changed(review(1));
    await told();
    const before = log.cursor;
    heard.length = 0;

    another(path).exec("INSERT INTO ui_pref(key, value_json) VALUES ('from-elsewhere', '1')");
    ctx.changed(review(2));
    await told();
    expect(heard).toEqual([[{ kind: "reset" }, log.cursor]]);
    expect(epochOf(log.cursor)).not.toBe(epochOf(before));
    expect(log.missed(before)).toBe("reset");
    expect(logged).toEqual([]);
  });

  it("is seen when a client resumes, and every listener is told", async () => {
    const { ctx, path, heard, log } = context();
    ctx.changed(review(1));
    await told();
    const held = log.cursor;
    heard.length = 0;

    // The context's own writes are no reason to start again.
    ctx.store.setPref("from-here", 1);
    expect(ctx.resume(held)).toEqual({ cursor: held, missed: [] });
    expect(heard).toEqual([]);

    another(path).exec("INSERT INTO ui_pref(key, value_json) VALUES ('from-elsewhere', '1')");
    const resumed = ctx.resume(held);
    expect(resumed).toEqual({ cursor: log.cursor, missed: "reset" });
    expect(epochOf(resumed.cursor)).not.toBe(epochOf(held));
    expect(heard).toEqual([[{ kind: "reset" }, resumed.cursor]]);
    // A client that has heard nothing is owed nothing, and is given the place to resume from.
    expect(ctx.resume(null)).toEqual({ cursor: resumed.cursor, missed: [] });
    expect(heard).toHaveLength(1);
  });

  it("is found again when the log couldn't be read as it was first seen, so nobody is given a new ID without a reset", async () => {
    const { ctx, path } = context();
    ctx.changed(review(1));
    await told();
    const db = another(path);
    let broken = false;
    // The one read that can fail between seeing the commit and starting the new epoch.
    const log = new EventLog(Object.create(db, {
      prepare: { value: (sql: string) => {
        const statement = db.prepare(sql);
        return !sql.includes("sqlite_sequence") ? statement : { get: () => {
          if (broken) throw new Error("disk I/O error");
          return statement.get();
        } };
      } },
    }) as DatabaseSync, () => {});
    const held = log.cursor;

    ctx.store.setPref("from-elsewhere", 1);
    broken = true;
    expect(() => log.renewedForOthers()).toThrow("disk I/O error");
    expect(log.cursor).toBe(held);
    broken = false;
    expect(log.renewedForOthers()).toBe(true);
    expect(log.missed(held)).toBe("reset");
  });

  it("may have written events of its own, whose numbers are never given again", async () => {
    const host = context();
    const lab = context(host.path);
    host.ctx.changed(review(1));
    await told();
    expect(seqOf(host.log.cursor)).toBe(2);

    lab.ctx.emit({ kind: "reviews" });
    await told();
    // The lab saw the host's commit first, so its own event went untold. Its next one is recorded after the host's.
    expect(lab.heard).toEqual([[{ kind: "reset" }, lab.log.cursor]]);
    lab.ctx.emit({ kind: "reviews" });
    await told();
    expect(lab.heard[1]).toEqual([{ kind: "reviews" }, `${epochOf(lab.log.cursor)}.3`]);

    const held = host.log.cursor;
    host.heard.length = 0;
    host.ctx.changed(review(2));
    await told();
    expect(host.heard).toEqual([[{ kind: "reset" }, host.log.cursor]]);
    expect(seqOf(host.log.cursor)).toBe(3);
    expect(host.log.missed(held)).toBe("reset");
    host.ctx.emit({ kind: "reviews" });
    await told();
    expect(host.heard[1]).toEqual([{ kind: "reviews" }, `${epochOf(host.log.cursor)}.4`]);
  });
});
