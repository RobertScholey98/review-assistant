import { useState } from "react";
import type { ChainEntry, ChainN, ReviewView } from "../../core/types";
import { commentLabel } from "../progress/work";

/** Show the private part of one request's history. Requests have separate
 * assignment rules. Imported comments and later answers stay out. */
export function sharedQuestions(entries: readonly ChainEntry[], before: number) {
  return entries.filter(entry => entry.seq < before &&
    (entry.kind === "ask" || (entry.kind === "reply" && entry.by.kind === "ask")));
}

type Pending = { chain: ChainN; seq?: number | null };
type SharedMessage = { entry: ChainEntry; chain?: ChainN };

/** Per-request previews are nested prefixes of the same log. Take the
 * longest prefix once per chain for the batch, even for identical texts. */
export function batchQuestions(review: ReviewView, requests: readonly Pending[]): SharedMessage[] {
  if (!review.privateRuntime || review.ownership === "peer" || !requests.length) return [];
  const last = new Map<ChainN, number>();
  for (const { chain, seq } of requests) {
    if (seq != null) last.set(chain, Math.max(last.get(chain) ?? 0, seq));
  }
  const logs = new Map([...review.chains, ...review.itemChains].map(c => [c.n, c.entries]));
  return [...last].flatMap(([chain, before]) =>
    sharedQuestions(logs.get(chain) ?? [], before).map(entry => ({ chain, entry })));
}

export function sharingLabel(messages: readonly SharedMessage[]) {
  const questions = messages.filter(m => m.entry.kind === "ask").length;
  const answers = messages.length - questions;
  return [
    questions && questions + (questions === 1 ? " private question" : " private questions"),
    answers && answers + (answers === 1 ? " read-only answer" : " read-only answers"),
  ].filter(Boolean).join(" and ");
}

export function BatchSharing({ review, requests }: { review: ReviewView; requests: readonly Pending[] }) {
  const messages = batchQuestions(review, requests);
  if (!messages.length) return null;
  return <Disclosure messages={messages} label={"Writers can read " + sharingLabel(messages)} />;
}

export function SharedQuestions({ entries, before }: { entries: readonly ChainEntry[]; before: number }) {
  const shared = sharedQuestions(entries, before);
  if (!shared.length) return null;
  return <Disclosure messages={shared.map(entry => ({ entry }))}
    label={`Shares ${shared.length} private ${shared.length === 1 ? "message" : "messages"}`} />;
}

function Disclosure({ messages, label }: { messages: readonly SharedMessage[]; label: string }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="min-w-0 text-xs text-fg-muted" data-shared-questions
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">{label}</summary>
    {expanded && <ol className="grid max-h-inspector min-w-0 gap-2 overflow-auto py-2" tabIndex={0} aria-label="Private messages shared with the writer">
      {messages.map(({ entry, chain }) => <li key={chain + "/" + entry.seq} className="min-w-0 wrap-anywhere">
        <span className="font-medium">{entry.kind === "ask" ? "You" : "Read-only reply"}</span>
        {chain != null && " · " + commentLabel({ chain, seq: entry.seq })}
        <p className="whitespace-pre-wrap text-sm text-fg">{entry.text}</p>
      </li>)}
    </ol>}
  </details>;
}
