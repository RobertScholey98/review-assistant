import { useState } from "react";
import type { ChainEntry } from "../../core/types";

/** Show the private part of one request's history. Requests have separate
 * assignment rules. Imported comments and later answers stay out. */
export function sharedQuestions(entries: readonly ChainEntry[], before: number) {
  return entries.filter(entry => entry.seq < before &&
    (entry.kind === "ask" || (entry.kind === "reply" && entry.by.kind === "ask")));
}

export function SharedQuestions({ entries, before }: { entries: readonly ChainEntry[]; before: number }) {
  const [expanded, setExpanded] = useState(false);
  const shared = sharedQuestions(entries, before);
  if (!shared.length) return null;
  return <details className="min-w-0 text-xs text-fg-muted" data-shared-questions
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      Shares {shared.length} private {shared.length === 1 ? "message" : "messages"}
    </summary>
    {expanded && <ol className="grid max-h-shot min-w-0 gap-2 overflow-auto py-2" tabIndex={0} aria-label="Private messages shared with the writer">
      {shared.map(entry => <li key={entry.seq} className="min-w-0 wrap-anywhere">
        <span className="font-medium">{entry.kind === "ask" ? "You" : "Read-only reply"}</span>
        <p className="whitespace-pre-wrap text-sm text-fg">{entry.text}</p>
      </li>)}
    </ol>}
  </details>;
}
