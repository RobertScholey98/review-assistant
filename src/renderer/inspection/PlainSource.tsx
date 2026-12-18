import { ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DIFF_CAP } from "../diff";
import { sourceLine } from "../SourceTokens";
import type { InspectionDiff } from "./model";
import { reveal, savePosition, useInspectionViewport, type Positions } from "./position";
import { findLine, sourceLines } from "./source";
import { tokenize } from "./syntax";

type Destination = { line: number; match?: { column: number; query: string }; top?: number; left?: number };

/** The read-only tip. Search and jump operate on source line numbers, never diff rows. */
export const PlainSource = memo(function PlainSource({ path, text, plain, focusLine, positions, positionKey, wrap, wrapControl }: Pick<InspectionDiff, "path" | "text" | "plain"> & {
  wrapControl?: ReactNode;
  focusLine?: number;
  positions: Positions;
  positionKey: string;
  wrap: boolean;
}) {
  const lines = useMemo(() => sourceLines({ text, plain }), [text, plain]);
  const tokens = useMemo(() => tokenize(path, lines), [path, lines]);
  const root = useRef<HTMLDivElement>(null);
  useInspectionViewport(root);
  const search = useRef<HTMLInputElement>(null);
  const jump = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const [target, setTarget] = useState<Destination>(() => {
    const saved = !focusLine ? positions.current.get(positionKey) : undefined;
    const line = Math.max(1, Math.min(lines.length, focusLine ?? saved?.[1] ?? 1));
    return { line, top: saved?.[0], left: saved && positions.current.get(positionKey + ":window")?.[0] };
  });
  const start = Math.floor((target.line - 1) / DIFF_CAP) * DIFF_CAP;
  const end = Math.min(lines.length, start + DIFF_CAP);
  const find = (by: -1 | 1) => {
    const query = search.current?.value;
    if (!query) return search.current?.focus();
    const previous = target.match?.query === query ? target.match.column : undefined;
    const match = findLine(lines, query, previous === undefined ? target.line - by : target.line, by, previous);
    setMessage(match ? "" : "No matches");
    if (match) setTarget({ line: match.line, match: { column: match.column, query } });
  };
  const go = (line: number) => {
    if (!lines.length) return;
    if (!Number.isSafeInteger(line) || line < 1 || line > lines.length) return setMessage(`Enter a line from 1 to ${lines.length}`);
    setMessage("");
    setTarget({ line });
  };
  useLayoutEffect(() => {
    const body = root.current?.closest<HTMLElement>("[data-viewer-body]");
    if (!body) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-source-line="${target.line}"]`);
    body.scrollLeft = target.left ?? 0;
    if (target.top !== undefined) body.scrollTop = target.top;
    else if (row) {
      const match = row.querySelector("mark");
      reveal(body, match ?? row);
      if (match && body.scrollWidth > body.clientWidth) body.scrollLeft = Math.max(0, match.getBoundingClientRect().left - body.getBoundingClientRect().left - body.clientWidth / 3);
    } else body.scrollTop = 0;
    const remember = () => savePosition(positions, positionKey, body, target.line, start);
    remember();
    body.addEventListener("scroll", remember);
    const keys = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("[role=dialog],[data-dive-chat],[data-chain-box]")) return;
      if (event.key === "Escape" && (event.target === search.current || event.target === jump.current)) {
        event.preventDefault();
        setMessage("");
        body.focus({ preventScroll: true });
      }
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return;
      const key = event.key.toLowerCase();
      const input = key === "f" ? search.current : key === "g" ? jump.current : null;
      if (!input) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      input.select();
    };
    const viewer = body.closest<HTMLElement>("[data-viewer]") ?? body;
    viewer.addEventListener("keydown", keys);
    return () => {
      viewer.removeEventListener("keydown", keys);
      body.removeEventListener("scroll", remember);
      remember();
    };
  }, [target, start, positions, positionKey]);

  return (
    <div ref={root} data-full-file data-plain-source data-inspection="plain" className={wrap ? undefined : "w-max min-w-full"}>
      <div className="sticky top-0 left-0 z-sticky flex flex-wrap items-center gap-1 border-b border-border bg-card px-2 py-1.5 text-xs text-fg-muted" data-inspection-controls data-no-dive>
        <div className="flex min-w-0 flex-1 basis-picker items-center gap-1">
          <Input ref={search} data-source-action="find" aria-label="Find in source" placeholder="Find in source" aria-keyshortcuts="Control+f Meta+f" spellCheck={false}
            onChange={() => {
              setMessage("");
              const body = root.current?.closest("[data-viewer-body]");
              if (target.match) setTarget({ line: target.line, top: body?.scrollTop, left: body?.scrollLeft });
            }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) find(e.shiftKey ? -1 : 1); }} />
          <Button size="icon-xs" variant="ghost" aria-label="Previous match" onClick={() => find(-1)}><ChevronUp aria-hidden /></Button>
          <Button size="icon-xs" variant="ghost" aria-label="Next match" onClick={() => find(1)}><ChevronDown aria-hidden /></Button>
        </div>
        <div className="flex items-center gap-1">
          <Input ref={jump} data-source-action="jump" disabled={!lines.length} className="w-16" aria-label="Go to line" placeholder="Line" inputMode="numeric" aria-keyshortcuts="Control+g Meta+g"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) go(Number(e.currentTarget.value)); }} />
          <Button size="icon-xs" variant="ghost" aria-label="Jump to line" disabled={!lines.length} onClick={() => go(Number(jump.current?.value))}><ArrowRight aria-hidden /></Button>
        </div>
        <span role="status" className="px-1 tabular-nums">{message || (lines.length ? `Line ${target.line} of ${lines.length}` : "Empty file")}</span>
        {wrapControl}
        {lines.length > DIFF_CAP && (
          <div className="flex basis-full flex-wrap items-center gap-1">
            <Button size="xs" variant="ghost" disabled={!start} onClick={() => go(start - DIFF_CAP + 1)}>Previous</Button>
            <span>Lines {start + 1}–{end}</span>
            <Button size="xs" variant="ghost" disabled={end === lines.length} onClick={() => go(end + 1)}>Next</Button>
          </div>
        )}
      </div>
      <div className="tab-2 bg-card pb-2 font-mono">
        {lines.slice(start, end).map((content, i) => {
          const line = start + i + 1;
          const match = line === target.line ? target.match : undefined;
          return (
            <div key={line} className="flex" data-source-line={line} aria-current={target.line === line ? "location" : undefined}>
              <span aria-hidden className="sticky left-0 min-w-12 shrink-0 bg-card px-2 text-right tabular-nums text-fg-muted select-none">{line}</span>
              <span className={wrap ? "min-w-0 flex-1 pr-4 whitespace-pre-wrap wrap-anywhere" : "pr-4 whitespace-pre"} data-new={line}>
                {sourceLine(content, tokens?.[line - 1], match ? {
                  start: match.column, end: match.column + match.query.length, className: "bg-selected text-fg",
                } : undefined)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
});
