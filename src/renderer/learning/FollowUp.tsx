import { ArrowUp, Quote, X } from "lucide-react";
import { useRef, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { LearnQuote, LearnView } from "../../core/learning/types";
import { cn } from "cn";
import { composerField, composerSurface } from "../feedback/Composer";
import { sendOnChord } from "../sendOnChord";
import { activeQuestion, askAction, quoteProblem, type Draft } from "./model";

type Props = {
  doc?: LearnView;
  draft: Draft;
  busy: boolean;
  box: RefObject<HTMLTextAreaElement | null>;
  selection: LearnQuote[];
  edit: (draft: Draft) => void;
  add: (quotes: LearnQuote[]) => void;
  restore: (revision: number) => void;
  ask: () => void;
};

export function FollowUp({ doc, draft, edit, add, restore, busy, box, selection, ask }: Props) {
  const current = doc?.current;
  const active = doc?.questions.some(activeQuestion);
  const problem = doc && quoteProblem(doc, draft);
  const on = draft.quotes.length ? draft.on : undefined;
  const original = current && current.n === on ? current.document : undefined;
  const older = !!on && on !== current?.n;
  const canAsk = doc && !busy && askAction(doc, draft);
  const refs = useRef(new Map<number, HTMLTextAreaElement>());
  const remove = (index: number) => {
    const quotes = draft.quotes.filter((_, i) => i !== index);
    edit(quotes.length ? { ...draft, quotes } : { text: draft.text, quotes });
    requestAnimationFrame(() => (refs.current.get(Math.min(index, quotes.length - 1)) ?? box.current)?.focus());
  };
  return <div className="grid max-h-1/2 min-w-0 shrink-0 gap-1.5 overflow-y-auto border-t border-border px-4 py-2" data-learn-composer>
    {problem && <p role="alert" className="text-xs text-warning">{problem}</p>}
    {older && !problem && <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted" data-learn-earlier>
      <span className="min-w-0 flex-1">Using quotes from revision {on} to update revision {current?.n}. Restore to add more quotes.</span>
      <Button size="xs" disabled={busy || active} onClick={() => restore(on)}>Restore revision {on}</Button>
    </div>}
    {!!selection.length && !older && <Button size="xs" className="justify-self-start" disabled={busy} onMouseDown={(e) => e.preventDefault()}
      onClick={() => add(selection)} data-quote-selection><Quote />{selection.length > 1 ? "Quote " + selection.length + " passages" : "Quote selection"}</Button>}
    {!!draft.quotes.length && <div className="grid max-h-path min-w-0 gap-2 overflow-y-auto px-1 py-1">
      {draft.quotes.map((q, i) => <div key={i} className="grid min-w-0 gap-1 border-l-2 border-accent pl-2" data-learn-quote={q.passage}>
        <div className="flex min-w-0 items-start gap-1 text-xs text-fg-muted">
          <details className="group min-w-0 flex-1">
            <summary className="line-clamp-1 cursor-pointer rounded-sm py-1 wrap-anywhere group-open:line-clamp-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="font-medium text-fg">{original?.passages.find(p => p.id === q.passage)?.heading || "Quote " + (i + 1)}{on && " · Revision " + on}</span>
              <span className="ml-2 group-open:hidden wrap-anywhere">{q.quote.length > 75 ? q.quote.slice(0, 75) + "…" : q.quote}</span>
            </summary>
            <blockquote className="pb-1.5 text-sm whitespace-pre-wrap text-fg wrap-anywhere">{q.quote}</blockquote>
          </details>
          <Button size="icon-xs" variant="ghost" aria-label={"Remove quote " + (i + 1)} disabled={busy} onClick={() => remove(i)}><X /></Button>
        </div>
        <Textarea ref={(node) => { if (node) refs.current.set(i, node); else refs.current.delete(i); }}
          aria-label={"Comment on quote " + (i + 1)} placeholder="What should this passage explain?" className="max-h-shot min-h-7 resize-none py-1" rows={1} readOnly={busy}
          value={q.comment} onKeyDown={(e) => { if (!e.nativeEvent.isComposing) sendOnChord(e, ask); }}
          onChange={(e) => edit({ ...draft, quotes: draft.quotes.map((prev, j) => i === j ? { ...prev, comment: e.target.value } : prev) })} />
      </div>)}
    </div>}
    <div className={cn(composerSurface, "flex items-end")}>
      <Textarea ref={box} autoFocus aria-label="Ask about this explanation" rows={1} className={cn(composerField, "max-h-shot min-h-8")}
        placeholder={draft.quotes.length ? "Ask about these quotes…" : current || active ? "Ask a follow-up…" : "Ask a question (optional)"}
        value={draft.text} onChange={(e) => edit({ ...draft, text: e.target.value })} onKeyDown={(e) => { if (!e.nativeEvent.isComposing) sendOnChord(e, ask); }}
        readOnly={busy} data-learn-words />
      <Button variant="accent" disabled={!canAsk} aria-keyshortcuts="Control+Enter Meta+Enter" onClick={ask} data-learn-ask>
        <ArrowUp />{active ? "Queue" : current ? "Update" : "Explain"}
      </Button>
    </div>
  </div>;
}
