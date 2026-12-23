import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ChangeHistory } from "../../core/history/types";
import type { ReviewView } from "../../core/types";
import type { Api } from "../api";
import { diffRows, type DiffRow } from "../diff";
import { UnifiedSample } from "../document/CodeSample";
import { HistoryButton } from "../history/History";
import { privateProblem } from "./conversation";

export type Patch = { readonly sha: string; readonly subject?: string; readonly files: readonly string[] };

const ROWS = 40;
const FILES = 6;

/** History opens on a path in the comparison and offers every file of that commit. */
export function reviewPath(review: ReviewView, files: readonly string[]) {
  return files.find(path => review.files.some(file => file.path === path)) ?? files[0];
}

/** The passages a patch changes. Git's notes only matter when it has no lines to show. */
export function patchPassages(text: string) {
  const passages: DiffRow[][] = [];
  const notes: string[] = [];
  for (const row of diffRows(text)) {
    if (row.kind === "hunk") passages.push([]);
    else if (row.kind === "meta") notes.push(row.text);
    else passages.at(-1)?.push(row);
  }
  return { passages: passages.filter(rows => rows.length), notes };
}

/** A short excerpt leaves the decision in view. Never hide just a line or two. */
export function clipPassages(passages: readonly (readonly DiffRow[])[], limit = ROWS) {
  const total = passages.reduce((sum, rows) => sum + rows.length, 0);
  if (total <= limit + 5) return { shown: passages, hidden: 0 };
  let room = limit;
  const shown = passages.flatMap(rows => {
    const part = rows.slice(0, room);
    room -= part.length;
    return part.length ? [part] : [];
  });
  return { shown, hidden: total - limit };
}

export function PatchBody({ path, history }: { path: string; history: Pick<ChangeHistory, "diff" | "files"> }) {
  const [all, showAll] = useState(false);
  const text = history.diff?.text ?? null;
  const { passages, notes } = useMemo(() => text === null ? { passages: [], notes: [] } : patchPassages(text), [text]);
  const { shown, hidden } = clipPassages(passages, all ? Infinity : ROWS);
  if (!passages.length) {
    const file = history.files.find(f => f.path === (history.diff?.path ?? path));
    return <p className="text-xs text-fg-muted" data-evidence-empty>
      {file?.binary ? "Binary file. View the patch for details."
        : file?.from ? "Renamed from " + file.from + ". No lines changed."
        : notes.length ? notes.join(" · ") : "No text preview. View the patch for details."}
    </p>;
  }
  return <div tabIndex={-1} className="grid min-w-0 gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" data-evidence-lines>
    {shown.map((rows, i) => {
      const line = rows[0]?.new ?? rows[0]?.old;
      return <div key={i} className="grid min-w-0 gap-1">
        {passages.length > 1 && line != null && <p className="text-xs text-fg-muted tabular-nums">Line {line}</p>}
        <div className="grid min-w-0 overflow-hidden rounded-md bg-card py-1.5 ring-1 ring-border">
          <UnifiedSample path={path} rows={rows} />
        </div>
      </div>;
    })}
    {hidden > 0 && <Button type="button" size="xs" variant="ghost" className="justify-self-start" data-evidence-more
      onClick={e => {
        e.currentTarget.closest<HTMLElement>("[data-evidence-lines]")?.focus({ preventScroll: true });
        showAll(true);
      }}>Show {hidden} more lines</Button>}
  </div>;
}

function FilePatch({ review, api, patch, path, first, plain, onShown }: {
  review: ReviewView; api: Pick<Api, "history">; patch: Patch; path: string; first: boolean; plain: boolean; onShown?: () => void;
}) {
  const [open, setOpen] = useState(first);
  const [read, setRead] = useState<{ data: ChangeHistory } | { error: string }>();
  const id = review.review.id;
  // A file can leave the comparison after this commit. Another file of the
  // commit still leads to its history.
  const from = review.files.some(file => file.path === path) ? path : reviewPath(review, patch.files) ?? path;
  useEffect(() => {
    if (!open || read) return;
    let live = true;
    void api.history(id, { path: from, commit: patch.sha, ...(from !== path && { file: path }) }).then(result => {
      if (live) setRead(result.ok ? { data: result.data } : { error: privateProblem(result.error.message) });
    });
    return () => { live = false; };
  }, [api, id, open, read, from, path, patch.sha]);
  useLayoutEffect(() => {
    if (first && read) onShown?.();
  }, [read]);
  const file = read && "data" in read ? read.data.files.find(f => f.path === path) : undefined;
  const body = !read ? <p role="status" className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner aria-hidden className="size-3" />Loading the change…</p>
    : "error" in read ? <div className="grid justify-items-start gap-1 text-xs">
      <p role="alert" className="text-danger wrap-anywhere">Couldn’t load the changed lines. {read.error}</p>
      <Button type="button" size="xs" variant="ghost" onClick={e => {
        e.currentTarget.closest("details")?.querySelector("summary")?.focus({ preventScroll: true });
        setRead(undefined);
      }}>Try again</Button>
    </div>
    : <PatchBody path={path} history={read.data} />;
  if (plain) return <div className="min-w-0" data-evidence-file={path}>{body}</div>;
  return <details open={open} className="min-w-0" data-evidence-file={path}
    onToggle={e => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
    <summary className="cursor-pointer rounded-sm text-xs text-fg-muted wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      <span className="font-mono text-fg">{path}</span>
      {file && !file.binary && <span className="tabular-nums"> · <span className="text-success">+{file.added}</span> <span className="text-danger">−{file.removed}</span></span>}
      {file?.status === "added" && " · New file"}
      {file?.status === "deleted" && " · Deleted"}
    </summary>
    {open && <div className="min-w-0 pt-1">{body}</div>}
  </details>;
}

/** The lines a commit changed, read from Git. Nothing here comes from the writer's own description. */
export function ChangeEvidence({ review, api, patches, plain = false, onShown }: {
  review: ReviewView;
  api: Pick<Api, "history">;
  patches: readonly Patch[];
  /** The caller already names the only file. */
  plain?: boolean;
  onShown?: () => void;
}) {
  const [all, showAll] = useState(false);
  const closed = review.review.settledAt != null;
  return <div className="grid w-full min-w-0 gap-2" data-change-evidence>
    {closed && <p className="text-xs text-fg-muted">Reopen this review to see the changed lines.</p>}
    {patches.map((patch, i) => {
      const files = all ? patch.files : patch.files.slice(0, FILES);
      return <div key={patch.sha} className="grid min-w-0 gap-1.5" data-evidence-commit={patch.sha}>
        {patches.length > 1 && patch.subject && <p className="text-sm font-medium wrap-anywhere">{patch.subject}</p>}
        {!patch.files.length && <p className="text-xs text-fg-muted">Changed files unavailable</p>}
        {files.map((path, j) => closed ? <p key={path} className="font-mono text-xs wrap-anywhere">{path}</p>
          : <FilePatch key={path} review={review} api={api} patch={patch} path={path} first={i === 0 && j === 0} plain={plain} onShown={onShown} />)}
        {files.length < patch.files.length && <Button type="button" size="xs" variant="ghost" className="justify-self-start"
          onClick={e => {
            e.currentTarget.closest<HTMLElement>("[data-evidence-commit]")?.querySelector("summary")?.focus({ preventScroll: true });
            showAll(true);
          }}>Show {patch.files.length - files.length} more files</Button>}
      </div>;
    })}
  </div>;
}

/** The complete commit, with its history and the option to revert. */
export function PatchButton({ review, api, patch, refresh }: {
  review: ReviewView; api?: Api; patch: Patch; refresh?: () => void;
}) {
  const path = reviewPath(review, patch.files);
  const count = patch.files.length;
  return path && api?.history ? <HistoryButton label={"View patch · " + count + (count === 1 ? " file" : " files")}
    path={path} commit={patch.sha} api={api} review={review.review.id} onSaved={refresh} /> : <span>Patch unavailable</span>;
}
