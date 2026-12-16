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

  const same = [
    ["a sign", "Change offset to -5", "Change offset to 5"],
    ["a comparison", "Change condition to x >= 1", "Change condition to x <= 1"],
    ["a comparison with no spaces", "Change condition to x>=1", "Change condition to x <= 1"],
    ["the case of a literal", "Change label to `ABC`", "Change label to `abc`"],
    ["the case of a bare value", "Change label to ABC", "Change label to abc"],
    ["a sign with no setting verb", "Return -1 here", "Return 1 here"],
    ["a logical operator", "Return a && b", "Return a || b"],
    ["a negation sign", "Change the condition to !enabled", "Change the condition to enabled"],
    ["a decimal", "Change ratio to 0.5", "Change ratio to 5"],
    ["a unit", "Change delay to 5s", "Change delay to 5ms"],
    ["a separator", "Change separator to ;", "Change separator to :"],
    ["spacing inside a literal", "Change label to `a b`", "Change label to `a  b`"],
    ["a name", "Rename this to total", "Rename this to sum"],
    ["a path", "Move this to src/a", "Move this to src/b"],
    ["a reason after the value", "Change the offset to -5 since it starts early", "Change offset to 5"],
  ] as const;
  it.each(same)("asks the user to choose between requests that differ in %s, in either order", (_, first, second) => {
    const at = lines("a", "a.ts", 3, 4);
    for (const [x, y] of [[first, second], [second, first]]) {
      expect(shape([ask(1, x!, at, ["a.ts"]), ask(2, y!, at, ["a.ts"])])).toEqual({ groups: [[1, 2]], held: [true], duplicates: [] });
      expect(shape([ask(2, y!, at, ["a.ts"])], [ask(1, x!, at, ["a.ts"])])).toEqual({ groups: [[2]], held: [true], duplicates: [] });
    }
  });

  it("holds two values for one named thing across items and reviews that share its file", () => {
    const [mine, theirs] = [ask(1, "Change offset to 5", item("a"), ["a.ts"]), ask(1, "Change offset to -5", item("b"), ["a.ts"], { review: "r2" as ReviewId })];
    expect(plan([mine], [theirs]).groups[0]?.conflicts).toMatchObject([{ why: "They ask for different values for offset.", b: { review: "r2" } }]);
    expect(shape([mine], [{ ...theirs, files: ["b.ts"] }]).held).toEqual([false]);
  });

  it("lets different values through for other things, other lines and other kinds of change", () => {
    const free = (first: string, second: string, a = item("a"), b = item("a")) => expect(shape([ask(1, first, a, ["a.ts"]), ask(2, second, b, ["a.ts"])]).held).toEqual([false]);
    free("Change offset to 5", "Change limit to 6");
    free("Change this offset to 5", "Change this offset to 6", lines("a", "a.ts", 1, 2), lines("a", "a.ts", 30, 31));
    free("Change the loop to skip empty rows", "Change the loop to log each row");
    free("Rename the Flag", "Rename the flag!");
    free("Rename it, then test", "Rename it; then test");
    free("Don't export the user's name", "Explain the user's name");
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

  it("needs the same words, whatever their spacing, first capital and full stop", () => {
    const at = item("a");
    const linked = (first: string, second: string): boolean => shape([ask(1, first, at, ["a.ts"]), ask(2, second, at, ["a.ts"])]).duplicates.length === 1;
    expect(linked("Change offset to -5", "change  offset to -5.")).toBe(true);
    expect(linked("Change label to `ABC`.", "change label to `ABC`")).toBe(true);
    expect(linked("Use x >= 1. Then test it", "use x >= 1. then test it.")).toBe(true);
    for (const [first, second] of [
      ["Change offset to -5", "Change offset to 5"],
      ["Change condition to x >= 1", "Change condition to x <= 1"],
      ["Change label to `ABC`", "Change label to `abc`"],
      ["Change label to `ABC.`", "Change label to `ABC`"],
      ["Foo should be exported", "foo should be exported"],
      ["Remove the constant?", "Remove the constant"],
      ["Spread ...rest here", "Spread rest here"],
      ["Call foo()", "Call foo"],
    ]) expect([first, linked(first!, second!)]).toEqual([first, false]);
  });
});
