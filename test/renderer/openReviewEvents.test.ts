import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import { OpenReviewEvents } from "../../src/renderer/workspace/openReviewEvents";

const locks = "r_example1" as ReviewId;
const queue = "r_example2" as ReviewId;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("reads once for a burst of events: the marks alone when all of them were about the marks, and the review otherwise", () => {
  const read = vi.fn();
  const events = new OpenReviewEvents(read);
  for (let n = 0; n < 5; n++) events.heard(locks, "marks");
  vi.advanceTimersByTime(79);
  expect(read).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(read.mock.calls).toEqual([["marks"]]);

  events.heard(locks, "marks");
  events.heard(locks, null);
  events.heard(locks, "marks");
  vi.advanceTimersByTime(80);
  expect(read.mock.calls).toEqual([["marks"], ["review"]]);
  // The burst is over, and the next one is about the marks again.
  events.heard(locks, "marks");
  vi.advanceTimersByTime(80);
  expect(read.mock.calls).toEqual([["marks"], ["review"], ["marks"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("gives a review that changed while it was open once, when it is left", () => {
  const events = new OpenReviewEvents(vi.fn());
  events.heard(locks, null);
  // Its change has been read by then, or it has not: the page can't tell once it is gone.
  vi.advanceTimersByTime(80);
  expect(events.left(locks)).toEqual([]);
  expect(events.left(queue)).toEqual([locks]);
  expect(events.left(queue)).toEqual([]);

  // Nobody but the open review shows the marks.
  events.heard(queue, "marks");
  expect(events.left(null)).toEqual([]);
  // An event that comes for the next review before the page hears that the last was left stays with the next.
  events.heard(locks, null);
  events.heard(queue, null);
  expect(events.left(queue)).toEqual([locks]);
  expect(events.left(null)).toEqual([queue]);
});

it("gives no review that was deleted, and reads nothing once it is stopped", () => {
  const read = vi.fn();
  const events = new OpenReviewEvents(read);
  events.heard(locks, null);
  events.forget(locks);
  expect(events.left(null)).toEqual([]);
  events.stop();
  vi.advanceTimersByTime(1000);
  expect(read).not.toHaveBeenCalled();
});
