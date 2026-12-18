import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogDescription, DialogBody, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { Api } from "../api";
import type { ReviewView } from "../../core/types";
import { useAdvice } from "./advice";

export function BatchPlan({api,review,batch,close,send,busy}:{
  api:Api; review:ReviewView; batch:string; close:()=>void; send:(plan:string)=>Promise<void>; busy:boolean;
}) {
  const [edited, edit] = useState<string>();
  const plan = useAdvice(api,review,{kind:"plan",batch});
  const words = edited ?? plan.text ?? "";
  const stale = batch !== review.batchToken;
  return <Dialog open onOpenChange={open=>{if(!open && !busy) close();}}>
    <DialogContent size="form" data-batch-plan>
      <DialogHeader heading="Plan changes" />
      <DialogBody>
        <DialogDescription>Read-only until you send. Every writer in this batch will see the plan. Edit it to guide the work.</DialogDescription>
        {plan.busy && <p role="status" className="mt-3 text-sm text-fg-muted">Checking dependencies and the order of work…</p>}
        {plan.error && <p role="alert" className="text-warning">{plan.error}</p>}
        {!plan.busy && <Textarea aria-label="Plan for this batch" rows={8} className="my-3" maxLength={8000} value={words} onChange={e=>edit(e.target.value)} />}
        {stale && <p role="alert" className="text-warning">The batch or comparison changed. Close and plan again.</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        <Button variant="accent" disabled={!words.trim() || stale || busy || plan.busy} onClick={()=>void send(words.trim())}>Send with plan</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
