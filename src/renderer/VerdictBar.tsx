import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { cn } from "cn";
import type { ItemView, ReviewView } from "../core/types";
import type { Act } from "./Threads";

/**
 * The bar at the foot of an item: Previous and Next, and the verdict. What should change is said in the Comments box at
 * the foot of the item's content. On a settled review the verdict is off, and Previous and Next still move.
 */
export function VerdictBar({
  review,
  item,
  act,
  onPrevious,
  onNext,
  onApproveNext,
  column,
}: {
  review: ReviewView;
  item: ItemView;
  act: Act;
  /** Null at the review's first item. */
  onPrevious: (() => void) | null;
  /** Null at its last. */
  onNext: (() => void) | null;
  onApproveNext: () => void;
  /** The classes and style that keep the bar's column level with the page while the page moves for the margin. */
  column: Pick<ComponentProps<"div">, "className" | "style">;
}) {
  const approved = item.approval.state === "approved";
  const settled = review.review.settledAt !== null;
  return (
    <div className="shrink-0 border-t border-border bg-card px-6 py-3" data-verdict-bar>
      {/* A container, so Previous and Next give up their words when the bar is narrow, as beside an open panel. */}
      <div className={cn("@container mx-auto flex max-w-page min-w-0 flex-wrap items-center gap-2", column.className)} style={column.style}>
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
  );
}

/** The bar's place while an item loads, so the page doesn't jump when it arrives. */
export function VerdictBarSkeleton() {
  return (
    <div className="shrink-0 border-t border-border bg-card px-6 py-3" aria-hidden data-verdict-bar-loading>
      <div className="mx-auto flex max-w-page justify-end gap-2">
        <BlockedHint label="The item is loading" side="top">
          <Button disabled>Approve</Button>
        </BlockedHint>
      </div>
    </div>
  );
}
