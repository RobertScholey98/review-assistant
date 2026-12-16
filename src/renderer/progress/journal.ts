import { requestKey, type FileEffect, type JournalEntry } from "../../core/coordination/types";
import type { ReviewView } from "../../core/types";

export type EventPage = { events: JournalEntry[]; older?: number };

/** The current window can refresh while somebody is paging backwards. Never
 * splice together two lists with an unobserved gap between them. */
export function refreshEvents(saved: EventPage, head: EventPage): EventPage {
  if (!head.older) return head;
  const last = saved.events.findIndex(event => event.seq === head.older);
  return last < 0 ? head : { events: head.events.concat(saved.events.slice(last + 1)), older: saved.older };
}

export function earlierEvents(saved: EventPage, before: number, page: EventPage): EventPage {
  if (before !== saved.older) return saved;
  return { events: saved.events.concat(page.events), older: page.older };
}

const titles: Record<string, string> = {
  assigned: "Requests grouped", queued: "Waiting for the checkout", held: "Work paused",
  preparing: "Checking the checkout", dispatching: "Contacting the writer", working: "Writer started",
  unknown: "Writer status unconfirmed", unsent: "Delivery failed", attention: "Needs attention",
  replied: "Writer replied", reply_recovered: "Reply recovered from the commit",
  edits_accounted: "Local edits acknowledged", hold_opened: "Decision needed",
  done: "Work complete", cancelled: "Work cancelled",
};

export function eventTitle(event: JournalEntry) {
  return Object.hasOwn(titles, event.kind) ? titles[event.kind]! : event.kind.replaceAll("_", " ");
}

/** A request is identified by its original entry, including when a conversation
 * has several requests, replies, or attempts on the same files. */
export function requestHistory(review: ReviewView, effects: readonly FileEffect[]) {
  const sessions = new Map(review.sessions?.filter(s => s.thread != null).map(s => [s.thread, s]));
  const conversations = new Map([...review.chains, ...review.itemChains].map(c => [c.n, c]));
  const changes = new Map<string, FileEffect[]>();
  for (const e of effects) {
    if (e.source.kind !== "assignment" || !e.commit || e.review !== review.review.id) continue;
    for (const ref of e.requests) {
      const key = e.source.id + ":" + requestKey(ref) + ":" + e.commit;
      const files = changes.get(key);
      if (files) files.push(e);
      else changes.set(key, [e]);
    }
  }
  return (review.coordination?.assignments ?? []).flatMap(assignment => assignment.requests.flatMap(request => {
    if (request.review !== review.review.id) return [];
    const key = requestKey(request);
    const entry = conversations.get(request.chain)?.entries.find(e => e.seq === request.replySeq);
    const reply = entry?.kind === "reply" && entry.by.kind === "author" ? entry : undefined;
    const responder = !request.recovered && reply?.by.kind === "author" ? sessions.get(reply.by.thread) : undefined;
    const commits = request.commits.map(sha => {
      const files = changes.get(assignment.id + ":" + key + ":" + sha) ?? [];
      const first = files[0];
      // A later retry can have a different agent. Only credit a known attempt.
      const attempt = first && assignment.attempts.find(a => a.n === first.attempt);
      const writer = attempt?.thread == null ? undefined : sessions.get(attempt.thread);
      return {
        sha, writer, attempt, at: first?.at,
        paths: files.length ? [...new Set(files.map(f => f.path))] : request.commitFiles?.[sha] ?? [],
      };
    });
    return [{ key, assignment, request, reply, responder, commits }];
  })).sort((a, b) => b.request.requestedAt.localeCompare(a.request.requestedAt)
    || b.assignment.id - a.assignment.id || b.request.chain - a.request.chain || b.request.seq - a.request.seq);
}

export type RequestHistory = ReturnType<typeof requestHistory>[number];
