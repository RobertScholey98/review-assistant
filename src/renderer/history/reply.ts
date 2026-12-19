import type { ReviewView } from "../../core/types";
import { entryDetails, replyRequests } from "../feedback/evidence";

/** A writer can answer several entries at once, or after another request
 * arrived. Only the assignment for this reply and commit identifies them. */
export function patchReply(review: ReviewView, entry: string, commit: string) {
  const [chainId, seq] = entry.split("-").map(Number);
  const chain = review.itemChains.find(c => c.n === chainId);
  const reply = chain?.entries.find(e => e.seq === seq);
  if (!chain || !reply) return;
  const requests = replyRequests(review, chain.n, reply).filter(r => r.commits.includes(commit));
  if (!requests.length) return;
  const { label, text } = entryDetails(review, chain, reply);
  return { requests, label, text };
}
