import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ClientId, Origin } from "../sync/client";
import { fail, ok, reason, type Failure, type Result } from "../types";
import type { DeviceAccess, DeviceBook, DeviceRow } from "./book";
import { digestBytes, digestHex, signedBy, type HostKey } from "./hostKey";
import {
  CAPABILITIES, CHALLENGE_MS, DEVICE_PROTOCOL, PAIRING_MS, PLATFORMS, SIGNATURE_WINDOW_MS, TOKEN_MS,
  challengeText, isDeviceId, isKey, isSecret, isSignature, pairCode, pairCodeText, pairLink, pairText, pairedText, parseDeviceName,
  parseHostUrl, parseSignatureHeader, requestText, signInText,
  type Capability, type Challenge, type DevicePlatform, type PairReply, type SignInReply,
} from "./protocol";
import type { DeviceView, PairingView } from "./types";

type Refusal = { readonly ok: false; readonly error: Failure };

/** Wrong secrets a pairing code takes before it is withdrawn. Nobody guesses 256 bits, so this only ends a flood early. */
const PAIR_MISSES = 5;
/** Sign-in challenges kept at once, for all devices and for one. A phone asks for one and answers it at once. */
const CHALLENGES = 64;
const CHALLENGES_EACH = 4;
/** Live session tokens one device can hold. The oldest goes when another is given. */
const TOKENS_EACH = 8;
/** A device's last-seen time is written at most this often, so a phone that reads does not write a row per request. */
const SEEN_EVERY_MS = 60_000;

/** The same refusal for every way a pairing code can be no good, so a caller learns nothing by trying. */
const badCode = (): Refusal => fail("unauthorized", "This pairing code can't be used. Show a new one on the computer and scan it again.");
const notPaired = (): Refusal => fail("unauthorized", "This phone is not paired with this computer.");
const badSignIn = (): Refusal => fail("unauthorized", "The sign-in was not accepted. Ask for a new challenge and sign it.");
const wrongLogin = (): Refusal => fail("unauthorized", "This request did not arrive under the Tailscale login the phone was paired with.");
const noLogin = (): Refusal =>
  fail("unauthorized", "Pairing needs a request that arrives through Tailscale from a device signed in to the tailnet as a user.");

/** The phone that answered a pairing code and waits for the computer's user. */
type Candidate = {
  readonly device: ClientId;
  readonly name: string;
  readonly platform: DevicePlatform;
  readonly key: string;
  readonly login: string;
  readonly code: string;
};

type Offer = {
  readonly secret: string;
  readonly expires: number;
  readonly capabilities: readonly Capability[];
  readonly url: string;
  misses: number;
  candidate: Candidate | null;
};

/** What changed, for whoever holds something of a device: its open streams, or the listener itself. */
export type DeviceChange = { readonly kind: "revoked"; readonly device: ClientId } | { readonly kind: "changed" };

export type DevicesOptions = {
  readonly book: DeviceBook;
  /** Runs a change in the transaction that records it as made, which is `Store.effect`. */
  readonly effect: (origin: Origin | undefined, change: () => void) => void;
  /** The host's signing key. Read when first needed, so a host that no phone ever pairs with makes none. */
  readonly key: () => HostKey;
  /** What to call this computer on a phone. */
  readonly hostName: string;
  readonly now?: () => number;
};

const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

const random = (): string => randomBytes(32).toString("base64url");
const iso = (ms: number): string => new Date(ms).toISOString();

const viewOf = (row: DeviceRow): DeviceView => ({
  id: row.id, name: row.name, platform: row.platform, login: row.login, capabilities: row.capabilities,
  pairedAt: row.pairedAt, lastSeenAt: row.lastSeenAt, revokedAt: row.revokedAt,
});

/**
 * Who the paired phones are, and how one proves itself: pairing, signing in for a short token, and signing a request.
 * The listener asks this class about every request, and trusts nothing else a request says of its sender.
 *
 * A pairing in progress, the sign-in challenges and the session tokens are held in memory alone. A host that restarts
 * forgets them: a pairing is started again, and a phone signs in again with its key.
 */
export class Devices {
  readonly #book: DeviceBook;
  readonly #effect: DevicesOptions["effect"];
  readonly #key: () => HostKey;
  readonly #hostName: string;
  readonly #now: () => number;
  readonly #listeners = new Set<(change: DeviceChange) => void>();
  #offer: Offer | null = null;
  /** By nonce. Insertion order is age. */
  readonly #challenges = new Map<string, { readonly device: string; readonly expires: number }>();
  /** By the SHA-256 of the token, so the token itself is never kept. Insertion order is age. */
  readonly #tokens = new Map<string, { readonly device: ClientId; readonly expires: number }>();
  readonly #seen = new Map<string, number>();

  constructor(options: DevicesOptions) {
    this.#book = options.book;
    this.#effect = options.effect;
    this.#key = options.key;
    this.#hostName = options.hostName;
    this.#now = options.now ?? (() => Date.now());
  }

  /** Hears each change. Answers how to stop hearing. */
  subscribe(listener: (change: DeviceChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #tell(change: DeviceChange): void {
    for (const listener of [...this.#listeners]) listener(change);
  }

  /** Drops what has run out. A pairing that ran out is a change, since the listener may close on it. */
  #prune(): void {
    const now = this.#now();
    for (const [nonce, held] of this.#challenges) if (held.expires <= now) this.#challenges.delete(nonce);
    for (const [digest, held] of this.#tokens) if (held.expires <= now) this.#tokens.delete(digest);
    if (this.#offer !== null && this.#offer.expires <= now) {
      this.#offer = null;
      this.#tell({ kind: "changed" });
    }
  }

  get hostId(): string {
    return this.#key().id;
  }

  /** Whether phone access is on, and the `Host` a phone's request carries. */
  access(): DeviceAccess {
    return this.#book.access();
  }

  setAccess(access: DeviceAccess): void {
    this.#book.setAccess(access);
    this.#tell({ kind: "changed" });
  }

  /** What to call a client that is a device, or null when it is none. */
  name(client: ClientId): string | null {
    return this.#book.name(client);
  }

  /** Every device that was ever paired, the newest first. */
  list(): DeviceView[] {
    return this.#book.all().map(viewOf);
  }

  /** The pairing in progress, as the computer shows it, or null. */
  pairing(): PairingView | null {
    this.#prune();
    const offer = this.#offer;
    if (offer === null) return null;
    const key = this.#key();
    return {
      link: pairLink({ url: offer.url, host: key.id, hostKey: key.publicKey, secret: offer.secret }),
      expiresAt: iso(offer.expires),
      capabilities: offer.capabilities,
      candidate: offer.candidate && { name: offer.candidate.name, platform: offer.candidate.platform, login: offer.candidate.login, code: offer.candidate.code },
    };
  }

  /** When the pairing in progress runs out, or null when there is none. */
  pairingEnds(): number | null {
    this.#prune();
    return this.#offer?.expires ?? null;
  }

  /** Whether anything needs the listener: a phone that is paired, or a pairing in progress. */
  wanted(): boolean {
    this.#prune();
    return this.#offer !== null || this.#book.paired() > 0;
  }

  /**
   * Starts a pairing: one secret, good once, for five minutes. `url` is where the phone reaches the device listener.
   * A pairing that was in progress ends, with any phone that was waiting in it.
   */
  offer(url: string, capabilities: readonly Capability[] = CAPABILITIES): Result<PairingView> {
    if (parseHostUrl(url) === null) return fail("invalid_action", "Turn phone access on first, so there is an address for the phone to reach.");
    const granted = CAPABILITIES.filter((capability) => capabilities.includes(capability));
    // A phone that can't read can do nothing with what else it was given.
    if (!granted.includes("read")) return fail("usage", "A phone is paired with `read` at least.");
    // The link holds the host's key. A key file that can't be read stops the pairing here, before there is one.
    try {
      this.#key();
    } catch (e) {
      return fail("unavailable", reason(e));
    }
    this.#offer = { secret: random(), expires: this.#now() + PAIRING_MS, capabilities: granted, url, misses: 0, candidate: null };
    this.#tell({ kind: "changed" });
    return ok(this.pairing()!);
  }

  /** Ends the pairing in progress. Nothing was granted by it. */
  cancel(): void {
    if (this.#offer === null) return;
    this.#offer = null;
    this.#tell({ kind: "changed" });
  }

  /**
   * A phone answers the pairing code. `login` is the Tailscale login the request arrived with. Nothing is granted here:
   * the phone becomes the one that waits, and the computer's user allows or refuses it.
   *
   * The secret is spent by the first request that carries it, whatever else that request gets wrong. A second holder
   * of a photographed code is refused, and so is the first if it was the stranger: the user then sees a name and a code
   * on the computer that their own phone does not show.
   */
  pair(raw: unknown, login: string | undefined): Result<PairReply> {
    this.#prune();
    const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const { v, secret, key, proof } = body;
    const name = parseDeviceName(body.name);
    const platform = PLATFORMS.find((known) => known === body.platform);
    if (v !== DEVICE_PROTOCOL) return fail("usage", `This host pairs with version ${DEVICE_PROTOCOL} of the pairing exchange. Update the app or revdoc.`);
    if (!isSecret(secret) || name === null || platform === undefined || !isKey(key) || !isSignature(proof) || Object.keys(body).length !== 6)
      return fail("usage", "A pairing request holds v, secret, name, platform, key and proof.");
    if (login === undefined || login === "") return noLogin();
    const offer = this.#offer;
    if (offer === null) return badCode();
    const host = this.#key();
    const pairing = { host: host.id, hostKey: host.publicKey, secret, deviceKey: key };
    const answer = (candidate: Candidate): Result<PairReply> => ok({
      device: candidate.device, host: host.id, hostName: this.#hostName, code: candidate.code, expiresAt: iso(offer.expires),
      signature: host.sign(pairedText({ ...pairing, device: candidate.device })),
    });
    if (offer.candidate !== null) {
      // The phone that waits may not have heard the first answer, and asks again with the same request. Anyone else is
      // too late: the secret was spent.
      const waiting = offer.candidate;
      const again = same(secret, offer.secret) && key === waiting.key && name === waiting.name && platform === waiting.platform && login === waiting.login
        && signedBy(key, pairText({ ...pairing, name, platform }), proof);
      return again ? answer(waiting) : badCode();
    }
    if (!same(secret, offer.secret)) {
      offer.misses += 1;
      if (offer.misses >= PAIR_MISSES) this.cancel();
      return badCode();
    }
    // The secret was right, so it is spent. Whatever is wrong from here on, this code pairs nobody else.
    if (!signedBy(key, pairText({ ...pairing, name, platform }), proof)) {
      this.cancel();
      return fail("unauthorized", "The pairing request was not signed with the key it offers. Show a new code on the computer and try again.");
    }
    if (this.#book.knowsKey(key)) {
      this.cancel();
      return fail("invalid_action", "This key was paired with this computer before. A phone makes a new key each time it pairs.");
    }
    const candidate: Candidate = {
      device: `d_${randomBytes(16).toString("base64url")}` as ClientId, name, platform, key, login,
      code: pairCode(digestBytes(pairCodeText(pairing))),
    };
    offer.candidate = candidate;
    this.#tell({ kind: "changed" });
    return answer(candidate);
  }

  /**
   * The computer's user allows or refuses the phone that is waiting. `code` is the one they were shown, so an answer
   * can only ever be about that phone. Allowing stores the device. Either way the pairing is over.
   */
  answer(allow: boolean, code: string): Result<DeviceView | null> {
    this.#prune();
    const offer = this.#offer;
    const candidate = offer?.candidate;
    if (!offer || !candidate) return fail("invalid_action", "No phone is waiting to be allowed. Show a new pairing code and scan it.");
    if (!same(code, candidate.code)) return fail("invalid_action", "That is not the code of the phone that is waiting. Nothing was allowed.");
    this.#offer = null;
    if (!allow) {
      this.#tell({ kind: "changed" });
      return ok(null);
    }
    this.#book.add({
      id: candidate.device, name: candidate.name, platform: candidate.platform, publicKey: candidate.key, login: candidate.login,
      capabilities: offer.capabilities, pairedAt: iso(this.#now()),
    });
    this.#tell({ kind: "changed" });
    return ok(viewOf(this.#book.find(candidate.device)!));
  }

  /** The key a device ID signs with, when it is the phone that waits or a paired one that is not revoked. */
  #keyOf(device: string): { readonly key: string; readonly login: string; readonly row: DeviceRow | null } | null {
    const candidate = this.#offer?.candidate;
    if (candidate && candidate.device === device) return { key: candidate.key, login: candidate.login, row: null };
    const row = this.#book.find(device);
    return row === null || row.revokedAt !== null ? null : { key: row.publicKey, login: row.login, row };
  }

  /**
   * Gives a device a nonce to sign. It is good once, for a minute, and for that device alone. The answer is signed with
   * the host's key over the phone's own random value, so the phone knows who it is about to sign in to.
   */
  challenge(raw: unknown): Result<Challenge> {
    this.#prune();
    const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const { device, random: theirs } = body;
    if (!isDeviceId(device) || !isSecret(theirs) || Object.keys(body).length !== 2) return fail("usage", "A challenge is asked for with device and random.");
    if (this.#keyOf(device) === null) return notPaired();
    const held = [...this.#challenges].filter(([, challenge]) => challenge.device === device);
    for (const [nonce] of held.slice(0, Math.max(0, held.length - CHALLENGES_EACH + 1))) this.#challenges.delete(nonce);
    for (const nonce of this.#challenges.keys()) {
      if (this.#challenges.size < CHALLENGES) break;
      this.#challenges.delete(nonce);
    }
    const nonce = random();
    const expires = this.#now() + CHALLENGE_MS;
    this.#challenges.set(nonce, { device, expires });
    const host = this.#key();
    return ok({ nonce, expiresAt: iso(expires), signature: host.sign(challengeText({ host: host.id, device, random: theirs, nonce })) });
  }

  /**
   * A device answers its challenge. The phone that waits to be allowed is told to go on waiting and gets no token. A
   * paired phone gets a token for fifteen minutes. `login` is the Tailscale login the request arrived with, and it has
   * to be the one the device was paired under.
   */
  signIn(raw: unknown, login: string | undefined): Result<SignInReply> {
    this.#prune();
    const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const { device, nonce, signature } = body;
    if (!isDeviceId(device) || !isSecret(nonce) || !isSignature(signature) || Object.keys(body).length !== 3)
      return fail("usage", "A sign-in holds device, nonce and signature.");
    const challenge = this.#challenges.get(nonce);
    // Spent by the first answer, right or wrong.
    this.#challenges.delete(nonce);
    if (challenge === undefined || challenge.device !== device) return badSignIn();
    const known = this.#keyOf(device);
    if (known === null) return notPaired();
    if (!signedBy(known.key, signInText({ host: this.hostId, device, nonce }), signature)) return badSignIn();
    if (login !== known.login) return wrongLogin();
    if (known.row === null) return ok({ state: "waiting", expiresAt: iso(this.#offer!.expires) });
    const live = [...this.#tokens].filter(([, token]) => token.device === known.row!.id);
    for (const [digest] of live.slice(0, Math.max(0, live.length - TOKENS_EACH + 1))) this.#tokens.delete(digest);
    const token = random();
    const expires = this.#now() + TOKEN_MS;
    this.#tokens.set(digestHex(token), { device: known.row.id, expires });
    return ok({ state: "ready", token, expiresAt: iso(expires), capabilities: known.row.capabilities });
  }

  /**
   * Who a bearer token belongs to, when it is live, its device is not revoked, and the request arrived under the
   * login the device was paired with. `expires` is when the token runs out, which is when a stream opened with it ends.
   */
  authenticate(token: string, login: string | undefined): Result<{ readonly device: DeviceRow; readonly expires: number }> {
    this.#prune();
    const held = token === "" ? undefined : this.#tokens.get(digestHex(token));
    if (held === undefined) return fail("unauthorized", "Sign in again: this session has ended.");
    const device = this.#book.find(held.device);
    if (device === null || device.revokedAt !== null) return notPaired();
    if (login !== device.login) return wrongLogin();
    const now = this.#now();
    if (now - (this.#seen.get(device.id) ?? Number.NEGATIVE_INFINITY) >= SEEN_EVERY_MS) {
      this.#seen.set(device.id, now);
      this.#book.seen(device.id, iso(now));
    }
    return ok({ device, expires: held.expires });
  }

  /**
   * Checks the signature a device put on one request: over its method, its path with the query, the SHA-256 of its
   * body, its operation ID and a time close to now. The host applies a write with that ID once, so a request that was
   * recorded on the way and sent again changes nothing, and after the window it is refused here.
   */
  signed(device: DeviceRow, header: unknown, request: { readonly method: string; readonly path: string; readonly body: Uint8Array; readonly operation: string }): Result<null> {
    const parsed = parseSignatureHeader(header);
    if (parsed === null) return fail("unauthorized", "This request has to be signed by the phone's key.");
    if (Math.abs(this.#now() - parsed.time) > SIGNATURE_WINDOW_MS)
      return fail("unauthorized", "This request was signed too long ago, or the phone's clock is wrong. Sign it again.");
    let text: string;
    try {
      text = requestText({ host: this.hostId, device: device.id, method: request.method, path: request.path, body: digestHex(request.body), operation: request.operation, time: parsed.time });
    } catch {
      return fail("unauthorized", "This request can't be signed as it is.");
    }
    return signedBy(device.publicKey, text, parsed.signature) ? ok(null) : fail("unauthorized", "The request's signature does not match it.");
  }

  /** Stores where Apple or Google reach a device, or forgets it. The last registration the host takes stands. */
  setPushToken(device: DeviceRow, token: string | null, origin?: Origin): void {
    this.#effect(origin, () => this.#book.setPushToken(device.id, token));
  }

  /**
   * Revokes a device at once: its tokens and challenges are dropped, its push token is forgotten, and whoever holds
   * its open streams is told to end them. Its row stays, as the record of what it wrote.
   */
  revoke(id: string): Result<DeviceView> {
    const row = isDeviceId(id) ? this.#book.find(id) : null;
    if (row === null) return fail("not_found", "No phone with that ID is paired with this computer.");
    if (row.revokedAt !== null) return ok(viewOf(row));
    this.#book.revoke(row.id, iso(this.#now()));
    for (const [digest, token] of this.#tokens) if (token.device === row.id) this.#tokens.delete(digest);
    for (const [nonce, challenge] of this.#challenges) if (challenge.device === row.id) this.#challenges.delete(nonce);
    this.#seen.delete(row.id);
    this.#tell({ kind: "revoked", device: row.id });
    this.#tell({ kind: "changed" });
    return ok(viewOf(this.#book.find(row.id)!));
  }

  /** Forgets every token and challenge, and the pairing in progress. Phone access was turned off, or the host is closing. */
  forget(): void {
    this.#tokens.clear();
    this.#challenges.clear();
    this.#offer = null;
  }
}
