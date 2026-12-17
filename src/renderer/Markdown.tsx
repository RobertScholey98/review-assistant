import { Fragment, useMemo, type ReactNode } from "react";
import { cn } from "cn";
import { Code } from "@/components/ui/kbd";
import { parseMarkdown, type Inline } from "./markdownSubset";
import { fenceLanguages } from "./document/content";
import { SourceTokens } from "./SourceTokens";

type InlineRenderer = (text: string, kind: "text" | "code") => ReactNode;

function inline(nodes: readonly Inline[], renderInline?: InlineRenderer): ReactNode {
  return nodes.map((n, i) =>
    n.kind === "text" ? (
      <Fragment key={i}>{renderInline?.(n.text, "text") ?? n.text}</Fragment>
    ) : n.kind === "code" ? (
      <Fragment key={i}>{renderInline?.(n.text, "code") ?? <Code>{n.text}</Code>}</Fragment>
    ) : n.kind === "strong" ? (
      <strong key={i} className="font-semibold">
        {inline(n.children, renderInline)}
      </strong>
    ) : (
      <em key={i}>{inline(n.children, renderInline)}</em>
    ),
  );
}

/** An agent's Markdown, drawn from the subset as elements. Nothing in it is parsed as HTML. */
export function Markdown({ source, className, renderInline }: { source: string; className?: string; renderInline?: InlineRenderer }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  const languages = useMemo(() => blocks.some(b => b.kind === "code") ? fenceLanguages(source) : [], [blocks, source]);
  let fence = 0;
  return (
    <div className={cn("grid min-w-0 gap-2 text-sm/relaxed", className)} data-markdown>
      {blocks.map((b, i) =>
        b.kind === "paragraph" ? (
          <p key={i} className="min-w-0 wrap-anywhere">
            {inline(b.inline, renderInline)}
          </p>
        ) : b.kind === "heading" ? (
          <h3 key={i} className="min-w-0 pt-1 font-semibold wrap-anywhere">
            {inline(b.inline, renderInline)}
          </h3>
        ) : b.kind === "code" ? (
          <pre key={i} className="tab-2 min-w-0 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-sm/relaxed select-text">
            <SourceTokens path={languages[fence++] ?? ""} text={b.text} />
          </pre>
        ) : b.ordered ? (
          <ol key={i} className="grid min-w-0 list-decimal gap-1 pl-5">
            {b.items.map((item, k) => (
              <li key={k} className="min-w-0 wrap-anywhere">
                {inline(item, renderInline)}
              </li>
            ))}
          </ol>
        ) : (
          <ul key={i} className="grid min-w-0 list-disc gap-1 pl-5">
            {b.items.map((item, k) => (
              <li key={k} className="min-w-0 wrap-anywhere">
                {inline(item, renderInline)}
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
