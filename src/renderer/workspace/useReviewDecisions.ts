import { useCallback, useLayoutEffect, useRef } from "react";
import { type ItemId, type ItemView, type ReviewView, type UserAction } from "../../core/types";
import { useDecisionCheck } from "../DecisionCheck";
import { approvalLabel } from "../document/coverage";
import type { Act } from "../api";
import type { Submitted } from "./responses";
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

/** An action that was never sent. */
const UNSENT: Submitted = { made: false, view: null };

/** Confirmation belongs to the committed document, even if a new listing arrives while it is open. */
export function useReviewDecisions(
  data: ReturnType<typeof useReviewData>, shown: ItemView | null, visible: boolean,
) {
  const { view, showNotice, responses, submit, refreshView, refreshItem } = data;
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
  const deliver = useCallback(
    async (action: UserAction, source: "document" | "annotation"): Promise<Submitted> => {
      let request = action;
      // Quick undo is bound to its receipt, even after advancing.
      if (action.kind === "approve" || (action.kind === "unapprove" && !action.restore)) {
        if (source === "document" && shown !== displayed.current?.item) return UNSENT;
        const expected = action.expected ?? (source === "document" ? shown?.decisionToken : undefined);
        if (!canDecide(displayed.current, source, action.item, expected)) {
          showNotice({ title: "Review the item again", detail: "Couldn’t verify the current scope. No approval changed.", tone: "info" });
          refreshView();
          refreshItem();
          return UNSENT;
        }
        request = { ...action, expected };
      }
      if (request.kind === "approve") {
        const confirmed = await checkItem(request.item);
        if (confirmed === null || !responses.active) return UNSENT;
        if (confirmed) {
          // A question may have stayed open through another refresh.
          // Keep the original consent and recheck its scope before writing.
          if (!canDecide(displayed.current, source, request.item, request.expected)) {
            showNotice({ title: "Review the item again", detail: "The item or comparison changed. Nothing was approved.", tone: "info" });
            return UNSENT;
          }
          request = { ...request, confirmed };
        }
      }
      return submit(request);
    },
    [showNotice, shown, responses, submit, refreshView, refreshItem, checkItem],
  );
  // The review as the answer shows it. A change the server made and could not read back has none, so what follows from
  // the answer's view, such as the next item and the offer to undo, is left out.
  const send = useCallback(
    async (action: UserAction, source: "document" | "annotation" = "document"): Promise<ReviewView | null> => (await deliver(action, source)).view,
    [deliver],
  );
  const act: Act = useCallback(async (action) => (await deliver(action, "document")).made, [deliver]);
  return { decisionReady, displayed, decision, send, act };
}
