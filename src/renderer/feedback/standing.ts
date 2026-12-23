import type { AssignmentView } from "../../core/coordination/types";
import type { ChainN, ChainView, ReviewView } from "../../core/types";
import { chainRoundLine } from "../chainPage";
import type { returnedWork } from "../navigation/handback";
import type { Target } from "../progress/model";
import { workTitle } from "../progress/work";
import { outcome } from "./conversation";

type Work = ReturnType<typeof returnedWork> extends Map<ChainN, infer R> ? R : never;

export type Standing = {
  readonly label: string;
  /** Only a decision that waits on the reviewer is a warning. */
  readonly warning?: boolean;
  readonly spins?: boolean;
  readonly note?: string;
  /** Where to act when the conversation itself can't. */
  readonly open?: Target;
};

/** A retry can move a request to another assignment. Prefer the one that is still in force. */
function assignmentOf(review: ReviewView, chain: ChainN, seq: number) {
  const found = (review.coordination?.assignments ?? []).flatMap(assignment => {
    const request = assignment.requests.find(r => r.review === review.review.id && r.chain === chain && r.seq === seq);
    return request ? [{ assignment, request }] : [];
  });
  return found.findLast(row => row.assignment.state !== "cancelled") ?? found.at(-1);
}

function writerSession(review: ReviewView, assignment: AssignmentView) {
  const thread = assignment.attempts.at(-1)?.thread;
  return thread == null ? undefined : review.sessions?.find(s => s.thread === thread && (s.role === "writer" || s.role === "fix"));
}

/**
 * Where a request stands, in the conversation it was made in. Each label
 * repeats what the assignment records. A reply that mentions a change is not
 * one, and a saved status never says that a writer is at work now.
 */
export function standing(review: ReviewView, chain: ChainView, work: Work | undefined): Standing {
  const label = outcome(chain);
  if (chain.state === "approved") return { label };
  if (chain.ask?.clarification) return { label, warning: true };
  if (label === "Pending review") return review.ownership === "peer" || review.review.settledAt ? { label }
    : { label, note: "Not sent yet. Choose Send when you’re ready." };
  // The assignment stays the source for an answered question. A private
  // question asked since then leaves the writer waiting for the same decision.
  if (work?.kind === "question") return { label: "Writer needs your answer", warning: true };
  if (work?.kind === "fix") return { label: work.request.recovered ? "Recovered change to check" : "Change ready to check" };

  const last = chain.entries.findLast(e => e.kind !== "reply");
  const found = last?.kind === "request" ? assignmentOf(review, chain.n, last.seq) : undefined;
  if (!found) return { label, ...(label === "Change needs attention" && { warning: true }) };
  const { assignment, request } = found;
  if (request.outcome === "superseded") return { label: "Request set aside" };
  if (request.outcome === "cancelled") return { label: "Request cancelled" };
  const open: Target = { kind: "assignment", id: assignment.id };
  const title = workTitle(review, assignment);
  switch (assignment.state) {
    case "queued": return { label: "Queued for the writer" };
    case "preparing":
    case "dispatching": return { label: "Sending to the writer", spins: true };
    case "working": {
      if (review.coordination?.writers[assignment.id] === "blocked") {
        const session = writerSession(review, assignment);
        return { label: "Writer needs a response", warning: true, open: session ? { kind: "session", key: session.key } : open };
      }
      if (request.replySeq) return { label: "Checking the writer’s reply", spins: true };
      return { label: title === "Writer at work" ? "Writer is working on this" : title, spins: true };
    }
    case "held":
    case "unsent":
    case "unknown":
    case "attention":
      // The round's own line gives the reason beside Retry.
      return { label: "Change needs attention", warning: true, open, ...(!chainRoundLine(chain) && { note: title }) };
    default:
      return request.outcome === "unchanged" ? { label: "No change reported" } : { label };
  }
}
