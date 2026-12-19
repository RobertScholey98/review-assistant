import type { ChatPart, ChatCitation } from "../../core/learning/chat";
import { isHTMLElement, viewOf } from "../panes/windows";

export function validDraft(value: unknown): value is ChatPart[] {
  return Array.isArray(value) && value.every(p => p && typeof p === "object" &&
    (typeof p.text === "string" || (typeof p.quote === "string" && typeof p.note === "string" &&
      ["review", "diff", "chat"].includes(p.source) && (p.file === undefined || typeof p.file === "string"))));
}

export function readDraft(node: Node): ChatPart[] {
  const parts: ChatPart[] = [];
  const append = (text: string) => {
    const prev = parts.at(-1);
    if (prev && "text" in prev) prev.text += text;
    else if (text) parts.push({ text });
  };
  function walk(n: Node) {
    if (n.nodeType === Node.TEXT_NODE) return append((n.textContent ?? "").replaceAll("\u00a0", " "));
    if (isHTMLElement(n) && n.dataset.chatQuote) {
      parts.push(JSON.parse(n.dataset.chatQuote) as ChatCitation);
      return;
    }
    if (n.nodeName === "BR") return append("\n");
    if (n.nodeName === "DIV" && n !== node && parts.length) append("\n");
    n.childNodes.forEach(walk);
  }
  walk(node);
  return parts;
}

export const lengthOf = (parts: ChatPart[]) => parts.reduce((sum, p) => sum + ("text" in p ? p.text.length : 1), 0);

export function cursor(editor: HTMLElement) {
  const sel = viewOf(editor).getSelection();
  if (!sel?.rangeCount || !editor.contains(sel.focusNode)) return;
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(editor);
  range.setEnd(sel.focusNode!, sel.focusOffset);
  return lengthOf(readDraft(range.cloneContents()));
}

export function place(editor: HTMLElement, offset: number) {
  editor.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  for (const child of editor.childNodes) {
    const text = child.nodeType === Node.TEXT_NODE;
    const size = text ? child.textContent!.length : 1;
    if (offset <= size) {
      if (text) range.setStart(child, offset);
      else if (offset === 0) range.setStartBefore(child);
      else range.setStartAfter(child);
      range.collapse(true);
      break;
    }
    offset -= size;
  }
  const selection = viewOf(editor).getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const rect = range.getBoundingClientRect(), box = editor.getBoundingClientRect();
  if (rect.bottom > box.bottom) editor.scrollTop += rect.bottom - box.bottom;
  else if (rect.top && rect.top < box.top) editor.scrollTop += rect.top - box.top;
}

/** Each reference counts as one character even if its label wraps or changes. */
export function spliceQuote(parts: ChatPart[], offset: number, citation?: ChatCitation, edit = false) {
  const before: ChatPart[] = [], after: ChatPart[] = [];
  let left = offset;
  for (const part of parts) {
    const size = "text" in part ? part.text.length : 1;
    if (left >= size) before.push(part);
    else if (left > 0 && "text" in part) {
      before.push({ text: part.text.slice(0, left) });
      after.push({ text: part.text.slice(left) });
    } else after.push(part);
    left = Math.max(0, left - size);
  }
  if (edit) after.shift();
  const tail = before.at(-1), next = after[0];
  if (citation) {
    if (!edit && tail && !("text" in tail && /\s$/.test(tail.text))) before.push({ text: " " });
    before.push(citation);
    if (!edit && !(next && "text" in next && /^\s/.test(next.text))) before.push({ text: " " });
  } else if (next && "text" in next) after[0] = { text: next.text.replace(/^ /, "") };
  return { parts: [...before, ...after], caret: lengthOf(before) };
}

export function adjacentQuote(parts: ChatPart[], offset: number, backward: boolean) {
  let at = 0;
  for (const [i, p] of parts.entries()) {
    if ("text" in p) { at += p.text.length; continue; }
    const after = parts[i + 1];
    if (backward ? offset === at + 1 || (offset === at + 2 && after && "text" in after && after.text.startsWith(" ")) : offset === at) return at;
    at++;
  }
}
