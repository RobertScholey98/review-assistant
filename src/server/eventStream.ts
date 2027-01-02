import type { IncomingMessage, ServerResponse } from "node:http";
import type { Reviews, ReviewsEvent } from "../core/reviews";
import { reason } from "../core/types";
import { whenGone } from "./whenGone";

/** The events as they are named on the wire. A change to a review's marks alone goes out as a `review` event. */
export type StreamKind = "review" | "reviews" | "position" | "worktree" | "settings" | "update" | "devices";

const HEARTBEAT_MS = 15_000;
/** What may wait to be read before a stream is taken to have stopped reading. */
const MAX_WAITING_BYTES = 1024 * 1024;

/** The ID comes first, so an event reads the same from `event:` on whether or not it has one. */
const frame = (kind: StreamKind | "reset", data: unknown, id: string | null): string =>
  `${id === null ? "" : `id: ${id}\n`}event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;

function onWire(event: Exclude<ReviewsEvent, { readonly kind: "reset" }>): readonly [StreamKind, object] {
  switch (event.kind) {
    case "review":
    case "position":
      return [event.kind, { review: event.review }];
    case "marks":
      // A client that doesn't know `only` reads the whole review again, which is right, if more than it needs.
      return ["review", { review: event.review, only: "marks" }];
    case "worktree":
      return ["worktree", { thread: event.thread }];
    case "reviews":
      return ["reviews", {}];
  }
}

/**
 * The open event streams of one listener, and what goes down them. Each recorded event carries an ID, and a client
 * that comes back with the last one it heard in `Last-Event-ID` is sent what it missed, or `reset` when the service
 * can no longer say what that was. `reset` means: read everything again.
 *
 * A stream that offers no ID gets one in its greeting, which a client keeps although nothing is dispatched for it. A
 * stream that offers one gets a new ID only in a frame that accounts for the old one: the missed events, or `reset`.
 * A greeting that carried it would leave a client whose connection dropped before the `reset` looking up to date.
 *
 * The caller authenticates the request, then calls `open` with what that caller may hear. `reset` goes to every
 * stream whatever its filter says. A second listener, such as one for paired devices, makes its own instance:
 * it authenticates its own way and passes its own filter, and keeps what `open` returns to end a stream at once
 * when the device behind it is no longer trusted. `onGone` is called each time a stream goes.
 */
export function eventStreams(service: Pick<Reviews, "subscribe" | "resume">, onGone: () => void) {
  /** How to end each open stream. */
  const streams = new Set<() => void>();
  const hearing = new Set<(kind: StreamKind, data: unknown) => void>();

  return {
    get size(): number {
      return streams.size;
    },

    /** Starts the stream as the answer to `req`, and answers how to end it. */
    open(req: IncomingMessage, res: ServerResponse, hears: (kind: StreamKind) => boolean): () => void {
      const offered = req.headers["last-event-id"];
      const lastId = offered === undefined ? null : String(offered);
      const write = (text: string): void => {
        // The caller can end the stream from inside its own filter, and what the filter then lets through has nowhere to go.
        if (res.destroyed || res.writableEnded) return;
        res.write(text);
        // Its client resumes from the last whole frame it read.
        if (res.writableLength > MAX_WAITING_BYTES) res.destroy();
      };
      /** The frame for an event, or nothing when this stream's caller may not hear it. */
      const heard = (kind: StreamKind, data: unknown, id: string | null): string => (hears(kind) ? frame(kind, data, id) : "");
      /** A frame that can't be made cuts the stream, whose client then asks for it again. Had the stream gone on, the next ID would have passed over it. */
      const orCut = (say: () => void): void => {
        try {
          say();
        } catch (e) {
          res.destroy();
          console.error(`Cut an event stream that couldn't be written: ${reason(e)}`);
        }
      };
      const hear = (kind: StreamKind, data: unknown): void => orCut(() => {
        if (hears(kind)) write(frame(kind, data, null));
      });

      // From reading what was missed to subscribing nothing else runs, so no event falls between the two.
      const { cursor, missed } = service.resume(lastId);
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
      if (lastId === null) write(`: connected\nid: ${cursor}\n\n`);
      else if (missed === "reset") write(`: connected\n\n${frame("reset", {}, cursor)}`);
      else orCut(() => write(`: connected\n\n${missed.map(({ id, event }) => heard(...onWire(event), id)).join("")}`));
      const unsubscribe = service.subscribe((event, id) => orCut(() => {
        const text = event.kind === "reset" ? frame("reset", {}, id) : heard(...onWire(event), id);
        if (text !== "") write(text);
      }));
      hearing.add(hear);
      const heartbeat = setInterval(() => write(": heartbeat\n\n"), HEARTBEAT_MS);

      const end = (): void => {
        if (!streams.delete(end)) return;
        clearInterval(heartbeat);
        unsubscribe();
        hearing.delete(hear);
        if (!res.destroyed) res.end();
        onGone();
      };
      streams.add(end);
      // The request's own close can come as soon as its headers are read, long before the stream ends.
      whenGone(res, end);
      return end;
    },

    /** Sends every stream that may hear it an event that is not recorded, and so has no ID. */
    send(kind: StreamKind, data: unknown): void {
      for (const hear of hearing) hear(kind, data);
    },

    /** Ends every stream. */
    close(): void {
      for (const end of [...streams]) end();
    },
  };
}
