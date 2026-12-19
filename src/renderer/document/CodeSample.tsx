import { useMemo } from "react";
import { SourceTokens, sourceLine } from "../SourceTokens";
import type { DiffRow } from "../diff";
import { diffTokens } from "../inspection/syntax";

const codeClass = "tab-2 min-w-0 font-mono text-sm/relaxed whitespace-pre-wrap wrap-anywhere select-text";
const tints = { Before: "diff-del", After: "diff-add" };

/** A standalone side can keep one contiguous passage, including blank lines. */
export function CodeSample({ path, side, text, kept }: {
  path: string; side: "Before" | "After"; text: string; kept: ReadonlySet<number> | null;
}) {
  const rows = useMemo(() => kept?.size ? text.split("\n").map((text, i): DiffRow => ({
    text, kind: kept.has(i) ? "ctx" : side === "Before" ? "del" : "add",
    old: side === "Before" ? i + 1 : null, new: side === "After" ? i + 1 : null,
  })) : null, [text, side, kept]);
  if (rows) return <UnifiedSample path={path} rows={rows} />;
  return (
    <pre aria-label={side} className={codeClass} data-code={side}>
      <span className={tints[side]} data-sample-line data-changed={side} data-label={side}>
        <SourceTokens path={path} text={text} />
      </span>
    </pre>
  );
}

/** Parse each side in full, including context inside multiline comments.
 * Only the source and its line breaks belong in the selectable text. */
export function UnifiedSample({ path, rows }: { path: string; rows: readonly DiffRow[] }) {
  const tokens = useMemo(() => diffTokens(path, rows), [path, rows]);
  const unchanged = rows.every(row => row.kind === "ctx");
  return (
    <pre aria-label={unchanged ? "Unchanged code" : "Code changes"} className={codeClass} data-unified-sample>
      {rows.map((row, i) => {
        const side = row.kind === "del" ? "Before" : row.kind === "add" ? "After" : undefined;
        const label = rows[i - 1]?.kind !== row.kind ? side : undefined;
        return (
          <span key={i} data-sample-line data-code={side} data-changed={side} data-label={label}
            role={label ? "group" : undefined} aria-label={label} className={side && tints[side]}>
            {row.text && sourceLine(row.text, tokens.get(row))}{i < rows.length - 1 ? "\n" : ""}
          </span>
        );
      })}
    </pre>
  );
}
