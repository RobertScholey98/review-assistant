import { useCallback, useLayoutEffect, useRef } from "react";
import type { ReviewId } from "../../core/types";
import type { Notice } from "../notice";

const failed = (notice: Notice) => notice.tone !== "success" && notice.tone !== "info";

/**
 * What came of a step in a review the user had left by then, kept until they open it again. There is one for each
 * review, without the button of a page that has gone.
 */
export function reviewOutcomes() {
  const waiting = new Map<ReviewId, Notice>();
  /** The reviews that were deleted. A step can still be refused after that, and nobody could open the review to see it. */
  const deleted = new Set<ReviewId>();
  return {
    /** A failure nobody has seen is what the user has to act on, so nothing that comes after it takes its place. */
    keep(review: ReviewId, notice: Notice): void {
      if (notice.action || deleted.has(review)) return;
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
      deleted.add(review);
    },
    /** Whether no failure waits that the user hasn't seen. */
    seen: (): boolean => ![...waiting.values()].some(failed),
  };
}

/**
 * Says why a step was refused in the part of the page that asked for it, with `show`. Once that part has gone it is a
 * notice for the review instead, which is held for a review the user has left. `tone` is given for what is no refusal:
 * a change the server made and could not answer with is said the same way, as news.
 */
export function useRefusal(review: ReviewId, showNotice?: (notice: Notice) => void) {
  const gone = useRef(false);
  useLayoutEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);
  return useCallback((title: string, detail: string, show?: () => void, tone?: Notice["tone"]) => {
    if (gone.current && showNotice) showNotice({ review, title, detail, ...(tone && { tone }) });
    else show?.();
  }, [review, showNotice]);
}
