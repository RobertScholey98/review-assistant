import { ArrowLeft, Copy, GitCommitHorizontal } from "lucide-react";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Hint } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { ReviewId } from "../../core/types";
import { notMade } from "../closing";
import { madeNotice, type Notice } from "../notice";
import { DIFF_CAP } from "../diff";
import { Unified } from "../DiffView";
import { SourceTokens } from "../SourceTokens";
import { CommitDetails } from "./CommitDetails";
import { CodeInput, largeInput } from "./CodeInput";
import { SUBJECT_LIMIT, cleanSubject, defaultSubject, draftsOf, readSource, reconciledDraft, sameBase, type SourceApi, type SourceDraft } from "./draft";
import { RecoverDraft } from "./RecoverDraft";
import { previewRows } from "./preview";
import { useWriting, writeOnce } from "./writes";
import { copyText } from "../panes/windows";

export type { SourceApi, SourceDraft } from "./draft";
export { draftsOf };

const Preview = memo(Unified);

type Mode = "edit" | "preview" | "compare" | "committed" | "recover";

export function WorkingCopy({ id, path, api, fingerprint, line, wrap, wrapControl, onClose, onSaved, onConflict, showNotice }: {
  id: ReviewId;
  path: string;
  api: SourceApi;
  fingerprint: string;
  line: number;
  wrap: boolean;
  wrapControl?: ReactNode;
  onClose: () => void;
  /** The commit, or null for one the server made and could not answer with. `showNotice` has said so by then. */
  onSaved: (sha: string | null) => void;
  onConflict?: () => void;
  showNotice?: (notice: Notice) => void;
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
  const rows = useMemo(() => buffer && base && preview ? previewRows(base.original, buffer.value) : [], [buffer?.value, base?.original, preview]);
  const large = useMemo(() => !!buffer && largeInput(buffer.value), [buffer?.value]);
  const subject = buffer?.subject?.trim() || defaultSubject(path);
  const previousSubject = buffer?.prior?.subject;
  const subjectField = useRef<HTMLInputElement>(null);
  const capped = rows.length > DIFF_CAP && !showAll;
  const shown = useMemo(() => capped ? rows.slice(0, DIFF_CAP) : rows, [rows, capped]);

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
    const field = mode === "edit" ? input.current : root.current?.querySelector<HTMLElement>("[data-source-preview], [data-committed-source]");
    if (field && !confirmDiscard) field.focus({ preventScroll: true });
  }, [mode, !!buffer, confirmDiscard]);

  const commit = async () => {
    if (mode !== "preview" || busy || !changed || blocked || capped || !buffer || drafts.get(path) !== buffer) return;
    await writeOnce(id, async () => {
      let result;
      try {
        result = await api.saveSource(id, path, buffer.revision, buffer.value.replaceAll("\n", buffer.ending), subject);
      } catch {
        setError("Couldn’t confirm the commit. Check the latest source before trying again.");
        return;
      }
      const refused = notMade(result);
      if (refused) {
        setError(refused.message);
        if (refused.code === "invalid_action") onConflict?.();
        return;
      }
      if (drafts.get(path) === buffer) drafts.delete(path);
      root.current?.closest<HTMLElement>("[data-viewer-body]")?.focus({ preventScroll: true });
      if (!result.ok) showNotice?.(madeNotice(result.error, id));
      onSaved(result.ok ? result.data.sha : null);
    });
  };

  const newDraft = (next: SourceDraft, display: Mode) => {
    drafts.set(path, next);
    setBuffer(next);
    setCopyStatus("");
    setShowAll(false);
    setMode(display);
  };

  const editSubject = (value: string) => {
    if (!buffer || busy) return;
    const next = { ...buffer, subject: cleanSubject(value) };
    drafts.set(path, next);
    setBuffer(next);
  };

  const copy = async () => {
    if (!buffer) return;
    try {
      await copyText(buffer.value.replaceAll("\n", buffer.ending));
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

  // The same refusal and recovery action follow the draft into the commit footer.
  const statusId = useId();
  const inFooter = mode === "preview" && buffer && (blocked || capped);
  const status = (
    <div id={statusId} className="contents">
      {loading ? <p role="status">Checking the working copy…</p> : error ? (
        <p role="alert" className="basis-full px-1 wrap-anywhere text-danger">{error}{changed && " Your draft is still here."}</p>
      ) : buffer && !current && mode !== "recover" && (
        <p role="alert" className="px-1 text-warning">The checkout changed. {mode === "compare" ? "Resolve edits to prepare a new draft." : "Compare before saving."}</p>
      )}
      {!buffer && error && <Button className="justify-self-start" size="xs" onClick={() => setRequest({ compare: false })}>Try again</Button>}
      {changed && !confirmDiscard && mode !== "compare" && mode !== "recover" && (blocked || mode === "committed") && (
        <Button className="justify-self-start" size="xs" disabled={loading || busy} onClick={() => setRequest({ compare: true })} data-compare-source>
          Compare with latest commit
        </Button>
      )}
      {capped && <Button className="justify-self-start" size="xs" onClick={() => setShowAll(true)}>Show all {rows.length} preview lines</Button>}
    </div>
  );

  return (
    <div
      ref={root} data-working-copy data-no-dive className="flex h-full min-w-0 flex-col bg-card"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !root.current?.querySelector("[aria-expanded=true]")) {
          event.stopPropagation();
          event.preventDefault();
          if (!busy) back();
        }
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1.5" data-edit-actions>
        <Button size="xs" variant="ghost" disabled={busy} onClick={back}>
          <ArrowLeft aria-hidden />{confirmDiscard ? "Keep draft" : mode === "edit" ? <span>Back<span data-back-label> to review</span></span> : mode === "recover" ? "Back to comparison" : "Back to edit"}
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {confirmDiscard ? (
            <Button size="xs" variant="destructive" disabled={busy} onClick={() => { drafts.delete(path); onClose(); }}>Discard draft</Button>
          ) : (
            <>
              {mode === "edit" && !large && wrapControl}
              {changed && <Hint label="Copy draft" side="bottom">
                <Button size="xs" aria-label="Copy draft" variant="ghost" onClick={() => void copy()} data-copy-draft><Copy aria-hidden /><span>Copy draft</span></Button>
              </Hint>}
              {(changed || buffer?.prior) && mode === "edit" && <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmDiscard(true)}>Discard…</Button>}
              {buffer?.prior && mode !== "recover" && <Button size="xs" variant="ghost" disabled={busy || loading}
                onClick={() => buffer.prior && newDraft(buffer.prior, "compare")} data-undo-recovery>Restore original draft</Button>}
              {latest && mode === "compare" && !current && !loading && !error && <Button size="xs" onClick={() => setMode("recover")} data-start-recovery>Resolve edits</Button>}
              {latest && mode === "compare" && <Button size="xs" onClick={() => setMode("committed")}>Show committed file</Button>}
              {buffer && mode === "edit" && <Button size="xs" disabled={!changed || busy} onClick={() => { setShowAll(false); setMode("preview"); }} aria-label="Preview changes" data-preview-source><span>Preview<span data-preview-label> changes</span></span></Button>}
            </>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-canvas px-2 py-1 text-xs text-fg-muted">
        {confirmDiscard ? <p>Discard all unsaved edits to this file?</p> : buffer && (
          <div className="flex flex-wrap items-center gap-1" role="status">
            <CommitDetails
              label={mode === "recover" ? "Resolve edits against latest commit"
                : mode === "compare" ? "Latest commit → Your draft"
                : mode === "committed" ? "Committed source · Read only"
                : mode === "preview" ? "Draft base → Your draft"
                : changed ? "Unsaved draft" : "Editing committed source"}
              entries={[["Draft base", buffer.tip], ["Latest commit", latest?.tip !== buffer.tip ? latest?.tip : undefined]]}
            />
            {large && mode === "edit" && <> · Large file, unwrapped plain text</>}
            {copyStatus && <> · {copyStatus}</>}
          </div>
        )}
        {!inFooter && status}
        {mode === "compare" && latest && buffer && latest.ending !== buffer.ending && (
          <p>Line endings changed from {buffer.ending === "\n" ? "LF" : "CRLF"} to {latest.ending === "\n" ? "LF" : "CRLF"}.</p>
        )}
      </div>
      {mode === "recover" && latest && buffer && !loading && (
        <RecoverDraft key={latest.revision} path={path} draft={buffer} latest={latest} onPreview={(value) => {
          newDraft(reconciledDraft(buffer, latest, value), "preview");
        }} />
      )}
      {preview && (
        <div key={mode} data-source-preview data-source-comparison={mode === "compare" ? "" : undefined}
          className="tab-2 min-h-shot flex-1 overflow-auto font-mono text-sm/relaxed outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
          tabIndex={0} aria-label={mode === "compare" ? "Latest commit compared with draft" : "Local commit preview"}>
          {rows.length ? <Preview path={path} rows={shown} wrap />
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
      {mode === "preview" && buffer && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2" data-commit-footer>
          <label className="grid min-w-0 basis-full gap-1 text-xs">
            Commit subject (optional)
            <Input ref={subjectField} data-commit-subject maxLength={SUBJECT_LIMIT} placeholder={defaultSubject(path)}
              value={buffer.subject ?? defaultSubject(path)} disabled={busy}
              onChange={event => editSubject(event.currentTarget.value)} />
          </label>
          {previousSubject?.trim() && previousSubject !== defaultSubject(path) && (
            <div className="flex min-w-0 basis-full flex-wrap items-center gap-1 text-xs text-fg-muted" data-prior-subject>
              <p className="min-w-0 flex-1 basis-picker wrap-anywhere">
                Previous subject · <bdi className="select-all">{previousSubject}</bdi>
              </p>
              {buffer.subject !== previousSubject && <Button size="xs" variant="outline" disabled={busy} data-restore-subject
                onClick={() => {
                  editSubject(previousSubject);
                  subjectField.current?.focus();
                  subjectField.current?.select();
                }}>Use previous subject</Button>}
            </div>
          )}
          <div className="flex min-w-0 flex-1 basis-menu flex-wrap items-center gap-1 text-xs text-fg-muted">
            {inFooter ? status : <p>Only this file. Nothing will be pushed.</p>}
          </div>
          <Button className="ml-auto" variant="accent" aria-describedby={inFooter ? statusId : undefined} disabled={busy || blocked || capped} onClick={() => void commit()} data-commit-source>
            <GitCommitHorizontal aria-hidden />{busy ? "Committing…" : "Commit locally"}
          </Button>
        </div>
      )}
      {buffer && (
        <CodeInput
          input={input} large={large} hidden={mode !== "edit"} path={path} line={line} value={buffer.value} wrap={wrap} readOnly={busy || confirmDiscard}
          onChange={(value) => {
            setCopyStatus("");
            const next = { ...buffer, value };
            // Typing back to the current commit must not erase Undo on reload.
            if (next.value === next.original && !next.prior) drafts.delete(path);
            else drafts.set(path, next);
            setBuffer(next);
          }}
        />
      )}
    </div>
  );
}
