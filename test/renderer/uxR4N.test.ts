import { expect, it } from "vitest";
import type { ReviewView } from "../../src/core/types";
import { changeVisits } from "../../src/renderer/navigation/handback";
import { groupedFacts, statusFacts } from "../../src/renderer/navigation/notifications";

it("names each fix by the original request while opening the exact returned entry", () => {
  const requests = [7, 11].map((chain, i) => ({
    chain, review: "sample", seq: i ? 3 : 1, replySeq: i ? 4 : 2, text: "Keep zero",
    outcome: "changed", commits: ["shared"],
  }));
  const review = {
    privateRuntime: true, review: { id: "sample", settledAt: null }, git: { kind: "ok", tipSha: "shared" },
    items: [{ id: "limit", title: "Alert limit", approval: { state: "none" } }],
    threads: [], chains: [], files: [],
    itemChains: requests.map(request => ({
      n: request.chain, state: "waiting", anchor: { kind: "item", item: "limit" },
      entries: [
        { kind: "request", seq: request.seq, text: request.text },
        { kind: "reply", seq: request.replySeq, by: { kind: "author" }, text: "Done", at: "today" },
      ],
    })),
    coordination: { assignments: [{ state: "done", requests }] },
  } as unknown as ReviewView;
  const facts = statusFacts(review);
  const choices = groupedFacts(facts, [])[0]?.choices;
  expect(choices?.map(f => [f.comment, f.detail, f.origin, f.target.chain, f.target.seq])).toEqual([
    ["Comment 7", "Keep zero", "Alert limit", 7, 2],
    ["Comment 11 · entry 3", "Keep zero", "Alert limit", 11, 4],
  ]);
  expect(changeVisits(facts, review.items).map(row => row.title)).toEqual([
    "Comment 7 · Keep zero · Alert limit", "Comment 11 · entry 3 · Keep zero · Alert limit",
  ]);
  expect(groupedFacts(facts, [facts[0]!.key])[0]).toMatchObject({ comment: "Comment 11 · entry 3", target: { seq: 4 } });
  expect(facts.every(f => !f.key.includes("Keep zero"))).toBe(true);
});
