import { useMemo } from "react";
import { cn } from "cn";
import { SourceTokens, sourceLine } from "../SourceTokens";
import { tokenize } from "../inspection/syntax";

/** Keep +/- in the margin and out of copied code. Parse each complete side independently,
 * including when an unchanged line occurs in the middle of a multi-line comment. */
export function CodeSample({ path, side, text, kept }: {
  path: string; side: "Before" | "After"; text: string; kept: ReadonlySet<number> | null;
}) {
  const lines = useMemo(() => text.split("\n"), [text]);
  const tokens = useMemo(() => kept?.size ? tokenize(path, lines) : undefined, [path, lines, kept]);
  const tint = side === "Before" ? "diff-del" : "diff-add";
  return (
    <div data-code={side} className="min-w-0">
      <pre aria-label={side} className="tab-2 min-w-0 font-mono text-sm/relaxed whitespace-pre-wrap wrap-anywhere select-text">
        {!kept?.size ? (
          <span className={tint} data-sample-line data-changed>
            <SourceTokens path={path} text={text} />
          </span>
        ) : lines.map((line, i) => (
          <span key={i} data-sample-line data-changed={!kept.has(i) || undefined} className={cn(!kept.has(i) && tint)}>
            {line && sourceLine(line, tokens?.[i])}{i < lines.length - 1 ? "\n" : ""}
          </span>
        ))}
      </pre>
    </div>
  );
}
