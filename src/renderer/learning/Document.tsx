import { localTimestamp } from "../time";
import { CornerDownLeft, Quote, RotateCcw, Undo2 } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FollowUp } from "./FollowUp";
import { AnswerSource, OriginLabel } from "../feedback/EvidenceLabel";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { LearnAction, LearnN, LearnQuote, LearnSource, LearnStart, LearnView, Passage } from "../../core/learning/types";
import type { ItemId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { Markdown } from "../Markdown";
import { CodeBox } from "../page";
import { privateProblem, targetName } from "../feedback/conversation";
import { providerName } from "../progress/labels";
import { LearnIntegration } from "./integration";
import { activeQuestion, addQuotes, askAction, learnMemory, passageDifference, questionTitle, readDraft, revisionSummary, selectedQuotes, withSuggestion, type Draft, type Position } from "./model";
import { find, focused, listen, viewOf } from "../panes/windows";
import { notMade, useUnsaved } from "../closing";
import { madeLine } from "../notice";

type Props = {
  api: Api;
  review: ReviewView;
  refresh: () => void;
  initialQuestion?: string;
  target: LearnN | LearnStart;
  start?: ReturnType<Api["openLearn"]>;
  item?: ItemId;
  onItem?: (item: ItemId) => void;
  onDiff?: (path: string) => void;
  close: () => void;
};

export function Document({ api, review, refresh, target, initialQuestion, start, item, onItem, onDiff, close }: Props) {
  const { memory, onSource, onFile } = useContext(LearnIntegration);
  const id = review.review.id;
  const [n, setN] = useState(typeof target === "number" ? target : undefined);
  const [doc, update] = useState<LearnView | undefined>(() => review.learning?.find((d) => d.n === n));
  const [error, fail] = useState("");
  // What is no failure: a change the server made and could not answer with. Apart from `error`, which stops the polling.
  const [note, say] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, toggle] = useState(false);
  const lastChange = useRef<HTMLElement | undefined>(undefined);
  const expanded = useRef<string[]>([]);
  const [previous, setPrevious] = useState<LearnView["current"]>(null);
  const [selection, select] = useState<LearnQuote[]>([]);
  const { load, save } = learnMemory(id, memory);
  const [draft, setDraft] = useState(() => readDraft(n ? load("draft", n) : null));
  const earlyDraft = useRef<Draft | undefined>(initialQuestion ? { text: initialQuestion, quotes: [] } : undefined);
  // Until the document has its number the question has no kept draft to go to. Every write to the ref comes with
  // `setDraft`, and the number arrives only after the words were copied, so each render reads it as it is.
  useUnsaved(!n && !!earlyDraft.current?.text.trim());
  const box = useRef<HTMLTextAreaElement>(null);
  const focusQuote = useRef<number | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const seq = useRef(0);
  const current = doc?.current;
  const suggestion = n && review.sessions?.find(s => s.role === "suggest" && s.learn === n)?.agent;
  const reader = review.agent ? providerName(review.agent.provider) : "the read-only assistant";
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
        const next = early ? (early.text ? withSuggestion(saved, early.text) : saved) : saved;
        if (early?.text) save("draft", num, next);
        if (!live) return;
        setDraft(next);
        setN(num);
      }
      // Opened all the same, with no number to show it by. The library lists it once the review is read again.
      else if (live && r.error.code === "applied") say(madeLine(r.error));
      else if (live) fail(privateProblem(r.error.message));
    });
    return () => { live = false; };
  }, [start]);

  // Only the latest read may replace the visible revision. Never retry a mutation.
  const request = async (action?: LearnAction) => {
    if (!n || pending.current) return;
    const ticket = ++seq.current;
    if (action) {
      pending.current = true;
      // Move before disabling the trigger. Never refocus on a response, which may
      // arrive after a Tab, a trip to history, or even closing this document.
      (history ? page.current : box.current ?? page.current)?.focus({ preventScroll: true });
      setBusy(true);
    }
    fail("");
    if (action) say("");
    const sent = load("draft", n);
    let again = false;
    try {
      const result = await api.learn(id, n, action);
      if (ticket !== seq.current) return;
      const refused = notMade(result);
      if (refused) return fail(privateProblem(refused.message));
      if (result.ok) {
        if (current && current.n === result.data.current?.parent) setPrevious(current);
        update(result.data);
      } else {
        // Done all the same, with no document to show for it. It is read again once this request has ended.
        say(madeLine(result.error));
        again = true;
      }
      // Closing, reopening and editing another draft while the request travels must not clear it.
      if (action?.kind === "ask" && load("draft", n) === sent) edit({ text: "", quotes: [] });
      if (action?.kind === "restore" && history && page.current === focused(page.current)) toggle(false);
      if (action) refresh();
    } catch {
      if (ticket === seq.current) fail("Couldn’t read the explanation. Reload before trying again.");
    } finally {
      if (action) { pending.current = false; setBusy(false); }
      if (again) void request();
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
    // Reopen the same passages before measuring the reading position after history.
    for (const details of root.querySelectorAll<HTMLDetailsElement>("details[data-learn-aside], details[data-learn-difference]")) {
      const passage = details.closest<HTMLElement>("[data-passage]")?.dataset.passage;
      if (expanded.current.includes(passage + "/" + (details.dataset.learnDifference ?? "aside"))) details.open = true;
    }
    expanded.current = [];
    const pos = load("position", n) as Position | undefined;
    if (pos && Number.isFinite(pos.top) && pos.top > 0) {
      const block = [...root.querySelectorAll<HTMLElement>("[data-passage]")].find((el) => el.dataset.passage === pos.passage);
      root.scrollTop = block && Number.isFinite(pos.offset) ? block.offsetTop + pos.offset : pos.top;
    } else root.scrollTop = 0;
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
      const range = viewOf(page.current).getSelection();
      if (page.current && range && !history) select(selectedQuotes(page.current, range));
    };
    return listen("document", "selectionchange", changed);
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
    const destination = find(section ? `[data-section="${CSS.escape(section)}"]` : "[data-item-head]");
    destination?.scrollIntoView({ block: "center" });
  };
  const quotedElsewhere = draft.quotes.length > 0 && draft.on !== current?.n;
  const add = (quotes: LearnQuote[]) => {
    if (!current || busy || quotedElsewhere || !quotes.length) return;
    focusQuote.current = draft.quotes.length;
    edit(addQuotes(draft, quotes, current.n));
    viewOf(page.current).getSelection()?.removeAllRanges();
    select([]);
  };
  const ask = () => {
    const action = doc && askAction(doc, draft);
    if (!busy && action) void request(action);
  };
  const showHistory = () => {
    if (!history && page.current) {
      expanded.current = [...page.current.querySelectorAll<HTMLDetailsElement>("details[open]")].map(el =>
        el.closest<HTMLElement>("[data-passage]")?.dataset.passage + "/" + (el.dataset.learnDifference ?? "aside"));
    }
    select([]);
    toggle(!history);
  };
  const showChanges = () => {
    const root = page.current;
    if (!root) return;
    const changed = [...root.querySelectorAll<HTMLElement>("[data-passage][data-change]")];
    const prior = lastChange.current;
    const next = prior && changed.includes(prior) && prior.offsetTop + prior.offsetHeight > root.scrollTop && prior.offsetTop < root.scrollTop + root.clientHeight
      ? changed[changed.indexOf(prior) + 1] ?? changed[0] : changed.find(el => el.offsetTop >= root.scrollTop) ?? changed[0];
    lastChange.current = next;
    if (!next) return;
    const aside = next.querySelector<HTMLDetailsElement>(":scope > details[data-learn-aside]");
    if (aside) aside.open = true;
    next.focus({ preventScroll: true });
    root.scrollTop = next.offsetTop;
  };
  const restore = (revision: number) => void request({ kind: "restore", revision });
  const question = current && doc?.questions.find((q) => q.state.kind === "done" && q.state.revision === current.n);
  const multiple = doc && doc.revisions.length > 1;
  const count = changed ? current.added.length + current.replaced.length : 0;
  return (
    <>
      {about && <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-4 py-1.5 text-xs text-fg-muted" data-learn-origin>
        <Truncate className="min-w-menu flex-1">{targetName(about, review) + (current && "quote" in about ? " · “" + about.quote + "”" : "")}</Truncate>
        <OriginLabel origin={source?.origin} />
        {source && (onSource || (about.kind !== "review" && (item === about.item || onItem))) &&
          <Button size="xs" variant="ghost" onClick={() => jump(source)} data-learn-jump>Source</Button>}
        {current && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
          {count > 0 && !history && <Button size="xs" variant="ghost" data-learn-changes onClick={showChanges}>
            {count === 1 ? "Show change" : "Next change · " + count}
          </Button>}
          <Button size="xs" variant="ghost" aria-pressed={history} onClick={showHistory} data-learn-history
            aria-label={history ? "Back to explanation" : "Revision history"} aria-description={multiple ? "Revision " + current.n + " of " + doc.revisions.length : undefined}>
            {history ? "Back to explanation" : "History"}
            {!history && multiple && <span className="text-fg-muted tabular-nums">{current.n}/{doc.revisions.length}</span>}
          </Button>
        </div>}
      </div>}
      {error && <div role="alert" className="flex max-h-shot shrink-0 items-center gap-2 overflow-auto px-4 py-2 text-sm text-danger wrap-anywhere">{error}
        {n && <Button size="xs" onClick={() => void request()}>Reload</Button>}
      </div>}
      {note && <p role="status" className="shrink-0 px-4 py-2 text-sm text-fg-muted wrap-anywhere" data-learn-made>{note}</p>}
      <div ref={page} tabIndex={0} aria-label={history ? "Revision history" : "Explanation"} className="scroll-gutter relative min-h-0 flex-auto overflow-y-auto overscroll-contain px-4 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-learn-intro:grow-0" data-learn-scroll data-learn-intro={!current || undefined}>
        <div className={current ? "mx-auto grid max-w-measure min-w-0 gap-5" : "grid min-w-0"} data-learn={n}>
          {history && doc ? (
            <div className="grid min-w-0 gap-3">
              <div className="grid gap-1">
                <h2 className="text-lg font-semibold">Revision history</h2>
                <p className="text-sm text-fg-muted">Showing revision {current?.n} of {doc.revisions.length}. Restoring keeps every revision and your draft.</p>
              </div>
              {[...doc.revisions].reverse().map((r) => {
                const cause = r.cause;
                const question = cause.kind !== "dive" && doc.questions.find((q) => q.n === cause.question);
                return <div key={r.n} data-learn-revision={r.n} className="flex min-w-0 items-start gap-3 border-t border-border pt-3 text-sm">
                  <div className="grid min-w-0 flex-1 gap-1 wrap-anywhere">
                    <p className="text-xs text-fg-muted">Revision {r.n} · {localTimestamp(r.at, "second")}</p>
                    <span className="font-medium">{question ? questionTitle(question) : "Personal copy"}</span>
                    <span className="text-xs text-fg-muted">{revisionSummary(r)}</span>
                    {question && question.quotes.length > 0 && <details className="mt-1 text-xs text-fg-muted">
                      <summary className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring">Quoted passages{question.on && " · Revision " + question.on}</summary>
                      {question.quotes.map((q, i) => <div key={i} className="mt-1 pl-2 whitespace-pre-wrap">
                        <blockquote>{q.quote}</blockquote>
                        {q.comment && <p className="font-medium text-fg">{q.comment}</p>}
                      </div>)}
                    </details>}
                    {question && question.read && <AnswerSource source={question.read} git={review.git} />}
                  </div>
                  {current?.n === r.n ? <span className="text-xs text-fg-muted">Current</span> :
                    <Button size="xs" disabled={busy || active} aria-label={"Restore revision " + r.n} data-learn-restore={r.n} onClick={() => restore(r.n)}>Restore</Button>}
                </div>;
              })}
            </div>
          ) : current ? (
            <>
              <div className="grid min-w-0 gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                  <h2 className="mr-auto min-w-0 text-lg font-semibold text-fg wrap-anywhere">{current.document.title}</h2>
                  <div className="flex min-w-0 flex-wrap items-center gap-1 empty:hidden">
                    {doc?.canUndo && <Button size="xs" variant="ghost" disabled={busy || active} onClick={() => void request({ kind: "undo" })} data-learn-undo><Undo2 />Undo to revision {current.parent}</Button>}
                    {!settled && <Hint side="top" hoverOnly label="Ask for a new explanation using the latest code">
                      <Button size="xs" variant="ghost" aria-description="Start a read-only session to rewrite this explanation using the latest code" disabled={busy || active} onClick={() => void request({ kind: "rebuild" })} data-learn-rebuild><RotateCcw />Rebuild</Button>
                    </Hint>}
                  </div>
                </div>
                {question && <p className="line-clamp-2 text-sm text-fg-muted wrap-anywhere" data-learn-cause>
                  {questionTitle(question)}
                </p>}
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-fg-muted empty:hidden">
                  {question?.read && <AnswerSource source={question.read} git={review.git} />}
                  {about && "quote" in about && <details className="min-w-0">
                    <summary className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring">Original selection</summary>
                    <blockquote className="mt-1 pl-3 whitespace-pre-wrap wrap-anywhere">{about.quote}</blockquote>
                  </details>}
                </div>
                {doc?.stale && <p className="text-sm text-warning" data-learn-stale>The code has changed. Rebuild to check the whole explanation against the latest code.</p>}
                {doc?.stale === null && <p className="text-xs text-fg-muted">Couldn’t check whether the code has changed.</p>}
              </div>
              {current.document.passages.map((passage) => (
                <PassageBlock key={passage.id} passage={passage} openFile={file && ((path, line, revision) => { close(); file(path, line, revision); })} canOpen={(path) => !!onFile || review.files.some((f) => f.path === path)}
                  change={changed && current.added.includes(passage.id) ? "New" : changed && current.replaced.includes(passage.id) ? "Updated" : undefined}
                  difference={doc && passageDifference(doc, passage.id, previous)}
                  behind={current.behind?.includes(passage.id)} tip={tip}
                  quote={settled || busy || quotedElsewhere ? undefined : () => add([{ passage: passage.id, quote: passage.text, comment: "" }])} />
              ))}
            </>
          ) : (
            <div className="grid min-w-0 gap-3">
              <h2 className="text-lg font-semibold">{active ? "Writing your explanation…" : "What would you like to understand?"}</h2>
              {about && "quote" in about && <blockquote className="max-h-shot overflow-y-auto pl-3 text-sm whitespace-pre-wrap text-fg-muted wrap-anywhere">{about.quote}</blockquote>}
              {!active && !settled && <p className="text-sm text-fg-muted" data-learn-audience>
                Explain asks {reader} in a separate read-only session. Writers can’t see your question or answer. Leave the question blank for a general explanation.
              </p>}
              {!active && !settled && !error && (!doc || doc.suggestions.kind === "working") &&
                <div role="status" className="min-h-shot text-sm text-fg-muted">{doc ? "Suggesting questions in a private, read-only session…" : "Opening Learn…"}</div>}
              {!active && doc?.suggestions.kind === "ready" && !settled && <div className="grid min-h-shot min-w-0 content-center gap-1">
                <h3 className="text-xs font-medium text-fg-muted">Suggested questions{suggestion && " from " + providerName(suggestion.provider)} · Select to edit</h3>
                {doc.suggestions.questions.map((q, i) => <Button key={i} size="choice" data-learn-suggestion={i} disabled={busy} onClick={() => { edit(withSuggestion(draft, q)); box.current?.focus(); }}>
                  <span className="min-w-0 flex-1 wrap-anywhere">{q}</span><CornerDownLeft aria-hidden className="text-fg-muted" />
                </Button>)}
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
              q.state.kind === "blocked" ? "Needs input · Check Writer details" : q.state.kind === "waiting" ? "Queued" : activeQuestion(q) ? "Writing · You can close Learn" : "Stopped"}</span>
            {(activeQuestion(q) || !settled) && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void request({ kind: activeQuestion(q) ? "stop" : "retry", question: q.n })} data-learn-recovery={q.n}>{activeQuestion(q) ? "Stop" : "Retry"}</Button>}
          </div>)}
      </div>}
      {!settled && <FollowUp hidden={history} doc={doc} draft={draft} busy={busy} box={box} focusQuote={focusQuote}
        selection={selection} edit={edit} add={add} restore={restore} ask={ask} />}
    </>
  );
}

function PassageBlock({ passage, change, difference, quote, openFile, canOpen, behind, tip }: {
  difference?: ReturnType<typeof passageDifference>;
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
      <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-2">
        {!passage.aside && passage.heading && <h3 className="text-base font-semibold wrap-anywhere">{passage.heading}</h3>}
        {change && !passage.aside && <span className="text-xs font-medium text-accent">{change}</span>}
        {quote && <Button className="ml-auto" variant="ghost" size="icon-xs" aria-label={passage.heading ? "Quote passage · " + passage.heading : "Quote passage"} onClick={quote} data-quote-passage={passage.id}><Quote /></Button>}
      </div>
      {difference && <details className="min-w-0 text-sm text-fg-muted" data-learn-difference={difference.revision}>
        <summary className="cursor-pointer rounded-sm text-xs focus-visible:ring-2 focus-visible:ring-ring">
          {difference.before ? "Before" : "Quoted in"} · Revision {difference.revision}
        </summary>
        <div className="mt-1 grid min-w-0 gap-1 pl-2 wrap-anywhere">
          {difference.before ? <>
            {difference.before.heading && difference.before.heading !== passage.heading && <span>{difference.before.heading}</span>}
            <Markdown source={difference.before.text} />
            {difference.before.citations.map((c, i) => <div key={i} className="grid min-w-0 gap-1">
              <span className="font-mono">{c.file}{c.lines && " · " + c.lines.from}</span>
              <CodeBox text={c.code} label={c.caption} />
            </div>)}
          </> : difference.quotes.map((q, i) => <blockquote key={i} className="whitespace-pre-wrap">{q.quote}</blockquote>)}
        </div>
      </details>}
      {behind && <p className="text-xs text-warning" data-learn-behind>This passage still describes earlier code.</p>}
      <div data-quote-body={passage.id}><Markdown source={passage.text} className="text-base/relaxed" /></div>
      {passage.citations.map((c, i) =>
        <div key={i} className="grid min-w-0 gap-1.5 text-sm wrap-anywhere" data-learn-citation={c.file}>
          <div className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
            <span className="min-w-0 flex-1 font-mono">{c.file}{c.lines ? " · " + c.lines.from + (c.lines.to === c.lines.from ? "" : "–" + c.lines.to) : ""}</span>
            {c.revision && <details className="min-w-0">
              <summary className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring">Commit</summary>
              <span className="font-mono wrap-anywhere">{c.revision}</span>
            </details>}
            {c.revision && openFile && canOpen(c.file) && <Button size="xs" variant="ghost" onClick={() => openFile(c.file, c.lines?.from, c.revision ?? undefined)}>{c.revision === tip ? "Open file" : "Open latest file"}</Button>}
          </div>
          <p>{c.caption}</p>
          <CodeBox text={c.code} label={c.revision && c.revision === tip ? "Latest code" : !tip && c.revision ? "Quoted code" : "Earlier code"} />
        </div>)}
    </>
  );
  return (
    <section tabIndex={-1} className="grid min-w-0 gap-2 focus-visible:outline-2 focus-visible:outline-ring" data-change={change} data-passage={passage.id}>
      {passage.aside ? <details data-learn-aside>
        <summary className="cursor-pointer rounded-sm text-sm font-medium wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">{passage.heading || "More detail"}{change && " · " + change}</summary>
        <div className="grid min-w-0 gap-2 pt-2">{content}</div>
      </details> : content}
    </section>
  );
}
