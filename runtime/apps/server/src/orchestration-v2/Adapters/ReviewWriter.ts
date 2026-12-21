import { createHash, randomBytes } from "node:crypto";

/** Only the owning revdoc process receives this binding. Shells receive the
 * opaque credential for their turn. No prompt, argv or persisted handles. */
export function reviewWriterToken(thread: string, run: string): string | undefined {
  if (!process.connected || process.env.REVIEW_PARENT_IPC !== "1" || !process.send) return;
  const token = randomBytes(32).toString("base64url");
  process.send({ kind: "review:writer", thread, run, hash: createHash("sha256").update(token).digest("hex") });
  return token;
}
