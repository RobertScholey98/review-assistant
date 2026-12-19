import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { type ReviewId, type ReviewView, type UserAction } from "../../core/types";
import { ReviewResponses } from "./responses";
import type { Api } from "../api";
import { listen, outOfSight } from "../panes/windows";
import { failedTitle, type Notice } from "../notice";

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
    if (responses.active) presentNotice(notice.action ? { ...notice, review: reviewId } : notice);
  }, [presentNotice, reviewId, responses]);

  const accept = useCallback((number: number, data: ReviewView) => {
    if (!responses.accept(number, data)) return false;
    setView(data);
    setLoadError(null);
    return true;
  }, [responses]);

  // The review, read again whenever the server says it changed.
  useEffect(() => {
    let live = true;
    const number = responses.issue();
    void api.view(reviewId).then((r) => {
      if (!live || !responses.current(number)) return;
      if (r.ok) accept(number, r.data);
      else if (!responses.loaded) setLoadError(r.error.message);
      else if (responses.notice(number)) showNotice({ title: failedTitle("load"), detail: r.error.message });
    });
    return () => {
      live = false;
    };
  }, [api, reviewId, revision, attempt, viewTurn, showNotice, accept, responses]);

  const submit = useCallback(async (request: UserAction): Promise<ReviewView | null> => {
    const number = responses.issue();
    const result = await api.act(reviewId, request);
    if (!responses.active) return result.ok ? result.data : null;
    if (!result.ok) {
      if (result.error.code === "invalid_action" && (request.kind === "approve" || request.kind === "unapprove")) {
        setViewTurn(n => n + 1);
        setItemTurn(n => n + 1);
      }
      if (responses.notice(number)) showNotice({ title: failedTitle(request), detail: result.error.message });
      return null;
    }
    const accepted = accept(number, result.data);
    const latest = responses.notice(number);
    if (accepted && latest) clearNotice();
    setItemTurn((n) => n + 1);
    // A newer action owns navigation and Undo. Other callers still need the
    // successful receipt so that they do not retry a write that landed.
    if (!latest && ((request.kind === "approve" && request.advance) || (request.kind === "unapprove" && request.restore))) return null;
    return result.data;
  }, [api, reviewId, showNotice, clearNotice, accept, responses]);

  // Inline replies display their own refusals. Refresh the item in either case.
  const tell = useCallback(
    async (action: UserAction): Promise<string | null> => {
      const number = responses.issue();
      const result = await api.act(reviewId, action);
      if (result.ok) accept(number, result.data);
      if (responses.active) setItemTurn((n) => n + 1);
      return result.ok ? null : result.error.message;
    },
    [api, reviewId, accept, responses],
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
