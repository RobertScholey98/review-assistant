import { Quote, RotateCcw, Undo2 } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FollowUp } from "./FollowUp";
import { AnswerSource } from "../feedback/EvidenceLabel";
import { Truncate } from "@/components/ui/truncate";
import type { LearnAction, LearnN, LearnQuote, LearnSource, LearnStart, LearnView, Passage } from "../../core/learning/types";
import type { ItemId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { Markdown } from "../Markdown";
import { CodeBox } from "../page";
import { privateProblem, targetName } from "../feedback/conversation";
import { LearnIntegration } from "./integration";
import { activeQuestion, addQuotes, askAction, learnMemory, questionTitle, readDraft, selectedQuotes, withSuggestion, type Draft, type Position } from "./model";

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

export function Document({ api, review, refresh, target, start, item, onItem, onDiff, close }: Props) {
  const { memory, onSource, onFile } = useContext(LearnIntegration);
  const id = review.review.id;
  const [n, setN] = useState(typeof target === "number" ? target : undefined);
  const [doc, update] = useState<LearnView | undefined>(() => review.learning?.find((d) => d.n === n));
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, toggle] = useState(false);
  const [selection, select] = useState<LearnQuote[]>([]);
  const { load, save } = learnMemory(id, memory);
  const [draft, setDraft] = useState(() => readDraft(n ? load("draft", n) : null));
  const earlyDraft = useRef<Draft | undefined>(undefined);
  const box = useRef<HTMLTextAreaElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const seq = useRef(0);
  const current = doc?.current;
  const settled = review.review.settledAt !== null;
  const active = doc?.questions.some(activeQuestion);
  const changed = !!current && current.parent !== null;
  const source = doc?.source;
  const about = source?.about ?? (typeof target === "object" && "about" in target ? target.about : undefined);

  const edit = (next: Draft) => {
    setDraft(next);
    if (n) save("draft", n, next);
    else earlyDraft.current = next;
  };

  useEffect(() => {
    let live = true;
    void start?.then((r) => {
      // The question box is available immediately, even if the dialog closes before creation finishes.
      if (r.ok) {
        const num = r.data.learn;
        const saved = readDraft(load("draft", num));
        const early = earlyDraft.current;
        const next = early?.text ? withSuggestion(saved, early.text) : saved;
        if (early?.text) save("draft", num, next);
        if (!live) return;
        setDraft(next);
        setN(num);
      } else if (live) fail(privateProblem(r.error.message));
    });
    return () => { live = false; };
  }, [start]);

  // Only the latest read may replace the visible revision. Never retry a mutation.
  const request = async (action?: LearnAction) => {
    if (!n || pending.current) return;
    const ticket = ++seq.current;
    if (action) { pending.current = true; setBusy(true); }
    fail("");
    const sent = load("draft", n);
    try {
      const result = await api.learn(id, n, action);
      if (ticket !== seq.current) return;
      if (!result.ok) return fail(privateProblem(result.error.message));
      update(result.data);
      // Closing, reopening and editing another draft while the request travels must not clear it.
      if (action?.kind === "ask" && load("draft", n) === sent) edit({ text: "", quotes: [] });
      if (action?.kind === "restore") toggle(false);
      if (action) refresh();
    } catch {
      if (ticket === seq.current) fail("Couldn’t read the explanation. Reload before trying again.");
    } finally {
      if (action) { pending.current = false; setBusy(false); }
    }
  };
  const tip = review.git.kind === "ok" ? review.git.tipSha : undefined;
  useEffect(() => { void request(); }, [n, tip]);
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
      save("position", n, { top: root.scrollTop, passage: block?.dataset.passage, offset: root.scrollTop - (block?.offsetTop ?? 0) });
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
  const quotedElsewhere = draft.quotes.length > 0 && draft.on !== current?.n;
  const add = (quotes: LearnQuote[]) => {
    if (!current || busy || quotedElsewhere) return;
    edit(addQuotes(draft, quotes, current.n));
    document.getSelection()?.removeAllRanges();
    select([]);
    requestAnimationFrame(() => {
      const fields = page.current?.parentElement?.querySelectorAll<HTMLTextAreaElement>("[data-learn-quote] textarea");
      fields?.[draft.quotes.length]?.focus();
    });
  };
  const ask = () => {
    const action = doc && askAction(doc, draft);
    if (!busy && action) {
      box.current?.focus();
      void request(action);
    }
  };
  const restore = (revision: number) => void request({ kind: "restore", revision });
  const read = current && doc?.questions.find((q) => q.state.kind === "done" && q.state.revision === current.n)?.read;
  return (
    <>
      {about && <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-xs text-fg-muted" data-learn-origin>
        <Truncate className="min-w-0 flex-1">{targetName(about, review) + ("quote" in about ? " · “" + about.quote + "”" : "")}</Truncate>
        {source?.origin.tip && <span className="font-mono">{source.origin.tip.slice(0, 8)}</span>}
        {source && (onSource || (about.kind !== "review" && (item === about.item || onItem))) &&
          <Button size="xs" variant="ghost" onClick={() => jump(source)} data-learn-jump>Source</Button>}
        {current && <Button size="xs" variant="ghost" aria-pressed={history} onClick={() => { select([]); toggle(!history); }} data-learn-history>{history ? "Back to explanation" : "History · " + current.n}</Button>}
      </div>}
      {error && <div role="alert" className="flex max-h-shot shrink-0 items-center gap-2 overflow-auto px-4 py-2 text-sm text-danger wrap-anywhere">{error}
        {n && <Button size="xs" onClick={() => void request()}>Reload</Button>}
      </div>}
      <div ref={page} tabIndex={0} aria-label={history ? "Revision history" : "Explanation"} className="relative min-h-0 flex-1 overflow-y-auto px-5 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" data-learn-scroll>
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
                    {question && question.quotes.length > 0 && <details className="mt-1 text-xs text-fg-muted">
                      <summary className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring">Quoted passages{question.on && " · Revision " + question.on}</summary>
                      {question.quotes.map((q, i) => <div key={i} className="mt-1 border-l-2 border-border pl-2 whitespace-pre-wrap">
                        <blockquote>{q.quote}</blockquote>
                        {q.comment && <p className="font-medium text-fg">{q.comment}</p>}
                      </div>)}
                    </details>}
                    {question && question.read && <AnswerSource source={question.read} git={review.git} />}
                  </div>
                  {current?.n === r.n ? <span className="text-xs text-fg-muted">Current</span> :
                    <Button size="xs" disabled={busy || active} data-learn-restore={r.n} onClick={() => restore(r.n)}>Restore</Button>}
                </div>;
              })}
            </div>
          ) : current ? (
            <>
              <div className="grid min-w-0 gap-2">
                <h2 className="text-lg font-semibold wrap-anywhere">{current.document.title}</h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                  <span>Personal explanation · Revision {current.n}</span>
                  {doc?.canUndo && <Button size="xs" variant="ghost" disabled={busy || active} onClick={() => void request({ kind: "undo" })} data-learn-undo><Undo2 />Undo</Button>}
                  {!settled && <Button size="xs" variant="ghost" disabled={busy || active} onClick={() => void request({ kind: "rebuild" })} data-learn-rebuild><RotateCcw />Rebuild</Button>}
                </div>
                {read && <AnswerSource source={read} git={review.git} />}
                {doc?.stale && <p className="text-sm text-warning" data-learn-stale>The code has changed. Rebuild to check the whole explanation against the latest code.</p>}
                {doc?.stale === null && <p className="text-xs text-fg-muted">Couldn’t check whether the code has changed.</p>}
                {about && "quote" in about && <details className="text-xs text-fg-muted">
                  <summary className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring">Original selection</summary>
                  <blockquote className="mt-1 border-l-2 border-border pl-3 whitespace-pre-wrap wrap-anywhere">{about.quote}</blockquote>
                </details>}
              </div>
              {current.document.passages.map((passage) => (
                <PassageBlock key={passage.id} passage={passage} openFile={file && ((path, line, revision) => { close(); file(path, line, revision); })} canOpen={(path) => !!onFile || review.files.some((f) => f.path === path)}
                  change={changed && current.added.includes(passage.id) ? "New" : changed && current.replaced.includes(passage.id) ? "Updated" : undefined}
                  behind={current.behind?.includes(passage.id)} tip={tip}
                  quote={settled || busy || quotedElsewhere ? undefined : () => add([{ passage: passage.id, quote: passage.text, comment: "" }])} />
              ))}
            </>
          ) : (
            <div className="grid min-w-0 gap-3">
              <h2 className="text-lg font-semibold">{active ? "Writing your explanation…" : "What would you like to understand?"}</h2>
              {about && "quote" in about && <blockquote className="max-h-shot overflow-y-auto border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-fg-muted wrap-anywhere">{about.quote}</blockquote>}
              {!active && !settled && <p className="text-sm text-fg-muted">Ask a question or leave the box blank for a general explanation.</p>}
              {!active && doc?.suggestions.kind === "working" && <p role="status" className="text-xs text-fg-muted">Finding suggestions… You can ask now.</p>}
              {!active && doc?.suggestions.kind === "ready" && !settled && <div className="grid gap-1">
                {doc.suggestions.questions.map((q, i) => <Button key={i} size="choice" variant="ghost" data-learn-suggestion={i} disabled={busy} onClick={() => { edit(withSuggestion(draft, q)); box.current?.focus(); }}>{q}</Button>)}
              </div>}
              {!active && doc?.suggestions.kind === "failed" && <p className="text-sm text-fg-muted wrap-anywhere">{privateProblem(doc.suggestions.error)} {!settled && <Button size="xs" disabled={busy} onClick={() => void request({ kind: "suggest" })}>Retry suggestions</Button>}</p>}
            </div>
          )}
        </div>
      </div>
      {doc && <div className="max-h-shot shrink-0 overflow-y-auto empty:hidden" role="status">
        {doc.questions.filter((q) => q.state.kind !== "done").map((q) =>
          <div key={q.n} className="flex min-w-0 items-center gap-2 px-4 py-1.5 text-xs" data-learn-question={q.state.kind}>
            <span className="min-w-0 flex-1 wrap-anywhere">{questionTitle(q)} · {q.state.kind === "failed" ? <span className="text-danger">{privateProblem(q.state.error)}</span> :
              q.state.kind === "blocked" ? "Needs input · Check Activity" : q.state.kind === "waiting" ? "Queued" : activeQuestion(q) ? "Writing in the background" : "Stopped"}</span>
            {(activeQuestion(q) || !settled) && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void request({ kind: activeQuestion(q) ? "stop" : "retry", question: q.n })} data-learn-recovery={q.n}>{activeQuestion(q) ? "Stop" : "Retry"}</Button>}
          </div>)}
      </div>}
      {!settled && !history && <FollowUp doc={doc} draft={draft} busy={busy} box={box} selection={selection} edit={edit} add={add} restore={restore} ask={ask} />}
    </>
  );
}

function PassageBlock({ passage, change, quote, openFile, canOpen, behind, tip }: {
  behind?: boolean;
  tip?: string;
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
        {quote && <Button className="ml-auto" variant="ghost" size="icon-xs" aria-label={passage.heading ? "Quote passage · " + passage.heading : "Quote passage"} onClick={quote} data-quote-passage={passage.id}><Quote /></Button>}
      </div>
      {behind && <p className="text-xs text-warning" data-learn-behind>This passage still describes earlier code.</p>}
      <div data-quote-body={passage.id}><Markdown source={passage.text} className="text-base/relaxed" /></div>
      {passage.citations.map((c, i) =>
        <div key={i} className="grid min-w-0 gap-1.5 text-sm wrap-anywhere" data-learn-citation={c.file}>
          <div className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
            <span className="min-w-0 flex-1 font-mono">{c.file}{c.lines ? " · " + c.lines.from + (c.lines.to === c.lines.from ? "" : "–" + c.lines.to) : ""}</span>
            {c.revision && openFile && canOpen(c.file) && <Button size="xs" variant="ghost" onClick={() => openFile(c.file, c.lines?.from, c.revision ?? undefined)}>{c.revision === tip ? "Open file" : "Open latest file"}</Button>}
          </div>
          <p>{c.caption}</p>
          <CodeBox text={c.code} label={c.revision ? (c.revision === tip ? "Latest · " : tip ? "Earlier code · " : "At ") + c.revision.slice(0, 8) : "Earlier code"} />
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
