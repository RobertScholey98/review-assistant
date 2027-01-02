import type { AppUpdateState } from "../core/appUpdate";
import { uiEvents } from "../core/http/ui";
import type { Result, ReviewId, UnaskedThread } from "../core/types";

export type EventListeners = {
  /** Each connection. `resumed` says that the stream carries on from the last event heard. Otherwise everything is to be read again. */
  onOpen: (resumed: boolean) => void;
  /** Events were missed that the stream can't send again, so everything is to be read again. */
  onReset: () => void;
  /** `only` is "marks" when nothing but the user's read marks and notes changed. */
  onReview: (id: ReviewId, only: "marks" | null) => void;
  onPosition: (id: ReviewId) => void;
  onReviews: () => void;
  onUpdate: (state: AppUpdateState) => void;
  onWorktree: (thread: UnaskedThread) => void;
  /** Phone access may have changed. The event says nothing more, and is never sent again to a stream that missed it. */
  onDevices: () => void;
};

const RECONNECT_MS = 1000;
/** How long after a failed read the page reads everything again, and the most that grows to while such reads go on failing. */
const CATCH_UP_MS = 2000;
const CATCH_UP_MAX_MS = 60_000;

/** Ends early when the signal aborts, so that no timer outlives it. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) return done();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
  });
}

function hear(frame: string, on: EventListeners): void {
  const data = /^data: (.*)$/m.exec(frame)?.[1];
  if (data === undefined) return;
  const kind = /^event: (.*)$/m.exec(frame)?.[1];
  if (kind === "review") {
    const { review, only } = JSON.parse(data) as { review: ReviewId; only?: string };
    // An `only` this client doesn't know could be about anything in the review.
    on.onReview(review, only === "marks" ? "marks" : null);
  } else if (kind === "position") on.onPosition((JSON.parse(data) as { review: ReviewId }).review);
  else if (kind === "reviews") on.onReviews();
  else if (kind === "reset") on.onReset();
  else if (kind === "update") on.onUpdate(JSON.parse(data) as AppUpdateState);
  else if (kind === "worktree") on.onWorktree((JSON.parse(data) as { thread: UnaskedThread }).thread);
  else if (kind === "devices") on.onDevices();
}

/**
 * Reads the server's event stream, and carries on from the last event heard when the stream drops. The id of that event
 * says the page is up to date only while every read an event asked for was answered, so those reads are `watched`.
 */
export function eventReader(headers: () => Record<string, string>) {
  /** The id of the last frame handed on. It is offered at the next connection. */
  let lastId: string | null = null;
  /** A watched read failed, and nothing has read everything again since. */
  let behind = false;
  /** When a watched read last failed, or the reader last had everything read again because one had. */
  let troubleAt = 0;
  let delay = CATCH_UP_MS;
  /** While a stream is open, has everything read again after `delay`. */
  let catchUp: (() => void) | null = null;

  /**
   * A read that an event makes the page do. When it fails for the server's own reasons, or has no answer, the page may
   * have missed what the event was about. A read the server refuses for what was asked is no such sign.
   */
  function watched<Args extends unknown[], T>(read: (...args: Args) => Promise<Result<T>>) {
    return async (...args: Args): Promise<Result<T>> => {
      const result = await read(...args);
      if (!result.ok && (result.error.code === "unavailable" || result.error.code === "internal")) {
        const now = Date.now();
        // The shortest wait again after a quiet minute. A read that fails every time never has one: it fails again as
        // soon as everything is read.
        if (now - troubleAt > CATCH_UP_MAX_MS) delay = CATCH_UP_MS;
        troubleAt = now;
        behind = true;
        catchUp?.();
      }
      return result;
    };
  }

  /** One connection, until the stream ends or fails. */
  async function connection(listeners: EventListeners, signal: AbortSignal): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        behind = false;
        troubleAt = Date.now();
        delay = Math.min(delay * 2, CATCH_UP_MAX_MS);
        listeners.onReset();
      }, delay);
    };
    try {
      const offered = lastId;
      // EventSource can't send the bearer header, so the stream is read with fetch.
      const res = await fetch(uiEvents.template, {
        method: uiEvents.method,
        headers: { ...headers(), ...(offered !== null && { "last-event-id": offered }) },
        signal,
      });
      reader = res.body?.getReader();
      if (!res.ok || reader === undefined) throw new Error(`events answered ${res.status}`);
      const resumed = offered !== null && !behind;
      behind = false;
      delay = CATCH_UP_MS;
      catchUp = soon;
      listeners.onOpen(resumed);
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          hear(frame, listeners);
          // Only now, so that a frame cut off or not yet handed on is sent again. A frame can carry an id alone.
          const id = /^id: (.*)$/m.exec(frame)?.[1];
          if (id !== undefined) lastId = id;
        }
      }
    } finally {
      // A listener that threw leaves the stream open, and the server would go on writing to it.
      void reader?.cancel().catch(() => {});
      clearTimeout(timer);
      if (catchUp === soon) catchUp = null;
    }
  }

  /**
   * Reconnect after a dropped stream. Each attempt reads the token, so the stream comes back by itself once a server
   * that started again has handed over its own.
   */
  async function events(listeners: EventListeners, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await connection(listeners, signal).catch(() => {});
      await pause(RECONNECT_MS, signal);
    }
  }

  return { events, watched };
}
