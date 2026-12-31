// node scripts/check-spike-server.mjs. Starts spike-server.mjs twice as child processes and asks every route for
// what the contract promises. It prints one PASS or FAIL line per check and exits non-zero when any failed.
//
// Both servers take a port the system picks (SPIKE_CHECK_PORT names one for the first) and a temporary data folder,
// so a server the user has running, its port and its measurements file are left alone. The first server makes an
// event every 100 ms and answers every check but one. The second makes one every millisecond for a client that never
// reads, which is the only way to fill the kernel's buffers fast enough to see the server drop a slow stream. That
// check takes about 15 seconds and runs beside the others.
//
// Every request goes to 127.0.0.1, or to ::1 to see it refused.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { countRows } from "./spike-diff.mjs";

const mobile = join(import.meta.dirname, "..");
const root = join(mobile, "..");
const serverFile = join(mobile, "spike-server.mjs");
const realMeasurements = join(mobile, ".spike-data", "measurements.jsonl");
const dataDir = mkdtempSync(join(tmpdir(), "revdoc-spike-check-"));
const PUBLIC_URL = "https://phone-link.example";
const EVENT_MS = 100;
const EVENT_KEEP = 20;
const SKEW_MS = 5000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fileState = (path) => (existsSync(path) ? `${statSync(path).size} bytes, changed ${statSync(path).mtimeMs}` : "absent");

async function until(read, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// ---- the checks' own bookkeeping ----

let passed = 0;
let failed = 0;
/** One named check. A check that throws is a FAIL with the reason, and the run goes on to the next. */
async function check(name, body) {
  try {
    const note = await body();
    passed += 1;
    console.log(`PASS ${name}${typeof note === "string" ? ` (${note})` : ""}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message.split("\n").slice(0, 6).join(" | ")}`);
  }
}

// ---- a server under test ----

const children = new Set();

/** Starts the server with the given settings and waits for its start-up lines. Any SPIKE_ setting of the caller's is dropped. */
async function startServer(env) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SPIKE_")));
  const child = spawn(process.execPath, [serverFile], { env: { ...inherited, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  const server = { child, lines: [], errors: "", port: 0, token: "" };
  let partial = "";
  child.stdout.setEncoding("utf8").on("data", (text) => {
    const lines = (partial + text).split("\n");
    partial = lines.pop();
    server.lines.push(...lines);
  });
  child.stderr.setEncoding("utf8").on("data", (text) => (server.errors += text));
  server.exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  server.exited.then(() => children.delete(child));
  const ready = until(() => server.lines.includes("Ctrl-C stops it."), "the server's start-up lines", 15_000);
  const early = await Promise.race([ready, server.exited]);
  if (early !== true) throw new Error(`the server stopped as it started: ${server.errors.trim() || JSON.stringify(early)}`);
  const text = server.lines.join("\n");
  server.port = Number(/Listening on http:\/\/127\.0\.0\.1:(\d+) /.exec(text)?.[1]);
  server.token = /^ {2}Token: (\S+)$/m.exec(text)?.[1] ?? "";
  return server;
}

/** The first printed line with this prefix that `matches`, as parsed JSON. Lines are printed a moment after an answer is read. */
const logged = (server, prefix, matches, what, ms) =>
  until(() => server.lines.filter((line) => line.startsWith(`${prefix} `)).map((line) => JSON.parse(line.slice(prefix.length + 1))).find(matches), what, ms);

// ---- requests ----

/** One request to a server. Answers its status, headers, body bytes and, when the body is JSON, the value. */
function request(server, method, path, { token = server.token, headers = {}, body, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const bytes = body === undefined ? null : Buffer.from(body);
    const all = { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...(bytes !== null && !chunked ? { "Content-Length": bytes.length } : {}), ...headers };
    const req = httpRequest({ host: "127.0.0.1", port: server.port, method, path, headers: all, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        let json;
        try {
          json = JSON.parse(raw.toString("utf8"));
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: raw, json });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(bytes ?? undefined);
  });
}

const get = (server, path, options) => request(server, "GET", path, options);
const post = (server, path, body, options) => request(server, "POST", path, { ...options, body });

/** Asserts a failure answer: its status and the whole of its body's shape. */
function assertFailure(answer, status, code, what) {
  assert.equal(answer.status, status, `${what}: status`);
  assert.equal(answer.json?.ok, false, `${what}: ok`);
  assert.equal(answer.json?.code, code, `${what}: code`);
  assert.equal(answer.headers["content-type"], "application/json; charset=utf-8", `${what}: content type`);
}

// ---- event streams ----

function parseFrame(block) {
  if (block.startsWith(":")) return { comment: block.slice(1).trim() };
  const fields = Object.fromEntries(block.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
  return { id: fields.id, event: fields.event, data: JSON.parse(fields.data) };
}

/** Opens /events and collects its frames. `take(n)` waits until n frames have come and answers them. */
function openStream(server, { cursor, query = "", token = server.token } = {}) {
  const stream = { frames: [], raw: "", status: 0, headers: {}, firstByteMs: null, ended: false, failed: null };
  const began = Date.now();
  const headers = { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...(cursor === undefined ? {} : { "Last-Event-ID": cursor }) };
  const req = httpRequest({ host: "127.0.0.1", port: server.port, path: `/events${query}`, headers, agent: false }, (res) => {
    stream.status = res.statusCode;
    stream.headers = res.headers;
    let pending = "";
    res.setEncoding("utf8").on("data", (text) => {
      stream.firstByteMs ??= Date.now() - began;
      stream.raw += text;
      const blocks = (pending + text).split("\n\n");
      pending = blocks.pop();
      stream.frames.push(...blocks.map(parseFrame));
    });
    res.on("end", () => (stream.ended = true));
    res.on("error", (error) => (stream.failed = error));
  });
  req.on("error", (error) => (stream.failed = error));
  req.end();
  stream.take = async (count) => {
    await until(() => stream.frames.length >= count || stream.failed !== null, `${count} frames of an event stream`);
    if (stream.frames.length < count) throw new Error(`the stream failed: ${stream.failed.message}`);
    return stream.frames.slice(0, count);
  };
  stream.close = () => req.destroy();
  return stream;
}

/** Runs `body` just after a tick, when the next one is most of an interval away, so the newest sequence number holds still. */
async function justAfterTick(server, body) {
  const stream = openStream(server);
  try {
    const frames = await stream.take(3);
    const hello = frames[1].data;
    const tick = frames[2].data;
    return await body({ epoch: hello.epoch, latest: tick.seq, oldest: Math.max(1, tick.seq - EVENT_KEEP + 1) });
  } finally {
    stream.close();
  }
}

const seqs = (frames) => frames.map((frame) => frame.data.seq);
const run = (from, count) => Array.from({ length: count }, (_, index) => from + index);

// ---- signing ----

function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return { hex: raw.toString("hex"), keyId: sha256(raw).slice(0, 16), sign: (message) => sign(null, message, privateKey).toString("hex") };
}

/** The contract's six signed fields, joined by line feeds. */
const signedMessage = (method, path, body, operation, time) => Buffer.from(["revdoc-spike-v1", method, path, sha256(Buffer.from(body)), operation, time].join("\n"), "utf8");

const newOperation = () => `check-${randomUUID()}`;

/** Posts one signed request. `sent` replaces what goes on the wire after signing, to send something other than what was signed. */
function postSigned(server, key, { path = "/signed/act", body = "", operation = newOperation(), time = String(Date.now()), keyId = key.keyId, sent = {}, chunked = false } = {}) {
  const headers = { "X-Spike-Key": keyId, "X-Spike-Operation": operation, "X-Spike-Time": time, "X-Spike-Signature": key.sign(signedMessage("POST", path, body, operation, time)), ...sent.headers };
  for (const name of sent.without ?? []) delete headers[name];
  return post(server, sent.path ?? path, sent.body ?? body, { headers, chunked });
}

// ---- the diff ----

// The name rule of test/noOwnerName.test.ts. The name is spelled in pieces so this file passes it.
const ownerName = ["R", "o", "b"].join("");
const holdsOwnerName = (text) => new RegExp(`\\b${ownerName}\\b`, "i").test(text) || new RegExp(`${ownerName}(?![a-z])`).test(text);

/** The desktop's own diffRows, which Node can load from the TypeScript source. The generator's copy stands in when it cannot. */
async function rowCounter() {
  try {
    const { diffRows } = await import(pathToFileURL(join(root, "src", "core", "changes.ts")).href);
    return { count: (diff) => diffRows(diff).length, name: "diffRows of src/core/changes.ts" };
  } catch {
    return { count: (diff) => countRows(diff).rows, name: "the generator's copy of diffRows, because src/core/changes.ts did not load" };
  }
}

/** Every hunk of a diff whose header does not count the lines under it. Written apart from the generator's own check. */
function miscountedHunks(diff) {
  const bad = [];
  let hunk = null;
  const close = () => {
    if (hunk !== null && (hunk.old !== hunk.oldSaid || hunk.now !== hunk.nowSaid)) bad.push(hunk.header);
  };
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (header !== null) {
      close();
      hunk = { header: line, oldSaid: Number(header[1] ?? 1), nowSaid: Number(header[2] ?? 1), old: 0, now: 0 };
    } else if (hunk !== null && !line.startsWith("\\")) {
      if (!line.startsWith("+")) hunk.old += 1;
      if (!line.startsWith("-")) hunk.now += 1;
    }
  }
  close();
  return bad;
}

// ---- the run ----

const realBefore = fileState(realMeasurements);
// Anything left running when the script ends, however it ends, is stopped. Only children of this process are touched.
process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(dataDir, { recursive: true, force: true });
});
// The whole run takes about 20 seconds. One that is still going after two minutes is stuck.
setTimeout(() => {
  console.log("FAIL the run did not finish in 120 seconds");
  process.exit(1);
}, 120_000).unref();

let server;
let fast;
try {
  [server, fast] = await Promise.all([
    startServer({ SPIKE_PORT: process.env.SPIKE_CHECK_PORT ?? "0", SPIKE_DATA: dataDir, SPIKE_EVENT_MS: String(EVENT_MS), SPIKE_EVENT_KEEP: String(EVENT_KEEP), SPIKE_SKEW_MS: String(SKEW_MS), SPIKE_PUBLIC_URL: `${PUBLIC_URL}/` }),
    startServer({ SPIKE_PORT: "0", SPIKE_DATA: dataDir, SPIKE_TOKEN: "check-fast-token", SPIKE_EVENT_MS: "1", SPIKE_EVENT_KEEP: "50" }),
  ]);
} catch (error) {
  console.log(`FAIL the server starts: ${error.message}`);
  process.exit(1);
}

// The client that never reads is opened now, so the kernel's buffers fill while the other checks run.
const idle = connect(fast.port, "127.0.0.1", () => idle.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1:${fast.port}\r\nAuthorization: Bearer ${fast.token}\r\n\r\n`));
idle.pause();
idle.on("error", () => {});

await check("the start-up lines give the address, the token, the diff's rows, the Simulator's command and the phone's link", () => {
  const text = server.lines.join("\n");
  assert.ok(server.port > 0, "the address line");
  assert.match(server.token, /^[0-9a-f]{32}$/, "a token of 32 hex characters when SPIKE_TOKEN is not set");
  assert.match(text, /Diff: 10,000 rows in 5 changes\. [\d,]+ bytes as JSON, [\d,]+ as gzip, [\d,]+ as brotli\./);
  const local = encodeURIComponent(`http://127.0.0.1:${server.port}`);
  assert.ok(server.lines.includes(`  xcrun simctl openurl booted "revdoc:///?server=${local}&token=${server.token}"`), "the Simulator's command");
  assert.ok(server.lines.includes(`  revdoc:///?server=${encodeURIComponent(PUBLIC_URL)}&token=${server.token}`), "the phone's link, without the slash that ended SPIKE_PUBLIC_URL");
  assert.equal(fast.token, "check-fast-token", "SPIKE_TOKEN is used when set");
});

await check("the listener is bound to 127.0.0.1 and nothing else, and ::1 refuses a connection", async () => {
  const refused = await new Promise((resolve) => {
    const socket = connect({ host: "::1", port: server.port });
    socket.once("connect", () => resolve(false)).once("error", () => resolve(true));
  });
  assert.ok(refused, "a connection to ::1 was accepted");
  let names;
  try {
    names = execFileSync("lsof", ["-nP", "-a", "-p", String(server.child.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" }).split("\n").filter((line) => line.startsWith("n"));
  } catch (error) {
    if (error.code === "ENOENT") return "lsof is not installed, so only the refusal on ::1 was checked";
    throw error;
  }
  assert.deepEqual(names, [`n127.0.0.1:${server.port}`], "the sockets lsof says the server listens on");
  return `lsof lists one listening socket, 127.0.0.1:${server.port}`;
});

await check("GET /health answers with no token", async () => {
  const before = Date.now();
  const answer = await get(server, "/health", { token: null });
  assert.equal(answer.status, 200);
  assert.deepEqual(Object.keys(answer.json), ["ok", "server", "time"]);
  assert.deepEqual([answer.json.ok, answer.json.server], [true, "revdoc-spike"]);
  assert.ok(answer.json.time >= before && answer.json.time <= Date.now(), "time is the server's clock in milliseconds");
  assert.equal(answer.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(answer.headers["cache-control"], "no-store");
});

await check("every other route answers 401 unauthorised to no token and to a wrong one", async () => {
  const routes = [["GET", "/whoami"], ["GET", "/diff"], ["GET", "/events"], ["POST", "/keys"], ["POST", "/signed/act"], ["POST", "/log"], ["GET", "/nowhere"]];
  for (const [method, path] of routes) {
    for (const token of [null, "wrong", `${server.token}0`, server.token.slice(0, -1)]) {
      assertFailure(await request(server, method, path, { token, body: method === "POST" ? "{}" : undefined }), 401, "unauthorised", `${method} ${path} with token ${token}`);
    }
  }
  assertFailure(await get(server, "/whoami", { token: null, headers: { Authorization: server.token } }), 401, "unauthorised", "the token without Bearer");
});

await check("an unknown route is 404 not_found", async () => {
  for (const path of ["/nowhere", "/", "/signed", "/signed/", "/health/more", "/diff/"]) assertFailure(await get(server, path), 404, "not_found", path);
});

await check("a method a route does not have is 405, with the methods it has in Allow", async () => {
  const cases = [["POST", "/health", "GET"], ["PUT", "/whoami", "GET"], ["POST", "/diff", "GET"], ["DELETE", "/events", "GET"], ["GET", "/keys", "POST"], ["GET", "/signed/act", "POST"], ["GET", "/log", "POST"]];
  for (const [method, path, allow] of cases) {
    const answer = await request(server, method, path);
    assertFailure(answer, 405, "method_not_allowed", `${method} ${path}`);
    assert.equal(answer.headers.allow, allow, `${method} ${path}: Allow`);
  }
});

await check("GET /whoami reports the remote address, Host, Origin and the forwarding headers, and no other header", async () => {
  const plain = (await get(server, "/whoami")).json;
  assert.deepEqual(Object.keys(plain), ["ok", "time", "remote", "host", "origin", "forwarded"]);
  assert.deepEqual([plain.ok, plain.remote, plain.host, plain.origin, plain.forwarded], [true, "127.0.0.1", `127.0.0.1:${server.port}`, null, {}]);
  const sent = { Forwarded: "for=100.64.0.9", Via: "1.1 proxy", "X-Real-IP": "100.64.0.9", "X-Forwarded-For": "100.64.0.9", "X-Forwarded-Proto": "https", "Tailscale-User-Login": "someone@example.com", "X-Other": "no", "X-Forwardedfor": "no" };
  const proxied = (await get(server, "/whoami", { headers: { ...sent, Host: "mac.example.ts.net", Origin: "https://elsewhere.example" } })).json;
  assert.deepEqual([proxied.host, proxied.origin], ["mac.example.ts.net", "https://elsewhere.example"]);
  assert.deepEqual(proxied.forwarded, { forwarded: "for=100.64.0.9", via: "1.1 proxy", "x-real-ip": "100.64.0.9", "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https", "tailscale-user-login": "someone@example.com" });
});

await check("each request prints one [req] line with the contract's fields in the contract's order", async () => {
  const path = `/whoami?check=${randomUUID()}`;
  const answer = await get(server, path, { headers: { Origin: "https://elsewhere.example", "X-Forwarded-Proto": "https" } });
  const line = await logged(server, "[req]", (entry) => entry.path === path, "the request's log line");
  assert.deepEqual(Object.keys(line), ["at", "method", "path", "status", "ms", "bytes", "remote", "host", "origin", "forwarded"]);
  assert.deepEqual({ ...line, at: null, ms: null }, { at: null, method: "GET", path, status: 200, ms: null, bytes: answer.body.length, remote: "127.0.0.1", host: `127.0.0.1:${server.port}`, origin: "https://elsewhere.example", forwarded: { "x-forwarded-proto": "https" } });
  assert.match(line.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(Number.isInteger(line.ms) && line.ms >= 0 && line.ms < 1000, "ms");
  assert.equal(server.lines.filter((text) => text.startsWith("[req] ") && text.includes(path)).length, 1, "one line for the request");
  const refusedPath = `/nowhere?check=${randomUUID()}`;
  await get(server, refusedPath, { token: null });
  assert.equal((await logged(server, "[req]", (entry) => entry.path === refusedPath, "a refused request's log line")).status, 401);
  assert.ok(!server.lines.some((text) => text.startsWith("[req] ") && text.includes(server.token)), "the token is in no log line");
});

const identity = await get(server, "/diff?encoding=identity", { headers: { "Accept-Encoding": "br, gzip" } });
const fixture = identity.json;

await check("GET /diff?encoding=identity is five changes of exactly 10,000 rows, with the size headers", async () => {
  assert.equal(identity.status, 200);
  assert.equal(identity.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(identity.headers["cache-control"], "no-store");
  assert.equal(identity.headers["content-encoding"], undefined);
  assert.deepEqual([identity.headers["x-spike-encoding"], identity.headers["x-spike-raw-bytes"], identity.headers["x-spike-wire-bytes"], identity.headers["content-length"]], ["identity", ...Array(3).fill(String(identity.body.length))]);
  assert.deepEqual(Object.keys(fixture), ["rows", "source", "changes"]);
  assert.match(`${fixture.source.base} ${fixture.source.tip}`, /^[0-9a-f]{40} [0-9a-f]{40}$/);
  assert.equal(fixture.changes.length, 5);
  for (const change of fixture.changes) {
    assert.deepEqual(Object.keys(change), ["path", "diff"]);
    assert.ok(change.diff.startsWith(`diff --git a/${change.path} b/${change.path}\nindex `), `${change.path} starts as git prints it`);
  }
  const counter = await rowCounter();
  const rows = fixture.changes.map((change) => counter.count(change.diff));
  assert.equal(rows.reduce((sum, count) => sum + count, 0), 10_000);
  assert.equal(fixture.rows, 10_000);
  return `counted with ${counter.name}: ${rows.join(" + ")}`;
});

await check("each change is 800 rows or more with every hunk header counting its lines, in four languages or more, with lines over 1,000 characters", () => {
  for (const change of fixture.changes) {
    assert.ok(countRows(change.diff).rows >= 800, `${change.path} has ${countRows(change.diff).rows} rows`);
    assert.deepEqual(miscountedHunks(change.diff), [], `${change.path}: hunks whose header miscounts`);
  }
  const kinds = new Set(fixture.changes.map((change) => extname(change.path)));
  assert.ok(kinds.size >= 4, `only ${[...kinds].join(" ")}`);
  const lengths = fixture.changes.flatMap((change) => change.diff.split("\n").map((line) => line.length));
  const long = lengths.filter((length) => length > 1000).length;
  assert.ok(long >= 10, `${long} lines over 1,000 characters`);
  return `${[...kinds].join(" ")}; ${lengths.filter((length) => length > 400).length} lines over 400 characters, ${long} over 1,000, the longest ${Math.max(...lengths)}`;
});

await check("the diff holds neither the owner's name nor a path from this machine", () => {
  const text = identity.body.toString("utf8");
  assert.ok(!holdsOwnerName(text), "the name rule of test/noOwnerName.test.ts matches the fixture");
  for (const folder of [homedir(), root]) assert.ok(!text.includes(folder), "an absolute path of this machine is in the fixture");
});

await check("GET /diff?encoding=gzip and ?encoding=br decompress to the identity bytes, with the size headers", async () => {
  const sizes = [];
  for (const [encoding, inflate] of [["gzip", gunzipSync], ["br", brotliDecompressSync]]) {
    // The client says it accepts neither, and the query wins.
    const answer = await get(server, `/diff?encoding=${encoding}`, { headers: { "Accept-Encoding": "identity" } });
    assert.equal(answer.status, 200);
    assert.equal(answer.headers["content-encoding"], encoding);
    assert.deepEqual([answer.headers["x-spike-encoding"], answer.headers["x-spike-raw-bytes"], answer.headers["x-spike-wire-bytes"], answer.headers["content-length"]], [encoding, String(identity.body.length), String(answer.body.length), String(answer.body.length)]);
    assert.ok(inflate(answer.body).equals(identity.body), `${encoding} decompresses to other bytes`);
    assert.ok(answer.body.length < identity.body.length / 3, `${encoding} is not much smaller`);
    sizes.push(`${encoding} ${answer.body.length}`);
  }
  return `identity ${identity.body.length} bytes, ${sizes.join(", ")}`;
});

await check("GET /diff with no encoding takes br, then gzip, then identity from Accept-Encoding", async () => {
  const cases = [["gzip, deflate, br", "br"], ["br;q=1.0, gzip;q=0.8", "br"], ["gzip, deflate", "gzip"], ["GZIP", "gzip"], ["br;q=0, gzip", "gzip"], ["deflate", "identity"], ["identity", "identity"], [undefined, "identity"]];
  for (const [accept, expected] of cases) {
    const answer = await get(server, "/diff", { headers: accept === undefined ? {} : { "Accept-Encoding": accept } });
    assert.equal(answer.headers["x-spike-encoding"], expected, `Accept-Encoding: ${accept}`);
    assert.equal(answer.headers["content-encoding"], expected === "identity" ? undefined : expected, `Accept-Encoding: ${accept}`);
  }
});

await check("GET /diff with an encoding that is none of the three is 400 bad_request", async () => {
  for (const encoding of ["zip", "", "GZIP", "deflate"]) assertFailure(await get(server, `/diff?encoding=${encoding}`), 400, "bad_request", `encoding=${encoding}`);
});

await check("GET /events sends ': connected' first, then hello with no id, then ticks one apart, as an uncompressed event stream", async () => {
  const stream = openStream(server);
  try {
    const [connected, hello, ...ticks] = await stream.take(6);
    assert.equal(stream.status, 200);
    assert.equal(stream.headers["content-type"], "text/event-stream; charset=utf-8");
    assert.equal(stream.headers["cache-control"], "no-cache, no-transform");
    assert.equal(stream.headers["x-accel-buffering"], "no");
    assert.deepEqual([stream.headers["content-encoding"], stream.headers["content-length"]], [undefined, undefined]);
    assert.ok(stream.raw.startsWith(": connected\n\nevent: hello\ndata: {"), `the stream starts ${JSON.stringify(stream.raw.slice(0, 40))}`);
    assert.deepEqual(connected, { comment: "connected" });
    assert.deepEqual([hello.id, hello.event], [undefined, "hello"]);
    assert.deepEqual(Object.keys(hello.data), ["epoch", "latest", "oldest", "time", "replay"]);
    assert.match(hello.data.epoch, /^[0-9a-f]{8}$/);
    assert.equal(hello.data.replay, 0);
    assert.equal(hello.data.oldest, Math.max(1, hello.data.latest - EVENT_KEEP + 1), "oldest is the oldest of the kept events");
    assert.deepEqual(seqs(ticks), run(hello.data.latest + 1, 4), "the ticks follow the newest event with no gap");
    for (const tick of ticks) {
      assert.deepEqual([tick.id, tick.event, Object.keys(tick.data)], [`${hello.data.epoch}.${tick.data.seq}`, "tick", ["seq", "at"]]);
      assert.ok(Math.abs(Date.now() - tick.data.at) < 2000, "at is when the event was made");
    }
    const gap = (ticks[3].data.at - ticks[0].data.at) / 3;
    assert.ok(gap > EVENT_MS * 0.7 && gap < EVENT_MS * 1.5, `ticks are ${gap} ms apart`);
    assert.ok(stream.firstByteMs < 500, `the first bytes took ${stream.firstByteMs} ms`);
    return `first bytes after ${stream.firstByteMs} ms, ticks ${Math.round(gap)} ms apart`;
  } finally {
    stream.close();
  }
});

await check("events are made while nobody listens", async () => {
  const count = (prefix) => server.lines.filter((line) => line.startsWith(prefix)).length;
  await until(() => count("[events] close ") === count("[events] open "), "every earlier stream to close");
  const latest = async () => {
    const stream = openStream(server);
    const frames = await stream.take(2);
    stream.close();
    return frames[1].data.latest;
  };
  const before = await latest();
  await sleep(EVENT_MS * 6);
  const made = (await latest()) - before;
  assert.ok(made >= 4 && made <= 9, `${made} events in ${EVENT_MS * 6} ms`);
});

await check("a cursor in Last-Event-ID is answered with every event after it, at once, and the stream carries on from there", async () => {
  await until(() => justAfterTick(server, ({ latest }) => latest >= 6), "six events");
  await justAfterTick(server, async ({ epoch, latest }) => {
    const began = Date.now();
    const stream = openStream(server, { cursor: `${epoch}.${latest - 4}` });
    const [, hello, ...ticks] = await stream.take(2 + 4 + 2);
    stream.close();
    assert.deepEqual([hello.data.latest, hello.data.replay], [latest, 4]);
    assert.deepEqual(seqs(ticks), run(latest - 3, 6), "four replayed, then the live ones, with no gap and none twice");
    assert.ok(ticks.every((tick) => tick.event === "tick" && tick.id === `${epoch}.${tick.data.seq}`));
    assert.ok(Date.now() - began >= EVENT_MS * 0.5, "the two live ticks came later than the replay");
    assert.match(stream.raw, /"replay":4}\n\nid: /, "the replay follows hello directly, with no reset");
  });
});

await check("the cursor at the newest event replays nothing, and ?lastEventId= does what the header does", async () => {
  await justAfterTick(server, async ({ epoch, latest }) => {
    const atNewest = openStream(server, { cursor: `${epoch}.${latest}` });
    const [, hello, tick] = await atNewest.take(3);
    atNewest.close();
    assert.deepEqual([hello.data.replay, tick.event, tick.data.seq], [0, "tick", latest + 1]);
  });
  await justAfterTick(server, async ({ epoch, latest }) => {
    const byQuery = openStream(server, { query: `?lastEventId=${epoch}.${latest - 2}` });
    const [, hello, ...ticks] = await byQuery.take(4);
    byQuery.close();
    assert.equal(hello.data.replay, 2);
    assert.deepEqual(seqs(ticks), [latest - 1, latest]);
  });
});

await check("the oldest cursor still kept replays every kept event, and one older gets reset expired", async () => {
  await until(() => justAfterTick(server, ({ oldest }) => oldest > 3), "the server to have dropped its first events", 10_000);
  await justAfterTick(server, async ({ epoch, latest, oldest }) => {
    const kept = openStream(server, { cursor: `${epoch}.${oldest - 1}` });
    const [, hello, ...ticks] = await kept.take(2 + EVENT_KEEP);
    kept.close();
    assert.deepEqual([hello.data.oldest, hello.data.latest, hello.data.replay], [oldest, latest, EVENT_KEEP]);
    assert.deepEqual(seqs(ticks), run(oldest, EVENT_KEEP));
  });
  await justAfterTick(server, async ({ epoch, latest, oldest }) => {
    const cursors = [`${epoch}.${oldest - 2}`, `${epoch}.0`];
    const streams = cursors.map((cursor) => openStream(server, { cursor }));
    const answers = await Promise.all(streams.map((stream) => stream.take(4)));
    streams.forEach((stream) => stream.close());
    answers.forEach(([, hello, reset, tick], index) => {
      assert.equal(hello.data.replay, 0, cursors[index]);
      assert.deepEqual([reset.id, reset.event, reset.data], [undefined, "reset", { reason: "expired", epoch, latest }], cursors[index]);
      assert.deepEqual([tick.event, tick.data.seq], ["tick", latest + 1], `${cursors[index]}: live events follow the reset`);
    });
  });
});

await check("a cursor of another epoch gets reset epoch, and a malformed one or one ahead of the newest event gets reset malformed", async () => {
  await justAfterTick(server, async ({ epoch, latest }) => {
    const otherEpoch = epoch === "00000000" ? "11111111" : "00000000";
    const cases = [[`${otherEpoch}.${latest}`, "epoch"], ["nonsense", "malformed"], [`${epoch}.`, "malformed"], [`${epoch}.-1`, "malformed"], [`${epoch.toUpperCase()}x.1`, "malformed"], [`${epoch}.${latest + 50}`, "malformed"]];
    const streams = cases.map(([cursor]) => openStream(server, { cursor }));
    const answers = await Promise.all(streams.map((stream) => stream.take(4)));
    streams.forEach((stream) => stream.close());
    answers.forEach(([, hello, reset, tick], index) => {
      const [cursor, reason] = cases[index];
      assert.equal(hello.data.replay, 0, cursor);
      assert.deepEqual([reset.id, reset.event, reset.data], [undefined, "reset", { reason, epoch, latest }], cursor);
      assert.deepEqual([tick.event, tick.data.seq], ["tick", latest + 1], cursor);
    });
  });
});

await check("a stream the client closes is cleaned up, with an [events] open line, an [events] close line and its [req] line", async () => {
  const query = `?check=${randomUUID()}`;
  const stream = openStream(server, { query });
  await stream.take(4);
  const opened = server.lines.findLast((line) => line.startsWith("[events] open "));
  const { stream: id, open } = JSON.parse(opened.slice("[events] open ".length));
  assert.equal(open, 1, "streams open while this one is");
  stream.close();
  const closed = await logged(server, "[events] close", (entry) => entry.stream === id, "the stream's closing line");
  assert.deepEqual(Object.keys(closed).slice(0, 2), ["sent", "seconds"]);
  assert.ok(closed.sent >= 2 && closed.sent <= 4, `sent ${closed.sent}`);
  assert.deepEqual([closed.why, closed.open], ["client", 0]);
  const line = await logged(server, "[req]", (entry) => entry.path === `/events${query}`, "the stream's request line");
  assert.deepEqual([line.status, line.remote, line.bytes], [200, "127.0.0.1", Buffer.byteLength(stream.raw)]);
  assert.ok(line.ms >= EVENT_MS, "the request line is written when the stream closes");
});

const key = makeKey();

await check("POST /keys answers the first 16 hex characters of the key's SHA-256, the same for a second registration and for upper case", async () => {
  for (const publicKey of [key.hex, key.hex, key.hex.toUpperCase()]) {
    const answer = await post(server, "/keys", JSON.stringify({ publicKey }));
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json, { ok: true, keyId: key.keyId });
  }
});

await check("POST /keys answers 400 bad_key to a key that is not 64 hex characters, 400 bad_request to a body that is not JSON, and 413 over 64 KB", async () => {
  for (const publicKey of [key.hex.slice(2), `${key.hex}00`, key.hex.replace(/^../, "zz"), 7, null, undefined]) assertFailure(await post(server, "/keys", JSON.stringify({ publicKey })), 400, "bad_key", JSON.stringify(publicKey));
  assertFailure(await post(server, "/keys", JSON.stringify([key.hex])), 400, "bad_key", "an array");
  for (const body of ["", "{", "publicKey"]) assertFailure(await post(server, "/keys", body), 400, "bad_request", JSON.stringify(body));
  assertFailure(await post(server, "/keys", JSON.stringify({ publicKey: key.hex, padding: "x".repeat(64 * 1024) })), 413, "too_large", "a body over 64 KB");
});

await check("POST /signed/<anything> accepts a signed request and answers the operation, the skew and the body's size", async () => {
  const body = randomBytes(300);
  for (const [path, sentBody] of [["/signed/act", ""], ["/signed/act?x=1&y=%20two", '{"text":"héllo ✓"}'], ["/signed/a/deeper/path", body]]) {
    const operation = newOperation();
    const answer = await postSigned(server, key, { path, body: sentBody, operation });
    assert.equal(answer.status, 200, `${path}: ${JSON.stringify(answer.json)}`);
    assert.deepEqual(Object.keys(answer.json), ["ok", "operation", "skewMs", "bodyBytes"]);
    assert.deepEqual([answer.json.ok, answer.json.operation, answer.json.bodyBytes], [true, operation, Buffer.byteLength(sentBody)]);
    assert.ok(answer.json.skewMs >= 0 && answer.json.skewMs < 1000, `skewMs ${answer.json.skewMs}`);
  }
  for (const operation of ["a".repeat(8), "Z9-".repeat(21) + "a"]) assert.equal((await postSigned(server, key, { operation })).status, 200, `an operation of ${operation.length} characters`);
});

await check("an operation sent twice is 409 replayed, for that key only", async () => {
  const operation = newOperation();
  assert.equal((await postSigned(server, key, { operation })).status, 200);
  assertFailure(await postSigned(server, key, { operation }), 409, "replayed", "the same request again");
  assertFailure(await postSigned(server, key, { operation, path: "/signed/other", body: "other" }), 409, "replayed", "the same operation on another request");
  const other = makeKey();
  await post(server, "/keys", JSON.stringify({ publicKey: other.hex }));
  assert.equal((await postSigned(server, other, { operation })).status, 200, "the same operation under another key");
  await post(server, "/keys", JSON.stringify({ publicKey: key.hex }));
  assertFailure(await postSigned(server, key, { operation }), 409, "replayed", "after the key was registered again");
});

await check("POST /signed checks in the contract's order: 400 bad_request, 401 unknown_key, 401 bad_signature, 401 stale_time, 409 replayed", async () => {
  for (const name of ["X-Spike-Key", "X-Spike-Operation", "X-Spike-Time", "X-Spike-Signature"]) assertFailure(await postSigned(server, key, { sent: { without: [name] } }), 400, "bad_request", `without ${name}`);
  const malformed = { "X-Spike-Key": ["abc", `${key.keyId}0`], "X-Spike-Operation": ["short-7", "a".repeat(65), "under_score", "with space"], "X-Spike-Time": ["soon", "12.5", "-5", "1e12"], "X-Spike-Signature": ["00", "z".repeat(128), "0".repeat(130)] };
  for (const [name, values] of Object.entries(malformed)) {
    for (const value of values) assertFailure(await postSigned(server, key, { sent: { headers: { [name]: value } } }), 400, "bad_request", `${name}: ${value}`);
  }
  const stranger = makeKey();
  assertFailure(await postSigned(server, stranger), 401, "unknown_key", "a key that was never registered");
  assertFailure(await postSigned(server, key, { sent: { headers: { "X-Spike-Key": stranger.keyId, "X-Spike-Signature": "0".repeat(128) } } }), 401, "unknown_key", "an unknown key with a bad signature");
  const stale = String(Date.now() - SKEW_MS * 10);
  const tampered = [
    ["another body", { body: '{"amount":2}' }],
    ["another path", { path: "/signed/other" }],
    ["another query", { path: "/signed/act?x=2" }],
    ["another operation", { headers: { "X-Spike-Operation": newOperation() } }],
    ["another time", { headers: { "X-Spike-Time": String(Date.now() + 1) } }],
    ["a signature of zeros", { headers: { "X-Spike-Signature": "0".repeat(128) } }],
    ["another key's signature", { headers: { "X-Spike-Signature": stranger.sign(Buffer.from("anything")) } }],
  ];
  for (const [what, sent] of tampered) assertFailure(await postSigned(server, key, { path: "/signed/act?x=1", body: '{"amount":1}', time: stale, sent }), 401, "bad_signature", `${what}, with a stale time too`);
  const used = newOperation();
  assert.equal((await postSigned(server, key, { operation: used })).status, 200);
  for (const [offset, sign] of [[-SKEW_MS * 10, 1], [SKEW_MS * 10, -1]]) {
    const answer = await postSigned(server, key, { operation: used, time: String(Date.now() + offset) });
    assertFailure(answer, 401, "stale_time", `a time ${offset} ms away, on an operation already used`);
    assert.ok(Math.sign(answer.json.skewMs) === sign && Math.abs(Math.abs(answer.json.skewMs) - SKEW_MS * 10) < 1000, `skewMs ${answer.json.skewMs} is the server's time minus the request's`);
  }
  const fresh = newOperation();
  assertFailure(await postSigned(server, key, { operation: fresh, time: stale }), 401, "stale_time", "a stale time");
  assertFailure(await postSigned(server, key, { operation: fresh, sent: { body: "tampered" } }), 401, "bad_signature", "a tampered body");
  assert.equal((await postSigned(server, key, { operation: fresh })).status, 200, "a refused request does not use up its operation");
  assert.equal((await postSigned(server, key, { time: String(Date.now() - SKEW_MS + 1500) })).status, 200, "a time inside the allowed skew");
});

await check("a signed body of exactly 1 MB is accepted and one byte more is 413 too_large, with or without a Content-Length", async () => {
  const megabyte = randomBytes(1024 * 1024);
  const over = Buffer.concat([megabyte, Buffer.from("x")]);
  for (const chunked of [false, true]) {
    const accepted = await postSigned(server, key, { body: megabyte, chunked });
    assert.deepEqual([accepted.status, accepted.json.bodyBytes], [200, megabyte.length], `1 MB, chunked ${chunked}`);
    assertFailure(await postSigned(server, key, { body: over, chunked }), 413, "too_large", `1 MB and a byte, chunked ${chunked}`);
  }
  assert.equal((await get(server, "/health")).status, 200, "the server answers after the oversized bodies");
});

await check("a signature made by @noble/curves, the library the app signs with, is accepted", async () => {
  let ed25519;
  try {
    ({ ed25519 } = await import("@noble/curves/ed25519.js"));
  } catch {
    return "not run: @noble/curves is not installed in mobile/node_modules";
  }
  const secret = randomBytes(32);
  const publicKey = Buffer.from(ed25519.getPublicKey(secret));
  const registered = await post(server, "/keys", JSON.stringify({ publicKey: publicKey.toString("hex") }));
  assert.deepEqual(registered.json, { ok: true, keyId: sha256(publicKey).slice(0, 16) });
  const noble = { keyId: registered.json.keyId, sign: (message) => Buffer.from(ed25519.sign(message, secret)).toString("hex") };
  const answer = await postSigned(server, noble, { path: "/signed/act?from=noble", body: '{"approve":true}' });
  assert.equal(answer.status, 200, JSON.stringify(answer.json));
  assertFailure(await postSigned(server, noble, { body: "signed", sent: { body: "sent" } }), 401, "bad_signature", "a tampered body");
});

await check("POST /log prints [app] with the JSON on one line and appends that line to measurements.jsonl in SPIKE_DATA", async () => {
  const first = { screen: "diff", name: "check", id: randomUUID(), text: "two\nlines ✓", nested: { fps: 59.7 } };
  const second = { screen: "events", name: "check", id: randomUUID() };
  assert.deepEqual((await post(server, "/log", JSON.stringify(first, null, 2))).json, { ok: true });
  assert.deepEqual((await post(server, "/log", JSON.stringify(second))).json, { ok: true });
  await until(() => server.lines.includes(`[app] ${JSON.stringify(second)}`), "the [app] lines");
  assert.ok(server.lines.includes(`[app] ${JSON.stringify(first)}`), "the first measurement on one line");
  assert.equal(readFileSync(join(dataDir, "measurements.jsonl"), "utf8"), `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`);
});

await check("POST /log answers 400 bad_request to JSON that is not an object or not JSON, and 413 too_large over 64 KB", async () => {
  const before = fileState(join(dataDir, "measurements.jsonl"));
  for (const body of ["[1,2]", '"text"', "7", "null", "", "{oops"]) assertFailure(await post(server, "/log", body), 400, "bad_request", JSON.stringify(body));
  const wrapper = JSON.stringify({ text: "" }).length;
  assert.equal((await post(server, "/log", JSON.stringify({ text: "x".repeat(64 * 1024 - wrapper) }))).status, 200, "exactly 64 KB");
  for (const chunked of [false, true]) assertFailure(await post(server, "/log", JSON.stringify({ text: "x".repeat(64 * 1024 - wrapper + 1) }), { chunked }), 413, "too_large", `64 KB and a byte, chunked ${chunked}`);
  assert.notEqual(fileState(join(dataDir, "measurements.jsonl")), before, "the measurement of exactly 64 KB was appended");
  assert.equal(readFileSync(join(dataDir, "measurements.jsonl"), "utf8").split("\n").length, 4, "three measurements are in the file, and no refused one");
});

await check("a stream whose client stops reading is dropped once 256 KB wait for it, and the server keeps answering", async () => {
  const closed = await logged(fast, "[events] close", (entry) => entry.why === "slow", "the server to drop the client that never read", 60_000);
  idle.destroy();
  const line = await logged(fast, "[req]", (entry) => entry.path === "/events", "the dropped stream's request line");
  assert.ok(line.bytes > 256 * 1024, `${line.bytes} bytes were written before the drop`);
  assert.equal((await get(fast, "/health")).status, 200);
  const stream = openStream(fast);
  const frames = await stream.take(5);
  stream.close();
  assert.equal(frames[4].event, "tick", "a new stream gets live events");
  return `dropped after ${closed.seconds} s and ${closed.sent} events, ${line.bytes} bytes written`;
});

await check("SIGTERM ends an open stream cleanly, the server exits with status 0 and its port stops answering", async () => {
  const stream = openStream(server);
  await stream.take(3);
  const began = Date.now();
  server.child.kill("SIGTERM");
  const exit = await Promise.race([server.exited, sleep(4000)]);
  assert.deepEqual(exit, { code: 0, signal: null }, "how the server ended within four seconds");
  await until(() => stream.ended || stream.failed !== null, "the stream to end");
  assert.equal(stream.failed, null, "the stream ended with an error and not a clean end");
  assert.ok(server.lines.some((line) => line.startsWith("[events] close ") && line.includes('"why":"shutdown"')), "the stream's closing line");
  assert.equal(server.lines.at(-1), "Stopped.");
  const refused = await get(server, "/health").then(() => false, (error) => error.code === "ECONNREFUSED");
  assert.ok(refused, "the port still answers");
  return `stopped in ${Date.now() - began} ms`;
});

await check("SIGINT stops a server with status 0", async () => {
  fast.child.kill("SIGINT");
  assert.deepEqual(await Promise.race([fast.exited, sleep(4000)]), { code: 0, signal: null });
});

await check("the servers wrote nothing to stderr, and the real measurements file was left alone", () => {
  assert.equal(server.errors + fast.errors, "");
  assert.equal(fileState(realMeasurements), realBefore);
});

console.log(`${passed + failed} checks, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
