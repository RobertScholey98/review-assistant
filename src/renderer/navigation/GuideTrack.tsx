import { Button } from "@/components/ui/button";
import { Check, ChevronRight } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import type { ItemId, ItemListing, Tally } from "../../core/types";
import { itemApprovals } from "../Meter";
import { arrowFocus } from "../arrowFocus";
import type { ContentsGroup } from "../contents";
import { plainLabel } from "./copy";
import { type guideProgress, progressBands } from "./progress";

type Progress = ReturnType<typeof guideProgress>;

/** Native focus scrolling centres the destination but can leave half a
 * neighbour under the sticky heading. Only adjust an automatic landing. */
function alignRows(list: HTMLElement, focused: HTMLElement) {
  const header = focused.parentElement?.firstElementChild;
  if (!header) return;
  const bounds = list.getBoundingClientRect();
  const heading = header.getBoundingClientRect();
  if (heading.top > bounds.top + 2) return;
  let row: Element = focused;
  while (row.previousElementSibling && row.previousElementSibling !== header && row.getBoundingClientRect().top > heading.bottom) {
    row = row.previousElementSibling;
  }
  const clipped = row.getBoundingClientRect();
  if (clipped.bottom <= heading.bottom) return;
  const shift = Math.floor(clipped.top - heading.bottom - 2);
  if (shift < 0 && focused.getBoundingClientRect().bottom - shift <= bounds.bottom) list.scrollTop += shift;
}

/** Adjacent marks of the same state form one continuous fill. The whole
 * strip opens the list, so jumping never requires hitting a tiny cell. */
export function GuideTrack({ groups, progress, position, tally, ready, onItem, onProgress }: {
  groups: readonly ContentsGroup[];
  progress: Progress;
  position: string;
  tally: Tally;
  ready: boolean;
  onProgress?: () => void;
  onItem: (id: ItemId) => void;
}) {
  const heading = useId();
  const summary = itemApprovals(tally);
  const [start, setStart] = useState<ItemId>();
  const [hover, setHover] = useState<ItemId>();
  const marks = useRef<HTMLSpanElement>(null);
  const bands = useMemo(() => progressBands(progress, groups), [progress, groups]);
  const current = progress.steps[progress.position - 1]?.id;
  const target = hover ?? current;
  const scope = groups.find(group => group.items.some(item => item.id === target));
  const focus = useRef<HTMLButtonElement>(null);
  const states = useMemo(() => new Map(progress.steps.map(step => [step.id, step.state])), [progress]);
  useLayoutEffect(() => {
    const box = marks.current;
    if (!box || !progress.columns) return;
    const active = box.querySelector<HTMLElement>('[data-current="true"]');
    box.scrollTop = active ? Math.max(0, active.offsetTop - box.clientHeight / 2) : 0;
  }, [progress.columns, progress.position, progress.total]);

  const mark = (step: Progress["steps"][number]) =>
    <span key={step.id} className="guide-step" data-progress-id={step.id} data-current={step.id === current} data-progress-state={step.state}
      onPointerEnter={() => setHover(step.id)} />;
  const standing = (item: ItemListing) => {
    const state = states.get(item.id);
    if (state === "held") return item.approval.state === "approved" ? "Approved · Parked" : "Parked";
    return state === "done" ? "Approved" : !ready ? "Loading" : state === "read" ? "Seen" : "Unseen";
  };
  const pointed = scope?.items.find(item => item.id === target);
  const label = scope && pointed ? <span data-scope-hint>
    <span className="block font-medium">{plainLabel(scope.title)} · {scope.items.filter(item => item.approval.state === "approved").length} of {scope.items.length} approved</span>
    {plainLabel(pointed.title)} · {standing(pointed)}
  </span> : "See progress by item";
  return (
    <Popover open={!!start} onOpenChange={(next, { event }) => {
      // A fast click can arrive before React has painted the hover hint.
      const id = event.target instanceof HTMLElement ? event.target.dataset.progressId : undefined;
      const clicked = id ? progress.steps.find(step => step.id === id) : undefined;
      setStart(next ? clicked?.id ?? current ?? progress.steps[0]?.id : undefined);
    }}>
      <Hint label={label} side="right">
        <PopoverTrigger render={<button type="button" data-guide-track aria-label="Reading progress by item"
          aria-description={position + " · " + summary + (ready ? " · " + progress.seen + " seen" : "")} className="grid min-w-0 items-center gap-1 rounded-sm text-left">
          <span data-guide-summary className="flex min-w-0 flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
            <span className="inline-flex items-center gap-1 font-medium">
              <span data-approval-label>{summary}</span>
              <span data-approval-fraction className="hidden items-center gap-1"><Check aria-hidden className="size-3.5" />{tally.approved}/{tally.total}</span>
              <ChevronRight aria-hidden className="size-3 shrink-0 text-fg-muted" />
            </span>
            {ready && <span className="text-fg-muted">{progress.seen} seen</span>}
          </span>
          <span ref={marks} className={progress.columns ? "guide-grid" : "flex h-3 items-center"} aria-hidden onPointerLeave={() => setHover(undefined)}>
            {bands.length ? bands.map(band => (
              <span key={band.steps[0]!.id} data-guide-band data-active={band.steps.some(step => step.id === current) || undefined}
                style={{ flexGrow: band.columns, gridTemplateRows: `repeat(${band.rows}, minmax(3px, 1fr))` }}>
                {band.steps.map(mark)}
              </span>
            )) : progress.steps.map(mark)}
          </span>
        </button>} />
      </Hint>
      <PopoverContent size="md" side="right" align="end" data-guide-detail initialFocus={focus}>
        <PopoverHeader heading="Reading progress" description="Open any item to continue reading." />
        <div data-progress-list className="grid min-h-0 gap-3 overflow-y-auto overscroll-contain px-0.5 pb-0.5"
          onFocus={event => {
            if (focus.current && document.activeElement === focus.current && !event.currentTarget.contains(event.relatedTarget)) {
              alignRows(event.currentTarget, focus.current);
            }
          }}
          onKeyDown={event => {
            const top = event.currentTarget.scrollTop;
            const next = arrowFocus(event, "button");
            if (next && top !== event.currentTarget.scrollTop) alignRows(event.currentTarget, next);
          }}>
          {start && groups.map(group => group.items.length > 0 && (
            <section key={group.key} className="grid min-w-0 gap-0.5">
              <h3 id={heading + group.key} className="sticky top-0 z-sticky flex min-w-0 items-center justify-between gap-2 px-2 py-1 font-semibold" data-progress-group>
                <span className="line-clamp-2 wrap-anywhere">{plainLabel(group.title)}</span>
                <span className="shrink-0 text-xs font-normal text-fg-muted">
                  {group.items.filter(item => item.approval.state === "approved").length} of {group.items.length} approved
                </span>
              </h3>
              {group.items.map(item => {
                const state = states.get(item.id);
                return <button key={item.id} type="button" data-progress-item={item.id} aria-describedby={heading + group.key}
                  ref={item.id === start ? focus : undefined} aria-current={item.id === current || undefined}
                  onClick={() => { setStart(undefined); onItem(item.id); }}
                  className="flex min-w-0 items-baseline justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-current:bg-selected">
                  <span className="wrap-anywhere">{plainLabel(item.title)}</span>
                  <span className="shrink-0 text-xs text-fg-muted">
                    <span className={state === "held" ? "text-warning" : state === "done" ? "text-success" : undefined}>
                      {standing(item)}
                    </span>
                  </span>
                </button>;
              })}
            </section>
          ))}
        </div>
        {onProgress && <Button data-guide-details variant="ghost"
          onClick={() => { setStart(undefined); onProgress(); }}>Review progress <ChevronRight className="ml-auto" aria-hidden /></Button>}
      </PopoverContent>
    </Popover>
  );
}
