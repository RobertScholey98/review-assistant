import type { FixPreview } from "../../core/decisions/fixTypes";
import type { Access, Seen } from "../../core/learning/types";
import type { ChainAnchor, ChainEntry, ChainN, ChainView, ListedChain, ReviewId, ReviewView, UserAction } from "../../core/types";
import { sectionHeading } from "../../core/types";
import { privateLabel } from "../navigation/copy";
import type { Api } from "../api";
import type { Notice } from "../notice";
import { foldsInMargin } from "../chainPage";

export type CommentIntent = { access: Access; now: boolean; seen?: Seen };
export type Context = {
  review: ReviewView;
  api: Pick<Api, "converse" | "view">;
  tell: (action: UserAction) => Promise<string | null>;
  refresh: () => void;
  showNotice: (notice: Notice) => void;
};

export function seenIn(review: ReviewView): Seen | undefined {
  return review.git.kind === "ok" ? { tip: review.git.tipSha, base: review.git.mergeBase } : undefined;
}

export function targetName(about: ChainAnchor, review?: ReviewView) {
  if (about.kind === "review") return "Whole review";
  const title = review?.items.find((i) => i.id === about.item)?.title;
  const item = title ? privateLabel(title) : "Review item";
  if (about.kind === "item") return item;
  if (about.kind === "section") {
    const target = review?.itemChains?.find(c => c.anchor.kind === "section" && c.anchor.item === about.item && c.anchor.section === about.section);
    return item + " · " + (target?.sectionHeading ? privateLabel(target.sectionHeading) : sectionHeading(about.section, null));
  }
  const { file, lines } = about.diff;
  if (!lines) return file;
  const range = lines.from === lines.to ? "line " + lines.from : "lines " + lines.from + "–" + lines.to;
  return file + " · " + range + (lines.side === "before" ? " before the change" : " after the change");
}

/** Clean service-generated diagnostics only. Preserve the reviewer's words and quoted code verbatim. */
export function privateProblem(message: string) {
  return privateLabel(message).replace(/\bCOMM\s*-\s*/gi, "")
    .replace(/\bchain\s*#?\d+\b/gi, "this conversation")
    .replace(/\b(?:T3 )?thread\b/gi, "session");
}

/** Recovery reports describe commits with internal review trailers. The patch links carry the evidence. */
export function replyText(text: string, recovered: boolean) {
  return recovered
    ? "Work stopped without a reply. Check the patch against this request."
    : text;
}

/** The restore response currently names a blocker only in the service's reason.
 * Only link the exact prefix produced by restoreDecision, verified against the same item. */
export function blockingComment(preview: FixPreview, review: ReviewView) {
  if (preview.restore.kind !== "manual") return;
  const match = /^Comment (\d+) on this item is still open: /.exec(preview.restore.reason);
  if (!match) return;
  return review.itemChains.find(c => c.n === Number(match[1]) && !c.gone && c.state !== "approved" &&
    c.anchor.kind !== "review" && c.anchor.item === preview.item);
}

export function exactQuestions(entry: ChainEntry, chain: Pick<ChainView, "entries"> & Partial<Pick<ChainView, "ask">>) {
  if (entry.kind !== "reply" || entry.by.kind !== "ask") return [];
  const pending = chain.ask?.clarification;
  const seqs = chain.ask?.answers?.[entry.seq] ?? (pending?.reply === entry.seq ? [pending.question] : undefined);
  return seqs ? chain.entries.filter((e) => e.kind === "ask" && seqs.includes(e.seq)) : [];
}

type Summary = Pick<ListedChain, "entries" | "state"> & Partial<Pick<ChainView, "ask" | "round">>;
/** An unrelated question can arrive while the assistant is preparing a clarification. */
export function clarificationPair(chain: Summary) {
  const pending = chain.ask?.clarification;
  if (!pending || chain.state === "approved") return;
  return {
    question: chain.entries.find(e => e.seq === pending.question && e.kind === "ask"),
    reply: chain.entries.find(e => e.seq === pending.reply && e.kind === "reply" && e.by.kind === "ask"),
    seq: pending.reply,
  };
}

export function entryLabel(entry: ChainEntry, chain: Summary) {
  if (entry.kind === "request") return entry.round === null && chain.state !== "approved" ? "Change request · Pending" : "Change request";
  if (entry.kind === "comment") return "Comment";
  const ask = chain.ask;
  if (entry.kind === "ask") return ask?.clarification?.question === entry.seq || ask?.clarifying?.includes(entry.seq)
    ? "Your comment" : "Question";
  if (entry.by.kind === "author") return "Writer’s reply";
  const requestedDecision = ask?.clarificationReplies?.includes(entry.seq) ??
    ask?.answers?.[entry.seq]?.some(seq => ask.clarifying?.includes(seq));
  if (ask?.clarification?.reply === entry.seq || requestedDecision) return "Clarification";
  return "Read-only answer";
}

export function outcome(chain: Summary) {
  const last = chain.entries.findLast((e) => e.kind !== "reply");
  if (chain.state === "approved") return "Resolved";
  if (chain.ask?.clarification) return "Needs your reply";
  if (chain.entries.some((e) => e.kind === "request" && e.round === null)) return "Pending review";
  if (last?.kind === "request") {
    const status = chain.round?.status.kind;
    if (status && ["unsent", "stopped", "failed", "lost"].includes(status)) return "Change needs attention";
    return chain.entries.some((e) => e.seq > last.seq && e.kind === "reply" && e.by.kind === "author") ? "Review reply" : "Change requested";
  }
  if (last?.kind !== "ask") return "Comment";
  if (chain.ask?.problem || chain.state === "open") return "Question needs attention";
  if (chain.ask?.status.kind === "blocked") return "Waiting for you";
  if (chain.ask?.answers && Object.values(chain.ask.answers).some((seqs) => seqs.includes(last.seq))) return "Answered privately";
  if (!chain.ask?.answers && chain.entries.some((e) => e.kind === "reply" && e.by.kind === "ask" && e.seq > last.seq)) return "Answered privately";
  return "Investigating · Read-only";
}

/** Only a follow-up to an answered request can be sent separately from unrelated pending work. */
export function directFollowUp(conversation?: Pick<ChainView,"entries"> | null) {
  const entries = conversation?.entries ?? [];
  const last = entries.findLast(e => e.kind === "request");
  return !!last && last.kind === "request" && last.round !== null &&
    entries.some(e => e.kind === "reply" && e.by.kind === "author" && e.seq > last.seq);
}

/** Other anchors stay at their source. Prefer an explicit destination, then
 * an unanswered decision or pending request, then the newest discussion.
 * A reply arriving elsewhere must not pull the editor out from under us. */
export function leadDiscussion(chains: readonly ChainView[], selected: ChainN | null) {
  const available = chains.filter(chain => !foldsInMargin(chain));
  return (available.find(chain => chain.n === selected)
    ?? available.findLast(chain => chain.ask?.clarification)
    ?? available.findLast(chain => chain.entries.some(e => e.kind === "request" && e.round === null))
    ?? available.at(-1))?.n;
}

export function onlyRequest(view: ReviewView, n: ChainN, text: string) {
  const open = view.rounds.open;
  if (view.ownership === "peer" || view.review.settledAt !== null || open.length !== 1 || open[0]?.chain !== n) return false;
  const pending = [...view.chains, ...view.itemChains].flatMap((chain) =>
    chain.entries.filter((e) => e.kind === "request" && e.round === null).map((e) => ({ chain: chain.n, text: e.text })));
  return pending.length === 1 && pending[0]?.chain === n && pending[0].text === text;
}

// Keep a second composer in this window from adding words between the batch check
// and send_round. The service still owns ordering between separate clients.
const submissions = new Map<ReviewId, Promise<unknown>>();
export async function converse(host: Context, target: ChainAnchor | ChainN, text: string, intent: CommentIntent) {
  const id = host.review.review.id;
  const previous = submissions.get(id);
  const run = () => submit(host, target, text, intent);
  const task = previous ? previous.then(run, run) : run();
  submissions.set(id, task);
  try {
    return await task;
  } finally {
    if (submissions.get(id) === task) submissions.delete(id);
  }
}

async function submit(host: Context, target: ChainAnchor | ChainN, text: string, intent: CommentIntent) {
  const { review, api, showNotice, refresh } = host;
  const id = review.review.id;
  const peer = review.ownership === "peer";
  const access = peer ? "read-only" : intent.access;
  const from = typeof target === "number" ? { chain: target } : { about: target, seen: intent.seen };
  const result = await api.converse(id, { ...from, access, text });
  if (!result.ok) return { refused: { title: "Couldn't add your comment", why: privateProblem(result.error.message) } } as const;
  const { chain, route } = result.data;
  const report = (title: string, detail: string, warning = false) => {
    refresh();
    showNotice({ review: id, title, detail: privateProblem(detail), tone: warning ? "warning" : "info", ms: warning ? undefined : 5000 });
    return { chain };
  };
  if (route.kind === "clarify") return report("Clarifying your comment", "No changes requested. Reply here to confirm what should change.");
  if (route.kind === "investigate") {
    const source = typeof target === "number" ? review.itemChains.find(c => c.n === target)?.anchor : target;
    if (source?.kind === "section" && source.section === "needs") {
      // The question thread already has live status. A second timed banner
      // would outlast a quick answer and obscure the next item.
      refresh();
      return { chain };
    }
    return report("Checking the code", "Read-only. The answer will appear in this conversation.");
  }
  if (access === "read-only") return report("Unexpected change request", "Check the pending review. No round was sent from here.", true);
  if (!intent.now) return report("Added to Requests", "Pending until you choose Send changes.");
  // Once converse succeeded, never invite a second submission even if delivery fails.
  const previous = [...review.chains, ...review.itemChains].find(c=>c.n===chain);
  const follow = typeof target === "number" && directFollowUp(previous);
  if (!follow && review.rounds.open.length) return report("Added to Requests", "Other requests are pending. Nothing was sent.", true);
  const fresh = await api.view(id);
  if (!fresh.ok) return report("Couldn't check pending requests", fresh.error.message, true);
  const updated = [...fresh.data.chains, ...fresh.data.itemChains].find(c=>c.n===chain);
  const pending = updated?.entries.filter(e => e.kind === "request" && e.round === null);
  const isolated = follow && pending?.length === 1 && pending[0]?.text === text &&
    pending[0].seq === (previous?.entries.at(-1)?.seq ?? 0) + 1;
  if (fresh.data.review.id !== id || (!isolated && !onlyRequest(fresh.data, chain, text))) return report("Check pending requests", "The batch changed. No round was sent from here.", true);
  const entry = [...fresh.data.chains, ...fresh.data.itemChains].find(c => c.n === chain)?.entries.find(e => e.kind === "request" && e.round === null);
  if (!entry) return report("Check pending requests", "This request has already been handled.", true);
  const error = await host.tell({ kind: "send_round", ...(fresh.data.batchToken && { batchToken: fresh.data.batchToken }), only: { chain, seq: entry.seq } });
  return error === null ? report("Change submitted", "Follow the request in Messages.") : report("Request saved, couldn't confirm delivery", error, true);
}
