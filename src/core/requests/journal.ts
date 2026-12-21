import type { DatabaseSync } from "node:sqlite";
import { digest } from "../decisions/ranges";
import type { AgentChoice, ReviewId, ThreadId } from "../types";

export type Task = {
  role: "planner" | "heading" | "report" | "inventory" | "comparison";
  version: number;
  data: unknown;
  comparison: string;
  targets: string;
  document: string;
  exclusions: string[];
  sourcePaths?: readonly string[];
  /** Host-only sequence for a basis revisited after supersession. */
  predecessor?: number;
  title: string;
  message: string;
};
export const READER_INPUT_LIMIT = 112_000;
export type Budget = { agent: AgentChoice; attempts: number; timeout: number; maxInput: number; maxOutput: number };
export type Job = {
  id: number;
  digest: string;
  review: ReviewId;
  task: Task;
  budget: Budget;
  state: string;
  result: string | null;
  problem: string | null;
  n: number;
  thread: ThreadId | null;
  run: string | null;
  start: string;
  errors: string[];
};

// Keep experimental work invisible even to the unmodified v19 pending query.
// The assessment scheduler steps these jobs explicitly by id.
function storedState(role: Task["role"], state: string) {
  return role === "inventory" || role === "comparison" ? "observe/" + state : state;
}

/** Storing the input before dispatch lets a restarted app validate the exact
 * same answer. Only the host can consume it, inside the target transaction. */
export class ReaderJournal {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }
  add(review: ReviewId, task: Task, choice: AgentChoice, at: string, corrections: 0 | 1 | 2 = 2) {
    const budget: Budget = {
      agent: { ...choice, access: "read-only" },
      attempts: task.role === "report" ? 2 : 1 + corrections,
      timeout: 300000,
      maxInput: READER_INPUT_LIMIT,
      maxOutput: task.role === "heading" ? 8000 : 64000,
    };
    const hash = digest([task, budget]);
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO reader_job(review_id,role,contract,digest,input_json,policy_json,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(review, task.role, task.version, hash, JSON.stringify(task), JSON.stringify(budget), storedState(task.role, "queued"), at, at);
    return Number(
      this.#db
        .prepare("SELECT id FROM reader_job WHERE review_id=? AND role=? AND contract=? AND digest=?")
        .get(review, task.role, task.version, hash)!.id,
    );
  }
  pending() {
    return this.#db
      .prepare("SELECT id FROM reader_job WHERE state IN ('queued','correcting','starting','running','answered') ORDER BY id")
      .all()
      .map((row) => Number(row.id));
  }
  get(id: number): Job | undefined {
    const row = this.#db
      .prepare(
        `SELECT j.*,a.n,a.thread,a.run,a.errors_json,a.started_at FROM reader_job j LEFT JOIN reader_attempt a
      ON a.job=j.id AND a.n=(SELECT max(n) FROM reader_attempt WHERE job=j.id) WHERE j.id=?`,
      )
      .get(id);
    if (!row) return;
    return {
      id,
      digest: String(row.digest),
      review: row.review_id as ReviewId,
      task: JSON.parse(String(row.input_json)),
      budget: JSON.parse(String(row.policy_json)),
      state: String(row.state).replace(/^observe\//, ""),
      result: row.result_json === null ? null : JSON.parse(String(row.result_json)),
      problem: row.problem as string | null,
      n: Number(row.n),
      thread: row.thread as ThreadId | null,
      run: row.run as string | null,
      start: String(row.started_at ?? row.created_at),
      errors: JSON.parse(String(row.errors_json ?? "[]")),
    };
  }
  set(job: Job, state: string, at: string, problem: string | null = null, result: string | null = null, errors: string[] = []) {
    const updated = this.#db
      .prepare("UPDATE reader_job SET state=?,updated_at=?,problem=?,result_json=? WHERE id=? AND state=? AND review_id=? AND digest=? AND ?=coalesce((SELECT max(n) FROM reader_attempt WHERE job=?),0)")
      .run(
        storedState(job.task.role, state),
        at,
        problem,
        result === null ? null : JSON.stringify(result),
        job.id,
        storedState(job.task.role, job.state),
        job.review, job.digest, job.n, job.id,
      );
    if (!updated.changes) return false;
    if (state === "starting")
      this.#db.prepare("INSERT INTO reader_attempt(job,n,state,started_at) VALUES (?,?,'starting',?)").run(job.id, job.n + 1, at);
    else if (job.n && job.state !== "answered" && job.state !== "correcting")
      this.#db
        .prepare("UPDATE reader_attempt SET state=?,ended_at=?,errors_json=? WHERE job=? AND n=?")
        .run(state, at, JSON.stringify(errors), job.id, job.n);
    return true;
  }
  identify(job: Job, run: string) {
    return this.#db
      .prepare(
        `UPDATE reader_attempt SET run=?
      WHERE job=? AND n=? AND thread=? AND state='running' AND run IS NULL
        AND EXISTS(SELECT 1 FROM reader_job WHERE id=? AND state='running' AND review_id=? AND digest=?)`,
      )
      .run(run, job.id, job.n, job.thread, job.id, job.review, job.digest).changes;
  }
  started(job: Job, thread: ThreadId, run: string | null, at: string) {
    // A deleted review can free the numeric job ID during an async start.
    const active = this.get(job.id);
    if (!active || active.review !== job.review || active.digest !== job.digest || active.n !== job.n + 1 || active.thread) return false;
    const {
      id,
      task: { role },
    } = job;
    this.#db
      .prepare(
        "UPDATE reader_attempt SET thread=?,run=?,state=CASE WHEN state='starting' THEN 'running' ELSE state END WHERE job=? AND n=?",
      )
      .run(thread, run, id, job.n + 1);
    return !!this.#db
      .prepare("UPDATE reader_job SET state=?,updated_at=? WHERE id=? AND state=?")
      .run(storedState(role, "running"), at, id, storedState(role, "starting")).changes;
  }
}
