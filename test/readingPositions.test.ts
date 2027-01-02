import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/core/store";
import { DESKTOP, type ClientId } from "../src/core/sync/client";
import { clientName } from "../src/core/sync/clientName";
import { parseMove, type ReadingPlace, type ReadingPosition } from "../src/core/sync/place";
import type { ItemId, ReviewId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { disposeTemps, tempDir } from "./helpers";
import { act, agent, bad, good, restarted, rows, seeded, setup, ui, type Ctx } from "./httpHarness";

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

/** What a save answered, or the reason it was refused. `order` is the number the client gave the move, if it gave one. */
function saved(ctx: Ctx, id: ReviewId, client: ClientId, place: ReadingPlace, order?: number): ReadingPosition[] {
  const result = ctx.server.service.savePosition(id, client, place, order);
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

describe("the order a client gives its moves", () => {
  /** Where each client stands, newest first, as the desktop is told. */
  const standing = (ctx: Ctx, id: ReviewId) => {
    const result = ctx.server.service.positions(id, DESKTOP);
    if (!result.ok) throw new Error(result.error.message);
    return result.data.map((p) => [p.client, p.place]);
  };

  it("keeps a move that arrives after a newer one of the same client from moving its place back", async () => {
    const { ctx, id, told } = await reading();
    saved(ctx, id, PHONE, CONSTANTS, 1);
    expect(await told()).toBe(1);
    const newer = saved(ctx, id, PHONE, RENAME, 3);
    expect(await told()).toBe(1);

    // The move numbered 2 was made before the one numbered 3 and arrives after it. Nothing changes, nobody is told, and
    // the answer is the positions as they stand.
    expect(saved(ctx, id, PHONE, CONSTANTS, 2)).toEqual(newer);
    expect(await told()).toBe(0);
    expect(standing(ctx, id)).toEqual([["phone", RENAME]]);
    expect(rows(ctx, "SELECT client, client_order FROM reading_position")).toEqual([{ client: "phone", client_order: 3 }]);
  });

  it("changes nothing when the same move is sent again after another client has read", async () => {
    const { ctx, id, told } = await reading();
    saved(ctx, id, DESKTOP, CONSTANTS, 7);
    const after = saved(ctx, id, PHONE, RENAME, 1);
    await told();
    // Without its number this would be the desktop coming back to the place, and it would be the newest again.
    expect(saved(ctx, id, DESKTOP, CONSTANTS, 7).map((p) => [p.client, p.at])).toEqual(after.map((p) => [p.client, p.at]));
    expect(await told()).toBe(0);
    expect(standing(ctx, id)).toEqual([["phone", RENAME], ["desktop", CONSTANTS]]);
  });

  it("orders one client's moves only, and never compares two clients' numbers", async () => {
    const { ctx, id } = await reading();
    saved(ctx, id, PHONE, RENAME, 1_000_000);
    // The desktop's number is far lower than the phone's, and its write is still the newer one.
    saved(ctx, id, DESKTOP, CONSTANTS, 3);
    expect(standing(ctx, id)).toEqual([["desktop", CONSTANTS], ["phone", RENAME]]);
    saved(ctx, id, PHONE, CONSTANTS, 1_000_001);
    expect(standing(ctx, id)).toEqual([["phone", CONSTANTS], ["desktop", CONSTANTS]]);
    // Each is told the number the host holds for it, and not the other's.
    const [phone, desktop] = saved(ctx, id, PHONE, CONSTANTS, 1_000_001);
    expect([phone!.order, "order" in desktop!]).toEqual([1_000_001, false]);
    const mine = ctx.server.service.positions(id, DESKTOP);
    expect(mine.ok && mine.data.map((p) => [p.client, p.order])).toEqual([["phone", undefined], ["desktop", 3]]);
  });

  it("keeps the number of a move to the place the client is already newest at, though nothing else changes", async () => {
    const { ctx, id, told } = await reading();
    const [first] = saved(ctx, id, PHONE, RENAME, 4);
    await told();
    expect(saved(ctx, id, PHONE, RENAME, 9)).toEqual([{ ...first, order: 9 }]);
    expect(await told()).toBe(0);
    // A move from before that one is still late.
    saved(ctx, id, PHONE, CONSTANTS, 8);
    expect(await told()).toBe(0);
    expect(standing(ctx, id)).toEqual([["phone", RENAME]]);
  });

  it("takes a write with no number as before, and keeps the number it holds", async () => {
    const { ctx, id, told } = await reading();
    saved(ctx, id, DESKTOP, CONSTANTS, 5);
    await told();
    expect(saved(ctx, id, DESKTOP, RENAME)[0]).toMatchObject({ place: RENAME, order: 5 });
    expect(await told()).toBe(1);
    // The late move is still told from the newer ones by the number.
    saved(ctx, id, DESKTOP, CONSTANTS, 5);
    expect(standing(ctx, id)).toEqual([["desktop", RENAME]]);
    expect(saved(ctx, id, DESKTOP, CONSTANTS, 6)[0]).toMatchObject({ place: CONSTANTS, order: 6 });
  });

  it("lets a client that starts its numbers again find the host's number in the answer and go on from it", async () => {
    let { ctx, id } = await reading();
    saved(ctx, id, PHONE, RENAME, 1_767_225_600_000);
    // The host keeps the number over a restart.
    ctx = await restarted(ctx);
    await ctx.server.service.idle();

    // The app was installed again, or its clock was set back: it knows nothing of the number it sent before.
    const passed = saved(ctx, id, PHONE, CONSTANTS, 1);
    expect(passed.map((p) => [p.place, p.order])).toEqual([[RENAME, 1_767_225_600_000]]);
    expect(saved(ctx, id, PHONE, CONSTANTS, passed[0]!.order! + 1).map((p) => [p.place, p.order])).toEqual([[CONSTANTS, 1_767_225_600_001]]);
  });

  it("is sent by the desktop over HTTP beside the place, and answered to it", async () => {
    const { ctx, id, route, told } = await reading();
    const first = await good(ui<ReadingPosition[]>(ctx, "POST", route, { ...RENAME, order: 20 }));
    expect(first).toMatchObject([{ client: "desktop", mine: true, place: RENAME, order: 20 }]);
    expect(await told()).toBe(1);
    expect(await good(ui(ctx, "POST", route, { ...CONSTANTS, order: 19 }))).toEqual(first);
    expect(await good(ui(ctx, "POST", route, { ...CONSTANTS, order: 20 }))).toEqual(first);
    expect(await told()).toBe(0);
    expect(await good(ui(ctx, "GET", route))).toEqual(first);
    // An operation ID changes none of this: the number is what orders a position.
    const res = await fetch(`${ctx.url}${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.server.uiToken}`, "content-type": "application/json", "x-review-operation": "positions:operation-1" },
      body: JSON.stringify({ ...CONSTANTS, order: 18 }),
    });
    expect(await res.json()).toEqual({ ok: true, data: first });
    expect(rows(ctx, "SELECT count(*) AS n FROM client_operation")).toEqual([{ n: 0 }]);
    expect(saved(ctx, id, DESKTOP, CONSTANTS, 21)[0]).toMatchObject({ place: CONSTANTS, order: 21 });
  });

  it("is refused over HTTP when it is no whole number above zero, and nothing is written", async () => {
    const { ctx, route, told } = await reading();
    for (const order of [0, -1, 1.5, "3", null, 2 ** 53, [4]]) {
      expect(await bad(ui(ctx, "POST", route, { ...CONSTANTS, order })), JSON.stringify(order)).toEqual({
        status: 400, code: "usage", message: "order must be a whole number from 1 to 9007199254740991, which the client raises with every move.",
      });
    }
    expect(await good(ui(ctx, "GET", route))).toEqual([]);
    expect(await told()).toBe(0);
  });

  it("is required by a listener that asks for it, and optional otherwise", () => {
    expect(parseMove({ ...CONSTANTS, order: 4 }, true)).toEqual({ ok: true, data: { place: CONSTANTS, order: 4 } });
    expect(parseMove(CONSTANTS)).toEqual({ ok: true, data: { place: CONSTANTS, order: null } });
    expect(parseMove(CONSTANTS, true)).toEqual({ ok: false, error: { code: "usage", message: "This write needs order: a whole number that the client raises with every move it makes in the review." } });
    const file = { kind: "file", path: "src/app.ts", line: 3, item: null };
    expect(parseMove({ ...file, order: 9 }, true)).toEqual({ ok: true, data: { place: file, order: 9 } });
    expect(parseMove({ kind: "overview", order: 9 }, true)).toMatchObject({ ok: false, error: { code: "usage", message: expect.stringMatching(/^Send a place to read from/) } });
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
