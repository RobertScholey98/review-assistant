import { expect, it } from "vitest";
import type { ChainEntry, ChainN, ListedChain, ReviewView, RoundN, ThreadN } from "../../src/core/types";
import { roundGroups } from "../../src/renderer/chainPage";
import { entryDetails, replyContext } from "../../src/renderer/feedback/evidence";
import { pendingEntries } from "../../src/renderer/progress/model";
import { commentLabel } from "../../src/renderer/progress/work";

const n = 4 as ChainN;
const request: ChainEntry = { kind: "request", seq: 3, text: "Keep the default.", round: 1 as RoundN, at: "" };
const pending: ChainEntry = { ...request, seq: 4, round: null };
const reply: ChainEntry = { kind: "reply", by: { kind: "author", thread: 2 as ThreadN }, seq: 5, text: "Done.", at: "" };
const chain: ListedChain = { n, anchor: { kind: "review" }, state: "waiting", gone: false, sectionHeading: null, entries: [request, pending, reply] };
const target = { review: "here", chain: n, seq: request.seq, replySeq: reply.seq, text: request.text };

function view(requests: typeof target[]) {
  return {
    review: { id: "here" }, chains: [], itemChains: [chain],
    rounds: { open: [{ chain: n, item: null, words: "Keep…" }] },
    coordination: { assignments: [{ requests }] },
  } as unknown as ReviewView;
}

it("keeps the sent entry, identical pending follow-up and delayed reply aligned with Activity", () => {
  const review = view([target, { ...target, review: "elsewhere", seq: 4 }]);
  const sentLabel = commentLabel(target);
  const pendingLabel = commentLabel({ chain: n, seq: pending.seq });
  expect(pendingLabel).not.toEqual(sentLabel);
  expect(entryDetails(review, chain, request).requestLabel).toEqual(sentLabel);
  expect(entryDetails(review, chain, pending)).toMatchObject({ requestLabel: pendingLabel, label: "Change request · Pending" });
  expect(entryDetails(review, chain, reply)).toMatchObject({ requestLabel: sentLabel, targets: [target] });
  expect(replyContext(review, chain)).toEqual({ label: sentLabel, text: request.text });
  expect(roundGroups(pendingEntries(review))[0]?.chains).toMatchObject([{ chain: n, seq: 4, words: pending.text }]);
});

it("does not attach a group or an unlinked reply to an arbitrary single entry", () => {
  const grouped = entryDetails(view([target, { ...target, seq: 1 }]), chain, reply);
  expect(grouped.requestLabel).toBeUndefined();
  expect(grouped.targets.map(t => t.seq)).toEqual([3, 1]);
  expect(entryDetails(view([]), chain, reply)).toMatchObject({ requestLabel: "Comment 4", targets: [] });
});
