import { describe, expect, it } from "vitest";
import type { ReviewId } from "../../src/core/types";
import type { Notice } from "../../src/renderer/notice";
import { reviewOutcomes } from "../../src/renderer/workspace/outcomes";

const left = "r_example1" as ReviewId;
const other = "r_example2" as ReviewId;
const refusal: Notice = { review: left, title: "Couldn't approve the item", detail: "The item changed." };
const added: Notice = { review: left, title: "Added to pending", detail: "Choose Send when you’re ready.", tone: "info", ms: 5000 };

describe("what came of a step in a review the user has left", () => {
  it("keeps a failure under what succeeds after it, until the review is opened", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, refusal);
    outcomes.keep(left, added);
    outcomes.keep(left, { ...added, tone: "success" });
    expect(outcomes.seen()).toBe(false);
    expect(outcomes.take(left)).toEqual(refusal);
    expect(outcomes.seen()).toBe(true);
    expect(outcomes.take(left)).toBeUndefined();
  });

  it("says both of two failures, since each is a step to take again", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, refusal);
    outcomes.keep(left, { review: left, title: "Couldn't send the round", detail: "The pending requests changed.", tone: "warning" });
    const both = outcomes.take(left)!;
    expect(both.title).toBe(refusal.title);
    for (const words of ["The item changed.", "Couldn't send the round", "The pending requests changed."]) expect(both.detail).toContain(words);
  });

  it("lets a failure take the place of a success, and the latest success the place of an earlier one", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, added);
    expect(outcomes.seen()).toBe(true);
    outcomes.keep(left, { ...added, title: "Checking the code" });
    outcomes.keep(other, added);
    outcomes.keep(other, { ...refusal, review: other });
    expect(outcomes.seen()).toBe(false);
    expect(outcomes.take(left)?.title).toBe("Checking the code");
    expect(outcomes.take(other)?.title).toBe(refusal.title);
  });

  it("drops the failure with a review that is deleted, and keeps no notice whose button belongs to the page that went", () => {
    const outcomes = reviewOutcomes();
    outcomes.keep(left, refusal);
    outcomes.forget(left);
    expect(outcomes.seen()).toBe(true);
    outcomes.keep(left, { ...refusal, action: { label: "Try again", run: () => {} } });
    expect(outcomes.take(left)).toBeUndefined();
  });
});
