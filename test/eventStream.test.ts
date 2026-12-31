import { connect } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewContext } from "../src/core/review/context";
import type { ClientId } from "../src/core/sync/client";
import type { ReadingPosition } from "../src/core/sync/place";
import type { ItemId, ReviewId } from "../src/core/types";
import { dbFile } from "../src/server/appData";
import { closeStreams, openStream, streamServer, type Heard } from "./eventStreamHarness";
import { tempDir, until } from "./helpers";
import { act, good, restarted, seeded, setup, ui, type Ctx } from "./httpHarness";

const closers: (() => void)[] = [];
afterEach(async () => {
  await closeStreams();
  for (const close of closers.splice(0).reverse()) close();
});

const ITEM = "app-constants" as ItemId;
const ID = /^[\w-]{12}\.\d+$/;
const seqOf = (id: string | null) => Number(id!.slice(id!.lastIndexOf(".") + 1));
const epochOf = (id: string | null) => id!.slice(0, id!.lastIndexOf("."));

const listen = (ctx: Ctx, lastId?: string) => openStream(ctx.url, ctx.server.uiToken, lastId);
const mark = (ctx: Ctx, id: ReviewId, body: object) => good(ui(ctx, "POST", `/v1/ui/reviews/${id}/workspace`, body));
/** Where a client that has heard everything would resume from. */
const cursorOf = (ctx: Ctx) => ctx.server.service.resume(null).cursor;
/** Waits until the stream has been sent everything the service has recorded. */
const caughtUp = (ctx: Ctx, stream: { lastId(): string | null }) => until(() => stream.lastId() === cursorOf(ctx), "the stream to catch up");

/** A review with nothing still running in it, so the only events are the ones a test causes. */
async function quiet(): Promise<{ ctx: Ctx; id: ReviewId }> {
  const ctx = await setup();
  const id = await seeded(ctx);
  await ctx.server.service.idle();
  return { ctx, id };
}

describe("the desktop's event stream", () => {
  it("greets a client that offers no ID with one, and sends two clients the mark one of them made", async () => {
    const { ctx, id } = await quiet();
    const [one, two] = [await listen(ctx), await listen(ctx)];
    const start = cursorOf(ctx);
    expect(one.heard()).toBe(`: connected\nid: ${start}\n\n`);
    expect(two.heard()).toBe(one.heard());

    await mark(ctx, id, { kind: "read", item: ITEM, value: true });
    const heard = await one.next(1);
    expect(heard).toEqual([{ id: `${epochOf(start)}.${seqOf(start) + 1}`, event: "review", data: { review: id, only: "marks" } }]);
    expect(await two.next(1)).toEqual(heard);
    expect(one.heard()).toBe(`: connected\nid: ${start}\n\nid: ${heard[0]!.id}\nevent: review\ndata: {"review":"${id}","only":"marks"}\n\n`);
  });

  it("announces a position another client wrote, which the desktop then reads", async () => {
    const { ctx, id } = await quiet();
    const stream = await listen(ctx);
    const place = { kind: "item", item: ITEM } as const;
    expect(ctx.server.service.savePosition(id, "phone" as ClientId, place).ok).toBe(true);

    const [heard] = await stream.next(1);
    expect(heard).toEqual({ id: expect.stringMatching(ID), event: "position", data: { review: id } });
    expect(stream.heard().endsWith(`\n\nid: ${heard!.id}\nevent: position\ndata: {"review":"${id}"}\n\n`)).toBe(true);
    expect(await good(ui<ReadingPosition[]>(ctx, "GET", `/v1/ui/reviews/${id}/positions`))).toEqual([
      { client: "phone", name: "another device", mine: false, place, at: expect.any(String) },
    ]);
  });

  it("sends a client that comes back exactly what it missed, in order, and then what happens next", async () => {
    const { ctx, id } = await quiet();
    const [watcher, first] = [await listen(ctx), await listen(ctx)];
    await mark(ctx, id, { kind: "read", item: ITEM, value: true });
    await first.next(1);
    const held = first.lastId()!;
    await first.close();

    await mark(ctx, id, { kind: "note", item: ITEM, value: "look at this again" });
    ctx.server.service.savePosition(id, "phone" as ClientId, { kind: "file", path: "src/app.ts", line: 2, item: null });
    await act(ctx, id, { kind: "approve", item: ITEM });
    await ctx.server.service.idle();
    await caughtUp(ctx, watcher);
    const missed = watcher.events().slice(1);
    expect(missed.slice(0, 2)).toEqual([
      { id: expect.stringMatching(ID), event: "review", data: { review: id, only: "marks" } },
      { id: expect.stringMatching(ID), event: "position", data: { review: id } },
    ]);
    expect(missed.slice(2)).toEqual(expect.arrayContaining([
      { id: expect.stringMatching(ID), event: "review", data: { review: id } },
      { id: expect.stringMatching(ID), event: "reviews", data: {} },
    ]));
    expect(missed.map((event) => seqOf(event.id))).toEqual(missed.map((_, at) => seqOf(held) + 1 + at));

    const back = await listen(ctx, held);
    // Its new ID comes only with the events that account for the old one.
    expect(back.greeting()).toBe(": connected");
    expect(await back.next(missed.length)).toEqual(missed);

    await mark(ctx, id, { kind: "read", item: ITEM, value: false });
    await caughtUp(ctx, back);
    expect(back.events()).toEqual(watcher.events().slice(1));
    expect(back.events()).toHaveLength(missed.length + 1);
  });

  it("replays nothing to a client that missed nothing, also when its ID came with the greeting", async () => {
    const { ctx, id } = await quiet();
    const first = await listen(ctx);
    const greeted = first.lastId()!;
    await first.close();

    const second = await listen(ctx, greeted);
    await mark(ctx, id, { kind: "read", item: ITEM, value: true });
    expect(await second.next(1)).toEqual([{ id: `${epochOf(greeted)}.${seqOf(greeted) + 1}`, event: "review", data: { review: id, only: "marks" } }]);
    expect(second.heard().startsWith(": connected\n\nid: ")).toBe(true);
    await second.close();

    // The greeting's ID is as good as an event's: what happened after it is owed.
    const third = await listen(ctx, greeted);
    expect(await third.next(1)).toEqual(second.events());
  });

  it("tells a client from before a restart to read everything again, with an ID that is good from then on", async () => {
    let { ctx, id } = await quiet();
    const before = await listen(ctx);
    await mark(ctx, id, { kind: "read", item: ITEM, value: true });
    await before.next(1);
    const held = before.lastId()!;
    await before.close();

    ctx = await restarted(ctx);
    const after = await listen(ctx, held);
    const [reset] = await after.next(1);
    expect(reset).toEqual({ id: cursorOf(ctx), event: "reset", data: {} });
    expect(epochOf(reset!.id)).not.toBe(epochOf(held));
    // The greeting carries no ID, so a client cut off before the reset still holds the old one and is reset again.
    expect(after.heard()).toBe(`: connected\n\nid: ${reset!.id}\nevent: reset\ndata: {}\n\n`);
    await after.close();

    const again = await listen(ctx, reset!.id!);
    await mark(ctx, id, { kind: "read", item: ITEM, value: false });
    expect(await again.next(1)).toEqual([{ id: `${epochOf(reset!.id)}.${seqOf(reset!.id) + 1}`, event: "review", data: { review: id, only: "marks" } }]);
  });

  it("resets a client that offers an ID nobody gave", async () => {
    const { ctx } = await quiet();
    for (const offered of ["", "nonsense", `${epochOf(cursorOf(ctx))}.${seqOf(cursorOf(ctx)) + 1}`]) {
      const stream = await listen(ctx, offered);
      expect(await stream.next(1), JSON.stringify(offered)).toEqual([{ id: cursorOf(ctx), event: "reset", data: {} }]);
    }
  });

  it("resets every open stream when another connection has written to the database", async () => {
    const { ctx, id } = await quiet();
    const stream = await listen(ctx);
    const held = stream.lastId()!;
    const other = new DatabaseSync(dbFile(ctx.home));
    closers.push(() => other.close());
    other.exec("INSERT INTO ui_pref(key, value_json) VALUES ('from-elsewhere', '1')");

    await mark(ctx, id, { kind: "read", item: ITEM, value: true });
    const [reset] = await stream.next(1);
    expect(reset).toEqual({ id: cursorOf(ctx), event: "reset", data: {} });
    expect(epochOf(reset!.id)).not.toBe(epochOf(held));

    // A stream that opens after such a write is what notices it, and the ones already open are told.
    other.exec("UPDATE ui_pref SET value_json = '2' WHERE key = 'from-elsewhere'");
    const late = await listen(ctx, reset!.id!);
    expect(await late.next(1)).toEqual([{ id: cursorOf(ctx), event: "reset", data: {} }]);
    expect(await stream.next(2)).toEqual([reset, { id: cursorOf(ctx), event: "reset", data: {} }]);
  });

  it("still sends the settings, which have no ID", async () => {
    const { ctx } = await quiet();
    const stream = await listen(ctx);
    const greeting = stream.heard();
    await good(ui(ctx, "POST", "/v1/ui/prefs", { settings: { theme: "dark" } }));
    const [heard] = await stream.next(1);
    expect(heard).toMatchObject({ id: null, event: "settings", data: { theme: "dark" } });
    expect(stream.heard()).toBe(`${greeting}event: settings\ndata: ${JSON.stringify(heard!.data)}\n\n`);
    expect(stream.lastId()).toBe(cursorOf(ctx));
  });

  it("replays the events about a review that has since been deleted", async () => {
    const { ctx, id } = await quiet();
    const stream = await listen(ctx);
    const held = stream.lastId()!;
    await stream.close();

    await act(ctx, id, { kind: "settle", settled: true });
    await ctx.server.service.idle();
    await good(ui(ctx, "DELETE", `/v1/ui/reviews/${id}`));
    await ctx.server.service.idle();

    const back = await listen(ctx, held);
    await caughtUp(ctx, back);
    const events = back.events();
    expect(events.map((event) => event.event)).not.toContain("reset");
    expect(events).toContainEqual({ id: expect.stringMatching(ID), event: "review", data: { review: id } });
    expect(events.at(-1)).toEqual({ id: cursorOf(ctx), event: "reviews", data: {} });
  });
});

/** A context on a database of its own, behind a listener that has only event streams. */
async function streamsOver(hears?: Parameters<typeof streamServer>[1], path = join(tempDir("event-stream-"), "review.db")) {
  const ctx = new ReviewContext({ dbPath: path, log: () => {} });
  closers.push(() => {
    ctx.close();
    ctx.store.close();
  });
  const server = await streamServer(ctx, hears);
  return { ctx, path, ...server, listen: (lastId?: string) => openStream(server.url, "", lastId) };
}

const review = (n: number) => `r_${n}` as ReviewId;
const told = () => Promise.resolve();

describe("event streams", () => {
  it("reset a client whose events are no longer kept, once, with an ID that is good from then on", async () => {
    const { ctx, listen } = await streamsOver();
    const first = await listen();
    const held = first.lastId()!;
    await first.close();
    for (let n = 1; n <= 1250; n += 1) ctx.emit({ kind: "review", review: review(n) });
    await told();

    const back = await listen(held);
    ctx.emit({ kind: "reviews" });
    const events = await back.next(2);
    expect(events).toEqual([
      { id: `${epochOf(held)}.1250`, event: "reset", data: {} },
      { id: `${epochOf(held)}.1251`, event: "reviews", data: {} },
    ]);
    await back.close();
    expect(await (await listen(events[0]!.id!)).next(1)).toEqual([events[1]]);
  });

  it("reset a client that holds the ID of a run that ended without telling of its last change", async () => {
    const first = await streamsOver();
    const stream = await first.listen();
    first.ctx.changed(review(1));
    await stream.next(2);
    const held = stream.lastId()!;
    // Committed and never announced, as when the process ends between the two.
    first.ctx.store.setPref("unannounced", 1);

    // The next run opens the same file. The log's last number is the one the client holds, and that proves nothing.
    const second = await streamsOver(undefined, first.path);
    const back = await second.listen(held);
    const [reset] = await back.next(1);
    expect(reset).toEqual({ id: second.ctx.store.events.cursor, event: "reset", data: {} });
    expect(seqOf(reset!.id)).toBe(seqOf(held));
    expect(epochOf(reset!.id)).not.toBe(epochOf(held));
  });

  it("hide what a listener's filter leaves out, but never a reset, and resume a filtered client from where it was", async () => {
    const { ctx, path, streams, listen } = await streamsOver((kind) => kind === "position" || kind === "update");
    const stream = await listen();
    const epoch = epochOf(stream.lastId());

    ctx.changed(review(1));
    ctx.emit({ kind: "marks", review: review(1) });
    ctx.emit({ kind: "worktree", thread: "ask" });
    ctx.emit({ kind: "position", review: review(1) });
    await told();
    streams.send("settings", { theme: "dark" });
    streams.send("update", { kind: "idle" });
    const first: Heard[] = [{ id: `${epoch}.4`, event: "position", data: { review: review(1) } }, { id: null, event: "update", data: { kind: "idle" } }];
    expect(await stream.next(2)).toEqual(first);
    await stream.close();

    // Hidden events go by while it is away, and its ID falls behind the log. They still count as kept.
    for (let n = 1; n <= 900; n += 1) ctx.emit({ kind: "review", review: review(n) });
    await told();
    ctx.emit({ kind: "position", review: review(2) });
    ctx.emit({ kind: "reviews" });
    await told();
    const back = await listen(`${epoch}.4`);
    const position: Heard = { id: `${epoch}.905`, event: "position", data: { review: review(2) } };
    expect(await back.next(1)).toEqual([position]);

    // Its filter does not hide the reset that another connection's write brings on.
    const other = new DatabaseSync(path);
    closers.push(() => other.close());
    other.exec("INSERT INTO ui_pref(key, value_json) VALUES ('from-elsewhere', '1')");
    ctx.emit({ kind: "reviews" });
    await told();
    expect(await back.next(2)).toEqual([position, { id: ctx.store.events.cursor, event: "reset", data: {} }]);
    expect(back.heard()).not.toContain("event: reviews");
  });

  it("cut a stream whose filter fails, which then misses nothing, and go on telling the others", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    closers.push(() => said.mockRestore());
    let failing = 0;
    let opened = 0;
    const { ctx, streams, listen } = await streamsOver(() => {
      if (failing > 0 && opened > 0) {
        failing -= 1;
        throw new Error("The device has gone.");
      }
      return true;
    });
    const [first, second] = [await listen(), await listen()];
    const held = first.lastId()!;
    [failing, opened] = [1, 1];
    ctx.changed(review(1));
    await told();
    ctx.emit({ kind: "position", review: review(1) });
    await told();
    const events = ["review", "reviews", "position"];
    expect((await second.next(3)).map((heard) => heard.event)).toEqual(events);
    await until(() => first.ended() && streams.size === 1, "the failing stream to be cut");
    expect([first.events(), first.lastId()]).toEqual([[], held]);

    // It fails once more while it is sent what it missed, and then while it is sent what isn't recorded.
    failing = 1;
    await expect(listen(held)).rejects.toThrow();
    const back = await listen(held);
    expect((await back.next(3)).map((heard) => heard.event)).toEqual(events);
    failing = 1;
    streams.send("update", { kind: "idle" });
    await until(() => streams.size === 1, "one stream to be cut");
    expect(said).toHaveBeenCalledTimes(3);
  });

  it("cut a stream whose filter throws a value with no words, and tell the others all the same", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    closers.push(() => said.mockRestore());
    let failing = false;
    const { ctx, streams, listen } = await streamsOver(() => {
      if (!failing) return true;
      failing = false;
      throw Object.create(null);
    });
    const [first, second] = [await listen(), await listen()];
    failing = true;
    ctx.emit({ kind: "position", review: review(1) });
    await until(() => first.ended() && streams.size === 1, "the failing stream to be cut");
    ctx.emit({ kind: "reviews" });
    expect((await second.next(2)).map((heard) => heard.event)).toEqual(["position", "reviews"]);
    expect(said.mock.calls).toEqual([["Cut an event stream that couldn't be written: unknown error"]]);
  });

  it("write nothing to a stream that its own filter ended, whatever the filter then answers", async () => {
    let end = (): void => {};
    const { ctx, streams, ends, listen } = await streamsOver(() => {
      end();
      return true;
    });
    const [first, second] = [await listen(), await listen()];
    end = ends[0]!;
    // Node says that something was written after the end in an error event, which nobody hears and which ends the process.
    const uncaught = vi.fn();
    process.on("uncaughtException", uncaught);
    closers.push(() => process.off("uncaughtException", uncaught));
    ctx.emit({ kind: "position", review: review(1) });
    await until(() => first.ended() && streams.size === 1, "the stream to end");
    streams.send("update", { kind: "idle" });
    expect((await second.next(2)).map((heard) => heard.event)).toEqual(["position", "update"]);
    expect([first.events(), uncaught.mock.calls]).toEqual([[], []]);
  });

  it("end one stream at once when asked, and leave the others open", async () => {
    const server = await streamsOver();
    const [doomed, kept] = [await server.listen(), await server.listen()];
    expect(server.streams.size).toBe(2);

    server.ends[0]!();
    await until(() => doomed.ended(), "the stream to end");
    expect([server.streams.size, server.gone()]).toEqual([1, 1]);
    server.ctx.emit({ kind: "reviews" });
    await told();
    server.streams.send("update", { kind: "idle" });
    expect((await kept.next(2)).map((event) => event.event)).toEqual(["reviews", "update"]);
    expect(doomed.events()).toEqual([]);
    expect(kept.ended()).toBe(false);

    await kept.close();
    await until(() => server.streams.size === 0, "the other stream to be counted out");
    expect(server.gone()).toBe(2);
  });

  it("drop a client that has stopped reading, and not one that reads", async () => {
    const server = await streamsOver();
    const reading = await server.listen();
    // A client that asks for the stream and then reads nothing more of it.
    const stuck = connect(server.port, "127.0.0.1");
    closers.push(() => stuck.destroy());
    let closed = false;
    stuck.on("error", () => {}).on("close", () => (closed = true));
    stuck.write(`GET /v1/ui/events HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n\r\n`);
    await until(() => server.streams.size === 2, "both streams to open");
    stuck.pause();

    const filler = "x".repeat(256 * 1024);
    let sent = 0;
    while (server.streams.size === 2 && sent < 400) {
      server.streams.send("update", filler);
      sent += 1;
      // The client that reads has all of it before the next is sent, so only the other one falls behind.
      await until(() => reading.heard().length >= sent * filler.length, "the reading client to keep up");
    }
    expect(server.streams.size).toBe(1);
    expect(server.gone()).toBe(1);
    // Its connection is closed under it. Nothing of it is left to hold what it never read.
    stuck.resume();
    await until(() => closed, "the stuck client's connection to close");

    const events = await reading.next(sent);
    expect(events).toHaveLength(sent);
    expect(reading.ended()).toBe(false);
  }, 60_000);
});
