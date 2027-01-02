import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isKey, isSignature } from "./protocol";

/**
 * The host's own signing key. Its public half goes into every pairing link, and a phone checks the host's answers
 * against it from then on, so it has to stay the same from one run of the host to the next.
 */
export type HostKey = {
  /** Names this host to a phone that is paired with several: `h_` and 22 characters made from the public key. */
  readonly id: string;
  /** The 32 raw bytes of the public key, in base64url. */
  readonly publicKey: string;
  /** Signs a text of `protocol.ts`, and answers the signature in base64url. */
  sign(text: string): string;
};

const rawPublic = (key: KeyObject): string => {
  const { x } = createPublicKey(key).export({ format: "jwk" });
  if (!isKey(x)) throw new Error("not an Ed25519 key");
  return x;
};

const sha256 = (bytes: string | Uint8Array): Buffer => createHash("sha256").update(bytes).digest();

function hostKeyOf(key: KeyObject): HostKey {
  const publicKey = rawPublic(key);
  return {
    id: `h_${sha256(Buffer.from(publicKey, "base64url")).subarray(0, 16).toString("base64url")}`,
    publicKey,
    sign: (text) => sign(null, Buffer.from(text, "utf8"), key).toString("base64url"),
  };
}

/**
 * Reads the host's key from `path`, or makes it there on first use. The file holds the private key and is written for
 * its owner alone. A file that is there and can't be read as a key is never replaced: every paired phone trusts the key
 * it held, so a new one would quietly end all of them.
 */
export function loadHostKey(path: string): HostKey {
  let pem: string | null = null;
  try {
    pem = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`revdoc couldn't read its device key at ${path}: ${(e as Error).message}`);
  }
  if (pem !== null) {
    try {
      const key = createPrivateKey(pem);
      if (key.asymmetricKeyType !== "ed25519") throw new Error("not an Ed25519 key");
      return hostKeyOf(key);
    } catch {
      throw new Error(`${path} is not the device key revdoc wrote. Phones paired with this computer trust that key. To start over, turn phone access off, delete the file, and pair each phone again.`);
    }
  }
  const { privateKey } = generateKeyPairSync("ed25519");
  const unfinished = `${path}.${process.pid}`;
  // One host serves a home at a time, so nobody else writes this name. `wx` still refuses to follow a file left there.
  rmSync(unfinished, { force: true });
  writeFileSync(unfinished, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  renameSync(unfinished, path);
  return hostKeyOf(privateKey);
}

/** A key that is written nowhere and lasts as long as the process. For a service that no phone outlives, such as one in a test. */
export const ephemeralHostKey = (): HostKey => hostKeyOf(generateKeyPairSync("ed25519").privateKey);

/**
 * Whether `signature` is the one the holder of `publicKey` makes over `text`. Both are base64url, as `protocol.ts` has
 * them. Anything that is not a key or a signature is simply not a match.
 */
export function signedBy(publicKey: string, text: string, signature: string): boolean {
  if (!isKey(publicKey) || !isSignature(signature)) return false;
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
    return verify(null, Buffer.from(text, "utf8"), key, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

export const digestHex = (bytes: string | Uint8Array): string => sha256(bytes).toString("hex");
export const digestBytes = (bytes: string | Uint8Array): Uint8Array => sha256(bytes);
