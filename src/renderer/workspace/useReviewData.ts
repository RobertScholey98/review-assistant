import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { type ReviewId, type ReviewView, type UserAction } from "../../core/types";
import { outdates, ReviewResponses, type Submitted } from "./responses";
import type { Api } from "../api";
import { made } from "../closing";
import { listen, outOfSight } from "../panes/windows";
import { answerNotice, failedTitle, type Notice } from "../notice";

/** How often the open review asks git for news, besides on window focus. */
const CHECK_MS = 15_000;

/** All review responses compete in the same order, including focus checks and inline replies. */
export function useReviewData(api: Api, reviewId: ReviewId, revision: number, presentNotice: (notice: Notice) => void, clearNotice: () => void) {
  const [view, setView] = useState<ReviewView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [itemTurn, setItemTurn] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [viewTurn, setViewTurn] = useState(0);
  const [responses] = useState(() => new ReviewResponses(reviewId));
  useLayoutEffect(() => {
    responses.active = true;
    return () => { responses.active = false; };
  }, [responses]);

  // Show, Reply and Undo close over this review's navigation and actions.
  const showNotice = useCallback((notice: Notice) => {
    // Only review-scoped outcomes with no page callback may cross a remount.
    if (!responses.active && (notice.review !== reviewId || notice.action)) return;
    responses.presented();
    presentNotice(notice.action ? { ...notice, review: reviewId } : notice);
  }, [presentNotice, reviewId, responses]);

  const apply = useCallback((data: ReviewView) => {
    setView(data);
    setLoadError(null);
  }, []);

  const accept = useCallback((number: number, data: ReviewView) => {
    if (responses.accept(number, data)) apply(data);
  }, [responses, apply]);

  // The review, read again whenever the server says it changed.
  useEffect(() => {
    let live = true;
    const number = responses.issue();
    void api.view(reviewId).then((r) => {
      if (!live || !responses.current(number)) return;
      if (r.ok) accept(number, r.data);
      else if (!responses.loaded) setLoadError(r.error.message);
      else showNotice({ title: failedTitle("load"), detail: r.error.message });
    });
    return () => {
      live = false;
    };
  }, [api, reviewId, revision, attempt, viewTurn, showNotice, accept, responses]);

  // An `applied` answer is a change that was made with no view to show it. The notice says so, and the review and the
  // item are read again, as after a stale refusal.
  const submit = useCallback(async (request: UserAction): Promise<Submitted> => {
    const number = responses.issue();
    const result = await api.act(reviewId, request);
    const receipt = responses.complete(number, result, {
      apply,
      clearNotice,
      refuse: error => {
        if (responses.active && outdates(error, request)) {
          setViewTurn(n => n + 1);
          setItemTurn(n => n + 1);
        }
        presentNotice(answerNotice(request, error, reviewId));
      },
    });
    if (responses.active && receipt) setItemTurn(n => n + 1);
    return { made: made(result), view: receipt };
  }, [api, reviewId, presentNotice, clearNotice, apply, responses]);

  // Inline replies display their own refusals. Refresh the item in either case.
  const tell = useCallback(
    async (action: UserAction): Promise<string | null> => {
      const number = responses.issue();
      const result = await api.act(reviewId, action);
      if (result.ok) accept(number, result.data);
      // The change was made, so the reply has no refusal to display. The notice says the review could not be read, and
      // it is read again.
      else if (result.error.code === "applied") {
        if (responses.active) setViewTurn((n) => n + 1);
        showNotice(answerNotice(action, result.error, reviewId));
      }
      if (responses.active) setItemTurn((n) => n + 1);
      return result.ok || result.error.code === "applied" ? null : result.error.message;
    },
    [api, reviewId, accept, responses, showNotice],
  );
  const refreshItem = useCallback(() => setItemTurn((n) => n + 1), []);
  const refreshView = useCallback(() => setViewTurn((n) => n + 1), []);

  // Uncommitted edits can invalidate a test run even when the review is unchanged.
  // Verify handles window focus itself and shares the workspace's periodic check.
  const [checkoutCheck, setCheckoutCheck] = useState(0);
  useEffect(() => {
    const check = (periodic: boolean) => {
      if (outOfSight()) return;
      if (periodic) setCheckoutCheck(n => n + 1);
      const number = responses.issue();
      void api.act(reviewId, { kind: "check" }).then((r) => r.ok && accept(number, r.data));
    };
    const timer = setInterval(() => check(true), CHECK_MS);
    const onFocus = () => check(false);
    const stop = listen("window", "focus", onFocus);
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [api, reviewId, accept, responses]);

  return { view, loadError, itemTurn, refreshItem, refreshView, checkoutCheck, submit, tell, responses, showNotice,
    retryLoad: () => setAttempt(n => n + 1) };
}
