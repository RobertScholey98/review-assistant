/**
 * What a phone and a host say to each other to pair, to sign in and to sign a request. Nothing here uses Node, so the
 * phone app imports this file and builds the same texts the host checks. docs/v2/devices.md describes the exchange.
 *
 * Every signature is made with an Ed25519 key over one of the texts below. A key is its 32 raw bytes and a signature
 * its 64, both in base64url without padding.
 */

/** The version in the pairing link and in each text that is signed. A host refuses a version it does not know. */
export const DEVICE_PROTOCOL = 1;

/** How long a pairing code on the computer can be used. */
export const PAIRING_MS = 5 * 60_000;
/** How long a sign-in challenge can be answered. */
export const CHALLENGE_MS = 60_000;
/** How long a session token lasts. The phone signs a new challenge for the next one. */
export const TOKEN_MS = 15 * 60_000;
/** How far a signed request's time may be from the host's clock, either way. */
export const SIGNATURE_WINDOW_MS = 5 * 60_000;

/** The header a signed request carries its time and signature in: `v1.<time in ms>.<signature>`. */
export const SIGNATURE_HEADER = "x-review-signature";

/**
 * What a device may do. `read` reads reviews and reports where it is reading. `review` decides, marks and writes
 * comments that are not sent. `direct` sends work to the writer, answers its prompts, runs tests and finishes.
 */
export const CAPABILITIES = ["read", "review", "direct"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const PLATFORMS = ["ios", "android"] as const;
export type DevicePlatform = (typeof PLATFORMS)[number];

const KEY = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const HOST_ID = /^h_[A-Za-z0-9_-]{22}$/;
const DEVICE_ID = /^d_[A-Za-z0-9_-]{22}$/;

export const isKey = (value: unknown): value is string => typeof value === "string" && KEY.test(value);
export const isSignature = (value: unknown): value is string => typeof value === "string" && SIGNATURE.test(value);
/** A pairing secret and a sign-in nonce are 32 random bytes, written as a key is. */
export const isSecret = isKey;
export const isHostId = (value: unknown): value is string => typeof value === "string" && HOST_ID.test(value);
export const isDeviceId = (value: unknown): value is string => typeof value === "string" && DEVICE_ID.test(value);

const NAME_MAX = 64;

/**
 * The name a phone gives itself, as the computer shows it: trimmed, 1 to 64 characters, and no control character, so
 * it can't break a line or hide text where it is shown. Null for anything else.
 */
export function parseDeviceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  // Counted in code points, as a person counts them.
  if (name === "" || [...name].length > NAME_MAX || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return null;
  return name;
}

/**
 * One text to sign: a first line that says what it is for, then one field a line. A field holding a line break would
 * let one text read as another, so it is refused. Free text, such as a name, goes in as JSON, which has none.
 */
function text(purpose: string, fields: readonly (string | number)[]): string {
  const lines = fields.map(String);
  if (lines.some((line) => /[\r\n]/.test(line))) throw new Error("A signed field can't hold a line break.");
  return [`revdoc-device-v${DEVICE_PROTOCOL} ${purpose}`, ...lines].join("\n");
}

/** What the pairing link holds, which the computer shows as a QR code. */
export type PairLink = {
  /** Where the host's device listener answers: `https://<tailnet name>:<port>`, with nothing after it. */
  readonly url: string;
  readonly host: string;
  /** The host's public key. The phone checks the host's answers against it from then on. */
  readonly hostKey: string;
  /** Good for one pairing, for five minutes. */
  readonly secret: string;
};

const PAIR_LINK = "revdoc://pair";

export function pairLink(link: PairLink): string {
  const query = new URLSearchParams({ v: String(DEVICE_PROTOCOL), url: link.url, host: link.host, key: link.hostKey, secret: link.secret });
  return `${PAIR_LINK}?${query.toString()}`;
}

/** The origin of a device listener, or null: HTTPS, a host name, an optional port, and nothing else. */
export function parseHostUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^https:\/\/([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)(:([1-9][0-9]{0,4}))?$/.exec(value);
  if (match === null || value.length > 300) return null;
  return match[6] !== undefined && Number(match[6]) > 65535 ? null : value;
}

/** Reads a scanned pairing link. Null for anything that is not one, a link of another version included. */
export function parsePairLink(scanned: string): PairLink | null {
  if (!scanned.startsWith(`${PAIR_LINK}?`)) return null;
  const query = new URLSearchParams(scanned.slice(PAIR_LINK.length + 1));
  const names = [...query.keys()].sort().join();
  if (names !== "host,key,secret,url,v" || query.get("v") !== String(DEVICE_PROTOCOL)) return null;
  const url = parseHostUrl(query.get("url"));
  const host = query.get("host");
  const hostKey = query.get("key");
  const secret = query.get("secret");
  return url !== null && isHostId(host) && isKey(hostKey) && isSecret(secret) ? { url, host, hostKey, secret } : null;
}

/** What a phone sends to pair. `proof` is its signature over `pairText`, which shows it holds the key it offers. */
export type PairRequest = {
  readonly v: number;
  readonly secret: string;
  readonly name: string;
  readonly platform: DevicePlatform;
  readonly key: string;
  readonly proof: string;
};

/**
 * What the host answers. `signature` is the host's over `pairedText`, so the phone knows the answer came from the host
 * whose key was in the link. Nothing is granted yet: the computer's user still has to allow it.
 */
export type PairReply = {
  readonly device: string;
  readonly host: string;
  /** What to call the computer, for the phone's list of hosts. */
  readonly hostName: string;
  /** The six digits both screens show. The phone also works them out itself, with `pairCodeText` and `pairCode`. */
  readonly code: string;
  /** When the wait for the computer's user ends. */
  readonly expiresAt: string;
  readonly signature: string;
};

type Pairing = { readonly host: string; readonly hostKey: string; readonly secret: string; readonly deviceKey: string };

/** What the phone signs to pair. */
export const pairText = (p: Pairing & { readonly name: string; readonly platform: string }): string =>
  text("pair", [p.host, p.hostKey, p.secret, p.deviceKey, p.platform, JSON.stringify(p.name)]);

/** What the host signs in its answer to a pairing. */
export const pairedText = (p: Pairing & { readonly device: string }): string =>
  text("paired", [p.host, p.hostKey, p.secret, p.deviceKey, p.device]);

/** The text whose SHA-256 gives the pairing code. Both sides hash it, each with its own library. */
export const pairCodeText = (p: Omit<Pairing, "host">): string => text("code", [p.hostKey, p.deviceKey, p.secret]);

/** The six digits of a pairing code, from the SHA-256 of `pairCodeText`. */
export function pairCode(digest: Uint8Array): string {
  if (digest.length < 4) throw new Error("A pairing code is made from a whole digest.");
  const n = ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0;
  return String(n % 1_000_000).padStart(6, "0");
}

/** What a phone signs to sign in: the nonce the host gave this device a moment ago. */
export const signInText = (p: { readonly host: string; readonly device: string; readonly nonce: string }): string =>
  text("sign-in", [p.host, p.device, p.nonce]);

/**
 * What the host signs in its answer to a challenge. `random` is 32 bytes the phone made for this one sign-in, so an
 * answer the host gave before is none to this one. It shows the phone that it has reached the host it was paired with,
 * and not a program that took the host's port while the host was not running.
 */
export const challengeText = (p: { readonly host: string; readonly device: string; readonly random: string; readonly nonce: string }): string =>
  text("challenge", [p.host, p.device, p.random, p.nonce]);

export type ChallengeRequest = { readonly device: string; readonly random: string };
/** `signature` is the host's over `challengeText`. A phone checks it against the key from the pairing link before it signs in. */
export type Challenge = { readonly nonce: string; readonly expiresAt: string; readonly signature: string };
export type SignInRequest = { readonly device: string; readonly nonce: string; readonly signature: string };
/** `waiting` while the computer's user has not answered the pairing yet. No token is given until they allow it. */
export type SignInReply =
  | { readonly state: "waiting"; readonly expiresAt: string }
  | { readonly state: "ready"; readonly token: string; readonly expiresAt: string; readonly capabilities: readonly Capability[] };

/**
 * What a phone signs for one request. `path` is the request's path with its query, as sent. `body` is the SHA-256 of
 * the body's bytes in hex, and of no bytes when there is no body. `operation` is the ID in `x-review-operation`. So a
 * signature is good for that one write alone, and the host applies a write with that ID once.
 */
export const requestText = (p: {
  readonly host: string; readonly device: string; readonly method: string; readonly path: string;
  readonly body: string; readonly operation: string; readonly time: number;
}): string => text("request", [p.host, p.device, p.method, p.path, p.body, p.operation, p.time]);

/** The value of the signature header. */
export const signatureHeader = (time: number, signature: string): string => `v${DEVICE_PROTOCOL}.${time}.${signature}`;

/** Reads a signature header. Null for another version or form. */
export function parseSignatureHeader(value: unknown): { readonly time: number; readonly signature: string } | null {
  if (typeof value !== "string") return null;
  const match = /^v(\d+)\.(\d{13})\.([A-Za-z0-9_-]{86})$/.exec(value);
  return match === null || Number(match[1]) !== DEVICE_PROTOCOL ? null : { time: Number(match[2]), signature: match[3]! };
}
