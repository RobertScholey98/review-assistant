import { digest } from "../decisions/ranges";
import type { CoordinationView } from "../coordination/types";
import type { Store, ThreadRow } from "../store";
import type { AgentChoice, AgentSetup, GitState, ReviewId, ReviewSession } from "../types";
import { safeText } from "./session";

export function comparisonKey(git: GitState): string | null {
  return git.kind === "ok" ? digest([git.baseSha, git.tipSha, git.mergeBase]) : null;
}

export function sessionBusy(session: ReviewSession) {
  return session.pending > 0 || ["starting", "preparing", "running", "unreachable", "blocked"].includes(session.status);
}

/** The assignment poll can still report the permission the session just answered.
 * Project the receipt into Activity and attention only for the same attempt.
 * This cannot change the underlying assignment, retry plan or checkout hold. */
export function withCurrentWriters(view: CoordinationView | null, sessions: readonly ReviewSession[]): CoordinationView | null {
  if (!view) return null;
  const writers = { ...view.writers };
  for (const a of view.assignments) {
    if (a.state !== "working" || writers[a.id] !== "blocked") continue;
    const attempt = a.attempts.at(-1);
    if (attempt?.thread == null || !attempt.run) continue;
    const session = sessions.find(s => s.thread === attempt.thread);
    if (session?.last?.connection !== "connected" || session.pending || session.status !== "running") continue;
    if (session.controls?.some(c => c.run === attempt.run && c.outcome === "recorded")) writers[a.id] = "working";
  }
  return { ...view, writers };
}

export function retryProblem(store: Store, id: ReviewId, writer: ThreadRow, git: GitState) {
  const previous = store.local<string>(id, "settings", "generationComparison");
  if (git.kind !== "ok") return git.reason;
  if ((previous && previous !== comparisonKey(git)) || (!previous && writer.startSha !== git.tipSha))
    return "The comparison changed. Start a new review from an updated preview.";
}

/** Only a confirmed end or a rejected launch can offer a new writer. Keep old runs for inspection. */
export function agentSetup(store: Store, id: ReviewId, git: GitState, agent: AgentChoice | null,
  sessions: readonly ReviewSession[], coordination: CoordinationView | null): AgentSetup {
  const threads = store.threads(id);
  const writer = threads.find(t => t.purpose === "generate" && !t.item && t.state !== "closed");
  const run = writer && sessions.find(s => s.thread === writer.n && s.role === "writer");
  const knownStop = run && ["idle", "failed", "error", "interrupted", "cancelled", "stopped"].includes(run.status) && !run.pending;
  const held = coordination?.leases.some(l => l.session === id);
  const blocked = held || threads.some(t => t.state === "starting") || sessions.some(sessionBusy)
    ? "Wait for the active session to finish or confirm it has stopped before changing agents."
    : coordination?.assignments.some(a => ["queued", "preparing", "dispatching", "working", "unknown"].includes(a.state))
    ? "Finish or stop the queued work before changing provider settings." : undefined;
  const retry = writer && (writer.state === "start_failed" || knownStop) && !store.items(id).length
    ? { thread: writer.n, blocked: retryProblem(store, id, writer, git),
      reason: safeText(writer.error || run?.error || "The writer stopped without publishing any review items.", 600) }
    : undefined;
  const token = digest([id, store.local<string>(id, "settings", "agentVersion"), agent, comparisonKey(git),
    writer?.n, writer?.state, writer?.activeAt, retry]);
  return { token, blocked, retry };
}
