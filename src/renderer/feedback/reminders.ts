import type { ChainEntry, ItemId, Reminder, ReviewView } from "../../core/types";
import { replyText } from "./conversation";
import { privateLabel } from "../navigation/copy";

export const reasons = {
  later: "Come back to this",
  ask: "Ask someone",
  waiting: "Waiting for an answer",
  feedback: "Waiting for a change",
} as const;

export type LinkedReminder = Reminder & { readonly seq?: number };

function matches(reason: Reminder["reason"], entry: ChainEntry) {
  return reason === "feedback" ? entry.kind === "request" : reason === "waiting" && entry.kind === "ask";
}

/** Most recent first within each conversation, with this item's messages first. */
export function reminderOptions(reason: Reminder["reason"], review: ReviewView, item: ItemId) {
  const here = (c: { anchor: { kind: string; item?: ItemId } }) => c.anchor.item === item;
  return [...review.itemChains, ...review.chains].sort((a, b) => Number(here(b)) - Number(here(a))).flatMap((chain) => {
    const { anchor } = chain;
    const origin = anchor.kind === "review" ? "Review" : anchor.item === item ? "This item" :
      privateLabel(review.items.find((i) => i.id === anchor.item)?.title ?? "Removed item");
    return [...chain.entries].reverse().filter((e) => matches(reason, e)).map((entry) => ({
      key: chain.n + "/" + entry.seq, chain: chain.n, seq: entry.seq,
      label: origin + " · " + privateLabel(entry.text).slice(0, 100),
    }));
  });
}

/** A later private answer cannot satisfy a change request, or vice versa. */
export function reminderLink(value: LinkedReminder, review: ReviewView) {
  if (value.chain === undefined) return;
  const chain = [...review.chains, ...review.itemChains].find((c) => c.n === value.chain);
  if (!chain) return;
  // Earlier reminders followed the conversation as a whole. New ones pin the exact question or request.
  const question = chain.entries.findLast((entry) => matches(value.reason, entry) && (value.seq === undefined || value.seq === entry.seq));
  if (!question) return;
  const assignment = review.coordination?.assignments.find(a =>
    a.requests.some(r => r.review === review.review.id && r.chain === chain.n && r.seq === question.seq));
  const request = assignment?.requests.find(r => r.review === review.review.id && r.chain === chain.n && r.seq === question.seq);
  const pending = chain.ask?.clarification;
  const needsReply = pending?.question === question.seq;
  const reply = chain.entries.find((e) => {
    if (e.kind !== "reply" || e.seq <= question.seq) return false;
    if (question.kind === "request") return question.round !== null && e.by.kind === "author" && (!request || request.replySeq === e.seq);
    if (e.by.kind !== "ask") return false;
    if (needsReply) return pending.reply === e.seq;
    const answers = chain.ask?.answers;
    return !answers || answers[e.seq]?.includes(question.seq);
  });
  const status = chain.state === "approved" ? "Conversation resolved"
    : needsReply ? "Reply to the clarification"
    : request?.outcome === "asked" ? "Answer the follow-up"
    : reply ? question.kind === "ask" ? "Read the answer" : request?.outcome === "changed" ? "Check the fix" : "Review the reply"
    : question.kind === "request" && question.round === null ? "Send the pending request"
    : assignment?.state === "queued" ? "Change queued"
    : assignment && ["working", "preparing", "dispatching"].includes(assignment.state) ? "Change in progress"
    : assignment && ["held", "unsent", "unknown", "attention"].includes(assignment.state) ? "Check the request in Activity"
    : question.kind === "ask" && question.delivery?.state === "sent" ? reasons.waiting
    : chain.state === "open" ? "Check the conversation" : reasons[value.reason];
  return { status, question, reply, chain, recovered: !!request?.recovered };
}

export function reminderStatus(value: LinkedReminder, review: ReviewView) {
  if (value.chain === undefined) return reasons[value.reason];
  const linked = reminderLink(value, review);
  if (!linked) return "Linked conversation unavailable";
  const snippet = privateLabel(linked.reply ? replyText(linked.reply.text, linked.recovered) : linked.question.text).replace(/\s+/g, " ");
  return linked.status + " · " + (snippet.length > 80 ? snippet.slice(0, 79) + "…" : snippet);
}
