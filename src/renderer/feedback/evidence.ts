import type { CoordinatedRequest } from "../../core/coordination/types";
import type { Seen } from "../../core/learning/types";
import type { ChainEntry, ChainN, ReviewView } from "../../core/types";

export function comparisonLabel(source: Seen, git: ReviewView["git"]) {
  if (git.kind !== "ok") return "Latest revision unavailable";
  if (source.tip !== git.tipSha) return "Earlier revision · Latest " + git.tipSha.slice(0, 8);
  if (source.base && source.base !== git.mergeBase) return "Earlier comparison · Latest base " + git.mergeBase.slice(0, 8);
  return "Latest revision";
}

type RecordedRequest = CoordinatedRequest & { readonly commitFiles?: Readonly<Record<string, readonly string[]>> };

/** A reply can cover several requests and commits. Planned files are not evidence of what changed. */
export function replyPatches(review: ReviewView, chain: ChainN, entry: ChainEntry) {
  const patches = new Map<string, Set<string>>();
  if (entry.kind !== "reply" || entry.by.kind !== "author") return patches;
  for (const assignment of review.coordination?.assignments ?? []) {
    for (const request of assignment.requests as readonly RecordedRequest[]) {
      if (request.review !== review.review.id || request.chain !== chain || request.replySeq !== entry.seq) continue;
      for (const sha of request.commits) {
        const files = patches.get(sha) ?? new Set<string>();
        for (const path of request.commitFiles?.[sha] ?? []) files.add(path);
        patches.set(sha, files);
      }
    }
  }
  return patches;
}
