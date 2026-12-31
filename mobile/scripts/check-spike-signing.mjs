// Checks the parts of the key screen that need no phone: `node scripts/check-spike-signing.mjs` from mobile/.
//
// 1. Signing (spike/key/signing.ts): noble's Ed25519 against a published test vector and against node:crypto.
// 2. The lock's rules (spike/key/lock.ts): the background limit and every change of state.
// 3. The test server, when spike-server.mjs exists: a signed request is accepted, the same request again is refused
//    as replayed, and a changed body is refused as badly signed.
//
// It also times key generation and signing under Node, to set beside what the phone reports.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Node warns once for each TypeScript file in a package whose package.json names no module type. That file is not
// this script's to change, so the one warning is left out and every other warning is printed as usual.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.code !== "MODULE_TYPELESS_PACKAGE_JSON") console.warn(`${warning.name}: ${warning.message}`);
});

const here = dirname(fileURLToPath(import.meta.url));
const signing = await import("../spike/key/signing.ts");
const lock = await import("../spike/key/lock.ts");

let failed = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`ok    ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const round = (value) => Math.round(value * 100) / 100;

// --- Signing ---------------------------------------------------------------------------------------------------

console.log(`\nSigning (Node ${process.version}, scalar blinding ${signing.scalarBlinding() ? "on" : "off"})`);

// RFC 8032, section 7.1, test 1: an empty message.
const vector = {
  secret: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
  publicKey: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  signature:
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
};

// The first public key of a run builds the curve's tables, so it is timed before anything else touches the curve.
let started = performance.now();
const vectorPublic = signing.publicKeyOf(signing.fromHex(vector.secret));
const firstKeyMs = performance.now() - started;
check("RFC 8032 test 1: public key", signing.toHex(vectorPublic) === vector.publicKey);
check("RFC 8032 test 1: signature", signing.toHex(signing.signBytes(signing.fromHex(vector.secret), new Uint8Array(0))) === vector.signature);

// A new key, made the way the screen makes one: 32 random bytes passed in.
const secret = new Uint8Array(crypto.randomBytes(32));
started = performance.now();
const publicKey = signing.publicKeyOf(secret);
const laterKeyMs = performance.now() - started;
const keyId = signing.keyIdOf(publicKey);
check("key ID is the first 16 hex characters of SHA-256 of the public key", keyId === crypto.createHash("sha256").update(publicKey).digest("hex").slice(0, 16));

// node:crypto takes Ed25519 keys in DER. These are the fixed bytes that go in front of the 32 raw ones.
const nodePublic = (raw) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
const nodePrivate = (raw) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), raw]), format: "der", type: "pkcs8" });

const body = JSON.stringify({ action: "approve", item: "spike", note: "signed by the check" });
const request = { keyId, method: "post", path: "/signed/act?x=1", body, operation: crypto.randomUUID(), time: String(Date.now()) };
const headers = signing.signRequest(secret, request);
const expectedMessage = ["revdoc-spike-v1", "POST", "/signed/act?x=1", crypto.createHash("sha256").update(body).digest("hex"), request.operation, request.time].join("\n");
check("the signed message is the six fields of the contract", Buffer.from(signing.signedMessage(request)).toString("utf8") === expectedMessage);
check("headers carry the key, the operation and the time", headers["X-Spike-Key"] === keyId && headers["X-Spike-Operation"] === request.operation && headers["X-Spike-Time"] === request.time);
const signature = Buffer.from(headers["X-Spike-Signature"], "hex");
check("the signature is 64 bytes in hex", signature.length === 64 && /^[0-9a-f]{128}$/.test(headers["X-Spike-Signature"]));
check("node:crypto accepts noble's signature", crypto.verify(null, Buffer.from(expectedMessage), nodePublic(publicKey), signature));
check("node:crypto refuses it for a changed body", !crypto.verify(null, Buffer.from(expectedMessage.replace(/[0-9a-f]{64}/, "0".repeat(64))), nodePublic(publicKey), signature));
check("node:crypto makes the same signature from the same key", crypto.sign(null, Buffer.from(expectedMessage), nodePrivate(secret)).equals(signature));
check("node:crypto derives the same public key", crypto.createPublicKey(nodePrivate(secret)).export({ format: "der", type: "spki" }).subarray(12).equals(Buffer.from(publicKey)));
check("a body given as bytes signs the same as text", same(signing.signRequest(secret, { ...request, body: new TextEncoder().encode(body) }), headers));
check("a key of the wrong length is refused", (() => { try { signing.signRequest(new Uint8Array(31), request); return false; } catch { return true; } })());

check("pathOf keeps the path and the query", signing.pathOf("https://machine.tailnet.ts.net:7443/signed/act?x=1") === "/signed/act?x=1");
check("pathOf of a bare host is /", signing.pathOf("http://127.0.0.1:8787") === "/");
check("spread gives the median and the ends", same(signing.spread([5, 1, 3, 2]), { medianMs: 2.5, minMs: 1, maxMs: 5 }));

const times = [];
for (let index = 0; index < 20; index += 1) {
  const next = { ...request, operation: crypto.randomUUID() };
  started = performance.now();
  signing.signRequest(secret, next);
  times.push(performance.now() - started);
}
const timing = { firstMs: round(times[0]), ...Object.fromEntries(Object.entries(signing.spread(times.slice(1))).map(([name, value]) => [name, round(value)])), count: times.length };
console.log(`time  public key, first use of the curve: ${round(firstKeyMs)} ms. A later one: ${round(laterKeyMs)} ms.`);
console.log(`time  20 signatures: ${JSON.stringify(timing)}`);

// --- The lock --------------------------------------------------------------------------------------------------

console.log("\nThe lock");

const LIMIT = 300;
const at = (state, event) => lock.step(state, event);
const app = (status, now, limitSeconds = LIMIT) => ({ type: "app", status, now, limitSeconds });
const kinds = (result) => result.effects.map((effect) => (effect.type === "read" ? `read:${effect.trigger}` : effect.type === "drop" ? `drop:${effect.because}` : effect.type));

check("under the limit the key stays", !lock.shouldDrop(1_000, 1_000 + 299_999, 300));
check("at the limit the key is dropped", lock.shouldDrop(1_000, 1_000 + 300_000, 300));
check("a limit of 10 seconds", !lock.shouldDrop(0, 9_999, 10) && lock.shouldDrop(0, 10_000, 10));
check("a clock that went backwards drops the key", lock.shouldDrop(5_000, 4_000, 300));

// Opening the app with a key stored.
let s = lock.initialLock(true);
check("with a key the app starts locked", s.phase === "locked" && s.idle === "not-read-yet");
let r = at(s, app("inactive", 0));
check("inactive before the app is active starts nothing", r.lock.phase === "locked" && r.effects.length === 0);
r = at(r.lock, app("active", 10));
check("becoming active for the first time reads the key once", r.lock.phase === "unlocking" && same(kinds(r), ["read:open"]) && r.effects[0].attempt === 1);
const reading = r.lock;
r = at(reading, app("inactive", 20));
check("inactive while the prompt shows changes nothing", same(r.lock, reading) && r.effects.length === 0);
r = at(r.lock, app("active", 30));
check("active again after the prompt starts no second read", r.lock.phase === "unlocking" && r.effects.length === 0);
r = at(r.lock, { type: "unlock" });
check("Unlock during a read starts no second read", r.lock.phase === "unlocking" && r.effects.length === 0);
r = at(r.lock, { type: "read-ok", attempt: 1 });
check("a good read unlocks", r.lock.phase === "unlocked");
const open = r.lock;

// The app switcher: inactive and back, never background.
r = at(at(open, app("inactive", 1_000)).lock, app("active", 999_999_000));
check("inactive alone never drops the key, however long", r.lock.phase === "unlocked" && r.effects.length === 0);

// Background for less than the limit.
r = at(open, app("inactive", 1_000));
r = at(r.lock, app("background", 2_000));
check("background notes the time and arms the timer", r.lock.backgroundedAt === 2_000 && same(r.effects, [{ type: "arm", ms: 300_000 }]));
const away = r.lock;
r = at(away, app("background", 50_000));
check("a second background report keeps the first time", r.lock.backgroundedAt === 2_000 && r.effects.length === 0);
r = at(at(away, app("inactive", 301_000)).lock, app("active", 301_999));
check("back before the limit: still unlocked, timer cleared", r.lock.phase === "unlocked" && r.lock.backgroundedAt === null && same(kinds(r), ["disarm"]));

// Background for longer than the limit, in an app that was suspended, so no timer ran.
r = at(at(away, app("inactive", 302_000)).lock, app("active", 302_500));
check("back after the limit: dropped, then read again", r.lock.phase === "unlocking" && same(kinds(r), ["disarm", "drop:background", "read:foreground"]));
check("the drop says how long the app was away", r.effects[1].backgroundSeconds === 300.5 && r.effects[1].limitSeconds === 300);
check("a shorter limit drops sooner", same(kinds(at(away, app("active", 12_000, 10))), ["disarm", "drop:background", "read:foreground"]));

// Background in an app that kept running, so the timer fires first.
r = at(away, { type: "timer", now: 301_000, limitSeconds: LIMIT });
check("the timer before the limit arms itself again for the rest", r.lock.phase === "unlocked" && same(r.effects, [{ type: "arm", ms: 1_000 }]));
r = at(away, { type: "timer", now: 302_000, limitSeconds: LIMIT });
check("the timer at the limit drops the key and asks nothing", r.lock.phase === "locked" && r.lock.idle === "dropped" && same(kinds(r), ["drop:background"]));
r = at(r.lock, app("active", 400_000));
check("back after the timer dropped it: one read, no second drop", r.lock.phase === "unlocking" && same(kinds(r), ["disarm", "read:foreground"]));
check("a timer left over after the return does nothing", at(open, { type: "timer", now: 999_000, limitSeconds: LIMIT }).effects.length === 0);

// A cancelled prompt.
r = at(reading, { type: "read-failed", attempt: 1 });
check("a failed read shows as failed", r.lock.phase === "failed");
const refused = r.lock;
r = at(at(refused, app("inactive", 40)).lock, app("active", 50));
check("a failed read does not ask again by itself", r.lock.phase === "failed" && r.effects.length === 0);
r = at(refused, { type: "unlock" });
check("Unlock after a failure reads again", r.lock.phase === "unlocking" && same(kinds(r), ["read:manual"]) && r.effects[0].attempt === 2);
r = at(at(refused, app("background", 60)).lock, app("active", 70));
check("coming back from the background after a failure reads again", same(kinds(r), ["disarm", "read:foreground"]));

// The app goes to the background while the prompt is showing.
r = at(at(reading, app("inactive", 20)).lock, app("background", 30));
check("background during a read gives the read up", r.lock.phase === "locked" && r.lock.idle === "interrupted" && r.lock.attempt === 2 && r.effects.length === 0);
const interrupted = r.lock;
check("the answer to a read that was given up is ignored", same(at(interrupted, { type: "read-ok", attempt: 1 }).lock, interrupted) && !lock.isCurrent(interrupted, 1));
check("so is its failure", same(at(interrupted, { type: "read-failed", attempt: 1 }).lock, interrupted));
r = at(interrupted, app("active", 5_000));
check("coming back after that reads again", r.lock.phase === "unlocking" && same(kinds(r), ["disarm", "read:foreground"]) && r.effects[1].attempt === 3);

// An app that the system starts in the background.
r = at(at(lock.initialLock(true), app("background", 0)).lock, app("active", 900_000));
check("an app started in the background reads the key when it first shows", same(kinds(r), ["disarm", "read:open"]));

// No key.
s = lock.initialLock(false);
r = at(at(at(s, app("active", 0)).lock, app("background", 10)).lock, app("active", 999_999));
check("with no key nothing is read and nothing is dropped", r.lock.phase === "none" && same(kinds(r), ["disarm"]));

// Making, locking and deleting a key.
r = at(at(s, app("active", 0)).lock, { type: "created" });
check("a new key is unlocked at once", r.lock.phase === "unlocked");
const made = r.lock;
r = at(made, { type: "lock" });
check("Lock now drops the key", r.lock.phase === "locked" && r.lock.idle === "locked-by-hand" && same(kinds(r), ["disarm", "drop:manual"]));
check("Lock now is followed by no read", at(at(r.lock, app("inactive", 5)).lock, app("active", 6)).effects.length === 0);
check("Lock now with no key in memory does nothing", at(refused, { type: "lock" }).effects.length === 0);
r = at(made, { type: "deleted" });
check("deleting leaves no key", r.lock.phase === "none" && same(kinds(r), ["disarm", "drop:deleted"]));
r = at(reading, { type: "created" });
check("a new key made during a read wins over the read", r.lock.phase === "unlocked" && !lock.isCurrent(r.lock, 1));

// What the native code says, word for word.
const kind = (text, usable = true) => lock.classifyStoreError(text, usable).kind;
check("iOS: cancelled", kind("ERR_KEY_CHAIN: User canceled the operation.") === "cancelled");
const authFailed = "Authentication failed. Provided passphrase/PIN is incorrect or there is no user authentication method configured for this device.";
check("iOS: no match", kind(authFailed, true) === "no-match");
check("iOS: nothing enrolled", kind(authFailed, false) === "not-enrolled");
check("iOS: not on screen", kind("User interaction is not allowed.") === "not-on-screen");
check("Android: cancelled", kind("Could not authenticate the user: User canceled the authentication. Cancel") === "cancelled");
check("Android: nothing enrolled", kind("Could not authenticate the user: No biometrics are currently enrolled") === "not-enrolled");
check("Android: locked out", kind("Could not authenticate the user: Lockout. Too many attempts. Try again later.") === "locked-out");
check("Android: prompt taken away", kind("Could not authenticate the user: Unknown error (code: 5). Fingerprint operation canceled.") === "interrupted");
check("anything else is shown as it is", kind("I/O error.") === "other" && lock.classifyStoreError("I/O error.", true).detail === "I/O error.");
check("LocalAuthentication: no match", lock.classifyLocalAuthentication("authentication_failed").kind === "no-match");
check("LocalAuthentication: cancelled", lock.classifyLocalAuthentication("user_cancel").kind === "cancelled");
check("LocalAuthentication: taken away", lock.classifyLocalAuthentication("system_cancel").kind === "interrupted");

// The two settings a link can carry.
check("a link sets both settings", same(lock.linkSettings("revdoc:///key?dropAfter=10&askFirst=1&auto=sign"), { dropAfterSeconds: 10, askFirst: true }));
check("a link can turn the stand-in off", same(lock.linkSettings("revdoc:///key?askFirst=0"), { askFirst: false }));
check("a link with neither changes nothing", same(lock.linkSettings("revdoc:///key?auto=sign"), {}) && same(lock.linkSettings(null), {}));
check("a bad limit is ignored", same(lock.linkSettings("revdoc:///key?dropAfter=soon"), {}) && same(lock.linkSettings("revdoc:///key?dropAfter=999999"), {}));

// --- The test server -------------------------------------------------------------------------------------------

const serverFile = join(here, "..", "spike-server.mjs");
if (!existsSync(serverFile)) {
  console.log("\nThe test server\nskip  spike-server.mjs does not exist yet, so nothing was sent.");
} else {
  console.log("\nThe test server");
  const port = 8794;
  const token = "test";
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [serverFile], { env: { ...process.env, SPIKE_PORT: String(port), SPIKE_TOKEN: token }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  server.stdout.on("data", (chunk) => (output += chunk));
  server.stderr.on("data", (chunk) => (output += chunk));
  const exited = new Promise((resolve) => server.once("exit", resolve));
  try {
    let up = false;
    for (let tries = 0; tries < 50 && !up && server.exitCode === null; tries += 1) {
      up = await fetch(`${base}/health`).then((response) => response.ok, () => false);
      if (!up) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    check("the server answers /health", up, output.trim().split("\n").slice(-3).join(" | "));
    if (up) {
      const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      const registered = await fetch(`${base}/keys`, { method: "POST", headers: auth, body: JSON.stringify({ publicKey: signing.toHex(publicKey) }) });
      const registeredBody = await registered.json();
      check("POST /keys gives the same key ID", registered.status === 200 && registeredBody.keyId === keyId, JSON.stringify(registeredBody));

      const url = `${base}/signed/act`;
      const send = async (signedHeaders, sentBody) => {
        const response = await fetch(url, { method: "POST", headers: { ...auth, ...signedHeaders }, body: sentBody });
        return { status: response.status, ...(await response.json()) };
      };
      const sign = () => signing.signRequest(secret, { keyId, method: "POST", path: signing.pathOf(url), body, operation: crypto.randomUUID(), time: String(Date.now()) });

      const first = sign();
      let answer = await send(first, body);
      check("a signed request is accepted", answer.status === 200 && answer.ok === true && typeof answer.skewMs === "number", JSON.stringify(answer));
      answer = await send(first, body);
      check("the same request again is refused as replayed", answer.status === 409 && answer.code === "replayed", JSON.stringify(answer));
      answer = await send(sign(), body.replace("approve", "withdraw"));
      check("a changed body is refused as badly signed", answer.status === 401 && answer.code === "bad_signature", JSON.stringify(answer));

      const stranger = new Uint8Array(crypto.randomBytes(32));
      const strangerId = signing.keyIdOf(signing.publicKeyOf(stranger));
      answer = await send(signing.signRequest(stranger, { keyId: strangerId, method: "POST", path: "/signed/act", body, operation: crypto.randomUUID(), time: String(Date.now()) }), body);
      check("a key the server has not seen is refused as unknown", answer.status === 401 && answer.code === "unknown_key", JSON.stringify(answer));
    }
  } finally {
    // Only the process started above is stopped, by its own ID.
    if (server.exitCode === null) process.kill(server.pid, "SIGTERM");
    await exited;
    console.log(`stop  the server this check started (process ${server.pid}) has exited.`);
  }
}

console.log(failed === 0 ? "\nEvery check passed." : `\n${failed} check${failed === 1 ? "" : "s"} failed.`);
process.exit(failed === 0 ? 0 : 1);
