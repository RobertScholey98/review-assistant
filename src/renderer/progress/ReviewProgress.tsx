import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Hint } from "@/components/ui/tooltip";
import { Tabs } from "@/components/ui/tabs";
import { progressLabel } from "./labels";
import { Prose } from "../page";
import { useReading } from "../readingState";
import { useJournal, type Progress } from "./Changes";
import { Conversations, Pending } from "./Conversations";
import { Attention, FileStatus, ReadingList, ReviewWork, type Verify } from "./Status";
import { fileApproved, mayRelease, type Target } from "./model";
import { Topics, RequestList } from "./Topics";
import type { ChainN } from "../../core/types";
import { AdvisoryPanel } from "./AdvisoryPanel";
import { Activity } from "./Activity";
import type { StatusProps, Tab } from "../ReviewStatus";

export default function ReviewProgress({ review, checkpoint, next, onClose, onItem, onFile, onComments, onOverview,
  api, initialTab, initialTarget, initialTopic, leavingTopic, onRefresh, onVerify, onReturnToTests, onChain, onLearn, onChangeAgent, noteHost, onOrigin, revisit }: StatusProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const activeTab = () => dialog.current?.querySelector<HTMLElement>('[data-progress-tab][aria-selected="true"]') ?? true;
  const [tab, setTab] = useState<Tab>(initialTab ?? "status");
  const [target, setTarget] = useState<Target | undefined>(initialTarget);
  const [details,showDetails]=useState(!!initialTarget || (!review.itemChains.length && !review.chains.length));
  const [topic,choose]=useState<ChainN|undefined>(initialTopic);
  const [turn, reload] = useState(0);
  const { parked, read, ready, decisions } = useReading();
  const compact = !!checkpoint && tab === "status";
  const releasePending = review.coordination?.leases.some(lease => mayRelease(review, lease));
  const journal = useJournal(compact || tab==="advisory" || (tab==="activity" && !details) ? undefined : api, review, turn);
  const items = checkpoint?.items ?? review.items;
  const approved = items.filter((i) => i.approval.state === "approved").length;
  const first = next?.items[0];
  const chapter = next?.kind === "chapter" ? review.chapters.find((c) => c.n === next.n) : null;
  const visit = (action: () => void) => {
    onClose();
    action();
    if(tab==="activity" && !details && topic) leavingTopic?.(topic);
  };
  const verify: Verify | undefined = onVerify && review.review.settledAt === null ? (destination) => visit(() => onVerify(destination)) : undefined;
  const p: Progress = {
    api, review, journal, showNotice: noteHost?.showNotice,
    refresh: () => { reload((n) => n + 1); onRefresh?.(); },
    learn: onLearn && ((n) => visit(() => onLearn(n))),
    overview: () => visit(onOverview),
    changeAgent: onChangeAgent && (() => visit(onChangeAgent)),
    item: (id) => visit(() => onItem(id)),
    file: (path) => visit(() => onFile(path)),
    chain: (n, seq) => visit(() => {
      const origin = review.itemChains.find((chain) => chain.n === n);
      if (!onChain || origin?.gone) return onComments("all", n);
      if (origin && origin.anchor.kind !== "review") return onChain(origin.anchor.item, n, seq);
      if (review.chains.some((chain) => chain.n === n)) return onChain(null, n, seq);
      onComments("all", n);
    }),
    activity: (nextTarget) => { setTarget(nextTarget); showDetails(true); setTab("activity"); },
  };
  const finishLabel = (approved === items.length)
    ? review.completedAt ? "View decision" : "Go to Finish"
    : "Check readiness";
  const links = <div className="flex min-w-0 flex-wrap justify-end gap-1.5">
    <span className={verify && !checkpoint ? "@max-sm:hidden" : undefined}><Button variant="ghost" onClick={onClose}>Resume reading</Button></span>
    {checkpoint && first
      ? <Button variant={compact ? "accent" : "ghost"} onClick={() => p.item(first.id)}>{chapter ? "Begin chapter" : "Continue"} <ArrowRight aria-hidden /></Button>
      : <Button variant={onReturnToTests || tab === "activity" ? "ghost" : "outline"} onClick={() => visit(onOverview)}>Overview</Button>}
    {onReturnToTests
      ? <Button onClick={() => visit(onReturnToTests)} data-return-tests><ArrowLeft aria-hidden />Back to Tests</Button>
      : !checkpoint && verify && <Button variant={tab === "activity" ? "ghost" : "outline"} onClick={() => verify("finish")}>
        {finishLabel}
      </Button>}
  </div>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent ref={dialog} initialFocus={activeTab} className="@container" size={compact ? "form" : "page"} data-review-status data-status-tab={tab} data-no-dive>
        <DialogHeader heading={<span className={api ? "@max-md:sr-only" : undefined}>{compact ? "Reading checkpoint" : tab === "activity" ? "Writer details" : tab === "advisory" ? "Independent check" : "Review progress"}</span>}>
          {api && <Tabs value={tab} onValueChange={setTab} itemData="progress-tab" aria-label="Review progress"
            tabs={[{ value: "status", label: "Progress" }, { value: "activity", label: "Writer details" },
              ...(api.advisory && review.advisoryAvailable ? [{ value: "advisory" as const, label: "Advisory" }] : [])]} />}
          {api && <Hint side="left" hoverOnly label={tab === "activity" ? "Refresh review and writer details" : "Refresh review"}>
            <Button size="icon" variant="ghost" aria-label="Refresh review" aria-description={tab === "activity" ? "Refresh review and writer details" : undefined} onClick={p.refresh}><RefreshCw aria-hidden /></Button>
          </Hint>}
        </DialogHeader>
        {tab === "advisory" && api?.advisory ? <AdvisoryPanel
          key={JSON.stringify([review.requestBasis,review.items.map(i=>[i.id,i.updatedAt]),review.advisoryAvailable,turn])}
          review={review} call={api.advisory} onFile={p.file} /> : tab === "activity" ? <>
          <DialogDescription className="sr-only">Sessions, requests and changes for {progressLabel(review.review.title)}</DialogDescription>
          {review.requestsPaused && <p className="px-3 py-1 text-sm text-warning">Request delivery is paused. Saved requests stay pending.</p>}
          {details || !api?.topics ? <>
            <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1">
              {api?.topics && <Button size="xs" variant="ghost" onClick={()=>showDetails(false)} data-show-topics><ArrowLeft/>{review.classicActivity?"Requests":"Topics"}</Button>}
              <Button size="xs" variant="ghost" onClick={()=>visit(()=>onComments("questions"))}>Questions</Button>
              <Button size="xs" variant="ghost" onClick={()=>visit(()=>onComments("all"))} data-all-comments>All comments &amp; copy</Button>
            </div>
            <Activity progress={p} selected={target} turn={turn} refreshView={onRefresh}>{links}</Activity>
          </> : <>
            {review.classicActivity?<RequestList p={p} details={()=>showDetails(true)} all={filter=>visit(()=>onComments(filter))}/>:<Topics p={p} details={()=>showDetails(true)} focus={topic} choose={choose} turn={turn} all={filter=>visit(()=>onComments(filter))}/>}
            <DialogFooter>{links}</DialogFooter>
          </>}
        </> : <DialogBody className="min-w-0 flex-1 content-start">
          <div className="mx-auto grid w-full max-w-sheet min-w-0 gap-4 wrap-anywhere">
            <div className="grid min-w-0 gap-1">
              <h2 className="text-lg font-semibold">{progressLabel(checkpoint?.title ?? review.review.title)}</h2>
              <DialogDescription className="text-fg-muted tabular-nums">
                {items.length ? approved + " of " + items.length + " approved" : "No review items yet"}
                {ready && !!items.length && <> · {items.filter((i) => !read.has(i.id)).length} unread · {items.filter((i) => parked.has(i.id)).length} parked</>}
                {!compact && review.git.kind === "ok" && <> · {review.files.filter((f) => fileApproved(f, decisions.get(f.path))).length} of {review.files.length} files inspected</>}
              </DialogDescription>
            </div>
            {!compact && <Attention progress={p} verify={verify} />}
            {!compact && releasePending && <ReviewWork progress={p} />}
            {(compact) && <Pending progress={p} compact={compact} />}
            {compact && next && <section className="grid gap-2 border-t border-border pt-4">
              <p className="text-xs font-medium text-accent">Up next · {next.items.length} {next.items.length === 1 ? "item" : "items"}</p>
              <h2 className="text-lg font-semibold">{progressLabel(next.title)}</h2>
              {chapter?.blurb && <p className="text-base/relaxed"><Prose text={chapter.blurb} /></p>}
            </section>}
            <Conversations progress={p} compact={compact} comments={(filter) => visit(() => onComments(filter))} />
            {!compact && <>
              {!releasePending && <ReviewWork progress={p} />}
              <FileStatus progress={p} />
            </>}
            <ReadingList progress={p} items={items} noteHost={noteHost} revisit={revisit}
              onOrigin={onOrigin && (note => visit(() => onOrigin(note)))} />

          </div>
        </DialogBody>}
        {tab === "status" && <DialogFooter>{links}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}
