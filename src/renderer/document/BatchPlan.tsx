import { useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogDescription, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { Api } from "../api";
import type { ReviewView } from "../../core/types";
import { roundGroups } from "../chainPage";
import { pendingEntries } from "../progress/model";
import { progressLabel, providerName } from "../progress/labels";
import { useAdvice } from "./advice";

export function BatchPlan({ api, review, batch, close, send, busy, returnTo }: {
  api: Api; review: ReviewView; batch: string; close: () => void; send: (plan: string) => Promise<void>; busy: boolean;
  returnTo?: RefObject<HTMLButtonElement | null>;
}) {
  const [edited, edit] = useState<string>();
  // Keep the original scope next to the draft even if the current batch changes.
  const [requests] = useState(() => pendingEntries(review));
  const plan = useAdvice(api, review, { kind: "plan", batch });
  const words = edited ?? plan.text ?? "";
  const stale = batch !== review.batchToken;
  const provider = review.agent ? providerName(review.agent.provider) : "Review";
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent size="form" data-batch-plan finalFocus={returnTo}>
      <DialogHeader heading="Plan changes" />
      <DialogBody>
        <DialogDescription className="text-fg-muted">{provider} plans in read-only mode. Send with plan starts work and gives every writer in this batch your edited plan.</DialogDescription>
        <section className="grid min-w-0 gap-2 rounded-lg bg-muted px-3 py-2" data-plan-scope>
          <h3 className="font-semibold">{requests.length} pending {requests.length === 1 ? "request" : "requests"}</h3>
          <div className="grid max-h-path min-w-0 gap-2 overflow-auto wrap-anywhere">
            {roundGroups(requests).map(group => <div key={group.key} className="grid min-w-0 gap-1">
              <h4 className="text-xs font-medium text-fg-muted">{progressLabel(review, group.title)}</h4>
              <ul className="grid list-disc gap-1 pl-4">
                {group.chains.map((row, i) => <li key={i} className="whitespace-pre-wrap">{row.words}</li>)}
              </ul>
            </div>)}
          </div>
        </section>
        {plan.busy && <p role="status" className="text-fg-muted">Checking dependencies and the order of work…</p>}
        {plan.error && <p role="alert" className="text-warning wrap-anywhere">{plan.error}</p>}
        {!plan.busy && <label className="grid min-w-0 gap-1.5">
          <span className="font-medium">Plan for this batch</span>
          <Textarea aria-label="Plan for this batch" rows={5} maxLength={8000} value={words} onChange={e => edit(e.target.value)} />
        </label>}
        {stale && <p role="alert" className="text-warning">The batch or comparison changed. Close and plan again.</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        <Button variant="accent" disabled={!words.trim() || stale || busy || plan.busy} onClick={() => void send(words.trim())}>Send with plan</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
