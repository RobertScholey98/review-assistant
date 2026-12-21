import { ArrowRight, Check } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import type { ChainN, ItemId, ReviewView } from "../core/types";
import { copyText, chainCounts, commentGroups, GONE_LINE, writerQuestions, type MessageFilter, type CommentGroup, type CommentRow } from "./commentsPage";
import type { Api } from "./api";
import { DismissClarification } from "./feedback/Clarification";
import { clarificationPair, outcome, targetName } from "./feedback/conversation";
import { Message } from "./feedback/Message";
import { LibraryButton, Learning } from "./learning/Learning";
import { FilterChips } from "./FilterChips";
import { useBusy, useSay } from "./hooks";
import type { Notice } from "./notice";
import { Prose, Section } from "./page";
import { ChainStateTag } from "./status";
import type { Act } from "./api";
import { OpenTopic } from "./feedback/TopicLink";
import { adrift, copyText as writeClipboard } from "./panes/windows";

/** How long Copy all reads Copied after a copy. */
const COPIED_MS = 2000;
const MESSAGE_FILTERS = { all: "All", questions: "Questions", open: "Open", working: "In progress", waiting: "Reply ready", approved: "Resolved" };

/**
 * One chain as a row: its state, what it is about, the start of the user's first words and of the latest reply, and how
 * many entries it has, as plain words the user can select and copy. Open takes the user to the chain. A chain whose item
 * was removed opens nowhere and says so, and while the user hasn't approved it, Approve is the one place it can be.
 */
function Row({ row, gone, onOpen, onApprove, children, clarification }: { children?: ReactNode; clarification?: number; row: CommentRow; gone: boolean; onOpen: () => void; onApprove: (() => Promise<void>) | null }) {
  const [busy, run] = useBusy();
  return (
    <li tabIndex={-1} className="grid min-w-0 gap-1.5 rounded-md p-3 ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring" data-comment-row={row.n} data-chain-state={row.state}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {!children && <ChainStateTag state={row.state} />}
        <span className="min-w-0 text-xs text-fg-muted wrap-anywhere" data-comment-about>
          <Prose text={row.about} />
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className="text-xs text-fg-muted tabular-nums" data-comment-entries>
            {row.entries}
          </span>
          {!gone && (
            <Button variant={clarification ? "accent" : "ghost"} size="xs" aria-label={`${clarification ? "Reply to" : "Open"} ${row.name}`} onClick={onOpen} data-comment-open data-clarification-reply={clarification}>
              {clarification ? "Reply" : "Open"}
              <ArrowRight aria-hidden />
            </Button>
          )}
          {gone && onApprove !== null && (
            <Button variant="ghost" size="xs" aria-label={`${children ? "Resolve" : "Approve"} ${row.name}`} disabled={busy} onClick={() => void run(onApprove)} data-comment-approve>
              <Check aria-hidden />
              {children ? "Resolve" : "Approve"}
            </Button>
          )}
        </span>
      </div>
      {row.quote !== null && (
        <p className="min-w-0 pl-3 text-sm text-fg-muted wrap-anywhere" data-comment-quote>
          {row.quote}
        </p>
      )}
      {children ?? (
        <>
          <p className="min-w-0 text-sm wrap-anywhere" data-comment-first>
            <span className="text-fg-muted">{row.first.who}: </span>
            <Prose text={row.first.words} />
          </p>
          {row.reply !== null && (
            <p className="min-w-0 text-sm wrap-anywhere" data-comment-reply>
              <span className="text-fg-muted">{row.reply.who}: </span>
              <Prose text={row.reply.words} />
            </p>
          )}
        </>
      )}
      {gone && (
        <p className="text-xs text-fg-muted" data-comment-gone>
          {GONE_LINE}
        </p>
      )}
    </li>
  );
}

/**
 * The Comments page: every chain of the review under what it is about, the whole review first, then each item in the
 * review's order, then the items that were removed. A filter by state shows one state's chains, and is part of the
 * page's address, so Back returns to it. Copy all puts the chains it shows on the clipboard as plain text, for a pull
 * request on a colleague's branch. A settled review has the page too, and its rows still open their chains.
 */
export function CommentsPage({
  review,
  api,
  refresh,
  filter: selected,
  onQuestion,
  onFilter,
  onOpen,
  returnTo,
  act,
  showNotice,
}: {
  review: ReviewView;
  api?: Api;
  refresh?: () => void;
  filter: MessageFilter;
  onQuestion: (item: ItemId, text: string) => void;
  onFilter: (filter: MessageFilter) => void;
  /** Opens a chain on its item, or on the overview for one about the whole review. */
  onOpen: (item: ItemId | null, chain: ChainN) => void;
  /** The chain whose row takes the focus as the page comes back, as after Back from the chain it opened. */
  returnTo: ChainN | null;
  act: Act;
  showNotice: (notice: Notice) => void;
}) {
  const [say, live] = useSay("data-comments-live");
  const page = useRef<HTMLDivElement>(null);
  const openTopic=useContext(OpenTopic)?.topic;
  const [copied, setCopied] = useState(false);
  const [preview, showPreview] = useState<string>();
  const [refused, setRefused] = useState<ChainN>();
  const settled = review.review.settledAt !== null;

  const chains = useMemo(() => new Map([...review.chains, ...review.itemChains].map((chain) => [chain.n, chain])), [review]);
  const filter = selected === "questions" ? "all" : selected;
  const onlyQuestions = (selected === "questions");
  const prompts = writerQuestions(review).filter(q => q.chain || !settled);
  const unasked = prompts.filter(q => !q.chain);
  const questions = onlyQuestions ? prompts : unasked;
  const counts = chainCounts(review);
  const totals = { ...counts, all: counts.all + unasked.length, questions: prompts.length };
  const groups: readonly CommentGroup[] = useMemo(() => {
    if (onlyQuestions) return [];
    const groups = commentGroups(review, filter);

    const needsReply = (row: CommentRow) => !!chains.get(row.n)?.ask?.clarification;
    return groups.map(group => ({
      ...group, rows: [...group.rows].sort((a, b) => Number(needsReply(b)) - Number(needsReply(a))),
    })).sort((a, b) => Number(b.rows.some(needsReply)) - Number(a.rows.some(needsReply)));
  }, [review, filter, chains, onlyQuestions]);

  const prepareCopy=()=>{
    const numbers=new Set(questions.flatMap(q=>q.chain?[q.chain]:[]));
    const transcript=copyText(onlyQuestions ? {...review,chains:[],itemChains:review.itemChains.filter(c=>numbers.has(c.n))} : review,filter);
    const prompts=questions.filter(q=>!q.chain).map(q=>q.title+"\n"+q.text);
    showPreview([...prompts,transcript].filter(Boolean).join("\n\n"));
  };
  const copy=async()=>{
    if(!preview) return;
    try {
      await writeClipboard(preview);
      setCopied(true);
      showPreview(undefined);
      say("Copied the preview to the clipboard.");
    } catch {
      showNotice({title:"Couldn’t copy these words",detail:"Select the preview to copy it manually.",tone:"warning"});
    }
  };
  useEffect(()=>{showPreview(undefined);setCopied(false);},[review.review.id,selected]);

  // The page arrives with the focus on the row it was left by, or with the focus lost, as when the overview's count that
  // opened it went, on the filter that shows. A press in the sidebar keeps its focus there.
  useLayoutEffect(() => {
    const root = page.current;
    if (root === null) return;
    const row = returnTo === null ? null : root.querySelector<HTMLElement>(`[data-comment-row="${returnTo}"] [data-comment-open]`);
    if (row != null) {
      row.focus({ preventScroll: true });
      // The workspace puts a page it changes to at its top after this, so the row comes into view a frame later.
      requestAnimationFrame(() => row.scrollIntoView({ block: "center" }));
      return;
    }
    if (adrift(root)) root.querySelector<HTMLElement>("[data-filter-chip][aria-pressed='true']")?.focus();
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const pick = (next: MessageFilter) => {
    onFilter(next);
    say((MESSAGE_FILTERS[next] + " · " + totals[next]));
  };
  /** Approves a removed item's chain. Its button goes with the approval, so the row keeps the focus. */
  const approve = (n: ChainN) => async () => {
    setRefused(undefined);
    const expected = chains.get(n)?.expected;
    if (!expected || !(await act({ kind: "approve_chain", chain: n, expected }))) {
      setRefused(n);
      refresh?.();
      return;
    }
    say("Conversation resolved.");
    page.current?.querySelector<HTMLElement>(`[data-comment-row="${n}"]`)?.focus();
  };

  return (
    <div ref={page} className="grid min-w-0 gap-4" data-comments-page={selected}>
      <header className="flex min-w-0 items-start gap-4">
        <div className="min-w-0 flex-1">
          {<PageHeader heading="Conversations" description={review.ownership === "peer" ? "Private conversations. Preview a message to copy feedback for the author." : undefined} />}
        </div>
        {totals[selected]>0 && <Button variant="outline" onClick={prepareCopy} data-copy-all>{copied?"Copied":"Copy all"}</Button>}
        {api && <Learning api={api} review={review} refresh={refresh ?? (() => {})}>
          <LibraryButton />
        </Learning>}

      </header>
      {preview && <section className="grid gap-2 rounded-md border border-border p-3 text-sm" data-copy-preview>
        <p>Review before copying. This includes private questions, answers and unsent feedback in the selected conversations.</p>
        <textarea aria-label="Copy preview" readOnly value={preview} rows={8} className="w-full rounded bg-app p-2"/>
        <div className="flex flex-wrap gap-2">
          <Button onClick={()=>void copy()}>Copy preview</Button>
          <Button variant="ghost" onClick={()=>showPreview(undefined)}>Cancel</Button>
        </div>
      </section>}
      {<FilterChips label="Which conversations to show" labels={MESSAGE_FILTERS} counts={totals} keep={["all"]} value={selected} onChange={pick} />}
      {filter === "all" && questions.length > 0 && <Section heading="Questions from the writer">
        <ul className="grid min-w-0 gap-1">
          {questions.map(({ item, title, text, chain: n }, index) => {
            const thread = n && chains.get(n);
            return <li key={item + ":" + index} data-comment-row={n}>
              <button type="button" onClick={() => n ? onOpen(item, n) : onQuestion(item, text)}
                data-writer-question={n ? undefined : item} data-comment-open={n ? "" : undefined}
                className="flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring">
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className="text-base font-medium wrap-anywhere"><Prose text={text} /></span>
                  <span className="text-sm text-fg-muted wrap-anywhere"><Prose text={title} /></span>
                </span>
                {thread && <span className="text-xs text-fg-muted">{outcome(thread)}</span>}
                <ArrowRight aria-hidden className="size-4 shrink-0" />
              </button>
            </li>;
          })}
        </ul>
      </Section>}
      {groups.length === 0 && !(filter === "all" && questions.length) ? (
        <p className="text-sm text-fg-muted" data-comments-empty>
          {onlyQuestions ? "No questions from the writer." : (filter === "all" ? "Ask a question on the review or select a passage to start a conversation." : "No conversations match this filter.")}
        </p>
      ) : (
        groups.map((group) => (
          <Section key={group.key} heading={group.title} aside={undefined} data-comment-group={group.key}>
            <ul className="grid min-w-0 gap-2">
              {group.rows.map((row) => {
                const chain = chains.get(row.n);
                const message = (chain?.anchor.kind === "diff") ? { ...row, about: targetName(chain.anchor) }
                  : (chain?.anchor.kind === "section") && chain.anchor.section === "needs"
                    ? { ...row, about: "Review writer", quote: chain.anchor.quote } : row;
                const pending = !settled && chain ? clarificationPair(chain) : undefined;
                return <Row key={row.n} row={message} clarification={pending?.seq} gone={group.gone} onOpen={() => onOpen(group.item, row.n)} onApprove={group.gone && !pending && !settled && row.state !== "approved" ? approve(row.n) : null}>
                  {chain ? <>
                    {group.gone && openTopic && <div><Button variant="outline" size="xs" onClick={()=>openTopic(row.n)}>View history and requests</Button></div>}
                    <Message review={review} chain={chain} api={api} refresh={refresh} />
                    {refused === row.n && row.state !== "approved" && <p role="alert" className="text-sm text-danger">
                      Could not resolve this conversation. Check the latest messages and any pending work.
                    </p>}
                    {pending && <div className="flex min-w-0 flex-wrap justify-end gap-1.5">
                      <DismissClarification key={pending.seq} chain={chain} resolve={approve(row.n)} />
                    </div>}
                  </> : null}
                </Row>;
              })}
            </ul>
          </Section>
        ))
      )}
      {live}
    </div>
  );
}
