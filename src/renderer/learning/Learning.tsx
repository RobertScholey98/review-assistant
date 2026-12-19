import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, ChevronRight, Library, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { LearnN, LearnStart, LearnView } from "../../core/learning/types";
import type { ChainAnchor, ItemId, ReviewId, ReviewView, SectionId } from "../../core/types";
import type { Api } from "../api";
import { LearnIntegration } from "./integration";
import { privateProblem, seenIn, targetName } from "../feedback/conversation";
import { activeQuestion, explanationSubject, itemExplanation, learnHint, learnMemory, learnStatus, learnTitle, matches, readDraft } from "./model";
import { Document } from "./Document";
import { OwnerWindow, useAskedIn } from "../hooks/use-owner-window";
import { find } from "../panes/windows";

export { LearnIntegration } from "./integration";

type Props = {
  api: Api;
  review: ReviewView;
  refresh: () => void;
  item?: ItemId;
  onItem?: (item: ItemId) => void;
  onDiff?: (path: string) => void;
};
type Target = LearnN | LearnStart | "library";
type Tools = { review: ReviewView; item?: ItemId; open: (target: Target, question?: string) => void };
export const LearnContext = createContext<Tools | null>(null);

export function useLearning(props: Props, initial?: LearnN, dismiss?: () => void) {
  const { review, item, api, refresh } = props;
  const [active, setActive] = useState<{ target: Target; question?: string; serial: number; start?: ReturnType<Api["openLearn"]> } | undefined>(initial ? { target: initial, serial: 0 } : undefined);
  const [query, search] = useState("");
  const serial = useRef(0);
  const open = (target: Target, question?: string) => {
    const start = typeof target === "object" ? api.openLearn(review.review.id, target) : undefined;
    if (start) void start.then((r) => { if (r.ok) refresh(); });
    setActive({ target, question, serial: ++serial.current, start });
  };
  const { memory } = useContext(LearnIntegration);
  const resumeItem = (id: ItemId) => {
    const store = learnMemory(review.review.id, memory);
    const previous = itemExplanation(review.learning ?? [], id, n => readDraft(store.load("draft", n)));
    open(previous?.n ?? { about: { kind: "item", item: id }, seen: seenIn(review) });
  };
  const tools = review.privateRuntime || review.ownership === "peer" ? { review, item, open } : null;
  const close = () => { setActive(undefined); search(""); dismiss?.(); };
  // The Diff can ask for this as well as the page it belongs to, from another window.
  const asked = useAskedIn(!!active);
  const dialog = tools && active && (
    <OwnerWindow value={asked}><Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent size="page"
        initialFocus={() => find("[data-learn-dialog] [data-learn-words], [data-learn-dialog] [data-learn-search]") ?? true}
        data-learn-dialog data-no-dive>
        <DialogHeader heading={active.target === "library" ? "Learning library" : "Learn"}>
          {active.target !== "library" && <span className="text-xs text-fg-muted">Private · Read-only</span>}
          {item && typeof active.target === "number" && !review.review.settledAt &&
            <Hint side="bottom" label={learnHint}><Button size="xs" variant="ghost" data-new-explanation
              onClick={() => open({ about: { kind: "item", item }, seen: seenIn(review) })}>New explanation</Button></Hint>}
          {active.target !== "library" && <Button size="xs" variant="ghost" onClick={() => open("library")} data-learn-library><Library />Library</Button>}
        </DialogHeader>
        <DialogDescription className="sr-only">Private explanations for this review. You can close this window while an answer is being written.</DialogDescription>
        {active.target === "library" ? <LibraryList {...props} query={query} search={search} open={open} close={close} /> :
          <Document key={active.serial} {...props} initialQuestion={active.question} target={active.target} start={active.start} close={close} />}
      </DialogContent>
    </Dialog></OwnerWindow>
  );
  return { tools, dialog, resumeItem };
}

export function Learning({ children, ...props }: Props & { children: ReactNode }) {
  const { tools, dialog } = useLearning(props);
  return <LearnContext.Provider value={tools}>{children}{dialog}</LearnContext.Provider>;
}

/** Resume a document from Activity even when its original page is not mounted. */
export function ResumeLearning({ n, dismiss, ...props }: Props & { n: LearnN; dismiss(): void }) {
  return useLearning(props, n, dismiss).dialog;
}

export function LibraryButton() {
  const tools = useContext(LearnContext);
  return tools && (!tools.review.privateRuntime || !!tools.review.learning?.length) && <Button size="xs" variant="ghost" onClick={() => tools.open("library")} data-learn-library><Library />Library</Button>;
}

export function LearnTools({ about }: { about: ChainAnchor }) {
  const tools = useContext(LearnContext);
  if (!tools) return null;
  const { review, open } = tools;
  return (
    <>
      {!review.privateRuntime && !review.review.settledAt && <Hint side="top" label={learnHint} disabled={!review.privateRuntime}>
        <Button variant="ghost" size="xs" aria-description={review.privateRuntime ? learnHint : undefined} aria-haspopup="dialog"
          onClick={() => open({ about, seen: seenIn(review) })} data-learn-new><BookOpen />Learn{review.privateRuntime && " · Suggest questions"}</Button>
      </Hint>}
      <LibraryButton />
      <SourceLinks />
    </>
  );
}

export function SourceLinks({ section }: { section?: SectionId }) {
  const tools = useContext(LearnContext);
  const { memory } = useContext(LearnIntegration);
  const [expanded, setExpanded] = useState(false);
  const [selected, select] = useState<LearnN>();
  if (!tools) return null;
  const store = learnMemory(tools.review.review.id, memory);
  const docs = tools.review.learning?.filter(({ source: { about } }) => {
    if (about.kind === "review") return !tools.item && !section;
    if (about.item !== tools.item) return false;
    return (about.kind === "item" ? undefined : about.kind === "diff" ? "files" : about.section) === section;
  });
  if (!docs?.length) return null;
  const links = docs.map(doc => {
    const draft = readDraft(store.load("draft", doc.n));
    return {
      doc, status: learnStatus(doc, draft),
      draft: !!draft.text.trim() || draft.quotes.length > 0,
      pending: doc.questions.some(activeQuestion) || doc.suggestions.kind === "working",
    };
  });
  // A suggestions-only record is still reachable through Learn and the
  // library. It isn't a conversation to display above the item.
  const visible = links.filter(link => section || link.doc.current || link.doc.questions.length || link.draft);
  if (!visible.length) return null;
  const grouped = visible.length > 2;
  // Keep the same keyed opener mounted while the sheet is open, even if
  // an answer finishes or the draft is submitted before focus returns.
  const collapsed = grouped && !expanded;
  const resume = collapsed ? visible.find(link => link.doc.n === selected)
    ?? visible.findLast(link => link.draft || link.pending) : undefined;
  const drafts = visible.filter(link => link.draft).length;
  const pending = visible.filter(link => link.pending).length;
  return (
    <div className="flex w-full min-w-0 flex-wrap gap-0.5" data-no-dive>
      {grouped && <Button variant="ghost" size="choice" className="w-fit max-w-full"
        aria-expanded={expanded} data-learn-sources
        onClick={() => setExpanded(!expanded)}>
        <ChevronRight aria-hidden className={expanded ? "rotate-90" : undefined} />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-fg-muted">
          <span>{visible.length} explanations</span>
          {drafts > (resume?.draft && !resume.pending ? 1 : 0) && <span className="text-xs">{drafts} {drafts === 1 ? "draft" : "drafts"}</span>}
          {pending > (resume?.pending ? 1 : 0) && <span className="text-xs">{pending} pending</span>}
        </span>
      </Button>}
      {visible.map(link => {
        if (collapsed && link !== resume) return null;
        const { doc, status } = link;
        return <Button key={doc.n} size="choice" variant="ghost" aria-haspopup="dialog" data-learn-source={doc.n}
          className={collapsed ? "min-w-0 flex-1 basis-picker" : undefined}
          onClick={() => { select(doc.n); tools.open(doc.n); }}>
          <BookOpen aria-hidden /><Truncate className={collapsed ? undefined : "flex-1"}>{explanationSubject(doc)}</Truncate>
          <span className="text-xs text-fg-muted">{status}</span>
        </Button>;
      })}
    </div>
  );
}

function LibraryList({ api, review, open, close, query, search }: Props & {
  open: Tools["open"]; close: () => void; query: string; search: (q: string) => void;
}) {
  const { related, onRelated, memory } = useContext(LearnIntegration);
  const [id, pick] = useState(review.review.id);
  const store = learnMemory(id, memory);
  const here = id === review.review.id;
  const reviews = [{ id: review.review.id, title: "This review" }, ...(related ?? [])];
  const [docs, setDocs] = useState<readonly LearnView[] | undefined>(review.learning);
  const [error, fail] = useState("");
  const [retry, reload] = useState(0);
  useEffect(() => {
    let current = true;
    fail("");
    if (here && review.learning) setDocs(review.learning);
    void api.learnList(id).then((r) => {
      if (!current) return;
      if (r.ok) setDocs(r.data);
      else fail(privateProblem(r.error.message));
    });
    return () => { current = false; };
  }, [api, id, review.learning, retry]);
  const title = (doc: LearnView) => {
    const { about } = doc.source;
    return id === review.review.id && about.kind !== "review" ? review.items.find((i) => i.id === about.item)?.title : undefined;
  };
  const results = docs?.map((doc) => ({ doc, draft: here ? readDraft(store.load("draft", doc.n)) : undefined }))
    .filter(({ doc, draft }) => matches(doc, query, title(doc), draft)).reverse();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4" data-learning-library>
      {onRelated && !!related?.length && <Select value={id} items={Object.fromEntries(reviews.map((r) => [r.id, r.title]))} onValueChange={(next) => {
        if (next && id !== next) { pick(next); setDocs(undefined); }
      }}>
        <SelectTrigger aria-label="Search in review" className="w-full min-w-0"><SelectValue className="min-w-0" /></SelectTrigger>
        <SelectContent>{reviews.map((r) => <SelectItem key={r.id} value={r.id}><span className="wrap-anywhere">{r.title}</span></SelectItem>)}</SelectContent>
      </Select>}
      <label className="flex items-center gap-2"><Search className="size-4 text-fg-muted" />
        <Input autoFocus type="search" aria-label="Search explanations" placeholder="Search explanations, questions, drafts and code" value={query} onChange={(e) => search(e.target.value)} data-learn-search />
      </label>
      {error && <p role="alert" className="text-sm text-danger">{error} <Button size="xs" onClick={() => reload(retry + 1)}>Retry</Button></p>}
      {!error && !results?.length && <p role="status" className="text-sm text-fg-muted">{!docs ? "Reading library…" : query ? "No matching explanations." : "Select a passage and choose Learn to start a personal explanation."}</p>}
      {!!results?.length && <p className="text-xs text-fg-muted" role="status">{results.length} {results.length === 1 ? "explanation" : "explanations"}</p>}
      <ul className="min-h-0 overflow-y-auto px-1 py-1">
        {results?.map(({ doc, draft }) => <li key={doc.n}>
          <Button variant="ghost" size="choice" data-learn-open={doc.n} onClick={() => {
            if (id === review.review.id) open(doc.n);
            else { close(); onRelated?.(id, doc.n); }
          }}>
            <span className="grid min-w-0 flex-1 gap-1 py-1.5">
              <span className="line-clamp-2 text-base font-semibold wrap-anywhere">{learnTitle(doc)}</span>
              <span className="flex flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
                <span className="font-medium text-fg" data-learn-status>{learnStatus(doc, draft)}</span>
                <span className="wrap-anywhere">{targetName(doc.source.about, here ? review : undefined)}</span>
              </span>
              {(draft?.text || doc.source.origin.excerpt) && <span className="line-clamp-2 text-sm font-normal text-fg-muted wrap-anywhere">
                {draft?.text ? "Draft · " + draft.text : doc.source.origin.excerpt}
              </span>}
            </span>
          </Button>
        </li>)}
      </ul>
    </div>
  );
}
