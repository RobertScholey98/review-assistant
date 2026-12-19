import { describe, expect, it } from "vitest";
import type { ReviewId, ReviewView } from "../../src/core/types";
import { ReviewResponses } from "../../src/renderer/workspace/responses";

const first = "first" as ReviewId;
const second = "second" as ReviewId;
const view = (id: ReviewId) => ({ review: { id } } as ReviewView);

describe("workspace response order", () => {
  it("ignores a late load or check once a newer response has landed", () => {
    const order = new ReviewResponses(first);
    const load = order.issue();
    const check = order.issue();
    const action = order.issue();
    expect(order.loaded).toBe(false);
    expect(order.accept(action, view(first))).toBe(true);
    expect(order.loaded).toBe(true);
    expect(order.current(load)).toBe(false);
    expect(order.accept(check, view(first))).toBe(false);
  });

  it("can apply an earlier write without clearing a newer refusal", () => {
    const order = new ReviewResponses(first);
    const write = order.issue();
    const refusal = order.issue();
    expect(order.notice(refusal)).toBe(true);
    expect(order.accept(write, view(first))).toBe(true);
    expect(order.notice(write)).toBe(false);
    expect(order.notice(order.issue())).toBe(true);
  });

  it("does not lose a refusal behind a successful background check", () => {
    const order = new ReviewResponses(first);
    const write = order.issue();
    expect(order.accept(order.issue(), view(first))).toBe(true);
    expect(order.notice(write)).toBe(true);
  });

  it("retires pending views and notices on a review switch", () => {
    const previous = new ReviewResponses(first);
    const pending = previous.issue();
    previous.active = false;
    const next = new ReviewResponses(second);
    expect(previous.accept(pending, view(first))).toBe(false);
    expect(previous.notice(pending)).toBe(false);
    expect(previous.current(pending)).toBe(false);
    expect(next.accept(next.issue(), view(first))).toBe(false);
    expect(next.loaded).toBe(false);
    expect(next.accept(next.issue(), view(second))).toBe(true);
  });
});
