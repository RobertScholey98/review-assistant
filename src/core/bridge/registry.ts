import { digest } from "../decisions/ranges";
import type { FinalAnswer } from "../learning/types";
import { runState } from "../machines";
import type { Store } from "../store";
import {
  fail, reason, type AgentBridge, type AgentChoice, type Result, type ReviewId, type ReviewSession,
  type SendResult, type SessionActivity, type StartInput, type StartResult, type ThreadId, type ThreadStatus,
} from "../types";
import { safeText, type SessionControl, type ControlAck } from "./session";

// Keep provider identifiers separate from handles used by the window. In particular a provider
// session from one review must never be addressable from a different one, even on the same repo.
const handle = (id: ReviewId, thread: ThreadId) => digest(["session", id, thread]);
const space = "sessions";
type Saved = { thread: ThreadId; run: string | null; view: ReviewSession; watching: boolean };
type Host = {
  bridge: AgentBridge;
  store: Store;
  agent(id: ReviewId): Result<AgentChoice>;
  closed(): boolean;
  changed(id: ReviewId): void;
  at(): string;
};

export class ReviewSessions {
  readonly #host: Host;
  readonly #watching = new Map<string, ReviewId>();
  #polling = false;

  constructor(host: Host) {
    this.#host = host;
    if (host.bridge.registersCheckout) {
      for (const review of host.store.reviews()) {
        for (const [key, row] of host.store.locals<Saved>(review.id, space)) {
          if (row.watching) this.#watching.set(key, review.id);
        }
      }
    }
  }

  #read(id: ReviewId, key: string) {
    return this.#host.closed() ? null : this.#host.store.local<Saved>(id, space, key);
  }

  #save(id: ReviewId, saved: Saved) {
    const host = this.#host;
    if (host.closed() || !host.store.review(id)) return;
    const key = saved.view.key;
    host.store.setLocal(id, space, key, saved);
    if (saved.watching && host.bridge.registersCheckout) this.#watching.set(key, id);
    else this.#watching.delete(key);
    host.changed(id);
  }

  list(id: ReviewId): ReviewSession[] {
    const numbers = new Map(this.#host.store.threads(id).flatMap(r => r.threadId ? [[r.threadId, r.n] as const] : []));
    return Array.from(this.#host.store.locals<Saved>(id, space).values(), ({ thread, view }) => ({
      ...view, ...(numbers.has(thread) ? { thread: numbers.get(thread)! } : {}),
    })).sort((a, b) => b.at.localeCompare(a.at));
  }

  async start(id: ReviewId, input: StartInput): Promise<StartResult> {
    const chosen = input.agent ? { ok: true as const, data: input.agent } : this.#host.agent(id);
    if (!chosen.ok) return { kind: "failed", error: chosen.error.message };
    const { source, ...command } = input;
    const agent: AgentChoice = { access: "ask", ...chosen.data };
    const result = await this.#host.bridge.start({ ...command, agent });
    if (result.kind === "started") {
      const key = handle(id, result.thread);
      this.#save(id, {
        thread: result.thread, run: result.run ?? null, watching: true,
        view: { key, title: safeText(input.title, 200), role: "other", ...source, agent, at: this.#host.at(), status: "starting", pending: 0 },
      });
    }
    return result;
  }

  async send(id: ReviewId, thread: ThreadId, message: string): Promise<SendResult> {
    const before = this.#read(id, handle(id, thread));
    // A thread attached by an earlier version or a handoff has no proven owner, model or access.
    // The caller starts a fresh session with the same contextual request in this case.
    if (!before) return { kind: "gone", error: "Start a session owned by this review." };
    const result = await this.#host.bridge.send(thread, message);
    if (result.kind === "sent") this.#save(id, {
      thread, run: result.run ?? null, watching: true,
      view: { ...before.view, status: "starting", pending: 0, at: this.#host.at(), error: undefined },
    });
    return result;
  }

  async final(id: ReviewId, thread: ThreadId, status: ThreadStatus): Promise<FinalAnswer | null> {
    const { bridge } = this.#host;
    if (!bridge.answer && bridge.final) return bridge.final(thread, status, id);
    const row = this.#read(id, handle(id, thread));
    if (!bridge.answer || !row?.run) return { kind: "failed", error: "No run was recorded for this answer. Ask again to start a new run." };
    // latestRunId can already refer to a different question. Read precisely the run acknowledged by start/send.
    const response = await bridge.answer(thread, row.run);
    if (response.ok) return response.data;
    if (response.error.code === "unavailable") return null;
    return { kind: "failed", error: safeText(response.error.message) };
  }

  /** A short, single-turn writing task. Never use a later run's answer after a restart. */
  async result(id: ReviewId, thread: ThreadId): Promise<FinalAnswer | null> {
    const saved = this.#read(id, handle(id, thread));
    if (!saved) return { kind: "failed", error: "The writing session is unavailable." };
    if (saved.watching) return null;
    if (saved.view.status !== "idle") return { kind: "failed", error: saved.view.error ?? "The writing session ended without a draft." };
    const status = await this.#host.bridge.status(thread);
    if (status.kind === "unreachable") return null;
    if (status.kind === "gone") return { kind: "failed", error: "The writing session is no longer available." };
    if (status.status.pending) return null;
    return this.final(id, thread, status.status);
  }

  async activity(id: ReviewId, key: string): Promise<Result<SessionActivity>> {
    const saved = this.#read(id, key);
    if (!saved) return fail("not_found", "No such session in this review.");
    const { bridge } = this.#host;
    if (!bridge.activity) return fail("unavailable", "Session details are unavailable.");
    return bridge.activity(saved.thread);
  }

  async control(id: ReviewId, key: string, action: SessionControl): Promise<Result<ControlAck>> {
    const saved = this.#read(id, key);
    if (!saved) return fail("not_found", "No such session in this review.");
    const { bridge } = this.#host;
    if (!bridge.control) return fail("unavailable", "This provider cannot control a session.");
    const result = await bridge.control(saved.thread, action);
    if (result.ok && !this.#host.closed()) {
      this.#watching.set(key, id);
      this.#host.changed(id);
    }
    return result;
  }

  key(id: ReviewId, thread: ThreadId) { return handle(id, thread); }

  async stop(id: ReviewId, thread: ThreadId) {
    const key = handle(id, thread);
    const row = this.#read(id, key);
    if (row?.run && row.watching) await this.control(id, key, { action: "interrupt", run: row.run });
  }

  // A bounded queue covers sessions without a thread row as well as writers. A late
  // status from an old run cannot overwrite a newer send.
  async poll() {
    if (this.#polling || this.#host.closed()) return;
    this.#polling = true;
    try {
      await Promise.all(Array.from(this.#watching).slice(0, 4).map(async ([key, id]) => {
        this.#watching.delete(key);
        const row = this.#read(id, key);
        if (!row) return;
        this.#watching.set(key, id);
        const result = await this.#host.bridge.status(row.thread).catch((e: unknown) => ({ kind: "unreachable" as const, error: reason(e) }));
        const latest = this.#read(id, key);
        if (!latest || latest.run !== row.run || latest.view.at !== row.view.at) return;
        let pending = 0;
        let status: string;
        let error: string | undefined;
        let watching = true;
        if (result.kind === "gone") {
          status = "gone";
          watching = false;
          error = "The provider no longer has this session.";
        } else if (result.kind === "unreachable") {
          status = "unreachable";
          error = safeText(result.error, 300);
        } else {
          pending = result.status.pending;
          status = pending ? "blocked" : runState(result.status);
          if (status === "idle") {
            if (row.run && !result.status.latestRunId) status = "starting";
            else {
              watching = false;
              if (["failed", "error", "interrupted", "stopped", "cancelled"].includes(result.status.status)) status = result.status.status;
            }
          }
        }
        if (status !== row.view.status || pending !== row.view.pending || error !== row.view.error || watching !== row.watching) {
          this.#save(id, { ...row, watching, view: { ...row.view, status, pending, error, at: this.#host.at() } });
        } else if (!watching) this.#watching.delete(key);
      }));
    } finally {
      this.#polling = false;
    }
  }
}
