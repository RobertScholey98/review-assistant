import { ArrowLeft, Copy, GitCommitHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ReviewId } from "../../core/types";
import { DIFF_CAP } from "../diff";
import { Unified } from "../DiffView";
import { SourceTokens } from "../SourceTokens";
import { draftsOf, readSource, sameBase, type SourceApi, type SourceDraft } from "./draft";
import { RecoverDraft } from "./RecoverDraft";
import { previewRows } from "./preview";
import { useWriting, writeOnce } from "./writes";

export type { SourceApi, SourceDraft } from "./draft";
export { draftsOf };

type Mode = "edit" | "preview" | "compare" | "committed" | "recover";
const version = (tip?: string) => tip ? " · " + tip.slice(0, 8) : "";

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
  const [latest, setLatest] = useState<SourceDraft>();
  const [error, setError] = useState<string>();
  const [copyStatus, setCopyStatus] = useState("");
  const [mode, setMode] = useState<Mode>("edit");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [request, setRequest] = useState({ compare: false });
  const [loading, setLoading] = useState(true);
  const busy = useWriting(id);
  const changed = buffer && buffer.value !== buffer.original;
  const current = buffer && latest && sameBase(buffer, latest) && (buffer.fingerprint === fingerprint || !!buffer.prior);
  const blocked = !current || !!error || loading;
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const preview = mode === "preview" || mode === "compare";
  const base = mode === "compare" ? latest : buffer;
  const rows = useMemo(() => buffer && base && preview ? previewRows(base.original, buffer.value) : [], [buffer, base, preview]);
  const capped = rows.length > DIFF_CAP && !showAll;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    void readSource(api, id, path, fingerprint, request.compare).then((source) => {
      if (!active) return;
      const draft = drafts.get(path);
      setLatest(source);
      setBuffer(draft ?? source);
      if (request.compare && draft && !sameBase(draft, source)) {
        setMode("compare");
        setShowAll(false);
      }
    }).catch((e) => {
      if (!active) return;
      setLatest(undefined);
      setMode((mode) => mode === "compare" || mode === "committed" ? "edit" : mode);
      setError(e instanceof Error ? e.message : "Couldn’t load the working copy.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, id, path, fingerprint, request, drafts]);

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
    const field = mode === "edit" ? input.current : root.current?.querySelector<HTMLElement>("[data-source-preview], [data-committed-source]");
    if (field && !confirmDiscard) field.focus({ preventScroll: true });
  }, [mode, !!buffer, confirmDiscard]);

  const commit = async () => {
    if (mode !== "preview" || busy || !changed || blocked || capped || !buffer || drafts.get(path) !== buffer) return;
    await writeOnce(id, async () => {
      let result;
      try {
        result = await api.saveSource(id, path, buffer.revision, buffer.value.replaceAll("\n", buffer.ending));
      } catch {
        setError("Couldn’t confirm the commit. Check the latest source before trying again.");
        return;
      }
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (drafts.get(path) === buffer) drafts.delete(path);
      root.current?.closest<HTMLElement>("[data-viewer-body]")?.focus({ preventScroll: true });
      onSaved(result.data.sha);
    });
  };

  const newDraft = (next: SourceDraft, display: Mode) => {
    drafts.set(path, next);
    setBuffer(next);
    setCopyStatus("");
    setShowAll(false);
    setMode(display);
  };

  const copy = async () => {
    if (!buffer) return;
    try {
      await navigator.clipboard.writeText(buffer.value.replaceAll("\n", buffer.ending));
      setCopyStatus("Draft copied");
    } catch {
      setMode("edit");
      setCopyStatus("Select the draft and copy it with your keyboard.");
    }
  };
  const back = () => {
    if (confirmDiscard) setConfirmDiscard(false);
    else if (mode === "recover") setMode("compare");
    else if (mode !== "edit") setMode("edit");
    else onClose();
  };

  return (
    <div
      ref={root} data-working-copy data-no-dive className="flex h-full min-w-0 flex-col bg-card"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          event.preventDefault();
          if (!busy) back();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
        <Button size="xs" variant="ghost" disabled={busy} onClick={back}>
          <ArrowLeft aria-hidden />{confirmDiscard ? "Keep draft" : mode === "edit" ? "Back to review" : mode === "recover" ? "Back to comparison" : "Back to edit"}
        </Button>
        <div className="ml-auto flex flex-wrap gap-1">
          {confirmDiscard ? (
            <Button size="xs" variant="destructive" disabled={busy} onClick={() => { drafts.delete(path); onClose(); }}>Discard draft</Button>
          ) : (
            <>
              {changed && <Button size="xs" variant="ghost" onClick={() => void copy()} data-copy-draft><Copy aria-hidden />Copy draft</Button>}
              {changed && mode === "edit" && <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmDiscard(true)}>Discard…</Button>}
              {buffer?.prior && mode !== "recover" && <Button size="xs" variant="ghost" disabled={busy || loading}
                onClick={() => buffer.prior && newDraft(buffer.prior, "compare")} data-undo-recovery>Restore original draft</Button>}
              {latest && mode === "compare" && !current && !loading && !error && <Button size="xs" onClick={() => setMode("recover")} data-start-recovery>Resolve edits</Button>}
              {latest && mode === "compare" && <Button size="xs" onClick={() => setMode("committed")}>Show committed file</Button>}
              {buffer && mode === "edit" && <Button size="xs" disabled={!changed || busy} onClick={() => { setShowAll(false); setMode("preview"); }} data-preview-source>Preview changes</Button>}
            </>
          )}
        </div>
      </div>
      <div className="grid gap-1 border-b border-border bg-muted px-3 py-2 text-xs text-fg-muted">
        {confirmDiscard ? <p>Discard all unsaved edits to this file?</p> : buffer && (
          <p role="status">
            {mode === "recover" ? <>Resolve edits against {latest?.tip?.slice(0, 8) ?? "the current commit"}</>
              : mode === "compare" ? <>Latest commit{version(latest?.tip)} → Your draft</>
              : mode === "committed" ? <>Committed source{version(latest?.tip)} · Read only</>
              : mode === "preview" ? <>Original commit{version(buffer.tip)} → Your draft</>
              : changed ? <>Unsaved draft · Based on committed source{version(buffer.tip)}</>
              : <>Editing committed source{version(buffer.tip)} · No unsaved changes</>}
            {copyStatus && <> · {copyStatus}</>}
          </p>
        )}
        {loading ? <p role="status">Checking the working copy…</p> : error ? (
          <p role="alert" className="wrap-anywhere text-danger">{error}{changed && " Your draft is still here."}</p>
        ) : buffer && !current && mode !== "recover" && (
          <p role="alert" className="text-warning">The checkout changed. Your draft is safe. {mode === "compare" ? "Resolve the edits to prepare a new draft." : "Compare the two versions before saving."}</p>
        )}
        {!buffer && error && <Button className="justify-self-start" size="xs" onClick={() => setRequest({ compare: false })}>Try again</Button>}
        {changed && !confirmDiscard && mode !== "compare" && mode !== "recover" && (blocked || mode === "committed") && (
          <Button className="justify-self-start" size="xs" disabled={loading || busy} onClick={() => setRequest({ compare: true })} data-compare-source>
            Compare with latest commit
          </Button>
        )}
        {mode === "compare" && latest && buffer && latest.ending !== buffer.ending && (
          <p>Line endings changed from {buffer.ending === "\n" ? "LF" : "CRLF"} to {latest.ending === "\n" ? "LF" : "CRLF"}.</p>
        )}
        {capped && <Button className="justify-self-start" size="xs" onClick={() => setShowAll(true)}>Show all {rows.length} preview lines</Button>}
      </div>
      {mode === "recover" && latest && buffer && !loading && (
        <RecoverDraft key={latest.revision} path={path} draft={buffer} latest={latest} onPreview={(value) => {
          const { prior, ...original } = buffer;
          newDraft({ ...latest, value, prior: original }, "preview");
        }} />
      )}
      {preview && (
        <div key={mode} data-source-preview data-source-comparison={mode === "compare" ? "" : undefined}
          className="tab-2 min-h-shot flex-1 overflow-auto font-mono text-xs/relaxed outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
          tabIndex={0} aria-label={mode === "compare" ? "Latest commit compared with draft" : "Local commit preview"}>
          {rows.length ? <Unified path={path} rows={capped ? rows.slice(0, DIFF_CAP) : rows} wrap />
            : latest && !loading && <p className="p-3 font-sans text-fg-muted">The draft matches the committed text.</p>}
        </div>
      )}
      {mode === "committed" && latest && (
        <pre data-committed-source tabIndex={0} aria-label="Committed source"
          className="tab-2 min-h-shot flex-1 overflow-auto p-3 font-mono text-sm/relaxed whitespace-pre-wrap wrap-anywhere outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring">
          <SourceTokens path={path} text={latest.original.replaceAll("\n", latest.ending)} />
        </pre>
      )}
      {/* Keep the commit action away from Preview, even on a double click. */}
      {mode === "preview" && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
          <p className="min-w-0 flex-1 basis-menu text-xs text-fg-muted">Commit this file only. Nothing will be pushed.</p>
          <Button className="ml-auto" variant="accent" disabled={busy || blocked || capped} onClick={() => void commit()} data-commit-source>
            <GitCommitHorizontal aria-hidden />{busy ? "Committing…" : "Commit locally"}
          </Button>
        </div>
      )}
      {buffer && (
        <textarea
          hidden={mode !== "edit"} ref={input} aria-label="Working copy" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
          className="tab-2 min-h-shot min-w-0 flex-1 resize-none bg-card p-3 font-mono text-sm/relaxed outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
          wrap={wrap ? "soft" : "off"} value={buffer.value} readOnly={busy || confirmDiscard}
          onChange={(e) => {
            setCopyStatus("");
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
