import { ArrowLeft, GitCommitHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Result, ReviewId } from "../../core/types";
import { DIFF_CAP } from "../diff";
import { Unified } from "../DiffView";
import { reviewDrafts } from "../diveDrafts";
import { previewRows, sourceBuffer } from "./preview";
import { useWriting, writeOnce } from "./writes";

export type SourceApi = {
  source(id: ReviewId, path: string, fingerprint: string): Promise<Result<{ text: string; revision: string }>>;
  saveSource(id: ReviewId, path: string, revision: string, text: string): Promise<Result<{ sha: string }>>;
};

type Draft = { fingerprint: string; revision: string; original: string; ending: string; value: string };
// Like comment drafts, keep source only in this window. Never put it in persisted navigation state.
export const draftsOf = reviewDrafts<string, Draft>().of;

export function WorkingCopy({ id, path, api, fingerprint, line, wrap, onClose, onSaved }: {
  id: ReviewId;
  path: string;
  api: SourceApi;
  fingerprint: string;
  line: number;
  wrap: boolean;
  onClose: () => void;
  onSaved: (sha: string) => void;
}) {
  const drafts = draftsOf(id);
  const [buffer, setBuffer] = useState(() => drafts.get(path));
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const busy = useWriting(id);
  const changed = buffer && buffer.value !== buffer.original;
  const outdated = buffer && buffer.fingerprint !== fingerprint;
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => buffer && preview ? previewRows(buffer.original, buffer.value) : [], [buffer, preview]);
  const capped = rows.length > DIFF_CAP && !showAll;

  useEffect(() => {
    if (buffer) return;
    let active = true;
    setError(undefined);
    void api.source(id, path, fingerprint).then((result) => {
      if (!active) return;
      if (!result.ok) return setError(result.error.message);
      const source = sourceBuffer(result.data.text);
      if (!source) return setError("This file contains binary data or inconsistent line endings. Use an external editor to preserve its contents.");
      setBuffer({ ...source, original: source.value, revision: result.data.revision, fingerprint });
    }).catch(() => { if (active) setError("Couldn’t load the working copy."); });
    return () => { active = false; };
  }, [api, id, path, fingerprint, attempt, buffer]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    let offset = 0;
    for (let i = 1; i < line; i++) {
      const end = field.value.indexOf("\n", offset);
      if (end < 0) { offset = field.value.length; break; }
      offset = end + 1;
    }
    field.setSelectionRange(offset, offset);
    field.scrollTop = (line - 1) * parseFloat(getComputedStyle(field).lineHeight) - field.clientHeight / 3;
  }, [line, !!buffer]);

  useLayoutEffect(() => {
    if (preview) root.current?.querySelector<HTMLElement>("[data-source-preview]")?.focus();
    else input.current?.focus();
  }, [preview, !!buffer]);

  const commit = async () => {
    if (!preview || busy || !changed || outdated || capped || !buffer || drafts.get(path) !== buffer) return;
    await writeOnce(id, async () => {
      setError(undefined);
      let result;
      try {
        result = await api.saveSource(id, path, buffer.revision, buffer.value.replaceAll("\n", buffer.ending));
      } catch {
        setError("Couldn’t confirm the commit. Check the working copy before trying again.");
        return;
      }
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (drafts.get(path) === buffer) drafts.delete(path);
      if (root.current) root.current.closest<HTMLElement>("[data-viewer-body]")?.focus({ preventScroll: true });
      onSaved(result.data.sha);
    });
  };

  const back = () => {
    if (confirmDiscard) setConfirmDiscard(false);
    else if (preview) setPreview(false);
    else onClose();
  };

  return (
    <div
      ref={root} data-working-copy data-no-dive className="flex h-full min-w-0 flex-col bg-card"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          if (!busy) back();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
        <Button size="xs" variant="ghost" disabled={busy} onClick={back}>
          <ArrowLeft aria-hidden />{confirmDiscard ? "Keep draft" : preview ? "Back to edit" : "Back to review"}
        </Button>
        <div className="ml-auto flex flex-wrap gap-1">
          {confirmDiscard ? (
            <Button size="xs" variant="destructive" disabled={busy} onClick={() => { drafts.delete(path); onClose(); }}>Discard draft</Button>
          ) : preview ? (
            <span className="px-1 text-xs text-fg-muted">Preview changes</span>
          ) : (
            <>
              {changed && <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmDiscard(true)}>Discard…</Button>}
              {buffer && <Button size="xs" disabled={!changed || busy} onClick={() => { setShowAll(false); setPreview(true); }} data-preview-source>Preview changes</Button>}
            </>
          )}
        </div>
      </div>
      <div className="grid gap-1 border-b border-border bg-muted px-3 py-2 text-xs text-fg-muted">
        {preview ? (
          <p>Changes to <span className="font-mono wrap-anywhere text-fg">{path}</span> since you opened the working copy</p>
        ) : buffer ? (
          <p>{confirmDiscard ? "Discard all unsaved edits to this file?" : changed ? "Unsaved working copy · Draft kept in this window" : "Working copy · No unsaved changes"}</p>
        ) : !error && <p role="status">Loading working copy…</p>}
        {outdated && <p role="alert" className="text-warning">The reviewed file changed. Copy your draft before discarding it and reopening the working copy.</p>}
        {error && <p role="alert" className="wrap-anywhere text-danger">{error}{changed && " Your draft is still here."}</p>}
        {!buffer && error && <Button className="justify-self-start" size="xs" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
        {capped && <Button className="justify-self-start" size="xs" onClick={() => setShowAll(true)}>Show all {rows.length} preview lines</Button>}
      </div>
      {preview && (
        <div data-source-preview className="tab-2 min-h-0 flex-1 overflow-auto font-mono text-xs/relaxed outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring" tabIndex={0} aria-label="Local commit preview">
          <Unified rows={capped ? rows.slice(0, DIFF_CAP) : rows} wrap />
        </div>
      )}
      {/* Keep the commit action away from Preview, even on a double click. */}
      {preview && (
        <div className="flex items-center gap-3 border-t border-border px-3 py-2">
          <p className="text-xs text-fg-muted">Commit this file only. Nothing will be pushed.</p>
          <Button className="ml-auto" variant="accent" disabled={busy || outdated || capped} onClick={() => void commit()} data-commit-source>
            <GitCommitHorizontal aria-hidden />{busy ? "Committing…" : "Commit locally"}
          </Button>
        </div>
      )}
      {buffer && (
        <textarea
          hidden={preview} ref={input} aria-label="Working copy" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
          className="tab-2 min-h-shot min-w-0 flex-1 resize-none bg-card p-3 font-mono text-sm/relaxed outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
          wrap={wrap ? "soft" : "off"} value={buffer.value} readOnly={busy || confirmDiscard}
          onChange={(e) => {
            const next = { ...buffer, value: e.currentTarget.value };
            if (next.value === next.original) drafts.delete(path);
            else drafts.set(path, next);
            setBuffer(next);
          }}
        />
      )}
    </div>
  );
}
