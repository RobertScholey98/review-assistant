import { useCallback, useLayoutEffect, useRef } from "react";
import { type ItemId, type ItemView, type ReviewView, type UserAction } from "../../core/types";
import { useDecisionCheck } from "../DecisionCheck";
import { approvalLabel } from "../document/coverage";
import { type Notice } from "../notice";
import type { Act } from "../api";
import type { useReviewData } from "./useReviewData";

type Display = { item: ItemView | null; view: ReviewView | null; ready: boolean };

/** An annotation can refer to a different item from the reading pane.
 * Neither surface may borrow a newer token from the listing. */
function canDecide(display: Display | null, source: "document" | "annotation", id: ItemId, expected?: string) {
  if (!expected || !display?.view || display.view.review.settledAt !== null) return false;
  return source === "document"
    ? display.ready && display.item?.id === id && display.item.decisionToken === expected
    : approvalLabel(display.view, { id, decisionToken: expected }).kind !== "unknown";
}

/** Confirmation belongs to the committed document, even if a new listing arrives while it is open. */
export function useReviewDecisions(
  data: ReturnType<typeof useReviewData>, shown: ItemView | null, visible: boolean,
  showNotice: (notice: Notice) => void,
) {
  const { view, mounted, submit, refreshView, refreshItem } = data;
  // The key listener can outlive a render. Check against the committed
  // document, including when only the guide changed under the same words.
  const decisionReady = !!view && !!shown && visible &&
    approvalLabel(view, shown).kind !== "unknown";
  const displayed = useRef<Display | null>(null);
  useLayoutEffect(() => {
    displayed.current = { item: shown, view, ready: decisionReady };
    return () => { displayed.current = null; };
  }, [shown, view, decisionReady]);
  const decision = useDecisionCheck(view);
  const { checkItem } = decision;
  const send = useCallback(
    async (action: UserAction, source: "document" | "annotation" = "document"): Promise<ReviewView | null> => {
      let request = action;
      // Quick undo is bound to its receipt, even after advancing.
      if (action.kind === "approve" || (action.kind === "unapprove" && !action.restore)) {
        if (source === "document" && shown !== displayed.current?.item) return null;
        const expected = action.expected ?? (source === "document" ? shown?.decisionToken : undefined);
        if (!canDecide(displayed.current, source, action.item, expected)) {
          showNotice({ title: "Review the item again", detail: "Couldn’t verify the current scope. No approval changed.", tone: "info" });
          refreshView();
          refreshItem();
          return null;
        }
        request = { ...action, expected };
      }
      if (request.kind === "approve") {
        const confirmed = await checkItem(request.item);
        if (confirmed === null || !mounted.current) return null;
        if (confirmed) {
          // A question may have stayed open through another refresh.
          // Keep the original consent and recheck its scope before writing.
          if (!canDecide(displayed.current, source, request.item, request.expected)) {
            showNotice({ title: "Review the item again", detail: "The item or comparison changed. Nothing was approved.", tone: "info" });
            return null;
          }
          request = { ...request, confirmed };
        }
      }
      return submit(request);
    },
    [showNotice, shown, mounted, submit, refreshView, refreshItem, checkItem],
  );
  const act: Act = useCallback(async (action) => (await send(action)) !== null, [send]);
  return { decisionReady, displayed, decision, send, act };
}
