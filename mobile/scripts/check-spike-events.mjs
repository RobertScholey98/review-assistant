// Checks the parts of the event stream screen that need no phone: the parser in spike/events/sse.ts on hard inputs,
// and the client in spike/events/client.ts against a live server.
//
//   node scripts/check-spike-events.mjs        (from mobile/, with Node 26, which runs the TypeScript as it is)
//
// Node warns that package.json names no module type. The warning is harmless, and
// `--disable-warning=MODULE_TYPELESS_PACKAGE_JSON` hides it.
//
// The client runs twice: against a stand-in for `GET /events` written below from the spike's contract, and against
// spike-server.mjs when that file is there. The script starts the real server itself on port 8793 (or
// SPIKE_CHECK_PORT) and stops it by process ID. It talks to 127.0.0.1 only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEventClient } from "../spike/events/client.ts";
import { createSseParser } from "../spike/events/sse.ts";

const mobile = join(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;

function ok(what) {
  passed += 1;
  console.log(`ok  ${what}`);
}

async function until(test, ms, what) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms waiting for ${what}.`);
    await sleep(5);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The parser

const sampleLines = [
  ": a comment",
  "retry: 1500",
  "",
  "id: a.1",
  "event: tick",
  'data: {"seq":1}',
  "",
  "data: first",
  "data: second",
  "data:  two spaces",
  "data",
  "",
  "event: héllo 漢字 🙂",
  "data:no space é🙂",
  "id: bad\u0000id",
  "unknown: x",
  "retry: 12x",
  "",
  "id: a.2",
  "",
  "data:",
  "",
  "id",
  "data: x",
  "",
  "id: a.3",
  "data: never finished",
];

const sampleEvents = [
  { event: "tick", data: '{"seq":1}', lastEventId: "a.1" },
  // No `id` field, so the ID of the event before is kept. `data` with no colon is an empty line of data.
  { event: "message", data: "first\nsecond\n two spaces\n", lastEventId: "a.1" },
  // The `id` with a NUL in it is ignored.
  { event: "héllo 漢字 🙂", data: "no space é🙂", lastEventId: "a.1" },
  // The block with only `id: a.2` makes no event and still moves the ID.
  { event: "message", data: "", lastEventId: "a.2" },
  // `id` with no value clears the ID.
  { event: "message", data: "x", lastEventId: "" },
];

function parseInPieces(bytes, cuts) {
  const parser = createSseParser();
  const found = [];
  let from = 0;
  for (const cut of [...cuts, bytes.length]) {
    found.push(...parser.push(bytes.subarray(from, cut)));
    from = cut;
  }
  return { found, lastEventId: parser.lastEventId, retry: parser.retry };
}

function checkParser() {
  const endings = {
    LF: () => "\n",
    CRLF: () => "\r\n",
    CR: () => "\r",
    // A lone CR followed by a blank line's LF would read as one CRLF, so that pair is never produced.
    mixed: (index, line, before) => {
      const ending = ["\n", "\r\n", "\r"][index % 3];
      return before === "\r" && line === "" && ending === "\n" ? "\r\n" : ending;
    },
  };
  for (const [name, pick] of Object.entries(endings)) {
    let text = "";
    let before = "";
    sampleLines.forEach((line, index) => {
      before = pick(index, line, before);
      text += line + before;
    });
    const bytes = new TextEncoder().encode(text);
    const expected = { found: sampleEvents, lastEventId: "", retry: 1500 };
    let cases = 0;
    const check = (cuts) => {
      cases += 1;
      assert.deepEqual(parseInPieces(bytes, cuts), expected, `${name} line endings, cut at ${cuts.join(", ") || "nothing"}`);
    };
    check([]);
    // Every place to cut once, and every way to cut twice within four bytes, which puts a piece in the middle of each
    // character of up to four bytes and between each CR and LF.
    for (let first = 1; first < bytes.length; first += 1) {
      check([first]);
      for (let second = first + 1; second <= first + 4 && second < bytes.length; second += 1) check([first, second]);
    }
    check(Array.from({ length: bytes.length - 1 }, (_, index) => index + 1));
    ok(`parser: ${name} line endings, ${bytes.length} bytes cut ${cases} ways`);
  }

  const encode = (text) => new TextEncoder().encode(text);
  assert.deepEqual(createSseParser().push(encode("\uFEFFdata: x\n\n")), [{ event: "message", data: "x", lastEventId: "" }]);
  assert.deepEqual(createSseParser().push(encode(": c\n\uFEFFdata: x\n\n")), []);
  ok("parser: a byte order mark is dropped at the start of the stream and nowhere else");

  const resumed = createSseParser("z.9");
  assert.deepEqual(resumed.push(encode("event: hello\ndata: {}\n\n")), [{ event: "hello", data: "{}", lastEventId: "z.9" }]);
  assert.equal(resumed.lastEventId, "z.9");
  ok("parser: a new connection starts from the last event ID of the one before");
}

// ---------------------------------------------------------------------------------------------------------------
// The client against a scripted stream: lag, bursts and gaps, with exact inputs

function scriptedStream() {
  const chunks = [];
  let waiting = null;
  let ended = false;
  const settle = () => {
    if (!waiting) return;
    if (chunks.length > 0) waiting.resolve({ done: false, value: chunks.shift() });
    else if (ended) waiting.resolve({ done: true });
    else return;
    waiting = null;
  };
  return {
    fetch: async (_url, init) => {
      init.signal.addEventListener("abort", () => waiting?.reject(new Error("aborted")));
      return {
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream; charset=utf-8" },
        body: {
          getReader: () => ({
            read: () =>
              new Promise((resolve, reject) => {
                waiting = { resolve, reject };
                settle();
              }),
          }),
        },
      };
    },
    send(chunk) {
      chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
      settle();
    },
    end() {
      ended = true;
      settle();
    },
  };
}

const tick = (epoch, seq, at) => `id: ${epoch}.${seq}\nevent: tick\ndata: ${JSON.stringify({ seq, at })}\n\n`;

async function checkMeasurements() {
  const stream = scriptedStream();
  const reports = [];
  const client = createEventClient({ fetch: stream.fetch, onReport: (name, data) => reports.push({ name, ...data }) });
  // The server's clock runs five seconds ahead of this one.
  const server = () => Date.now() + 5000;
  const lagsOf = (view) => view.rows.filter((row) => row.kind === "live").map((row) => row.arrivedAt + view.clockOffset - row.sentAt);
  const near = (value, target, what) => assert.ok(Math.abs(value - target) < 40, `${what} is ${value}, not about ${target}`);

  client.connect("http://scripted.invalid/events", "token");
  stream.send(new Uint8Array(0));
  // The hello reaches the client 120 ms after the server stamped it, and the first event 60 ms after its stamp.
  stream.send(`: connected\n\nevent: hello\ndata: ${JSON.stringify({ epoch: "e", latest: 10, oldest: 1, time: server() - 120, replay: 0 })}\n\n`);
  stream.send(tick("e", 11, server() - 60));
  await until(() => client.view().summary.live === 1, 1000, "the first scripted event");
  let view = client.view();
  assert.equal(view.state, "open");
  near(view.clockOffset, 4940, "the offset after a late hello and a faster event");
  assert.deepEqual(lagsOf(view), [0]);
  assert.equal(view.summary.lagWorst, 0);
  ok("client: a late hello does not set the clock offset once a faster event has arrived");

  // An event with no delay at all. The one before it turns out to have been 60 ms late.
  await sleep(100);
  stream.send(tick("e", 12, server()));
  await until(() => client.view().summary.live === 2, 1000, "the second scripted event");
  view = client.view();
  near(view.clockOffset, 5000, "the offset after the fastest event");
  assert.equal(lagsOf(view)[0], 0);
  near(lagsOf(view)[1], 60, "the earlier event's lag");
  near(view.summary.lagWorst, 60, "the worst lag");
  ok("client: a faster event corrects the lags already taken, and none is negative");

  await sleep(450);
  // Five events made 100 ms apart reach the client in one piece, as a proxy that buffers would deliver them.
  const now = server();
  stream.send([13, 14, 15, 16, 17].map((seq) => tick("e", seq, now - (17 - seq) * 100)).join(""));
  await sleep(150);
  stream.send(tick("e", 18, server()));
  await until(() => client.view().summary.live === 8, 1000, "eight scripted events");

  view = client.view();
  assert.deepEqual(
    view.rows.map((row) => [row.seq, row.burst]),
    [[18, false], [17, true], [16, true], [15, true], [14, true], [13, false], [12, false], [11, false]],
  );
  assert.equal(view.summary.burstEvents, 4);
  assert.equal(view.summary.bursts, 1);
  assert.equal(view.summary.missed, 0);
  ok("client: four of five events delivered in one piece are marked as one burst");

  // The lags are 0, 0, 0, 60, 100, 200, 300 and 400 ms, whatever the clocks say.
  assert.ok(lagsOf(view).every((lag) => lag >= 0), `lags ${lagsOf(view).join(", ")}`);
  near(view.summary.lagWorst, 400, "the worst lag");
  near(view.summary.lagMedian, 60, "the median lag");
  assert.ok(view.summary.longestGapMs >= 400 && view.summary.longestGapMs < 700, `longest gap ${view.summary.longestGapMs}`);
  ok(`client: lag is corrected for a clock 5 s ahead (median ${Math.round(view.summary.lagMedian)} ms, worst ${Math.round(view.summary.lagWorst)} ms)`);

  stream.send(tick("e", 21, server()));
  await until(() => client.view().summary.live === 9, 1000, "the event after the gap");
  view = client.view();
  assert.equal(view.summary.missed, 2);
  assert.equal(view.rows[0].gap, 2);
  assert.match(view.log[0].text, /Events 19 to 20 never arrived/);
  ok("client: a gap in the sequence numbers is counted and logged");

  stream.end();
  await until(() => client.view().state === "waiting", 1000, "the retry wait");
  assert.equal(reports.at(-1).name, "error");
  client.disconnect();
  assert.equal(client.view().state, "closed");
  assert.equal(reports.at(-1).name, "summary");
  ok("client: a stream the server ends is retried, and Disconnect stops that");
}

// ---------------------------------------------------------------------------------------------------------------
// Servers

/** `GET /events` as the spike's contract describes it. Each start is a new epoch on the same port. */
function standInServer({ eventMs, keep }) {
  const token = "stand-in";
  let port = 0;
  let server = null;
  let timer = null;

  async function start() {
    const epoch = randomBytes(4).toString("hex");
    const kept = [];
    const clients = new Set();
    let latest = 0;
    const frame = (event) => `id: ${epoch}.${event.seq}\nevent: tick\ndata: ${JSON.stringify(event)}\n\n`;
    timer = setInterval(() => {
      latest += 1;
      const event = { seq: latest, at: Date.now() };
      kept.push(event);
      if (kept.length > keep) kept.shift();
      for (const client of clients) client.write(frame(event));
    }, eventMs);

    server = http.createServer((request, response) => {
      const url = new URL(request.url, "http://127.0.0.1");
      const json = (status, body) => response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
      if (url.pathname === "/health") return json(200, { ok: true, server: "stand-in", time: Date.now() });
      if (request.headers.authorization !== `Bearer ${token}`) return json(401, { ok: false, code: "unauthorised" });
      if (url.pathname !== "/events") return json(404, { ok: false, code: "not_found" });

      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      });
      response.write(": connected\n\n");
      const cursor = request.headers["last-event-id"] ?? url.searchParams.get("lastEventId");
      const oldest = kept[0]?.seq ?? latest + 1;
      let replay = [];
      let reset = null;
      if (cursor != null) {
        const match = /^([0-9a-f]{8})\.([0-9]+)$/.exec(cursor);
        const seq = match ? Number(match[2]) : NaN;
        if (!match) reset = "malformed";
        else if (match[1] !== epoch) reset = "epoch";
        else if (seq < oldest - 1) reset = "expired";
        else if (seq > latest) reset = "malformed";
        else replay = kept.filter((event) => event.seq > seq);
      }
      response.write(`event: hello\ndata: ${JSON.stringify({ epoch, latest, oldest, time: Date.now(), replay: replay.length })}\n\n`);
      if (reset) response.write(`event: reset\ndata: ${JSON.stringify({ reason: reset, epoch, latest })}\n\n`);
      for (const event of replay) response.write(frame(event));
      clients.add(response);
      request.on("close", () => clients.delete(response));
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
    port = server.address().port;
  }

  async function stop() {
    clearInterval(timer);
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    server = null;
  }

  return {
    name: "stand-in server",
    token,
    eventMs,
    keep,
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    start,
    stop,
  };
}

/** spike-server.mjs in its own process. */
function realServer({ eventMs, keep }) {
  const port = Number(process.env.SPIKE_CHECK_PORT ?? 8793);
  const url = `http://127.0.0.1:${port}`;
  let child = null;
  const answers = () => fetch(`${url}/health`).then((response) => response.ok, () => false);
  process.on("exit", () => child?.kill());

  async function start() {
    if (await answers()) throw new Error(`Something already answers on port ${port}. Stop it, or set SPIKE_CHECK_PORT.`);
    child = spawn(process.execPath, ["spike-server.mjs"], {
      cwd: mobile,
      env: { ...process.env, SPIKE_PORT: String(port), SPIKE_TOKEN: "test", SPIKE_EVENT_MS: String(eventMs), SPIKE_EVENT_KEEP: String(keep) },
      stdio: ["ignore", "ignore", "inherit"],
    });
    const started = child;
    const end = Date.now() + 5000;
    while (!(await answers())) {
      if (started.exitCode !== null) throw new Error(`spike-server.mjs stopped with code ${started.exitCode}.`);
      if (Date.now() > end) throw new Error("spike-server.mjs did not answer /health within 5 s.");
      await sleep(25);
    }
  }

  async function stop() {
    const stopping = child;
    child = null;
    if (!stopping || stopping.exitCode !== null) return;
    const gone = new Promise((resolve) => stopping.once("exit", resolve));
    stopping.kill("SIGTERM");
    const force = setTimeout(() => stopping.kill("SIGKILL"), 2000);
    await gone;
    clearTimeout(force);
  }

  return { name: `spike-server.mjs on port ${port}`, token: "test", eventMs, keep, url, start, stop };
}

// ---------------------------------------------------------------------------------------------------------------
// The client against a server

/** Node's `fetch`, with the two things a phone's network does that a test must cause on purpose. */
function network() {
  const open = new Set();
  const sent = [];
  let made = 0;
  let frozenUpTo = 0;
  return {
    sent,
    async fetch(url, init) {
      sent.push({ ...init.headers });
      made += 1;
      const number = made;
      const inner = new AbortController();
      init.signal.addEventListener("abort", () => inner.abort());
      open.add(inner);
      const response = await fetch(url, { headers: init.headers, signal: inner.signal });
      if (!response.body) return response;
      const reader = response.body.getReader();
      const never = new Promise(() => {});
      return {
        ok: response.ok,
        status: response.status,
        headers: response.headers,
        body: {
          getReader: () => ({
            async read() {
              if (number <= frozenUpTo) return never;
              const result = await reader.read();
              return number <= frozenUpTo ? never : result;
            },
          }),
        },
      };
    },
    /** Break every open stream, as a lost connection does. */
    drop() {
      for (const inner of open) inner.abort(new Error("dropped by the check"));
      open.clear();
    },
    /** Make every open stream go silent without failing, as a stream can be after the app was suspended. */
    freeze() {
      frozenUpTo = made;
    },
  };
}

function assertUnbroken(rows, what) {
  for (let index = 1; index < rows.length; index += 1) {
    assert.equal(rows[index - 1].seq, rows[index].seq + 1, `${what}: event ${rows[index].seq} is followed by ${rows[index - 1].seq}`);
  }
}

async function checkAgainst(server) {
  const say = (what) => ok(`${server.name}: ${what}`);
  const net = network();
  const reports = [];
  const client = createEventClient({ fetch: net.fetch, onReport: (name, data) => reports.push({ name, ...data }) });
  const named = (name) => reports.filter((report) => report.name === name);
  let resumes = 0;
  const nextResumed = async (what) => {
    await until(() => named("resumed").length > resumes, 15000, what);
    resumes += 1;
    assert.equal(named("resumed").length, resumes, `more than one resume was reported for ${what}`);
    return named("resumed")[resumes - 1];
  };
  const latestLog = (start) => client.view().log.find((entry) => entry.text.startsWith(start)).text;
  const moreLive = async (count, what) => {
    const from = client.view().summary.live;
    await until(() => client.view().summary.live >= from + count, 5000 + count * server.eventMs, what);
  };

  await server.start();
  // The stand-in's port is only known once it listens.
  const stream = `${server.url}/events`;
  try {
    client.connect(stream, server.token);
    await moreLive(5, "the first five events");
    let view = client.view();
    assert.equal(view.state, "open");
    assert.deepEqual(net.sent[0], { Accept: "text/event-stream", Authorization: `Bearer ${server.token}` });
    assert.equal(named("connected").length, 1);
    const first = named("connected")[0];
    assert.equal(first.lastEventId, null);
    assert.ok(first.headersMs >= 0 && first.firstByteMs >= first.headersMs, JSON.stringify(first));
    // The fastest event defines zero, so no lag is negative, and on one machine none is large.
    assert.ok(view.rows.every((row) => row.arrivedAt + view.clockOffset - row.sentAt >= 0), "a lag is negative");
    assert.ok(view.summary.lagMedian >= 0 && view.summary.lagMedian < 100, `median lag ${view.summary.lagMedian}`);
    assert.equal(view.summary.missed, 0);
    assert.match(view.lastEventId, /^[0-9a-f]{8}\.[0-9]+$/);
    assertUnbroken(view.rows, "first connection");
    say(`connected: headers after ${first.headersMs} ms, first bytes after ${first.firstByteMs} ms, median lag ${view.summary.lagMedian} ms`);

    // A lost connection: the client waits one second and resumes from where it was.
    const idAtDrop = client.view().lastEventId;
    net.drop();
    await until(() => client.view().state === "waiting", 2000, "the retry wait");
    let resumed = await nextResumed("the resume after the drop");
    assert.equal(resumed.cause, "failure");
    assert.equal(net.sent[1]["Last-Event-ID"], idAtDrop);
    assert.equal(resumed.lastEventId, idAtDrop);
    assert.equal(resumed.reset, null);
    assert.equal(resumed.missed, 0);
    assert.equal(resumed.backgroundSeconds, null);
    assert.ok(resumed.replayed >= 3, `replayed ${resumed.replayed}`);
    assert.equal(named("connected")[1].lastEventId, idAtDrop);
    await moreLive(3, "events after the drop");
    view = client.view();
    assert.equal(view.summary.replayed, resumed.replayed);
    assert.equal(view.summary.missed, 0);
    assertUnbroken(view.rows, "after the drop");
    say(`dropped and resumed with Last-Event-ID: ${resumed.replayed} events replayed in ${resumed.replayMs} ms, nothing missed`);

    // Disconnect, wait for about ten events, Connect. The cursor is kept, so what was made meanwhile is replayed.
    const idAtDisconnect = client.view().lastEventId;
    client.disconnect();
    assert.equal(client.view().state, "closed");
    await sleep(10 * server.eventMs);
    client.connect(stream, server.token);
    resumed = await nextResumed("the resume after Disconnect and Connect");
    assert.equal(net.sent.at(-1)["Last-Event-ID"], idAtDisconnect);
    assert.equal(resumed.cause, "connect");
    assert.equal(resumed.lastEventId, idAtDisconnect);
    assert.equal(resumed.backgroundSeconds, null);
    assert.equal(resumed.reset, null);
    assert.equal(resumed.missed, 0);
    assert.ok(resumed.replayed >= 6 && resumed.replayed <= 14, `replayed ${resumed.replayed}`);
    assert.match(latestLog("Reconnected"), /^Reconnected \d+\.\d s after the last event, with Last-Event-ID [0-9a-f]{8}\.\d+\. \d+ events replayed in \d+ ms\. Nothing missed\.$/);
    await moreLive(3, "events after Disconnect and Connect");
    view = client.view();
    assert.equal(view.summary.missed, 0);
    assertUnbroken(view.rows, "after Disconnect and Connect");
    say(`Disconnect, a wait of ten events, Connect. The log says: ${latestLog("Reconnected")}`);

    // The background, with a stream that goes silent without failing.
    client.background();
    net.freeze();
    await sleep(6 * server.eventMs);
    assert.equal(client.view().state, "open");
    const idInBackground = client.view().lastEventId;
    client.foreground();
    resumed = await nextResumed("the resume after the background");
    assert.equal(resumed.cause, "background");
    assert.equal(net.sent.at(-1)["Last-Event-ID"], idInBackground);
    assert.equal(resumed.oldStream, "open");
    assert.equal(resumed.oldStreamEvents, 0);
    assert.ok(resumed.backgroundSeconds >= (6 * server.eventMs) / 1000, `background ${resumed.backgroundSeconds}`);
    assert.ok(resumed.oldStreamLongestSilenceMs >= 6 * server.eventMs);
    assert.ok(resumed.replayed >= 4, `replayed ${resumed.replayed}`);
    assert.equal(resumed.missed, 0);
    assert.equal(resumed.reset, null);
    await moreLive(3, "events after the background");
    assertUnbroken(client.view().rows, "after the background");
    assert.match(
      latestLog("Back after"),
      /^Back after \d+\.\d s\. The old stream was still open and delivered nothing\. Reconnected with Last-Event-ID [0-9a-f]{8}\.\d+\. \d+ events replayed in \d+ ms\. Nothing missed\.$/,
    );
    say(`background with a silent stream: back after ${resumed.backgroundSeconds.toFixed(1)} s, ${resumed.replayed} events replayed, nothing missed`);

    // The background, with a stream that keeps delivering.
    client.background();
    await moreBackground(client, 3, server);
    client.foreground();
    resumed = await nextResumed("the resume after the second background");
    assert.ok(resumed.oldStreamEvents >= 3);
    assert.match(
      latestLog("Back after"),
      /^Back after \d+\.\d s\. The old stream was still open and delivered \d+ events, with a longest silence of \d+\.\d s\. Reconnected with Last-Event-ID [0-9a-f]{8}\.\d+\. \d+ events? replayed( in \d+ ms)?\. Nothing missed\.$/,
    );
    assert.equal(resumed.missed, 0);
    await moreLive(3, "events after the second background");
    view = client.view();
    assert.equal(view.summary.missed, 0);
    assert.equal(view.summary.resets, 0);
    assertUnbroken(view.rows, "after the second background");
    say(`background with a working stream. The log says: ${latestLog("Back after")}`);

    // Away for longer than the server keeps events.
    client.background();
    net.freeze();
    const cursor = Number(client.view().lastEventId.split(".")[1]);
    // The server's timer is not exact, so the wait is counted in its events and not in milliseconds.
    for (const end = Date.now() + 30_000; (await latestEvent(server)) <= cursor + server.keep + 3; await sleep(10 * server.eventMs)) {
      if (Date.now() > end) throw new Error("The server did not make enough events within 30 s.");
    }
    client.foreground();
    resumed = await nextResumed("the resume after the long background");
    assert.equal(resumed.cause, "background");
    assert.equal(resumed.reset, "expired");
    assert.ok(resumed.missed > server.keep, `lost ${resumed.missed}`);
    await moreLive(3, "events after the expired cursor");
    view = client.view();
    assert.equal(view.summary.resets, 1);
    assert.equal(view.summary.missed, resumed.missed);
    say(`a cursor older than the ${server.keep} events kept: reset "expired", ${resumed.missed} events lost`);

    // A restart gives the server a new epoch. The client finds it gone, retries, and is told to start again.
    const before = client.view();
    await server.stop();
    await until(() => client.view().state === "waiting", 5000, "the retry wait after the server stopped");
    await server.start();
    resumed = await nextResumed("the resume after the restart");
    assert.equal(resumed.cause, "failure");
    assert.equal(net.sent.at(-1)["Last-Event-ID"], before.lastEventId);
    assert.equal(resumed.reset, "epoch");
    assert.equal(resumed.missed, null);
    await moreLive(3, "events of the new epoch");
    view = client.view();
    assert.equal(view.state, "open");
    assert.equal(view.summary.resets, 2);
    assert.equal(view.summary.missed, before.summary.missed);
    assert.notEqual(view.lastEventId.split(".")[0], before.lastEventId.split(".")[0]);
    assert.match(view.log.find((entry) => entry.text.includes("could not replay")).text, /it has restarted .* cannot be known\.$/);
    say(`restarted server: reset "epoch" reported, and the new epoch is followed with no gap`);

    const summaries = named("summary").length;
    client.disconnect();
    view = client.view();
    assert.equal(view.state, "closed");
    assert.equal(named("summary").length, summaries + 1);
    await sleep(4 * server.eventMs);
    assert.equal(client.view().summary.events, view.summary.events);
    say(`Disconnect stops the stream and reports a summary (${view.summary.events} events, ${view.summary.burstEvents} in a burst)`);

    const requests = net.sent.length;
    client.connect(stream, "not the token");
    await until(() => client.view().state === "closed" && client.view().failed, 3000, "the refusal");
    assert.match(client.view().detail, /answered 401/);
    assert.equal(named("error").at(-1).final, true);
    await sleep(1300);
    assert.equal(net.sent.length, requests + 1);
    say("a wrong token is shown as 401 and is not retried");
  } catch (error) {
    // What the screen would have shown says more than the failed assertion does.
    const { rows, ...view } = client.view();
    console.error(JSON.stringify({ ...view, log: view.log.map((entry) => entry.text), rows: rows.length }, null, 2));
    throw error;
  } finally {
    client.disconnect();
    await server.stop();
  }
}

/** The latest sequence number, read from the `hello` event of a connection of the check's own. */
async function latestEvent(server) {
  const controller = new AbortController();
  try {
    const response = await fetch(`${server.url}/events`, { headers: { Authorization: `Bearer ${server.token}` }, signal: controller.signal });
    const reader = response.body.getReader();
    const parser = createSseParser();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The stream ended before its hello event.");
      for (const event of parser.push(value)) if (event.event === "hello") return JSON.parse(event.data).latest;
    }
  } finally {
    controller.abort();
  }
}

async function moreBackground(client, count, server) {
  const from = client.view().summary.inBackground;
  await until(() => client.view().summary.inBackground >= from + count, 5000 + count * server.eventMs, "events in the background");
}

// ---------------------------------------------------------------------------------------------------------------

const guard = setTimeout(() => {
  console.error("The check did not finish within 120 s.");
  process.exit(1);
}, 120_000);

try {
  checkParser();
  await checkMeasurements();
  await checkAgainst(standInServer({ eventMs: 20, keep: 100 }));
  if (existsSync(join(mobile, "spike-server.mjs"))) await checkAgainst(realServer({ eventMs: 100, keep: 30 }));
  else console.log("--  spike-server.mjs is not there, so only the stand-in server was used");
  console.log(`${passed} checks passed`);
  clearTimeout(guard);
} catch (error) {
  console.error(error);
  process.exit(1);
}
