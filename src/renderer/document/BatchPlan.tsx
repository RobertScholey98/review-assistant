import { useRef, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogDescription, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { Api } from "../api";
import type { ReviewView } from "../../core/types";
import { cn } from "cn";
import { Prose } from "../page";
import { composerField, composerSurface } from "../feedback/Composer";
import { BatchSharing } from "../feedback/SharedQuestions";
import { roundGroups } from "../chainPage";
import { commentLabel } from "../progress/work";
import { pendingEntries } from "../progress/model";
import { progressLabel, providerName } from "../progress/labels";
import { useAdvice } from "./advice";
import { useUnsaved } from "../closing";

export function BatchPlan({ api, review, batch, close, send, busy, problem, returnTo }: {
  api: Api; review: ReviewView; batch: string; close: () => void; send: (plan: string) => Promise<void>; busy: boolean;
  /** Why a send was refused. The dialog stays open over one, so it has to say so itself. */
  problem?: string;
  returnTo?: ComponentProps<typeof DialogContent>["finalFocus"];
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [edited, edit] = useState<string>();
  // Keep the original scope next to the draft even if the current batch changes.
  const [requests] = useState(() => pendingEntries(review));
  const plan = useAdvice(api, review, { kind: "plan", batch });
  useUnsaved(edited !== undefined && edited !== (plan.text ?? ""));
  const words = edited ?? plan.text ?? "";
  // The batch changes under this dialog's own send once that is accepted, which is no reason to plan again or to say
  // that a send is underway.
  const [own, setOwn] = useState(false);
  // A send can wait a long time for its answer. The dialog can be put aside then, and it comes back with the words if
  // the send is refused.
  const [aside, setAside] = useState(false);
  const dismiss = () => { if (own) setAside(true); else close(); };
  const stale = batch !== review.batchToken;
  const planner = review.orchestrator ?? review.agent;
  const provider = planner ? providerName(planner.provider) : "Review";
  return <Dialog open={!aside} onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent size="form" data-batch-plan initialFocus={field} finalFocus={returnTo}>
      <DialogHeader heading="Plan changes" />
      <DialogBody>
        <DialogDescription className="text-fg-muted">{provider} drafts a read-only plan from pending requests and committed code. Send with plan uses your guidance to group the requests and shares it with every writer in this batch.</DialogDescription>
        <section className="grid min-w-0 gap-2" data-plan-scope>
          <h3 className="font-semibold">{requests.length} pending {requests.length === 1 ? "request" : "requests"}</h3>
          <div className="grid max-h-inspector min-w-0 gap-2 overflow-auto wrap-anywhere">
            {roundGroups(requests).map(group => <div key={group.key} className="grid min-w-0 gap-1">
              <h4 className="text-xs font-medium text-fg-muted">{progressLabel(group.title)}</h4>
              <ul className="grid min-w-0 gap-2">
                {group.chains.map((row, i) => <li key={i} className="grid min-w-0 gap-0.5">
                  <span className="text-xs text-fg-muted">{row.seq === null ? "Comment " + row.chain : commentLabel({ chain: row.chain, seq: row.seq })}</span>
                  <p className="whitespace-pre-wrap"><Prose text={row.words} /></p>
                </li>)}
              </ul>
            </div>)}
          </div>
        </section>
        <label className={composerSurface}>
          <span className="px-1 text-xs font-medium text-fg-muted">Plan for this batch</span>
          <Textarea ref={field} aria-label="Plan for this batch" rows={3} className={cn(composerField, "min-h-shot max-h-path")}
            maxLength={8000} readOnly={plan.busy || busy} aria-busy={plan.busy} value={words} onChange={e => edit(e.target.value)}
            placeholder={plan.busy ? "Checking dependencies and the order of work…" : "Describe the order of work…"} />
        </label>
        {plan.busy && <p role="status" className="sr-only">Checking dependencies and the order of work…</p>}
        {plan.error && <p role="alert" className="text-warning wrap-anywhere">{plan.error}</p>}
        {problem && !own && <p role="alert" className="text-warning wrap-anywhere" data-plan-problem>{progressLabel(problem)}</p>}
        {stale && !own
          ? <p role="alert" className="text-warning">The batch or comparison changed. Close and plan again.</p>
          : <BatchSharing review={review} requests={requests} />}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={dismiss}>{own ? "Close" : "Cancel"}</Button>
        <Button variant="accent" disabled={!words.trim() || stale || busy || plan.busy} onClick={() => {
          setOwn(true);
          void send(words.trim()).finally(() => { setOwn(false); setAside(false); });
        }}>Send with plan</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
