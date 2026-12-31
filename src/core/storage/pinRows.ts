import type { DatabaseSync } from "node:sqlite";
import type { GitState, ReviewId } from "../types";

/** What became of a commit a review needs kept. docs/v2/sync-records.md says when each is tried again. */
export type PinState = "wanted" | "held" | "failed" | "gone";

/** The pins of a deleted review that are still in its repository. */
export type Release = { readonly review: ReviewId; readonly repoGit: string; readonly shas: readonly string[] };

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The three commits a comparison was made from. */
export const commitsOf = (git: Extract<GitState, { kind: "ok" }>): string[] => [git.baseSha, git.mergeBase, git.tipSha];

/** Which commits each review needs kept, and which pins are left to remove. SQL only: `ReviewPins` writes the refs. */
export class PinRows {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Called in the transaction that stores what needs the commits. A commit that was gone is looked for again. */
  want(id: ReviewId, commits: readonly string[]): void {
    const save = this.#db.prepare(`INSERT INTO review_pin(review_id, sha, state) VALUES (?, ?, 'wanted')
      ON CONFLICT(review_id, sha) DO UPDATE SET state = 'wanted' WHERE state = 'gone'`);
    for (const sha of new Set(commits)) if (COMMIT.test(sha)) save.run(id, sha);
  }

  of(id: ReviewId): Map<string, PinState> {
    return new Map(this.#db.prepare("SELECT sha, state FROM review_pin WHERE review_id = ? ORDER BY sha").all(id)
      .map((row) => [String(row.sha), row.state as PinState]));
  }

  set(id: ReviewId, sha: string, state: PinState): void {
    this.#db.prepare("UPDATE review_pin SET state = ? WHERE review_id = ? AND sha = ?").run(state, id, sha);
  }

  /** Every review with a commit to keep, by the repository its project is in. */
  byRepository(): Map<string, Map<ReviewId, Map<string, PinState>>> {
    const found = new Map<string, Map<ReviewId, Map<string, PinState>>>();
    for (const row of this.#db.prepare(`SELECT j.repo_git, p.review_id, p.sha, p.state FROM review_pin p
      JOIN review r ON r.id = p.review_id JOIN project j ON j.id = r.project_id ORDER BY j.repo_git, p.review_id, p.sha`).all()) {
      const repo = String(row.repo_git);
      const id = String(row.review_id) as ReviewId;
      const reviews = found.get(repo) ?? new Map<ReviewId, Map<string, PinState>>();
      const pins = reviews.get(id) ?? new Map<string, PinState>();
      found.set(repo, reviews.set(id, pins.set(String(row.sha), row.state as PinState)));
    }
    return found;
  }

  /** Called in the transaction that deletes the review, before its rows go. */
  release(id: ReviewId): void {
    this.#db.prepare(`INSERT OR IGNORE INTO review_pin_release(review_id, sha, repo_git)
      SELECT p.review_id, p.sha, j.repo_git FROM review_pin p
      JOIN review r ON r.id = p.review_id JOIN project j ON j.id = r.project_id WHERE p.review_id = ?`).run(id);
  }

  releases(): Release[] {
    const found = new Map<string, { review: ReviewId; repoGit: string; shas: string[] }>();
    for (const row of this.#db.prepare("SELECT review_id, sha, repo_git FROM review_pin_release ORDER BY review_id, sha").all()) {
      const review = String(row.review_id) as ReviewId;
      const one = found.get(review) ?? { review, repoGit: String(row.repo_git), shas: [] };
      one.shas.push(String(row.sha));
      found.set(review, one);
    }
    return [...found.values()];
  }

  /** Git has removed the review's pins. */
  released(id: ReviewId): void {
    this.#db.prepare("DELETE FROM review_pin_release WHERE review_id = ?").run(id);
  }
}
