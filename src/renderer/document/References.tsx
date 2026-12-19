import { ArrowRight, ArrowUpRight, ChevronDown, Search, X } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Hint } from "@/components/ui/tooltip";
import type { ItemId, ReviewView } from "../../core/types";
import { arrowFocus } from "../arrowFocus";
import type { ReviewMemory } from "../navigation/storage";
import { ReadingContext } from "../readingState";
import { fileReferences, itemReferences, readSearch, searchReferences, type Reference } from "./referenceIndex";

export const LONG_LIST = 12;

type Target = "attention-item" | "explainer-item" | "explainer-file" | "index-item" | "index-file" | "jump-file";

function ReferenceFilter({ label, all, value, choices, choose, ...attrs }: {
  label: string; all: string; value: string; choices: string[]; choose: (value: string) => void;
  "data-reference-group"?: boolean; "data-reference-filter"?: boolean;
}) {
  return <span className="relative min-w-0 flex-1">
    <select {...attrs} data-tint={!!value || undefined} aria-label={label} value={value} onChange={event => choose(event.target.value)}
      className={cn("w-full cursor-pointer appearance-none rounded-md border py-1 pr-6 pl-2 text-ellipsis text-sm outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring",
        value ? "border-accent bg-selected font-medium text-fg" : "border-border bg-card text-fg-muted hover:bg-hover hover:text-fg")}>
      <option value="">{all}</option>
      {choices.map(choice => <option key={choice}>{choice}</option>)}
    </select>
    <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-1.5 size-3.5 -translate-y-1/2" />
  </span>;
}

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

  return <div className="@container grid min-w-0 gap-1" data-reference-list={target} data-no-dive>
    {large && (
      <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-reference-tools>
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-muted" />
          <Input ref={input} type="search" className="pl-8" placeholder={name} aria-label={name}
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
        </div>
        <div className="flex min-w-0 gap-1.5 empty:hidden" data-reference-filters>
          {groups.length > 1 && <ReferenceFilter label={files ? "Folder" : "Chapter"} all={files ? "All folders" : "All chapters"}
            value={search.group} choices={groups} choose={group => update({ group })} data-reference-group />}
          {filters.length > 0 && <ReferenceFilter label="Review status" all="All states"
            value={search.filter} choices={filters} choose={filter => update({ filter })} data-reference-filter />}
        </div>
        <span role="status" className="text-right text-xs text-fg-muted tabular-nums">{filtered ? count + " of " : ""}{rows.length}</span>
        <span className="size-6">
          {filtered && <Hint side="top" label="Clear search and filters">
            <Button size="icon-xs" variant="ghost" aria-label="Clear search and filters" onClick={() => { update(readSearch(null)); input.current?.focus(); }} data-reference-clear><X /></Button>
          </Hint>}
        </span>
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
              <span className={cn("min-w-0", files && "font-mono text-sm", large && "min-w-path flex-1")}>
                {files && group && row.label.startsWith(group + "/")
                  ? <><span className="sr-only">{group}/</span>{row.label.slice(group.length + 1)}</>
                  : row.label}
              </span>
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
      {review.files.length > 0 && <Segmented aria-label="Search in" fit value={files ? "files" : "items"}
        onValueChange={value => choose(value === "files")} options={[{ value: "items", label: "Items" }, { value: "files", label: "Files" }]} />}
      {files
        ? <References key="files" rows={fileReferences(review, onFile)} memory={memory} target="index-file" name="Search changed files" />
        : <References key="items" rows={itemReferences(review, review.items, reading, onItem)} memory={memory} target="index-item" name="Search items or paths" />}
    </>}
  </div>;
}
