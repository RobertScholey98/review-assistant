import { useContext, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Copy, MessageSquare, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Hint } from "@/components/ui/tooltip";
import { Textarea } from "@/components/ui/textarea";
import { useUnsaved } from "../closing";
import type { ChainAnchor, ItemAnchor, ReviewView } from "../../core/types";
import type { Seen } from "../../core/learning/types";
import { cn } from "cn";
import { composerField, composerSurface } from "./Composer";
import { useCardDialog } from "./MarginDialogs";
import { ReadingContext } from "../readingState";
import { sendOnChord } from "../sendOnChord";
import { converse, seenIn, sendingOf, targetName, type Context, type Sending } from "./conversation";
import { comparisonLabel } from "./evidence";
import { noteAt, noteMark, savedNotes, type Note } from "./notes";
import { copyText } from "../panes/windows";

export type NoteHost = Context;

function PreviewButton({ copy, open, disabled, note }: { copy: boolean; open: () => void; disabled?: boolean; note?: boolean }) {
  const hint = copy ? "Edit a copy for the clipboard. Nothing is posted."
    : "Review what to share before asking a question or adding a pending change.";
  return <Hint label={hint} side="top" hoverOnly={note}>
    <Button variant="ghost" size={note ? "default" : "xs"} aria-description={hint} aria-haspopup="dialog" disabled={disabled}
      onClick={open} data-promote={note ? undefined : true} data-promote-note={note || undefined}>
      {copy ? <Copy aria-hidden /> : <MessageSquare aria-hidden />}Preview feedback
    </Button>
  </Hint>;
}

/**
 * The words of a preview: what it opened with, what it says now, and whether that is what was last copied. `sending`
 * is the send they last went out as, kept until it is answered, so that the same words sent again are the same comment.
 */
type Sharing = { opened: string; value: string; copied: boolean; sending?: Sending };
/** A copy starts with where it is from. That line is the app's, so on its own it is nothing to lose. */
function sharing(about: ChainAnchor, text: string, tip: string | null | undefined, review: ReviewView, copy: boolean): Sharing {
  const location = targetName(about, review) + (tip ? " · " + tip.slice(0, 8) : "");
  const opened = text && copy ? location + "\n\n" + text : text;
  return { opened, value: opened, copied: false };
}
/** Whether closing the app would lose it. Copied text is delivered, until it is edited again. */
const unsent = (draft: Sharing | undefined) => !!draft && draft.value !== draft.opened && !draft.copied;

/** A preview opened from a card. It is inside no other dialog, so it holds its own words. */
function CopyPreview({ text, tip, ...props }: { about: ChainAnchor; text: string; tip?: string | null; review: ReviewView; close: () => void }) {
  const [draft, share] = useState<Sharing | undefined>(() => sharing(props.about, text, tip, props.review, true));
  useUnsaved(unsent(draft));
  return draft && <Preview {...props} draft={draft} share={share} />;
}

export function FeedbackButton(props: { about: ChainAnchor; text: string; tip?: string | null; review: ReviewView }) {
  const { show, dialog } = useCardDialog(close => <CopyPreview {...props} close={close} />);
  return (
    <>
      <PreviewButton copy open={show} />
      {dialog}
    </>
  );
}

function Source({ about, review, seen }: { about: ChainAnchor; review: ReviewView; seen?: Seen }) {
  const git = review.git;
  const latest = git.kind === "ok" && seen && (seen.tip !== git.tipSha || (seen.base !== null && seen.base !== git.mergeBase));
  return <div className="grid min-w-0 gap-1.5 text-sm wrap-anywhere">
    <span className="font-medium">{targetName(about, review)}</span>
    {"quote" in about && <blockquote className="max-h-path overflow-auto pl-3 text-fg-muted whitespace-pre-wrap">{about.quote}</blockquote>}
    {seen && <details className="min-w-0 text-xs text-fg-muted">
      <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
        {comparisonLabel(seen, git)} · Revision <span className="font-mono">{seen.tip.slice(0, 8)}</span>
        {seen.base && <> · Base <span className="font-mono">{seen.base.slice(0, 8)}</span></>}
      </summary>
      <div className="grid gap-1 pt-1.5">
        <span>Revision <span className="font-mono">{seen.tip}</span></span>
        {seen.base && <span>Base <span className="font-mono">{seen.base}</span></span>}
        {latest && <><span>Latest <span className="font-mono">{git.tipSha}</span></span>
          <span>Latest base <span className="font-mono">{git.mergeBase}</span></span></>}
      </div>
    </details>}
  </div>;
}

/** Its words belong to whoever opened it: everything inside a dialog is mounted again when the dialog moves to another window. */
function Preview({ about, review, host, seen, close, draft, share }: {
  about: ChainAnchor; review: ReviewView; host?: Context; seen?: Seen; close: () => void; draft: Sharing; share: Dispatch<SetStateAction<Sharing | undefined>>;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const copy = !host || review.ownership === "peer";
  const { value, copied } = draft;
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const promote = async (access: "read-only" | "change") => {
    if (busy || !value.trim()) return;
    field.current?.focus({ preventScroll: true });
    setBusy(true);
    fail("");
    try {
      if (copy) {
        await copyText(value);
        share(now => now && { ...now, copied: now.value === value });
      } else {
        // Kept with the words, since the preview is drawn anew when its dialog goes to another window.
        const sending = sendingOf(draft.sending, value.trim(), access);
        share(now => now && { ...now, sending });
        const result = await converse(host, about, sending.words, { access, now: false, seen, operation: sending.operation });
        if (!("refused" in result)) close();
        else {
          // A refusal of the words as they stand is an answer, so sending them again is a new send.
          if (result.refused.rejected) share(now => now && { ...now, sending: undefined });
          fail(result.refused.why);
        }
      }
    } catch {
      fail(copy ? "Couldn’t copy feedback. Select and copy the text manually." : "Couldn’t confirm delivery. Check the conversation before trying again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent size="form" initialFocus={field} data-feedback-preview data-no-dive>
        <DialogHeader heading="Preview feedback" />
        <DialogBody className="min-w-0 content-start gap-4">
          <DialogDescription className="text-fg-muted">{copy ? "Copy feedback puts only the edited text on your clipboard. Nothing is posted." :
            "Only the source below and your edited message go into the comment. Your private note stays unchanged."}</DialogDescription>
          {!copy && <div data-feedback-source><Source about={about} review={review} seen={seen} /></div>}
          <label className={composerSurface}>
            <span className="px-1 text-xs font-medium text-fg-muted">{copy ? "Text to copy" : "Message to share"}</span>
            <Textarea ref={field} aria-label="Feedback text" rows={5} className={cn(composerField, "max-h-thumb min-h-shot")} readOnly={busy} value={value}
              onChange={(e) => share({ ...draft, value: e.target.value, copied: false })} data-feedback-text />
          </label>
          {!copy && <div className="grid gap-1.5 text-sm text-fg-muted">
            <p><strong className="font-medium text-fg">Ask read-only</strong> starts a private question now. Sending a change request here later shares the conversation with the writer.</p>
            <p><strong className="font-medium text-fg">Add to pending</strong> saves a change request. The writer receives it when you send the batch.</p>
          </div>}
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <div className="flex w-full min-w-0 flex-wrap justify-end gap-2">
            <Button variant="ghost" className="mr-auto" disabled={busy} onClick={close}>{copied ? "Done" : "Cancel"}</Button>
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

/** Whether two readings of an item's notes hold the same words about the same places. The order of a note's fields says nothing. */
export function sameNotes(a: readonly Note[], b: readonly Note[]): boolean {
  const flat = (notes: readonly Note[]) => JSON.stringify(notes, (_name, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1))) : value);
  return flat(a) === flat(b);
}

export function NoteDialog({ about, host, close, selected }: { about: ItemAnchor; host: Context; close: () => void; selected?: Note }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const reading = useContext(ReadingContext);
  const { review } = host;
  const { item } = about;
  const [previous] = useState(() => reading?.notes.get(item) ?? "");
  const [stored] = useState(() => reading?.noteSources?.get(item) ?? []);
  const [notes] = useState(() => savedNotes(item, previous, stored));
  const [fresh] = useState<Note>(() => ({ about, seen: seenIn(review), text: "" }));
  const [index, choose] = useState(() => {
    // Opening from Status can target the second note on the same words,
    // including a note written on an earlier commit.
    const found = selected ? notes.indexOf(selected) : -1;
    return found >= 0 ? found : noteAt(notes, about, fresh.seen);
  });
  const note = notes[index] ?? fresh;
  const [value, edit] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const [preview, show] = useState<Sharing>();
  const [discard, confirmDiscard] = useState(false);
  const [error, fail] = useState("");
  const dirty = value !== note.text;
  const remove = !!notes[index] && !value.trim();
  const legacy = !!notes[index] && !note.seen;
  const canSave = reading?.ready && !busy && dirty && (remove || !!value.trim());
  // Until they are saved or sent these words are nowhere but here, so closing the app asks first.
  useUnsaved(dirty || unsent(preview));
  const save = async () => {
    if (!canSave) return;
    let mark = { ...noteMark(item, previous, notes, index, { ...note, text: value }), previousNotes: stored };
    const held = { words: reading.notes.get(item) ?? "", sources: reading.noteSources?.get(item) ?? [] };
    // The same words can come to be split between other notes, or to be about another place.
    const holds = (words: string, sources: readonly Note[]) => held.words === words && sameNotes(held.sources, sources);
    // A save whose answer never came can have been stored all the same. It is sent again, so that it has an answer.
    if (!holds(previous, stored) && !holds(mark.value, mark.notes ?? [])) {
      // Or what is stored is an earlier save of this dialog's own, with other words. Nobody else changed the notes
      // then, and the user saw those words as they wrote them, so the save names them as what was read.
      if (!reading.ownSave("note", item)) return fail("Your notes changed elsewhere. Copy your edits before reopening.");
      mark = { ...mark, previous: held.words, previousNotes: held.sources };
    }
    if (mark.value.length > 16000) return fail("This item can hold 16,000 characters of notes. Shorten this note before saving.");
    setBusy(true);
    try {
      if (await reading.save(mark)) close();
      // The notice says why. It can be that nothing answered, so this names no other window.
      else fail("Couldn’t save. Your edits are still here.");
    } finally {
      setBusy(false);
    }
  };
  const select = (i: number) => {
    choose(i);
    edit(notes[i]?.text ?? "");
    fail("");
  };
  const labels = notes.map((n) => n.text.replace(/\s+/g, " ").slice(0, 90));
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) dirty ? confirmDiscard(true) : close(); }}>
      <DialogContent size="form" initialFocus={field} data-private-note data-no-dive>
        <DialogHeader heading="Private note" />
        <DialogBody className="min-w-0 content-start gap-4">
          <DialogDescription className="text-fg-muted">Only you can see saved notes.{!review.review.settledAt && !legacy && " Preview feedback lets you edit a copy."}</DialogDescription>
          {!!notes.length && <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Select disabled={dirty || busy} items={Object.fromEntries([...labels, "New note"].map((label, i) => [i, label]))}
              value={index} onValueChange={(i) => { if (i !== null) select(i); }}>
              <SelectTrigger className="min-w-0 flex-1" aria-label="Notes on this item" data-note-picker><SelectValue className="min-w-0" /></SelectTrigger>
              <SelectContent>
                {labels.map((label, i) => <SelectItem value={i} key={i} data-note-index={i}><span className="wrap-anywhere">{label}</span></SelectItem>)}
                <SelectItem value={notes.length}>New note</SelectItem>
              </SelectContent>
            </Select>
            {notes[index] && <Button size="xs" variant="ghost" disabled={busy || dirty} onClick={() => { select(notes.length); field.current?.focus(); }} data-note-new><Plus />New note</Button>}
          </div>}
          <div data-note-source><Source about={note.about} seen={note.seen} review={review} /></div>
          {legacy && <p className="text-xs text-warning">This note has no recorded revision and may include several selections. The preview starts blank so you can choose what to share.</p>}
          <div className={composerSurface}>
            <Textarea autoFocus ref={field} aria-label="Note" placeholder="What do you want to remember?" value={value} onChange={(e) => { edit(e.target.value); fail(""); confirmDiscard(false); }}
              readOnly={busy} className={cn(composerField, "max-h-thumb min-h-shot")} maxLength={16000} onKeyDown={(e) => { if (!remove && !e.nativeEvent.isComposing) sendOnChord(e, () => void save()); }} />
          </div>
          {error && <p role="alert" className="text-danger">{error}</p>}
          {discard && <p role="alert" className="text-sm text-warning">Discard your unsaved edits?</p>}
        </DialogBody>
        <DialogFooter>
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
            {discard ? <>
              <Button autoFocus variant="ghost" onClick={() => { confirmDiscard(false); field.current?.focus(); }}>Keep editing</Button>
              <Button variant="destructive" onClick={close}>Discard edits</Button>
            </> : <>
              {!review.review.settledAt && <PreviewButton note copy={(review.ownership === "peer")}
                disabled={busy || !value.trim()} open={() => show(sharing(note.about, legacy ? "" : value, note.seen?.tip, review, review.ownership === "peer"))} />}
              <Button variant={remove ? "destructive" : "accent"} aria-keyshortcuts={remove ? undefined : "Control+Enter Meta+Enter"} disabled={!canSave} onClick={() => void save()} data-save-note>{remove ? "Remove note" : "Save note"}</Button>
            </>}
          </div>
        </DialogFooter>
        {preview && <Preview about={note.about} review={review} host={host} seen={note.seen} draft={preview} share={show} close={() => show(undefined)} />}
      </DialogContent>
    </Dialog>
  );
}
