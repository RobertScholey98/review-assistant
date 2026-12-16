import { ArrowLeft, ArrowRight, Bookmark, BookmarkCheck, Check, GraduationCap, MessageSquare, StickyNote } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { cn } from "cn";
import type { ChainN, ItemView, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { ReminderBar } from "./Reminder";
import { useReading } from "./readingState";
import type { Act } from "./Threads";

function Action({ label, shortcut, onClick, pressed, children }: { label: string; shortcut?: string; onClick: () => void; pressed?: boolean; children: ReactNode }) {
  return (
    <Hint label={label} shortcut={shortcut} side="top">
      <Button size="icon-xs" variant="ghost" onClick={onClick} aria-label={label} aria-pressed={pressed}>{children}</Button>
    </Hint>
  );
}

export function VerdictBar({ review, item, act, onPrevious, onNext, checkpoint, nextTitle, onComment, onLearn, onConversation, column }: {
  review: ReviewView;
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
  const approved = item.approval.state === "approved";
  const settled = review.review.settledAt !== null;
  const ApprovalHint = settled ? BlockedHint : Hint;
  const { notes, parked, save } = useReading();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const held = parked.has(item.id);
  const note = notes.get(item.id);
  return (
    <div className="@container shrink-0 border-t border-border bg-card px-3 py-3" data-verdict-bar>
      {held && <div className={cn("mx-auto max-w-sheet min-w-0", column.className)} style={column.style}>
        <ReminderBar item={item} review={review} onConversation={onConversation} />
      </div>}
      <div className={cn("mx-auto flex max-w-sheet min-w-0 flex-wrap items-center gap-1", column.className)} style={column.style}>
        <Button variant="ghost" size="icon-xs" aria-label="Previous item" disabled={!onPrevious} onClick={onPrevious ?? undefined} data-previous>
          <ArrowLeft aria-hidden />
        </Button>
        <Action label={held ? "Unpark" : "Park for later"} onClick={() => void save({ kind: "park", item: item.id, value: !held })} pressed={held}>
          {held ? <BookmarkCheck className="text-warning" /> : <Bookmark />}
        </Action>
        <Action label="Private note" onClick={() => setDraft(note ?? "")} pressed={!!note}><StickyNote /></Action>
        {!settled && <>
          <Action label="Learn from a selection" shortcut="D" onClick={onLearn}><GraduationCap /></Action>
          <Action label="Comment" shortcut="C" onClick={onComment}><MessageSquare /></Action>
        </>}
        <span className="ml-auto flex min-w-0 items-center gap-2">
          <ApprovalHint side="top" label={settled ? "This review is settled. Bring it back to change your verdict." : approved ? "Take back approval" : "Approve this item"} data-verdict-settled={settled || undefined}>
            <Button variant="outline" aria-label={approved ? "Undo approval" : "Approve item"} aria-pressed={approved} disabled={settled}
              onClick={() => void act({ kind: approved ? "unapprove" : "approve", item: item.id, expected: item.decisionToken })}
              {...(approved ? { "data-approved": "" } : { "data-approve": "" })}>
              <Check aria-hidden />
              <span className="@max-sm:sr-only">{approved ? "Approved" : "Approve"}</span>
            </Button>
          </ApprovalHint>
          <Hint label={checkpoint ? "Check progress before continuing" : nextTitle ?? "Return to review overview"} side="top" shortcut={!checkpoint && nextTitle ? "J" : undefined}>
            <Button variant="accent" onClick={onNext} data-next>
              {checkpoint ? "Checkpoint" : "Next"}
              {nextTitle && !checkpoint && <span className="hidden min-w-0 max-w-menu @pair:block"><Truncate>{`· ${nextTitle}`}</Truncate></span>}
              <ArrowRight aria-hidden />
            </Button>
          </Hint>
        </span>
      </div>
      <Dialog open={draft !== null} onOpenChange={(open) => { if (!open) setDraft(null); }}>
        <DialogContent size="form">
          <DialogHeader heading="Private note" />
          <DialogBody>
            <DialogDescription>{plainProse(item.content.title)}</DialogDescription>
            <Textarea autoFocus aria-label="Note" placeholder="What would you like to remember?" maxLength={16000} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} />
            <p className="text-xs text-fg-muted">Saved locally. Agents won’t receive this note.</p>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            <Button variant="accent" disabled={saving || (!note && !draft?.trim())} onClick={async () => {
              setSaving(true);
              if (await save({ kind: "note", item: item.id, value: draft?.trim() ?? "" })) setDraft(null);
              setSaving(false);
            }}>{note && !draft?.trim() ? "Remove note" : "Save note"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function VerdictBarSkeleton() {
  return <div className="h-12 shrink-0 border-t border-border bg-card" aria-hidden data-verdict-bar-loading />;
}
