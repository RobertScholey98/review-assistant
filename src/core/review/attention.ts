import type { FileView, ReviewSummary, ReviewView, ItemListing, ReviewSession } from "../types";
import type { ReviewSessions } from "../bridge/registry";
import type { Asks } from "../asks";
import type { CoordinationView } from "../coordination/types";
import type { ReviewContext } from "./context";
import type { ChainRow } from "../store";
import type { VerificationView } from "../verification";

type Snapshot = {
  readonly review: ReviewSummary;
  readonly chains: readonly ChainRow[];
  readonly sessions: readonly ReviewSession[];
  readonly coordination: CoordinationView | null;
  readonly setup: ReviewView["agentSetup"];
  readonly runState: VerificationView | null;
  readonly files: readonly FileView[];
  readonly listings: readonly ItemListing[];
};

/** Derive attention in display order from the same readings as the overview. */
export function reviewAttention(
  store: ReviewContext["store"],
  asks: Pick<Asks, "clarification">,
  registry: Pick<ReviewSessions, "key">,
  { review, chains, sessions, coordination, setup, runState, files, listings }: Snapshot,
) {
  const id = review.id;
  const attention: Array<NonNullable<ReviewView["attention"]>[number]> = [];
  for (const chain of chains) {
    if (!chain.facts.entries.some(e => e.kind === "ask")) continue;
    const clarification = asks.clarification(chain);
    if (!clarification) continue;
    const reply = chain.facts.entries.find(e => e.seq === clarification.reply);
    const text = reply?.text.trim().replace(/\s+/g, " ") ?? "";
    attention.push({
      id: "clarify/" + chain.n + "/" + clarification.reply, kind: "question", chain: chain.n,
      title: "A clarification needs your reply",
      detail: text.length > 180 ? text.slice(0, 179) + "…" : text,
      ...(chain.anchor.kind !== "review" && !chain.goneAt ? { item: chain.anchor.item } : {}),
      at: reply?.at ?? chain.createdAt,
    });
  }
  const heldSessions = coordination?.leases.filter(l => l.session === id && l.state === "unknown") ?? [];
  if (setup?.retry && !(setup.retry.blocked && heldSessions.length)) attention.push({
    target: { kind: "agent" },
    id: "writer/" + setup.retry.thread + "/" + setup.token, kind: "request", title: "The review writer needs you",
    detail: setup.retry.blocked ?? setup.retry.reason, at: store.thread(id, setup.retry.thread)?.activeAt ?? review.createdAt,
  });
  const unknown = heldSessions.length ? store.coordination.sessions().filter(s => s.review === id && s.state === "unknown") : [];
  const releaseKeys = new Set<string>();
  for (const held of heldSessions) {
    const thread = unknown.find(s => s.id === held.holder.id)?.thread;
    const session = thread ? sessions.find(s => s.key === registry.key(id, thread)) : undefined;
    if (session) releaseKeys.add(session.key);
    attention.push({
      id: "release/" + held.holder.id, kind: "request", title: "Check this session",
      target: { kind: "release", operation: held.holder.id, sessionKey: session?.key },
      detail: session?.error ? session.title + " · " + session.error
        : "A writer may still have access to this checkout. Check that it stopped, then release it in Activity.",
      at: held.since,
    });
  }
  for (const s of sessions) {
    // A terminal failure is recorded in Activity. Any work still owed has its own assignment
    // or unanswered conversation. Historical failures must not permanently block a resolved review.
    if (!s.pending && !(s.status === "unreachable" && s.agent?.access !== "read-only" && !releaseKeys.has(s.key))) continue;
    attention.push({
      id: "session/" + s.key + "/" + s.at, kind: "request", title: s.pending ? "Session needs a response" : "Check this session",
      target: { kind: "session", key: s.key },
      detail: s.title + (s.error ? " · " + s.error : ""), at: s.at,
    });
  }
  for (const a of coordination?.assignments ?? []) {
    if (!["held", "unknown", "unsent", "attention"].includes(a.state) && coordination?.writers[a.id] !== "blocked") continue;
    const thread = a.attempts.at(-1)?.thread;
    if (thread != null && sessions.some(s => s.thread === thread && s.pending)) continue;
    attention.push({
      id: `assignment/${a.id}/${a.state}/${a.attempts.length}`, kind: "assignment",
      target: { kind: "assignment", id: a.id },
      title: a.hold?.kind === "conflict" ? "Conflicting requests" : "An assignment needs you",
      detail: a.hold?.message ?? a.problem ?? "Open Activity to review the request.",
      at: a.hold?.createdAt ?? a.endedAt ?? a.attempts.at(-1)?.startedAt ?? a.createdAt,
    });
  }
  for (const t of runState?.tests ?? []) {
    if (!t.offered || !t.run || t.run.outcome === "running" || (!t.stale.length && t.run.outcome === "passed")) continue;
    attention.push({
      id: "test/" + t.run.id + "/" + t.stale.join("-"), kind: "test",
      title: t.stale.length ? "Tests need another run" : "Tests didn’t pass",
      detail: t.plan, at: t.run.finishedAt ?? t.run.startedAt,
    });
  }
  if (runState?.service?.state.kind === "failed") {
    const s = runState.service;
    attention.push({ id: "service/" + s.run, kind: "test", title: "Application stopped", detail: runState.service.state.reason, at: runState.service.state.at });
  }
  for (const f of files) if (f.coverage?.changed) {
    attention.push({
      id: `file/${f.path}/${f.fingerprint}`, kind: "changed", title: "Changed since approval",
      detail: f.path, item: f.items.find((id) => listings.some((i) => i.id === id && i.approval.state === "stale")),
      at: f.coverage.reviewedAt ?? review.createdAt,
    });
  }
  return attention;
}
