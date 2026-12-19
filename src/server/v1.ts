import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { V1Archive } from "../core/home";
import { zBranded } from "../core/parse";
import { parseReviewId } from "../core/types";
import { dbFile, reviewHome } from "./appData";

const summary = z.object({
  id: zBranded(z.string(), parseReviewId, "review id"),
  title: z.string(), projectName: z.string(), path: z.string(),
  base: z.string(), tip: z.string(), settledAt: z.string().nullable(), activeAt: z.string(),
});

function inventory(db: DatabaseSync, external: boolean): V1Archive {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  // The last release used schema 14. An external development build could mark
  // that folder before upgrading it through 15 and adding review_private at 16.
  if (version < 1 || version > (external ? 16 : 14) || tables.has("review_private") !== (version === 16) ||
      tables.has("v1_resolution") ||
      !["project", "review", "thread", "item_revision", "verdict"].every(name => tables.has(name))) {
    throw new Error("Unrecognised v1 schema");
  }
  const settled = db.prepare("PRAGMA table_info(review)").all().some(row => row.name === "settled_at") ? "settled_at" : "archived_at";
  const rows = db.prepare(`SELECT r.id, r.title, r.base, r.tip, r.created_at AS activeAt,
    r.${settled} AS settledAt, p.repo_path AS path, p.name AS projectName
    FROM review r JOIN project p ON p.id = r.project_id ORDER BY r.created_at DESC`).all();
  return { reviews: rows.map(row => summary.parse(row)) };
}

function stamp(path: string) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

/** Inspect the last installed v1 profile once at launch. Even a read-only SQLite connection
 * can create WAL sidecars. Give SQLite a disposable copy and leave the original alone. */
export function readV1Archive(home: string, env: NodeJS.ProcessEnv = process.env): V1Archive | undefined {
  if (env.REVIEW_HOME || resolve(home) !== resolve(reviewHome(env))) return;
  const folder = join(dirname(home), "review-assistant");
  const source = dbFile(folder);
  if (!existsSync(source)) return;
  try {
    const marker = join(folder, "runtime-mode");
    const marked = existsSync(marker);
    if (marked && readFileSync(marker, "utf8") !== "external") return;
    const temp = mkdtempSync(join(tmpdir(), "review-v1-"));
    try {
      const wal = source + "-wal";
      const before = stamp(source);
      const log = stamp(wal);
      copyFileSync(source, dbFile(temp));
      if (log) copyFileSync(wal, dbFile(temp) + "-wal");
      if (before !== stamp(source) || log !== stamp(wal)) throw new Error("Profile changed during copy");
      const db = new DatabaseSync(dbFile(temp), { readOnly: true });
      try {
        const archive = inventory(db, marked);
        return archive.reviews.length ? archive : undefined;
      } finally {
        db.close();
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  } catch {
    return { reviews: [], problem: "Couldn’t read the v1 reviews. Close v1 and restart Review Assistant to try again." };
  }
}
