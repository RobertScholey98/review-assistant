import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeviceBook } from "../src/core/devices/book";
import { Devices, type DeviceChange } from "../src/core/devices/devices";
import { loadHostKey } from "../src/core/devices/hostKey";
import { CHALLENGE_MS, PAIRING_MS, SIGNATURE_WINDOW_MS, TOKEN_MS, parsePairLink, type PairLink, type PairReply } from "../src/core/devices/protocol";
import { DEVICE_SCHEMA } from "../src/core/devices/schema";
import { phoneRandom, testPhone, type TestPhone } from "./deviceClient";

const URL_ = "https://host.example.ts.net:7443";
const LOGIN = "owner@example.com";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "revdoc-devices-"));
  temps.push(dir);
  const db = new DatabaseSync(":memory:");
  db.exec(DEVICE_SCHEMA as string);
  const book = new DeviceBook(db);
  let now = Date.parse("2027-01-01T12:00:00.000Z");
  const keyPath = join(dir, "device-host.key");
  const devices = new Devices({ book, effect: (_origin, change) => change(), key: () => loadHostKey(keyPath), hostName: "Test computer", now: () => now });
  const changes: DeviceChange[] = [];
  devices.subscribe((change) => changes.push(change));
  return { devices, book, changes, keyPath, at: () => now, pass: (ms: number) => void (now += ms) };
}

type Setup = ReturnType<typeof setup>;

const linkOf = (s: Setup): PairLink => parsePairLink(s.devices.pairing()!.link)!;

/** Pairs a phone all the way: it scans, the computer allows it. */
function pair(s: Setup, phone: TestPhone = testPhone(), login = LOGIN): { phone: TestPhone; device: string; link: PairLink } {
  expect(s.devices.offer(URL_).ok).toBe(true);
  const link = linkOf(s);
  const reply = s.devices.pair(phone.pairRequest(link), login);
  if (!reply.ok) throw new Error(reply.error.message);
  expect(s.devices.answer(true, reply.data.code).ok).toBe(true);
  return { phone, device: reply.data.device, link };
}

function token(s: Setup, phone: TestPhone, device: string, login: string | undefined = LOGIN): string {
  const challenge = s.devices.challenge({ device, random: phoneRandom() });
  if (!challenge.ok) throw new Error(challenge.error.message);
  const signedIn = s.devices.signIn(phone.signIn(s.devices.hostId, device, challenge.data.nonce), login);
  if (!signedIn.ok) throw new Error(signedIn.error.message);
  if (signedIn.data.state !== "ready") throw new Error("the phone is still waiting");
  return signedIn.data.token;
}

describe("the host's key", () => {
  it("is made once, kept for its owner alone, and read back the same", () => {
    const s = setup();
    const first = loadHostKey(s.keyPath);
    const again = loadHostKey(s.keyPath);
    expect(again.publicKey).toBe(first.publicKey);
    expect(again.id).toBe(first.id);
    expect(first.id).toMatch(/^h_[A-Za-z0-9_-]{22}$/);
    if (process.platform !== "win32") expect(statSync(s.keyPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(s.keyPath, "utf8")).toContain("PRIVATE KEY");
  });

  it("is never replaced when its file can't be read as a key", () => {
    const s = setup();
    writeFileSync(s.keyPath, "not a key");
    expect(() => loadHostKey(s.keyPath)).toThrow(/is not the device key revdoc wrote/);
    expect(readFileSync(s.keyPath, "utf8")).toBe("not a key");
  });
});

describe("pairing", () => {
  it("needs an address, and grants read at least", () => {
    const s = setup();
    expect(s.devices.offer("http://host.example.ts.net:7443")).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(s.devices.offer(URL_, ["review"])).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.pairing()).toBeNull();
  });

  it("shows a link with the host's key and a secret, lets the phone check the answer, and grants nothing until the computer allows it", () => {
    const s = setup();
    const offered = s.devices.offer(URL_);
    expect(offered).toMatchObject({ ok: true, data: { candidate: null, capabilities: ["read", "review", "direct"] } });
    const link = linkOf(s);
    expect(link).toMatchObject({ url: URL_, host: s.devices.hostId, hostKey: loadHostKey(s.keyPath).publicKey });
    const phone = testPhone("Sam’s iPhone");
    const reply = s.devices.pair(phone.pairRequest(link), LOGIN);
    expect(reply.ok).toBe(true);
    const answer = (reply as { data: PairReply }).data;
    expect(phone.trusts(link, answer)).toBe(true);
    expect(answer.hostName).toBe("Test computer");
    expect(s.devices.pairing()!.candidate).toEqual({ name: "Sam’s iPhone", platform: "ios", login: LOGIN, code: answer.code });
    expect(s.book.all()).toEqual([]);

    // Until then it can sign in only to be told to wait.
    const challenge = s.devices.challenge({ device: answer.device, random: phoneRandom() });
    expect(challenge.ok).toBe(true);
    const waiting = s.devices.signIn(phone.signIn(s.devices.hostId, answer.device, (challenge as { data: { nonce: string } }).data.nonce), LOGIN);
    expect(waiting).toMatchObject({ ok: true, data: { state: "waiting" } });

    expect(s.devices.answer(true, answer.code)).toMatchObject({ ok: true, data: { id: answer.device, name: "Sam’s iPhone", login: LOGIN, revokedAt: null } });
    expect(s.devices.pairing()).toBeNull();
    expect(s.book.find(answer.device)).toMatchObject({ publicKey: phone.key, capabilities: ["read", "review", "direct"] });
  });

  it("grants only what the computer's user chose", () => {
    const s = setup();
    s.devices.offer(URL_, ["read", "review"]);
    const phone = testPhone();
    const reply = s.devices.pair(phone.pairRequest(linkOf(s)), LOGIN) as { data: PairReply };
    s.devices.answer(true, reply.data.code);
    expect(s.book.find(reply.data.device)!.capabilities).toEqual(["read", "review"]);
  });

  it("spends the secret on the first phone, and refuses a second that scanned the same code", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    const first = s.devices.pair(testPhone("First").pairRequest(link), LOGIN);
    expect(first.ok).toBe(true);
    expect(s.devices.pair(testPhone("Second").pairRequest(link), LOGIN)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.pairing()!.candidate!.name).toBe("First");
  });

  it("answers the phone that waits the same again when it repeats its request", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    const phone = testPhone();
    const request = phone.pairRequest(link);
    const first = s.devices.pair(request, LOGIN) as { data: PairReply };
    const again = s.devices.pair(request, LOGIN) as { ok: boolean; data: PairReply };
    expect(again.ok).toBe(true);
    expect(again.data.device).toBe(first.data.device);
    expect(again.data.code).toBe(first.data.code);
    // The same request under another login is someone else.
    expect(s.devices.pair(request, "other@example.com").ok).toBe(false);
  });

  it("is refused after five minutes, and the code is then gone from the computer", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    s.pass(PAIRING_MS);
    expect(s.devices.pair(testPhone().pairRequest(link), LOGIN)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.pairing()).toBeNull();
    expect(s.devices.wanted()).toBe(false);
  });

  it("drops a phone that was never allowed once the five minutes are over", () => {
    const s = setup();
    s.devices.offer(URL_);
    const reply = s.devices.pair(testPhone().pairRequest(linkOf(s)), LOGIN) as { data: PairReply };
    s.pass(PAIRING_MS);
    expect(s.devices.answer(true, reply.data.code)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(s.book.all()).toEqual([]);
    expect(s.devices.challenge({ device: reply.data.device, random: phoneRandom() })).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });

  it("refuses a wrong secret with the same words as any other bad code, and withdraws the code after five of them", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    const wrong = { ...link, secret: "x".repeat(43) };
    const refusals = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      const refused = s.devices.pair(testPhone().pairRequest(wrong), LOGIN);
      expect(refused.ok).toBe(false);
      if (!refused.ok) refusals.add(refused.error.message);
    }
    // The right secret is now refused too, in the same words.
    const late = s.devices.pair(testPhone().pairRequest(link), LOGIN);
    expect(late.ok).toBe(false);
    if (!late.ok) refusals.add(late.error.message);
    expect(refusals.size).toBe(1);
    expect(s.devices.pairing()).toBeNull();
  });

  it("refuses a request that did not arrive under a Tailscale login, and leaves the code usable", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    const phone = testPhone();
    expect(s.devices.pair(phone.pairRequest(link), undefined)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.pair(phone.pairRequest(link), "")).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.pair(phone.pairRequest(link), LOGIN).ok).toBe(true);
  });

  it("refuses a key the request does not prove it holds, and the code is spent by it", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    const thief = testPhone();
    const victim = testPhone();
    const request = { ...thief.pairRequest(link), key: victim.key };
    expect(s.devices.pair(request, LOGIN)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.pairing()).toBeNull();
  });

  it("refuses a request of another version, with a field missing or with one too many, and leaves the code usable", () => {
    const s = setup();
    s.devices.offer(URL_);
    const link = linkOf(s);
    const phone = testPhone();
    const request = phone.pairRequest(link);
    expect(s.devices.pair({ ...request, v: 2 }, LOGIN)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.pair({ ...request, capabilities: ["direct"] }, LOGIN)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.pair({ ...request, name: "a\nb" }, LOGIN)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.pair({ ...request, platform: "windows" }, LOGIN)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.pair(null, LOGIN)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.pair(request, LOGIN).ok).toBe(true);
  });

  it("allows only the phone whose code the user was shown, and refusing it stores nothing", () => {
    const s = setup();
    s.devices.offer(URL_);
    const reply = s.devices.pair(testPhone().pairRequest(linkOf(s)), LOGIN) as { data: PairReply };
    const other = reply.data.code === "000000" ? "000001" : "000000";
    expect(s.devices.answer(true, other)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    expect(s.devices.pairing()!.candidate).not.toBeNull();
    expect(s.devices.answer(false, reply.data.code)).toEqual({ ok: true, data: null });
    expect(s.book.all()).toEqual([]);
    expect(s.devices.pairing()).toBeNull();
    expect(s.devices.challenge({ device: reply.data.device, random: phoneRandom() }).ok).toBe(false);
  });

  it("never pairs a key a second time, revoked or not", () => {
    const s = setup();
    const { phone, device } = pair(s);
    s.devices.offer(URL_);
    expect(s.devices.pair(phone.pairRequest(linkOf(s)), LOGIN)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
    s.devices.revoke(device);
    s.devices.offer(URL_);
    expect(s.devices.pair(phone.pairRequest(linkOf(s)), LOGIN)).toMatchObject({ ok: false, error: { code: "invalid_action" } });
  });

  it("ends a pairing in progress when another is started", () => {
    const s = setup();
    s.devices.offer(URL_);
    const old = linkOf(s);
    s.devices.pair(testPhone("Old").pairRequest(old), LOGIN);
    s.devices.offer(URL_);
    expect(s.devices.pairing()!.candidate).toBeNull();
    expect(linkOf(s).secret).not.toBe(old.secret);
    expect(s.devices.pair(testPhone().pairRequest(old), LOGIN).ok).toBe(false);
  });
});

describe("signing in", () => {
  it("gives a paired phone a token for fifteen minutes, which names it only under its own login", () => {
    const s = setup();
    const { phone, device } = pair(s);
    const bearer = token(s, phone, device);
    expect(s.devices.authenticate(bearer, LOGIN)).toMatchObject({ ok: true, data: { device: { id: device }, expires: s.at() + TOKEN_MS } });
    expect(s.devices.authenticate(bearer, "other@example.com")).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.authenticate(bearer, undefined)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.authenticate("", LOGIN).ok).toBe(false);
    expect(s.devices.authenticate(`${bearer}x`, LOGIN).ok).toBe(false);
    s.pass(TOKEN_MS);
    expect(s.devices.authenticate(bearer, LOGIN)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });

  it("takes a nonce once, for a minute, from the device it was given to, signed by that device's key", () => {
    const s = setup();
    const { phone, device } = pair(s);
    const other = pair(s, testPhone("Other"));
    const nonceFor = (id: string) => (s.devices.challenge({ device: id, random: phoneRandom() }) as { data: { nonce: string } }).data.nonce;

    const once = nonceFor(device);
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, once), LOGIN).ok).toBe(true);
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, once), LOGIN)).toMatchObject({ ok: false, error: { code: "unauthorized" } });

    const late = nonceFor(device);
    s.pass(CHALLENGE_MS);
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, late), LOGIN).ok).toBe(false);

    // Another device's nonce, and another device's key.
    const theirs = nonceFor(other.device);
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, theirs), LOGIN).ok).toBe(false);
    const mine = nonceFor(device);
    expect(s.devices.signIn(other.phone.signIn(s.devices.hostId, device, mine), LOGIN).ok).toBe(false);
    // A wrong answer spends the nonce too.
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, mine), LOGIN).ok).toBe(false);

    // A signature made for another host is none here.
    const fresh = nonceFor(device);
    expect(s.devices.signIn(phone.signIn(`h_${"z".repeat(22)}`, device, fresh), LOGIN).ok).toBe(false);
  });

  it("refuses a right signature that arrives under another login", () => {
    const s = setup();
    const { phone, device } = pair(s);
    const challenge = s.devices.challenge({ device, random: phoneRandom() }) as { data: { nonce: string } };
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, challenge.data.nonce), "other@example.com")).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });

  it("signs its answer to a challenge with the key from the pairing link, over what the phone made up for it", () => {
    const s = setup();
    const { device, phone, link } = pair(s);
    const ours = phoneRandom();
    const challenge = s.devices.challenge({ device, random: ours });
    if (!challenge.ok) throw new Error(challenge.error.message);
    expect(phone.knows(link, device, ours, challenge.data)).toBe(true);
    // An answer that was recorded before is none to a new sign-in, and neither is another host's.
    expect(phone.knows(link, device, phoneRandom(), challenge.data)).toBe(false);
    expect(phone.knows(link, device, ours, { ...challenge.data, nonce: phoneRandom() })).toBe(false);
    expect(phone.knows({ ...link, hostKey: testPhone().key }, device, ours, challenge.data)).toBe(false);
  });

  it("gives no challenge to a device it does not know, and refuses a request with anything but the ID and a random value", () => {
    const s = setup();
    const { device } = pair(s);
    expect(s.devices.challenge({ device: `d_${"q".repeat(22)}`, random: phoneRandom() })).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.challenge({ device })).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.challenge({ device, random: "short" })).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.challenge({ device, random: phoneRandom(), extra: 1 })).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.challenge(null)).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(s.devices.challenge({ device: "desktop", random: phoneRandom() })).toMatchObject({ ok: false, error: { code: "usage" } });
  });

  it("keeps eight tokens for a device, and the oldest goes when a ninth is given", () => {
    const s = setup();
    const { phone, device } = pair(s);
    const tokens = Array.from({ length: 9 }, () => token(s, phone, device));
    expect(s.devices.authenticate(tokens[0]!, LOGIN).ok).toBe(false);
    for (const live of tokens.slice(1)) expect(s.devices.authenticate(live, LOGIN).ok).toBe(true);
  });

  it("writes when a device was last seen at most once a minute", () => {
    const s = setup();
    const { phone, device } = pair(s);
    const bearer = token(s, phone, device);
    s.devices.authenticate(bearer, LOGIN);
    const first = s.book.find(device)!.lastSeenAt;
    expect(first).toBe(new Date(s.at()).toISOString());
    s.pass(30_000);
    s.devices.authenticate(bearer, LOGIN);
    expect(s.book.find(device)!.lastSeenAt).toBe(first);
    s.pass(30_000);
    s.devices.authenticate(bearer, LOGIN);
    expect(s.book.find(device)!.lastSeenAt).toBe(new Date(s.at()).toISOString());
  });
});

describe("a signed request", () => {
  const request = { method: "POST", path: "/v1/device/reviews/r_1/finish", operation: "op-12345678" };
  const body = JSON.stringify({ token: "0".repeat(64) });

  function signedSetup() {
    const s = setup();
    const { phone, device } = pair(s);
    const row = s.book.find(device)!;
    const check = (header: unknown, over: Partial<typeof request & { body: string }> = {}) =>
      s.devices.signed(row, header, { ...request, ...over, body: Buffer.from(over.body ?? body) });
    const sign = (over: Partial<typeof request & { body: string; time: number; host: string; device: string }> = {}) =>
      phone.signature({ host: s.devices.hostId, device, ...request, body, time: s.at(), ...over });
    return { s, phone, device, row, check, sign };
  }

  it("is accepted when it is the request that was signed", () => {
    const { check, sign } = signedSetup();
    expect(check(sign())).toEqual({ ok: true, data: null });
  });

  it("is refused when its method, path, body or operation ID is not the one that was signed", () => {
    const { check, sign } = signedSetup();
    const header = sign();
    expect(check(header, { method: "DELETE" }).ok).toBe(false);
    expect(check(header, { path: "/v1/device/reviews/r_2/finish" }).ok).toBe(false);
    expect(check(header, { path: `${request.path}?x=1` }).ok).toBe(false);
    expect(check(header, { body: `${body} ` }).ok).toBe(false);
    expect(check(header, { operation: "op-12345679" }).ok).toBe(false);
  });

  it("is refused when it was signed for another host or device, or by another key", () => {
    const { s, check, sign } = signedSetup();
    expect(check(sign({ host: `h_${"z".repeat(22)}` })).ok).toBe(false);
    expect(check(sign({ device: `d_${"z".repeat(22)}` })).ok).toBe(false);
    const other = pair(s, testPhone("Other"));
    expect(check(other.phone.signature({ host: s.devices.hostId, device: other.device, ...request, body, time: s.at() })).ok).toBe(false);
  });

  it("is refused more than five minutes from the host's clock, either way, and with no header or a malformed one", () => {
    const { s, check, sign } = signedSetup();
    expect(check(sign({ time: s.at() - SIGNATURE_WINDOW_MS })).ok).toBe(true);
    expect(check(sign({ time: s.at() + SIGNATURE_WINDOW_MS })).ok).toBe(true);
    expect(check(sign({ time: s.at() - SIGNATURE_WINDOW_MS - 1 }))).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(check(sign({ time: s.at() + SIGNATURE_WINDOW_MS + 1 }))).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(check(undefined)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(check("v1.now.sig")).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });
});

describe("revoking", () => {
  it("ends the device's tokens and challenges at once, forgets its push token, tells whoever holds its streams, and keeps its row", () => {
    const s = setup();
    const { phone, device } = pair(s);
    const kept = pair(s, testPhone("Kept"));
    const bearer = token(s, phone, device);
    const keptBearer = token(s, kept.phone, kept.device);
    s.devices.setPushToken(s.book.find(device)!, "apns-token");
    const challenge = s.devices.challenge({ device, random: phoneRandom() }) as { data: { nonce: string } };
    s.changes.length = 0;

    expect(s.devices.revoke(device)).toMatchObject({ ok: true, data: { id: device, revokedAt: new Date(s.at()).toISOString() } });
    expect(s.changes).toContainEqual({ kind: "revoked", device });
    expect(s.devices.authenticate(bearer, LOGIN)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(s.devices.signIn(phone.signIn(s.devices.hostId, device, challenge.data.nonce), LOGIN).ok).toBe(false);
    expect(s.devices.challenge({ device, random: phoneRandom() }).ok).toBe(false);
    expect(s.book.find(device)).toMatchObject({ pushToken: null, name: "Test phone" });
    // The other phone is untouched.
    expect(s.devices.authenticate(keptBearer, LOGIN).ok).toBe(true);
  });

  it("answers the same for a device that is revoked already, and not found for one that never was", () => {
    const s = setup();
    const { device } = pair(s);
    const first = s.devices.revoke(device);
    s.pass(1000);
    s.changes.length = 0;
    expect(s.devices.revoke(device)).toEqual(first);
    expect(s.changes).toEqual([]);
    expect(s.devices.revoke(`d_${"q".repeat(22)}`)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(s.devices.revoke("desktop")).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("leaves the listener wanted only while a phone is paired or a pairing is in progress", () => {
    const s = setup();
    expect(s.devices.wanted()).toBe(false);
    s.devices.offer(URL_);
    expect(s.devices.wanted()).toBe(true);
    s.devices.cancel();
    expect(s.devices.wanted()).toBe(false);
    const { device } = pair(s);
    expect(s.devices.wanted()).toBe(true);
    s.devices.revoke(device);
    expect(s.devices.wanted()).toBe(false);
  });
});
