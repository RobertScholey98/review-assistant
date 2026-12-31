/**
 * The arithmetic of frame counting, shared by the JavaScript thread's counter and the UI thread's. The "worklet"
 * directive lets Reanimated run these functions on the UI thread. Anywhere else it is a string that does nothing, so
 * Node can run this module too.
 */

export type FrameSummary = {
  /** Frames that ran. */
  readonly frames: number;
  /** Frames the display showed without this thread having run: for each late gap, the whole intervals it spans, less one. */
  readonly dropped: number;
  /** Gaps over 1.5 times the display's frame interval. */
  readonly lateGaps: number;
  readonly longestMs: number;
  /** Frames a second over the whole scroll. */
  readonly fps: number;
  /** This thread's own median gap. */
  readonly medianMs: number;
  /** The frame interval the counts above were judged against. */
  readonly intervalMs: number;
  readonly totalMs: number;
};

/** The middle gap. With fewer than half the frames late, this is the display's frame interval: 16.7 ms at 60 Hz, 8.3 ms at 120 Hz. */
export function medianGap(gaps: readonly number[]): number {
  "worklet";
  if (gaps.length === 0) return 0;
  const sorted = gaps.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
}

/**
 * Count frames from the gaps between them, in milliseconds. `intervalMs` is the display's frame interval when the
 * caller knows it. The JavaScript thread passes the UI thread's median, because when JavaScript is busy for most of a
 * scroll its own median is a multiple of the true interval.
 */
export function summariseGaps(gaps: readonly number[], intervalMs?: number): FrameSummary {
  "worklet";
  const median = medianGap(gaps);
  const interval = intervalMs !== undefined && intervalMs > 0 ? intervalMs : median;
  let total = 0;
  let longest = 0;
  let late = 0;
  let dropped = 0;
  for (let i = 0; i < gaps.length; i++) {
    const gap = gaps[i] ?? 0;
    total += gap;
    if (gap > longest) longest = gap;
    if (interval > 0 && gap > interval * 1.5) {
      late += 1;
      dropped += Math.round(gap / interval) - 1;
    }
  }
  const round = (value: number): number => Math.round(value * 100) / 100;
  return {
    frames: gaps.length,
    dropped,
    lateGaps: late,
    longestMs: round(longest),
    fps: total > 0 ? round((gaps.length * 1000) / total) : 0,
    medianMs: round(median),
    intervalMs: round(interval),
    totalMs: round(total),
  };
}

/**
 * Frames from the times at which a thread answered a message sent to it once a display frame. After the thread has
 * been busy, the messages that queued up are all answered at once. Answers closer together than half a frame are
 * therefore one frame, and the time the thread was busy shows as one long gap.
 */
export function summariseAnswers(times: readonly number[], intervalMs: number): FrameSummary {
  const least = intervalMs > 0 ? intervalMs / 2 : 4;
  const gaps: number[] = [];
  let last = times[0] ?? 0;
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] ?? last) - last;
    if (gap >= least) {
      gaps.push(gap);
      last += gap;
    }
  }
  return summariseGaps(gaps, intervalMs);
}
