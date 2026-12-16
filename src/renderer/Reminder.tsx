import { useState } from "react";
import { ArrowUpRight, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Truncate } from "@/components/ui/truncate";
import { Textarea } from "@/components/ui/textarea";
import type { ChainN, ItemView, Reminder, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { useReading } from "./readingState";

const reasons = {
  later: "Come back to this",
  ask: "Ask someone",
  waiting: "Waiting for an answer",
  feedback: "Waiting for a change",
} as const;
const prompts = {
  later: "What would you like to check?",
  ask: "Who can help? What do you need to know before you can approve this?",
  waiting: "Who are you waiting for, and what would settle it?",
  feedback: "What should you verify once the change lands?",
} as const;

export function reminderStatus(value: Reminder, review: ReviewView) {
  const n = value.chain;
  if (n === undefined) return reasons[value.reason];
  const thread = [...review.chains, ...review.itemChains].find((c) => c.n === n);
  if (!thread) return "Linked conversation unavailable";
  const status = { approved: "Resolved", waiting: "Reply received", working: "In progress", open: "Open" };
  return status[thread.state] + " · Message " + n;
}

export function ReminderBar({ review, item, onConversation }: {
  review: ReviewView; item: ItemView; onConversation?: (chain: ChainN) => void;
}) {
  const { reminders, save } = useReading();
  const current = reminders.get(item.id);
  const [draft, setDraft] = useState<Reminder | null>(null);
  const [saving, setSaving] = useState(false);
  const threads = draft?.reason === "feedback"
    ? [...review.chains, ...review.itemChains].filter((c) => c.entries.some((e) => e.kind === "request") || c.n === draft.chain)
    : [];
  const labels = new Map(threads.map((thread) => {
    const entry = thread.entries.findLast((e) => e.kind === "request");
    return [thread.n, "#" + thread.n + " · " + (entry ? plainProse(entry.text).slice(0, 100) : "Conversation")] as const;
  }));
  const update = async (reminder?: Reminder) => {
    setSaving(true);
    try {
      if (await save({ kind: "park", item: item.id, value: true, ...(reminder && { reminder }) })) setDraft(null);
    } finally { setSaving(false); }
  };
  const linked = current?.chain;
  return <>
    <div className="mb-1 flex items-center gap-2 text-xs" data-parked-reminder>
      <span className="font-medium text-warning">Parked</span>
      {current && <Truncate className="min-w-0 text-fg-muted">{reminderStatus(current, review) + (current.text && " · " + current.text)}</Truncate>}
      {linked !== undefined && onConversation && <Button size="xs" variant="ghost" onClick={() => onConversation(linked)} data-reminder-link>
        Open message <ArrowUpRight aria-hidden />
      </Button>}
      <Button size="xs" variant="ghost" data-reminder-open
        onClick={() => setDraft(current ?? { reason: "later", text: "" })}>
        {current ? <><Pencil aria-hidden />Edit reminder</> : "Add a reminder"}
      </Button>
    </div>
    <Dialog open={draft !== null} onOpenChange={(open) => { if (!open) setDraft(null); }}>
      <DialogContent size="form" data-reminder-form>
        <DialogHeader heading="Private reminder" />
        {draft && <DialogBody>
          <DialogDescription>{plainProse(item.content.title)}</DialogDescription>
          <Select items={reasons} value={draft.reason} onValueChange={(reason) => {
            if (reason !== null && reason !== draft.reason) setDraft({ reason, text: draft.text });
          }}>
            <SelectTrigger aria-label="Why this is parked" data-reminder-reason><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(reasons) as Reminder["reason"][]).map((r) =>
                <SelectItem value={r} key={r} data-reason={r}>{reasons[r]}</SelectItem>)}
            </SelectContent>
          </Select>
          {threads.length > 0 && <Select value={draft.chain ?? 0} items={{ 0: "No linked message", ...Object.fromEntries(labels) }}
            onValueChange={(n) => setDraft({ ...draft, chain: threads.find((t) => t.n === n)?.n })}>
            <SelectTrigger className="max-w-full" data-reminder-thread aria-label="Link to a change request"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={0}>No linked message</SelectItem>
              {threads.map((t) => <SelectItem key={t.n} value={t.n} data-link-chain={t.n}>{labels.get(t.n)}</SelectItem>)}
            </SelectContent>
          </Select>}
          <label className="grid gap-2 text-sm">{prompts[draft.reason]}
            <Textarea value={draft.text} maxLength={2000} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          </label>
          <p className="text-xs text-fg-muted">Only you can see this. Saving a reminder won’t send a message.</p>
        </DialogBody>}
        <DialogFooter>
          {current && <Button variant="ghost" className="mr-auto" disabled={saving} onClick={() => void update()}>Remove reminder</Button>}
          <Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
          <Button variant="accent" data-reminder-save disabled={saving || !draft}
            onClick={() => draft && void update({ ...draft, text: draft.text.trim() })}>Save reminder</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
