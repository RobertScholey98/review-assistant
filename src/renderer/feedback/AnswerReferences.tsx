import { useContext, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { locationSpans } from "../../core/learning/locations";
import type { AnswerCitation, Delivered } from "../../core/learning/types";
import type { GitState } from "../../core/types";
import { LearnIntegration } from "../learning/integration";
import { Markdown } from "../Markdown";
import { SourceTokens } from "../SourceTokens";

function address(ref: AnswerCitation) {
  return ref.file + ":" + ref.from + (ref.from === ref.to ? "" : "-" + ref.to);
}

/** Make only exact references from the question's committed source interactive. */
export function AnswerMarkdown({ source, read, git, className }: {
  source: string; read?: Delivered; git?: GitState; className?: string;
}) {
  const { onFile } = useContext(LearnIntegration);
  const current = git?.kind === "ok" && read?.tip === git.tipSha;
  return <Markdown source={source} className={className} renderInline={(value, kind) => {
    if (!current || !read?.citations?.length || !onFile) return null;
    const parts: ReactNode[] = [];
    let after = 0;
    for (const { file, from, to, start, end } of locationSpans(value)) {
      // Keep a command or code fragment intact, even if it contains a reference.
      if (kind === "code" && (start !== 0 || end !== value.length)) return null;
      const ref = read.citations.find(c => c.file === file && c.from === from && c.to === to);
      if (!ref) continue;
      if (start > after) parts.push(value.slice(after, start));
      const label = value.slice(start, end);
      parts.push(<button type="button" key={start}
        className="rounded-sm text-left font-mono text-accent underline decoration-dotted underline-offset-2 wrap-anywhere hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={"Open " + label + " in source"} data-answer-link={address(ref)}
        onClick={e => onFile(ref.file, ref.from, read.tip, e.currentTarget)}>{label}</button>);
      after = end;
    }
    if (!after) return null;
    if (after < value.length) parts.push(value.slice(after));
    return parts;
  }} />;
}

export function AnswerReferences({ source, git }: { source: Delivered; git: GitState }) {
  const { onFile } = useContext(LearnIntegration);
  const [full, showFull] = useState(false);
  const current = git.kind === "ok" && source.tip === git.tipSha;
  const lines = source.citations ?? [];
  return <details className="min-w-0" data-answer-references>
    <summary className="cursor-pointer rounded-sm py-1 hover:text-fg focus-visible:outline-2 focus-visible:outline-ring">
      {current ? "Cited lines" : "Original lines"} · {lines.length}
    </summary>
    <div className="grid min-w-0 gap-2">
      {!current && <button type="button" aria-expanded={full} onClick={() => showFull(!full)}
        aria-label={full ? "Shorten revision " + source.tip : "Show full revision " + source.tip.slice(0, 8)}
        className="min-w-0 justify-self-start rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring">
        Revision <span className="font-mono wrap-anywhere">{full ? source.tip : source.tip.slice(0, 8) + "…"}</span>
      </button>}
      {lines.map(ref => <div key={address(ref)} className="grid min-w-0 gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1">
          <bdi className="min-w-0 font-mono wrap-anywhere">{address(ref)}</bdi>
          {onFile && git.kind === "ok" && <Button size="xs" variant="ghost" data-answer-file={address(ref)}
            onClick={e => onFile(ref.file, current ? ref.from : undefined, source.tip, e.currentTarget)}>
            {current ? "Open line" : "Open current file"} <ArrowUpRight aria-hidden />
          </Button>}
        </div>
        <pre className="max-w-full overflow-auto rounded-md bg-muted p-2 font-mono whitespace-pre-wrap text-fg wrap-anywhere" data-answer-excerpt={address(ref)}>
          <SourceTokens path={ref.file} text={ref.code} />
        </pre>
      </div>)}
    </div>
  </details>;
}
