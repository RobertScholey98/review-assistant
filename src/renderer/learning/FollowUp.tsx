import { ArrowUp, ChevronRight, Quote, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { LearnQuote, LearnView } from "../../core/learning/types";
import { cn } from "cn";
import { composerField, composerSurface } from "../feedback/Composer";
import { sendOnChord } from "../sendOnChord";
import { activeQuestion, askAction, quoteProblem, type Draft } from "./model";

type Props = {
  hidden: boolean;
  doc?: LearnView;
  draft: Draft;
  busy: boolean;
  box: RefObject<HTMLTextAreaElement | null>;
  focusQuote: RefObject<number | null>;
  selection: LearnQuote[];
  edit: (draft: Draft) => void;
  add: (quotes: LearnQuote[]) => void;
  restore: (revision: number) => void;
  ask: () => void;
};

function QuotedPassage({ label, quote }: { label: string; quote: string }) {
  const [expanded, toggle] = useState(false);
  const id = useId();
  return <div className="min-w-0 flex-1">
    <button type="button" className="group flex w-full items-start gap-1 rounded-sm py-1 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      aria-expanded={expanded} aria-controls={id} onClick={() => toggle(!expanded)}>
      <ChevronRight aria-hidden className="size-4 shrink-0 group-aria-expanded:rotate-90" />
      <span className="min-w-0 wrap-anywhere">
        <span className="font-medium text-fg">{label}</span>
        {!expanded && <span className="line-clamp-1">{quote}</span>}
      </span>
    </button>
    <blockquote id={id} hidden={!expanded} className="pb-1.5 text-sm whitespace-pre-wrap text-fg wrap-anywhere">{quote}</blockquote>
  </div>;
}

export function FollowUp({ hidden, doc, draft, edit, add, restore, busy, box, focusQuote, selection, ask }: Props) {
  const current = doc?.current;
  const active = doc?.questions.some(activeQuestion);
  const problem = doc && quoteProblem(doc, draft);
  const on = draft.quotes.length ? draft.on : undefined;
  const original = current && current.n === on ? current.document : undefined;
  const older = !!on && on !== current?.n;
  const canAsk = doc && !busy && askAction(doc, draft);
  const refs = useRef(new Map<number, HTMLTextAreaElement>());
  // Finish the move in the same commit as the new fields. A later animation
  // frame could redirect the next keystroke after the reader has moved on.
  useLayoutEffect(() => {
    const index = focusQuote.current;
    if (index === null) return;
    focusQuote.current = null;
    (refs.current.get(index) ?? box.current)?.focus();
  }, [draft.quotes, box, focusQuote]);
  const remove = (index: number) => {
    const quotes = draft.quotes.filter((_, i) => i !== index);
    focusQuote.current = Math.min(index, quotes.length - 1);
    edit(quotes.length ? { ...draft, quotes } : { text: draft.text, quotes });
  };
  // Keep the fields mounted through history so each retains its own selection and scroll.
  return <div hidden={hidden} className="grid max-h-1/2 min-w-0 shrink-0 gap-2 overflow-y-auto overscroll-contain border-t border-border px-4 py-3" data-learn-composer>
    {problem && <p role="alert" className="text-xs text-warning">{problem}</p>}
    {older && !problem && <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted" data-learn-earlier>
      <span className="min-w-menu flex-1">You’re updating revision {current?.n} with quotes from revision {on}. Restore to quote more.</span>
      <Button size="xs" disabled={busy || active} onClick={() => restore(on)}>Restore revision {on}</Button>
    </div>}
    {!!selection.length && !older && <Button size="xs" className="justify-self-start" disabled={busy} onMouseDown={(e) => e.preventDefault()}
      onClick={() => add(selection)} data-quote-selection><Quote />{selection.length > 1 ? "Quote " + selection.length + " passages" : "Quote selection"}</Button>}
    {!!draft.quotes.length && <div className="grid max-h-path min-w-0 gap-2 overflow-y-auto px-1 py-1">
      {draft.quotes.map((q, i) => <div key={q.passage + "/" + i} className="grid min-w-0 gap-1 border-l-2 border-accent pl-2" data-learn-quote={q.passage}>
        <div className="flex min-w-0 items-start gap-1 text-xs text-fg-muted">
          <QuotedPassage quote={q.quote} label={(original?.passages.find(p => p.id === q.passage)?.heading || "Quote " + (i + 1)) + (on ? " · Revision " + on : "")} />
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
