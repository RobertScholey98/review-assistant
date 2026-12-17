import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const PAGE_SIZE = 20;

/** Keep the number of mounted history dialogs and keyboard stops independent of the size of the change. */
export function FileList<T extends { readonly path: string }>({ rows, name, children }: {
  rows: readonly T[]; name: string; children: (row: T) => ReactNode;
}) {
  return <FilteredList rows={rows} name={name} label="path" threshold={PAGE_SIZE} match={(r, filter) => r.path.toLowerCase().includes(filter)}>{children}</FilteredList>;
}

export function FilteredList<T>({ rows, name, label, match, children, threshold = 1 }: {
  rows: readonly T[]; name: string; label: string; threshold?: number; match: (row: T, filter: string) => boolean; children: (row: T) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const filter = query.trim().toLowerCase();
  const results = filter ? rows.filter((r) => match(r, filter)) : rows;
  const last = Math.max(0, Math.ceil(results.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const start = current * PAGE_SIZE;
  return <div className="grid min-w-0 gap-1">
    {(rows.length > threshold || query) && <div className="flex min-w-0 flex-wrap items-center gap-2 py-1">
      <Input className="grow basis-path" type="search" placeholder={"Filter by " + label} aria-label={"Filter " + name + " by " + label} value={query}
        onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
      <span role="status" className="text-xs text-fg-muted tabular-nums">
        {results.length === 0 ? "No matches" : (start + 1) + "–" + Math.min(start + PAGE_SIZE, results.length) + " of " + results.length}
      </span>
      {last > 0 && <div className="flex gap-1">
        <Button size="xs" aria-label={"Previous " + name} disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</Button>
        <Button size="xs" aria-label={"Next " + name} disabled={current === last} onClick={() => setPage(current + 1)}>Next</Button>
      </div>}
    </div>}
    {results.slice(start, start + PAGE_SIZE).map(children)}
  </div>;
}
