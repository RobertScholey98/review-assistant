import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import type { ChainView, ListedChain, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { commentLabel } from "../progress/work";
import { Prose } from "../page";
import { ChatSender, incomingMessage, outgoingMessage } from "./ChatSender";
import { AnswerMarkdown } from "./AnswerReferences";
import { DirectQuestion, OriginLabel, ReplyEvidence, ReplySession } from "./EvidenceLabel";
import { entryDetails } from "./evidence";
import { clarificationPair, outcome, privateProblem } from "./conversation";
import { FeedbackButton } from "./Promotion";
import { ReplyQuestion } from "../document/ReplyQuestion";
import { opinionFor, opinionKey, subscribeOpinions } from "./opinion";

export function Message({ review, chain, api, refresh }: { review: ReviewView; chain: ListedChain | ChainView; api?: Api; refresh?: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState<ChainView>();
  const [error, fail] = useState("");
  const { anchor, n, entries, origin } = chain;
  const peer = review.ownership === "peer";
  const sameLog = full?.entries.at(-1)?.seq === entries.at(-1)?.seq && full?.state === chain.state;
  const details = "ask" in chain ? chain : sameLog ? full : undefined;
  const pending = clarificationPair(details ?? chain);
  const last = pending?.reply ?? entries.at(-1);
  const latest = pending?.question ?? entries.findLast((e) => e.kind !== "reply");
  const source = last && details?.ask?.sources?.[last.seq];
  const earlier = source && (review.git.kind !== "ok" || source.tip !== review.git.tipSha || source.base !== review.git.mergeBase);
  const summary = last?.kind === "reply" && !expanded ? entryDetails(review, details ?? chain, last) : undefined;
  const gone = "gone" in chain && chain.gone;
  const comparisons = () => entries.flatMap(entry => {
    if (entry.kind !== "reply") return [];
    const identity = opinionKey(review.review.id, n, entry.seq, entry.at);
    return opinionFor(identity) ? [{ entry, identity }] : [];
  });
  const opinions = useSyncExternalStore(subscribeOpinions, () => comparisons().length, () => 0);
  // ListedChain may omit private answer metadata. Fetch only an expanded item's log.
  useEffect(() => {
    if (!api || !expanded || gone || anchor.kind === "review" || "ask" in chain) return;
    let live = true;
    fail("");
    void api.item(review.review.id, anchor.item).then((r) => {
      if (!live) return;
      if (!r.ok) return fail(privateProblem(r.error.message));
      const log = r.data.chains.find((c) => c.n === n);
      if (!log || log.entries.at(-1)?.seq !== entries.at(-1)?.seq || log.state !== chain.state) return fail("This conversation changed. Reopen it to read the latest answer.");
      setFull(log);
    });
    return () => { live = false; };
  }, [api, review.review.id, expanded, gone, n, entries.at(-1)?.seq, chain.state]);
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span className={pending ? "font-semibold text-warning" : "font-medium text-fg"} data-message-outcome>{outcome(details ?? chain)}</span>
        {!expanded && latest?.kind === "request" && <span>{commentLabel({ chain: n, seq: latest.seq })}</span>}
        <OriginLabel origin={origin} chain={chain} />
        {summary?.session && <ReplySession session={summary.session} />}
        {api && review.privateRuntime && opinions > 0 && comparisons().map(({ entry, identity }) => {
          const info = entryDetails(review, details ?? chain, entry);
          return <ReplyQuestion key={identity} savedOnly identity={identity} api={api} review={review} chain={n}
            entry={entry.seq} label={info.label} requestLabel={info.requestLabel} quote={info.text} refresh={refresh ?? (() => {})} />;
        })}
        {peer && latest && <FeedbackButton review={review} about={anchor} tip={origin?.tip} text={latest.text} />}
      </div>
      {details?.ask?.problem && <p role="alert" className="text-danger wrap-anywhere" data-ask-problem>{privateProblem(details.ask.problem)}</p>}
      {!expanded && latest && <p className="line-clamp-3 wrap-anywhere" data-comment-first><Prose text={latest.text} /></p>}
      {summary && last?.kind === "reply" && <div className="grid min-w-0 gap-1">
        {summary.targets.filter(q => q.seq !== latest?.seq).map(q =>
          <span key={q.seq} className="line-clamp-2 text-xs text-fg-muted wrap-anywhere">In reply to {"chain" in q && commentLabel(q) + " · "}“<Prose text={q.text} />”</span>)}
        <p className="line-clamp-3 text-fg-muted wrap-anywhere" data-comment-reply>
          <span className="font-medium text-fg">{summary.label} · </span><Prose text={summary.text} />
        </p>
        {(pending || earlier || source?.partial || last.by.kind === "author") &&
          <ReplyEvidence review={review} chain={details ?? chain} entry={last} api={api} refresh={refresh} />}
      </div>}
      <details onToggle={(e) => setExpanded(e.currentTarget.open)} data-message-log>
        <summary className="cursor-pointer rounded-sm text-xs text-fg-muted focus-visible:ring-2 focus-visible:ring-ring">{expanded ? "Hide conversation" : "Read conversation"}</summary>
        {expanded && <ol className="grid min-w-0 gap-3 pt-3">
          {error && <li role="alert" className="text-danger wrap-anywhere">{error}</li>}
          {!details && !gone && api && !error && <li role="status" className="text-xs text-fg-muted">Reading answer details…</li>}
          {entries.map((entry) => {
            const info = entryDetails(review, details ?? chain, entry);
            const incoming = entry.kind === "reply";
            return <li key={entry.seq} tabIndex={-1} data-message-entry={entry.seq} data-chat-bubble={incoming ? "agent" : "user"}
              className={cn("grid min-w-0 justify-items-start gap-1 focus-visible:ring-2 focus-visible:ring-ring",
                incoming ? incomingMessage : [outgoingMessage, "max-w-bubble justify-self-end"])}>
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs font-medium text-fg-muted">
                {incoming && !info.recovered && <ChatSender writer={entry.by.kind === "author"} provider={info.session?.agent?.provider} />}
                {(!incoming || entry.by.kind !== "author" || info.recovered) && <span>{info.label}</span>}
                {info.requestLabel && <span>{info.requestLabel}</span>}
                {info.session && <ReplySession session={info.session} />}
                {info.direct && <DirectQuestion question={info.direct} />}
              </div>
              {!info.direct && info.targets.map((q) => (
                <Button key={q.seq} size="choice" variant="ghost" data-answer-to={q.seq} onClick={(e) => {
                  e.currentTarget.closest("ol")?.querySelector<HTMLElement>(`[data-message-entry="${q.seq}"]`)?.focus();
                }}><span className="line-clamp-2 wrap-anywhere">↳ {info.targets.length > 1 && "chain" in q && commentLabel(q) + " · "}<Prose text={q.text} /></span></Button>
              ))}
              {entry.kind === "reply" ? <AnswerMarkdown source={info.text} git={review.git}
                read={entry.by.kind === "ask" ? (details ?? chain).ask?.sources?.[entry.seq] : undefined} /> : <p className="whitespace-pre-wrap wrap-anywhere"><Prose text={entry.text} /></p>}
              {(details || gone || error || !api || (entry.kind === "reply" && entry.by.kind === "author")) &&
                <ReplyEvidence review={review} chain={details ?? chain} entry={entry} api={api} refresh={refresh} />}
              {peer && entry.kind !== "reply" && entry !== latest && <FeedbackButton review={review} about={anchor} tip={origin?.tip} text={entry.text} />}
            </li>;
          })}
        </ol>}
      </details>
    </div>
  );
}
