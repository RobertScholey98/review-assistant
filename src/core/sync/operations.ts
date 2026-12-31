import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { fail, ok, reason, type Failure, type Result, type ReviewId } from "../types";
import type { ClientId, Origin } from "./client";

/** The request header a client gives a write's ID in. */
export const OPERATION_HEADER = "x-review-operation";
/** The form of an ID. A UUID fits. */
export const OPERATION_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * How long a row is kept, counted from when its write began. It is deleted after that, and the host would then take
 * the same ID for a new write. So a client must not send an ID again once 30 days have passed.
 */
export const OPERATION_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Old rows are deleted when the runner is made, and then at most this often, as a write begins. */
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
/** The most that is kept of one answer. A larger one is recorded as answered, without what it said. */
export const OUTCOME_MAX_BYTES = 256 * 1024;

export type OperationState = "running" | "applied" | "done" | "interrupted";

/**
 * What is kept of an answer. A success keeps `kept`, or nothing when the answer is read again from current state. A
 * refusal keeps its failure. `dropped` marks an answer that was too large to keep.
 */
export type Outcome = { readonly ok: boolean; readonly kept?: unknown; readonly error?: Failure; readonly dropped?: true };

/** One client's write, as its row holds it. The body is never stored. */
export type OperationRow = {
  readonly client: ClientId;
  readonly operation: string;
  readonly digest: string;
  readonly method: string;
  readonly path: string;
  /** What the body named, such as an action's or a mark's kind. Null when it named none. */
  readonly kind: string | null;
  readonly state: OperationState;
  readonly outcome: Outcome | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
};

/** The SQL for `client_operation`, on the store's connection. The caller owns any transaction. */
export class OperationBook {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Prepared on first use. The store makes this book before `migrate` has made the table. */
  #sql(text: string): StatementSync {
    let cached = this.#statements.get(text);
    if (!cached) this.#statements.set(text, (cached = this.#db.prepare(text)));
    return cached;
  }

  find(client: ClientId, operation: string): OperationRow | null {
    const row = this.#sql("SELECT * FROM client_operation WHERE client=? AND operation=?").get(client, operation);
    if (!row) return null;
    return {
      client: String(row.client) as ClientId,
      operation: String(row.operation),
      digest: String(row.digest),
      method: String(row.method),
      path: String(row.path),
      kind: row.kind == null ? null : String(row.kind),
      state: String(row.state) as OperationState,
      outcome: row.outcome_json == null ? null : (JSON.parse(String(row.outcome_json)) as Outcome),
      startedAt: String(row.started_at),
      endedAt: row.ended_at == null ? null : String(row.ended_at),
    };
  }

  /** Takes a write: its row starts as `running`. */
  begin(row: Pick<OperationRow, "client" | "operation" | "digest" | "method" | "path" | "kind">, at: string): void {
    this.#sql("INSERT INTO client_operation(client,operation,digest,method,path,kind,state,started_at) VALUES (?,?,?,?,?,?,'running',?)")
      .run(row.client, row.operation, row.digest, row.method, row.path, row.kind, at);
  }

  /**
   * Says a write's effect is committed. `Store.effect` calls it inside the transaction that makes the effect, so the
   * two land together or not at all. It changes nothing when the client gave no ID or the ID has no running row.
   */
  applied(origin: Origin): void {
    if (origin.operation === null) return;
    this.#sql("UPDATE client_operation SET state='applied' WHERE client=? AND operation=? AND state='running'").run(origin.client, origin.operation);
  }

  /** Records the answer. */
  finish(client: ClientId, operation: string, outcome: Outcome, at: string): void {
    this.#sql("UPDATE client_operation SET state='done',outcome_json=?,ended_at=? WHERE client=? AND operation=? AND state IN ('running','applied')")
      .run(JSON.stringify(outcome), at, client, operation);
  }

  /** Gives up on a write that a dead host left running. `outcome` is the refusal it answers from now on. */
  interrupt(client: ClientId, operation: string, outcome: Outcome, at: string): void {
    this.#sql("UPDATE client_operation SET state='interrupted',outcome_json=?,ended_at=? WHERE client=? AND operation=? AND state='running'")
      .run(JSON.stringify(outcome), at, client, operation);
  }

  /** Whether the review's own receipts hold this ID. Such a receipt is committed with the write it stands for. */
  receipted(review: ReviewId, operation: string): boolean {
    return this.#sql("SELECT 1 FROM request_operation WHERE review_id=? AND operation=?").get(review, operation) !== undefined;
  }

  /** Deletes the rows of writes that began before `before`. */
  prune(before: string): void {
    this.#sql("DELETE FROM client_operation WHERE started_at < ?").run(before);
  }
}

/**
 * How a write is kept from being applied twice when the host dies while it runs.
 * - `receipt`: the service keeps its own receipt under the same ID, committed with the effect. The handler runs again
 *   and the receipt answers.
 * - `atomic`: the service marks the row `applied` in the transaction that makes the effect (`Store.effect`). A row
 *   left `running` never took effect, so the handler runs again.
 * - `plain`: the answer is recorded after the handler ends, so nobody can say whether a row left `running` was
 *   applied. It is never run again.
 */
export type WriteKind = "receipt" | "atomic" | "plain";

/** One write to run once. `T` is what it answers and `K` is what is kept of that. */
export type Write<T, K = unknown> = {
  readonly client: ClientId;
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  /** The JSON body. It is digested with the method and path, and never stored. */
  readonly body: unknown;
  readonly kind: WriteKind;
  /** For a `receipt` write, the review whose receipts hold the ID. */
  readonly review?: ReviewId | null;
  /** What the body named, for the row. */
  readonly label: string | null;
  /** What to keep of a success. Undefined keeps nothing, and the answer is then read again from current state. */
  readonly keep: (data: T) => K | undefined;
  /** The answer again, from what was kept. `kept` is undefined when nothing was. Nothing may be written here. */
  readonly rebuild: (kept: K | undefined) => Promise<Result<T>> | Result<T>;
  readonly run: () => Promise<Result<T>>;
};

const different = () => fail("invalid_action", "That operation ID was already used for a different request, so this one was not run.");
const interrupted = () => fail("invalid_action", "revdoc stopped while it was doing this. It may or may not have been done. Look at the review before asking again.");
/** The answer where a success is on record and nothing of it can be given again. */
export const notKept = (done = true) =>
  fail("invalid_action", `This was ${done ? "done" : "refused"} before, and the first answer was too large to keep. Read the current state to see where things stand.`);

/**
 * The ID a request's header carries, or null when it carries none. A header of another form is refused before anything
 * runs, and so is a missing one where the listener requires it.
 */
export function readOperation(header: unknown, required: boolean): Result<string | null> {
  if (header === undefined) return required ? fail("usage", `This write needs an operation ID in the ${OPERATION_HEADER} header.`) : ok(null);
  if (typeof header !== "string" || !OPERATION_ID.test(header))
    return fail("usage", `${OPERATION_HEADER} must be 8 to 128 characters of letters, digits, ".", "_", ":" and "-".`);
  return ok(header);
}

/** JSON with every object's keys in order, so the same value written in another key order reads the same. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const fields = value as Record<string, unknown>;
  return `{${Object.keys(fields).sort().map((key) => `${JSON.stringify(key)}:${canonical(fields[key])}`).join(",")}}`;
}

/** What makes two requests the same: the method, the path and the body's value. */
export function requestDigest(method: string, path: string, body: unknown): string {
  return createHash("sha256").update(`${method}\n${path}\n${body === undefined ? "" : canonical(body)}`).digest("hex");
}

/**
 * Runs each client's write once. A request that comes again with the same ID gets the first answer, whether the first
 * is still running, has answered, or was cut off by a host that died.
 */
export class Operations {
  readonly #book: OperationBook;
  readonly #at: () => string;
  readonly #closed: () => boolean;
  /** The writes this process is running now. A row found `running` that isn't here was left by a host that died. */
  readonly #running = new Map<string, { readonly digest: string; readonly answer: Promise<Result<unknown>> }>();
  #prunedAt = Number.NEGATIVE_INFINITY;

  /** `at` is the clock, as an ISO time. `closed` says the service is closing, after which no answer is believed. */
  constructor(book: OperationBook, at: () => string, closed: () => boolean) {
    this.#book = book;
    this.#at = at;
    this.#closed = closed;
    this.#prune();
  }

  #prune(): void {
    const now = Date.parse(this.#at());
    if (now - this.#prunedAt < PRUNE_EVERY_MS) return;
    this.#prunedAt = now;
    this.#book.prune(new Date(now - OPERATION_KEEP_MS).toISOString());
  }

  /** Everything up to the handler's start happens in the caller's tick, so two requests can't both take one ID. */
  run<T, K = unknown>(write: Write<T, K>): Promise<Result<T>> {
    try {
      return this.#take(write);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  #take<T, K>(write: Write<T, K>): Promise<Result<T>> {
    // A request turned away here leaves no row, so the next host can be sent the same ID.
    if (this.#closed()) return Promise.resolve(fail("unavailable", "revdoc is closing."));
    const { client, operation } = write;
    let digest: string;
    try {
      digest = requestDigest(write.method, write.path, write.body);
    } catch {
      // Only a body nested thousands deep fails here, and no handler takes one.
      return Promise.resolve(fail("usage", "the request body is nested too deeply"));
    }
    const key = JSON.stringify([client, operation]);
    const first = this.#running.get(key);
    if (first) return first.digest === digest ? (first.answer as Promise<Result<T>>) : Promise.resolve(different());
    this.#prune();
    const row = this.#book.find(client, operation);
    if (row === null) {
      this.#book.begin({ client, operation, digest, method: write.method, path: write.path, kind: write.label }, this.#at());
      return this.#track(key, digest, this.#perform(write));
    }
    if (row.digest !== digest) return Promise.resolve(different());
    switch (row.state) {
      case "done":
        return this.#replay(write, row.outcome ?? { ok: true });
      case "interrupted":
        return Promise.resolve(row.outcome?.error ? { ok: false, error: row.outcome.error } : interrupted());
      case "applied":
        // The effect is committed and no answer was recorded. The answer is how things stand now, and nothing runs.
        this.#book.finish(client, operation, { ok: true }, this.#at());
        return this.#replay(write, { ok: true });
      case "running": {
        if (write.kind !== "plain") return this.#track(key, digest, this.#perform(write));
        const refusal = interrupted();
        this.#book.interrupt(client, operation, refusal, this.#at());
        return Promise.resolve(refusal);
      }
    }
  }

  #track<T>(key: string, digest: string, answer: Promise<Result<T>>): Promise<Result<T>> {
    this.#running.set(key, { digest, answer });
    const over = () => {
      if (this.#running.get(key)?.answer === answer) this.#running.delete(key);
    };
    void answer.then(over, over);
    return answer;
  }

  async #replay<T, K>(write: Write<T, K>, outcome: Outcome): Promise<Result<T>> {
    if (outcome.dropped) return notKept(outcome.ok);
    if (!outcome.ok) return outcome.error ? { ok: false, error: outcome.error } : notKept(false);
    return write.rebuild(outcome.kept as K | undefined);
  }

  async #perform<T, K>(write: Write<T, K>): Promise<Result<T>> {
    let result: Result<T>;
    try {
      result = await write.run();
    } catch (e) {
      // What the listener will answer for it. The handler's own failure is the one to tell of, whatever recording does.
      try {
        this.#record(write, fail("internal", reason(e)));
      } catch {
        // The row stays as a dead host would have left it.
      }
      throw e;
    }
    this.#record(write, result);
    return result;
  }

  #record<T, K>(write: Write<T, K>, result: Result<T>): void {
    // A handler cut off by a stop cannot be believed. Its row stays as it is, and the next host decides.
    if (this.#closed()) return;
    const { client, operation } = write;
    let outcome: Outcome;
    if (result.ok) {
      const kept = write.keep(result.data);
      outcome = kept === undefined ? { ok: true } : { ok: true, kept };
    } else if (this.#book.find(client, operation)?.state === "applied") {
      // The effect is committed, and only the answer failed. A replay reads the answer from current state.
      outcome = { ok: true };
    } else if (write.kind === "receipt" && write.review && this.#book.receipted(write.review, operation)) {
      // The same for a write with a receipt. Its row stays `running`, so a retry runs the handler and the receipt answers.
      return;
    } else {
      outcome = { ok: false, error: result.error };
    }
    if (Buffer.byteLength(JSON.stringify(outcome)) > OUTCOME_MAX_BYTES) outcome = { ok: outcome.ok, dropped: true };
    this.#book.finish(client, operation, outcome, this.#at());
  }
}
