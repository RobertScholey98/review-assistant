/**
 * A parser for the server-sent events format, as the HTML standard describes it (section 9.2.6, "Interpreting an
 * event stream"). It has no imports, so the same file runs in the app and under Node.
 */

export type SseEvent = {
  /** The event's type. A block with no `event` field is a "message". */
  readonly event: string;
  /** The `data` lines, joined with a line feed. */
  readonly data: string;
  /** The last event ID once this event has been read. An event with no `id` field keeps the one before it. */
  readonly lastEventId: string;
};

export type SseParser = {
  /** Take the next bytes of the stream, split anywhere, and return the events they complete. */
  push(chunk: Uint8Array): SseEvent[];
  /** The value to send as `Last-Event-ID` when reconnecting. */
  readonly lastEventId: string;
  /** The reconnection time the server asked for with a `retry` field, in milliseconds. */
  readonly retry: number | null;
};

const LF = 0x0a;
const CR = 0x0d;

/**
 * `lastEventId` is the ID the previous connection ended with. The standard keeps it for the life of the event source,
 * and each connection here has its own parser.
 */
export function createSseParser(lastEventId = ""): SseParser {
  // Lines are cut out of the bytes before anything is decoded. The bytes of CR and LF never occur inside a longer
  // UTF-8 character, so a whole line is always whole characters. That way a chunk that ends inside a character needs
  // no decoder that remembers state between calls: `TextDecoder.decode(bytes, { stream: true })` is the one part of
  // the decoder this code could not confirm under Hermes without running it.
  // `ignoreBOM` keeps the decoder from dropping a byte order mark at the start of every line. The standard drops one
  // at the start of the stream only.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let pending: Uint8Array = new Uint8Array(0);
  let afterCr = false;
  let firstLine = true;

  let id = lastEventId;
  let current = lastEventId;
  let retry: number | null = null;
  let type = "";
  let data: string[] = [];

  function field(name: string, value: string): void {
    if (name === "event") type = value;
    else if (name === "data") data.push(value);
    else if (name === "id") {
      if (!value.includes("\u0000")) id = value;
    } else if (name === "retry") {
      if (/^[0-9]+$/.test(value)) retry = Number(value);
    }
  }

  function line(bytes: Uint8Array, out: SseEvent[]): void {
    let text = decoder.decode(bytes);
    if (firstLine) {
      firstLine = false;
      if (text.startsWith("\uFEFF")) text = text.slice(1);
    }
    if (text === "") {
      // A blank line ends the block. The ID counts even when the block has no data and so makes no event.
      current = id;
      if (data.length > 0) out.push({ event: type || "message", data: data.join("\n"), lastEventId: current });
      type = "";
      data = [];
      return;
    }
    const colon = text.indexOf(":");
    if (colon === 0) return;
    if (colon === -1) return field(text, "");
    const value = text.slice(colon + 1);
    field(text.slice(0, colon), value.startsWith(" ") ? value.slice(1) : value);
  }

  // Copies are taken because the caller may reuse the chunk's memory once `push` returns.
  function take(chunk: Uint8Array, from: number, to: number): Uint8Array {
    if (pending.length === 0) return chunk.slice(from, to);
    const joined = new Uint8Array(pending.length + (to - from));
    joined.set(pending);
    joined.set(chunk.subarray(from, to), pending.length);
    return joined;
  }

  return {
    push(chunk) {
      const out: SseEvent[] = [];
      let start = 0;
      for (let index = 0; index < chunk.length; index += 1) {
        const byte = chunk[index];
        if (afterCr) {
          afterCr = false;
          // CR LF is one line ending, even when the two bytes come in different chunks.
          if (byte === LF) {
            start = index + 1;
            continue;
          }
        }
        if (byte === LF || byte === CR) {
          const bytes = take(chunk, start, index);
          pending = new Uint8Array(0);
          start = index + 1;
          afterCr = byte === CR;
          line(bytes, out);
        }
      }
      if (start < chunk.length) pending = take(chunk, start, chunk.length);
      return out;
    },
    get lastEventId() {
      return current;
    },
    get retry() {
      return retry;
    },
  };
}
