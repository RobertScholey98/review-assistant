import { useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, Check, ScrollText, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import type { ChainN, ItemId, ReviewView } from "../../core/types";
import { plainProse } from "../../core/voice";
import type { ContentsGroup } from "../contents";
import { Prose } from "../page";
import { useReading } from "../readingState";
import { checkpointDecision, type Choice, type Layout } from "./reading";

export function ChapterLayout({ choice, layout, automatic, select }: {
  choice: Choice; layout: Layout; automatic: Layout; select: (choice: Choice) => void;
}) {
  const [open, setOpen] = useState(false);
  const labels = { flow: "Continuous", single: "One item at a time", auto: "Automatic" };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="xs" data-chapter-layout={layout}
        aria-label={"Chapter layout · " + labels[layout]} />}>
        {layout === "flow" ? <ScrollText aria-hidden /> : <BookOpen aria-hidden />}
        <span className="@max-sm:sr-only">Layout</span>
      </PopoverTrigger>
      <PopoverContent align="end">
        <PopoverHeader heading="Chapter layout" description="Remembered for this chapter." />
        <div className="grid gap-1">
          {(["auto", "flow", "single"] as const).map(mode => (
            <Button variant="ghost" size="choice" key={mode} aria-pressed={mode === choice} data-chapter-mode={mode}
              onClick={() => { select(mode); setOpen(false); }}>
              <span className="min-w-0 flex-1 text-left">{labels[mode]}
                {mode === "auto" && <span className="block text-xs text-fg-muted">{labels[automatic]}</span>}
              </span>
              {mode === choice && <Check aria-hidden />}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function ChapterCheckpoint({ review, current, next, onItem, onQuestion = onItem, onChain, onFinish, onOverview }: {
  review: ReviewView; current: ContentsGroup; next?: ContentsGroup;
  onItem: (id: ItemId) => void; onChain: (id: ItemId, chain: ChainN) => void;
  onQuestion?: (id: ItemId) => void;
  onFinish: () => void; onOverview: () => void;
}) {
  const { read, parked, ready } = useReading();
  const ids = new Set(current.items.map(item => item.id));
  const threads = review.itemChains.filter(c => !c.gone && c.state !== "approved" && c.anchor.kind !== "review" && ids.has(c.anchor.item));
  const approved = current.items.filter(i => i.approval.state === "approved").length;
  const first = next?.items[0];
  const decision = !first && !review.review.settledAt && !review.completedAt ? checkpointDecision(current, review.items) : undefined;
  const questions = decision?.reviewCheck?.questions ?? [];
  const chapter = next?.kind === "chapter" ? review.chapters.find(c => c.n === next.n) : null;
  const heading = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const pane = heading.current?.closest("[data-page-scroll]");
    if (pane) pane.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [current.key]);
  const flagged = new Set(review.guide?.attentionItems);
  const hasFlag = current.items.some(row => flagged.has(row.id));
  const cautions = new Set(current.items.filter(item => flagged.has(item.id) || item.reviewCheck ||
    item.freshness === "behind" || item.approval.state === "stale" || item.status === "failed" || item.dive).map(item => item.id));
  const row = (item: ContentsGroup["items"][number]) => (
    <Button key={item.id} size="choice" variant="ghost" onClick={() => onItem(item.id)} data-checkpoint-item={item.id}>
      <span className="min-w-0 flex-1 text-left wrap-anywhere">
        {cautions.has(item.id) && <span className="flex items-center gap-1 text-xs font-medium text-warning" data-checkpoint-caution>
          <TriangleAlert aria-hidden className="size-3.5" />
          {item.approval.state === "stale" ? "Changed since approval" : item.freshness === "behind" ? "Earlier revision" :
            item.reviewCheck?.questions.length ? "Open question" : item.dive === "asking" ? "Needs your reply" :
            item.status === "failed" || item.dive === "trouble" ? "Needs attention" : "Worth checking"}
        </span>}
        {plainProse(item.title)}
      </span>
      <span className="text-xs text-fg-muted">
        {parked.has(item.id) ? "Parked" : item.approval.state === "approved" ? "Approved" :
          item.approval.state === "stale" ? "Changed" : ready && !read.has(item.id) ? "Unread" : "Read"}
      </span>
    </Button>
  );
  const long = current.items.length > 8;
  const rest = long ? current.items.filter(item => !cautions.has(item.id)) : [];
  return (
    <article ref={heading} tabIndex={-1} aria-label="Reading checkpoint" className="mx-auto grid w-full max-w-sheet min-w-0 gap-6 px-4 py-6 wrap-anywhere" data-review-status data-chapter-checkpoint>
      <div className="grid gap-2">
        <p className="text-sm font-medium text-fg-muted">Reading checkpoint</p>
        <PageHeader heading={<Prose text={current.title} />} />
        <p className="text-sm text-fg-muted tabular-nums">{approved} of {current.items.length} approved
          {ready && <> · {current.items.filter(i => !read.has(i.id)).length} unread · {current.items.filter(i => parked.has(i.id)).length} parked</>}
        </p>
      </div>
      {hasFlag && review.guide?.attention && <p className="text-base">
        <span className="font-medium text-warning">Worth checking · </span>
        <Prose text={review.guide.attention} />
      </p>}
      {long && !!cautions.size && <div className="grid gap-1">{current.items.filter(item => cautions.has(item.id)).map(row)}</div>}
      {threads.length > 0 && <section className="grid gap-1">
        <h2 className="font-semibold">Open conversations</h2>
        {threads.map(c => {
          if (c.anchor.kind === "review") return null;
          const id = c.anchor.item;
          return <Button key={c.n} variant="ghost" size="choice" onClick={() => onChain(id, c.n)}>
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-xs text-fg-muted">{plainProse(current.items.find(i => i.id === id)?.title ?? id)}</span>
              <span className="line-clamp-2">{c.entries.at(-1)?.text}</span>
            </span>
            <ArrowRight aria-hidden />
          </Button>;
        })}
      </section>}
      {long ? !!rest.length && <details><summary className="cursor-pointer text-sm font-medium">Revisit an item · {rest.length}</summary>
        <div className="grid gap-1 pt-2">{rest.map(row)}</div></details> : <div className="grid gap-1">{current.items.map(row)}</div>}
      <footer className="grid gap-3 border-t border-border pt-4">
        {next && first && <>
          <p className="text-xs font-medium text-fg-muted">Up next · {next.items.length} {next.items.length === 1 ? "item" : "items"}</p>
          <h2 className="text-lg font-semibold">{plainProse(next.title)}</h2>
          {chapter?.blurb && <p className="text-base/relaxed"><Prose text={chapter.blurb} /></p>}
        </>}
        {decision && questions.length ? <p className="text-base font-medium wrap-anywhere">
          {questions.length === 1 ? plainProse(questions[0]!) : questions.length + " questions · " + plainProse(decision.title)}
        </p>
          : !first && !review.review.settledAt && <p className="text-sm text-fg-muted">
          {review.completedAt ? "Finish rechecks the current changes before showing your saved decision."
            : "Finish checks for outstanding work. You choose when to save a decision."}
        </p>}
        <div className="flex flex-wrap gap-2">
          {decision && <Button variant="accent" data-checkpoint-decision={decision.id}
            aria-description={plainProse(decision.title)} onClick={() => (questions.length ? onQuestion : onItem)(decision.id)}>
            {questions.length ? questions.length === 1 ? "Review question" : "Review questions"
              : decision.approval.state === "stale" ? "Revisit changes" : "Review unapproved item"}
            <ArrowRight aria-hidden />
          </Button>}
          {first ? <Button variant="accent" onClick={() => onItem(first.id)}>{chapter ? "Begin chapter" : "Continue"} <ArrowRight aria-hidden /></Button>
            : !review.review.settledAt && <Button variant={decision ? "outline" : "accent"} onClick={onFinish}>
              {review.completedAt ? "View decision" : "Go to Finish"} {!decision && <ArrowRight aria-hidden />}
            </Button>}
          <Button variant="ghost" onClick={onOverview}>Overview</Button>
        </div>
      </footer>
    </article>
  );
}
