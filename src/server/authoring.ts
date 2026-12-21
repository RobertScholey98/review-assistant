import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const keyFile = (home: string) => join(home, "authoring.key");
const sign = (key: Buffer, scope: string, path: string, body: unknown) =>
  createHmac("sha256", key).update(scope).update("\0").update(path).update("\0")
    .update(Buffer.isBuffer(body) ? body : JSON.stringify(body)).digest("hex");

/** Separate from discovery/read access. The local CLI signs exactly one operation for
 * this instance. The key never leaves the local account or travels over HTTP. */
export function localSignature(home: string, path: string, body: unknown) {
  const scope = Date.now() + "." + randomBytes(16).toString("hex");
  return scope + "." + sign(readFileSync(keyFile(home)), scope, path, body);
}

export function authoring(home: string) {
  const key = randomBytes(32);
  const temp = keyFile(home) + "." + process.pid;
  writeFileSync(temp, key, { mode: 0o600, flag: "wx" });
  renameSync(temp, keyFile(home));
  const used = new Map<string, number>();
  return (signature: string, path: string, body: unknown) => {
    const parts = /^(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(signature);
    if (!parts) return false;
    const [, time, nonce, mac] = parts;
    const now = Date.now();
    for (const [id, expires] of used) if (expires < now) used.delete(id);
    if (Math.abs(now - Number(time)) > 60_000 || used.has(nonce!)) return false;
    if (!timingSafeEqual(Buffer.from(mac!), Buffer.from(sign(key, time + "." + nonce, path, body)))) return false;
    used.set(nonce!, Number(time) + 60_000);
    return true;
  };
}
