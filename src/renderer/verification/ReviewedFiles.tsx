import { ArrowUpRight, ChevronDown, FileDiff } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { FileView, ItemListing } from "../../core/types";
import { arrowFocus } from "../arrowFocus";

type Comparison = {
  items: readonly Pick<ItemListing, "id" | "freshness">[];
  files: readonly Pick<FileView, "path" | "items">[];
};

/** Use the current comparison's paths, never a filename or line from an older explanation. */
export function reviewedFiles({ items, files }: Comparison) {
  const behind = new Set(items.filter(item => item.freshness === "behind").map(item => item.id));
  const earlier: string[] = [];
  const rest: string[] = [];
  for (const file of files) {
    const paths = file.items.some(id => behind.has(id)) ? earlier : rest;
    paths.push(file.path);
  }
  return { paths: [...earlier, ...rest], behind: behind.size };
}

export function ReviewedFiles({ comparison, disabled, visit }: {
  comparison: Comparison; disabled: boolean; visit: (path: string) => void;
}) {
  const { paths, behind } = reviewedFiles(comparison);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const query = filter.trim().toLowerCase();
  const matches = query ? paths.filter(path => path.toLowerCase().includes(query)) : paths;
  const first = paths[0];
  const choose = (path: string) => {
    if (disabled) return;
    setOpen(false);
    visit(path);
  };
  if (!first && !behind) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
      {first && (paths.length === 1 ?
        <Hint side="top" label={<span className="font-mono wrap-anywhere">{first}</span>} disabled={!first.includes("/") && first.length < 28}>
          <Button size="xs" className="min-w-0 max-w-full" disabled={disabled} focusableWhenDisabled
            data-finish-file={first} onClick={() => visit(first)}>
            <FileDiff aria-hidden />Open current diff
            <Truncate className="font-mono text-accent">{first.slice(first.lastIndexOf("/") + 1)}</Truncate>
            <ArrowUpRight aria-hidden />
          </Button>
        </Hint> :
        <Popover open={open} onOpenChange={value => { setOpen(value); setFilter(""); }}>
          <PopoverTrigger render={<Button size="xs" disabled={disabled} focusableWhenDisabled data-finish-files />}>
            <FileDiff aria-hidden />Current diffs · {paths.length} files <ChevronDown aria-hidden />
          </PopoverTrigger>
          <PopoverContent size="lg" align="start" initialFocus={search} onKeyDown={event => arrowFocus(event, "input, button")}>
            <PopoverHeader heading="Open current diff" />
            <Input type="search" ref={search} aria-label="Find a file" placeholder="Find a file" value={filter}
              onChange={event => setFilter(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && matches.length === 1 && matches[0]) choose(matches[0]);
              }} />
            <div className="grid max-h-picker min-h-0 gap-0.5 overflow-y-auto">
              {matches.map(path =>
                <Button key={path} size="choice" variant="ghost" data-finish-file={path} disabled={disabled} focusableWhenDisabled
                  onClick={() => choose(path)}>
                  <span className="min-w-0 flex-1 font-mono wrap-anywhere">{path}</span>
                  <ArrowUpRight aria-hidden />
                </Button>)}
              {!matches.length && <p className="text-fg-muted" role="status">No matching files</p>}
            </div>
          </PopoverContent>
        </Popover>)}
      {!!behind && <p className="text-warning">{behind === 1 ? "One summary describes earlier code." : behind + " summaries describe earlier code."}</p>}
    </div>
  );
}
