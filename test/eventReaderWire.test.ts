import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import type { Resumed, ReviewsListener } from "../src/core/review/context";
import type { RecordedEvent } from "../src/core/sync/events";
import type { ReviewId } from "../src/core/types";
import { eventReader } from "../src/renderer/eventReader";
import { eventStreams } from "../src/server/eventStream";
import { until } from "./helpers";

const id = "r_example1" as ReviewId;

/** A service with nothing but a log: each event gets the next number of this run, and `restart` begins another run. */
function service() {
  let run = "one";
  let events: RecordedEvent[] = [];
  const listeners = new Set<ReviewsListener>();
  return {
    subscribe(listener: ReviewsListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    resume(lastId: string | null): Resumed {
      const cursor = `${run}.${events.length}`;
      if (lastId === null) return { cursor, missed: [] };
      const [from, seq] = lastId.split(".");
      const heard = Number(seq);
      if (from !== run || !(heard <= events.length)) return { cursor, missed: "reset" };
      return { cursor, missed: events.slice(heard).map((event, n) => ({ id: `${run}.${heard + n + 1}`, event })) };
    },
    emit(event: RecordedEvent) {
      events.push(event);
      for (const listener of listeners) listener(event, `${run}.${events.length}`);
    },
    restart() {
      run = "two";
      events = [];
    },
  };
}

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

// The page's reader and the server's streams are written apart. This is the one place where they meet.
it("lets the page carry on from where the server's stream stopped, and tells it to read everything when the server started again", async () => {
  const log = service();
  const streams = eventStreams(log, () => {});
  const server = createServer((req, res) => void streams.open(req, res, () => true));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => {
    streams.close();
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = fetch;
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => send(origin + path, init));
  const heard = { onOpen: vi.fn(), onReset: vi.fn(), onReview: vi.fn(), onPosition: vi.fn(), onReviews: vi.fn(), onUpdate: vi.fn(), onWorktree: vi.fn(), onDevices: vi.fn() };
  const page = new AbortController();
  const reading = eventReader(() => ({})).events(heard, page.signal);
  closers.push(() => {
    page.abort();
    return reading;
  });

  await until(() => heard.onOpen.mock.calls.length === 1, "the stream to open");
  log.emit({ kind: "review", review: id });
  log.emit({ kind: "marks", review: id });
  streams.send("update", { kind: "idle" });
  await until(() => heard.onUpdate.mock.calls.length === 1, "the events to come");
  expect(heard.onReview.mock.calls).toEqual([[id, null], [id, "marks"]]);

  // The stream ends, and two events pass before the page is back.
  streams.close();
  log.emit({ kind: "position", review: id });
  log.emit({ kind: "reviews" });
  await until(() => heard.onReviews.mock.calls.length === 1, "the missed events to come");
  expect(heard.onOpen.mock.calls).toEqual([[false], [true]]);
  expect(heard.onPosition.mock.calls).toEqual([[id]]);
  expect(heard.onReview).toHaveBeenCalledTimes(2);
  expect(heard.onReset).not.toHaveBeenCalled();

  // The server starts again, and its log with it.
  streams.close();
  log.restart();
  await until(() => heard.onReset.mock.calls.length === 1, "the reset to come");
  streams.close();
  await until(() => heard.onOpen.mock.calls.length === 4, "the stream to come back");
  await new Promise((turn) => setTimeout(turn, 100));
  // It carries on in the new run, so nothing is read again a second time.
  expect(heard.onOpen.mock.calls.at(-1)).toEqual([true]);
  expect(heard.onReset).toHaveBeenCalledTimes(1);
  expect(heard.onReview).toHaveBeenCalledTimes(2);
});
