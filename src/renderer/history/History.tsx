import { useEffect, useRef, useState } from "react";
import { ArrowRight, FileClock, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Segmented } from "@/components/ui/segmented";
import { Hint } from "@/components/ui/tooltip";
import type { ChangeHistory, HistoryCommit, HistoryQuery } from "../../core/history/types";
import type { ChainN, ReviewId } from "../../core/types";
import type { Api } from "../api";
import { FullFile } from "../FullFile";
import type { Layout } from "../inspection/model";

type Props = {
  api: Pick<Api, "history" | "revert">;
  review: ReviewId;
  path: string;
  commit?: string;
  layout?: Layout;
  onSaved?: (sha: string) => void;
  onChain?: (n: ChainN) => void;
};

export function HistoryButton({ label, ...props }: Props & { label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Hint side="bottom" label="Compare with an approval or inspect a single commit">
        <Button aria-label={label ?? "File history"} size={label ? "xs" : "icon-xs"} variant="ghost" onClick={() => setOpen(true)} data-file-history>
          <FileClock aria-hidden />{label}
        </Button>
      </Hint>
      {open && <HistoryDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

const origins: Record<HistoryCommit["origin"], string> = { fix: "Requested change", editor: "Local edit", revert: "Revert", other: "Commit" };
const short = (sha: string) => sha.slice(0, 8);

export function HistoryDialog({ api, review, path, commit, onClose, onSaved, onChain, layout: initial = "unified" }: Props & { onClose: () => void }) {
  const [layout, setLayout] = useState(initial);
  const [query, choose] = useState<HistoryQuery>({ path, commit });
  const [result, setResult] = useState<ChangeHistory>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const positions = useRef(new Map<string, [number, number]>());
  const full = layout === "file";
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void api.history(review, { ...query, full }).then((response) => {
      if (!active) return;
      setLoading(false);
      if (response.ok) setResult(response.data);
      else setError(response.error.message);
    }).catch(() => {
      if (!active) return;
      setLoading(false);
      setError("Couldn’t read the history. Check the project and try again.");
    });
    return () => { active = false; };
  }, [api, review, query, full]);
  const selected = result?.commits.find((c) => c.sha === result.selected);
  const preview = result?.reverse;
  const proposed = result?.revert;
  const preserved = proposed && "later" in proposed ? proposed.later : undefined;
  const reason = proposed && "reason" in proposed ? proposed.reason : null;
  const diff = result?.diff;
  const key = JSON.stringify([path, result?.from, result?.to, diff?.path, layout]);
  const select = (next: Omit<HistoryQuery, "path">) => {
    if (writing.current) return;
    setLoading(true);
    choose({ path, ...next });
  };
  const apply = async () => {
    if (writing.current || loading || !selected || !preview || !proposed || !("token" in proposed)) return;
    writing.current = true;
    setSaving(true);
    try {
      const response = await api.revert(review, { path, commit: selected.sha, token: proposed.token });
      if (!response.ok) return setError(response.error.message);
      onSaved?.(response.data.sha);
      onClose();
    } catch {
      setError("Couldn’t confirm the revert. Check the latest commit before trying again.");
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  const choices: Record<string, string> = {};
  if (result) {
    for (const point of result.points) {
      const what = point.kind === "item" ? "Item" : point.kind === "block" ? "Block" : "File";
      choices[point.sha] = what + " approved · " + short(point.sha) + " · " + new Date(point.at).toLocaleString();
    }
    choices[result.base] = "Comparison base · " + short(result.base);
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !writing.current) onClose(); }}>
      <DialogContent size="page" data-history data-no-dive>
        <DialogHeader heading={preview ? "Preview revert" : "File history"} />
        <DialogDescription className="shrink-0 wrap-anywhere border-b border-border px-4 py-2 font-mono text-sm">{path}</DialogDescription>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Changes to this file" className="flex min-h-0 w-1/4 shrink-0 flex-col gap-1 overflow-auto border-r border-border bg-app p-2 text-sm">
            <Button size="choice" variant="ghost" aria-pressed={!query.commit} onClick={() => select({})} disabled={saving} data-history-total>
              {result?.points.length ? "Since approval" : "Whole comparison"}
            </Button>
            {!!result?.commits.length && <p className="px-2 pt-3 pb-1 text-xs font-medium text-fg-muted">Individual commits</p>}
            {result?.commits.map((c) => (
              <button key={c.sha} type="button" data-history-commit={c.sha} disabled={saving}
                aria-current={query.commit === c.sha ? "true" : undefined} onClick={() => select({ commit: c.sha })}
                className="grid gap-1 rounded-md px-2 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring aria-current:bg-selected">
                <span className="font-medium wrap-anywhere">{c.subject || short(c.sha)}</span>
                <span className="text-xs text-fg-muted">{origins[c.origin]} · <span className="font-mono">{short(c.sha)}</span></span>
              </button>
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col" aria-busy={loading || saving}>
            {error ? (
              <div className="grid justify-items-start gap-3 p-4 text-sm"><p role="alert" className="text-danger">{error}</p>
                <Button variant="outline" onClick={() => select({})}>Reload comparison</Button>
              </div>
            ) : loading || !result ? <p className="p-4 text-sm text-fg-muted" role="status">Reading changes…</p> : (
              <>
                <div className="grid shrink-0 gap-2 border-b border-border px-3 py-2 text-sm">
                  {selected ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 wrap-anywhere">{selected.author}</span>
                      {selected.chains.map((n) => onChain ?
                        <Button variant="ghost" size="xs" key={n} onClick={() => { onClose(); onChain(n); }}>Comment {n}</Button> :
                        <span className="text-fg-muted" key={n}>Comment {n}</span>)}
                      {!preview && !reason && <Button size="xs" variant="outline" className="ml-auto" onClick={() => select({ commit: selected.sha, reverse: true })} data-history-preview>
                        <Undo2 aria-hidden />Preview revert
                      </Button>}
                    </div>
                  ) : (
                    <Select value={result.from} items={choices} onValueChange={(v) => { if (v) select({ since: v }); }}>
                      <SelectTrigger aria-label="Compare from"><SelectValue /></SelectTrigger>
                      <SelectContent>{Object.entries(choices).map(([sha, label]) => <SelectItem value={sha} key={sha}>{label}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                  {result.files.length > 1 && (
                    <Select value={diff?.path ?? null} items={result.files.map((file) => ({ value: file.path, label: file.path }))}
                      onValueChange={(v) => { if (v) select({ commit: result.selected, reverse: preview, file: v }); }}>
                      <SelectTrigger aria-label="Files changed by this commit"><SelectValue /></SelectTrigger>
                      <SelectContent>{result.files.map((f) => <SelectItem key={f.path} value={f.path}>{f.path}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-xs text-fg-muted">
                      {preview && selected && !reason
                        ? <>Undo {short(selected.sha)} on {short(result.head)}</>
                        : <>{short(result.from)} <ArrowRight className="size-3" aria-label="compared to" /> {short(result.to)}</>}
                    </span>
                    <Segmented value={layout} aria-label="History layout" fit="content" options={[
                      { value: "file", label: "Full file" }, { value: "unified", label: "Diff" }, { value: "split", label: "Side by side" },
                    ]} onValueChange={setLayout} />
                  </div>
                  {preview && !!preserved?.length && <details className="max-h-thumb overflow-y-auto text-xs" data-revert-keeps>
                    <summary className="cursor-pointer font-medium">Keeps {preserved.length} later {preserved.length === 1 ? "commit" : "commits"}</summary>
                    <ul className="mt-1 grid gap-1">
                      {preserved.map(c => <li key={c.sha} className="wrap-anywhere"><span className="mr-1 font-mono text-fg-muted">{short(c.sha)}</span>{c.subject}</li>)}
                    </ul>
                    <p className="mt-1 text-fg-muted">The files and their imports are separate. Check for behaviour they might still share.</p>
                  </details>}
                  {reason && <p className="text-xs text-fg-muted" role="status" data-revert-reason>{reason}</p>}
                </div>
                {diff ? (
                  <div key={key} className="min-h-0 flex-1 overflow-auto bg-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    data-viewer-body data-history-body aria-label="Historical comparison" tabIndex={0}>
                    <FullFile {...diff} item={null} layout={layout} positions={positions} positionKey={key} wrap change={result.files.find((f) => f.path === diff.path)} />
                  </div>
                ) : <p className="p-4 text-sm text-fg-muted">No differences between these versions.</p>}
                {preview && selected && (
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-3 text-sm">
                    {!reason && <p className="mr-auto text-fg-muted">A new local commit will undo {result.files.length === 1 ? "this file" : "all " + result.files.length + " files"} in this fix.</p>}
                    <Button variant="outline" disabled={saving} onClick={() => select({ commit: selected.sha })}>Back to commit</Button>
                    {!reason && <Button variant="destructive" disabled={saving} onClick={() => void apply()} data-history-revert>
                      <RotateCcw aria-hidden />{saving ? "Reverting…" : "Commit revert"}
                    </Button>}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
