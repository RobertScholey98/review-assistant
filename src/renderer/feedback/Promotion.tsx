import { useContext, useState } from "react";
import { Copy, Plus, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ChainAnchor, ItemAnchor, ItemId, ReviewView } from "../../core/types";
import type { Seen } from "../../core/learning/types";
import { ReadingContext } from "../readingState";
import { sendOnChord } from "../sendOnChord";
import { converse, seenIn, targetName, type Context } from "./conversation";
import { comparisonLabel } from "./evidence";
import { noteMark, savedNotes, type Note } from "./notes";

export type NoteHost = Context;

export function FeedbackButton({ about, text, tip, review }: { about: ChainAnchor; text: string; tip?: string | null; review: ReviewView }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)} data-promote>Preview feedback</Button>
      {open && <Preview about={about} review={review} tip={tip} text={text} close={() => setOpen(false)} />}
    </>
  );
}

function Source({ about, review, seen }: { about: ChainAnchor; review: ReviewView; seen?: Seen }) {
  return <div className="grid min-w-0 gap-1 text-xs text-fg-muted wrap-anywhere">
    <span className="font-medium text-fg">{targetName(about, review)}</span>
    {seen && <span>Revision <span className="font-mono">{seen.tip.slice(0, 8)}</span>
      {seen.base && <> · Base <span className="font-mono">{seen.base.slice(0, 8)}</span></>} · {comparisonLabel(seen, review.git)}</span>}
    {"quote" in about && <blockquote className="max-h-shot overflow-auto border-l-2 border-border-strong pl-3 whitespace-pre-wrap">{about.quote}</blockquote>}
  </div>;
}

function Preview({ about, text, tip, review, host, seen, close }: {
  about: ChainAnchor; text: string; tip?: string | null; review: ReviewView; host?: Context; seen?: Seen; close: () => void;
}) {
  const copy = !host || review.ownership === "peer" || !review.privateRuntime;
  const location = targetName(about, review) + (tip ? " · " + tip.slice(0, 8) : "");
  const [value, edit] = useState(text && copy ? location + "\n\n" + text : text);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, fail] = useState("");
  const promote = async (access: "read-only" | "change") => {
    if (busy || !value.trim()) return;
    setBusy(true);
    fail("");
    try {
      if (copy) {
        await navigator.clipboard.writeText(value);
        setCopied(true);
      } else {
        const result = await converse(host, about, value.trim(), { access, now: false, seen });
        if ("refused" in result) fail(result.refused.why);
        else close();
      }
    } catch {
      fail(copy ? "Couldn’t copy feedback. Select and copy the text manually." : "Couldn’t confirm delivery. Check Messages before trying again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent size="form" data-feedback-preview data-no-dive>
        <DialogHeader heading={copy ? "Preview feedback" : "Share as a comment"} />
        <DialogBody>
          <DialogDescription>{copy ? "Only the text below will be copied. Nothing is posted." :
            "Only this source and your edited message will become a new comment. Your private notes stay unchanged."}</DialogDescription>
          {!copy && <div data-feedback-source><Source about={about} review={review} seen={seen} /></div>}
          <label className="grid min-w-0 gap-1.5">{copy ? "Text to copy" : "Message to share"}
            <Textarea autoFocus aria-label="Feedback text" rows={5} className="max-h-thumb" readOnly={busy} value={value}
              onChange={(e) => { edit(e.target.value); setCopied(false); }} data-feedback-text />
          </label>
          {!copy && <p className="text-xs text-fg-muted">Ask read-only sends this to the assistant now. Add to pending saves a change request for the agent who will make the fix when you send changes.</p>}
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            {!copy && <Button disabled={busy || !value.trim()} onClick={() => void promote("change")} data-add-pending>Add to pending</Button>}
            <Button variant="accent" disabled={busy || !value.trim()} onClick={() => void promote("read-only")} data-promote-confirm>
              {copy ? <><Copy />{copied ? "Copied" : "Copy feedback"}</> : "Ask read-only"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ItemNote({ host, about }: { host: Context; about: Extract<ItemAnchor, { kind: "item" }> }) {
  const reading = useContext(ReadingContext);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="xs" onClick={() => setOpen(true)} disabled={!reading?.ready} data-item-note>
        <StickyNote />{reading?.notes.has(about.item) ? "View notes" : "Note"}
      </Button>
      {open && <NoteDialog host={host} about={about} close={() => setOpen(false)} />}
    </>
  );
}

export function NoteDialog({ about, host, close }: { about: ItemAnchor; host: Context; close: () => void }) {
  const reading: (React.ContextType<typeof ReadingContext> & { noteSources?: Map<ItemId, readonly Note[]> }) | null = useContext(ReadingContext);
  const { review } = host;
  const { item } = about;
  const [previous] = useState(() => reading?.notes.get(item) ?? "");
  const [notes] = useState(() => savedNotes(item, previous, reading?.noteSources?.get(item)));
  const [fresh, newNote] = useState<Note>(() => ({ about, seen: seenIn(review), text: "" }));
  const [index, choose] = useState(about.kind === "item" ? 0 : notes.length);
  const note = notes[index] ?? fresh;
  const [value, edit] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const [preview, show] = useState(false);
  const [discard, confirmDiscard] = useState(false);
  const [error, fail] = useState("");
  const dirty = value !== note.text;
  const remove = !!notes[index] && !value.trim();
  const legacy = !!notes[index] && !note.seen;
  const canSave = reading?.ready && !busy && dirty && (remove || !!value.trim());
  const save = async () => {
    if (!canSave) return;
    if ((reading.notes.get(item) ?? "") !== previous) return fail("Your notes changed elsewhere. Copy your edits before reopening.");
    const mark = noteMark(item, previous, notes, index, { ...note, text: value });
    if (mark.value.length > 16000) return fail("This item can hold 16,000 characters of notes. Shorten this note before saving.");
    setBusy(true);
    try {
      if (await reading.save(mark)) close();
      else fail("Couldn’t save. Your edits are still here. Check for changes in another window.");
    } finally { setBusy(false); }
  };
  const select = (i: number) => {
    choose(i);
    edit(notes[i]?.text ?? "");
    fail("");
  };
  const labels = notes.map((n) => n.text.replace(/\s+/g, " ").slice(0, 90));
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) dirty ? confirmDiscard(true) : close(); }}>
      <DialogContent size="form" data-private-note data-no-dive>
        <DialogHeader heading="Private note" />
        <DialogBody>
          <DialogDescription>Only you can see this. Saving sends nothing to the assistant or author.</DialogDescription>
          {!!notes.length && <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Select disabled={dirty || busy} items={Object.fromEntries([...labels, "New note"].map((label, i) => [i, label]))}
              value={index} onValueChange={(i) => { if (i !== null) select(i); }}>
              <SelectTrigger className="min-w-0 flex-1" aria-label="Notes on this item" data-note-picker><SelectValue className="min-w-0" /></SelectTrigger>
              <SelectContent>
                {labels.map((label, i) => <SelectItem value={i} key={i} data-note-index={i}><span className="wrap-anywhere">{label}</span></SelectItem>)}
                {!notes[index] && <SelectItem value={notes.length}>New note</SelectItem>}
              </SelectContent>
            </Select>
            {notes[index] && <Button size="xs" variant="ghost" disabled={busy || dirty} onClick={() => {
              newNote({ about: { kind: "item", item }, seen: seenIn(review), text: "" });
              select(notes.length);
            }} data-note-new><Plus />New note</Button>}
          </div>}
          <div data-note-source><Source about={note.about} seen={note.seen} review={review} /></div>
          {legacy && <p className="text-xs text-warning">This note has no recorded revision and may include several selections. The preview starts blank so you can choose what to share.</p>}
          <Textarea autoFocus aria-label="Note" placeholder="What do you want to remember?" value={value} onChange={(e) => { edit(e.target.value); fail(""); confirmDiscard(false); }}
            readOnly={busy} className="max-h-thumb" maxLength={16000} onKeyDown={(e) => { if (!remove && !e.nativeEvent.isComposing) sendOnChord(e, () => void save()); }} />
          {error && <p role="alert" className="text-danger">{error}</p>}
          {discard && <p role="alert" className="text-sm text-warning">Discard your unsaved edits?</p>}
        </DialogBody>
        <DialogFooter>
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            {discard ? <>
              <Button variant="ghost" onClick={() => confirmDiscard(false)}>Keep editing</Button>
              <Button variant="destructive" onClick={close}>Discard edits</Button>
            </> : <>
              {!review.review.settledAt && <Button variant="ghost" disabled={busy || !value.trim()} onClick={() => show(true)} data-promote-note>Preview feedback</Button>}
              <Button variant={remove ? "destructive" : "accent"} disabled={!canSave} onClick={() => void save()} data-save-note>{remove ? "Remove note" : "Save note"}</Button>
            </>}
          </div>
        </DialogFooter>
        {preview && <Preview about={note.about} review={review} host={host} seen={note.seen} tip={note.seen?.tip} text={legacy ? "" : value} close={() => show(false)} />}
      </DialogContent>
    </Dialog>
  );
}
