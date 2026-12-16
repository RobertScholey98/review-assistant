import { memo, useMemo, type ReactNode } from "react";
import { tokenize, type Token } from "./inspection/syntax";
import "./inspection/syntax.css";

function passage(text: string, tokens: readonly Token[] | undefined, start: number, end: number) {
  if (!tokens?.length) return text.slice(start, end);
  const parts: ReactNode[] = [];
  let at = start;
  for (const token of tokens) {
    if (token.end <= start) continue;
    if (token.start >= end) break;
    if (at < token.start) parts.push(text.slice(at, token.start));
    at = Math.min(end, token.end);
    parts.push(<span key={token.start} data-syntax={token.tone}>{text.slice(Math.max(start, token.start), at)}</span>);
  }
  if (at < end) parts.push(text.slice(at, end));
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
    if (!tokens) return text;
    return lines.flatMap((line, i) => [i ? "\n" : "", passage(line, tokens[i], 0, line.length)]);
  }, [path, text]);
});
