import { Fragment, memo, useMemo, type ReactNode } from "react";
import { tokenize, type Token } from "./inspection/syntax";
import "./inspection/syntax.css";

// Most grammars leave operators in the gaps between coloured tokens.
// Keep short runs intact without inserting characters into a copied line.
function plain(text: string) {
  // Bound extra nodes for minified or generated input, just as for syntax.
  if (text.length < 2 || text.length > 2048) return text;
  const maxOperators = 32;
  const limit = 2 * maxOperators + 2; // alternating text and operators, plus one overflow slot
  const parts = text.split(/([!%&*+.:<=>?^|~-]{2,}|\/=)/, limit);
  if (parts.length === 1 || parts.length === limit) return text;
  return parts.map((part, i) =>
    i % 2 && part.length <= 4 ? <span key={i} data-operator>{part}</span> : part);
}

function passage(text: string, tokens: readonly Token[] | undefined, start: number, end: number) {
  if (!tokens?.length) return plain(text.slice(start, end));
  const parts: ReactNode[] = [];
  let at = start;
  for (const token of tokens) {
    if (token.end <= start) continue;
    if (token.start >= end) break;
    if (at < token.start) parts.push(plain(text.slice(at, token.start)));
    at = Math.min(end, token.end);
    parts.push(<span key={token.start} data-syntax={token.tone}>{text.slice(Math.max(start, token.start), at)}</span>);
  }
  if (at < end) parts.push(plain(text.slice(at, end)));
  return parts;
}

/** Preserve a single contiguous mark even when a search or inline change spans several tokens. */
export function sourceLine(text: string, tokens?: readonly Token[], mark?: { start: number; end: number; className: string }) {
  // A real break keeps empty display rows in a multi-line clipboard selection.
  if (!text) return <br />;
  if (!mark) return passage(text, tokens, 0, text.length);
  return <>
    {passage(text, tokens, 0, mark.start)}
    <mark data-tint className={mark.className}>{text.slice(mark.start, mark.end)}</mark>
    {passage(text, tokens, mark.end, text.length)}
  </>;
}

/** Inline, selectable code for evidence. The caller owns whitespace and layout. */
export const SourceTokens = memo(function SourceTokens({ path, text }: { path: string; text: string }) {
  return useMemo(() => {
    const lines = text.split("\n");
    const tokens = tokenize(path, lines);
    if (!tokens) return plain(text);
    return lines.map((line, i) => <Fragment key={i}>{i ? "\n" : ""}{passage(line, tokens[i], 0, line.length)}</Fragment>);
  }, [path, text]);
});
