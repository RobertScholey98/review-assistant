import { Fragment, createContext, useContext, useRef, useState } from "react";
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
  const [editing, edit] = useState<Insight>();
  const [words, write] = useState("");
  return <div className="mt-3 grid gap-3">
    {entries.length === 0 && <p className="text-sm text-fg-muted">Select text in a review to give feedback.</p>}
    {entries.toReversed().map((entry, i) => <div key={i} className="grid gap-1 border-t border-border pt-3">
      <span className="text-xs text-fg-muted wrap-anywhere">{entry.scope === "project" ? "Project knowledge" : "Writing preference"} · {entry.source}</span>
      {editing === entry ? <><Textarea autoFocus maxLength={600} aria-label="Correction" value={words} onChange={e => write(e.target.value)} />
        <div><Button size="xs" disabled={!words.trim()} onClick={() => {update(entries.map(x => x === entry ? {...entry, at: Date.now(), text: words.trim()} : x)); edit(undefined);}}>Save</Button>
        <Button size="xs" variant="ghost" onClick={() => edit(undefined)}>Cancel</Button></div></>
        : <><p className="text-sm wrap-anywhere"><SavedText text={entry.text} /></p><div>
        <Button size="xs" variant="ghost" onClick={() => {edit(entry); write(entry.text);}}>Edit</Button>
        <Button size="xs" variant="ghost" onClick={() => update(entries.filter(x => x !== entry))}>Forget</Button></div></>}
    </div>)}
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
    if (!project && review.privateRuntime) void api.adaptWriting?.(review.review.id, at, item.id);
    close();
    onSave();
  };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="form" data-reading-feedback initialFocus={field} data-no-dive>
      <DialogHeader heading={project ? "Remember for " + review.project.name : reaction.vote === "up" ? "What worked here?" : "What would help instead?"} />
      <DialogBody>
        <DialogDescription>{project ? "Future reviews of this project can use this context." : "Future reviews can use this across projects. A lightweight model can also suggest wording for up to four unread items here. Edit or forget in Settings → Reading."}</DialogDescription>
        {!project && <blockquote className="my-3 line-clamp-3 border-l-2 border-border pl-3 text-sm text-fg-muted"><Prose text={reaction.quote} /></blockquote>}
        {!project && choices.busy && <p className="text-sm text-fg-muted">Thinking of examples…</p>}
        {!project && choices.error && <p className="text-sm text-fg-muted">Suggestions unavailable. You can still write a preference.</p>}
        {choices.text?.split("\n").filter(Boolean).slice(0,3).map((line,i) => <button key={i} type="button" className="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { write(line.slice(0,600)); field.current?.focus(); }}><Prose text={line} /></button>)}
        <div className={composerSurface}><Textarea className={composerField} ref={field} aria-label="What to remember" placeholder="In cases like this…" maxLength={600} value={words} onChange={e => write(e.target.value)} /></div>
        {failed && <p role="alert">Couldn’t save. Your wording is still here.</p>}
        {entries.length >= 200 && <p>Forget an entry in Settings → Reading to make space.</p>}
      </DialogBody>
      <DialogFooter><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="accent" disabled={saving || !words.trim() || entries.length >= 200} onClick={remember}>Remember</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
