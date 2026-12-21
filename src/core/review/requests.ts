import { digest } from "../decisions/ranges";
import type { ChainRow, Store } from "../store";
import { askDelivery, roundRetries } from "../machines";
import type { AskStatus, ChainExpectation, ReviewId } from "../types";

/** Read the delivery journal independently of aggregate approval. Include removed items. */
export function requestState(store: Store, chain: ChainRow, ask?: AskStatus | null) {
  const { review, n, facts: { entries } } = chain;
  const requests = entries.filter(e => e.kind === "request");
  const pending = requests.filter(e => e.round === null);
  const question = store.records.get(review, "question", String(n));
  const answered = question?.answered ?? entries.findLast(e => e.kind === "reply" && e.by.kind === "ask")?.seq ?? 0;
  const journal = requests.length ? store.coordination.requestsFor(review, n) : [];
  const delivery = requests.map(entry => {
    const record = journal.find(r => r.seq === entry.seq);
    const id = record?.assignment;
    const round = id == null && entry.round !== null ? store.rounds(review).find(r => r.n === entry.round) : undefined;
    const author = round?.author == null ? undefined : store.thread(review, round.author)?.threadId;
    return { entry, record, author, round: round?.delivery, ...(id == null ? {} : store.coordination.deliveryState(id)) };
  });
  const deliveryOfAsk = askDelivery(chain.ask, entries);
  const disposition = digest([review, n, entries, delivery, answered, deliveryOfAsk, question?.problem, question?.lastRun]);
  const reviewed = chain.facts.approvedAt !== null && store.records.get(review, "disposition", String(n)) === disposition;
  const expected: ChainExpectation = {
    seq: entries.at(-1)?.seq ?? 0,
    version: digest([disposition, chain.goneAt, chain.facts.approvedAt, store.records.get(review, "chainVersion", String(n))]),
    requests: requests.map(e => e.seq),
    pending: pending.map(e => e.seq),
  };
  // Stopped, inconclusive work can be explicitly resolved after inspection.
  // Its aggregate approval alone cannot stand in for that decision.
  let inspect = false;
  let blocked: string | undefined;
  if (pending.length) blocked = "Send or withdraw the pending requests before resolving this conversation.";
  const owed = entries.filter(e => e.kind === "ask" && e.seq > answered);
  if (owed.length) {
    if (reviewed || question?.problem || deliveryOfAsk?.state === "failed" || (ask && roundRetries(ask))) inspect = true;
    else blocked ??= "A question is still waiting for an answer.";
  }
  for (const { entry, record, round, author, state } of delivery) {
    if (blocked) break;
    if (!record?.assignment) {
      // Pre-journal rounds may have no entry link. Never require another
      // dispatch to dispose of an old request. Hold a send or lease still in flight.
      // A different known writer cannot be delivering this old author's round.
      const held = store.coordination.sessions().some(s => s.review === review && (!author || !s.thread || s.thread === author));
      if (round?.state === "waiting" || held ||
          store.coordination.assignments(review, entry.round).some(a => a.state !== "done" && a.state !== "cancelled")) {
        blocked = "Wait for delivery to finish or check the writer in Activity.";
        break;
      }
      if (record || requests.length !== 1 || !entries.some(e => e.seq > entry.seq && e.kind === "reply" && e.by.kind === "author")) inspect = true;
      continue;
    } else if (state === "done" || state === "cancelled") {
      if (["acknowledged", "cancelled", "superseded"].includes(record.outcome ?? "")) continue;
      if (record.claim === "question" || record.outcome === "asked") { inspect = true; continue; }
      if (record.replySeq && !record.recovered && entries.some(e => e.kind === "reply" && e.by.kind === "author" && e.seq === record.replySeq && e.seq > entry.seq)
        && journal.filter(r => r.replySeq === record.replySeq).length === 1 && ["changed", "unchanged"].includes(record.outcome ?? "")) continue;
      inspect = true;
      continue;
    }
    blocked = "A change request is still active or has no verified answer. Check the assignment in Activity.";
    break;
  }
  const outstanding = blocked ?? (inspect && !reviewed ? "Inspect the outstanding conversation and resolve it explicitly." : undefined);
  const archived = chain.facts.approvedAt && store.review(review)?.settledAt;
  return { expected, delivery, blocked, outstanding: archived ? undefined : outstanding, disposition };
}

export function reviewRequests(store: Store, id: ReviewId) {
  const states = store.reviewChains(id).map(c => ({ n: c.n, ...requestState(store, c) }));
  return {
    version: digest([store.decisions.version(id), store.records.get(id, "settings", "decisionVersion"),
      store.records.get(id, "settings", "documentVersion"), store.records.get(id, "settings", "authorityEpoch"),
      states.map(s => s.expected.version)]),
    outstanding: states.flatMap(s => s.outstanding ? [{ chain: s.n, message: s.outstanding }] : []),
  };
}
