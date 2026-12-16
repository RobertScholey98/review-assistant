import { exactQuestions } from "./conversation";
import type { CoordinatedRequest } from "../../core/coordination/types";
import type { Seen } from "../../core/learning/types";
import type { ChainEntry, ChainN, ChainView, ListedChain, ReviewView } from "../../core/types";

export function comparisonLabel(source: Seen, git: ReviewView["git"]) {
  if (git.kind !== "ok") return "Latest revision unavailable";
  if (source.tip !== git.tipSha) return "Earlier revision · Latest " + git.tipSha.slice(0, 8);
  if (source.base && source.base !== git.mergeBase) return "Earlier comparison · Latest base " + git.mergeBase.slice(0, 8);
  return "Latest revision";
}

/** Only the coordinator knows which requests a writer addressed, including grouped work. */
export function replyRequests(review: ReviewView, chain: ChainN, entry: ChainEntry): CoordinatedRequest[] {
  if (entry.kind !== "reply" || entry.by.kind !== "author") return [];
  return (review.coordination?.assignments ?? []).flatMap(a => a.requests.filter(r =>
    r.review === review.review.id && r.chain === chain && r.replySeq === entry.seq));
}

export function replyTargets(review: ReviewView, chain: ListedChain | ChainView, entry: ChainEntry) {
  return entry.kind === "reply" && entry.by.kind === "author"
    ? replyRequests(review, chain.n, entry) : exactQuestions(entry, chain);
}

export function replyImpact(requests: readonly CoordinatedRequest[]) {
  if (!requests.length) return "No linked request information";
  const labels = requests.map(r => {
    if (r.outcome === "unverified") return "Change unverified";
    if (r.outcome === "asked" || r.claim === "question") return "Writer asked a question";
    if (r.commits.length) return r.recovered ? "Recovered commit" : "Committed locally";
    if (r.outcome === "unchanged" || r.claim === "none") return "No change reported";
    return "No linked commit";
  });
  return [...new Set(labels)].join(" · ");
}

/** A reply can cover several requests and commits. Planned files are not evidence of what changed. */
export function replyPatches(review: ReviewView, chain: ChainN, entry: ChainEntry) {
  const patches = new Map<string, Set<string>>();
  for (const request of replyRequests(review, chain, entry)) {
    for (const sha of request.commits) {
      const files = patches.get(sha) ?? new Set<string>();
      for (const path of request.commitFiles?.[sha] ?? []) files.add(path);
      patches.set(sha, files);
    }
  }
  return patches;
}
