import { requestKey, type AssignmentView, type CoordinationAction, type Hold, type Recovery, type RequestRef } from "../../core/coordination/types";
import type { ReviewView } from "../../core/types";
import { progressLabel } from "./labels";

function recoveryFor(review: ReviewView, a: AssignmentView) {
  return review.coordination?.recovery?.[a.id];
}

export function workTitle(review: ReviewView, a: AssignmentView) {
  const writer = review.coordination?.writers[a.id];
  const recovery = recoveryFor(review, a);
  switch (a.state) {
    case "queued": return "Queued for the checkout";
    case "preparing": return "Checking the checkout";
    case "dispatching": return "Contacting the writer";
    case "working": {
      if (writer === "blocked") return "Writer needs a response";
      const thread = a.attempts.at(-1)?.thread;
      const status = thread == null ? undefined : review.sessions?.find((s) => s.thread === thread)?.status;
      if (writer === "idle" || (status && ["idle", "completed", "interrupted", "failed", "cancelled", "stopped"].includes(status)))
        return "Checking the writer’s result";
      if (writer === "unreachable" || writer === "gone") return "Checking the writer’s status";
      return writer === "working" ? "Writer at work" : "Waiting for the writer";
    }
    case "held":
      if (a.hold?.kind === "conflict") return "Conflicting requests";
      if (a.hold?.kind === "edits") return "Uncommitted edits";
      if (a.hold?.kind === "settled") return "Review settled";
      return "Check the checkout";
    case "unsent": return "Requests weren’t sent";
    case "unknown": return writer === "blocked" ? "Writer needs a response" : writer === "working" ? "Writer still active" : "Confirm the writer stopped";
    case "attention":
      if (recovery?.retry === "reply") return "Committed · missing reply";
      if (recovery?.retry === "reply_and_send") return "Partly committed · work remains";
      return recovery?.work.length ? "Writer stopped · work remains" : "Check the writer’s result";
    case "done":
      if (a.requests.some((r) => r.recovered)) return "Reply recovered";
      return a.requests.length && a.requests.every((r) => r.outcome === "superseded") ? "Set aside" : "Finished";
    case "cancelled": return "Cancelled";
  }
}

export function workSummary(review: ReviewView, a: AssignmentView) {
  const open = recoveryFor(review, a);
  const request = open?.work[0] ?? open?.replies[0];
  const first = request && a.requests.find((r) => requestKey(r) === requestKey(request));
  return progressLabel(review, (first ?? a.requests[0])?.text ?? a.grouping);
}

export function conflictChoices(review: ReviewView, assignment: AssignmentView, hold: Hold) {
  return (hold.detail.requests ?? []).map(({ review: id, chain, seq, text, assignment: owner }) => {
    const request = { review: id, chain, seq };
    const key = requestKey(request);
    const source = id !== assignment.review ? undefined : owner == null || owner === assignment.id
      ? assignment : review.coordination?.assignments.find((a) => a.id === owner);
    const words = text ?? source?.requests.find((r) => requestKey(r) === key)?.text;
    const origin = id !== assignment.review ? "Another review" : source === assignment ? "This group" :
      source ? "Another group · " + workTitle(review, source) : "Another group";
    return { key, request, origin, words: words && progressLabel(review, words) };
  });
}

export function retryPlan(review: ReviewView, a: AssignmentView) {
  const recovery = recoveryFor(review, a);
  if (!recovery) return null;
  const latest = a.attempts.at(-1);
  const writer = review.coordination?.writers[a.id];
  const confirm = recovery.retry === "confirm_first";
  const send = recovery.retry === "send" || recovery.retry === "reply_and_send" || (confirm && recovery.work.length > 0);
  const available = recovery.retry !== "none" && a.hold?.kind !== "conflict" &&
    ["held", "attention", "unsent", "unknown"].includes(a.state);
  let blocked: string | undefined;
  if (review.ownership === "peer") blocked = "This branch belongs to someone else. Keep feedback in comments.";
  else if (review.review.settledAt !== null) blocked = "Reopen this review before resuming work.";
  else if ((latest?.n ?? null) !== recovery.attempt || (confirm && !latest) || confirm !== (a.state === "unknown") ||
    confirm !== (recovery.writer === "unconfirmed"))
    blocked = "Refresh to check which attempt needs your attention.";
  else if (writer === "working" || writer === "blocked" || recovery.writer === "active")
    blocked = "The writer is still active. Open its session to respond or interrupt the run, then check again.";
  else if (send && review.git.kind !== "ok") blocked = progressLabel(review, review.git.reason);
  else if (send && review.tipCheckout === null) blocked = "Check out " + review.review.tip + " before sending more work.";
  return { assignment: a.id, recovery, confirm, send, available, blocked };
}

export function retryAction(plan: ReturnType<typeof retryPlan>, kind: "retry" | "restart", confirmed: boolean): CoordinationAction | null {
  if (!plan?.available || plan.blocked || (plan.confirm && !confirmed) || (kind === "restart" && !plan.send)) return null;
  const attempt = plan.recovery.attempt;
  return { kind, assignment: plan.assignment, ...(attempt === null ? {} : { attempt }), ...(plan.confirm ? { confirmedStopped: true } : {}) };
}

export function replyCount(replies: Recovery["replies"]) {
  return new Set(replies.map((r) => r.review + "/" + r.chain)).size;
}

export function retryDescription({ replies, work, retry }: Recovery) {
  const parts: string[] = [];
  if (replies.length) {
    const count = replyCount(replies);
    parts.push("Review Assistant will rebuild " + (count === 1 ? "one missing reply" : count + " missing replies") +
      " from existing commits. " + (work.length ? "Committed requests won’t be sent again." : "No writer will run or change code."));
  }
  if (work.length) parts.push("Only " + (work.length === 1 ? "one unfinished request goes" : work.length + " unfinished requests go") +
    " to the writer. Retry reuses a session if available. Restart opens a new one.");
  if (retry === "confirm_first") parts.unshift("The checkout stays locked until this run is confirmed stopped. Queued work may start as soon as it’s released.");
  return parts.join(" ");
}

export function recoveredResponse(review: ReviewView, request: RequestRef & { recovered: boolean; replySeq: number | null }) {
  if (!request.recovered || request.review !== review.review.id) return;
  const chain = [...review.chains, ...review.itemChains].find((c) => c.n === request.chain);
  const entry = chain?.entries.find((e) => e.kind === "reply" && e.seq === request.replySeq);
  if (entry) return progressLabel(review, entry.text);
}
