import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import {
  DEVICE_PROTOCOL, challengeText, pairCode, pairCodeText, pairText, pairedText, requestText, signInText, signatureHeader,
  type Challenge, type DevicePlatform, type PairLink, type PairReply, type PairRequest, type SignInRequest,
} from "../src/core/devices/protocol";
import { signedBy } from "../src/core/devices/hostKey";

/**
 * What the phone app does with its key, for tests: it makes a key pair, answers a pairing link, signs a challenge and
 * signs a request. It holds no connection, so a test decides what is sent where, and can send it twice or change it.
 */
export type TestPhone = {
  readonly key: string;
  readonly name: string;
  readonly platform: DevicePlatform;
  sign(text: string): string;
  /** The body of a pairing request for a scanned link. */
  pairRequest(link: PairLink): PairRequest;
  /** Whether the host's answer is signed by the key in the link and shows the code this phone works out itself. */
  trusts(link: PairLink, reply: PairReply): boolean;
  /** Whether the host that answered a challenge is the one this phone was paired with. */
  knows(link: PairLink, device: string, random: string, challenge: Challenge): boolean;
  signIn(host: string, device: string, nonce: string): SignInRequest;
  /** The signature header for one request. `body` is the exact text sent, or undefined when there is none. */
  signature(request: { host: string; device: string; method: string; path: string; body?: string; operation: string; time?: number }): string;
};

/** The value a phone makes for one sign-in, which the host signs. */
export const phoneRandom = (): string => randomBytes(32).toString("base64url");

const raw = (key: KeyObject): string => String(createPublicKey(key).export({ format: "jwk" }).x);

export function testPhone(name = "Test phone", platform: DevicePlatform = "ios"): TestPhone {
  const { privateKey } = generateKeyPairSync("ed25519");
  const key = raw(privateKey);
  const signText = (text: string) => sign(null, Buffer.from(text, "utf8"), privateKey).toString("base64url");
  return {
    key,
    name,
    platform,
    sign: signText,
    pairRequest: (link) => ({
      v: DEVICE_PROTOCOL, secret: link.secret, name, platform, key,
      proof: signText(pairText({ host: link.host, hostKey: link.hostKey, secret: link.secret, deviceKey: key, name, platform })),
    }),
    trusts: (link, reply) =>
      reply.host === link.host
      && signedBy(link.hostKey, pairedText({ host: link.host, hostKey: link.hostKey, secret: link.secret, deviceKey: key, device: reply.device }), reply.signature)
      && reply.code === pairCode(createHash("sha256").update(pairCodeText({ hostKey: link.hostKey, deviceKey: key, secret: link.secret })).digest()),
    knows: (link, device, random, { nonce, signature }) => signedBy(link.hostKey, challengeText({ host: link.host, device, random, nonce }), signature),
    signIn: (host, device, nonce) => ({ device, nonce, signature: signText(signInText({ host, device, nonce })) }),
    signature: ({ host, device, method, path, body, operation, time = Date.now() }) =>
      signatureHeader(time, signText(requestText({ host, device, method, path, body: createHash("sha256").update(body ?? "").digest("hex"), operation, time }))),
  };
}
