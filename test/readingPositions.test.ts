import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/core/store";
import { DESKTOP, type ClientId } from "../src/core/sync/client";
import { clientName } from "../src/core/sync/clientName";
import type { ReadingPlace, ReadingPosition } from "../src/core/sync/place";
import type { ItemId, ReviewId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { disposeTemps, tempDir } from "./helpers";
import { act, agent, bad, good, rows, seeded, setup, ui, type Ctx } from "./httpHarness";

afterEach(() => void vi.useRealTimers());
afterAll(disposeTemps);

const PHONE = "phone" as ClientId;
const CONSTANTS: ReadingPlace = { kind: "item", item: "app-constants" as ItemId };
const RENAME: ReadingPlace = { kind: "item", item: "rename-helper" as ItemId };
const MAC = clientName(DESKTOP, process.platform);

/** A seeded review, and how many times the service has told of a position since `told` was last asked. */
async function reading(): Promise<{ ctx: Ctx; id: ReviewId; route: string; told: () => Promise<number> }> {
  const ctx = await setup();
  const id = await seeded(ctx);
  await ctx.server.service.idle();
  const heard: string[] = [];
  ctx.server.service.subscribe((event) => heard.push(event.kind));
  const told = async (): Promise<number> => {
    await new Promise((done) => setTimeout(done, 0));
    return heard.splice(0).filter((kind) => kind === "position").length;
  };
  return { ctx, id, route: `/v1/ui/reviews/${id}/positions`, told };
}

/** What a save answered, or the reason it was refused. */
function saved(ctx: Ctx, id: ReviewId, client: ClientId, place: ReadingPlace): ReadingPosition[] {
  const result = ctx.server.service.savePosition(id, client, place);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

describe("what a client is called", () => {
  it("names the desktop after its platform, and any other client as another device", () => {
    expect(["darwin", "win32", "linux", "freebsd"].map((platform) => clientName(DESKTOP, platform))).toEqual(["Mac", "PC", "computer", "computer"]);
    expect(clientName(PHONE, "darwin")).toBe("another device");
  });
});

describe("reading positions", () => {
  it("are written by the desktop over HTTP and answered with every client's", async () => {
    const { ctx, id, route, told } = await reading();
    expect(await good(ui(ctx, "GET", route))).toEqual([]);

    const file: ReadingPlace = { kind: "file", path: "src/app.ts", line: 3, item: null };
    const first = await good(ui<ReadingPosition[]>(ctx, "POST", route, file));
    expect(first).toEqual([{ client: "desktop", name: MAC, mine: true, place: file, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) }]);
    expect(await told()).toBe(1);

    const phone = saved(ctx, id, PHONE, RENAME);
    expect(phone.map((p) => [p.client, p.mine, p.name])).toEqual([["phone", true, "another device"], ["desktop", false, MAC]]);
    // The desktop reads the same two, newest first, and the one that is its own is marked so.
    expect(await good(ui(ctx, "GET", route))).toEqual([
      { client: "phone", name: "another device", mine: false, place: RENAME, at: phone[0]!.at },
      { ...first[0], mine: true },
    ]);
  });

  it("refuse a body that is no place, or that names its own client, and write nothing", async () => {
    const { ctx, route, told } = await reading();
    for (const body of [
      { ...CONSTANTS, client: "phone" },
      { kind: "overview" },
      { kind: "item", item: "Not An Item" },
      { kind: "file", path: "src/app.ts", line: 0, item: null },
      { kind: "file", path: "", line: null, item: null },
      { kind: "file", path: "src/app.ts", line: 1 },
      [CONSTANTS],
      "app-constants",
    ]) {
      expect(await bad(ui(ctx, "POST", route, body)), JSON.stringify(body)).toEqual({
        status: 400, code: "usage", message: "Send a place to read from: an item, or a file with its line and the item it was opened from.",
      });
    }
    expect(await good(ui(ctx, "GET", route))).toEqual([]);
    expect(await told()).toBe(0);
  });

  it("refuse a review that isn't there and an item that isn't in the review", async () => {
    const { ctx, route, told } = await reading();
    const nowhere = "/v1/ui/reviews/r_nowhere00/positions";
    expect(await bad(ui(ctx, "GET", nowhere))).toMatchObject({ status: 404, code: "not_found" });
    expect(await bad(ui(ctx, "POST", nowhere, CONSTANTS))).toMatchObject({ status: 404, code: "not_found" });

    const gone = { status: 404, code: "not_found", message: "This item is no longer in the review." };
    expect(await bad(ui(ctx, "POST", route, { kind: "item", item: "never-written" }))).toEqual(gone);
    expect(await bad(ui(ctx, "POST", route, { kind: "file", path: "src/app.ts", line: null, item: "never-written" }))).toEqual(gone);
    expect(await good(ui(ctx, "GET", route))).toEqual([]);
    expect(await told()).toBe(0);
  });

  it("give every write of a review a later time than the last, whatever the clock says", async () => {
    const { ctx, id } = await reading();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    expect(saved(ctx, id, DESKTOP, CONSTANTS).map((p) => p.at)).toEqual(["2026-03-01T10:00:00.000Z"]);

    // The clock is set back an hour. The phone's write is still the newest.
    vi.setSystemTime(new Date("2026-03-01T09:00:00.000Z"));
    expect(saved(ctx, id, PHONE, RENAME).map((p) => [p.client, p.at])).toEqual([["phone", "2026-03-01T10:00:00.001Z"], ["desktop", "2026-03-01T10:00:00.000Z"]]);
    expect(saved(ctx, id, DESKTOP, RENAME).map((p) => [p.client, p.at])).toEqual([["desktop", "2026-03-01T10:00:00.002Z"], ["phone", "2026-03-01T10:00:00.001Z"]]);

    // Two writes in the same millisecond don't share a time either, and a clock that has moved on is used as it is.
    vi.setSystemTime(new Date("2026-03-01T10:00:00.002Z"));
    expect(saved(ctx, id, PHONE, CONSTANTS)[0]).toMatchObject({ client: "phone", at: "2026-03-01T10:00:00.003Z" });
    vi.setSystemTime(new Date("2026-03-01T11:00:00.000Z"));
    expect(saved(ctx, id, DESKTOP, CONSTANTS)[0]).toMatchObject({ client: "desktop", at: "2026-03-01T11:00:00.000Z" });
  });

  it("change nothing and tell nobody when a client saves the place it is already newest at", async () => {
    const { ctx, id, told } = await reading();
    const [first] = saved(ctx, id, DESKTOP, CONSTANTS);
    expect(await told()).toBe(1);
    expect(saved(ctx, id, DESKTOP, { ...CONSTANTS })).toEqual([first]);
    expect(await told()).toBe(0);

    // Once the phone has read somewhere, the desktop coming back to the same place is news again.
    saved(ctx, id, PHONE, RENAME);
    expect(await told()).toBe(1);
    const again = saved(ctx, id, DESKTOP, CONSTANTS);
    expect(again.map((p) => p.client)).toEqual(["desktop", "phone"]);
    expect(again[0]!.at > again[1]!.at && again[0]!.at > first!.at).toBe(true);
    expect(await told()).toBe(1);

    // A line is part of the place.
    const file: ReadingPlace = { kind: "file", path: "src/app.ts", line: 3, item: CONSTANTS.item };
    saved(ctx, id, DESKTOP, file);
    saved(ctx, id, DESKTOP, { ...file });
    expect(await told()).toBe(1);
    saved(ctx, id, DESKTOP, { ...file, line: 4 });
    expect(await told()).toBe(1);
  });

  it("answer no place for a position whose item has gone, which still counts as the newest", async () => {
    const { ctx, id, route, told } = await reading();
    const [desktop] = saved(ctx, id, DESKTOP, CONSTANTS);
    saved(ctx, id, PHONE, { kind: "file", path: "src/new-name.ts", line: 2, item: RENAME.item });
    const before = await good(ui<ReadingPosition[]>(ctx, "GET", route));
    await good(agent(ctx, "POST", `/v1/agent/reviews/${id}/remove`, { thread: null, items: [RENAME.item] }));
    await told();

    expect(await good(ui(ctx, "GET", route))).toEqual([{ ...before[0], place: null }, before[1]]);
    // The desktop is where it was, but the phone has read since, so this is a write.
    const after = saved(ctx, id, DESKTOP, CONSTANTS);
    expect(after.map((p) => [p.client, p.place])).toEqual([["desktop", CONSTANTS], ["phone", null]]);
    expect(after[0]!.at > before[0]!.at && before[0]!.at > desktop!.at).toBe(true);
    expect(await told()).toBe(1);
  });

  it("answer no place for a row that no longer reads as one", async () => {
    const { ctx, id, route } = await reading();
    const [desktop] = saved(ctx, id, DESKTOP, CONSTANTS);
    const [phone] = saved(ctx, id, PHONE, RENAME);
    const db = new DatabaseSync(dbFile(ctx.home));
    try {
      db.prepare("UPDATE reading_position SET place_json = ? WHERE client = 'desktop'").run('{"kind":"overview"}');
      db.prepare("UPDATE reading_position SET place_json = ? WHERE client = 'phone'").run("{not json");
    } finally {
      db.close();
    }
    expect(await good(ui(ctx, "GET", route))).toEqual([{ ...phone, mine: false, place: null }, { ...desktop, mine: true, place: null }]);
    // Such a row is never taken for the place a client saves again.
    expect(saved(ctx, id, PHONE, RENAME)[0]).toMatchObject({ client: "phone", place: RENAME });
  });

  it("go with their review when it is deleted, and the events about it stay", async () => {
    const { ctx, id } = await reading();
    const other = await seeded(ctx);
    saved(ctx, id, DESKTOP, CONSTANTS);
    saved(ctx, id, PHONE, RENAME);
    saved(ctx, other, PHONE, RENAME);
    await act(ctx, id, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    const events = () => rows(ctx, `SELECT kind FROM host_event WHERE review_id = '${id}' ORDER BY seq`).map((row) => row.kind);
    const before = events();
    expect(before).toEqual(expect.arrayContaining(["position", "review"]));

    await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`));
    expect(rows(ctx, "SELECT review_id, client FROM reading_position")).toEqual([{ review_id: other, client: "phone" }]);
    expect(events()).toEqual(before);
  });
});

describe("the tables for events and reading positions", () => {
  const tables = (path: string): unknown[] => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('host_event', 'reading_position') ORDER BY name").all().map((row) => row.name);
    } finally {
      db.close();
    }
  };

  it("are in a new database, and come to one from the version before them", () => {
    const path = join(tempDir("event-tables-"), "review.db");
    new Store(path).close();
    expect(tables(path)).toEqual(["host_event", "reading_position"]);

    const old = new DatabaseSync(path);
    old.exec("DROP TABLE host_event; DROP TABLE reading_position; PRAGMA user_version = 19;");
    old.close();
    expect(tables(path)).toEqual([]);

    const store = new Store(path);
    try {
      expect(tables(path)).toEqual(["host_event", "reading_position"]);
      // The upgrade kept a copy of the database as it was, and the log starts from nothing.
      expect(existsSync(join(path, "..", "review.v19.db"))).toBe(true);
      expect(store.events.cursor).toMatch(/\.0$/);
      expect(store.events.record([{ kind: "reviews" }], new Date().toISOString())).toEqual([expect.stringMatching(/\.1$/)]);
    } finally {
      store.close();
    }
  });
});
