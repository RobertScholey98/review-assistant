import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Reviews } from "../src/core/reviews";
import { eventStreams, type StreamKind } from "../src/server/eventStream";
import { until } from "./helpers";

/** One event as it came: its ID line if it had one, its name, and its data. */
export type Heard = { readonly id: string | null; readonly event: string; readonly data: unknown };

export type OpenStream = {
  /** Everything the stream has sent so far, as text. */
  heard(): string;
  /** The first frame, which says the stream is open. */
  greeting(): string;
  /** The events of every whole frame so far, in order. Comments and a frame with nothing but an ID are not events. */
  events(): Heard[];
  /** The ID a client would send when it reconnects: the last one in a whole frame. */
  lastId(): string | null;
  /** Waits until `count` events have come, and answers them all. */
  next(count: number): Promise<Heard[]>;
  ended(): boolean;
  close(): Promise<void>;
};

const closers: (() => unknown)[] = [];

/** Ends every stream and stream server a test opened. A test file that uses either calls it after each test. */
export async function closeStreams(): Promise<void> {
  for (const close of closers.splice(0).reverse()) await close();
}

const frames = (text: string): string[] => text.split("\n\n").slice(0, -1);
const field = (frame: string, name: string): string | null => frame.split("\n").find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2) ?? null;

/** Opens an event stream as a client does, with the ID it last heard if it has one, and waits for the greeting. */
export async function openStream(url: string, token: string, lastId?: string): Promise<OpenStream> {
  const abort = new AbortController();
  const res = await fetch(`${url}/v1/ui/events`, {
    headers: { authorization: `Bearer ${token}`, ...(lastId !== undefined && { "last-event-id": lastId }) },
    signal: abort.signal,
  });
  if (!res.ok) throw new Error(`the stream answered ${res.status}`);
  const reader = res.body!.getReader();
  let heard = "";
  let over = false;
  const reading = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) return;
      heard += decoder.decode(value, { stream: true });
    }
  })().finally(() => (over = true));
  const events = (): Heard[] =>
    frames(heard).flatMap((frame) => {
      const event = field(frame, "event");
      return event === null ? [] : [{ id: field(frame, "id"), event, data: JSON.parse(field(frame, "data") ?? "null") as unknown }];
    });
  const stream: OpenStream = {
    heard: () => heard,
    greeting: () => frames(heard)[0] ?? "",
    events,
    lastId: () => frames(heard).map((frame) => field(frame, "id")).findLast((id) => id !== null) ?? null,
    async next(count) {
      await until(() => events().length >= count || over, `${count} events on the stream`);
      return events();
    },
    ended: () => over,
    async close() {
      abort.abort();
      await reading;
    },
  };
  closers.push(() => stream.close());
  await until(() => frames(heard).length > 0 || over, "the stream to open");
  return stream;
}

/**
 * A listener with nothing but event streams on it, as a second listener would use them: no token is asked for, and
 * `hears` says which kinds its streams are sent. `streams` is the module's own answer, for sending and ending.
 */
export async function streamServer(service: Pick<Reviews, "subscribe" | "resume">, hears: (kind: StreamKind) => boolean = () => true) {
  let gone = 0;
  const streams = eventStreams(service, () => (gone += 1));
  const ends: (() => void)[] = [];
  const server = createServer((req, res) => void ends.push(streams.open(req, res, hears)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => {
    streams.close();
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    port: (server.address() as AddressInfo).port,
    streams,
    /** How to end each stream that was opened, in the order they opened. */
    ends,
    /** How many streams have gone. */
    gone: () => gone,
  };
}
