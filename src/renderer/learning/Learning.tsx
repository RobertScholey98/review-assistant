import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, Library, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Truncate } from "@/components/ui/truncate";
import type { LearnN, LearnStart, LearnView } from "../../core/learning/types";
import type { ChainAnchor, ItemId, ReviewId, ReviewView, SectionId } from "../../core/types";
import type { Api } from "../api";
import { LearnIntegration } from "./integration";
import { seenIn, targetName } from "../feedback/conversation";
import { activeQuestion, learnTitle, matches } from "./model";
import { Document } from "./Document";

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
type Tools = { review: ReviewView; item?: ItemId; open: (target: Target) => void };
export const LearnContext = createContext<Tools | null>(null);

export function useLearning(props: Props, initial?: LearnN, dismiss?: () => void) {
  const { review, item, api, refresh } = props;
  const [active, setActive] = useState<{ target: Target; serial: number; start?: ReturnType<Api["openLearn"]> } | undefined>(initial ? { target: initial, serial: 0 } : undefined);
  const serial = useRef(0);
  const open = (target: Target) => {
    const start = typeof target === "object" ? api.openLearn(review.review.id, target) : undefined;
    if (start) void start.then((r) => { if (r.ok) refresh(); });
    setActive({ target, serial: ++serial.current, start });
  };
  const tools = review.privateRuntime || review.ownership === "peer" ? { review, item, open } : null;
  const close = () => { setActive(undefined); dismiss?.(); };
  const dialog = tools && active && (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent size="page" className="max-h-full min-h-thumb w-sheet min-w-popover-lg max-w-full resize"
        initialFocus={() => document.querySelector<HTMLElement>("[data-learn-dialog] [data-learn-words], [data-learn-dialog] [data-learn-search]") ?? true}
        data-learn-dialog data-no-dive>
        <DialogHeader heading={active.target === "library" ? "Learning library" : "Learn"}>
          {active.target !== "library" && <Button size="xs" variant="ghost" onClick={() => open("library")} data-learn-library><Library />Library</Button>}
        </DialogHeader>
        <DialogDescription className="sr-only">Private explanations for this review. You can close this window while an answer is being written.</DialogDescription>
        {active.target === "library" ? <LibraryList {...props} open={open} close={close} /> :
          <Document key={active.serial} {...props} target={active.target} start={active.start} close={close} />}
      </DialogContent>
    </Dialog>
  );
  return { tools, dialog };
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
  return tools && <Button size="xs" variant="ghost" onClick={() => tools.open("library")} data-learn-library><Library />Library</Button>;
}

export function LearnTools({ about }: { about: ChainAnchor }) {
  const tools = useContext(LearnContext);
  if (!tools) return null;
  const { review, open } = tools;
  return (
    <>
      {!review.review.settledAt && <Button variant="ghost" size="xs" onClick={() => open({ about, seen: seenIn(review) })} data-learn-new><BookOpen />Learn</Button>}
      <LibraryButton />
      <SourceLinks />
    </>
  );
}

export function SourceLinks({ section }: { section?: SectionId }) {
  const tools = useContext(LearnContext);
  if (!tools) return null;
  const docs = tools.review.learning?.filter(({ source: { about } }) => {
    if (about.kind === "review") return !tools.item && !section;
    if (about.item !== tools.item) return false;
    return (about.kind === "item" ? undefined : about.kind === "diff" ? "files" : about.section) === section;
  });
  if (!docs?.length) return null;
  return (
    <div className="grid w-full min-w-0 gap-0.5" data-no-dive>
      {docs.map((doc) => <Button key={doc.n} size="choice" variant="ghost" onClick={() => tools.open(doc.n)} data-learn-source={doc.n}>
        <BookOpen aria-hidden /><Truncate className="min-w-0 flex-1">{learnTitle(doc)}</Truncate>
        <span className="text-xs text-fg-muted">{doc.questions.some(activeQuestion) ? "Writing…" : doc.stale ? "Code changed" : "Personal"}</span>
      </Button>)}
    </div>
  );
}

function LibraryList({ api, review, open, close }: Props & { open: Tools["open"]; close: () => void }) {
  const { related, onRelated } = useContext(LearnIntegration);
  const [id, pick] = useState(review.review.id);
  const [query, search] = useState("");
  const [docs, setDocs] = useState<readonly LearnView[] | undefined>(review.learning);
  const [error, fail] = useState("");
  const [retry, reload] = useState(0);
  useEffect(() => {
    let current = true;
    fail("");
    setDocs(id === review.review.id ? review.learning : undefined);
    void api.learnList(id).then((r) => {
      if (!current) return;
      if (r.ok) setDocs(r.data);
      else fail(r.error.message);
    });
    return () => { current = false; };
  }, [api, id, review.learning, retry]);
  const title = (doc: LearnView) => {
    const { about } = doc.source;
    return id === review.review.id && about.kind !== "review" ? review.items.find((i) => i.id === about.item)?.title : undefined;
  };
  const results = docs?.filter((doc) => matches(doc, query, title(doc))).reverse();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" data-learning-library>
      {onRelated && !!related?.length && <div className="flex flex-wrap gap-1">
        {[{ id: review.review.id, title: "This review" }, ...related].map((r) =>
          <Button key={r.id} size="xs" variant="ghost" aria-pressed={id === r.id} onClick={() => { if (r.id !== id) { pick(r.id); setDocs(undefined); } }}>{r.title}</Button>)}
      </div>}
      <label className="flex items-center gap-2"><Search className="size-4 text-fg-muted" />
        <Input autoFocus type="search" aria-label="Search explanations" placeholder="Search explanations, questions and code" value={query} onChange={(e) => search(e.target.value)} data-learn-search />
      </label>
      {error && <p role="alert" className="text-sm text-danger">{error} <Button size="xs" onClick={() => reload(retry + 1)}>Retry</Button></p>}
      {!error && !results?.length && <p className="text-sm text-fg-muted">{!docs ? "Reading library…" : query ? "No matching explanations." : "Select a passage and choose Learn to start a personal explanation."}</p>}
      <ul className="min-h-0 overflow-y-auto">
        {results?.map((doc) => <li key={doc.n}>
          <Button variant="ghost" size="choice" data-learn-open={doc.n} onClick={() => {
            if (id === review.review.id) open(doc.n);
            else { close(); onRelated?.(id, doc.n); }
          }}>
            <div className="grid min-w-0 gap-1 py-1.5">
              <span className="line-clamp-2 text-base font-semibold wrap-anywhere">{learnTitle(doc)}</span>
              <span className="text-xs text-fg-muted wrap-anywhere">{title(doc) || targetName(doc.source.about)} · {doc.questions.some(activeQuestion) ? "Writing…" : doc.stale ? "Code changed" : doc.current ? "Revision " + doc.current.n : "No explanation yet"}</span>
            </div>
          </Button>
        </li>)}
      </ul>
    </div>
  );
}
