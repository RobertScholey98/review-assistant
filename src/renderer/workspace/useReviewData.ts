import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ReviewId, type ReviewView, type UserAction } from "../../core/types";
import type { Api } from "../api";
import { listen, outOfSight } from "../panes/windows";
import { failedTitle, type Notice } from "../notice";

/** How often the open review asks git for news, besides on window focus. */
const CHECK_MS = 15_000;

/** All review responses compete in the same order, including focus checks and inline replies. */
export function useReviewData(api: Api, reviewId: ReviewId, revision: number, showNotice: (notice: Notice) => void, clearNotice: () => void) {
  const [view, setView] = useState<ReviewView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [itemTurn, setItemTurn] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [viewTurn, setViewTurn] = useState(0);
  const loaded = useRef(false);
  // Reads, focus checks and actions can overlap. A late response must not roll back
  // the Status facts, the list of valid destinations or the next review's notices.
  const mounted = useRef(true);
  const issued = useRef(0);
  const applied = useRef(0);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const accept = useCallback((number: number, data: ReviewView) => {
    if (!mounted.current || number < applied.current || data.review.id !== reviewId) return;
    applied.current = number;
    loaded.current = true;
    setView(data);
    setLoadError(null);
  }, [reviewId]);

  // The review, read again whenever the server says it changed.
  useEffect(() => {
    let live = true;
    const number = ++issued.current;
    void api.view(reviewId).then((r) => {
      if (!live) return;
      if (r.ok) accept(number, r.data);
      else if (loaded.current) showNotice({ title: failedTitle("load"), detail: r.error.message });
      else setLoadError(r.error.message);
    });
    return () => {
      live = false;
    };
  }, [api, reviewId, revision, attempt, viewTurn, showNotice, accept]);

  const submit = useCallback(async (request: UserAction): Promise<ReviewView | null> => {
    const number = ++issued.current;
    const result = await api.act(reviewId, request);
    if (!mounted.current) return result.ok ? result.data : null;
    if (!result.ok) {
      if (result.error.code === "invalid_action" && (request.kind === "approve" || request.kind === "unapprove")) {
        setViewTurn(n => n + 1);
        setItemTurn(n => n + 1);
      }
      showNotice({ title: failedTitle(request), detail: result.error.message });
      return null;
    }
    clearNotice();
    accept(number, result.data);
    setItemTurn((n) => n + 1);
    return result.data;

  }, [api, reviewId, showNotice, clearNotice, accept]);

  // Inline replies display their own refusals. Refresh the item in either case.
  const tell = useCallback(
    async (action: UserAction): Promise<string | null> => {
      const number = ++issued.current;
      const result = await api.act(reviewId, action);
      if (result.ok) accept(number, result.data);
      setItemTurn((n) => n + 1);
      return result.ok ? null : result.error.message;
    },
    [api, reviewId, accept],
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
      const number = ++issued.current;
      void api.act(reviewId, { kind: "check" }).then((r) => r.ok && accept(number, r.data));
    };
    const timer = setInterval(() => check(true), CHECK_MS);
    const onFocus = () => check(false);
    const stop = listen("window", "focus", onFocus);
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [api, reviewId, accept]);

  return { view, loadError, itemTurn, refreshItem, refreshView, checkoutCheck, submit, tell, mounted,
    retryLoad: () => setAttempt(n => n + 1) };
}
