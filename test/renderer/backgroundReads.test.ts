import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import { BackgroundReads } from "../../src/renderer/navigation/backgroundReads";

const locks = "r_example1" as ReviewId;
const queue = "r_example2" as ReviewId;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Reads the test answers by hand, oldest first. `taken` holds the reviews whose answer was taken in. */
function reading() {
  const waiting: { answer: () => void; fail: () => void }[] = [];
  const asked: ReviewId[] = [];
  const taken: ReviewId[] = [];
  const failed = vi.fn();
  const busy = vi.fn();
  const reads = new BackgroundReads((id) => {
    asked.push(id);
    return new Promise((done, fail) => waiting.push({ answer: () => done(() => void taken.push(id)), fail: () => fail(new Error("offline")) }));
  }, failed, busy);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    reads, asked, taken, failed, busy,
    answer: () => (waiting.shift()!.answer(), settle()),
    fail: () => (waiting.shift()!.fail(), settle()),
    gathered: () => vi.advanceTimersByTimeAsync(500),
  };
}

it("reads each review that changed once for a burst of events, one at a time", async () => {
  const { reads, asked, taken, busy, answer, gathered } = reading();
  reads.start();
  for (const id of [locks, queue, locks, queue]) reads.changed(id);
  await vi.advanceTimersByTimeAsync(499);
  expect(asked).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(asked).toEqual([locks]);
  await answer();
  expect(asked).toEqual([locks, queue]);
  await answer();
  await gathered();
  expect(taken).toEqual([locks, queue]);
  expect(busy.mock.calls).toEqual([[true], [false]]);
});

it("leaves the open review to its page, and reads it once it has been left", async () => {
  const { reads, asked, taken, answer, gathered } = reading();
  reads.start();
  reads.opened(locks);
  reads.changed(locks);
  await gathered();
  expect(asked).toEqual([]);
  reads.opened(null);
  await gathered();
  await answer();
  expect(taken).toEqual([locks]);
  // It was read, so another visit asks for nothing.
  reads.opened(locks);
  reads.opened(null);
  await gathered();
  expect(asked).toEqual([locks]);
});

it("still reads a review that was opened before its turn came, and left before its page could read it", async () => {
  const { reads, asked, taken, answer, gathered } = reading();
  reads.start();
  // As after a reset: every review is due.
  reads.changed(queue);
  reads.changed(locks);
  await gathered();
  reads.opened(locks);
  await answer();
  expect(asked).toEqual([queue]);
  await gathered();
  reads.opened(null);
  await gathered();
  expect(asked).toEqual([queue, locks]);
  await answer();
  expect(taken).toEqual([queue, locks]);
});

it("takes in no answer of a review that was opened or changed while it was read, and reads it again", async () => {
  const { reads, asked, taken, failed, answer, fail, gathered } = reading();
  reads.start();
  reads.changed(locks);
  await gathered();
  reads.opened(locks);
  // Its page says so itself when it can't be read.
  await fail();
  expect([asked, taken, failed.mock.calls]).toEqual([[locks], [], []]);
  reads.opened(queue);
  await gathered();
  reads.changed(locks);
  await answer();
  expect([asked, taken]).toEqual([[locks, locks, locks], []]);
  await answer();
  expect(taken).toEqual([locks]);
});

it("forgets a review that is gone, says when a read failed, and goes on with the next", async () => {
  const { reads, asked, taken, failed, answer, fail, gathered } = reading();
  reads.start();
  reads.opened(queue);
  reads.changed(queue);
  reads.keep(new Set([locks]));
  reads.opened(null);
  await gathered();
  expect(asked).toEqual([]);
  reads.keep(new Set([locks, queue]));
  void reads.now([locks, queue]);
  await fail();
  expect(failed).toHaveBeenCalledTimes(1);
  await answer();
  expect([asked, taken]).toEqual([[locks, queue], [queue]]);
});

it("neither takes in, reads again nor complains of a review that went while it was read", async () => {
  const { reads, asked, taken, failed, answer, fail, gathered } = reading();
  reads.start();
  reads.keep(new Set([locks, queue]));
  reads.changed(locks);
  await gathered();
  // Opened and archived before its answer came.
  reads.opened(locks);
  reads.keep(new Set([queue]));
  await answer();
  reads.opened(null);
  await gathered();
  expect([asked, taken]).toEqual([[locks], []]);
  // Deleted, which makes the read fail.
  reads.changed(queue);
  await gathered();
  reads.keep(new Set());
  await fail();
  expect([asked, taken, failed.mock.calls]).toEqual([[locks, queue], [], []]);
});

it("reads nothing and takes nothing in once it is stopped", async () => {
  const { reads, asked, taken, answer, gathered } = reading();
  const stop = reads.start();
  void reads.now([locks, queue]);
  stop();
  await answer();
  reads.changed(queue);
  await gathered();
  expect([asked, taken]).toEqual([[locks], []]);
  expect(vi.getTimerCount()).toBe(0);
});
