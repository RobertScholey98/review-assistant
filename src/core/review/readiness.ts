import type { ReviewSessions } from "../bridge/registry";
import { reviewRequests } from "./requests";
import { decisionDigest } from "../coverage";
import { digest } from "../decisions/ranges";
import type { ProjectRow } from "../store";
import type { GitState, ItemId, ReviewSummary, ReviewView } from "../types";
import { readiness, type Completion, type VerificationTarget, type VerificationView } from "../verification";
import { checkoutHold, outstandingWork } from "../verification/work";
import type { ReviewContext } from "./context";
import type { Live } from "./readings";

export type SavedDecision = { at: string; token: string; head?: string | null; ownership?: Completion["ownership"] };

export function verificationTarget(review: ReviewSummary, live: Live, project: ProjectRow): VerificationTarget {
  // A missing tip checkout cannot start a command. Its saved process may still need stopping.
  return {
    id: review.id,
    folder: live.tipCheckout ?? live.pinnedCheckout?.path ?? project.repoPath,
    branch: live.pinnedCheckout?.branch ?? review.tip,
    head: live.git.kind === "ok" ? live.git.tipSha : "",
  };
}

export function decisionState(ctx: ReviewContext, sessions: Pick<ReviewSessions, "key">, view: ReviewView, verification: VerificationView | null, git: GitState) {
  const id = view.review.id;
  const work = outstandingWork(view);
  const testHold = checkoutHold(verification, work, ctx.store.coordination, (owner, thread) => sessions.key(owner, thread));
  if (testHold && !work.some(w => w.id === testHold.id)) work.push(testHold);
  const requests = reviewRequests(ctx.store, id);
  const check = readiness({ review: view, outstanding: requests.outstanding, marks: ctx.store.workspace(id), verification, work });
  const ownership = view.ownership ?? "mine";
  // The saved token of a finished review is compared with this one for as long as the review lasts. It hashes each item's
  // digest and never the token a client sends, whose form can change.
  const decisions = ctx.store.decisions.latest(id, "item");
  const decided = (item: ItemId) => {
    const row = ctx.store.item(id, item);
    return row === null ? undefined : decisionDigest(git, row, decisions.get(item)?.seq, ctx.store.parts.decisionBasis(id, item));
  };
  const token = check.ready ? digest([id, git, ownership, requests.version, view.items.map((item) => [item.id, decided(item.id), item.approval]),
    view.files.map((f) => f.fingerprint), verification?.tests.filter((t) => t.required).map((t) => t.run?.id), view.pr]) : null;
  return { check, testHold, ownership, token };
}
