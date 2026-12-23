import { sharedWords } from "../../core/requests/types";
import type { SessionControl, SessionQuestion } from "../../core/bridge/session";
import type { AssignmentView, Lease, WriterReading } from "../../core/coordination/types";
import type { FileView, ReviewSession, ReviewView, RoundChain, ThreadN, WorkspaceMark } from "../../core/types";
import { progressLabel } from "./labels";
import { pendingNow } from "./session";
import { sendBlocked } from "../chainPage";

export type Target = { kind: "assignment"; id: number } | { kind: "session"; key: string } | { kind: "release"; operation: number } | { kind: "journal" };

export function sessionsOf(review: ReviewView): ReviewSession[] {
  const list = [...(review.sessions ?? [])];
  const known = new Set(list.map((s) => s.thread));
  for (const thread of review.threads) {
    if (!thread.hasActivity || known.has(thread.n)) continue;
    list.push({
      key: "thread/" + thread.n, thread: thread.n, title: thread.title, role: "other",
      status: thread.phase.kind, pending: 0, at: "",
    });
  }
  return list.sort((a, b) => Number(pendingNow(b) > 0) - Number(pendingNow(a) > 0) || b.at.localeCompare(a.at));
}

export function forThread(sessions: ReviewSession[], thread?: ThreadN | null): Target | undefined {
  if (thread == null) return;
  const found = sessions.find((s) => s.thread === thread);
  if (found) return { kind: "session", key: found.key };
}

export function needsInput(a: AssignmentView, writer?: WriterReading) {
  return writer === "blocked" || ["held", "unknown", "unsent", "attention"].includes(a.state);
}

/** Keep a waiting writer's assignment reachable without counting the same decision twice.
 * Filtering down to work must still surface the assignment when its session is hidden. */
export function activityGroups(review: ReviewView, sessions: ReviewSession[], work: AssignmentView[]) {
  const waiting = sessions.filter(s => pendingNow(s) > 0);
  const threads = new Set(waiting.flatMap(s => s.thread == null ? [] : [s.thread]));
  const urgent = work.filter(a => {
    const thread = a.attempts.at(-1)?.thread;
    if ((a.state === "working" || a.state === "unknown") && thread != null && threads.has(thread)) return false;
    return needsInput(a, review.coordination?.writers[a.id]);
  });
  const urgentIds = new Set(urgent.map(a => a.id));
  return { waiting, urgent, sessions: sessions.filter(s => !pendingNow(s)), work: work.filter(a => !urgentIds.has(a.id)) };
}

export function mayRelease(review: ReviewView, lease: Lease) {
  return (review.review.settledAt === null) && lease.session === review.review.id &&
    lease.state === "unknown" && lease.holder.kind === "operation";
}

/** Count decisions on the unfiltered Writer details page, independently of unread messages. */
export function activityWaiting(
  review: ReviewView,
  groups = activityGroups(review, sessionsOf(review), [...(review.coordination?.assignments ?? [])]),
) {
  const releases = review.coordination?.leases.filter((lease) => mayRelease(review, lease)) ?? [];
  return groups.waiting.reduce((sum,s)=>sum+pendingNow(s),0) + groups.urgent.length + releases.length;
}

export function leaseText(lease: Lease, review?: ReviewView) {
  if ((review != null)) {
    const holder = lease.holder.kind === "assignment" ? "A fix writer" : lease.session ? "A review session" : "Another operation";
    const reason = lease.holder.kind === "assignment" || lease.session ? "" : " · " + progressLabel(lease.reason);
    return holder + (lease.state === "active" ? " has the checkout" : " may still be writing") + reason;
  }
  const holder = lease.holder.kind === "assignment" ? "Assignment " + lease.holder.id : lease.session ? "A review session" : "Operation " + lease.holder.id;
  return holder + (lease.state === "active" ? " holds the checkout" : " may still be writing") + " · " + lease.reason;
}

export function writeBlocked(review: ReviewView, own?: number) {
  if (review.ownership === "peer") return "This branch belongs to someone else. Keep feedback in comments.";
  if (review.review.settledAt !== null) return "This review is settled, so it takes no changes";
  const lease = review.coordination?.leases.find((l) => l.checkout === review.tipCheckout && !(l.holder.kind === "assignment" && l.holder.id === own));
  if (lease) {
    const reason = leaseText(lease, review);

    return reason + (lease.state === "active" ? ". Wait for it to finish before sending changes." : ". Check Status before sending changes.");
  }
  if (review.git.kind !== "ok") return review.git.reason;
  return null;
}

/** Retry must never turn a single follow-up into a full batch, or lose the user's guidance. */
export function retryPlanning(review: ReviewView) {
  const state = review.batchPlanning;
  return state?.state === "failed" && state.batch.batchToken === review.batchToken ? state.batch : undefined;
}

export function batchBlocked(review: ReviewView) {

  if (!review.review.settledAt && !review.rounds.open.length) {
    return review.ownership === "peer" ? "Feedback stays in this review. Copy it from Conversations when ready." : "No pending changes. Choose Add to pending in a comment to start a batch.";
  }
  if ((review.tipCheckout === null) && review.review.settledAt === null && review.ownership !== "peer")
    return "Check out " + review.review.tip + " to send changes.";
  return sendBlocked({ settled: review.review.settledAt !== null, requests: review.rounds.open.length, tip: review.review.tip, tipCheckout: review.tipCheckout })
    ?? writeBlocked(review);
}

// A row only quotes the beginning of the latest request. Compare all the pending entries,
// including a second request in the same conversation and a new revision of the tip.
export function pendingEntries(review: ReviewView) {
  const logs = new Map([...review.chains, ...review.itemChains].map((chain) => [chain.n, chain]));
  return review.rounds.open.flatMap<RoundChain & { seq: number | null }>((row) => {
    const chain=logs.get(row.chain);
    const entries = chain?.entries.filter((e) => e.kind === "request" && e.round === null &&
      !chain.parts?.some(p=>p.seq===e.seq && p.batch!=null));
    return entries?.length ? entries.map((e) => ({ ...row, seq: e.seq, words: sharedWords(e.text,chain?.parts?.filter(p=>p.seq===e.seq && p.state!=='superseded')??[]) })) : [{ ...row, seq: null }];
  });
}

export function batchKey(review: ReviewView) {
  return JSON.stringify([
    review.review.id, review.batchToken, review.review.tip, review.tipCheckout, review.git.kind === "ok" && [review.git.tipSha, review.git.mergeBase],
    pendingEntries(review).map(({ chain, seq, words }) => [chain, seq, words]),
  ]);
}

export function batchProblem(key: string, current: ReviewView) {
  return batchBlocked(current) ?? (key === batchKey(current) ? null : "The review changed. Check the updated requests before sending.");
}

export function fileApproved(file: FileView, mark?: Extract<WorkspaceMark, { kind: "file" }>) {
  return file.coverage?.approved ?? (file.fingerprint !== undefined && mark?.value === "all" && mark.fingerprint === file.fingerprint);
}

export type Draft = { choices: string[]; custom: string };
export function answersFor(questions: readonly SessionQuestion[], drafts: Map<string, Draft>): Extract<SessionControl, { action: "answer" }>["answers"] | null {
  if (!questions.length) return null;
  const entries: [string, string | string[]][] = [];
  for (const q of questions) {
    const draft = drafts.get(q.id);
    const values = draft?.choices.filter((value) => q.options.some((o) => o.value === value)) ?? [];
    if (q.custom && draft?.custom.trim()) values.push(draft.custom.trim());
    if (!values.length && !q.required) continue;
    if (!values.length || values.length > (q.multiple ? 50 : 1) || values.some((v) => !v || v.length > (q.multiple ? 2000 : 20000))) return null;
    entries.push([q.id, q.multiple ? values : values[0]!]);
  }
  return Object.fromEntries(entries);
}
