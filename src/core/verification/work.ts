import { sessionBusy } from "../bridge/choices";
import type { AssignmentView } from "../coordination/types";
import type { ReviewView } from "../types";
import type { OpenWork } from "./types";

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
