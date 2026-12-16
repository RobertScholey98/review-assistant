import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ChainView, ListedChain, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { Markdown } from "../Markdown";
import { exactQuestions, outcome } from "./conversation";
import { FeedbackButton } from "./Promotion";

export function Message({ review, chain, api }: { review: ReviewView; chain: ListedChain | ChainView; api?: Api }) {
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState<ChainView>();
  const [error, fail] = useState("");
  const { anchor, n, entries, origin } = chain;
  const peer = review.ownership === "peer";
  const details = "ask" in chain ? chain : full;
  const latest = entries.findLast((e) => e.kind !== "reply");
  const last = entries.at(-1);
  const gone = "gone" in chain && chain.gone;
  // ListedChain may omit private answer metadata. Fetch only an expanded item's log.
  useEffect(() => {
    if (!api || !expanded || gone || anchor.kind === "review" || "ask" in chain) return;
    let live = true;
    fail("");
    void api.item(review.review.id, anchor.item).then((r) => {
      if (!live) return;
      if (r.ok) setFull(r.data.chains.find((c) => c.n === n));
      else fail(r.error.message);
    });
    return () => { live = false; };
  }, [api, review.review.id, expanded, gone, n, last?.seq, chain.state]);
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span className="font-medium text-fg" data-message-outcome>{outcome(details ?? chain)}</span>
        {origin?.tip && <span className="font-mono" data-origin={origin.tip}>{origin.tip.slice(0, 8)}</span>}
        {peer && latest && <FeedbackButton about={anchor} tip={origin?.tip} text={latest.text} />}
      </div>
      {details?.ask?.problem && <p role="alert" className="text-danger wrap-anywhere" data-ask-problem>{details.ask.problem}</p>}
      {latest && <p className="line-clamp-3 wrap-anywhere" data-comment-first>{latest.text}</p>}
      {last?.kind === "reply" && <p className="line-clamp-3 text-fg-muted wrap-anywhere" data-comment-reply>{last.text}</p>}
      <details onToggle={(e) => setExpanded(e.currentTarget.open)} data-message-log>
        <summary className="cursor-pointer rounded-sm text-xs text-fg-muted focus-visible:ring-2 focus-visible:ring-ring">Conversation</summary>
        {expanded && <ol className="grid min-w-0 gap-3 pt-3">
          {error && <li className="text-danger wrap-anywhere">{error}</li>}
          {entries.map((entry) => <li key={entry.seq} tabIndex={-1} data-message-entry={entry.seq} className="grid min-w-0 justify-items-start gap-1 rounded-md focus:ring-2 focus:ring-ring">
            <span className="text-xs font-medium text-fg-muted">{entry.kind === "reply" ? entry.by.kind === "ask" ? "Private answer" : "Author" : entry.kind === "request" ? "Change request" : "You"}</span>
            {details && exactQuestions(entry, details).map((q) => (
              <Button key={q.seq} size="choice" variant="ghost" data-answer-to={q.seq} onClick={(e) => {
                e.currentTarget.closest("ol")?.querySelector<HTMLElement>(`[data-message-entry="${q.seq}"]`)?.focus();
              }}><span className="line-clamp-2 wrap-anywhere">↳ {q.text}</span></Button>
            ))}
            {entry.kind === "reply" ? <Markdown source={entry.text} /> : <p className="whitespace-pre-wrap wrap-anywhere">{entry.text}</p>}
            {peer && entry.kind !== "reply" && entry !== latest && <FeedbackButton about={anchor} tip={origin?.tip} text={entry.text} />}
          </li>)}
        </ol>}
      </details>
    </div>
  );
}
