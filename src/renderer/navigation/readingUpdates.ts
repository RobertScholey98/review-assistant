import type { ChainN, ItemId, ReviewView } from "../../core/types";
import { clarificationPair } from "../feedback/conversation";
import { privateLabel } from "./copy";
import { changeVisits, pendingRequest, type ChangeVisit } from "./handback";
import { statusFacts, type Fact } from "./notifications";

export type ReadingUpdate = ChangeVisit & {
  kind: "question" | "change";
  /** An explicit request for clarification belongs to the private conversation. */
  clarification?: boolean;
};

/** A thread or an unanswered private Ask alone is not a running writer. */
export function workingItems(review: ReviewView) {
  const working = new Set<ItemId>();
  if (review.review.settledAt || review.completedAt || !review.coordination?.assignments.some(a => a.state === "working")) return working;
  const chains = new Map(review.itemChains.map(c => [c.n, c]));
  const items = new Set(review.items.map(item => item.id));
  for (const assignment of review.coordination.assignments) {
    if (assignment.state !== "working") continue;
    const writer = review.coordination.writers?.[assignment.id];
    if (writer && writer !== "working" && writer !== "unread") continue;
    for (const request of assignment.requests) {
      if (request.review !== review.review.id || request.outcome === "asked" || request.claim === "question") continue;
      const chain = chains.get(request.chain);
      if (!chain || chain.gone || chain.anchor.kind === "review" || !pendingRequest(chain, request)) continue;
      if (items.has(chain.anchor.item)) working.add(chain.anchor.item);
    }
  }
  return working;
}

/** Reading and dismissing Activity never settle a decision. Status supplies
 * current, anchored replies and the changed files still needing reassessment.
 * Questions lead the tour even when a change comes earlier in the document. */
export function readingUpdates(review: ReviewView): ReadingUpdate[] {
  if (review.review.settledAt || review.completedAt) return [];
  const working = workingItems(review);
  const items = new Map(review.items.map((item, index) => [item.id, { item, index }]));
  const chains = new Map(review.itemChains.map(chain => [chain.n, chain]));
  const questions = new Map<ChainN, ReadingUpdate>();
  const changes: Fact[] = [];
  for (const fact of statusFacts(review)) {
    const { target, kind } = fact;
    if (target.page.kind !== "item") continue;
    const item = target.page.item;
    const row = items.get(item);
    if (!row) continue;
    if (kind === "changed") {
      // An approval can go stale during the run. Keep the caution visible,
      // but don't advertise the item as ready while it's still being edited.
      if (target.chain || row.item.approval.state === "approved" || working.has(item)) continue;
      // A file notice can disappear while another file in this item still
      // needs review. Tie the stop to the item comparison when available.
      const token = row.item.reviewCheck?.token;
      changes.push(token ? { ...fact, key: JSON.stringify(["changed", item, token]) } : fact);
      continue;
    }
    if ((kind !== "question" && kind !== "fix") || !target.chain || !target.seq) continue;
    const chain = chains.get(target.chain);
    if (!chain || chain.state === "approved" || chain.gone) continue;
    // Only returnedWork supplies a writer reply sequence. An item-only notice
    // (e.g. Learn) or a claim without a confirmed reply cannot start a visit.
    const reply = chain.entries.find(entry => entry.seq === target.seq);
    if (reply?.kind !== "reply") continue;
    if (kind === "fix") {
      if (reply.by.kind === "author") changes.push(fact);
      continue;
    }
    if (questions.has(chain.n)) continue;
    const clarification = reply.by.kind === "ask";
    if (clarification && clarificationPair(chain)?.reply !== reply) continue;
    questions.set(chain.n, {
      key: fact.key, kind, item, target, ...(clarification && { clarification }),
      title: ["Comment " + chain.n, privateLabel(reply.text.slice(0, 200)), privateLabel(row.item.title)].join(" · "),
    });
  }
  return [
    ...[...questions.values()].sort((a, b) => items.get(a.item)!.index - items.get(b.item)!.index ||
      a.target.chain! - b.target.chain!),
    ...changeVisits(changes, review.items).map(row => ({ ...row, kind: "change" as const })),
  ];
}
