import { commentLabel } from "../progress/work";
import { clarificationPair, entryLabel, exactQuestions, replyText } from "./conversation";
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

/** The current agent can change between answers. Never infer the sender from today's settings. */
function replySession(review: ReviewView, chain: ListedChain | ChainView, entry: ChainEntry) {
  if (entry.kind !== "reply") return;
  const by = entry.by;
  if (by.kind === "author") {
    return review.sessions?.find(s => s.thread === by.thread && (s.role === "writer" || s.role === "fix"));
  }
  const key = chain.ask?.sources?.[entry.seq]?.session;
  if (key) return review.sessions?.find(s => s.key === key && s.role === "question" && (s.chain === undefined || s.chain === chain.n));
}

/** Only an assignment record can attribute a message to the app. A writer can quote the recovery notice. */
export function entryDetails(review: ReviewView, chain: ListedChain | ChainView, entry: ChainEntry) {
  const writer = entry.kind === "reply" && entry.by.kind === "author";
  const requests = writer ? replyRequests(review, chain.n, entry) : [];
  const recovered = requests.some(r => r.recovered);
  // A delayed reply can land after another request. Only a single recorded
  // target belongs in its heading. Grouped replies label each quote instead.
  const requestLabel = entry.kind === "request" ? commentLabel({ chain: chain.n, seq: entry.seq })
    : writer && requests.length === 1 && requests[0] ? commentLabel(requests[0])
    : writer && !requests.length ? "Comment " + chain.n : undefined;
  const questions = writer ? [] : exactQuestions(entry, chain);
  // A direct answer can point back to the question in its heading. Preserve
  // every quote on delayed or grouped answers and all writer replies.
  const direct = questions.length === 1 && questions[0]?.seq === entry.seq - 1 ? questions[0] : undefined;
  return {
    direct, targets: writer ? requests : questions,
    recovered, requestLabel,
    session: recovered ? undefined : replySession(review, chain, entry),
    label: recovered ? "Recovered by Review Assistant" : entryLabel(entry, chain),
    text: replyText(entry.text, recovered),
  };
}

/** Anchor the composer to the words behind the latest reply, even when
 * another request was added while the writer was working. */
export function replyContext(review: ReviewView, chain: ListedChain | ChainView) {
  const last = clarificationPair(chain)?.question ?? chain.entries.at(-1);
  if (!last) return;
  const info = entryDetails(review, chain, last);
  const original = info.targets.length === 1 ? info.targets[0] : undefined;
  return { label: info.requestLabel ?? "Comment " + chain.n, text: original?.text ?? info.text };
}

export function replyImpact(requests: readonly CoordinatedRequest[]) {
  if (!requests.length) return "No linked request information";
  const labels = requests.map(r => {
    if (r.outcome === "unverified") return "Change unverified";
    if (r.outcome === "asked" || r.claim === "question") return "Writer asked a question";
    if (r.commits.length) return r.recovered ? "Recovered commit" : "Committed locally";
    if (r.outcome === "unchanged" || r.claim === "none") return "No change reported";
    if (r.outcome === null && r.claim === "change") return "Checking for the writer’s commit…";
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

/** Shared file names or matching words do not prove a shared change. Only
 * mention requests attributed to this exact commit in the same review. */
export function sharedRequests(review: ReviewView, sha: string, addressed: readonly CoordinatedRequest[]) {
  const labels = new Set<string>();
  for (const assignment of review.coordination?.assignments ?? []) {
    for (const other of assignment.requests) {
      if (other.review !== review.review.id || !other.commits.includes(sha)) continue;
      if (addressed.some(r => r.chain === other.chain && r.seq === other.seq)) continue;
      labels.add(commentLabel(other));
    }
  }
  return [...labels];
}
