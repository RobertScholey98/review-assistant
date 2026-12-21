import type { ChainN, ChainView, ListedChain, ReviewView, ItemId, ItemListing } from "../../core/types";
import type { FixPreview } from "../../core/decisions/fixTypes";
import type { CoordinatedRequest } from "../../core/coordination/types";
import { privateLabel } from "./copy";
import type { Fact, Target } from "./notifications";

type Returned = { kind: "fix" | "question" | "working"; request: CoordinatedRequest };

/** A read-only side conversation after a fix does not supersede it. A new
 * request, clarification, or unresolved question does. */
function writerReply(chain: Pick<ListedChain, "state" | "entries" | "ask">) {
  if (chain.state !== "waiting" || chain.ask?.clarification) return;
  for (let i = chain.entries.length - 1; i >= 0; i--) {
    const entry = chain.entries[i]!;
    if (entry.kind === "reply" && entry.by.kind === "author") return entry.seq;
    if (entry.kind === "request" || entry.kind === "comment") break;
  }
}

export function fixForReply(review: ReviewView, chain: ChainView, work: Returned | undefined) {
  if (work?.kind !== "fix" || chain.anchor.kind === "review" || review.git.kind !== "ok" || review.review.settledAt ||
      chain.ask && chain.ask.status.kind !== "answered") return false;
  const requests = chain.entries.filter(e => e.kind === "request");
  return !work.request.recovered && requests.length === 1 && requests[0]?.round != null &&
    requests[0]?.seq === work.request.seq && writerReply(chain) === work.request.replySeq;
}

/** The server validates the token again on accept. Also refuse a preview of a
 * conversation newer than the one still on screen. */
export function matchesPreview(review: ReviewView, chain: ChainView, preview: FixPreview, work: Returned) {
  return chain.anchor.kind !== "review" && preview.item === chain.anchor.item &&
    preview.seq === chain.entries.at(-1)?.seq && review.git.kind === "ok" && preview.tip === review.git.tipSha &&
    !!preview.commits.length && preview.commits.length === work.request.commits.length && work.request.commits.every(sha => preview.commits.some(c => c.sha === sha));
}

/** A message that claims a fix isn't enough. Match the latest reply to the
 * particular request and wait for the coordinator to confirm the writer ended.
 * A question, on the other hand, can require intervention during the run. */
export function returnedWork(review: ReviewView): Map<ChainN, Returned> {
  const result = new Map<ChainN, Returned>();
  if (!review.coordination) return result;
  const replies = new Map<ChainN, number>();
  for (const chain of [...review.chains, ...review.itemChains]) {
    const seq = writerReply(chain);
    if (seq !== undefined) replies.set(chain.n, seq);
  }
  for (const assignment of review.coordination.assignments) {
    for (const request of assignment.requests) {
      if (request.review !== review.review.id || !request.replySeq || replies.get(request.chain) !== request.replySeq) continue;
      if (request.outcome === "asked" || request.claim === "question") {
        result.set(request.chain, { kind: "question", request });
      } else if (assignment.state === "done" && request.outcome === "changed" && request.commits.length &&
        result.get(request.chain)?.kind !== "question") {
        result.set(request.chain, { kind: "fix", request });
      } else if (assignment.state === "working" && !result.has(request.chain)) {
        result.set(request.chain, { kind: "working", request });
      }
    }
  }
  return result;
}

export type ChangeVisit = { key: string; title: string; item: ItemId; target: Target };

/** A reading shortcut, independent of notification dismissal. Several affected
 * files in one item belong together. Two conversations retain distinct stops. */
export function changeVisits(facts: readonly Fact[], order: readonly ItemListing[]): ChangeVisit[] {
  const byItem = new Map<ItemId, ChangeVisit[]>();
  for (const { kind, key, comment, detail, target } of facts) {
    if ((kind !== "fix" && kind !== "changed") || target.page.kind !== "item") continue;
    const item = target.page.item;
    let rows = byItem.get(item);
    if (!rows || (target.chain && !rows[0]?.target.chain)) {
      rows = [];
      byItem.set(item, rows);
    }
    if ((rows.length && !target.chain) || rows.some(row => row.target.chain === target.chain)) continue;
    rows.push({ key, item, title: target.chain ? [comment, detail].filter(Boolean).join(" · ") : "", target });
  }
  return order.flatMap(({ id, title }) => (byItem.get(id) ?? []).map(row => ({
    ...row, title: [row.title, privateLabel(title)].filter(Boolean).join(" · "),
  })));
}

export function nextVisit(visits: ChangeVisit[], order: readonly ItemListing[], current: ItemId | null, last: string | undefined) {
  if (!current) return visits[0];
  const index = visits.findIndex(row => row.item === current && row.key === last);
  if (index >= 0) return visits[index + 1] ?? visits[0];
  const same = visits.find(row => row.item === current && row.target.chain);
  if (same) return same;
  const positions = new Map(order.map(({ id }, i) => [id, i]));
  const at = positions.get(current) ?? -1;
  return visits.find(row => (positions.get(row.item) ?? -1) > at) ?? visits[0];
}
