/**
 * Reads the test server's event stream, reconnects with `Last-Event-ID`, and checks that nothing was missed.
 * It takes `fetch` as an argument and imports nothing from React Native, so scripts/check-spike-events.mjs runs the
 * same code under Node.
 *
 * Every time here is `Date.now()`. A clock that only counts while the process runs would hide the time the app spent
 * suspended, which is the time this screen measures.
 */
import { createSseParser, type SseEvent } from "./sse.ts";

/** The part of `fetch` this module uses. `fetch` from `expo/fetch` and Node's `fetch` both fit it. */
export type StreamFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
}>;

export type StreamState = "idle" | "connecting" | "open" | "waiting" | "closed";

export type EventRow = {
  readonly key: string;
  readonly seq: number;
  /** When the server made the event, by the server's clock. */
  readonly sentAt: number;
  /** When the event arrived, by this device's clock. */
  readonly arrivedAt: number;
  /** "background" is an event that arrived between the app leaving the front and coming back. */
  readonly kind: "live" | "replayed" | "background";
  readonly burst: boolean;
  /** How many sequence numbers are missing just before this event. */
  readonly gap: number;
};

export type LogEntry = { readonly key: string; readonly at: number; readonly text: string; readonly tone?: "good" | "bad" };

export type Summary = {
  readonly events: number;
  readonly live: number;
  readonly replayed: number;
  readonly inBackground: number;
  /** Lag figures cover live events only, and are null until an event has given the clock offset. */
  readonly lagMedian: number | null;
  readonly lagP95: number | null;
  readonly lagWorst: number | null;
  readonly burstEvents: number;
  readonly bursts: number;
  readonly longestGapMs: number | null;
  readonly missed: number;
  readonly resets: number;
};

export type View = {
  readonly state: StreamState;
  /** What the state needs said about it: the error, or when the next attempt is. */
  readonly detail: string;
  readonly failed: boolean;
  readonly headersMs: number | null;
  readonly firstByteMs: number | null;
  readonly lastEventId: string;
  /**
   * The server's stamp minus the arrival time of the fastest event so far, over `hello` events and live events.
   * Adding it to an arrival time gives the server's clock, if that event took no time to arrive.
   */
  readonly clockOffset: number | null;
  readonly summary: Summary;
  readonly rows: readonly EventRow[];
  readonly log: readonly LogEntry[];
};

export type EventClient = {
  connect(url: string, token: string): void;
  disconnect(): void;
  /** Empties the list, the numbers and the log. The last event ID is kept, so a later reconnect still resumes. */
  clear(): void;
  /** The app left the front. The stream is left alone, so that what the system does to it can be seen. */
  background(): void;
  /** The app is in front again after `background()`. The old stream is aborted and a new one resumes. */
  foreground(): void;
  view(): View;
  subscribe(listener: () => void): () => void;
};

type Hello = { readonly epoch: string; readonly latest: number; readonly oldest: number; readonly time: number; readonly replay: number };

type Connection = {
  readonly controller: AbortController;
  readonly requestAt: number;
  /** The `Last-Event-ID` this request carried, or "" for none. */
  readonly sentId: string;
  firstByteAt: number | null;
  /** True once the connection's `hello` has arrived. */
  greeted: boolean;
  /** The last live event of this connection, which the next one is compared with to find bursts. */
  previous: { readonly arrivedAt: number; readonly sentAt: number; readonly burst: boolean } | null;
  ended: { readonly at: number; readonly error: string | null } | null;
  /** True once this module has given the connection up. Whatever it still delivers is ignored. */
  abandoned: boolean;
};

/** What the old stream did between the app leaving the front and coming back. */
type OldStream = {
  readonly backgroundSeconds: number;
  readonly outcome: "open" | "ended" | "failed" | "not connected";
  readonly error: string | null;
  readonly events: number;
  readonly longestSilenceMs: number;
  /** The same, as a sentence for the log. */
  readonly story: string;
};

/** A reconnect that sent a cursor and has not yet been judged. */
type Resume = {
  readonly connection: Connection;
  readonly hello: Hello;
  readonly helloAt: number;
  readonly cursorSeq: number | null;
  readonly cursorEpoch: string | null;
  readonly awayMs: number | null;
  readonly old: OldStream | null;
  remaining: number;
  replayed: number;
  missed: number;
  lastReplayAt: number;
};

const BACKOFF_MS = [1000, 2000, 5000] as const;
const KEEP_ROWS = 300;
const KEEP_LOG = 60;
const SUMMARY_EVERY = 30;
/** An arrival less than this much early is ordinary jitter, however short the server's interval is. */
const BURST_MIN_MS = 50;
/** Retrying cannot change these answers. */
const FINAL_STATUS = [401, 403, 404];

const seconds = (value: number): string => `${(value / 1000).toFixed(1)} s`;
const events = (count: number): string => (count === 1 ? "1 event" : `${count} events`);

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.name}: ${error.message}${cause}`;
}

/** The smallest value that at least `share` of the sorted values do not exceed. */
function percentile(sorted: readonly number[], share: number): number | null {
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? null;
}

function parse(data: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseHello(data: string): Hello | null {
  const value = parse(data);
  if (!value) return null;
  const { epoch, latest, oldest, time, replay } = value;
  if (typeof epoch !== "string" || typeof latest !== "number" || typeof time !== "number" || typeof replay !== "number") return null;
  return { epoch, latest, oldest: typeof oldest === "number" ? oldest : latest, time, replay };
}

export function createEventClient(options: {
  fetch: StreamFetch;
  onReport?: (name: string, data: Record<string, unknown>) => void;
}): EventClient {
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of listeners) listener();
  };
  const report = (name: string, data: Record<string, unknown>): void => options.onReport?.(name, data);

  let target: { readonly url: string; readonly token: string } | null = null;
  /** True from Connect until Disconnect or an answer that retrying cannot change. */
  let wanted = false;
  let state: StreamState = "idle";
  let detail = "";
  let failed = false;
  let current: Connection | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let headersMs: number | null = null;
  let firstByteMs: number | null = null;

  // The cursor. `lastEventId` is what the server is sent. `epoch` and `lastSeq` are what the continuity checks use.
  let lastEventId = "";
  let epoch: string | null = null;
  let lastSeq: number | null = null;
  let lastArrivalAt: number | null = null;
  let clockOffset: number | null = null;

  let mark: { readonly at: number; readonly arrivals: number[] } | null = null;
  /** Set when the app comes back, and used by the first connection that gets a `hello`, which may not be the first tried. */
  let old: OldStream | null = null;
  let resume: Resume | null = null;
  /** Why the next resume happens: Connect was pressed, the app came back, or a stream that had been working stopped. */
  let cause: "connect" | "background" | "failure" = "connect";

  let rows: EventRow[] = [];
  let log: LogEntry[] = [];
  /** Arrival time minus the server's stamp for every live event, before the clock offset is applied. */
  let lags: number[] = [];
  let counts = { events: 0, live: 0, replayed: 0, inBackground: 0, burstEvents: 0, bursts: 0, missed: 0, resets: 0 };
  let longestGapMs: number | null = null;
  let serial = 0;

  function note(text: string, tone?: "good" | "bad"): void {
    serial += 1;
    log.unshift({ key: `log${serial}`, at: Date.now(), text, ...(tone ? { tone } : {}) });
    if (log.length > KEEP_LOG) log.length = KEEP_LOG;
  }

  /**
   * The two clocks differ by an amount nothing here can measure, so the event that took the least time to arrive is
   * taken to have taken none. One `hello` alone is not enough: the first one of a run reached the screen 108 ms late
   * because the JavaScript thread was busy, and every lag then read as minus 108 ms. Lags are stored without the
   * offset, so the ones already taken improve when a faster event arrives.
   */
  function fastest(stamp: number, arrivedAt: number): void {
    clockOffset = clockOffset === null ? stamp - arrivedAt : Math.max(clockOffset, stamp - arrivedAt);
  }

  function summary(): Summary {
    const offset = clockOffset;
    const sorted = offset === null ? [] : lags.map((lag) => lag + offset).sort((a, b) => a - b);
    return {
      events: counts.events,
      live: counts.live,
      replayed: counts.replayed,
      inBackground: counts.inBackground,
      lagMedian: percentile(sorted, 0.5),
      lagP95: percentile(sorted, 0.95),
      lagWorst: sorted[sorted.length - 1] ?? null,
      burstEvents: counts.burstEvents,
      bursts: counts.bursts,
      longestGapMs,
      missed: counts.missed,
      resets: counts.resets,
    };
  }

  const reportSummary = (): void => report("summary", { ...summary(), state, lastEventId, clockOffset });

  function abandon(connection: Connection | null): void {
    if (!connection || connection.abandoned) return;
    connection.abandoned = true;
    connection.controller.abort();
  }

  function stopTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function open(): void {
    if (!target) return;
    stopTimer();
    const connection: Connection = {
      controller: new AbortController(),
      requestAt: Date.now(),
      sentId: lastEventId,
      firstByteAt: null,
      greeted: false,
      previous: null,
      ended: null,
      abandoned: false,
    };
    current = connection;
    state = "connecting";
    detail = "";
    failed = false;
    changed();
    void read(connection, target);
  }

  async function read(connection: Connection, to: { readonly url: string; readonly token: string }): Promise<void> {
    try {
      const headers: Record<string, string> = { Accept: "text/event-stream" };
      if (to.token) headers.Authorization = `Bearer ${to.token}`;
      if (connection.sentId) headers["Last-Event-ID"] = connection.sentId;
      const response = await options.fetch(to.url, { headers, signal: connection.controller.signal });
      if (connection.abandoned) return;
      headersMs = Date.now() - connection.requestAt;
      firstByteMs = null;
      if (!response.ok) return stopped(connection, `The server answered ${response.status}.`, FINAL_STATUS.includes(response.status));
      const type = response.headers.get("content-type") ?? "none";
      if (!type.toLowerCase().startsWith("text/event-stream")) return stopped(connection, `The response is ${type}, not an event stream.`, false);
      if (!response.body) return stopped(connection, "The response has no body to read.", false);
      state = "open";
      changed();

      const reader = response.body.getReader();
      const parser = createSseParser(lastEventId);
      for (;;) {
        const { done, value } = await reader.read();
        if (connection.abandoned) return;
        if (done) break;
        // expo/fetch hands over whatever arrived before the reader was attached as a first chunk, which can be empty.
        if (!value || value.byteLength === 0) continue;
        const arrivedAt = Date.now();
        if (connection.firstByteAt === null) {
          connection.firstByteAt = arrivedAt;
          firstByteMs = arrivedAt - connection.requestAt;
          report("connected", { headersMs, firstByteMs, lastEventId: connection.sentId || null });
        }
        for (const event of parser.push(value)) handle(connection, event, arrivedAt);
        lastEventId = parser.lastEventId;
        changed();
      }
      stopped(connection, null, false);
    } catch (error) {
      if (connection.abandoned) return;
      stopped(connection, describe(error), false);
    }
  }

  /** The stream ended (`error` is null) or failed, and this module did not ask for that. */
  function stopped(connection: Connection, error: string | null, final: boolean): void {
    const at = Date.now();
    connection.ended = { at, error };
    abandon(connection);
    // A stream that stops before its hello, or before it has replayed what the app missed in the background, leaves
    // the cause of the attempt as it was.
    if (connection.greeted && !resume?.old) cause = "failure";
    const after = seconds(at - connection.requestAt);
    const where = mark ? " The app was in the background." : "";
    note(error === null ? `The server ended the stream after ${after}.${where}` : `The stream failed after ${after}: ${error}${where}`, "bad");
    report("error", { message: error ?? "The server ended the stream.", afterMs: at - connection.requestAt, inBackground: mark !== null, final });
    if (resume) {
      note(`The stream stopped before the replay finished: ${resume.replayed} of ${events(resume.hello.replay)} had arrived.`, "bad");
      old = resume.old;
      resume = null;
    }
    failed = true;
    if (final) {
      wanted = false;
      state = "closed";
      detail = `${error ?? ""} Retrying would not change that.`;
    } else if (mark) {
      // Timers do not run while the app is suspended, so the retry waits for `foreground()`.
      state = "closed";
      detail = `${error ?? "The server ended the stream."} The app reconnects when it is in front again.`;
    } else {
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 5000;
      attempt += 1;
      state = "waiting";
      detail = `${error ?? "The server ended the stream."} Attempt ${attempt} follows after ${seconds(delay)}.`;
      timer = setTimeout(open, delay);
    }
    changed();
  }

  function handle(connection: Connection, event: SseEvent, arrivedAt: number): void {
    lastEventId = event.lastEventId;
    if (event.event === "hello") return onHello(connection, event, arrivedAt);
    if (event.event === "reset") return onReset(event);
    if (event.event === "tick") return onTick(connection, event, arrivedAt);
    note(`An event of a type this screen does not know arrived: ${event.event}.`);
  }

  function onHello(connection: Connection, event: SseEvent, arrivedAt: number): void {
    const hello = parseHello(event.data);
    if (!hello) return note(`The hello event could not be read: ${event.data}`, "bad");
    attempt = 0;
    connection.greeted = true;
    fastest(hello.time, arrivedAt);
    if (connection.sentId === "") {
      epoch = hello.epoch;
      lastSeq = hello.latest;
      note(`Connected with no Last-Event-ID. The server is at event ${hello.latest}.`, "good");
      return;
    }
    resume = {
      connection,
      hello,
      helloAt: arrivedAt,
      cursorSeq: lastSeq,
      cursorEpoch: epoch,
      awayMs: lastArrivalAt === null ? null : connection.requestAt - lastArrivalAt,
      old,
      remaining: hello.replay,
      replayed: 0,
      missed: 0,
      lastReplayAt: arrivedAt,
    };
    old = null;
    // With nothing to replay and the cursor at the server's latest event, the server sends no reset either.
    if (hello.replay === 0 && hello.epoch === epoch && hello.latest === lastSeq) judge(null);
  }

  function onReset(event: SseEvent): void {
    const value = parse(event.data);
    const reason = typeof value?.reason === "string" ? value.reason : "unknown";
    const latest = typeof value?.latest === "number" ? value.latest : null;
    const next = typeof value?.epoch === "string" ? value.epoch : null;
    judge({ reason, latest, epoch: next });
  }

  /** Close the pending resume: say what was replayed and what was missed, on the screen and in a report. */
  function judge(reset: { readonly reason: string; readonly latest: number | null; readonly epoch: string | null } | null): void {
    const pending = resume;
    resume = null;
    const id = pending?.connection.sentId ?? "";
    const lead = pending?.old
      ? `Back after ${seconds(pending.old.backgroundSeconds * 1000)}. ${pending.old.story} Reconnected with Last-Event-ID ${id}.`
      : pending?.awayMs != null
        ? `Reconnected ${seconds(pending.awayMs)} after the last event, with Last-Event-ID ${id}.`
        : "Reconnected.";
    const base = {
      cause,
      backgroundSeconds: pending?.old?.backgroundSeconds ?? null,
      awayMs: pending?.awayMs ?? null,
      lastEventId: pending?.connection.sentId ?? null,
      oldStream: pending?.old?.outcome ?? null,
      oldStreamError: pending?.old?.error ?? null,
      oldStreamEvents: pending?.old?.events ?? null,
      oldStreamLongestSilenceMs: pending?.old?.longestSilenceMs ?? null,
    };

    if (reset) {
      // Only an expired cursor of the same run says how much was lost: everything up to the server's latest event.
      const cursorSeq = pending?.cursorSeq ?? lastSeq;
      const sameRun = reset.epoch !== null && reset.epoch === (pending?.cursorEpoch ?? epoch);
      const lost = reset.reason === "expired" && sameRun && cursorSeq !== null && reset.latest !== null ? Math.max(0, reset.latest - cursorSeq) : null;
      const why =
        reset.reason === "epoch"
          ? `it has restarted (epoch ${pending?.cursorEpoch ?? epoch ?? "unknown"} then, ${reset.epoch ?? "unknown"} now)`
          : reset.reason === "expired"
            ? "the last event ID is older than the events it keeps"
            : reset.reason === "malformed"
              ? "it could not use the last event ID"
              : `its reason is "${reset.reason}"`;
      note(`${lead} The server could not replay: ${why}. ${lost === null ? "How many events were lost cannot be known." : `${events(lost)} lost.`}`, "bad");
      counts.resets += 1;
      counts.missed += lost ?? 0;
      if (reset.epoch !== null) epoch = reset.epoch;
      if (reset.latest !== null) lastSeq = reset.latest;
      report("resumed", { ...base, replayed: pending?.replayed ?? 0, missed: lost, reset: reset.reason, replayMs: null, caughtUpMs: null });
      return;
    }
    if (!pending) return;

    let missed: number | null = pending.missed;
    let oddity = "";
    if (pending.hello.epoch !== pending.cursorEpoch) {
      // The contract promises a reset here. Without one, the old run's events cannot be counted.
      missed = null;
      oddity = " The server has a new epoch and sent no reset.";
      epoch = pending.hello.epoch;
      lastSeq = pending.hello.latest;
    } else if (lastSeq !== null && pending.hello.latest > lastSeq) {
      // The replay stopped short of the event the server said was its latest.
      missed = pending.missed + (pending.hello.latest - lastSeq);
      lastSeq = pending.hello.latest;
    }
    counts.missed += missed ?? 0;
    const replayMs = pending.lastReplayAt - pending.helloAt;
    const verdict = missed === null ? "What was missed cannot be known." : missed === 0 ? "Nothing missed." : `${events(missed)} missed.`;
    const took = pending.replayed > 0 ? ` in ${replayMs} ms` : "";
    note(`${lead} ${events(pending.replayed)} replayed${took}. ${verdict}${oddity}`, missed === 0 ? "good" : "bad");
    report("resumed", {
      ...base,
      replayed: pending.replayed,
      missed,
      reset: null,
      replayMs,
      caughtUpMs: pending.lastReplayAt - pending.connection.requestAt,
    });
  }

  function onTick(connection: Connection, event: SseEvent, arrivedAt: number): void {
    const value = parse(event.data);
    const seq = value?.seq;
    const sentAt = value?.at;
    if (typeof seq !== "number" || typeof sentAt !== "number") return note(`A tick event could not be read: ${event.data}`, "bad");

    const replayed = resume !== null && resume.remaining > 0;
    // A live event while a resume is still open means the server sent neither a replay nor a reset.
    if (resume && !replayed) judge(null);

    let gap = 0;
    if (lastSeq !== null && seq > lastSeq + 1) gap = seq - lastSeq - 1;
    if (lastSeq !== null && seq <= lastSeq) note(`Event ${seq} arrived after event ${lastSeq}: a repeat, or out of order.`, "bad");
    if (gap > 0 && !replayed) {
      counts.missed += gap;
      note(`Events ${(lastSeq ?? 0) + 1} to ${seq - 1} never arrived: ${events(gap)} missed.`, "bad");
    }
    lastSeq = lastSeq === null ? seq : Math.max(lastSeq, seq);

    const kind = replayed ? "replayed" : mark ? "background" : "live";
    let burst = false;
    if (kind === "live") {
      fastest(sentAt, arrivedAt);
      lags.push(arrivedAt - sentAt);
      const previous = connection.previous;
      if (previous) {
        const arrivalGap = arrivedAt - previous.arrivedAt;
        const serverGap = sentAt - previous.sentAt;
        longestGapMs = Math.max(longestGapMs ?? 0, arrivalGap);
        burst = serverGap - arrivalGap >= BURST_MIN_MS && arrivalGap < serverGap / 2;
        if (burst) {
          counts.burstEvents += 1;
          if (!previous.burst) counts.bursts += 1;
        }
      }
      connection.previous = { arrivedAt, sentAt, burst };
      counts.live += 1;
    } else if (kind === "replayed") {
      counts.replayed += 1;
    } else {
      counts.inBackground += 1;
    }
    counts.events += 1;
    lastArrivalAt = arrivedAt;
    mark?.arrivals.push(arrivedAt);

    serial += 1;
    rows.unshift({ key: `row${serial}`, seq, sentAt, arrivedAt, kind, burst, gap });
    if (rows.length > KEEP_ROWS) rows.length = KEEP_ROWS;

    if (resume && replayed) {
      resume.replayed += 1;
      resume.remaining -= 1;
      resume.missed += gap;
      resume.lastReplayAt = arrivedAt;
      if (resume.remaining === 0) judge(null);
    }
    if (kind === "live" && counts.live % SUMMARY_EVERY === 0) reportSummary();
  }

  function comeBack(): void {
    if (!mark) return;
    // An answer such as 401 while the app was away has already ended the wish to be connected.
    if (!wanted) {
      mark = null;
      return;
    }
    const now = Date.now();
    // A stream that had already stopped when the app left has nothing to say about the background.
    const before = current && !(current.ended && current.ended.at < mark.at) ? current : null;
    // An ended stream's silence runs to its end. A stream that still looks open has been silent up to now.
    const until = before?.ended?.at ?? now;
    const times = [mark.at, ...mark.arrivals, until];
    let longestSilenceMs = 0;
    for (let index = 1; index < times.length; index += 1) {
      longestSilenceMs = Math.max(longestSilenceMs, (times[index] ?? 0) - (times[index - 1] ?? 0));
    }
    const outcome = !before ? "not connected" : !before.ended ? "open" : before.ended.error === null ? "ended" : "failed";
    const count = mark.arrivals.length;
    const story =
      outcome === "not connected"
        ? "There was no stream when the app left."
        : outcome === "failed"
          ? `The old stream had failed${count > 0 ? ` after delivering ${events(count)}` : ""}.`
          : outcome === "ended"
            ? `The server had ended the old stream${count > 0 ? ` after it delivered ${events(count)}` : ""}.`
            : count === 0
              ? "The old stream was still open and delivered nothing."
              : `The old stream was still open and delivered ${events(count)}, with a longest silence of ${seconds(longestSilenceMs)}.`;
    old = { backgroundSeconds: (now - mark.at) / 1000, outcome, error: before?.ended?.error ?? null, events: count, longestSilenceMs, story };
    cause = "background";
    mark = null;
    abandon(current);
    attempt = 0;
    open();
  }

  return {
    connect(url, token) {
      // A link that opens the screen can ask for this before the system says the app is in front again. Treating it
      // as a new start would throw away what is known about the time in the background.
      if (mark && wanted && target?.url === url && target.token === token) return comeBack();
      // A cursor from one server means nothing to another.
      if (target && target.url !== url) {
        lastEventId = "";
        epoch = null;
        lastSeq = null;
        lastArrivalAt = null;
        clockOffset = null;
      }
      abandon(current);
      target = { url, token };
      wanted = true;
      attempt = 0;
      mark = null;
      old = null;
      resume = null;
      cause = "connect";
      note(lastEventId ? `Connecting to ${url} with Last-Event-ID ${lastEventId}.` : `Connecting to ${url}.`);
      open();
    },

    disconnect() {
      if (!wanted) return;
      wanted = false;
      stopTimer();
      abandon(current);
      mark = null;
      old = null;
      resume = null;
      state = "closed";
      detail = "";
      failed = false;
      note("Disconnected.");
      reportSummary();
      changed();
    },

    clear() {
      rows = [];
      log = [];
      lags = [];
      counts = { events: 0, live: 0, replayed: 0, inBackground: 0, burstEvents: 0, bursts: 0, missed: 0, resets: 0 };
      longestGapMs = null;
      if (!wanted) {
        state = "idle";
        detail = "";
        failed = false;
      }
      changed();
    },

    background() {
      if (!wanted || mark) return;
      stopTimer();
      if (state === "waiting") {
        state = "closed";
        detail = "The app reconnects when it is in front again.";
      }
      mark = { at: Date.now(), arrivals: [] };
      note(`Went to the background. ${lastSeq === null ? "No event had arrived." : `The last event was ${lastSeq}.`}`);
      changed();
    },

    foreground: comeBack,

    view() {
      return { state, detail, failed, headersMs, firstByteMs, lastEventId, clockOffset, summary: summary(), rows: rows.slice(), log: log.slice() };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
