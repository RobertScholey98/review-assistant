import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, reason, IMAGE_TYPES, ok, parseBlobHash, type BlobHash, type Result, type ReviewId } from "../types";
import type { ReviewContext } from "./context";

const BLOB_MAX_BYTES = 32 * 1024 * 1024;
const IMAGE_MIMES = new Set(Object.values(IMAGE_TYPES));

/** Stores and validates content-addressed images shared by reviews. */
export class ReviewBlobs {
  readonly #ctx: ReviewContext;
  readonly #blobsDir: string;

  constructor(ctx: ReviewContext, blobsDir: string) {
    this.#ctx = ctx;
    this.#blobsDir = blobsDir;
  }

  #blobFile(hash: BlobHash): string {
    return join(this.#blobsDir, hash);
  }
  hasBlob(hash: BlobHash): boolean {
    return this.#ctx.store.blob(hash) !== null && existsSync(this.#blobFile(hash));
  }

  missingBlobs(hashes: readonly string[]): Result<{ readonly missing: readonly BlobHash[] }> {
    const missing: BlobHash[] = [];
    for (const raw of hashes) {
      const hash = parseBlobHash(raw);
      if (hash === null) return fail("usage", `"${raw}" is not an image hash`);
      if (!this.hasBlob(hash)) missing.push(hash);
    }
    return ok({ missing });
  }

  putBlob(hash: BlobHash, mime: string, bytes: Buffer): Result<{ readonly hash: BlobHash }> {
    if (!IMAGE_MIMES.has(mime)) return fail("usage", `${mime || "no content-type"} is not an image type the review keeps (png, webp, jpeg, gif, svg)`);
    if (bytes.length === 0 || bytes.length > BLOB_MAX_BYTES) return fail("usage", `an image is 1 byte to ${BLOB_MAX_BYTES / 1024 / 1024} MB`);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) return fail("usage", "the bytes sent don't hash to the name they were sent under");
    if (!this.hasBlob(hash)) {
      const file = this.#blobFile(hash);
      writeFileSync(`${file}.${process.pid}.tmp`, bytes);
      renameSync(`${file}.${process.pid}.tmp`, file);
      this.#ctx.store.insertBlob(hash, mime, bytes.length, this.#ctx.at());
    }
    return ok({ hash });
  }

  readBlob(hash: BlobHash): { readonly mime: string; readonly bytes: Buffer } | null {
    const row = this.#ctx.store.blob(hash);
    if (row === null) return null;
    try {
      return { mime: row.mime, bytes: readFileSync(this.#blobFile(hash)) };
    } catch {
      return null;
    }
  }

  removeFile(hash: BlobHash, id: ReviewId): void {
    try {
      rmSync(this.#blobFile(hash), { force: true });
    } catch (e) {
      this.#ctx.log(`couldn't remove the image file ${hash} of the deleted review ${id}: ${reason(e)}`);
    }
  }
}
