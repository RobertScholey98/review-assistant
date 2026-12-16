import type { LearnQuestion, LearnQuote, LearnView, PassageId } from "../../core/learning/types";
import { targetName } from "../feedback/conversation";

export const activeQuestion = (q: LearnQuestion) => ["waiting", "working", "blocked"].includes(q.state.kind);
export const questionTitle = (q: LearnQuestion) => q.kind === "rebuild" ? "Rebuild from current code" :
  q.text || q.quotes.find((quote) => quote.comment)?.comment || "General explanation";
export const learnTitle = (doc: LearnView) => doc.current?.document.title || (doc.questions[0] ? questionTitle(doc.questions[0]) : doc.source.origin.excerpt || targetName(doc.source.about));

export function matches(doc: LearnView, query: string, itemTitle = "") {
  const words = [itemTitle, targetName(doc.source.about), doc.source.origin.excerpt, learnTitle(doc),
    ...doc.questions.flatMap((q) => [questionTitle(q), ...q.quotes.flatMap((c) => [c.quote, c.comment])]),
    ...(doc.current?.document.passages.flatMap((p) => [p.heading, p.text, ...p.citations.flatMap((c) => [c.file, c.caption, c.code])]) ?? [])];
  return words.join("\n").toLowerCase().includes(query.trim().toLowerCase());
}

export type Position = { passage?: string; offset: number; top: number };
export type Draft = { text: string; quotes: LearnQuote[] };

export function readDraft(value: unknown): Draft {
  const input = value as Partial<Draft> | undefined;
  return {
    text: typeof input?.text === "string" ? input.text : "",
    quotes: Array.isArray(input?.quotes) ? input.quotes.filter((q) => q && /^p\d+$/.test(q.passage) && typeof q.quote === "string" && typeof q.comment === "string") : [],
  };
}

/** Clip a drag to each passage separately. Controls, change labels and other chrome are outside the quoted text. */
export function selectedQuotes(root: HTMLElement, selection: Selection): LearnQuote[] {
  if (!selection.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return [];
  const quotes: LearnQuote[] = [];
  for (const body of root.querySelectorAll<HTMLElement>("[data-quote-body]")) {
    if (!range.intersectsNode(body)) continue;
    const clipped = document.createRange();
    clipped.selectNodeContents(body);
    if (body.contains(range.startContainer)) clipped.setStart(range.startContainer, range.startOffset);
    if (body.contains(range.endContainer)) clipped.setEnd(range.endContainer, range.endOffset);
    const quote = clipped.toString();
    if (quote.trim()) quotes.push({ passage: body.dataset.quoteBody as PassageId, quote, comment: "" });
  }
  return quotes;
}
