import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import type { ItemView, ReviewView, ThreadMode } from "../core/types";
import { Composer } from "./Composer";
import type { Act } from "./Threads";

/** How long the composer rests before what the user typed is kept on the server. */
const DRAFT_MS = 900;

export type VerdictHandle = {
  /** Puts `text` in the composer, after what is there, and the caret at its end. */
  ask(text: string): void;
  focus(): void;
};

/**
 * The bar at the foot of an item: the thread composer, then the verdict. Starting a thread is how the user says something
 * should change or asks a question; Approve says it shouldn't. A draft is kept on the server after a pause, since the
 * window's own storage is lost at each launch. The parent keys this by item, so each item starts from its own draft.
 * On a settled review the composer and the verdict are off, and Previous and Next still move.
 */
export function VerdictBar({
  ref,
  review,
  item,
  act,
  saveDraft,
  mode,
  onMode,
  onPrevious,
  onNext,
  onApproveNext,
  onStarted,
}: {
  ref: Ref<VerdictHandle>;
  review: ReviewView;
  item: ItemView;
  act: Act;
  /** Keeps the composer's words without a notice or a refetch. */
  saveDraft: (text: string) => void;
  mode: ThreadMode;
  onMode: (mode: ThreadMode) => void;
  /** Null at the review's first item. */
  onPrevious: (() => void) | null;
  /** Null at its last. */
  onNext: (() => void) | null;
  onApproveNext: () => void;
  /** A thread started, so the page can bring it into view. */
  onStarted: () => void;
}) {
  const [text, setText] = useState(item.draft);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(text);
  latest.current = text;
  const save = useRef(saveDraft);
  save.current = saveDraft;
  const kept = useRef(item.draft);

  const change = (next: string) => {
    setText(next);
    if (pending.current !== null) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = null;
      kept.current = next;
      save.current(next);
    }, DRAFT_MS);
  };
  // Leaving the item keeps what was typed since the last pause.
  useEffect(
    () => () => {
      if (pending.current === null) return;
      clearTimeout(pending.current);
      if (latest.current !== kept.current) save.current(latest.current);
    },
    [],
  );

  useImperativeHandle(ref, () => ({
    ask(added) {
      const next = latest.current.trim() === "" ? added : `${latest.current.replace(/\s+$/, "")}\n\n${added}`;
      change(next);
      requestAnimationFrame(() => {
        const el = field.current;
        if (el === null) return;
        el.focus();
        el.setSelectionRange(next.length, next.length);
      });
    },
    focus() {
      field.current?.focus();
    },
  }));

  const start = async () => {
    const message = text.trim();
    if (message === "" || busy) return;
    setBusy(true);
    if (pending.current !== null) {
      clearTimeout(pending.current);
      pending.current = null;
    }
    const started = await act({ kind: "start_thread", scope: { kind: "item", item: item.id }, message, mode });
    setBusy(false);
    if (!started) return;
    kept.current = "";
    setText("");
    onStarted();
  };

  const approved = item.approval.state === "approved";
  const settled = review.review.settledAt !== null;
  return (
    <div className="shrink-0 border-t border-border bg-card px-6 py-3" data-verdict-bar>
      {/* A container, so Previous and Next give up their words when the bar is narrow, as beside an open panel. */}
      <div className="@container mx-auto grid max-w-page min-w-0 gap-2">
        <Composer
          field={field}
          value={text}
          onChange={change}
          placeholder="Start a thread: say what should change, or ask a question"
          mode={mode}
          onMode={onMode}
          tip={review.review.tip}
          tipCheckout={review.tipCheckout}
          busy={busy}
          onSend={() => void start()}
          settled={settled}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-verdict-row>
          {onPrevious === null ? (
            <Button variant="ghost" disabled data-previous>
              <ArrowLeft data-icon="inline-start" aria-hidden />
              <span className="@max-md:sr-only">Previous</span>
            </Button>
          ) : (
            <Hint label="The item before this one" shortcut="K" side="top">
              <Button variant="ghost" onClick={onPrevious} data-previous>
                <ArrowLeft data-icon="inline-start" aria-hidden />
                <span className="@max-md:sr-only">Previous</span>
              </Button>
            </Hint>
          )}
          {onNext === null ? (
            <Button variant="ghost" disabled data-next>
              <span className="@max-md:sr-only">Next</span>
              <ArrowRight data-icon="inline-end" aria-hidden />
            </Button>
          ) : (
            <Hint label="The item after this one" shortcut="J" side="top">
              <Button variant="ghost" onClick={onNext} data-next>
                <span className="@max-md:sr-only">Next</span>
                <ArrowRight data-icon="inline-end" aria-hidden />
              </Button>
            </Hint>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {settled ? (
              <BlockedHint label="This review is settled. Bring it back to change your verdict." side="top" data-verdict-settled>
                {approved ? (
                  <Button disabled aria-pressed data-approved>
                    <Check data-icon="inline-start" aria-hidden />
                    Approved
                  </Button>
                ) : (
                  <Button disabled data-approve>
                    Approve
                  </Button>
                )}
              </BlockedHint>
            ) : approved ? (
              <>
                <Hint label="Take the approval back" side="top">
                  <Button aria-pressed onClick={() => void act({ kind: "unapprove", item: item.id })} data-approved>
                    <Check data-icon="inline-start" aria-hidden />
                    Approved
                  </Button>
                </Hint>
                <Hint label="Go to the next item you haven't reviewed" shortcut="N" side="top" align="end">
                  <Button variant="accent" onClick={onApproveNext} data-approve-next>
                    Next unreviewed
                    <ArrowRight data-icon="inline-end" aria-hidden />
                  </Button>
                </Hint>
              </>
            ) : (
              <>
                <Button onClick={() => void act({ kind: "approve", item: item.id })} data-approve>
                  {item.approval.state === "stale" ? "Approve as it is now" : "Approve"}
                </Button>
                <Hint label="Approve this item and go to the next you haven't reviewed" shortcut="A" side="top" align="end">
                  <Button variant="accent" onClick={onApproveNext} data-approve-next>
                    Approve and next
                    <ArrowRight data-icon="inline-end" aria-hidden />
                  </Button>
                </Hint>
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

/** The bar's place while an item loads, so the page doesn't jump when it arrives. */
export function VerdictBarSkeleton() {
  return (
    <div className="shrink-0 border-t border-border bg-card px-6 py-3" aria-hidden data-verdict-bar-loading>
      <div className="mx-auto grid max-w-page gap-2">
        <div className="h-7" />
        <div className="flex justify-end gap-2">
          <BlockedHint label="The item is loading" side="top">
            <Button disabled>Approve</Button>
          </BlockedHint>
        </div>
      </div>
    </div>
  );
}
