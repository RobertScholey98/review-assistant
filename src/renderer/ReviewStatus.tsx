import { ArrowRight, Bookmark, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { ItemId, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { chainCounts, FILTER_LABEL, type ChainFilter } from "./commentsPage";
import type { ContentsGroup } from "./contents";
import { Prose } from "./page";
import { useReading } from "./readingState";

export function ReviewStatus({ review, checkpoint, next, onClose, onItem, onFile, onComments, onOverview }: {
  review: ReviewView;
  checkpoint: ContentsGroup | null;
  next: ContentsGroup | null;
  onClose: () => void;
  onItem: (id: ItemId) => void;
  onFile: (path: string) => void;
  onComments: (filter: ChainFilter) => void;
  onOverview: () => void;
}) {
  const { parked, notes, read, decisions } = useReading();
  const counts = chainCounts(review);
  const items = checkpoint?.items ?? review.items;
  const remaining = items.filter((i) => i.approval.state !== "approved");
  const flagged = items.filter((i) => parked.has(i.id) || notes.has(i.id) || i.approval.state === "stale");
  const changed = review.files.filter((f) => f.coverage?.changed || (decisions.has(f.path) && decisions.get(f.path)?.fingerprint !== f.fingerprint));
  const first = next?.items[0];
  const chapter = next?.kind === "chapter" ? review.chapters.find((c) => c.n === next.n) : null;
  const visit = (action: () => void) => { onClose(); action(); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="form" data-review-status>
        <DialogHeader heading={checkpoint ? "Reading checkpoint" : "Review status"} />
        <DialogBody className="gap-4">
          <div className="grid gap-1">
            <h2 className="text-lg font-semibold">{plainProse(checkpoint?.title ?? review.review.title)}</h2>
            <DialogDescription>{items.length - remaining.length} of {items.length} approved · {remaining.filter((i) => !read.has(i.id)).length} unread · {items.filter((i) => parked.has(i.id)).length} parked</DialogDescription>
          </div>
          {flagged.length > 0 && <div className="grid gap-1">
            {flagged.map((i) => (
              <button type="button" key={i.id} onClick={() => visit(() => onItem(i.id))} className="flex items-start gap-2 rounded-md p-2 text-left hover:bg-hover">
                {parked.has(i.id) && <Bookmark aria-label="Parked" className="size-4 shrink-0 text-warning" />}
                {notes.has(i.id) && <StickyNote aria-label="Note" className="size-4 shrink-0 text-fg-muted" />}
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {i.approval.state === "stale" && <span className="text-warning">Changed since approval · </span>}
                  {plainProse(i.title)}
                  {notes.has(i.id) && <span className="mt-1 block whitespace-pre-wrap text-fg-muted">{notes.get(i.id)}</span>}
                </span>
                <ArrowRight className="size-4 shrink-0" />
              </button>
            ))}
          </div>}
          {!checkpoint && changed.length > 0 && <div className="grid gap-1"><h3 className="font-semibold text-warning">Files changed since approval</h3>
            {changed.map((f) => (
              <button type="button" key={f.path} className="flex items-center gap-2 rounded-md p-2 text-left hover:bg-hover" onClick={() => visit(() => onFile(f.path))}>
                <code className="min-w-0 flex-1 wrap-anywhere">{f.path}</code>
                <ArrowRight className="size-4 shrink-0" aria-hidden />
              </button>
            ))}
          </div>}
          {counts.all > 0 && <div className="grid gap-2 border-t border-border pt-3">
            <h3 className="font-semibold">Comments across this review</h3>
            <div className="flex flex-wrap gap-2">
              {(["waiting", "working", "open", "all"] as const).filter((filter) => counts[filter] > 0).map((filter) => (
                <Button key={filter} size="xs" variant="outline" onClick={() => visit(() => onComments(filter))}>{FILTER_LABEL[filter]} · {counts[filter]}</Button>
              ))}
            </div>
          </div>}
          {remaining.length > 0 && <details className="border-t border-border pt-3">
            <summary className="cursor-pointer font-medium">Still to approve · {remaining.length}</summary>
            {remaining.map((i) => <button type="button" className="block w-full rounded-md p-2 text-left hover:bg-hover" key={i.id} onClick={() => visit(() => onItem(i.id))}>{plainProse(i.title)}</button>)}
          </details>}
          {checkpoint && next && <section className="grid gap-2 border-t border-border pt-4">
            <p className="text-xs font-medium text-accent">Up next · {next.items.length} items</p>
            <h2 className="text-lg font-semibold">{plainProse(next.title)}</h2>
            {chapter?.blurb && <p className="text-base/relaxed"><Prose text={chapter.blurb} /></p>}
          </section>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Resume reading</Button>
          {checkpoint && first
            ? <Button variant="accent" onClick={() => visit(() => onItem(first.id))}>{chapter ? "Begin chapter" : "Continue"} <ArrowRight aria-hidden /></Button>
            : <Button variant="outline" onClick={() => visit(onOverview)}>Overview</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
