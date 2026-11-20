import { Fragment, useMemo, type ReactNode } from "react";
import { cn } from "cn";
import { Code } from "@/components/ui/kbd";
import { parseMarkdown, type Inline } from "./markdownSubset";

function inline(nodes: readonly Inline[]): ReactNode {
  return nodes.map((n, i) =>
    n.kind === "text" ? (
      <Fragment key={i}>{n.text}</Fragment>
    ) : n.kind === "code" ? (
      <Code key={i}>{n.text}</Code>
    ) : n.kind === "strong" ? (
      <strong key={i} className="font-semibold">
        {inline(n.children)}
      </strong>
    ) : (
      <em key={i}>{inline(n.children)}</em>
    ),
  );
}

/** An agent's message, drawn from the markdown subset as elements. Nothing in it is parsed as HTML. */
export function Markdown({ source, className }: { source: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div className={cn("grid min-w-0 gap-2 text-sm/relaxed", className)} data-markdown>
      {blocks.map((b, i) =>
        b.kind === "paragraph" ? (
          <p key={i} className="min-w-0 wrap-anywhere">
            {inline(b.inline)}
          </p>
        ) : b.kind === "heading" ? (
          <p key={i} className="min-w-0 font-semibold wrap-anywhere">
            {inline(b.inline)}
          </p>
        ) : b.kind === "code" ? (
          <pre key={i} className="tab-2 min-w-0 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs/relaxed">
            {b.text}
          </pre>
        ) : b.ordered ? (
          <ol key={i} className="grid min-w-0 list-decimal gap-1 pl-5">
            {b.items.map((item, k) => (
              <li key={k} className="min-w-0 wrap-anywhere">
                {inline(item)}
              </li>
            ))}
          </ol>
        ) : (
          <ul key={i} className="grid min-w-0 list-disc gap-1 pl-5">
            {b.items.map((item, k) => (
              <li key={k} className="min-w-0 wrap-anywhere">
                {inline(item)}
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
