import type { ReviewId } from "../../core/types";
import type { Notice } from "../notice";

const failed = (notice: Notice) => notice.tone !== "success" && notice.tone !== "info";

/**
 * What came of a step in a review the user had left by then, kept until they open it again. There is one for each
 * review, without the button of a page that has gone.
 */
export function reviewOutcomes() {
  const waiting = new Map<ReviewId, Notice>();
  return {
    /** A failure nobody has seen is what the user has to act on, so nothing that comes after it takes its place. */
    keep(review: ReviewId, notice: Notice): void {
      if (notice.action) return;
      const before = waiting.get(review);
      if (before === undefined || !failed(before)) waiting.set(review, notice);
      else if (failed(notice)) waiting.set(review, { ...before, detail: `${before.detail}\n${notice.title}. ${notice.detail}` });
    },
    /** What waits for a review that is being opened. It is on screen from now on. */
    take(review: ReviewId): Notice | undefined {
      const notice = waiting.get(review);
      waiting.delete(review);
      return notice;
    },
    forget(review: ReviewId): void {
      waiting.delete(review);
    },
    /** Whether no failure waits that the user hasn't seen. */
    seen: (): boolean => ![...waiting.values()].some(failed),
  };
}
