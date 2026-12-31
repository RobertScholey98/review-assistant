import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

// This module imports nothing from React Native, so Node can run it (scripts/check-spike-signing.mjs).
//
// Randomness: nothing here asks for random bytes. The caller makes the 32 bytes of a new key and passes them in.
// noble itself is another matter. When @noble/curves/ed25519.js is loaded it asks globalThis.crypto.getRandomValues
// for 16 bytes once, inside a try block (abstract/curve.js, probeRandomBytes). Where that works, every multiplication
// by a secret scalar, so every public key and every signature, asks for 16 more to blind the scalar (mulCTBlinded).
// Where it does not, noble multiplies without blinding and never asks again. A signature is the same bytes either
// way. So this code runs with or without a global crypto, and `scalarBlinding` says which of the two it got.

/** The first line of every signed message. It names the scheme, so a signature made for another purpose cannot pass. */
export const SCHEME = "revdoc-spike-v1";

export type SignedHeaders = {
  readonly "X-Spike-Key": string;
  readonly "X-Spike-Operation": string;
  readonly "X-Spike-Time": string;
  readonly "X-Spike-Signature": string;
};

export type SignedRequest = {
  readonly keyId: string;
  readonly method: string;
  /** The path with its query, exactly as it is sent. */
  readonly path: string;
  /** The body's bytes, or text that is sent as UTF-8. */
  readonly body: Uint8Array | string;
  readonly operation: string;
  /** Milliseconds since the epoch in decimal digits. */
  readonly time: string;
};

export const toHex = (bytes: Uint8Array): string => bytesToHex(bytes);
export const fromHex = (hex: string): Uint8Array => hexToBytes(hex);

/** Whether noble found a random source when it loaded, and so blinds the secret scalar. */
export const scalarBlinding = (): boolean =>
  typeof (globalThis as { crypto?: { getRandomValues?: unknown } }).crypto?.getRandomValues === "function";

/** The 32-byte public key of a 32-byte private key. The first call in a run also builds the curve's tables. */
export function publicKeyOf(secret: Uint8Array): Uint8Array {
  if (secret.length !== 32) throw new Error(`A private key is 32 bytes. This one is ${secret.length}.`);
  return ed25519.getPublicKey(secret);
}

/** The name the server gives a key: the first 16 hex characters of the SHA-256 of the public key. */
export const keyIdOf = (publicKey: Uint8Array): string => bytesToHex(sha256(publicKey)).slice(0, 16);

/** The part of an address that is signed: everything after the host. */
export const pathOf = (url: string): string => url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").replace(/#.*$/, "") || "/";

/** The bytes that are signed: six fields joined by a line feed. */
export function signedMessage(request: Omit<SignedRequest, "keyId">): Uint8Array {
  const body = typeof request.body === "string" ? utf8ToBytes(request.body) : request.body;
  const fields = [SCHEME, request.method.toUpperCase(), request.path, bytesToHex(sha256(body)), request.operation, request.time];
  return utf8ToBytes(fields.join("\n"));
}

/** Sign one request and give the four headers the server reads. */
export function signRequest(secret: Uint8Array, request: SignedRequest): SignedHeaders {
  if (secret.length !== 32) throw new Error(`A private key is 32 bytes. This one is ${secret.length}.`);
  return {
    "X-Spike-Key": request.keyId,
    "X-Spike-Operation": request.operation,
    "X-Spike-Time": request.time,
    "X-Spike-Signature": bytesToHex(ed25519.sign(signedMessage(request), secret)),
  };
}

/** The raw 64-byte signature of a message. The check script compares it with a published test vector. */
export const signBytes = (secret: Uint8Array, message: Uint8Array): Uint8Array => ed25519.sign(message, secret);

/** The middle value of a list of timings, and its ends. */
export function spread(values: readonly number[]): { medianMs: number; minMs: number; maxMs: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[middle] : ((sorted[middle - 1] ?? NaN) + (sorted[middle] ?? NaN)) / 2;
  return { medianMs: median ?? NaN, minMs: sorted[0] ?? NaN, maxMs: sorted[sorted.length - 1] ?? NaN };
}
