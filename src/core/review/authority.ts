import { accountedFor } from "../coordination/types";
import { comparisonKey } from "../bridge/choices";
import { sessionKey } from "../bridge/registry";
import type { Store } from "../store";
import type { ChainN, GitState, ReviewId, ThreadId } from "../types";

/** Constructed by the authenticated transport, never parsed from a request body. */
export type MutationGrant = { thread: null } | { thread: ThreadId; run: string; current?: () => boolean };
export const localAuthor = { thread: null } as const;
export const denied = "This write needs a current author grant. Use the bundled review CLI and a fresh pull. Do not repeat a writer run.";

/** A queued round belongs to a different run on the same session. */
export function authorTurn(store: Store, id: ReviewId, grant?: MutationGrant) {
  if (!grant?.thread) return;
  const session = store.records.get(id, "sessions", sessionKey(id, grant.thread));
  return session?.run === grant.run ? session : session?.earlier?.find(t => t.run === grant.run);
}

export function publicationRefusal(store: Store, id: ReviewId, thread: ThreadId | null, grant: MutationGrant,
  operation: "commit" | "remove" | "validate", git: GitState) {
  if (!permits(store, id, thread, grant, operation)) return denied;
  if (authorTurn(store, id, grant)?.generation && store.records.get(id, "settings", "generationComparison") !== comparisonKey(git))
    return "The comparison changed since generation started. Keep the draft, stop here and ask the reviewer to check a fresh preview.";
}

/** Re-read the durable run and attempt inside the publishing transaction. */
export function permits(store: Store, id: ReviewId, thread: ThreadId | null, grant: MutationGrant | undefined,
  operation: "commit" | "remove" | "validate" | "reply" | "upload", reply?: { chain: ChainN; assignment?: number; report?: string }) {
  if (!grant || grant.thread !== thread || store.review(id)?.settledAt !== null) return false;
  if (grant.thread === null) return operation !== "reply";
  if (grant.current && !grant.current()) return false;
  const row = store.threadByT3(id, grant.thread);
  const key = sessionKey(id, grant.thread);
  const session = store.records.get(id, "sessions", key);
  const earlier = session?.earlier?.find(t => t.run === grant.run);
  if (!row || row.state !== "started" || !session?.watching || !session.run || (session.run !== grant.run && !earlier) ||
      session.unnamed || session.unsure || session.view.agent?.access === "read-only" ||
      (session.threadEpoch ?? 0) !== store.threadEpoch(id, row.n) ||
      store.records.get(id, "revoked", key + "/" + grant.run) ||
      (session.epoch ?? 0) !== (store.records.get(id, "settings", "authorityEpoch") ?? 0)) return false;
  const role = session.view.role;
  if (role !== "writer" && role !== "fix") return false;
  const active = store.coordination.assignments(id).find(a => {
    const attempt = a.attempts.at(-1);
    return a.state === "working" && attempt?.threadId === grant.thread && attempt.run === grant.run && !attempt.endedAt;
  });
  if (active) {
    const lease = store.coordination.lease(active.checkout);
    if (lease?.state !== "active" || lease.holder.kind !== "assignment" || lease.holder.id !== active.id) return false;
    if (operation === "reply") {
      const report = store.coordination.ledger.previous(active.id, active.attempts.at(-1)!.n);
      if (report && report.status !== "invalid") return reply?.report !== undefined && reply.assignment === active.id &&
        reply.chain === report.chain_n && grant.run === report.run;
      if (reply?.report !== undefined && reply.assignment === active.id &&
          active.requests.some(r => r.chain === reply.chain && store.coordination.ledger.owesOnRetry(active.id, r.chain, r.seq))) return true;
      return !!reply && (reply.assignment === undefined || reply.assignment === active.id) &&
      active.requests.some(r => r.chain === reply.chain && !accountedFor(r.outcome) && (!r.replySeq || r.outcome === "unverified"));
    }
    return operation !== "remove" && store.author(id) === row.n;
  }
  if (operation === "reply" || store.author(id) !== row.n) return false;
  const job = store.coordination.sessions().find(s => s.review === id && s.thread === grant.thread &&
    (!earlier || s.id === earlier.operation) && (s.state === "working" && s.run === session.run ||
      s.state === "sending" && s.known === session.run));
  if (!job) return false;
  const lease = store.coordination.lease(job.checkout);
  if (lease?.state !== "active" || lease.holder.kind !== "operation" || lease.holder.id !== job.id) return false;
  return true;
}
