import { sessionBusy } from "../bridge/choices";
import type { AssignmentView, Coordinator } from "../coordination";
import type { ReviewId, ReviewView, ThreadId } from "../types";
import type { CheckoutHold, OpenWork, VerificationView, WorkTarget } from "./types";

function assignmentTitle(a: AssignmentView, pending: boolean) {
  const action = pending ? "Respond to the writer" : {
    queued: "Waiting to start",
    held: "Resolve a hold",
    preparing: "Preparing the change",
    dispatching: "Starting the writer",
    working: "Waiting for the writer to finish",
    unknown: "Check whether the writer stopped",
    unsent: "Send the outstanding request",
    attention: "Check the writer’s result",
    done: "Completed",
    cancelled: "Cancelled",
  }[a.state];
  const first = a.requests[0]?.text.trim().replace(/\s+/g, " ");
  if (!first) return action;
  const caption = first.length > 92 ? first.slice(0, 91) + "…" : first;
  return action + " · “" + caption + "”" + (a.requests.length > 1 ? " and " + (a.requests.length - 1) + " more" : "");
}

/** Count an active fix once even when the round, assignment and provider all report it. */
export function outstandingWork(view: Pick<ReviewView, "review" | "coordination" | "sessions" | "attention">): OpenWork[] {
  const work: OpenWork[] = [];
  const linked = new Set<string>();
  const sessions = view.sessions ?? [];
  for (const a of view.coordination?.assignments ?? []) {
    if (a.state === "done" || a.state === "cancelled") continue;
    const thread = a.attempts.at(-1)?.thread;
    const session = thread == null ? undefined : sessions.find(s => s.thread === thread);
    if (session && (a.state === "working" || a.state === "unknown")) linked.add(session.key);
    work.push({
      id: "assignment-" + a.id, round: a.round,
      title: assignmentTitle(a, !!session?.pending),
      target: session?.pending ? { kind: "session", key: session.key } : { kind: "assignment", id: a.id },
    });
  }
  for (const held of view.coordination?.leases ?? []) {
    if (held.session === view.review.id && held.state === "unknown") {
      const release = view.attention?.find(a => a.target?.kind === "release" && a.target.operation === held.holder.id)?.target;
      if (release?.kind === "release" && release.sessionKey) linked.add(release.sessionKey);
      work.push({
        id: "operation-" + held.holder.id, target: { kind: "release", operation: held.holder.id },
        title: "Check whether the writer stopped before releasing the checkout.",
      });
    }
  }
  for (const s of sessions) {
    if (s.agent?.access === "read-only" || !sessionBusy(s) || linked.has(s.key)) continue;
    work.push({
      id: "session-" + s.key, target: { kind: "session", key: s.key },
      title: (s.pending ? "Respond to the writer" : s.status === "unreachable" ? "Check the connection" : "Waiting for the writer to finish") + " · " + s.title,
    });
  }
  return work;
}

/** The coordinator owns the checkout across reviews. Reuse the local action if
 * the writer already appears in Activity. Never quote another review’s request. */
export function checkoutHold(
  verification: VerificationView | null, work: readonly OpenWork[], coordinator: Coordinator,
  sessionKey: (id: ReviewId, thread: ThreadId) => string,
): CheckoutHold | undefined {
  if (verification?.checkout.kind !== "ok") return;
  const lease = coordinator.lease(verification.checkout.revision.folder);
  if (!lease) return;
  const { holder } = lease;
  let id = holder.kind + "-" + holder.id;
  let target: WorkTarget | undefined;
  let owner = lease.session;
  if (holder.kind === "assignment") {
    owner = coordinator.assignment(holder.id)?.review;
    target = { kind: "assignment", id: holder.id };
  } else if (owner) {
    const session = coordinator.sessions().find(s => s.id === holder.id);
    if (lease.state === "unknown") target = { kind: "release", operation: holder.id };
    else if (session?.thread) {
      const key = sessionKey(owner, session.thread);
      id = "session-" + key;
      target = { kind: "session", key };
    }
  } else {
    // Our own running suite already has an actionable test blocker and a Stop button.
    if (verification.tests.some(t => t.run?.outcome === "running")) return;
    return { id, title: lease.reason === "Run project tests"
      ? "Another review is running tests in this checkout."
      : "Wait for the current checkout operation to finish." };
  }
  if (owner && owner !== verification.target.id) {
    return { id, target, otherReview: owner, title: "Another review has a writer using this checkout." };
  }
  return work.find(w => w.id === id) ?? { id, target, title: "Waiting for the writer to release this checkout." };
}
