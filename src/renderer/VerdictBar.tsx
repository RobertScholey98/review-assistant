import { ArrowLeft, ArrowRight, Bookmark, BookmarkCheck, Check, CircleHelp, MessageSquare, StickyNote } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { ActionBar } from "@/components/ui/action-bar";
import { Button } from "@/components/ui/button";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { cn } from "cn";
import type { ChainN, ItemView, ReviewView } from "../core/types";
import { approvalLabel } from "./document/coverage";
import { plainLabel } from "./navigation/copy";
import { NoteDialog } from "./feedback/Promotion";
import type { Context as NoteHost } from "./feedback/conversation";
import { useBusy } from "./hooks";
import { ReminderBar } from "./Reminder";
import { useReading } from "./readingState";
import type { Act } from "./api";

function Action({ label, text, shortcut, onClick, pressed, children, hint, ...attrs }: {
  label: string; text: string; shortcut?: string; onClick: () => void; pressed?: boolean; children: ReactNode;
  hint?: string;
  disabled?: boolean; "data-item-note"?: boolean; "data-learn-new"?: boolean;
}) {
  return (
    <Hint label={hint ?? label} shortcut={shortcut} side="top">
      <Button variant="ghost" onMouseDown={shortcut ? event => event.preventDefault() : undefined} onClick={onClick} aria-label={label} aria-description={hint} aria-keyshortcuts={shortcut} aria-pressed={pressed} data-reading-action {...attrs}>
        {children}<span>{text}</span>
      </Button>
    </Hint>
  );
}

export function VerdictBar({ review, noteHost, item, itemError, onRetry, act, onPrevious, onNext, checkpoint, nextTitle, onComment, onLearn, onConversation, column, position, visiting }: {
  visiting?: boolean;
  position?: number;
  itemError?: string | null;
  onRetry?: () => void;
  review: ReviewView;
  noteHost: NoteHost;
  item: ItemView;
  act: Act;
  onPrevious: (() => void) | null;
  onNext: () => void;
  checkpoint: boolean;
  nextTitle: string | null;
  onComment: () => void;
  onLearn: () => void;
  onConversation?: (chain: ChainN) => void;
  column: Pick<ComponentProps<"div">, "className" | "style">;
}) {
  const scopeId = useId();
  const { kind, changes, files } = approvalLabel(review, item);
  const unavailable = !!itemError || kind === "unknown";
  const approved = !unavailable && item.approval.state === "approved";
  const revisit = !unavailable && item.approval.state === "stale";
  const approveLabel = revisit ? "Approve again" : "Approve item";
  const approvalHint = unavailable ? "Approval needs the current item and a matching comparison. Reopen the item to check again."
    : approved ? "Reopen this item and keep the code decisions"
    : revisit ? "Review the current revision before approving"
    : kind === "explanation" ? "Approve the explanation and leave code approvals unchanged"
    : "Approve the explanation and only its matched code changes";
  const settled = review.review.settledAt !== null;
  const blocked = settled || unavailable;
  const ApprovalHint = blocked ? BlockedHint : Hint;
  const { notes, parked, reminders, ready, save } = useReading();
  const [deciding, decide] = useBusy();
  const [draft, setDraft] = useState<string | null>(null);
  const held = parked.has(item.id);
  const note = notes.get(item.id);
  const destination = nextTitle && plainLabel(nextTitle);
  const checkpointLabel = destination ? "Checkpoint" : "Final checkpoint";
  const nextHint = checkpoint
    ? destination ? "Check progress before " + destination : "Review progress at the final checkpoint"
    : "Continue without approving · " + (destination ?? "Overview");
  return (
    <div className="shrink-0 px-3 pt-1 pb-3" data-verdict-bar>
      <div className={cn("mx-auto max-w-sheet min-w-0", column.className)} style={column.style} data-verdict-column>
        <ActionBar label="Item actions">
          <ReminderBar item={item} review={review} onConversation={onConversation} />
          {itemError && <div className="mb-2 flex items-center gap-2 text-xs text-danger" role="alert">
            <span className="min-w-0 flex-1 wrap-anywhere">Couldn’t refresh this item. {itemError}</span>
            <Button size="xs" onClick={onRetry}>Try again</Button>
          </div>}
          <div className="flex min-w-0 items-center justify-center gap-2" data-verdict-controls>
            <div className="flex shrink-0 items-center gap-0.5" data-reading-actions>
              <Hint label="Previous item" shortcut="K" side="top">
                <Button variant="ghost" size="icon" aria-label="Previous item" aria-keyshortcuts="K" disabled={!onPrevious} onClick={onPrevious ?? undefined} data-previous>
                  <ArrowLeft aria-hidden />
                </Button>
              </Hint>
              <Action text={held ? "Unpark" : "Park"} label={held ? "Unpark" : "Park for later"} disabled={!ready} pressed={held}
                onClick={() => void save({ kind: "park", item: item.id, value: !held, previous: held && (reminders.get(item.id) ?? null) })}>
                {held ? <BookmarkCheck className="text-warning" /> : <Bookmark />}
              </Action>
              <Action text="Note" label="Private note" disabled={!ready} data-item-note onClick={() => setDraft(note ?? "")} pressed={!!note}><StickyNote /></Action>
              {!settled && <>
                <Action text="Learn" label="Learn about this item" hint="Ask for suggested questions about this item" data-learn-new onClick={onLearn}><CircleHelp /></Action>
                <Action text="Comment" label="Comment" shortcut="C" onClick={onComment}><MessageSquare /></Action>
              </>}
            </div>
            <span id={scopeId} className="min-w-0 text-center text-xs text-fg-muted tabular-nums" data-approval-scope>
              {position !== undefined && <>
                <span className="whitespace-nowrap" data-verdict-item={item.id}>Item {position + 1}</span>
                <span className="sr-only"> · {plainLabel(item.content.title)}</span>
                <span aria-hidden data-scope-divider> · </span>
              </>}
              {changes}{files && <span className="whitespace-nowrap"> · {files}</span>}
              {kind === "explanation" && <span className="sr-only"> · excludes code</span>}
            </span>
            <div className="grid shrink-0 gap-1.5" data-verdict-decisions>
              <ApprovalHint side="top" label={settled ? "This review is settled. Bring it back to change your verdict." : approvalHint} data-verdict-settled={settled || undefined} data-verdict-blocked={blocked || undefined}>
                <Button variant="outline" aria-describedby={scopeId} aria-label={unavailable ? "Item approval unavailable" : approved ? "Undo approval" : approveLabel} data-approve-again={revisit || undefined} aria-pressed={unavailable ? undefined : approved} disabled={blocked} aria-busy={deciding || undefined}
                  onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
                  onClick={event => {
                    if (blocked || deciding || event.detail > 1) return;
                    void decide(() => act({ kind: approved ? "unapprove" : "approve", item: item.id, expected: item.decisionToken }));
                  }}
                  {...(approved ? { "data-approved": "" } : { "data-approve": "" })}>
                  {unavailable ? <CircleHelp aria-hidden /> : !revisit && <Check aria-hidden />}
                  {approved ? "Approved" : revisit ? "Approve again" : "Approve"}
                </Button>
              </ApprovalHint>
              {!visiting && <Hint label={nextHint} side="top" shortcut="J">
                <Button variant="accent" onClick={onNext} aria-keyshortcuts="J" aria-description="Continue without approving" data-next>
                  <span data-next-title>
                    {checkpoint ? checkpointLabel : "Next"}
                    {destination && <span className="sr-only"> · {destination}</span>}
                  </span>
                  {(!checkpoint || destination) && <ArrowRight aria-hidden />}
                </Button>
              </Hint>}
            </div>
          </div>
        </ActionBar>
      </div>
      {(draft !== null && <NoteDialog about={{ kind: "item", item: item.id }} host={noteHost} close={() => setDraft(null)} />)}
    </div>
  );
}

export function VerdictBarSkeleton() {
  return <div className="h-16 shrink-0" aria-hidden data-verdict-bar-loading />;
}
