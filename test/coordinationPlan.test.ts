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
    ["a bare letter that also reads as an article", "Set the label to A", "Set label to B"],
    ["a bare value after equals", "Set label = a", "Set label = b"],
    ["a numbered setting's value", "Set port1 to 80", "Set port1 to 81"],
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

  it.each([
    ["Set port1 to 80", "Set port2 to 80"],
    ["Set port1 to 80", "Set port2 to 81"],
    ['Set "host" to 80', 'Set "port" to 80'],
    ["Set the label to a name", "Set label to name"],
  ])("keeps compatible assignments independent: %s and %s", (first, second) => {
    const at = item("a");
    const a = ask(1, first, at, ["a.ts"]), b = ask(2, second, at, ["a.ts"]);
    for (const [x, y] of [[a, b], [b, a]] as const) {
      expect(shape([x, y]).held).toEqual([false]);
      expect(shape([x], [y]).held).toEqual([false]);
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

  it("holds a late request against one a writer already has", () => {
    expect(shape([ask(2, "Keep the retry loop", item("a"), ["a.ts"])], [ask(1, "Remove the retry loop", item("a"), ["a.ts"])]).held).toEqual([true]);
  });
});

describe("two requests of one conversation", () => {
  const at = item("a");
  const talk = (first: string, second: string) => plan([ask(1, first, at, ["a.ts"]), ask(1, second, at, ["a.ts"], { seq: 3 })], []).groups;

  it.each([
    ["Set refresh to 90", "Change refresh to 60"],
    ["Set the refresh interval to 90", "Refresh should be 60"],
    ["Set refresh to 90", "Use 60 for refresh"],
    ["Set refresh to 90", "Change it to 60"],
    ["Keep refresh at 90", "Lower refresh to 60"],
    ["Set delay to 5s", "Change delay to 5ms"],
    ["Set offset to -5", "Change offset to 5"],
    ["Set label to ABC", "Change label to abc"],
    ["Set label to `ABC`", "Change the label to `abc`"],
    ["Set refresh to 90", "Don't set refresh to 90"],
    ["Remove the retry on this failure", "This failure must always retry"],
    ["This failure must always retry", "Remove the retry on this failure"],
    ["This failure must always retry", "Never retry this failure"],
    ["Remove the cache", "Keep the cache"],
    ["Remove the cache", "Keep the cache warm"],
    ["Rename the helper and set refresh to 90", "Change refresh to 60. Then test it."],
    ["Time out after 5s", "Time out after 10s"],
    ["Return -1 here", "Return 1 here"],
    ["Set condition to x >= 1", "Change condition to x <= 1"],
    ["Change label to `a?b`", "Set the label to `a?c`"],
    ["Log the value", "Don't log the value"],
    ["Set caching to true", "Change caching to false"],
    ["Turn caching on", "Turn caching off"],
    ["Leave refresh as it is", "Set refresh to 60"],
    ["Remove the timeout", "Set the timeout to 5s"],
    ["Set refresh to 60 on mobile", "Set refresh to 90"],
    ["Refresh must not be 90", "Set refresh to 90"],
    ["Set timeout to at least 5 seconds", "Change the timeout to 2s"],
    ["Export this function", "This function should not be exported"],
    ["Set retries to three", "Change retries to 5"],
    ["The retry must be removed", "Keep the retry"],
    ["Set refresh to 1,000", "Change refresh to 1,500"],
    ["Indent by 2", "Indent by 4"],
    ["Set refresh to +5", "Update refresh to −5"],
    ["Set refresh to 90", "Please can you change refresh to 60?"],
    ["Remove the cache and the retry", "Always retry"],
    ["Stop retrying on this failure", "Keep retrying on this failure"],
    ["Set refresh to 90", "And could you change refresh to 60"],
    ["Set label to Hello world", "Change label to Goodbye world"],
    ["Extract this to a helper", "Inline this"],
    ["Set refresh to 90\nAdd a test", "Fix the typo.\nChange refresh to 60"],
    ["Don't change the refresh", "Set refresh to 60"],
    ["Make sure this failure always retries", "Remove the retry"],
    ["`refreshMs` should be 90", "Change refreshMs to 60"],
    ["refresh = 90", "refresh = 60"],
    ["Limit retries to 3", "Set retries to 5"],
  ])("that can't both be done wait for the user: %s / %s", (first, second) => {
    const [group, ...others] = talk(first, second);
    expect(others).toEqual([]);
    expect(group?.conflicts).toMatchObject([{ a: { chain: 1, seq: 1 }, b: { chain: 1, seq: 3 } }]);
    // The same holds while a writer has the first.
    expect(shape([ask(1, second, at, ["a.ts"], { seq: 3 })], [ask(1, first, at, ["a.ts"])]).held).toEqual([true]);
  });

  it.each([
    ["Update the docs to match", "Update the docs to mention refresh"],
    ["Should this retry?", "Never retry"],
    ["Move the check to the start", "Move the log to the end"],
    ["Make the button blue", "Make the label red"],
    ["Keep the tests green", "Remove the old tests"],
    ["Add a comment to explain", "Remove the comment on line 3"],
    ["Return null on error", "Return 5 on success"],
    ["It should retry", "Don't retry forever"],
    ["Do not change the API", "Set the timeout to 5s"],
    ["Reduce the padding", "Increase the margin"],
    ["Set refresh to 90.", "Is 60 better? Keep it as you think"],
    ["Remove the cache because it leaks", "Keep the comment because it helps"],
    ["Use a map. Why is this a list?", "Use a set of ids for lookups"],
    ["Set retries to 3 and timeout to 5s", "Change delay to 3 and log it"],
    ["Set refresh to 90", "Never mind, set refresh to 60"],
    ["On mobile, set refresh to 60", "On desktop, set refresh to 90"],
    ["Rename the constant", "Rename the constant."],
    ["Set refresh to 90", "Actually, change refresh to 60"],
    ["Set refresh to 90", "Use 60 for refresh, not 90"],
    ["Set refresh to 90", "Set refresh to 60 on mobile"],
    ["Set refresh to 90 on desktop", "Set refresh to 60 on mobile"],
    ["Set refresh to 60 on mobile", "Set refresh to 90 everywhere else"],
    ["Set refresh to 90", "Change refresh to 90 seconds"],
    ["Set refresh to 1 minute", "Change refresh to 60s"],
    ["Set refresh to 90", "Set the limit to 60"],
    ["Set refresh to 90", "And log it"],
    ["Keep the cache", "And warm it"],
    ["Rename the constant", "And export it twice"],
    ["Add a test for 1", "Add a test for 2"],
    ["Log `a`", "Log `b`"],
    ["Remove the old retry loop", "Add a retry helper"],
    ["Change the loop to skip empty rows", "Set the loop to log each row"],
    ["Don't set refresh to 90", "Set refresh to 60"],
    ["Set timeout to at least 5 seconds", "Change the timeout to 8s"],
    ["Remove the log that prints the id", "Keep the log that prints the name"],
    ["Remove line 4", "Keep line 9"],
    ["Remove the cache", "Keep the cache for admins"],
    ["Rename foo to bar", "Move foo to src/bar"],
    ["Set refresh to 90", "Look again"],
    ["Extract the helper", "Keep it private"],
    ["Remove the wrapper", "Keep it simple"],
    ["Set the minimum refresh to 60", "Set the maximum refresh to 90"],
    ["Don't remove the retry", "Keep the retry"],
    ["Don't log the password", "Log the value"],
    ["Retry on timeouts", "Never retry on auth failures"],
    ["Set `Foo` to 5", "Set `foo` to 6"],
    ["Remove the banner", "Add a footer"],
    ["Add a retry", "Retry at most 3 times"],
  ])("that add to, narrow or correct one another go to one writer: %s / %s", (first, second) => {
    expect(talk(first, second)).toMatchObject([{ requests: [{ seq: 1 }, { seq: 3 }], conflicts: [] }]);
  });

  it("name what they disagree on, and hold every pair that does", () => {
    const [group] = plan([ask(1, "Set refresh to 90", at, ["a.ts"]), ask(1, "Log it", at, ["a.ts"], { seq: 2 }), ask(1, "Change refresh to 60", at, ["a.ts"], { seq: 3 }), ask(1, "Make refresh 30", at, ["a.ts"], { seq: 4 })], []).groups;
    expect(group?.requests.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    expect(group?.conflicts.map(({ a, b, why }) => [a.seq, b.seq, why])).toEqual([[1, 3], [1, 4], [3, 4]].map((pair) => [...pair, "They ask for different values for refresh."]));
  });

  it("leave their neighbours free, and link a repeat as before", () => {
    expect(shape([ask(1, "Set refresh to 90", at, ["a.ts"]), ask(1, "Change refresh to 60", at, ["a.ts"], { seq: 2 }), ask(2, "Fix the typo", at, ["a.ts"])])).toMatchObject({ groups: [[1, 1], [2]], held: [true, false] });
    expect(shape([ask(1, "Set refresh to 90", at, ["a.ts"]), ask(1, "set refresh to 90.", at, ["a.ts"], { seq: 2 })])).toEqual({ groups: [[1, 1]], held: [false], duplicates: [["r1/1#2", 1]] });
  });
});

describe("counts and limits for the same implementation", () => {
  const target = lines("poll", "settings.ts", 8, 8);
  it("still holds contradictory bare values on a whole item", () => {
    expect(shape([ask(1, "Set this to 1", item("a"), ["a.ts"]), ask(2, "Set this to 2", item("a"), ["a.ts"])]).held).toEqual([true]);
  });
  const outcome = (first: string, second: string) => {
    const held = [];
    for (const [a, b] of [[first, second], [second, first]] as const) {
      for (const chain of [1, 2]) {
        const before = ask(1, a, target, ["settings.ts"]);
        const next = ask(chain, b, target, ["settings.ts"], { seq: 2 });
        held.push(shape([before, next]).held.includes(true), shape([next], [before]).held.includes(true));
      }
    }
    return new Set(held);
  };

  it.each([
    ["Retry twice", "Retry 3 times"],
    ["Retry three times", "Set retries to 2"],
    ["Do not retry", "Retry more than zero times"],
    ["Set position to oneShift", "Set position to 1Shift"],
    ["Change the retry count to two", "Set retries to 3"],
    ["Never retry", "Retry twice"],
    ["Retry once", "Retry twice"],
    ["Retry once on timeout", "Retry 3 times on timeout"],
    ["Retry no more than twice", "Retry 3 times"],
    ["Retry at least 3 times", "Retry twice"],
    ["Set timeout to less than 15 seconds", "Set timeout to 15 seconds"],
    ["Set timeout below 15 seconds", "Change timeout to 15s"],
    ["Set refresh to over 30 seconds", "Set refresh to 30000ms"],
    ["Set timeout to < 1m", "Set timeout to >= 60s"],
    ["Set timeout to > 1h", "Set timeout to at most 60 minutes"],
    ["Set timeout to < 10s", "Set timeout to <= 10s"],
    ["Set it to 1", "Set it to 2"],
    ["Set this to 1", "Set this to 2"],
    ["Set ID to 123456789012345678", "Set ID to 123456789012345679"],
    ["Set timeout to 60s", "Set timeout to 60ms"],
    ["Set label to `1`", "Set label to `one`"],
  ])("holds incompatible requirements in either order, including during a run: %s / %s", (a, b) => {
    expect(outcome(a, b)).toEqual(new Set([true]));
  });

  it.each([
    ["Retry twice", "Retry 2 times"],
    ["Retry at most 3 times", "Retry twice"],
    ["Retry once on timeout", "Retry 3 times on disconnect"],
    ["Retry 2 times", "Poll three times"],
    ["Set retries to one", "Set retries to 1"],
    ["Set timeout to 1 minute", "Set timeout to 60s"],
    ["Set timeout to 0.5s", "Set timeout to 500ms"],
    ["Set timeout to 1.001s", "Set timeout to 1001 ms"],
    ["Set timeout to 60,000 ms", "Set timeout to 1m"],
    ["Set timeout to 60,000ms", "Set timeout to 1m"],
    ["Set retries to 2", "Retry twice"],
    ["Set timeout to 15s", "Set timeout to at least 15s"],
    ["Set timeout to at most 30s", "Set timeout to 19s"],
    ["Set refresh to 60 on desktop", "Set refresh to 30 on mobile"],
    ["Set timeout to < 1m", "Set timeout to 59 seconds"],
  ])("allows compatible requests without dropping either: %s / %s", (a, b) => {
    expect(outcome(a, b)).toEqual(new Set([false]));
    expect(shape([ask(1, a, target, ["settings.ts"]), ask(2, b, target, ["settings.ts"])])).toEqual({
      groups: [[1, 2]], held: [false], duplicates: [],
    });
  });
});

describe("one change asked for in different words", () => {
  const pairs = [["Set refresh to 90", "Change refresh to 60"], ["Remove the retry on this failure", "This failure must always retry"], ["Set delay to 5s", "Update delay to 5ms"], ["Set label to ABC", "Change label to abc"], ["Set offset to -5", "Change offset to 5"]] as const;

  it.each(pairs)("is held on one line and not on two: %s / %s", (first, second) => {
    for (const [x, y] of [[first, second], [second, first]] as const) {
      const held = (to: ChainAnchor): boolean[] => shape([ask(1, x, lines("a", "a.ts", 3, 4), ["a.ts"]), ask(2, y, to, ["a.ts"])]).held;
      expect(held(lines("a", "a.ts", 4, 4))).toEqual([true]);
      expect(held(lines("a", "a.ts", 30, 31))).toEqual([false]);
      expect(held(lines("a", "b.ts", 3, 4))).toEqual([false]);
    }
  });

  it("is held across items for a thing they both name, and not for one each points at", () => {
    const across = (first: string, second: string, files = ["a.ts"]): boolean => shape([ask(1, first, item("a"), ["a.ts"]), ask(2, second, item("b"), files)]).held.includes(true);
    expect(across("Set refresh to 90", "Change refresh to 60")).toBe(true);
    expect(across("Set refresh to 90", "Change refresh to 60", ["b.ts"])).toBe(false);
    expect(across("Remove the retry on this failure", "This failure must always retry")).toBe(false);
    expect(across("Set this to 90", "Change this to 60")).toBe(false);
  });

  it("lets two chains limit it to cases of their own", () => {
    expect(shape([ask(1, "Set refresh to 90 on desktop", item("a"), ["a.ts"]), ask(2, "Change refresh to 60 on mobile", item("a"), ["a.ts"])]).held).toEqual([false]);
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
