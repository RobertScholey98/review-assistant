import { useRef, useState } from "react";
import { ArrowUpRight, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Truncate } from "@/components/ui/truncate";
import { Textarea } from "@/components/ui/textarea";
import type { ChainN, ItemView, Reminder, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { removalUnsettled, useReading } from "./readingState";
import { useUnsaved } from "./closing";
import { replyText, targetName } from "./feedback/conversation";
import { reasons, reminderLink, reminderOptions, reminderStatus, type LinkedReminder } from "./feedback/reminders";
import { privateLabel } from "./navigation/copy";

export { reminderStatus };
const prompts = {
  later: "What would you like to check?",
  ask: "Who can help? What do you need to know before you can approve this?",
  waiting: "Who are you waiting for, and what would settle it?",
  feedback: "What should you verify once the change lands?",
} as const;

const same = (a: LinkedReminder | undefined, b: LinkedReminder | undefined) =>
  a?.reason === b?.reason && a?.text === b?.text && a?.chain === b?.chain && a?.seq === b?.seq;

/** The row of a parked item, and the form for its reminder. The form stays when the item is unparked elsewhere, since it may hold words. */
export function ReminderBar({ review, item, onConversation }: {
  review: ReviewView; item: ItemView; onConversation?: (chain: ChainN) => void;
}) {
  const { parked, reminders, save, ownSave } = useReading();
  const held = parked.has(item.id);
  const current = reminders.get(item.id);
  const field = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<LinkedReminder | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<"save" | "remove" | null>(null);
  /** What was stored when the form opened, or when the user was last told that it had changed. */
  const [seen, setSeen] = useState<{ held: boolean; reminder?: LinkedReminder }>({ held });
  const [elsewhere, setElsewhere] = useState("");
  // What the form opens with. Saving trims the words, so spaces around them are no change.
  const kept: LinkedReminder = current ?? { reason: "later", text: "" };
  useUnsaved(draft !== null && (draft.text.trim() !== kept.text.trim() || draft.reason !== kept.reason || draft.chain !== kept.chain || draft.seq !== kept.seq));
  const links = draft && (draft.reason === "feedback" || draft.reason === "waiting");
  const options = links ? reminderOptions(draft.reason, review, item.id) : [];
  const selected = draft && reminderLink(draft, review);
  const key = selected ? selected.chain.n + "/" + selected.question.seq : draft?.chain ? "missing" : "none";
  const update = async (reminder?: Reminder) => {
    setFailed(null);
    // A save whose answer never came can have been stored all the same. It is sent again, so that it has an answer.
    const stored = held && same(reminder, current);
    // Or what is stored is an earlier save of this page's own, with other words. Nobody else changed it then, and the
    // user saw those words as they wrote them, so the save names them as what was read.
    const saw = !stored && ownSave("park", item.id) ? { held, reminder: current } : seen;
    if (!stored && (saw.held !== held || !same(saw.reminder, current))) {
      setSeen({ held, reminder: current });
      return setElsewhere(!held ? "This item was unparked elsewhere. " + (reminder ? "Save again to park it with this reminder." : "Press again to park it with no reminder.")
        : "This reminder changed elsewhere. Press again to " + (reminder ? "replace it." : "remove it."));
    }
    setElsewhere("");
    setSaving(true);
    try {
      if (await save({ kind: "park", item: item.id, value: true, ...(reminder && { reminder }), previous: saw.held && (saw.reminder ?? null) })) {
        setDraft(null);
      } else setFailed(reminder ? "save" : "remove");
    } finally { setSaving(false); }
  };
  const linked = current && reminderLink(current, review);
  // A removal that had no answer is offered again, though the reminder may be gone by now. A close asks until it has one.
  const removable = !!current || failed === "remove" || removalUnsettled(review.review.id, item.id);
  return <>
    {held && <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-parked-reminder>
      <span className="font-medium text-warning">Parked</span>
      {current && <Truncate className="min-w-menu flex-1 text-fg-muted">{reminderStatus(current, review) + (current.text && " · " + current.text)}</Truncate>}
      {linked && onConversation && <Button size="xs" variant="ghost" onClick={() => onConversation(linked.chain.n)} data-reminder-link>
        {linked.chain.ask?.clarification?.question === linked.question.seq ? "Reply" : linked.reply ? "Open reply" : "Open message"} <ArrowUpRight aria-hidden />
      </Button>}
      <Button size="xs" variant="ghost" data-reminder-open
        onClick={() => { setFailed(null); setElsewhere(""); setSeen({ held, reminder: current }); setDraft(kept); }}>
        {current ? <><Pencil aria-hidden />Edit reminder</> : "Add a reminder"}
      </Button>
    </div>}
    <Dialog open={draft !== null} onOpenChange={(open) => { if (!open && !saving) setDraft(null); }}>
      <DialogContent size="form" data-reminder-form>
        <DialogHeader heading="Private reminder" />
        {draft && <DialogBody className="min-w-0 content-start gap-4">
          <DialogDescription className="font-medium wrap-anywhere">{plainProse(item.content.title)}</DialogDescription>
          <div className="grid min-w-0 gap-1.5">
            <span className="font-medium">Why this is parked</span>
            <Select disabled={saving} items={reasons} value={draft.reason} onValueChange={(reason) => {
              if (reason !== null && reason !== draft.reason) setDraft({ reason, text: draft.text });
            }}>
              <SelectTrigger className="w-full" aria-label="Why this is parked" data-reminder-reason><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(reasons) as Reminder["reason"][]).map((r) =>
                  <SelectItem value={r} key={r} data-reason={r}>{reasons[r]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {links && <div className="grid min-w-0 gap-1.5">
            <span className="text-sm font-medium">{draft.reason === "feedback" ? "Link a change request" : "Link a question"} <span className="font-normal text-fg-muted">(optional)</span></span>
            {options.length || draft.chain ? <Select disabled={saving} value={key}
              items={{ none: "No linked message", missing: "Unavailable conversation", ...Object.fromEntries(options.map((o) => [o.key, o.label])) }}
              onValueChange={(key) => {
                const option = options.find((o) => o.key === key);
                setDraft({ ...draft, chain: option?.chain, seq: option?.seq });
              }}>
              <SelectTrigger className="w-full min-w-0 max-w-full" data-reminder-thread aria-label={draft.reason === "feedback" ? "Link to a change request" : "Link to a question"}>
                <SelectValue className="min-w-0" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No linked message</SelectItem>
                {options.map((option) => <SelectItem key={option.key} value={option.key} data-link-chain={option.chain} data-link-seq={option.seq}>
                  <span className="wrap-anywhere">{option.label}</span>
                </SelectItem>)}
              </SelectContent>
            </Select> : <p className="text-xs text-fg-muted">No matching messages yet. You can add a link later.</p>}
            {selected && <div className="grid max-h-path min-w-0 gap-1 overflow-auto text-sm wrap-anywhere" data-reminder-context>
              <span className="font-medium">{selected.status}</span>
              <span>{selected.question.text}</span>
              {selected.reply && <span className="text-fg-muted">{privateLabel(replyText(selected.reply.text, selected.recovered))}</span>}
              <details className="min-w-0 text-xs text-fg-muted" data-reminder-origin>
                <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                  {targetName(selected.chain.anchor, review)}{selected.chain.origin?.tip && " · " + selected.chain.origin.tip.slice(0, 8)}
                </summary>
                <div className="grid gap-1 pt-1">
                  <span>Comment {selected.chain.n} · Entry {selected.question.seq}</span>
                  {selected.chain.origin?.tip && <span>Revision <span className="font-mono">{selected.chain.origin.tip}</span></span>}
                  {selected.chain.origin?.base && <span>Base <span className="font-mono">{selected.chain.origin.base}</span></span>}
                </div>
              </details>
            </div>}
          </div>}
          <label className="grid min-w-0 gap-1.5 text-sm">{prompts[draft.reason]}
            <Textarea ref={field} className="max-h-thumb min-h-shot" readOnly={saving} value={draft.text} maxLength={2000} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          </label>
          {draft.reason === "ask" && !draft.text && <Button className="justify-self-start" size="xs" variant="ghost" onClick={() => {
            setDraft({ ...draft, text: ("What should I check about “" + plainProse(item.content.title) + "” before approving?").slice(0, 2000) });
            field.current?.focus();
          }}>Start with a question</Button>}
          {failed && <p role="alert" className="text-danger">{failed === "save" ? "Couldn’t save. Your reminder is still here. Try again." : "Couldn’t confirm that the reminder was removed. Try again."}</p>}
          {elsewhere && <p role="alert" className="text-danger">{elsewhere}</p>}
          <p className="text-xs text-fg-muted">This reminder stays private. Saving sends nothing.</p>
        </DialogBody>}
        <DialogFooter>
          <div className="flex w-full min-w-0 flex-wrap justify-end gap-1.5">
            {removable && <Button variant="ghost" className="mr-auto" disabled={saving} onClick={() => void update()} data-reminder-remove>Remove reminder</Button>}
            <Button variant="ghost" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
            <Button variant="accent" data-reminder-save disabled={saving || !draft}
              onClick={() => draft && void update({ ...draft, text: draft.text.trim() })}>Save reminder</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
