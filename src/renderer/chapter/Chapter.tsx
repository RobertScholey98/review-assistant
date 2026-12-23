import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, BookOpen, Check, ScrollText, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import type { ChainN, ItemId, ReviewView } from "../../core/types";
import { plainProse } from "../../core/voice";
import type { ContentsGroup } from "../contents";
import type { Target } from "../navigation/notifications";
import { privateLabel } from "../navigation/copy";
import { workingItems, type ReadingUpdate } from "../navigation/readingUpdates";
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

function UpdateOffer({ review, updates, onVisit }: {
  review: ReviewView; updates: readonly ReadingUpdate[]; onVisit: (target: Target) => void;
}) {
  const first = updates[0]!;
  const title = privateLabel(review.items.find(item => item.id === first.item)?.title ?? first.title);
  const subject = <strong className="font-medium text-fg">{title}</strong>;
  const questions = updates.filter(update => update.kind === "question").length;
  const changes = updates.length - questions;
  const counts = [
    questions && (questions === 1 ? "1 question" : questions + " questions"),
    changes && (changes === 1 ? "1 change" : changes + " changes"),
  ].filter(Boolean).join(" and ");
  return <section className="grid justify-items-start gap-3 border-t border-border pt-5">
    <p className="text-sm/relaxed text-pretty text-fg-muted">
      {updates.length > 1 ? <>{counts} need your review.</>
        : first.kind === "question" ? first.clarification ? <>A clarification about {subject} needs your reply.</>
          : <>The writer has a question about {subject}.</>
        : first.target.chain ? <>There’s a change to check against your request on {subject}.</>
        : <>{subject} has changed since approval.</>}
    </p>
    <Button variant="accent" data-checkpoint-update={first.kind} aria-description={first.title} onClick={() => onVisit(first.target)}>
      {updates.length > 1 ? "Review updates" : first.kind === "question" ? "Answer question" : "Check the change"}
      <ArrowRight aria-hidden />
    </Button>
  </section>;
}

export function ChapterCheckpoint({ review, current, next, onItem, onQuestion = onItem, updates = [], onChangeVisit, onChain, onFinish, onOverview }: {
  review: ReviewView; current: ContentsGroup; next?: ContentsGroup;
  updates?: readonly ReadingUpdate[];
  onItem: (id: ItemId) => void; onChain: (id: ItemId, chain: ChainN) => void;
  onQuestion?: (id: ItemId) => void;
  onChangeVisit?: (target: Target) => void;
  onFinish: () => void; onOverview: () => void;
}) {
  const { read, parked, ready } = useReading();
  const ids = new Set(current.items.map(item => item.id));
  const offer = !!onChangeVisit && updates.length > 0;
  const offered = new Set(updates.map(update => update.target.chain));
  const threads = review.itemChains.filter(c => !offered.has(c.n) && !c.gone && c.state !== "approved" && c.anchor.kind !== "review" && ids.has(c.anchor.item));
  const working = useMemo(() => workingItems(review), [review]);
  const running = current.items.filter(item => working.has(item.id));
  const approved = current.items.filter(i => i.approval.state === "approved").length;
  const first = next?.items[0];
  const available = (item: ContentsGroup["items"][number]) => !working.has(item.id);
  const decision = !offer && !first && !review.review.settledAt && !review.completedAt
    ? checkpointDecision({ ...current, items: current.items.filter(available) }, review.items.filter(available)) : undefined;
  const questions = decision?.reviewCheck?.questions ?? [];
  const chapter = next?.kind === "chapter" ? review.chapters.find(c => c.n === next.n) : null;
  const progress = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const pane = progress.current?.closest("[data-page-scroll]");
    if (pane) pane.scrollTop = 0;
    progress.current?.focus({ preventScroll: true });
  }, [current.key]);
  const flagged = new Set(review.guide?.attentionItems);
  const hasFlag = current.items.some(row => flagged.has(row.id));
  type Item = ContentsGroup["items"][number];
  const caution = (item: Item) => flagged.has(item.id) || item.reviewCheck ||
    item.freshness === "behind" || item.approval.state === "stale" || item.status === "failed" || item.dive;
  const itemLabel = (item: Item) => (
    <>
      <span className="min-w-0 flex-1 text-left wrap-anywhere">
        {caution(item) && <span className="flex items-center gap-1 text-xs font-medium text-warning" data-checkpoint-caution>
          <TriangleAlert aria-hidden className="size-3.5" />
          {item.approval.state === "stale" ? "Changed since approval" : item.freshness === "behind" ? "Earlier revision" :
            item.reviewCheck?.questions.length ? "Open question" : item.dive === "asking" ? "Needs your reply" :
            item.status === "failed" || item.dive === "trouble" ? "Needs attention" : "Worth checking"}
        </span>}
        {plainProse(item.title)}
      </span>
      <span className="text-xs font-medium text-fg-muted">
        {parked.has(item.id) ? "Parked" : item.approval.state === "approved" ? "Approved" :
          item.approval.state === "stale" ? "Changed" : ready && !read.has(item.id) ? "Unread" : "Read"}
      </span>
    </>
  );
  const row = (item: Item) => (
    <Button key={item.id} size="choice" variant="ghost" onClick={() => onItem(item.id)} data-checkpoint-item={item.id}>
      {itemLabel(item)}
    </Button>
  );
  // Keep the item link distinct from the jump to its question. A final
  // decision can also point back to an item outside this chapter.
  const local = decision && ids.has(decision.id);
  const fold = current.items.length > 8 || !!decision || offer;
  const priority: Item[] = [];
  const rest: Item[] = [];
  for (const item of current.items) {
    if (item.id === decision?.id) continue;
    if (!offer && (caution(item) || (fold && parked.has(item.id)))) priority.push(item);
    else rest.push(item);
  }
  return (
    <article aria-label="Reading checkpoint" className="mx-auto grid w-full max-w-sheet min-w-0 gap-5 px-4 py-6 wrap-anywhere" data-review-status data-chapter-checkpoint>
      <div className="grid gap-2">
        <PageHeader heading={<>{current.kind === "chapter" && "End of "}<Prose text={current.title} /></>} />
        <p ref={progress} tabIndex={-1} className="w-fit rounded-sm text-sm text-fg-muted tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Reading checkpoint · {approved} of {current.items.length} approved
          {ready && <> · {current.items.filter(i => !read.has(i.id)).length} unread · {current.items.filter(i => parked.has(i.id)).length} parked</>}
        </p>
      </div>
      {offer && onChangeVisit && <UpdateOffer review={review} updates={updates} onVisit={onChangeVisit} />}
      {!offer && running.length > 0 && <p className="text-sm text-fg-muted" data-checkpoint-working>
        The writer is working on {running.length === 1 ? privateLabel(running[0]!.title) : running.length + " items in this chapter"}.
      </p>}
      {hasFlag && review.guide?.attention && <p className="text-base">
        <span className="font-medium text-warning">Worth checking · </span>
        <Prose text={review.guide.attention} />
      </p>}
      {first && !!priority.length && <div className="grid gap-1">{priority.map(row)}</div>}
      <div className="grid gap-3">
        {next && first && <>
          <p className="text-xs font-medium text-fg-muted">Up next · {next.items.length} {next.items.length === 1 ? "item" : "items"}</p>
          <h2 className="text-lg font-semibold">{plainProse(next.title)}</h2>
          {chapter?.blurb && <p className="text-base/relaxed"><Prose text={chapter.blurb} /></p>}
        </>}
        {decision ? <h2 className="flex items-center gap-2 text-lg font-semibold wrap-anywhere">
          {questions.length === 1 ? plainProse(questions[0]!) :
            questions.length ? questions.length + " questions to review" : itemLabel(decision)}
        </h2> : !first && !offer && !review.review.settledAt && <p className="text-sm text-fg-muted">
          {review.completedAt ? "Finish rechecks the current changes before showing your saved decision."
            : "Finish checks for outstanding work. You choose when to save a decision."}
        </p>}
        <div className="flex flex-wrap gap-2">
          {decision && <Button variant="accent" data-checkpoint-decision={decision.id}
            data-checkpoint-item={!questions.length && local ? decision.id : undefined}
            aria-description={plainProse(decision.title)} onClick={() => (questions.length ? onQuestion : onItem)(decision.id)}>
            {questions.length ? questions.length === 1 ? "Review question" : "Review questions"
              : decision.approval.state === "stale" ? "Revisit changes" : "Review unapproved item"}
            <ArrowRight aria-hidden />
          </Button>}
          {first ? <Button variant={offer ? "outline" : "accent"} onClick={() => onItem(first.id)}>{chapter ? "Begin chapter" : "Continue"} <ArrowRight aria-hidden /></Button>
            : !review.review.settledAt && <Button variant={decision || offer ? "outline" : "accent"} onClick={onFinish}>
              {review.completedAt ? "View decision" : "Go to Finish"} {!decision && !offer && <ArrowRight aria-hidden />}
            </Button>}
          <Button variant="ghost" onClick={onOverview}>Overview</Button>
        </div>
        {decision && questions.length > 0 && row(decision)}
      </div>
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
      {((!first && priority.length > 0) || rest.length > 0) && <section className="grid gap-1 border-t border-border pt-3">
        {!first && priority.map(row)}
        {fold && rest.length > 0 ? <details>
          <summary className="min-h-7 cursor-pointer py-1 text-sm font-medium text-fg-muted hover:text-fg">
            Revisit {rest.length} {priority.length || local ? "other " : ""}{rest.length === 1 ? "item" : "items"}
          </summary>
          <div className="grid gap-1 pt-2">{rest.map(row)}</div>
        </details> : rest.map(row)}
      </section>}
    </article>
  );
}
