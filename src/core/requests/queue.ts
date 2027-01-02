import type { DatabaseSync } from "node:sqlite";
import { digest } from "../decisions/ranges";
import type { ClientId } from "../sync/client";
import type { AgentChoice, ChainN, ReviewId, RoundN } from "../types";
import type { SendBatch } from "../coordination/orchestrator";
import type { RequestBook } from "./book";
import { ref, type Address, type Selected } from "./types";

export type Policy = { agent: AgentChoice; writer: AgentChoice; scope: string; checkout: string; branch: string };
export type Send = {
  id: number;
  review: ReviewId;
  operation: string;
  state: string;
  entries: Selected[];
  policy: Policy;
  action: SendBatch;
  job: number | null;
  problem: string | null;
};

export class SendQueue {
  private readonly db: DatabaseSync;
  private readonly parts: RequestBook;
  constructor(db: DatabaseSync, parts: RequestBook) {
    this.db = db;
    this.parts = parts;
  }

  version(review: ReviewId, address: Address): Selected {
    const active = this.parts.forChain(review, address.chain).filter((p) => p.seq === address.seq && p.state !== "superseded");
    // A later author reply or a change in the file does not change what was selected.
    const version = digest(active.map((p) => [p.key, p.version, p.state, p.quote, this.parts.targetScope(review, p.targets)]));
    return { chain: address.chain, seq: address.seq, version };
  }

  /** Takes a send for planning. One client can have one under an ID in a review, and another client's is its own. */
  accept(review: ReviewId, client: ClientId, operation: string, addresses: Address[], policy: Policy, action: SendBatch, at: string) {
    const entries = addresses.map((a) => this.version(review, a));
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO accepted_send(review_id,client,operation,state,selection_json,policy_json,plan,created_at)
      VALUES(?,?,?,'queued',?,?,?,?)`,
        )
        .run(review, client, operation, JSON.stringify(entries), JSON.stringify(policy), JSON.stringify(action), at).lastInsertRowid,
    );
    const select = this.db.prepare("INSERT INTO selected_entry VALUES (?,?,?,?)");
    for (const e of entries) select.run(review, e.chain, e.seq, id);
    return id;
  }

  first(review: ReviewId) {
    const row = this.db
      .prepare("SELECT * FROM accepted_send WHERE review_id=? AND state IN ('queued','planning') ORDER BY id LIMIT 1")
      .get(review);
    return row && this.read(row);
  }

  pending() {
    return this.db
      .prepare("SELECT DISTINCT review_id FROM accepted_send WHERE state IN ('queued','planning')")
      .all()
      .map((r) => r.review_id as ReviewId);
  }

  read(r: Record<string, unknown>): Send {
    return {
      id: Number(r.id),
      review: r.review_id as ReviewId,
      state: String(r.state),
      operation: String(r.operation),
      entries: JSON.parse(String(r.selection_json)),
      policy: JSON.parse(String(r.policy_json)),
      action: JSON.parse(String(r.plan)),
      job: r.job === null ? null : Number(r.job),
      problem: r.problem as string | null,
    };
  }

  valid(send: Send) {
    const rows = this.db
      .prepare(
        `SELECT s.chain_n,s.seq FROM selected_entry s JOIN chain_entry e USING(review_id,chain_n,seq)
      JOIN accepted_send b ON s.batch=b.id WHERE b.id=? AND b.review_id=? AND b.state IN ('queued','planning') AND e.round_n IS NULL`,
      )
      .all(send.id, send.review);
    const keys = new Set(rows.map((r) => ref({ chain: r.chain_n as ChainN, seq: Number(r.seq) })));
    return (
      keys.size === send.entries.length && send.entries.every((e) => keys.has(ref(e)) && e.version === this.version(send.review, e).version)
    );
  }

  attach(id: number, job: number) {
    this.db.prepare("UPDATE accepted_send SET state='planning',job=? WHERE id=? AND state='queued'").run(job, id);
  }

  finish(id: number, round: RoundN | null, problem: string | null) {
    const updated = this.db
      .prepare(`UPDATE accepted_send SET state=?,round_n=?,problem=? WHERE id=? AND state IN ('queued','planning')`)
      .run(round ? "enrolled" : "failed", round, problem, id);
    if (updated.changes) this.db.prepare("DELETE FROM selected_entry WHERE batch=?").run(id);
    return !!updated.changes;
  }

  policy(review: ReviewId, round: RoundN): Policy | undefined {
    const row = this.db.prepare("SELECT policy_json FROM accepted_send WHERE review_id=? AND round_n=?").get(review, round);
    if (row) return JSON.parse(String(row.policy_json));
  }

  cancel(review: ReviewId, address: Address) {
    const row = this.db
      .prepare("SELECT batch FROM selected_entry WHERE review_id=? AND chain_n=? AND seq=?")
      .get(review, address.chain, address.seq);
    if (!row) return;
    const id = Number(row.batch);
    this.db
      .prepare(
        `UPDATE reader_job SET state='cancelled' WHERE id=(SELECT job FROM accepted_send WHERE id=?)
      AND state IN ('queued','starting','running','correcting','answered')`,
      )
      .run(id);
    this.finish(id, null, "A selected request was withdrawn. The rest are pending.");
  }
}
