// node spike-server.mjs, or npm run spike:server. The test server for the phone spike (milestone 1 of
// docs/v2/mobile-v1-plan.md). The app's three spike screens talk to it to find out whether a 10,000-row diff scrolls
// well, whether an event stream survives Tailscale Serve, and whether a key behind Face ID can sign a request that
// Node accepts. It is deleted with the rest of the spike once the phone has been measured.
//
// It serves made-up data and one fixture: real diffs from this repository's history, which scripts/spike-diff.mjs
// builds on the first start. It never opens the review database, and it reads and writes nothing outside its data
// folder. It listens on 127.0.0.1 only. To reach it from a phone the user points Tailscale Serve at that address by
// hand and gives the address Tailscale shows as SPIKE_PUBLIC_URL; the server itself never runs or asks Tailscale.
//
// Settings, all optional, read from the environment:
//   SPIKE_PORT        8787               Port. 0 takes any free port.
//   SPIKE_TOKEN       32 random hex      Bearer token, printed at start.
//   SPIKE_EVENT_MS    1000               Time between events.
//   SPIKE_EVENT_KEEP  600                How many past events a stream that connects again can be sent.
//   SPIKE_SKEW_MS     300000             How far a signed request's time may be from the server's.
//   SPIKE_DATA        .spike-data here   Folder of diff.json and measurements.jsonl.
//   SPIKE_PUBLIC_URL  none               The address the phone uses. It only adds the phone's link to the start-up lines.
//
// Routes. All but /health need "Authorization: Bearer <token>". A failure is {"ok":false,"code":"..."}.
//   GET  /health        Says the server is up. No token.
//   GET  /whoami        What the server saw of the request: remote address, Host, Origin, forwarding headers.
//   GET  /diff          The fixture. ?encoding=identity|gzip|br, or the best of Accept-Encoding.
//   GET  /events        A server-sent event stream: one tick each SPIKE_EVENT_MS, replayed from Last-Event-ID
//                       (or ?lastEventId=) when the cursor is still kept, and a reset event when it is not.
//   POST /keys          Registers a raw Ed25519 public key, as pairing will. Answers its key id.
//   POST /signed/<any>  Checks a signed request: key, signature, time, and that the operation is new for the key.
//   POST /log           Prints a measurement from the app and appends it to measurements.jsonl.
//
// What it prints, one line each, so a Tailscale test can be read from the terminal:
//   [req] {...}           Every request, when its response ends. `forwarded` is what a proxy added on the way.
//   [events] open {...}   An event stream connected: its cursor, how much was replayed, how many are open.
//   [events] close {...}  It ended: events sent, seconds open, and who ended it (client, slow or shutdown).
//   [app] {...}           A measurement the app posted to /log.
//
// node scripts/check-spike-server.mjs starts a copy on another port and checks every route against the contract.
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import { countRows, shownPath, writeDiffFixture } from "./scripts/spike-diff.mjs";

// Tailscale Serve is a proxy on this Mac, so it reaches this address too. Nothing on the network can.
const HOST = "127.0.0.1";
const JSON_LIMIT = 64 * 1024;
const SIGNED_LIMIT = 1024 * 1024;
// A phone that is asleep stops reading, and its events then wait in this process. This much is about an hour of them
// at the default rate. A stream with more waiting is dropped, and the phone asks for what it missed when it wakes.
const STREAM_LIMIT = 256 * 1024;

function quit(message) {
  console.error(message);
  process.exit(1);
}

// ---- settings ----

function wholeNumber(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d{1,12}$/.test(raw) || Number(raw) < min || Number(raw) > max) quit(`${name} must be a whole number from ${min} to ${max}. It is ${JSON.stringify(raw)}.`);
  return Number(raw);
}

function readToken() {
  const token = process.env.SPIKE_TOKEN || randomBytes(16).toString("hex");
  // The token travels in a header and in a link, so it is kept to characters that need no escaping in either.
  if (!/^[A-Za-z0-9._~-]+$/.test(token)) quit("SPIKE_TOKEN may hold only letters, digits and . _ ~ -");
  return token;
}

function readPublicUrl() {
  const raw = process.env.SPIKE_PUBLIC_URL;
  if (raw === undefined || raw === "") return null;
  if (!URL.canParse(raw) || !/^https?:$/.test(new URL(raw).protocol)) quit(`SPIKE_PUBLIC_URL must be an http or https address. It is ${JSON.stringify(raw)}.`);
  return raw.replace(/\/+$/, "");
}

const settings = {
  port: wholeNumber("SPIKE_PORT", 8787, 0, 65_535),
  token: readToken(),
  eventMs: wholeNumber("SPIKE_EVENT_MS", 1000, 1, 3_600_000),
  eventKeep: wholeNumber("SPIKE_EVENT_KEEP", 600, 1, 1_000_000),
  skewMs: wholeNumber("SPIKE_SKEW_MS", 300_000, 0, 86_400_000),
  dataDir: process.env.SPIKE_DATA || join(import.meta.dirname, ".spike-data"),
  publicUrl: readPublicUrl(),
};
const measurementsFile = join(settings.dataDir, "measurements.jsonl");

// ---- the diff ----

/** The fixture as the three bodies /diff can send, compressed once. Builds the file first when it is missing. */
function loadDiff() {
  const file = join(settings.dataDir, "diff.json");
  if (!existsSync(file)) {
    try {
      writeDiffFixture(settings.dataDir);
    } catch (error) {
      quit(`${shownPath(file)} is missing and could not be built: ${error.message}`);
    }
  }
  const identity = readFileSync(file);
  let fixture;
  try {
    fixture = JSON.parse(identity.toString("utf8"));
  } catch {
    quit(`${shownPath(file)} is not JSON. Delete it and start again.`);
  }
  const rows = fixture.changes.reduce((sum, change) => sum + countRows(change.diff).rows, 0);
  if (rows !== fixture.rows) quit(`${shownPath(file)} says it has ${fixture.rows} rows and has ${rows}. Delete it and start again.`);
  // The levels a host can afford on a diff it compresses as it answers, so the sizes are ones the real app will see.
  const br = brotliCompressSync(identity, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5, [zlib.BROTLI_PARAM_SIZE_HINT]: identity.length } });
  return { rows, changes: fixture.changes.length, bodies: { identity, gzip: gzipSync(identity, { level: 6 }), br } };
}

const diff = loadDiff();

// ---- answers and the request log ----

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

function sendJson(exchange, status, body, headers = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  exchange.res.writeHead(status, { ...JSON_HEADERS, "Content-Length": bytes.length, ...headers });
  exchange.res.end(bytes);
  exchange.bytes += bytes.length;
}

const fail = (exchange, status, code, more = {}, headers = {}) => sendJson(exchange, status, { ok: false, code, ...more }, headers);

/** The headers a proxy adds to say where a request came from. They are the reason the Tailscale test reads the log. */
function forwardedHeaders(req) {
  const names = Object.keys(req.headers).filter((name) => name === "forwarded" || name === "via" || name === "x-real-ip" || name.startsWith("x-forwarded-") || name.startsWith("tailscale-"));
  return Object.fromEntries(names.map((name) => [name, req.headers[name]]));
}

/** What the server saw of who sent a request. /whoami answers it and the log prints it, so the two can be compared. */
const seenFrom = (req) => ({ remote: req.socket.remoteAddress ?? null, host: req.headers.host ?? null, origin: req.headers.origin ?? null, forwarded: forwardedHeaders(req) });

function logRequest({ req, res, at, bytes, seen }) {
  // A client that went away before any answer was written has no status. It is logged as 0.
  const line = { at: new Date(at).toISOString(), method: req.method, path: req.url, status: res.headersSent ? res.statusCode : 0, ms: Date.now() - at, bytes, ...seen };
  console.log(`[req] ${JSON.stringify(line)}`);
}

// ---- reading a request ----

const digest = (bytes) => createHash("sha256").update(bytes).digest();
const tokenDigest = digest(settings.token);

function hasToken(req) {
  const match = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? "");
  // Both sides are hashed so they have one length, which the constant-time comparison needs. How long the check
  // takes then says nothing about how much of a guess was right.
  return match !== null && timingSafeEqual(digest(match[1]), tokenDigest);
}

/** The request's body, or null when it is over `limit` bytes. An oversized body is read to its end and thrown away. */
function readBody(req, limit) {
  // A body that says its size up front is refused unread. Node discards it once the answer is written.
  if (Number(req.headers["content-length"] ?? 0) > limit) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else chunks = [];
    });
    req.once("end", () => resolve(size > limit ? null : Buffer.concat(chunks)));
    req.once("close", () => reject(new Error("the client went away before its body ended")));
  });
}

/** The JSON a body holds, or undefined when it is not JSON. */
function parseJson(bytes) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// ---- GET /health, /whoami and /diff ----

const health = (exchange) => sendJson(exchange, 200, { ok: true, server: "revdoc-spike", time: Date.now() });

const whoami = (exchange) => sendJson(exchange, 200, { ok: true, time: Date.now(), ...exchange.seen });

/** Whether an Accept-Encoding header takes a coding. A coding listed with q=0 is refused. */
function accepts(header, coding) {
  return String(header ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase().split(/\s*;\s*/))
    .some(([name, ...params]) => name === coding && !params.some((param) => /^q=0(?:\.0*)?$/.test(param)));
}

/** The encoding to answer in: the one the query names, whatever the client accepts, or the smallest it accepts. Null for a name that is none of the three. */
function chooseEncoding(req, url) {
  const asked = url.searchParams.get("encoding");
  if (asked !== null) return Object.hasOwn(diff.bodies, asked) ? asked : null;
  return ["br", "gzip"].find((coding) => accepts(req.headers["accept-encoding"], coding)) ?? "identity";
}

function sendDiff(exchange, url) {
  const encoding = chooseEncoding(exchange.req, url);
  if (encoding === null) return fail(exchange, 400, "bad_request");
  const body = diff.bodies[encoding];
  exchange.res.writeHead(200, {
    ...JSON_HEADERS,
    ...(encoding === "identity" ? {} : { "Content-Encoding": encoding }),
    "Content-Length": body.length,
    Vary: "Accept-Encoding",
    "X-Spike-Encoding": encoding,
    "X-Spike-Raw-Bytes": diff.bodies.identity.length,
    "X-Spike-Wire-Bytes": body.length,
  });
  exchange.res.end(body);
  exchange.bytes += body.length;
}

// ---- GET /events ----

const epoch = randomBytes(4).toString("hex");
/** The newest events, oldest first, each with the text that goes on the wire. */
const kept = [];
let latest = 0;
const streams = new Set();
let streamsOpened = 0;

const oldestKept = () => latest - kept.length + 1;

const frame = (event, data, id) => `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** One write of text to a stream. Each event goes in a write of its own, so none is held back to share a packet. */
function writeStream(stream, text) {
  stream.exchange.res.write(text);
  stream.exchange.bytes += Buffer.byteLength(text);
}

/** Ends a stream from this side. `why` is printed when it closes. */
function dropStream(stream, why) {
  stream.why = why;
  stream.exchange.res.destroy();
}

// Events are made whether or not anyone listens, so a phone that was away can be told how much it missed.
function makeEvent() {
  latest += 1;
  const text = frame("tick", { seq: latest, at: Date.now() }, `${epoch}.${latest}`);
  kept.push({ seq: latest, text });
  if (kept.length > settings.eventKeep) kept.shift();
  for (const stream of streams) {
    if (stream.exchange.res.writableLength > STREAM_LIMIT) {
      dropStream(stream, "slow");
      continue;
    }
    writeStream(stream, text);
    stream.sent += 1;
  }
}

/** The request's cursor: the Last-Event-ID header, or ?lastEventId= for curl. Undefined when there is none. */
const cursorOf = (req, url) => req.headers["last-event-id"] || url.searchParams.get("lastEventId") || undefined;

/** What a stream that connects with `cursor` is sent first: the kept events after it, or the reason it gets a reset. */
function afterCursor(cursor) {
  if (cursor === undefined) return { replay: [] };
  const match = /^([0-9a-f]{8})\.(\d{1,15})$/.exec(cursor);
  if (match === null) return { replay: [], reset: "malformed" };
  if (match[1] !== epoch) return { replay: [], reset: "epoch" };
  const seq = Number(match[2]);
  if (seq < oldestKept() - 1) return { replay: [], reset: "expired" };
  // The contract names no reason for a cursor ahead of the newest event. No stream of this epoch gave it out, so it
  // is treated as a cursor that is not this server's.
  if (seq > latest) return { replay: [], reset: "malformed" };
  return { replay: kept.slice(seq - oldestKept() + 1) };
}

function openStream(exchange, url) {
  const { req, res } = exchange;
  const cursor = cursorOf(req, url);
  const { replay, reset } = afterCursor(cursor);
  const stream = { id: (streamsOpened += 1), exchange, sent: 0, why: "client" };
  // Without this the kernel may hold a small event back to send it with the next one.
  req.socket.setNoDelay(true);
  // "no-transform" and X-Accel-Buffering ask a proxy on the way to pass each event on as it comes.
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  // The comment goes first and alone, so the headers and a first byte leave before anything is worked out.
  writeStream(stream, ": connected\n\n");
  writeStream(stream, frame("hello", { epoch, latest, oldest: oldestKept(), time: Date.now(), replay: replay.length }));
  if (reset !== undefined) writeStream(stream, frame("reset", { reason: reset, epoch, latest }));
  if (replay.length > 0) writeStream(stream, replay.map((event) => event.text).join(""));
  stream.sent = replay.length;
  streams.add(stream);
  console.log(`[events] open ${JSON.stringify({ stream: stream.id, cursor: cursor ?? null, replay: replay.length, reset: reset ?? null, open: streams.size })}`);
  // Put before the request log's listener, so a stream's two closing lines read in order.
  res.prependOnceListener("close", () => {
    streams.delete(stream);
    console.log(`[events] close ${JSON.stringify({ sent: stream.sent, seconds: Math.round((Date.now() - exchange.at) / 100) / 10, stream: stream.id, why: stream.why, open: streams.size })}`);
  });
}

// ---- POST /keys and /signed/<anything> ----

/** Each registered key by its id: the key, and every operation it has signed since the server started. */
const keys = new Map();

async function registerKey(exchange) {
  const body = await readBody(exchange.req, JSON_LIMIT);
  if (body === null) return fail(exchange, 413, "too_large");
  const sent = parseJson(body);
  if (sent === undefined) return fail(exchange, 400, "bad_request");
  const hex = isObject(sent) ? sent.publicKey : undefined;
  if (typeof hex !== "string" || !/^[0-9a-f]{64}$/i.test(hex)) return fail(exchange, 400, "bad_key");
  const raw = Buffer.from(hex, "hex");
  const keyId = digest(raw).toString("hex").slice(0, 16);
  // A key registered twice keeps its operations. Forgetting them would let a signed request be sent again.
  if (!keys.has(keyId)) {
    try {
      keys.set(keyId, { publicKey: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" }), operations: new Set() });
    } catch {
      return fail(exchange, 400, "bad_key");
    }
  }
  sendJson(exchange, 200, { ok: true, keyId });
}

const signedHeader = (req, name) => String(req.headers[name] ?? "");

/**
 * The checks run in the contract's order: headers, key, signature, time, replay. The path is signed as it arrived,
 * so a proxy that rewrites the path or the query shows up here as bad_signature.
 */
async function checkSigned(exchange) {
  const { req } = exchange;
  const body = await readBody(req, SIGNED_LIMIT);
  if (body === null) return fail(exchange, 413, "too_large");
  const keyId = signedHeader(req, "x-spike-key").toLowerCase();
  const operation = signedHeader(req, "x-spike-operation");
  const time = signedHeader(req, "x-spike-time");
  const signature = signedHeader(req, "x-spike-signature");
  const wellFormed = /^[0-9a-f]{16}$/.test(keyId) && /^[A-Za-z0-9-]{8,64}$/.test(operation) && /^\d{1,15}$/.test(time) && /^[0-9a-f]{128}$/i.test(signature);
  if (!wellFormed) return fail(exchange, 400, "bad_request");
  const key = keys.get(keyId);
  if (key === undefined) return fail(exchange, 401, "unknown_key");
  const message = ["revdoc-spike-v1", req.method.toUpperCase(), req.url, digest(body).toString("hex"), operation, time].join("\n");
  if (!verify(null, Buffer.from(message, "utf8"), key.publicKey, Buffer.from(signature, "hex"))) return fail(exchange, 401, "bad_signature");
  const skewMs = Date.now() - Number(time);
  if (Math.abs(skewMs) > settings.skewMs) return fail(exchange, 401, "stale_time", { skewMs });
  if (key.operations.has(operation)) return fail(exchange, 409, "replayed");
  key.operations.add(operation);
  sendJson(exchange, 200, { ok: true, operation, skewMs, bodyBytes: body.length });
}

// ---- POST /log ----

async function logMeasurement(exchange) {
  const body = await readBody(exchange.req, JSON_LIMIT);
  if (body === null) return fail(exchange, 413, "too_large");
  const sent = parseJson(body);
  if (!isObject(sent)) return fail(exchange, 400, "bad_request");
  // Written out again, so one measurement is one line whatever spacing the app sent.
  const line = JSON.stringify(sent);
  console.log(`[app] ${line}`);
  appendFileSync(measurementsFile, `${line}\n`);
  sendJson(exchange, 200, { ok: true });
}

// ---- routes ----

const ROUTES = new Map([
  ["/health", { open: true, methods: { GET: health } }],
  ["/whoami", { methods: { GET: whoami } }],
  ["/diff", { methods: { GET: sendDiff } }],
  ["/events", { methods: { GET: openStream } }],
  ["/keys", { methods: { POST: registerKey } }],
  ["/log", { methods: { POST: logMeasurement } }],
]);
const SIGNED_ROUTE = { methods: { POST: checkSigned } };

const routeOf = (pathname) => ROUTES.get(pathname) ?? (/^\/signed\/./.test(pathname) ? SIGNED_ROUTE : undefined);

async function answer(exchange) {
  const { req } = exchange;
  if (!URL.canParse(req.url, "http://spike.invalid")) return fail(exchange, 400, "bad_request");
  const url = new URL(req.url, "http://spike.invalid");
  const route = routeOf(url.pathname);
  // The token is asked for before a path is called unknown, so a caller without it learns nothing about the routes.
  if (!route?.open && !hasToken(req)) return fail(exchange, 401, "unauthorised");
  if (route === undefined) return fail(exchange, 404, "not_found");
  const handler = route.methods[req.method];
  if (handler === undefined) return fail(exchange, 405, "method_not_allowed", {}, { Allow: Object.keys(route.methods).join(", ") });
  await handler(exchange, url);
}

function handle(req, res) {
  // Read now, because a socket that has closed no longer knows its remote address, and the log line is written then.
  const exchange = { req, res, at: Date.now(), bytes: 0, seen: seenFrom(req) };
  res.once("close", () => logRequest(exchange));
  // A write to a client that has gone fails here and nowhere else. The close that follows is what gets logged.
  res.on("error", () => {});
  answer(exchange).catch((error) => {
    if (res.destroyed) return;
    console.error(`[error] ${req.method} ${req.url}: ${error.stack ?? error}`);
    if (res.headersSent) res.destroy();
    else fail(exchange, 500, "server_error");
  });
}

// ---- start and stop ----

const number = (value) => value.toLocaleString("en-GB");
const appLink = (base) => `revdoc:///?server=${encodeURIComponent(base)}&token=${encodeURIComponent(settings.token)}`;

function announce(port) {
  const local = `http://${HOST}:${port}`;
  const { identity, gzip, br } = diff.bodies;
  const forPhone = settings.publicUrl === null ? ["Set SPIKE_PUBLIC_URL to the address Tailscale Serve gives this server, and the link for the phone is printed here."] : [`Open this link on the phone, which reaches the server at ${settings.publicUrl}:`, `  ${appLink(settings.publicUrl)}`];
  const lines = [
    "revdoc spike server. It serves made-up data and one diff fixture, for the phone spike only.",
    `  Listening on ${local} and on no other address.`,
    `  Token: ${settings.token}`,
    `  Diff: ${number(diff.rows)} rows in ${diff.changes} changes. ${number(identity.length)} bytes as JSON, ${number(gzip.length)} as gzip, ${number(br.length)} as brotli.`,
    `  Events: one every ${number(settings.eventMs)} ms, the last ${number(settings.eventKeep)} kept, epoch ${epoch}.`,
    `  Measurements the app posts are added to ${shownPath(measurementsFile)}.`,
    "Point the Simulator's app at it:",
    `  xcrun simctl openurl booted "${appLink(local)}"`,
    ...forPhone,
    "Ctrl-C stops it.",
  ];
  console.log(lines.join("\n"));
}

const server = createServer(handle);
// A proxy keeps its connection to this server open between requests, and Go's, which Tailscale Serve is built on,
// keeps an idle one for 90 seconds. Node's default closes it after 5, and a request the proxy sends as it closes
// fails with a 502 that would look like Tailscale's fault. So this side waits longer than the proxy does.
server.keepAliveTimeout = 120_000;
let ticker;

server.once("error", (error) => {
  quit(error.code === "EADDRINUSE" ? `Port ${settings.port} on ${HOST} is in use. Stop what holds it, or set SPIKE_PORT to another port.` : `The server could not listen on ${HOST}:${settings.port}: ${error.message}`);
});

server.listen(settings.port, HOST, () => {
  ticker = setInterval(makeEvent, settings.eventMs);
  announce(server.address().port);
});

function shutDown(signal) {
  console.log(`${signal}: ending the event streams (${streams.size} open) and closing the listener.`);
  clearInterval(ticker);
  // A stream is ended with its last chunk and then its connection, so the app reads a clean end and not a reset.
  for (const stream of streams) {
    stream.why = "shutdown";
    stream.exchange.res.end();
    stream.exchange.req.socket.end();
  }
  // Nothing calls process.exit. The process ends by itself, with status 0, once the last connection has closed and
  // printed its closing lines.
  process.once("exit", () => console.log("Stopped."));
  server.close();
  server.closeIdleConnections();
  // A request still being answered gets two seconds, and then its connection is closed under it.
  setTimeout(() => server.closeAllConnections(), 2000).unref();
}

// A second signal finds no listener and ends the process at once.
process.once("SIGINT", () => shutDown("SIGINT"));
process.once("SIGTERM", () => shutDown("SIGTERM"));
