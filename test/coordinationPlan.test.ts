import { describe, expect, it } from "vitest";
import { GROUP_MAX, plan } from "../src/core/coordination/plan";
import type { ChainAnchor, PlannedRequest } from "../src/core/coordination/types";
import type { ChainN, ItemId, ReviewId } from "../src/core/types";

const REVIEW = "r1" as ReviewId;
const item = (id: string): ChainAnchor => ({ kind: "item", item: id as ItemId });
const lines = (id: string, file: string, from: number, to: number): ChainAnchor => ({ kind: "diff", item: id as ItemId, quote: "code", diff: { file, lines: { side: "after", from, to } } });
const ask = (chain: number, text: string, anchor: ChainAnchor, files: readonly string[] | null, over: Partial<PlannedRequest> = {}): PlannedRequest => ({
  review: REVIEW, chain: chain as ChainN, seq: 1, text, anchor, files, ...over,
});
const shape = (requests: readonly PlannedRequest[], open: readonly PlannedRequest[] = []) => {
  const { groups, duplicates } = plan(requests, open);
  return { groups: groups.map((g) => g.requests.map((r) => r.chain)), held: groups.map((g) => g.conflicts.length > 0), duplicates: [...duplicates].map(([key, first]) => [key, first.chain]) };
};

describe("grouping requests", () => {
  it("gives requests on one item or one file a writer, and an independent one its own", () => {
    const made = plan([ask(1, "Rename the flag", item("a"), ["a.ts"]), ask(2, "Log the retry", item("b"), ["b.ts"]), ask(3, "Explain the cap", item("a"), ["a.ts"]), ask(4, "Trim the name", item("c"), ["b.ts"])], []);
    expect(made.groups.map((g) => g.requests.map((r) => r.chain))).toEqual([[1, 3], [2, 4]]);
    expect(made.groups.map((g) => g.grouping)).toEqual(["item a", "shared file b.ts"]);
  });

  it("keeps a request about the whole review apart, since nothing says what it touches", () => {
    expect(shape([ask(1, "Rename the flag", item("a"), ["a.ts"]), ask(2, "Run the formatter", { kind: "review" }, null)]).groups).toEqual([[1], [2]]);
  });

  it("caps a group, so a file every item lists doesn't make one context of the whole review", () => {
    const many = Array.from({ length: GROUP_MAX + 2 }, (_, i) => ask(i + 1, `Change number ${i}`, item(`i${i}`), ["shared.ts"]));
    expect(plan(many, []).groups.map((g) => g.requests.length)).toEqual([GROUP_MAX, 2]);
  });

  it("puts every request in exactly one group, and never splits a chain", () => {
    const requests = [ask(1, "Keep the cache", item("a"), ["a.ts"]), ask(1, "And warm it", item("a"), ["a.ts"], { seq: 3 }), ask(2, "Remove the cache", item("a"), ["a.ts"]), ask(3, "Fix the typo", item("a"), ["a.ts"])];
    const { groups } = plan(requests, []);
    expect(groups.flatMap((g) => g.requests.map((r) => `${r.chain}#${r.seq}`)).sort()).toEqual(["1#1", "1#3", "2#1", "3#1"]);
    expect(groups.filter((g) => g.requests.some((r) => r.chain === 1))).toHaveLength(1);
  });
});

describe("conflicts", () => {
  it("holds requests for opposite changes to one thing, and lets their neighbour go", () => {
    expect(shape([ask(1, "Keep the retry loop", item("a"), ["a.ts"]), ask(2, "Fix the typo", item("a"), ["a.ts"]), ask(3, "Please remove the retry loop", item("a"), ["a.ts"])])).toMatchObject({ groups: [[2], [1, 3]], held: [false, true] });
  });

  it("holds two values for one place", () => {
    expect(shape([ask(1, "Time out after 5s", lines("a", "a.ts", 3, 4), ["a.ts"]), ask(2, "Time out after 10s", lines("a", "a.ts", 4, 6), ["a.ts"])]).held).toEqual([true]);
  });

  it("reads a negation as the other side", () => {
    expect(shape([ask(1, "Don't remove the retry loop", item("a"), ["a.ts"]), ask(2, "Remove the retry loop", item("a"), ["a.ts"])]).held).toEqual([true]);
    expect(shape([ask(1, "Don't remove the retry loop", item("a"), ["a.ts"]), ask(2, "Keep the retry loop", item("a"), ["a.ts"])]).held).toEqual([false]);
  });

  it("lets opposite words about different things, or in different files, through", () => {
    expect(shape([ask(1, "Remove the banner", item("a"), ["a.ts"]), ask(2, "Keep exports sorted", item("a"), ["a.ts"])]).held).toEqual([false]);
    expect(shape([ask(1, "Remove the cache", item("a"), ["a.ts"]), ask(2, "Keep the cache", item("b"), ["b.ts"])]).held).toEqual([false, false]);
  });

  it("lets the user's later words in a chain refine their earlier ones", () => {
    expect(shape([ask(1, "Remove the cache", item("a"), ["a.ts"]), ask(1, "Keep the cache", item("a"), ["a.ts"], { seq: 3 })]).held).toEqual([false]);
  });

  it("holds a late request against one a writer already has", () => {
    expect(shape([ask(2, "Keep the retry loop", item("a"), ["a.ts"])], [ask(1, "Remove the retry loop", item("a"), ["a.ts"])]).held).toEqual([true]);
  });
});

describe("duplicates", () => {
  it("links a repeat to the first of its kind, in this batch or in hand", () => {
    const first = ask(1, "Rename the flag.", item("a"), ["a.ts"]);
    expect(shape([first, ask(2, "rename the  flag", item("a"), ["a.ts"]), ask(3, "Rename the flag", item("a"), ["a.ts"])])).toMatchObject({ groups: [[1, 2, 3]], duplicates: [["r1/2#1", 1], ["r1/3#1", 1]] });
    expect(shape([ask(2, "Rename the flag", item("a"), ["a.ts"])], [first]).duplicates).toEqual([["r1/2#1", 1]]);
  });

  it("doesn't link the same words about another place", () => {
    expect(shape([ask(1, "Rename this", lines("a", "a.ts", 1, 2), ["a.ts"]), ask(2, "Rename this", lines("a", "a.ts", 9, 9), ["a.ts"])]).duplicates).toEqual([]);
  });
});
