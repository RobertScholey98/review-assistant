import { requestKey, type AssignmentView, type CoordinatedRequest, type CoordinationAction, type Outcome, type Hold, type Recovery, type RequestRef } from "../../core/coordination/types";
import type { ReviewView } from "../../core/types";
import { appearsActive } from "./session";
import { progressLabel, workSubject } from "./labels";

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
      const thread = a.attempts.at(-1)?.thread;
      const session = thread == null ? undefined : review.sessions?.find((s) => s.thread === thread);
      if (session?.last?.state === "finished") return "Checking the writer’s result";
      if (writer === "blocked") return "Writer needs a response";
      const status = session?.status;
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
      if (recovery?.replies.length && !recovery.work.length) {
        const count = replyCount(recovery.replies);
        return count > 1 ? "Committed · " + count + " missing replies" : "Committed · missing reply";
      }
      if (recovery?.retry === "reply_and_send") return "Partly committed · work remains";
      return recovery?.work.length ? "Writer stopped · work remains" : "Check the writer’s result";
    case "done":
      if (a.requests.some((r) => r.outcome === "asked" || r.claim === "question")) return "Writer asked a question";
      if (a.requests.some((r) => r.recovered)) return "Reply recovered";
      if (a.requests.some((r) => r.outcome === "acknowledged")) return "Acknowledged";
      if (a.requests.length && a.requests.every((r) => r.outcome === "unchanged")) return "No change reported";
      return a.requests.length && a.requests.every((r) => r.outcome === "superseded") ? "Set aside" : "Finished";
    case "cancelled": return "Cancelled";
  }
}

export function workFocus(review: ReviewView, a: AssignmentView) {
  const open = recoveryFor(review, a);
  const request = open?.work[0] ?? open?.replies[0];
  const first = request && a.requests.find((r) => requestKey(r) === requestKey(request));
  return first ?? workSubject(a);
}

export function workSummary(review: ReviewView, a: AssignmentView, focus = workFocus(review, a)) {
  return progressLabel(focus?.text ?? a.grouping);
}

/** Entries include replies and questions. A sequence number is an entry in the
 * original comment, never the position of a request in a batch or a hold. */
export function commentLabel({ chain, seq }: Pick<RequestRef, "chain" | "seq">) {
  return "Comment " + chain + (seq > 1 ? " · entry " + seq : "");
}

/** When two choices are entries of one comment, identify the first one too. */
export function requestTargets(work: AssignmentView, subject = workSubject(work)) {
  const { requests } = work;
  const label = (r: RequestRef) => commentLabel(r) + (r.seq === 1 && requests.some(other =>
    other.chain === r.chain && other.seq !== r.seq) ? " · entry 1" : "");
  if (requests.length > 2 && subject) return label(subject) + " and " + (requests.length - 1) + " more";
  return requests.map(label).join(" and ");
}

export function conflictLabel(hold: Hold, request: RequestRef) {
  const source = request.review === hold.review ? "" : " in review " + request.review.replace(/^r_/, "");
  const firstOfSeveral = request.seq === 1 && hold.detail.requests?.some(r =>
    r.review === request.review && r.chain === request.chain && r.seq !== request.seq);
  return commentLabel(request) + (firstOfSeveral ? " · entry 1" : "") + source;
}

export function conflictOrder(assignment: AssignmentView) {
  // Conflict edges can arrive backwards. Match the order of Requested fixes,
  // with requests from outside this group following in their original order.
  const order = new Map(assignment.requests.map((r, i) => [requestKey(r), i]));
  const position = (r: RequestRef) => order.get(requestKey(r)) ?? assignment.requests.length;
  return (a: RequestRef, b: RequestRef) => position(a) - position(b);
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
    return { key, request, origin, words: words && progressLabel(words), original: words };
  });
}

/** A pre-pairs hold was between whole conversations. New holds can even
 * contradict themselves within one conversation. Use the same edges as the coordinator. */
export function conflictImpact(hold: Hold, kept: RequestRef) {
  const key = requestKey(kept);
  const pairs = hold.detail.pairs;
  const opposite = pairs?.flatMap(({ a, b }) =>
    requestKey(a) === key ? [b] : requestKey(b) === key ? [a] : [])
    ?? hold.detail.requests?.filter(r => r.review !== kept.review || r.chain !== kept.chain) ?? [];
  const aside = new Map(opposite.map(r => [requestKey(r), r]));
  const against = new Set(aside.keys());
  const remaining = pairs?.filter(({ a, b }) => !against.has(requestKey(a)) && !against.has(requestKey(b))) ?? [];
  return { against, aside: [...aside.values()], remaining };
}

const outcomes: Record<Outcome, string> = {
  changed: "Committed locally", unchanged: "No change reported", asked: "Writer asked a question", resolved: "Resolved",
  superseded: "Set aside", cancelled: "Cancelled", acknowledged: "Acknowledged", committed: "Committed · missing reply",
  unverified: "Reply reports a change · no matching commit", unanswered: "No reply or commit",
};

export function requestOutcome(r: CoordinatedRequest) {
  const result = r.outcome ? outcomes[r.outcome] : r.replySeq != null ? "Reply received · Awaiting checks" : "Outstanding";
  if (r.recovered) return result + " · Reply recovered by revdoc";
  if (r.claim === "question" && r.outcome !== "asked") return result + " · Writer asked a question";
  if (r.claim === "none" && r.outcome === "changed") return result + " · Writer reported no change";
  return result;
}

export function retryStep(recovery: Recovery | undefined, r: RequestRef) {
  if (!recovery || recovery.retry === "none") return;
  const match = (ref: RequestRef) => requestKey(r) === requestKey(ref);
  if (recovery.replies.some(match)) return "Inspect commit without a report";
  if (recovery.work.some(match)) return "Send to writer";
}

export function retryPlan(review: ReviewView, a: AssignmentView) {
  const recovery = recoveryFor(review, a);
  if (!recovery) return null;
  const latest = a.attempts.at(-1);
  const writer = review.coordination?.writers[a.id];
  const session = latest?.thread == null ? undefined : review.sessions?.find(s => s.thread === latest.thread);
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
  else if (writer === "working" || writer === "blocked" || recovery.writer === "active" || (confirm && session && appearsActive(session)))
    blocked = "The writer is still active. Open its session to respond or interrupt the run, then check again.";
  else if (a.waitsFor?.length) blocked = "Check the prerequisite or cancel and send a revised request.";
  else if (a.scopeChange?.blocked) blocked = "A target is no longer available. Cancel and send a revised request.";
  else if (send && review.git.kind !== "ok") blocked = progressLabel(review.git.reason);
  else if (send && review.tipCheckout === null) blocked = "Check out " + review.review.tip + " before sending more work.";
  const destination = send && review.tipCheckout && (a.branch !== review.review.tip || a.checkout !== review.tipCheckout)
    ? { branch: review.review.tip, checkout: review.tipCheckout } : undefined;
  return { assignment: a.id, expected: a.expected, destination, recovery, confirm, send, available, blocked, scope: a.scopeChange };
}

export function retryAction(plan: ReturnType<typeof retryPlan>, kind: "retry" | "restart", confirmed: boolean): CoordinationAction | null {
  if (!plan?.available || !plan.expected || plan.blocked || (plan.confirm && !confirmed) || (kind === "restart" && !plan.send)) return null;
  const attempt = plan.recovery.attempt;
  return { kind, assignment: plan.assignment, expected: plan.expected, ...(plan.destination && {destination: plan.destination}), ...(plan.scope && {scopeToken: plan.scope.token}), ...(attempt === null ? {} : { attempt }), ...(plan.confirm ? { confirmedStopped: true } : {}) };
}

export function replyCount(replies: Recovery["replies"]) {
  return new Set(replies.map((r) => r.review + "/" + r.chain)).size;
}

export function retryDescription({ replies, work, retry }: Recovery) {
  const parts: string[] = [];
  if (replies.length) {
    const count = replyCount(replies);
    parts.push((count === 1 ? "One report is missing." : count + " reports are missing.") +
      " Check the recorded commits before acknowledging. " + (work.length ? "Committed requests won’t be sent again." : "No writer will run or change code."));
  }
  if (work.length) parts.push("Only " + (work.length === 1 ? "one unfinished request goes" : work.length + " unfinished requests go") +
    " to the writer. Retry reuses a session if available. Restart opens a new one.");
  if (retry === "confirm_first") parts.unshift("Confirming can release the checkout and start queued work immediately. It won’t stop the writer.");
  return parts.join(" ");
}

export function requestReply(review: ReviewView, request: RequestRef & { replySeq: number | null }) {
  if (request.replySeq == null || request.review !== review.review.id) return;
  const chain = [...review.chains, ...review.itemChains].find((c) => c.n === request.chain);
  const entry = chain?.entries.find((e) => e.kind === "reply" && e.seq === request.replySeq && e.by?.kind !== "ask");
  return entry?.text;
}

export function recoveredResponse(review: ReviewView, request: RequestRef & { recovered: boolean; replySeq: number | null }) {
  const text = request.recovered && requestReply(review, request);
  if (text) return progressLabel(text);
}

export function matchesRequest(r: CoordinatedRequest, filter: string) {
  const has = (text: string) => text.toLowerCase().includes(filter);
  return has(commentLabel(r)) || has(r.text) || has(requestOutcome(r)) || !!r.files?.some(has)
    || r.commits.some(sha => has(sha) || r.commitFiles?.[sha]?.some(has));
}

export function matchesWork(review: ReviewView, a: AssignmentView, filter: string) {
  return !filter || [workTitle(review, a), a.state, "Round " + a.round, a.branch, a.head, a.checkout].some(text => text.toLowerCase().includes(filter))
    || a.requests.some(r => matchesRequest(r, filter));
}
