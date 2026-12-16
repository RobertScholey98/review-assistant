import { ArrowRight, ArrowUpRight, Search } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ItemId, ReviewView } from "../../core/types";
import { arrowFocus } from "../arrowFocus";
import type { ReviewMemory } from "../navigation/storage";
import { ReadingContext } from "../readingState";
import { fileReferences, itemReferences, readSearch, searchReferences, type Reference } from "./referenceIndex";

export const LONG_LIST = 12;
const selectClass = "min-h-7 min-w-0 max-w-full rounded-md border border-border-strong bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Target = "attention-item" | "explainer-item" | "explainer-file" | "index-item" | "index-file" | "jump-file";

/** Bounded list with a stable toolbar. Search and scroll belong to this list in this review. */
export function References({ rows, target, name, memory, scope = target }: {
  rows: readonly Reference[];
  target: Target;
  name: string;
  memory?: ReviewMemory;
  scope?: string;
}) {
  const field = "references:" + scope;
  const [saved, setSaved] = useState(() => readSearch(memory?.fields[field]));
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const large = rows.length >= LONG_LIST || target.startsWith("index-");
  const files = target.endsWith("-file");
  const groups = [...new Set(rows.map(row => row.group))];
  const filters = [...new Set(rows.flatMap(row => row.filters ?? []))];
  const search = large ? { ...saved, group: groups.includes(saved.group) ? saved.group : "",
    filter: filters.includes(saved.filter) ? saved.filter : "" } : readSearch(null);
  const matches = large ? searchReferences(rows, search) : [["", rows] as const];
  const count = matches.reduce((total, [, rows]) => total + rows.length, 0);
  const filtered = search.query || search.group || search.filter;
  const update = (change: Partial<typeof search>) => {
    const next = { ...search, ...change, top: 0 };
    setSaved(next);
    memory?.patch({ [field]: next });
    if (results.current) results.current.scrollTop = 0;
  };
  useLayoutEffect(() => {
    if (results.current) results.current.scrollTop = saved.top;
  }, [saved]);

  return <div className="grid min-w-0 gap-1" data-reference-list={target} data-no-dive>
    {large && (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input ref={input} type="search" className="min-h-7 min-w-path flex-1" placeholder={name} aria-label={name}
          data-reference-search={target} value={search.query} onChange={event => update({ query: event.target.value })}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              matches[0]?.[1][0]?.open?.();
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              results.current?.querySelector("button")?.focus();
            }
          }} />
        {groups.length > 1 && <select aria-label={files ? "Folder" : "Chapter"} className={selectClass}
          value={search.group} onChange={event => update({ group: event.target.value })} data-reference-group>
          <option value="">{files ? "All folders" : "All chapters"}</option>
          {groups.map(group => <option key={group}>{group}</option>)}
        </select>}
        {filters.length > 0 && <select aria-label="Review status" className={selectClass}
          value={search.filter} onChange={event => update({ filter: event.target.value })} data-reference-filter>
          <option value="">All states</option>
          {filters.map(filter => <option key={filter}>{filter}</option>)}
        </select>}
        <span role="status" className="text-xs text-fg-muted tabular-nums">{filtered ? count + " of " : ""}{rows.length}</span>
        {filtered &&
          <Button size="xs" variant="ghost" onClick={() => { update(readSearch(null)); input.current?.focus(); }} data-reference-clear>Clear</Button>}
      </div>
    )}
    <div ref={results} className={cn("grid min-w-0 gap-2", large && "max-h-thumb overflow-y-auto")}
      onKeyDown={event => {
        if (!arrowFocus(event, "button") && event.key === "ArrowUp" && input.current) {
          event.preventDefault();
          input.current.focus();
        }
      }}
      onScroll={event => memory?.patch({ [field]: { ...search, top: Math.max(0, event.currentTarget.scrollTop) } })}
      data-reference-results data-long-list={large || undefined}>
      {count === 0 && <p className="py-2 text-sm text-fg-muted">No matches. Clear the filters to see everything.</p>}
      {matches.map(([group, entries]) => (
        <div key={group} className="grid min-w-0">
          {group && <h4 className="flex items-baseline gap-2 px-1 py-1.5 text-sm font-semibold wrap-anywhere">
            {group}<span className="text-xs font-normal text-fg-muted tabular-nums">{entries.length}</span>
          </h4>}
          {entries.map(row => row.open ? (
            <button key={row.id} type="button" onClick={row.open} {...{ ["data-" + target]: row.id }}
              className={cn("flex min-w-0 items-baseline gap-2 rounded-sm text-left text-base wrap-anywhere outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                large ? "flex-wrap px-1 py-1.5 gap-y-0.5" : "py-0.5 font-medium text-accent hover:underline")}>
              <span className={cn("min-w-0", files && "font-mono text-sm", large && "min-w-path flex-1")}>{row.label}</span>
              {large && row.detail && <span className="text-xs text-fg-muted">{row.detail}</span>}
              {files ? <ArrowUpRight className="size-3.5 shrink-0 self-center text-accent" aria-hidden />
                : <ArrowRight className="size-3.5 shrink-0 self-center text-accent" aria-hidden />}
            </button>
          ) : <p key={row.id} className="font-mono text-sm wrap-anywhere">{row.label}</p>)}
        </div>
      ))}
    </div>
  </div>;
}

export function ReviewIndex({ review, memory, onItem, onFile }: {
  review: ReviewView; memory?: ReviewMemory; onItem: (id: ItemId) => void; onFile: (path: string) => void;
}) {
  const reading = useContext(ReadingContext);
  const [show, setShow] = useState(() => memory?.fields.indexOpen === true);
  const [fileTab, setFiles] = useState(() => memory?.fields.indexFiles === true);
  const files = fileTab && review.files.length > 0;
  if (Math.max(review.items.length, review.files.length) < LONG_LIST) return null;
  const choose = (files: boolean) => {
    setFiles(files);
    memory?.patch({ indexFiles: files });
  };
  return <div className="grid min-w-0 gap-2" data-review-index>
    <button type="button" className="flex items-center gap-1.5 justify-self-start rounded-sm text-sm font-medium text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      aria-expanded={show} onClick={() => { setShow(!show); memory?.patch({ indexOpen: !show }); }}>
      <Search aria-hidden className="size-3.5" />{show ? "Close search" : review.files.length ? "Find an item or file" : "Find an item"}
    </button>
    {show && <>
      {review.files.length > 0 && <div className="flex gap-1">
        <Button size="xs" variant="ghost" aria-pressed={!files} onClick={() => choose(false)}>Items</Button>
        <Button size="xs" variant="ghost" aria-pressed={files} onClick={() => choose(true)}>Files</Button>
      </div>}
      {files
        ? <References key="files" rows={fileReferences(review, onFile)} memory={memory} target="index-file" name="Search changed files" />
        : <References key="items" rows={itemReferences(review, review.items, reading, onItem)} memory={memory} target="index-item" name="Search items or paths" />}
    </>}
  </div>;
}
