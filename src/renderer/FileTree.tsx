import { ChevronRight, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "cn";
import { Count } from "@/components/ui/count";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { STATUS_LABEL } from "../core/machines";
import type { ItemId, ItemListing, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { useReading } from "./readingState";
import { Lines } from "./page";
import { FILE_STATE, FileMark, StatusMark } from "./status";
import { ancestors, buildTree, fileHasGaps, type TreeDir, type TreeFile, type TreeFilter } from "./tree";

const ROW = "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left text-sm outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/** A tree this size or smaller opens its top folders; a larger one starts shut, so the user opens only what they want. */
const OPEN_UNDER = 120;

function FileRow({
  entry,
  selected,
  items,
  onFile,
  onItem,
}: {
  entry: TreeFile;
  selected: boolean;
  items: ReadonlyMap<ItemId, ItemListing>;
  onFile: (path: string | null) => void;
  onItem: (item: ItemId) => void;
}) {
  const { file } = entry;
  const decision = file.coverage ? {
    approved: "File approved", partial: "Partly approved", stale: "Changed since approval",
    none: "File not approved", uncovered: "File not approved",
    thread: FILE_STATE.thread.label, commented: FILE_STATE.commented.label,
  }[entry.state] : FILE_STATE[entry.state].label;
  const summary = [
    decision,
    file.coverage && !file.items.length && "No linked item",
    fileHasGaps(file) && "Evidence gaps",
  ].filter(Boolean).join(" · ");
  return (
    <li>
      <Hint side="right" label={<span data-scope-hint>
        {file.path}{file.from && " · renamed from " + file.from}
        <span className="block font-medium">{summary}</span>
      </span>}>
        <button type="button" className={cn(ROW, "aria-pressed:bg-selected aria-pressed:font-medium")} aria-pressed={selected} onClick={() => onFile(selected ? null : file.path)} data-tree-file={file.path} data-state={entry.state}>
          <FileMark state={entry.state} />
          <span className="sr-only">{FILE_STATE[entry.state].label}:</span>
          <Truncate className="flex-1 font-mono text-xs">{entry.name}</Truncate>
          {entry.state !== "uncovered" && fileHasGaps(file) && (
            <TriangleAlert aria-label="Evidence gaps" className="size-3.5 shrink-0 text-warning" />
          )}
          <Lines change={file} />
        </button>
      </Hint>
      {selected && (
        <ul className="my-1 ml-3 grid gap-0.5 border-l-2 border-accent pl-2" data-file-items>
          {file.items.length === 0 ? (
            <li className="py-1 text-xs text-fg-muted">No item covers this file.</li>
          ) : (
            file.items.map((id) => {
              const item = items.get(id);
              return (
                <li key={id}>
                  <Hint side="right" label={<span data-scope-hint>{item ? plainProse(item.title) + " · " + STATUS_LABEL[item.status] : id}</span>}>
                    <button
                      type="button"
                      onClick={() => onItem(id)}
                      className="flex w-full min-w-0 items-start gap-1.5 rounded-sm py-1 pr-1 text-left text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      data-file-item={id}
                    >
                      <StatusMark status={item?.status ?? "none"} className="mt-px" />
                      <span className="line-clamp-2 min-w-0 wrap-anywhere">{item === undefined ? id : plainProse(item.title)}</span>
                    </button>
                  </Hint>
                </li>
              );
            })
          )}
        </ul>
      )}
    </li>
  );
}

function DirRows({
  dir,
  isOpen,
  onToggle,
  selected,
  items,
  onFile,
  onItem,
}: {
  dir: TreeDir;
  isOpen: (path: string) => boolean;
  onToggle: (path: string) => void;
  selected: string | null;
  items: ReadonlyMap<ItemId, ItemListing>;
  onFile: (path: string | null) => void;
  onItem: (item: ItemId) => void;
}) {
  return (
    <>
      {dir.dirs.map((d) => {
        const open = isOpen(d.path);
        return (
          <li key={d.path}>
            <Hint side="right" label={<span data-scope-hint>{d.path} · {d.approved} of {d.total} files approved{d.uncovered > 0 && " · " + d.uncovered + " with evidence gaps"}</span>}>
              <button type="button" className={ROW} aria-expanded={open} onClick={() => onToggle(d.path)} data-tree-dir={d.path} data-state={d.state}>
                <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-muted transition-transform", open && "rotate-90")} />
                <Truncate className="flex-1 font-mono text-xs font-medium">{d.name}</Truncate>
                <FileMark state={d.state} />
                <Count className="text-xs">{`${d.approved}/${d.total}`}</Count>
              </button>
            </Hint>
            {/* Rendered only while open, so a tree of hundreds of files costs what the user has opened. */}
            {open && (
              <ul className="ml-3 grid gap-0.5 border-l border-border pl-1">
                <DirRows dir={d} isOpen={isOpen} onToggle={onToggle} selected={selected} items={items} onFile={onFile} onItem={onItem} />
              </ul>
            )}
          </li>
        );
      })}
      {dir.files.map((f) => (
        <FileRow key={f.file.path} entry={f} selected={selected === f.file.path} items={items} onFile={onFile} onItem={onItem} />
      ))}
    </>
  );
}

/**
 * The changed files as a tree, read from git now. An approved file requires a file decision or
 * complete change coverage. Its behaviour items may have separate outstanding decisions.
 */
export function FileTree({
  review,
  filter,
  selected,
  onFile,
  onItem,
}: {
  review: ReviewView;
  filter: TreeFilter;
  selected: string | null;
  onFile: (path: string | null) => void;
  onItem: (item: ItemId) => void;
}) {
  const items = useMemo(() => new Map(review.items.map((i) => [i.id, i])), [review.items]);
  const { decisions } = useReading();
  const tree = useMemo(() => buildTree(review.files, (id) => items.get(id)?.status, filter, (file) => {
    const decision = decisions.get(file.path);
    if (!decision) return undefined;
    if (decision.fingerprint !== file.fingerprint || file.coverage?.changed) return "stale";
    return decision.value === "all" ? "approved" : "partial";
  }), [review.files, items, filter, decisions]);
  // The user's own opens and shuts, over the default: top folders open in a small tree, and the way to the chosen file.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const onWay = useMemo(() => new Set(selected === null ? [] : ancestors(tree, selected)), [tree, selected]);
  const top = useMemo(() => new Set(tree.dirs.map((d) => d.path)), [tree]);
  const isOpen = (path: string) => toggled.get(path) ?? (onWay.has(path) || filter !== "all" || (tree.total <= OPEN_UNDER && top.has(path)));
  const onToggle = (path: string) => setToggled((m) => new Map(m).set(path, !isOpen(path)));
  if (tree.total === 0) {
    return (
      <p className="px-2 py-3 text-sm/relaxed text-fg-muted" data-tree-empty>
        {filter === "uncovered" ? "Every change has evidence in an item." : filter === "open" ? "Every file is approved." : "The diff changes no files."}
      </p>
    );
  }
  return (
    <ul className="grid gap-0.5" aria-label="Changed files" data-file-tree>
      <DirRows dir={tree} isOpen={isOpen} onToggle={onToggle} selected={selected} items={items} onFile={onFile} onItem={onItem} />
    </ul>
  );
}
