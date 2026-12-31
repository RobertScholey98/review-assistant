import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OpenReviewEvents } from "../../src/renderer/workspace/openReviewEvents";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("reads once for a burst of events: the marks alone when all of them were about the marks, and the review otherwise", () => {
  const read = vi.fn();
  const events = new OpenReviewEvents(read);
  for (let n = 0; n < 5; n++) events.heard("marks");
  vi.advanceTimersByTime(79);
  expect(read).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(read.mock.calls).toEqual([["marks"]]);

  events.heard("marks");
  events.heard(null);
  events.heard("marks");
  vi.advanceTimersByTime(80);
  expect(read.mock.calls).toEqual([["marks"], ["review"]]);
  // The burst is over, and the next one is about the marks again.
  events.heard("marks");
  vi.advanceTimersByTime(80);
  expect(read.mock.calls).toEqual([["marks"], ["review"], ["marks"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("reads nothing once it is stopped", () => {
  const read = vi.fn();
  const events = new OpenReviewEvents(read);
  events.heard(null);
  events.stop();
  vi.advanceTimersByTime(1000);
  expect(read).not.toHaveBeenCalled();
});
