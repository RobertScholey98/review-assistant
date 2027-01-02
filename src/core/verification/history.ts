/** SQL only: every test run and the revision it was on, and which commands the user requires. */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { ReviewId } from "../types";
import type { PlanStep, Revision, TestOutcome, TestRun } from "./types";

/** How many runs of a review are kept, beside the latest of each command and outcome. Pruning must not clear a failure. */
const KEEP = 100;

/** `command` is the digest of what ran, to tell a result of an earlier version of the script. Its log is read on its own. */
export type StoredRun = Omit<TestRun, "log"> & { readonly command: string };
export type Finish = { readonly outcome: TestOutcome; readonly exitCode: number | null; readonly detail: string | null; readonly changedDuringRun: boolean; readonly log: string };

/** `setAside` is the failed run the user let go of, once the project had dropped its command. */
export type Choice = { readonly required: boolean; readonly setAside: string | null };

const read = (row: Record<string, SQLOutputValue>): StoredRun => ({
  id: String(row.id),
  plan: String(row.plan),
  command: String(row.command),
  steps: JSON.parse(String(row.steps_json)) as PlanStep[],
  revision: { folder: String(row.folder), branch: String(row.branch), head: String(row.head), inputs: String(row.inputs), uncommitted: Number(row.uncommitted) },
  outcome: String(row.outcome) as TestRun["outcome"],
  exitCode: row.exit_code === null ? null : Number(row.exit_code),
  detail: row.detail === null ? null : String(row.detail),
  changedDuringRun: row.changed_during_run === 1,
  startedAt: String(row.started_at),
  finishedAt: row.finished_at === null ? null : String(row.finished_at),
});

export class RunHistory {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Runs a closed app left unfinished have no result. Their processes are not looked for: an old pid may be anyone's now. */
  recoverInterrupted(): void {
    this.#db.prepare("UPDATE verification_run SET outcome = 'interrupted', detail = ?, finished_at = ? WHERE outcome = 'running'").run(
      "revdoc closed before the tests finished.",
      new Date().toISOString(),
    );
  }

  start(id: string, review: ReviewId, plan: string, command: string, steps: readonly PlanStep[], on: Revision): void {
    this.#db
      .prepare(
        `INSERT INTO verification_run(id, n, review_id, plan, command, steps_json, folder, branch, head, inputs, uncommitted, outcome, started_at)
         VALUES (?, (SELECT coalesce(max(n), 0) + 1 FROM verification_run WHERE review_id = ? AND plan = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      )
      .run(id, review, plan, review, plan, command, JSON.stringify(steps), on.folder, on.branch, on.head, on.inputs, on.uncommitted, new Date().toISOString());
    this.#db
      .prepare(`DELETE FROM verification_run WHERE review_id = ? AND outcome <> 'running' AND seq NOT IN (SELECT seq FROM verification_run WHERE review_id = ? ORDER BY seq DESC LIMIT ?)
                AND seq NOT IN (SELECT max(seq) FROM verification_run WHERE review_id = ? GROUP BY plan, outcome)`)
      .run(review, review, KEEP, review);
  }

  /**
   * The newest run of a command, and how many of its runs came after the one named, or how many there were at all with
   * null. Each run is numbered among its command's runs of the review, so the count holds after the ones between were
   * deleted. The newest is never deleted, so a number is never given twice. Null when no stored run of the command has
   * the id.
   */
  after(review: ReviewId, plan: string, run: string | null): { readonly count: number; readonly last: string | null } | null {
    const last = this.#db.prepare("SELECT id, n FROM verification_run WHERE review_id = ? AND plan = ? ORDER BY seq DESC LIMIT 1").get(review, plan);
    const from = run === null ? { n: 0 } : this.#db.prepare("SELECT n FROM verification_run WHERE review_id = ? AND plan = ? AND id = ?").get(review, plan, run);
    return from ? { count: Number(last?.n ?? 0) - Number(from.n), last: last ? String(last.id) : null } : null;
  }

  /** A run writes its own row, once. A late end can't touch a newer run, or a result already written. */
  finish(id: string, end: Finish): void {
    this.#db
      .prepare("UPDATE verification_run SET outcome = ?, exit_code = ?, detail = ?, changed_during_run = ?, log = ?, finished_at = ? WHERE id = ? AND outcome = 'running'")
      .run(end.outcome, end.exitCode, end.detail, end.changedDuringRun ? 1 : 0, end.log, new Date().toISOString(), id);
  }

  choices(review: ReviewId): ReadonlyMap<string, Choice> {
    const rows = this.#db.prepare("SELECT plan, required, set_aside FROM verification_choice WHERE review_id = ? ORDER BY plan").all(review);
    return new Map(rows.map((row) => [String(row.plan), { required: row.required === 1, setAside: row.set_aside === null ? null : String(row.set_aside) }]));
  }

  choose(review: ReviewId, plan: string, { required, setAside }: Choice): void {
    this.#db
      .prepare("INSERT INTO verification_choice(review_id, plan, required, set_aside) VALUES (?, ?, ?, ?) ON CONFLICT(review_id, plan) DO UPDATE SET required = excluded.required, set_aside = excluded.set_aside")
      .run(review, plan, required ? 1 : 0, setAside);
  }

  log(id: string): string {
    return String(this.#db.prepare("SELECT log FROM verification_run WHERE id = ?").get(id)?.log ?? "");
  }

  /** Newest first. */
  runs(review: ReviewId): StoredRun[] {
    return this.#db.prepare("SELECT id, plan, command, steps_json, folder, branch, head, inputs, uncommitted, outcome, exit_code, detail, changed_during_run, started_at, finished_at FROM verification_run WHERE review_id = ? ORDER BY seq DESC").all(review).map(read);
  }
}
