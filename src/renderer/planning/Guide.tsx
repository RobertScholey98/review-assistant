import { ArrowUpRight, BookOpen } from "lucide-react";
import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import type { ItemId, ReviewView } from "../../core/types";
import { plainProse } from "../../core/voice";
import { Markdown } from "../Markdown";
import { record } from "../navigation/state";
import type { ReviewMemory } from "../navigation/storage";
import { Prose } from "../page";
import { explainersFor, explainerTop, restoreExplainer } from "./explainerState";

export function Revision({ review }: { review: ReviewView }) {
  if (review.git.kind !== "ok") return null;
  const { mergeBase, tipSha } = review.git;
  return (
    <span data-comparison-revision={tipSha} className="text-xs text-fg-muted">
      Git diff <span className="font-mono">{mergeBase.slice(0, 8)}..{tipSha.slice(0, 8)}</span>
    </span>
  );
}

export function GuideIntro({ review }: { review: ReviewView }) {
  const guide = review.guide;
  if (!guide) return null;
  return (
    <div className="grid min-w-0 gap-3 wrap-anywhere" data-section="guide">
      <p className="max-w-measure text-lg/relaxed" data-guide-purpose><Prose text={guide.purpose} /></p>
      {guide.approach && guide.approach !== guide.purpose && <p className="max-w-measure text-lg/relaxed" data-guide-approach><Prose text={guide.approach} /></p>}
      {guide.attention && (
        <div className="grid max-w-measure gap-1 border-l-2 border-warning pl-3 text-lg/relaxed" data-guide-attention>
          <h2 className="text-sm font-semibold text-warning">Worth checking</h2>
          <p><Prose text={guide.attention} /></p>
        </div>
      )}
    </div>
  );
}

const linkClass = "inline-flex min-w-0 items-baseline gap-1 rounded-sm text-left text-base font-medium text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

export function Explainers({ review, item, memory, onFile, onItem }: {
  review: ReviewView;
  item?: ItemId;
  memory?: ReviewMemory;
  onFile: (path: string) => void;
  onItem: (item: ItemId) => void;
}) {
  const links = explainersFor(review.guide?.explainers, item);
  const [id, setId] = useState(() => restoreExplainer(memory?.fields ?? {}, links, item));
  const trigger = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const offsets = useRef(record(memory?.fields.explainerOffsets));
  const current = links.find((link) => link.id === id);
  const related = current && review.items.filter((entry) => entry.id !== item && current.items.includes(entry.id));
  const select = (id: string | null) => {
    memory?.patch({ explainer: id ? { id, origin: item ?? null } : null });
    setId(id);
  };
  if (!links.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1.5" data-no-dive data-explainers>
      <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted"><BookOpen className="size-3.5" aria-hidden /> Shared context</span>
      {/* Keep the opener through dialog teardown, including when restored from review memory. */}
      {links.map((link) => (
        <button key={link.id} ref={(el) => { if (el && current?.id === link.id) trigger.current = el; }} type="button" className={linkClass} aria-haspopup="dialog" aria-expanded={current?.id === link.id}
          onClick={() => select(link.id)} data-explainer-open={link.id}>
          <span className="min-w-0 wrap-anywhere">{plainProse(link.title)}</span><ArrowUpRight className="size-3 shrink-0" aria-hidden />
        </button>
      ))}
      <Dialog open={!!current} onOpenChange={(open) => { if (!open) select(null); }}>
        {current && (
          <DialogContent className="max-w-sheet" aria-describedby={undefined} initialFocus={body} finalFocus={trigger} data-explainer-dialog={current.id} data-no-dive>
            <DialogHeader heading={<>Shared context<span className="sr-only"> · {plainProse(current.title)}</span></>}><Revision review={review} /></DialogHeader>
            <div
              tabIndex={0} ref={(el) => {
                body.current = el;
                if (el) el.scrollTop = explainerTop({ explainerOffsets: offsets.current }, current.id);
              }}
              onScroll={(e) => {
                offsets.current = { ...offsets.current, [current.id]: Math.max(0, e.currentTarget.scrollTop) };
                memory?.patch({ explainerOffsets: offsets.current });
              }}
              className="min-h-0 overflow-y-auto p-6 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              data-explainer-scroll
            >
              <article className="mx-auto grid min-w-0 max-w-measure gap-4 text-lg/relaxed wrap-anywhere">
                <PageHeader heading={<Prose text={current.title} />} />
                <p><Prose text={current.summary} /></p>
                {current.body !== current.summary && <Markdown source={current.body} className="gap-3 text-lg/relaxed" />}
                {current.files.length > 0 && (
                  <section className="grid min-w-0 gap-2 border-t border-border pt-4">
                    <h3 className="text-sm font-semibold">Source files</h3>
                    {current.files.map((path) => review.git.kind === "ok" && (review.privateRuntime || review.files.some((file) => file.path === path)) ? (
                      <button type="button" key={path} className={linkClass} onClick={() => { select(null); onFile(path); }} data-explainer-file={path}>
                        <span className="font-mono text-sm">{path}</span><ArrowUpRight className="size-3 shrink-0" aria-hidden />
                      </button>
                    ) : <p key={path} className="font-mono text-sm">{path}</p>)}
                  </section>
                )}
                {!!related?.length && (
                  <section className="grid gap-2 border-t border-border pt-4">
                    <h3 className="text-sm font-semibold">Where this applies</h3>
                    {related.map((entry) => <button className={linkClass} key={entry.id} type="button" onClick={() => { select(null); onItem(entry.id); }} data-explainer-item={entry.id}>{plainProse(entry.title)}</button>)}
                  </section>
                )}
              </article>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
