import type { FixPreview } from "../../core/decisions/fixTypes";
import type { Access, Seen } from "../../core/learning/types";
import type { ChainAnchor, ChainEntry, ChainN, ChainView, ListedChain, ReviewId, ReviewView, UserAction } from "../../core/types";
import { sectionHeading } from "../../core/types";
import { privateLabel } from "../navigation/copy";
import type { Api } from "../api";
import { madeNotice, type Notice } from "../notice";
import type { Refusal } from "./commentDelivery";
import { foldsInMargin } from "../chainPage";

export type CommentIntent = { shared?:number[]; surface?:"item"|"review"|"activity";revision?:number;operation?:string; access: Access; now: boolean; seen?: Seen };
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
    .replace(/\b(?:T3 )?thread\b/gi, "session")
    // Stored diagnostics can predate the current name of the technical view.
    .replace(/\b([Ii]n|[Oo]pen|[Cc]heck) Work\b/g, "$1 Writer details");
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

/** One send of a box's words: the ID it goes out under, and the words and the way of sending that the ID stands for. */
export type Sending = { readonly words: string; readonly action: string; readonly operation: string };

/**
 * The send that a box's words go out as now, given the one it kept from before. A box that is not the standard comment
 * box keeps this with its words. The same words sent the same way keep their ID, so a send whose answer was lost is
 * answered with the comment it made and adds no second one. Other words, or the same words sent another way, are
 * another comment and get a new ID. The box forgets the send once it is answered: taken, or refused as it stands.
 */
export function sendingOf(kept: Sending | undefined, words: string, action: string): Sending {
  return kept?.words === words && kept.action === action ? kept : { words, action, operation: crypto.randomUUID() };
}

// Each submission owns an operation ID. A lost acknowledgement can be
// retried without searching refreshed messages or issuing a second Send.
// The chain is null for words the server took and could not answer with: nothing says which chain they went to.
export async function converse(
  host: Context, target: ChainAnchor | ChainN, text: string, intent: CommentIntent,
): Promise<{ readonly refused: Refusal } | { readonly chain: ChainN | null }> {
  const { review, api, showNotice, refresh } = host;
  const id = review.review.id;
  const peer = review.ownership === "peer";
  const access = peer ? "read-only" : intent.access;
  const from = typeof target === "number" ? { chain: target, seen:intent.seen } : { about: target, seen: intent.seen };
  const now=access==="change" && intent.now;
  const operation=intent.operation??crypto.randomUUID();
  const result = await api.converse(id, { ...from, access, text, shared:intent.shared, surface:intent.surface,revision:intent.revision,
    ...(access==="change" ? {now,operation} : intent.operation ? {operation} : {}) });
  if (!result.ok) {
    if (result.error.code === "applied") {
      // The words were taken, so they leave their box as after any comment. The notice says the review could not be
      // read, and it is read again.
      refresh();
      showNotice(madeNotice(result.error, id));
      return { chain: null };
    }
    const rejected = result.error.code === "invalid_action";
    if (rejected) refresh();
    return { refused: { title: "Couldn't add your comment", why: privateProblem(result.error.message), ...(rejected && { rejected }) } };
  }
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
  if (!now) return report("Added to pending", "Choose Send when you’re ready.");
  // The submitted message and its status stay in the transcript. A second
  // timed banner would push the page down and can outlive the writer's reply.
  refresh();
  return { chain };
}
