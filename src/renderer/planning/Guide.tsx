import { ArrowUpRight, BookOpen } from "lucide-react";
import { useCallback, useContext, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { PageHeader } from "@/components/ui/page-header";
import type { ItemId, ReviewView } from "../../core/types";
import { plainProse } from "../../core/voice";
import { References } from "../document/References";
import { folder, itemReferences } from "../document/referenceIndex";
import { ReadingContext } from "../readingState";
import { Markdown } from "../Markdown";
import { record } from "../navigation/state";
import type { ReviewMemory } from "../navigation/storage";
import { Prose } from "../page";
import { explainersFor, explainerTop, restoreExplainer } from "./explainerState";

export function Revision({ review }: { review: ReviewView }) {
  if (review.git.kind !== "ok") return null;
  const { mergeBase, tipSha, baseSha } = review.git;
  return (
    <Popover>
      <PopoverTrigger type="button" data-comparison-revision={tipSha}
        className="rounded-sm text-left text-xs text-fg-muted underline decoration-dotted underline-offset-4 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring">
        Current diff <span className="font-mono">{mergeBase.slice(0, 8)}..{tipSha.slice(0, 8)}</span>
      </PopoverTrigger>
      <PopoverContent size="lg" align="start" data-no-dive>
        <PopoverHeader heading="Current Git comparison" description="The diff runs from the merge base to the tip." />
        <dl className="grid min-w-0 gap-2 text-xs">
          {Object.entries({ Tip: tipSha, "Merge base": mergeBase, Base: baseSha }).map(([name, sha]) => (
            <div key={name}><dt className="text-fg-muted">{name}</dt><dd className="font-mono wrap-anywhere select-text">{sha}</dd></div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

export function GuideIntro({ review, onItem, memory }: {
  review: ReviewView; onItem: (id: ItemId) => void; memory?: ReviewMemory;
}) {
  const reading = useContext(ReadingContext);
  const guide = review.guide;
  if (!guide) return review.privateRuntime && review.items.length > 0
    ? <p className="text-sm text-fg-muted" data-guide-missing>The writer hasn’t supplied an overview. Start with the items below.</p>
    : null;
  const { attentionItems } = guide as typeof guide & { attentionItems?: readonly ItemId[] };
  const items = new Map(review.items.map(item => [item.id, item]));
  const targets = [...new Set(attentionItems)].flatMap(id => items.get(id) ?? []);
  return (
    <div className="grid min-w-0 gap-4 wrap-anywhere" data-section="guide">
      {review.privateRuntime && <h2 className="text-sm font-medium text-fg-muted">Writer’s overview</h2>}
      <p className="max-w-measure text-lg/relaxed" data-guide-purpose><Prose text={guide.purpose} /></p>
      {guide.approach && guide.approach !== guide.purpose && <p className="max-w-measure text-lg/relaxed" data-guide-approach><Prose text={guide.approach} /></p>}
      {(guide.attention || targets.length > 0) && (
        <div className="grid min-w-0 gap-1.5 border-l-2 border-warning pl-4 text-lg/relaxed" data-guide-attention>
          <h2 className="text-sm font-semibold text-warning">Worth checking</h2>
          {guide.attention && <p className="max-w-measure"><Prose text={guide.attention} /></p>}
          {targets.length > 0 && <References rows={itemReferences(review, targets, reading, onItem)}
            name="Search items worth checking" target="attention-item" memory={memory} />}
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
  const reading = useContext(ReadingContext);
  const links = explainersFor(review.guide?.explainers, item);
  const [id, setId] = useState(() => restoreExplainer(memory?.fields ?? {}, links, item));
  const trigger = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const offsets = useRef(record(memory?.fields.explainerOffsets));
  const current = links.find((link) => link.id === id);
  const referenced = new Set(current?.items);
  const related = current && review.items.filter(entry => entry.id !== item && referenced.has(entry.id));
  const restoreBody = useCallback((el: HTMLDivElement | null) => {
    body.current = el;
    if (el && id) el.scrollTop = explainerTop({ explainerOffsets: offsets.current }, id);
  }, [id]);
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
              tabIndex={0} ref={restoreBody}
              onScroll={(e) => {
                offsets.current = { ...offsets.current, [current.id]: Math.max(0, e.currentTarget.scrollTop) };
                memory?.patch({ explainerOffsets: offsets.current });
              }}
              className="min-h-0 overflow-y-auto p-6 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              data-explainer-scroll
            >
              <article className="mx-auto grid min-w-0 gap-4 text-lg/relaxed wrap-anywhere">
                <PageHeader heading={<Prose text={current.title} />} />
                <p className="max-w-measure"><Prose text={current.summary} /></p>
                {current.body !== current.summary && <Markdown source={current.body} className="max-w-measure gap-3 text-lg/relaxed" />}
                {current.files.length > 0 && (
                  <section className="grid min-w-0 gap-2 border-t border-border pt-4">
                    <h3 className="text-sm font-semibold">Source files</h3>
                    <References target="explainer-file" name="Search source files" memory={memory} scope={"sources:" + current.id}
                      rows={current.files.map(path => ({
                        id: path, label: path, group: folder(path),
                        open: review.git.kind === "ok" && (review.privateRuntime || review.files.some(file => file.path === path))
                          ? () => { select(null); onFile(path); } : undefined,
                      }))} />
                  </section>
                )}
                {!!related?.length && (
                  <section className="grid min-w-0 gap-2 border-t border-border pt-4">
                    <h3 className="text-base font-semibold">{item ? "Related items" : "Where this applies"}</h3>
                    <References target="explainer-item" name="Search related items" memory={memory} scope={"related:" + current.id}
                      rows={itemReferences(review, related, reading, id => { select(null); onItem(id); })} />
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
