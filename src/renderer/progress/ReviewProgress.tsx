import { useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Tabs } from "@/components/ui/tabs";
import { plainProse } from "../../core/voice";
import { Prose } from "../page";
import { useReading } from "../readingState";
import { useJournal, type Progress } from "./Changes";
import { Conversations, Pending } from "./Conversations";
import { Attention, FileStatus, ReadingList, ReviewWork, type Verify } from "./Status";
import { fileApproved, type Target } from "./model";
import { Activity } from "./Activity";
import type { StatusProps, Tab } from "../ReviewStatus";

export default function ReviewProgress({ review, checkpoint, next, onClose, onItem, onFile, onComments, onOverview,
  api, initialTab, onRefresh, onVerify, onChain, onLearn }: StatusProps) {
  const [tab, setTab] = useState<Tab>(initialTab ?? "status");
  const [target, setTarget] = useState<Target>();
  const [turn, reload] = useState(0);
  const { parked, read, ready, decisions } = useReading();
  const compact = !!checkpoint && tab === "status";
  const journal = useJournal(compact ? undefined : api, review, turn);
  const items = checkpoint?.items ?? review.items;
  const approved = items.filter((i) => i.approval.state === "approved").length;
  const first = next?.items[0];
  const chapter = next?.kind === "chapter" ? review.chapters.find((c) => c.n === next.n) : null;
  const visit = (action: () => void) => { onClose(); action(); };
  const verify: Verify | undefined = onVerify && review.review.settledAt === null ? (destination) => visit(() => onVerify(destination)) : undefined;
  const p: Progress = {
    api, review, journal,
    refresh: () => { reload((n) => n + 1); onRefresh?.(); },
    learn: onLearn && ((n) => visit(() => onLearn(n))),
    overview: () => visit(onOverview),
    item: (id) => visit(() => onItem(id)),
    file: (path) => visit(() => onFile(path)),
    chain: (n) => visit(() => {
      const origin = review.itemChains.find((chain) => chain.n === n);
      if (!onChain || origin?.gone) return onComments("all", n);
      if (origin && origin.anchor.kind !== "review") return onChain(origin.anchor.item, n);
      if (review.chains.some((chain) => chain.n === n)) return onChain(null, n);
      onComments("all", n);
    }),
    activity: (nextTarget) => { setTarget(nextTarget); setTab("activity"); },
  };
  const tests = review.tests?.filter((t) => t.offered) ?? [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size={compact ? "form" : "page"} data-review-status data-status-tab={tab} data-no-dive>
        <DialogHeader heading={compact ? "Reading checkpoint" : tab === "activity" ? "Review activity" : "Review status"}>
          {api && <Tabs value={tab} onValueChange={setTab} itemData="progress-tab" aria-label="Review progress"
            tabs={[{ value: "status", label: "Status" }, { value: "activity", label: "Activity" }]} />}
          {api && <Button size="icon" variant="ghost" aria-label="Refresh review" onClick={p.refresh}><RefreshCw aria-hidden /></Button>}
        </DialogHeader>
        {tab === "activity" ? <>
          <DialogDescription className="sr-only">Sessions, assignments and changes for {plainProse(review.review.title)}</DialogDescription>
          <Activity progress={p} selected={target} turn={turn} />
        </> : <DialogBody className="min-w-0 flex-1 content-start">
          <div className="mx-auto grid w-full max-w-sheet min-w-0 gap-4 wrap-anywhere">
            <div className="grid min-w-0 gap-1">
              <h2 className="text-lg font-semibold">{plainProse(checkpoint?.title ?? review.review.title)}</h2>
              <DialogDescription className="text-fg-muted tabular-nums">
                {approved} of {items.length} approved
                {ready && <> · {items.filter((i) => !read.has(i.id)).length} unread · {items.filter((i) => parked.has(i.id)).length} parked</>}
                {!compact && review.git.kind === "ok" && <> · {review.files.filter((f) => fileApproved(f, decisions.get(f.path))).length} of {review.files.length} files approved</>}
              </DialogDescription>
            </div>
            {!compact && <Attention progress={p} verify={verify} />}
            <Pending progress={p} compact={compact} />
            {compact && next && <section className="grid gap-2 border-t border-border pt-4">
              <p className="text-xs font-medium text-accent">Up next · {next.items.length} {next.items.length === 1 ? "item" : "items"}</p>
              <h2 className="text-lg font-semibold">{plainProse(next.title)}</h2>
              {chapter?.blurb && <p className="text-base/relaxed"><Prose text={chapter.blurb} /></p>}
            </section>}
            <Conversations progress={p} compact={compact} comments={(filter) => visit(() => onComments(filter))} />
            {!compact && <>
              <ReviewWork progress={p} />
              <FileStatus progress={p} />
            </>}
            <ReadingList progress={p} items={items} />
            {!compact && verify && <section className="grid gap-1 border-t border-border pt-3">
              <h3 className="font-semibold">Verification</h3>
              <Button variant="ghost" size="choice" onClick={() => verify("application")}>
                Application · {review.service?.state.kind ?? "Not started"}{!!review.service?.stale.length && " · Different revision"} <ArrowRight aria-hidden />
              </Button>
              <Button variant="ghost" size="choice" onClick={() => verify("tests")}>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {!tests.length && "Tests · Check available commands"}
                  {tests.map((t) => <span className="block" key={t.plan}>{t.plan}{t.required && " · Required"} · {t.run?.outcome.replaceAll("_", " ") ?? "Not run"}
                    {!!t.stale.length && " · Out of date"}</span>)}
                </span><ArrowRight aria-hidden />
              </Button>
            </section>}
          </div>
        </DialogBody>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Resume reading</Button>
          {checkpoint && first
            ? <Button variant="accent" onClick={() => p.item(first.id)}>{chapter ? "Begin chapter" : "Continue"} <ArrowRight aria-hidden /></Button>
            : <Button variant="outline" onClick={() => visit(onOverview)}>Overview</Button>}
          {!checkpoint && verify && <Button onClick={() => verify("finish")}>Check readiness</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
