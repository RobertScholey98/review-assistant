import { ArrowUp, Quote, RotateCcw, Undo2, X } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Truncate } from "@/components/ui/truncate";
import type { LearnAction, LearnN, LearnQuote, LearnSource, LearnStart, LearnView, Passage } from "../../core/learning/types";
import type { ItemId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { Markdown } from "../Markdown";
import { CodeBox } from "../page";
import { sendOnChord } from "../sendOnChord";
import { targetName } from "../feedback/conversation";
import { LearnIntegration } from "./integration";
import { activeQuestion, questionTitle, readDraft, selectedQuotes, type Draft, type Position } from "./model";

type Props = {
  api: Api;
  review: ReviewView;
  refresh: () => void;
  target: LearnN | LearnStart;
  start?: ReturnType<Api["openLearn"]>;
  item?: ItemId;
  onItem?: (item: ItemId) => void;
  onDiff?: (path: string) => void;
  close: () => void;
};

// A window without a navigation host still remembers documents while switching items.
const session = new Map<string, unknown>();

export function Document({ api, review, refresh, target, start, item, onItem, onDiff, close }: Props) {
  const { memory, onSource, onFile } = useContext(LearnIntegration);
  const id = review.review.id;
  const [n, setN] = useState(typeof target === "number" ? target : undefined);
  const [doc, update] = useState<LearnView | undefined>(() => review.learning?.find((d) => d.n === n));
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, toggle] = useState(false);
  const [selection, select] = useState<LearnQuote[]>([]);
  const [draft, setDraft] = useState(() => readDraft(n ? load("draft", n) : null));
  const box = useRef<HTMLTextAreaElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const seq = useRef(0);
  const current = doc?.current;
  const settled = review.review.settledAt !== null;
  const active = doc?.questions.some(activeQuestion);
  const initial = !current && !active;
  const changed = !!current && current.parent !== null;
  const source = doc?.source;
  const about = source?.about ?? (typeof target === "object" && "about" in target ? target.about : undefined);

  function load(key: string, num: LearnN) {
    const field = "learn-" + num + "-" + key;
    return memory?.id === id ? memory.fields[field] : session.get(id + field);
  }
  function save(key: string, value: unknown) {
    if (!n) return;
    const field = "learn-" + n + "-" + key;
    if (memory?.id === id) memory.patch({ [field]: value });
    else session.set(id + field, value);
  }
  const edit = (next: Draft) => { setDraft(next); save("draft", next); };

  useEffect(() => {
    let live = true;
    void start?.then((r) => {
      if (!live) return;
      if (r.ok) {
        setDraft((old) => old.text || old.quotes.length ? old : readDraft(load("draft", r.data.learn)));
        setN(r.data.learn);
      }
      else fail(r.error.message);
    });
    return () => { live = false; };
  }, [start]);
  useEffect(() => { if (n) save("draft", draft); }, [n]);

  // Only the latest read may replace the visible revision. Never retry a mutation.
  const request = async (action?: LearnAction) => {
    if (!n || pending.current) return;
    const ticket = ++seq.current;
    if (action) { pending.current = true; setBusy(true); }
    fail("");
    const result = await api.learn(id, n, action);
    if (action) { pending.current = false; setBusy(false); }
    if (ticket !== seq.current) return;
    if (!result.ok) return fail(result.error.message);
    update(result.data);
    if (action?.kind === "ask" && load("draft", n) === draft) edit({ text: "", quotes: [] });
    if (action) refresh();
  };
  useEffect(() => { void request(); }, [n]);
  // Poll only while a read-only job is outstanding. Closing leaves it running.
  useEffect(() => {
    if (error || busy || !doc || (!active && doc.suggestions.kind !== "working")) return;
    const timer = setTimeout(() => void request(), 1400);
    return () => clearTimeout(timer);
  }, [error, busy, doc, active]);

  useLayoutEffect(() => {
    const root = page.current;
    if (!root || !n || !current) return;
    if (history) { root.scrollTop = 0; return; }
    const pos = load("position", n) as Position | undefined;
    if (pos && Number.isFinite(pos.top)) {
      const block = [...root.querySelectorAll<HTMLElement>("[data-passage]")].find((el) => el.dataset.passage === pos.passage);
      root.scrollTop = block && Number.isFinite(pos.offset) ? block.offsetTop + pos.offset : pos.top;
    }
    select([]);
    const remember = () => {
      const block = [...root.querySelectorAll<HTMLElement>("[data-passage]")].find((el) => el.offsetTop + el.offsetHeight > root.scrollTop);
      save("position", { top: root.scrollTop, passage: block?.dataset.passage, offset: root.scrollTop - (block?.offsetTop ?? 0) });
    };
    root.addEventListener("scroll", remember);
    return () => root.removeEventListener("scroll", remember);
  }, [n, current?.n, history]);

  useEffect(() => {
    const changed = () => {
      const range = document.getSelection();
      if (page.current && range && !history) select(selectedQuotes(page.current, range));
    };
    document.addEventListener("selectionchange", changed);
    return () => document.removeEventListener("selectionchange", changed);
  }, [history]);

  const file = onFile ?? (onDiff ? (path: string) => onDiff(path) : undefined);
  const jump = (source: LearnSource) => {
    const { about } = source;
    close();
    if (onSource) return onSource(source);
    if (about.kind === "review") return;
    if (item !== about.item) return onItem?.(about.item);
    if (about.kind === "diff" && file && (onFile || review.files.some((f) => f.path === about.diff.file))) return file(about.diff.file, about.diff.lines?.from);
    const section = about.kind === "section" ? about.section : about.kind === "diff" ? "files" : undefined;
    const destination = section ? document.querySelector(`[data-section="${CSS.escape(section)}"]`) : document.querySelector("[data-item-head]");
    destination?.scrollIntoView({ block: "center" });
  };
  const outdated = !!doc && draft.quotes.some((q) => !current?.document.passages.some((p) => p.id === q.passage));
  const canAsk = !!doc && !busy && !outdated && (initial || !!draft.text.trim() || draft.quotes.some((q) => q.comment.trim()));
  const ask = () => {
    if (canAsk) void request({ kind: "ask", ...draft });
  };
  return (
    <>
      {about && <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-xs text-fg-muted" data-learn-origin>
        <Truncate className="min-w-0 flex-1">{targetName(about) + ("quote" in about ? " · “" + about.quote + "”" : "")}</Truncate>
        {source?.origin.tip && <span className="font-mono">{source.origin.tip.slice(0, 8)}</span>}
        {source && (onSource || (about.kind !== "review" && (item === about.item || onItem))) &&
          <Button size="xs" variant="ghost" onClick={() => jump(source)} data-learn-jump>Source</Button>}
        {current && <Button size="xs" variant="ghost" aria-pressed={history} onClick={() => { select([]); toggle(!history); }} data-learn-history>Revision {current.n}</Button>}
      </div>}
      {error && <div role="alert" className="flex max-h-shot shrink-0 items-center gap-2 overflow-auto px-4 py-2 text-sm text-danger wrap-anywhere">{error}
        {n && <Button size="xs" onClick={() => void request()}>Reload</Button>}
      </div>}
      <div ref={page} className="relative min-h-0 flex-1 overflow-y-auto px-6 py-5" data-learn-scroll>
        <div className="mx-auto grid max-w-measure min-w-0 gap-5" data-learn={n}>
          {history && doc ? (
            <div className="grid min-w-0 gap-3">
              <h2 className="text-lg font-semibold">Revision history</h2>
              {[...doc.revisions].reverse().map((r) => {
                const cause = r.cause;
                const question = cause.kind !== "dive" && doc.questions.find((q) => q.n === cause.question);
                return <div key={r.n} className="flex min-w-0 items-center gap-3 text-sm">
                  <div className="min-w-0 flex-1 wrap-anywhere">
                    <p className="text-xs text-fg-muted">Revision {r.n} · {new Date(r.at).toLocaleString()}</p>
                    {question ? questionTitle(question) : "Personal copy"}
                    {question && question.quotes.map((q, i) => <p className="text-xs text-fg-muted" key={i}>“{q.quote}” {q.comment}</p>)}
                  </div>
                  {current?.n === r.n ? <span className="text-xs text-fg-muted">Current</span> :
                    <Button size="xs" disabled={busy || active} data-learn-restore={r.n} onClick={() => { toggle(false); void request({ kind: "restore", revision: r.n }); }}>Restore</Button>}
                </div>;
              })}
            </div>
          ) : current ? (
            <>
              <div className="grid min-w-0 gap-2">
                <h2 className="text-lg font-semibold wrap-anywhere">{current.document.title}</h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                  <span>{doc?.stale ? "The code has changed" : "Personal explanation"}</span>
                  {doc?.canUndo && <Button size="xs" variant="ghost" disabled={busy || active} onClick={() => void request({ kind: "undo" })} data-learn-undo><Undo2 />Undo</Button>}
                  {!settled && <Button size="xs" variant="ghost" disabled={busy || active} onClick={() => void request({ kind: "rebuild" })} data-learn-rebuild><RotateCcw />Rebuild</Button>}
                </div>
              </div>
              {current.document.passages.map((passage) => (
                <PassageBlock key={passage.id} passage={passage} openFile={file && ((path, line, revision) => { close(); file(path, line, revision); })} canOpen={(path) => !!onFile || review.files.some((f) => f.path === path)}
                  change={changed && current.added.includes(passage.id) ? "New" : changed && current.replaced.includes(passage.id) ? "Updated" : undefined}
                  quote={settled || busy ? undefined : () => { edit({ ...draft, quotes: [...draft.quotes, { passage: passage.id, quote: passage.text, comment: "" }] }); box.current?.focus(); }} />
              ))}
            </>
          ) : (
            <div className="grid min-w-0 gap-3">
              <h2 className="text-lg font-semibold">{active ? "Writing your explanation…" : "What would you like to understand?"}</h2>
              {about && "quote" in about && <blockquote className="max-h-shot overflow-y-auto border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-fg-muted wrap-anywhere">{about.quote}</blockquote>}
              {!active && !settled && <p className="text-sm text-fg-muted">Ask a question or leave the box blank for a general explanation.</p>}
              {!active && doc?.suggestions.kind === "working" && <p role="status" className="text-xs text-fg-muted">Finding suggested questions…</p>}
              {!active && doc?.suggestions.kind === "ready" && !settled && <div className="grid gap-1">
                {doc.suggestions.questions.map((q, i) => <Button key={i} size="choice" variant="ghost" data-learn-suggestion={i} disabled={busy} onClick={() => { edit({ ...draft, text: q }); box.current?.focus(); }}>{q}</Button>)}
              </div>}
              {!active && doc?.suggestions.kind === "failed" && <p className="text-sm text-fg-muted wrap-anywhere">{doc.suggestions.error} {!settled && <Button size="xs" disabled={busy} onClick={() => void request({ kind: "suggest" })}>Retry suggestions</Button>}</p>}
            </div>
          )}
        </div>
      </div>
      {doc && <div className="max-h-shot shrink-0 overflow-y-auto empty:hidden" role="status">
        {doc.questions.filter((q) => q.state.kind !== "done").map((q) =>
          <div key={q.n} className="flex min-w-0 items-center gap-2 px-4 py-1.5 text-xs" data-learn-question={q.state.kind}>
            <span className="min-w-0 flex-1 wrap-anywhere">{questionTitle(q)} · {q.state.kind === "failed" ? <span className="text-danger">{q.state.error}</span> :
              q.state.kind === "blocked" ? "Waiting for input" : activeQuestion(q) ? "Writing in the background" : "Stopped"}</span>
            {(activeQuestion(q) || !settled) && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void request({ kind: activeQuestion(q) ? "stop" : "retry", question: q.n })} data-learn-recovery={q.n}>{activeQuestion(q) ? "Stop" : "Retry"}</Button>}
          </div>)}
      </div>}
      {!settled && !history && <div className="grid max-h-1/2 min-w-0 shrink-0 gap-2 overflow-y-auto border-t border-border px-4 py-3">
        {outdated && <p className="text-xs text-warning">A quoted passage is missing from this revision. Restore its revision or remove the quote.</p>}
        {!!selection.length && <Button size="xs" className="justify-self-start" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => {
          edit({ ...draft, quotes: [...draft.quotes, ...selection] });
          document.getSelection()?.removeAllRanges();
          select([]);
          box.current?.focus();
        }} data-quote-selection><Quote />Quote selection</Button>}
        {!!draft.quotes.length && <div className="grid max-h-path min-w-0 gap-2 overflow-y-auto">
          {draft.quotes.map((q, i) => <div key={i} className="grid min-w-0 gap-1 border-l-2 border-accent pl-2" data-learn-quote={q.passage}>
            <div className="flex min-w-0 items-center gap-1 text-xs text-fg-muted">
              <Truncate className="min-w-0 flex-1">{q.quote}</Truncate>
              <Button size="icon-xs" variant="ghost" aria-label={"Remove quote " + (i + 1)} disabled={busy} onClick={() => edit({ ...draft, quotes: draft.quotes.filter((_, j) => j !== i) })}><X /></Button>
            </div>
            <Textarea aria-label={"Comment on quote " + (i + 1)} placeholder="Comment on this passage" className="max-h-shot min-h-7 resize-none py-1" rows={1} readOnly={busy}
              value={q.comment} onChange={(e) => edit({ ...draft, quotes: draft.quotes.map((prev, j) => i === j ? { ...prev, comment: e.target.value } : prev) })} />
          </div>)}
        </div>}
        <div className="flex min-w-0 items-end gap-2">
          <Textarea ref={box} aria-label="Ask about this explanation" rows={2} className="max-h-shot min-h-10 resize-none" placeholder={current ? "Ask a follow-up or select text to quote…" : "Ask a question (optional)"}
            value={draft.text} onChange={(e) => edit({ ...draft, text: e.target.value })} onKeyDown={(e) => sendOnChord(e, ask)} readOnly={busy} data-learn-words />
          <Button variant="accent" disabled={!canAsk} onClick={ask} data-learn-ask><ArrowUp />{current ? "Ask" : "Explain"}</Button>
        </div>
      </div>}
    </>
  );
}

function PassageBlock({ passage, change, quote, openFile, canOpen }: {
  canOpen: (path: string) => boolean;
  passage: Passage;
  change?: string;
  quote?: () => void;
  openFile?: (path: string, line?: number, revision?: string) => void;
}) {
  const content = (
    <>
      <div className="flex min-w-0 items-center gap-2">
        {!passage.aside && passage.heading && <h3 className="text-base font-semibold wrap-anywhere">{passage.heading}</h3>}
        {change && !passage.aside && <span className="text-xs font-medium text-accent">{change}</span>}
        {quote && <Button className="ml-auto" variant="ghost" size="icon-xs" aria-label="Quote passage" onClick={quote} data-quote-passage={passage.id}><Quote /></Button>}
      </div>
      <div data-quote-body={passage.id}><Markdown source={passage.text} className="text-base/relaxed" /></div>
      {passage.citations.map((c, i) =>
        <div key={i} className="grid min-w-0 gap-1.5 text-sm wrap-anywhere" data-learn-citation={c.file}>
          <div className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
            <span className="min-w-0 flex-1 font-mono">{c.file}{c.lines ? " · " + c.lines.from + (c.lines.to === c.lines.from ? "" : "–" + c.lines.to) : ""}</span>
            {c.revision && openFile && canOpen(c.file) && <Button size="xs" variant="ghost" onClick={() => openFile(c.file, c.lines?.from, c.revision ?? undefined)}>Open file</Button>}
          </div>
          <p>{c.caption}</p>
          <CodeBox text={c.code} label={c.revision ? "At " + c.revision.slice(0, 8) : "Earlier code"} />
        </div>)}
    </>
  );
  return (
    <section className="grid min-w-0 gap-2 data-change:border-l-2 data-change:border-accent data-change:pl-3" data-change={change} data-passage={passage.id}>
      {passage.aside ? <details>
        <summary className="cursor-pointer rounded-sm text-sm font-medium wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">{passage.heading || "More detail"}{change && " · " + change}</summary>
        <div className="grid min-w-0 gap-2 pt-2">{content}</div>
      </details> : content}
    </section>
  );
}
