import { DIVE_QUOTE_MAX, type ReviewId } from "../../core/types";
import type { LearnAction, LearnN, LearnQuestion, LearnQuote, LearnView, PassageId } from "../../core/learning/types";
import type { ReviewMemory } from "../navigation/storage";
import { targetName } from "../feedback/conversation";

export const activeQuestion = (q: LearnQuestion) => ["waiting", "working", "blocked"].includes(q.state.kind);
export const questionTitle = (q: LearnQuestion) => q.kind === "rebuild" ? "Rebuild from current code" :
  q.text || q.quotes.find((quote) => quote.comment)?.comment || "General explanation";
export const learnTitle = (doc: LearnView) => doc.current?.document.title || (doc.questions[0] ? questionTitle(doc.questions[0]) : doc.source.origin.excerpt || targetName(doc.source.about));

export function matches(doc: LearnView, query: string, itemTitle = "", draft?: Draft) {
  const words = [itemTitle, targetName(doc.source.about), doc.source.origin.excerpt, doc.source.origin.tip, learnTitle(doc),
    draft?.text, ...(draft?.quotes.flatMap((q) => [q.comment, q.quote]) ?? []),
    ...doc.questions.flatMap((q) => [questionTitle(q), ...q.quotes.flatMap((c) => [c.quote, c.comment])]),
    ...(doc.current?.document.passages.flatMap((p) => [p.heading, p.text, ...p.citations.flatMap((c) => [c.file, c.caption, c.code])]) ?? [])];
  const haystack = words.join("\n").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

export type Position = { passage?: string; offset: number; top: number };
export type Draft = { text: string; quotes: LearnQuote[]; on?: number };

export function learnStatus(doc: LearnView, draft?: Draft) {
  const states = doc.questions.map((q) => q.state.kind);
  if (states.includes("blocked")) return "Needs input";
  if (states.includes("working")) return "Writing…";
  if (states.includes("waiting")) return "Queued";
  if (draft?.text.trim() || draft?.quotes.length) return "Draft";
  if (states.at(-1) === "failed") return "Needs attention";
  if (states.at(-1) === "stopped") return "Stopped";
  if (doc.stale) return "Code changed";
  if (doc.current) return "Revision " + doc.current.n;
  return doc.suggestions.kind === "working" ? "Finding questions…" : "Ready to ask";
}

// A window without a navigation host still remembers documents while switching items.
const session = new Map<string, unknown>();
export function learnMemory(id: ReviewId, memory?: ReviewMemory) {
  const field = (n: LearnN, key: "draft" | "position") => "learn-" + n + "-" + key;
  return {
    load(key: "draft" | "position", n: LearnN) {
      const name = field(n, key);
      return memory?.id === id ? memory.fields[name] : session.get(id + ":" + name);
    },
    save(key: "draft" | "position", n: LearnN, value: Draft | Position) {
      const name = field(n, key);
      if (memory?.id === id) memory.patch({ [name]: value });
      else session.set(id + ":" + name, value);
    },
  };
}

export function readDraft(value: unknown): Draft {
  const input = value as Partial<Draft> | undefined;
  const on = input?.on;
  return {
    ...(typeof on === "number" && Number.isSafeInteger(on) && on > 0 && Array.isArray(input?.quotes) && input.quotes.length && { on }),
    text: typeof input?.text === "string" ? input.text : "",
    quotes: Array.isArray(input?.quotes) ? input.quotes.filter((q) => q && /^p\d+$/.test(q.passage) && typeof q.quote === "string" && typeof q.comment === "string") : [],
  };
}

/** A single ask can identify one quoted version, even after restoring or undoing. */
export function addQuotes(draft: Draft, quotes: LearnQuote[], revision: number): Draft {
  if (!quotes.length || (draft.quotes.length && draft.on !== revision)) return draft;
  return { ...draft, quotes: [...draft.quotes, ...quotes], on: revision };
}

export function quoteProblem(doc: LearnView, draft: Draft) {
  if (!draft.quotes.length) return;
  if (draft.quotes.some((q) => q.quote.length > DIVE_QUOTE_MAX))
    return "A quote is too long. Remove it and select up to " + DIVE_QUOTE_MAX.toLocaleString() + " characters.";
  if (!draft.on || !doc.revisions.some((r) => r.n === draft.on))
    return "The original revision is unknown. Check your quotes, then remove them and quote the passages again.";
}

export function askAction(doc: LearnView, draft: Draft): LearnAction | undefined {
  if (quoteProblem(doc, draft)) return;
  if ((doc.current || doc.questions.some(activeQuestion)) && !draft.text.trim() && !draft.quotes.some((q) => q.comment.trim())) return;
  return { kind: "ask", text: draft.text, quotes: draft.quotes, ...(draft.quotes.length && { on: draft.on }) };
}

export function withSuggestion(draft: Draft, question: string) {
  const text = draft.text.trim() ? draft.text.trimEnd() + "\n" + question : question;
  return { ...draft, text };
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
