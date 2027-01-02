import { Fragment, createContext, useContext, useRef, useState } from "react";
import { cn } from "cn";
import { Code } from "@/components/ui/kbd";
import { proseSpans } from "../../core/voice";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogDescription } from "@/components/ui/dialog";
import type { AppSettings } from "../../core/prefs";
import type { Insight } from "../../core/reading";
import type { Api } from "../api";
import type { ItemView, ReviewView } from "../../core/types";
import { Prose } from "../page";
import { composerField, composerSurface } from "../feedback/Composer";
import { useAdvice } from "./advice";
import { useUnsaved } from "../closing";
import { pickedAt, type Picked } from "../workspace/stored";

type Preferences = { settings: AppSettings; save: (patch: Partial<AppSettings>) => Promise<boolean> };
export const ReadingPreferences = createContext<Preferences | null>(null);

// These are editable preferences. Keep the literal delimiters in a selection copied from Settings.
function SavedText({ text }: { text: string }) {
  return proseSpans(text).map((part, i) => part.code ? (
    <Fragment key={i}>
      <span aria-hidden className="sr-only">{"`"}</span>
      <Code>{part.text}</Code>
      <span aria-hidden className="sr-only">{"`"}</span>
    </Fragment>
  ) : part.text);
}

export function Remembered({ entries, update }: { entries: readonly Insight[]; update: (entries: Insight[]) => void }) {
  const [editing, edit] = useState<Picked<Insight>>();
  const [words, write] = useState("");
  // The field shows only while its entry is still in the list. A save of any entry brings the list back from the host
  // as new objects, so the entry is found by what it says.
  const at = editing ? pickedAt(entries, editing) : -1;
  useUnsaved(at !== -1 && words !== entries[at]!.text);
  return <div className="mt-3 grid gap-3">
    {entries.length === 0 && <p className="text-sm text-fg-muted">Select text in a review to give feedback.</p>}
    {entries.map((entry, n) => <div key={entries.length - 1 - n} className="grid gap-1 border-t border-border pt-3">
      <span className="text-xs text-fg-muted wrap-anywhere">{entry.scope === "project" ? "Project knowledge" : "Writing preference"} · {entry.source}</span>
      {n === at ? <><Textarea autoFocus maxLength={600} aria-label="Correction" value={words} onChange={e => write(e.target.value)} />
        <div><Button size="xs" disabled={!words.trim()} onClick={() => {update(entries.map((x, m) => m === n ? {...entry, at: Date.now(), text: words.trim()} : x)); edit(undefined);}}>Save</Button>
        <Button size="xs" variant="ghost" onClick={() => edit(undefined)}>Cancel</Button></div></>
        : <><p className="text-sm wrap-anywhere"><SavedText text={entry.text} /></p><div>
        <Button size="xs" variant="ghost" onClick={() => {edit({ value: entry, at: n }); write(entry.text);}}>Edit</Button>
        <Button size="xs" variant="ghost" onClick={() => update(entries.filter((_x, m) => m !== n))}>Forget</Button></div></>}
    </div>).toReversed()}
  </div>;
}

export type Reaction = { quote: string; vote?: "up" | "down"; knowledge?: string };
export function Feedback({ api, review, item, reaction, close, onSave }: {
  api: Api; review: ReviewView; item: ItemView; reaction: Reaction; close: () => void; onSave: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const prefs = useContext(ReadingPreferences);
  const project = !!reaction.knowledge;
  const [words, write] = useState(reaction.knowledge ?? "");
  useUnsaved(words !== (reaction.knowledge ?? ""));
  const choices = useAdvice(api, review, project ? undefined : {
    kind: "feedback", item: item.id, text: reaction.quote.slice(0, 1800), vote: reaction.vote,
  });
  const entries = prefs?.settings.insights ?? [];
  const source = (review.project.name + " · " + item.content.title).slice(0,300);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const remember = async () => {
    if (!prefs || !words.trim() || entries.length >= 200) return;
    if (saving) return;
    setSaving(true);
    const at = Date.now();
    const saved = await prefs.save({insights: [...entries, { source, at, text: words.trim(), vote: reaction.vote,
      ...(project ? {scope: "project", project: review.project.id} : {scope: "writing"}) }]});
    if (!saved) {
      setSaving(false);
      setFailed(true);
      return;
    }
    if (!project) void api.adaptWriting?.(review.review.id, at, item.id);
    close();
    onSave();
  };
  return <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
    <DialogContent size="form" data-reading-feedback initialFocus={field} data-no-dive>
      <DialogHeader heading={project ? "Remember for " + review.project.name : reaction.vote === "up" ? "What worked here?" : "What would help instead?"} />
      <DialogBody className="min-w-0 content-start gap-4">
        <DialogDescription className="text-fg-muted">
          {project ? "Future reviews of this project can use this context." : "This writing preference applies across projects."}
          {!project && api.adaptWriting && " A model can also suggest wording for up to four unread items in this review."}
          {" "}Edit or forget it in Settings → Reading.
        </DialogDescription>
        {!project && <blockquote className="max-h-path overflow-auto pl-3 text-fg-muted wrap-anywhere"><Prose text={reaction.quote} /></blockquote>}
        <label className={composerSurface}>
          <span className="px-1 text-xs font-medium text-fg-muted">What to remember</span>
          <Textarea className={cn(composerField, "max-h-thumb min-h-shot")} ref={field} readOnly={saving} placeholder="In cases like this…" maxLength={600} value={words} onChange={e => write(e.target.value)} />
        </label>
        {!project && choices.busy && <p role="status" className="text-sm text-fg-muted">Suggesting examples…</p>}
        {!project && choices.error && <p role="status" className="text-sm text-fg-muted">Suggestions unavailable. You can still write a preference.</p>}
        {choices.text && <div className="grid min-w-0 gap-1">
          <span className="text-xs font-medium text-fg-muted">{words ? "Choose an example to replace your wording" : "Choose an example to edit"}</span>
          {choices.text.split("\n").filter(Boolean).slice(0,3).map((line,i) => <Button key={i} size="choice" disabled={saving}
            onClick={() => { write(line.slice(0,600)); field.current?.focus(); }}><span className="min-w-0 wrap-anywhere"><Prose text={line} /></span></Button>)}
        </div>}
        {failed && <p role="alert">Couldn’t save. Your wording is still here.</p>}
        {entries.length >= 200 && <p>Forget an entry in Settings → Reading to make space.</p>}
      </DialogBody>
      <DialogFooter><Button variant="ghost" disabled={saving} onClick={close}>Cancel</Button><Button variant="accent" disabled={saving || !words.trim() || entries.length >= 200} onClick={remember}>Remember</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
