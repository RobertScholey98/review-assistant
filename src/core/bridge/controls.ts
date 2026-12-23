import { digest } from "../decisions/ranges";
import type { Store } from "../store";
import { fail, type Result, type ReviewId } from "../types";
import type { ControlAck, ControlReceipt, SessionControl, SessionRequest } from "./session";

type Host = { store: Store; at(): string; changed(id: ReviewId): void; closed(): boolean };
export type Stored = ControlReceipt & { readonly request: string | null };
const space = "session_controls";
const limit = 32;
const reference = (key: string, request: string) => digest([key, request]);

/** No prompt, answer, command, or original request id goes into the review's history.
 * The runtime remains the authority on whether a particular control is still valid. */
export class ControlHistory {
  readonly #pending = new Set<string>();
  readonly #seen = new Map<string, Pick<SessionRequest, "run" | "kind">>();

  // Only attribute to a run when a reading identified that exact request. In particular,
  // answering a question can start a different run before the acknowledgement gets back.
  observe(key: string, requests: readonly SessionRequest[]) {
    for (const { id, run, kind } of requests) {
      const ref = reference(key, id);
      this.#seen.delete(ref);
      this.#seen.set(ref, { run, kind });
      if (this.#seen.size > 256) this.#seen.delete(this.#seen.keys().next().value!);
    }
  }

  list(store: Store, id: ReviewId) {
    const result = new Map<string, ControlReceipt[]>();
    for (const [key, rows] of store.records.all(id, space)) {
      result.set(key, rows.map(({ at, action, run, kind, outcome, automatic }) => ({
        at, action, run, kind, outcome, ...(automatic && { automatic }),
      })));
    }
    return result;
  }

  busy(key: string) { return this.#pending.has(key); }

  // Automatic approval must never replay a recorded, refused or uncertain delivery.
  attempted(store: Store, id: ReviewId, key: string, request: string) {
    return store.records.get(id, space, key)?.find(row => row.request === reference(key, request))?.outcome;
  }

  async send(host: Host, id: ReviewId, key: string, action: SessionControl,
    deliver: () => Promise<Result<ControlAck>>, automatic = false): Promise<Result<ControlAck>> {
    if (this.#pending.has(key)) return fail("invalid_action", "A response to this session is still being sent. Check Work before trying again.");
    const request = action.action === "interrupt" ? null : reference(key, action.request);
    const before = host.store.records.get(id, space, key) ?? [];
    if (request && before.some(row => row.request === request && row.outcome === "recorded"))
      return fail("invalid_action", "The provider already recorded a response to this request. Refresh Work.");
    const observed = request ? this.#seen.get(request) : undefined;
    const receipt: Stored = {
      ...(automatic && { automatic: true as const }), request, action: action.action, at: host.at(), outcome: "unconfirmed",
      run: action.action === "interrupt" ? action.run : observed?.run ?? null,
      kind: action.action === "answer" ? "question" : observed?.kind ?? null,
    };
    const save = (row: Stored) => host.store.records.set(id, space, key, [row, ...before.slice(0, limit - 1)]);
    // A process exit during delivery must never look like either approval or refusal on restart.
    save(receipt);
    this.#pending.add(key);
    try {
      const result = await deliver();
      if (!host.closed() && host.store.review(id)) {
        const outcome = result.ok ? result.data.status : result.error.code === "unavailable" ? "unconfirmed" : "refused";
        save({ ...receipt, outcome });
        host.changed(id);
      }
      return result;
    } finally {
      this.#pending.delete(key);
    }
  }
}
