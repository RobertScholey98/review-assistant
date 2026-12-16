import { useContext, useState } from "react";
import { Copy, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { ChainAnchor, ReviewView } from "../../core/types";
import { ReadingContext } from "../readingState";
import { sendOnChord } from "../sendOnChord";
import { converse, seenIn, targetName, type Context } from "./conversation";
import type { Seen } from "../../core/learning/types";

export function FeedbackButton({ about, text, tip }: { about: ChainAnchor; text: string; tip?: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)} data-promote>Preview feedback</Button>
      {open && <Preview about={about} tip={tip} text={text} close={() => setOpen(false)} />}
    </>
  );
}

function Preview({ about, text, tip, host, seen, close }: {
  about: ChainAnchor; text: string; tip?: string | null; host?: Context; seen?: Seen; close: () => void;
}) {
  const copy = !host || host.review.ownership === "peer";
  const location = targetName(about) + (tip ? " · " + tip.slice(0, 8) : "");
  const [value, edit] = useState(copy ? location + "\n\n" + text : text);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, fail] = useState("");
  const promote = async (access: "read-only" | "change") => {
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
    } catch (error) {
      fail(error instanceof Error ? error.message : "Couldn’t prepare feedback.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent size="form" data-feedback-preview data-no-dive>
        <DialogHeader heading={copy ? "Preview feedback" : "Promote note to comment"} />
        <DialogBody>
          <DialogDescription>{copy ? "Only the text below will be copied. Nothing is posted." : "The assistant will receive this context and your edited message. Your private note stays unchanged."}</DialogDescription>
          {!copy && <div className="grid gap-1 text-fg-muted wrap-anywhere">
            <span>{location}</span>
            {"quote" in about && <blockquote className="border-l-2 border-border pl-3 whitespace-pre-wrap">{about.quote}</blockquote>}
          </div>}
          <Textarea autoFocus aria-label="Feedback text" rows={5} className="max-h-thumb" readOnly={busy} value={value} onChange={(e) => { edit(e.target.value); setCopied(false); }} data-feedback-text />
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
        </DialogBody>
        <DialogFooter>
          {!copy && <Button disabled={busy || !value.trim()} onClick={() => void promote("change")} data-add-pending>Add to pending</Button>}
          <Button variant="accent" disabled={busy || !value.trim()} onClick={() => void promote("read-only")} data-promote-confirm>
            {copy ? <><Copy />{copied ? "Copied" : "Copy feedback"}</> : "Ask read-only"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type NoteTarget = Exclude<ChainAnchor, { kind: "review" }>;

export function ItemNote({ host, about }: { host: Context; about: Extract<NoteTarget, { kind: "item" }> }) {
  const reading = useContext(ReadingContext);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="xs" onClick={() => setOpen(true)} disabled={!reading?.ready} data-item-note>
        <StickyNote />{reading?.notes.has(about.item) ? "View note" : "Note"}
      </Button>
      {open && <NoteDialog host={host} about={about} close={() => setOpen(false)} />}
    </>
  );
}

function contextLine(about: NoteTarget, review: ReviewView) {
  if (about.kind === "item") return "";
  const seen = seenIn(review);
  return targetName(about) + (seen ? " · " + seen.tip.slice(0, 8) : "") + "\n" + about.quote.split("\n").map((line) => "> " + line).join("\n") + "\n";
}

export function NoteDialog({ about, host, close }: { about: NoteTarget; host: Context; close: () => void }) {
  const reading = useContext(ReadingContext);
  const [seen] = useState(() => seenIn(host.review));
  const [source] = useState(() => contextLine(about, host.review));
  const [previous] = useState(() => reading?.notes.get(about.item) ?? "");
  const [value, edit] = useState(about.kind === "item" ? previous : "");
  const [busy, setBusy] = useState(false);
  const [preview, show] = useState(false);
  const [error, fail] = useState("");
  const save = async () => {
    if (!reading?.ready || busy || !value.trim()) return;
    if ((reading.notes.get(about.item) ?? "") !== previous) return fail("Your note changed. Reopen it before saving.");
    const next = source ? [previous, source + value.trim()].filter(Boolean).join("\n\n") : value.trim();
    setBusy(true);
    if (await reading.save({ kind: "note", item: about.item, value: next })) close();
    else fail("Couldn’t save your note. Try again.");
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent size="form" data-private-note data-no-dive>
        <DialogHeader heading="Private note" />
        <DialogBody>
          <DialogDescription>{source && previous ? "This adds to your item note. " : ""}Only you can see this. Saving sends nothing to the assistant or author.</DialogDescription>
          {source && <blockquote className="max-h-shot overflow-auto border-l-2 border-border pl-3 text-xs whitespace-pre-wrap text-fg-muted wrap-anywhere">{source}</blockquote>}
          <Textarea autoFocus aria-label="Private note" placeholder="What do you want to remember?" value={value} onChange={(e) => edit(e.target.value)} readOnly={busy} className="max-h-thumb" onKeyDown={(e) => sendOnChord(e, () => void save())} />
          {error && <p role="alert" className="text-danger">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy || !value.trim()} onClick={() => show(true)} data-promote-note>Preview promotion</Button>
          <Button variant="accent" disabled={!reading?.ready || busy || !value.trim()} onClick={() => void save()} data-save-note>Save note</Button>
        </DialogFooter>
        {preview && <Preview about={about} host={host} seen={seen} tip={seen?.tip} text={value} close={() => show(false)} />}
      </DialogContent>
    </Dialog>
  );
}
