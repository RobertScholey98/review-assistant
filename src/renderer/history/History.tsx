import { useEffect, useRef, useState } from "react";
import { FileClock, GitCompareArrows, MessageSquareReply, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { Hint } from "@/components/ui/tooltip";
import type { ChangeHistory, HistoryCommit, HistoryQuery, ItemChanges } from "../../core/history/types";
import type { ChainN, ReviewId } from "../../core/types";
import type { Api } from "../api";
import { FullFile } from "../FullFile";
import { Lines } from "../page";
import { FileName } from "../inspection/FileName";
import type { Layout } from "../inspection/model";
import { approval, comparison, revisions, short, switchDirection } from "./comparison";
import { ChangedFiles, CompareFrom, Revisions, RevisitFiles, Subsequent } from "./Revisions";

type Props = {
  api: Pick<Api, "history" | "revert">;
  review: ReviewId;
  path: string;
  commit?: string;
  scope?: ItemChanges;
  /** Return to the item's explicit decision dialog, never approve in a historical view. */
  onReview?: () => void;
  layout?: Layout;
  onSaved?: (sha: string) => void;
  onChain?: (n: ChainN) => void;
  onFollowUp?: (n: ChainN, sha: string) => void;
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

const origins: Record<HistoryCommit["origin"], string> = { fix: "Fix", editor: "Local edit", revert: "Revert", other: "Commit" };

function HistoryNav({ result, query, saving, select, since }: {
  result?: ChangeHistory; query: HistoryQuery; since?: string; saving: boolean; select: (query: HistoryQuery) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => { current.current?.scrollIntoView({ block: "nearest" }); }, [query.commit, result]);
  const approvals = new Map(result?.points.map(p => [p.sha, p]));
  const subjects = new Set<string>();
  const repeated = new Set<string>();
  for (const { subject } of result?.commits ?? []) {
    if (subjects.has(subject)) repeated.add(subject);
    subjects.add(subject);
  }
  return <nav aria-label="Changes to this file" className="flex min-h-0 w-1/4 shrink-0 flex-col gap-1 overflow-auto border-r border-border bg-app p-2 text-sm">
    <Button size="choice" variant="ghost" aria-pressed={!query.commit} aria-current={!query.commit ? "true" : undefined} onClick={() => select({ path: query.path, since })} disabled={saving} data-history-total>
      <GitCompareArrows aria-hidden />Total change
    </Button>
    {!!result?.commits.length && <p className="px-2 pt-3 pb-1 text-xs font-medium text-fg-muted">Individual commits</p>}
    {result?.commits.map(c => {
      const point = approvals.get(c.sha);
      return <button ref={query.commit === c.sha ? current : undefined} key={c.sha} type="button" data-history-commit={c.sha} disabled={saving}
        aria-current={query.commit === c.sha ? "true" : undefined} onClick={() => select({ path: query.path, commit: c.sha })}
        className="grid shrink-0 gap-1 rounded-md px-2 py-2 text-left wrap-anywhere hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring aria-current:bg-selected aria-current:text-fg">
        <bdi className="font-medium">{c.subject || short(c.sha)}</bdi>
        <span className="text-xs text-fg-muted">{origins[c.origin]}
          {c.subject && repeated.has(c.subject) && <span className="font-mono"> · {short(c.sha)}</span>}
          {!!c.chains.length && " " + c.chains.map(n => "#" + n).join(", ")}
          {c.sha === result.head && <span className="font-medium text-fg"> · Current</span>}
        </span>
        {point && <span className="text-xs text-accent">{approval(point)}{point.item && <> · <bdi className="font-mono">{point.item}</bdi></>}</span>}
      </button>;
    })}
  </nav>;
}

export function HistoryDialog(props: Props & { onClose: () => void }) {
  return <HistoryView key={JSON.stringify([props.review, props.scope ? props.scope.since : props.path, props.commit])} {...props} />;
}

function HistoryView({ api, review, path: first, commit, onClose, onSaved, onChain, onFollowUp, scope: current, onReview, layout: initial = "unified" }: Props & { onClose: () => void }) {
  const [scope] = useState(current);
  const [layout, setLayout] = useState(initial);
  const [since, setSince] = useState(scope?.since);
  const [query, choose] = useState<HistoryQuery>({ path: first, commit, since, full: initial === "file" });
  const path = query.path;
  const [loaded, setLoaded] = useState<{ query: HistoryQuery; data: ChangeHistory }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const positions = useRef(new Map<string, [number, number]>());
  // Keep the file log available during navigation, but invalidate the displayed patch and token together.
  const result = loaded?.query === query && !error ? loaded.data : undefined;
  const view = result && comparison(result, query);
  const endpoints = result && revisions(result);
  const selected = view?.commit;
  const diff = result?.diff;
  const moved = !!scope && (scope.head !== current?.head || (result && result.head !== scope.head));
  const original = !!scope && !query.commit && query.since === scope.since;
  const key = JSON.stringify([path, result?.from, result?.to, diff?.path, layout]);
  useEffect(() => {
    let active = true;
    setError("");
    void api.history(review, query).then((response) => {
      if (!active) return;
      if (response.ok) setLoaded({ query, data: response.data });
      else setError(response.error.message);
    }).catch(() => {
      if (active) setError("Couldn’t read the history. Check the project and try again.");
    });
    return () => { active = false; };
  }, [api, review, query]);
  const panel = useRef<HTMLDivElement>(null);
  const select = (next: HistoryQuery) => {
    if (writing.current) return;
    // Preserve a keyboard user's place when the preview or file picker that had focus disappears.
    if (panel.current?.contains(document.activeElement)) panel.current.focus();
    if (!next.commit) setSince(next.since);
    choose({ ...next, full: layout === "file" });
  };
  const apply = async () => {
    if (writing.current || !view?.confirmation) return;
    writing.current = true;
    setSaving(true);
    try {
      const response = await api.revert(review, view.confirmation);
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
  const followUp = (chain: ChainN) => {
    if (writing.current || !selected) return;
    onClose();
    if (onFollowUp) onFollowUp(chain, selected.sha);
    else onChain?.(chain);
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !writing.current) onClose(); }}>
      <DialogContent size="page" data-history data-history-mode={view?.mode} data-no-dive>
        <DialogHeader heading={<span data-history-title className={view?.mode === "blocked" ? "text-warning" : undefined}>
          {view?.mode === "blocked" ? "Revert blocked" : query.reverse ? "Preview revert" : "File history"}
        </span>}>
          <DialogDescription className="min-w-0 flex-1 px-2">
            <FileName path={path} />
          </DialogDescription>
          <Segmented value={layout} aria-label="History layout" fit="content" options={[
            { value: "file", label: "Full file", hint: "Full file with inline changes, including deleted lines" }, { value: "unified", label: "Diff" }, { value: "split", label: "Side by side" },
          ]} onValueChange={v => {
            if (writing.current) return;
            setLayout(v);
            if ((v === "file") !== query.full) choose({ ...query, full: v === "file" });
          }} />
        </DialogHeader>
        {moved && <p className="border-b border-border px-4 py-2 text-sm text-warning" role="alert" data-history-moved>
          The branch moved during this comparison. Close and reopen it to check which files changed.
        </p>}
        <div className="flex min-h-0 flex-auto">
          <HistoryNav result={loaded?.data.path === path ? loaded.data : undefined} since={since} query={query} saving={saving} select={select} />
          <div ref={panel} tabIndex={-1} role="region" aria-label="Comparison" className="flex min-w-0 flex-1 flex-col focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            aria-busy={(!error && !result) || saving}>
            {error ? (
              <div className="grid justify-items-start gap-3 overflow-auto p-4 text-sm"><p role="alert" className="wrap-anywhere text-danger">{error}</p>
                <Button variant="outline" onClick={() => select({ path, since })}>Reload comparison</Button>
              </div>
            ) : !result || !view || !endpoints ? <p className="p-4 text-sm text-fg-muted" role="status">Reading changes…</p> : (
              <>
                <p role="status" className="sr-only">
                  {view.mode === "blocked" ? "Revert blocked" : result.reverse ? "Preview revert" : selected ? "Single commit" : "Total change"} · {short(result.from)} to {short(result.to)} · {diff?.path}
                </p>
                <div className="grid shrink-0 grid-cols-1 gap-2 overflow-auto px-3 py-2 text-sm wrap-anywhere" data-history-summary tabIndex={0}>
                  {selected ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="min-w-0 flex-1 basis-picker">
                          <h3 className="font-semibold"><bdi>{selected.subject || short(selected.sha)}</bdi></h3>
                          <p className="text-xs text-fg-muted">
                            {view.mode === "blocked" ? "Original change in reverse" : result.reverse ? "Proposed revert" : "Single commit"}
                            {" · "}<bdi>{selected.author}</bdi>
                          </p>
                        </div>
                        {!result.reverse && !view.reason && <Button size="xs" variant="outline" className="ml-auto"
                          onClick={() => select(switchDirection(result))} data-history-preview>
                          <Undo2 aria-hidden />Preview revert
                        </Button>}
                      </div>
                      {view.reason && <p className="text-warning" role="status" data-revert-reason>{view.reason}</p>}
                    </>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h3 className="shrink-0 font-semibold">{result.points.length ? "Total change since" : "Total change"}</h3>
                      <CompareFrom history={result} onChange={since => select({ path, since })} />
                    </div>
                  )}
                  <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                    <Revisions history={result} onCompare={since => select({ path, since })} disabled={saving} />
                    {view.change && <Lines change={view.change} />}
                  </div>
                  {selected && <Subsequent history={result} onSelect={commit => select({ path, commit })} disabled={saving} />}
                  {!!selected?.chains.length && <div className="flex flex-wrap items-center gap-1">
                    {selected.chains.map(n => onFollowUp || onChain ?
                      <Hint key={n} side="bottom" label={onFollowUp ? "Draft a further change for this commit" : "Open the conversation to request a further change"}>
                        <Button size="xs" variant="outline" disabled={saving} onClick={() => followUp(n)} data-history-follow-up={n}>
                          <MessageSquareReply aria-hidden />Follow up on #{n}
                        </Button>
                      </Hint> : <span key={n} className="text-xs text-fg-muted">Linked comment #{n}</span>)}
                  </div>}
                  {view.mode === "blocked" && !(selected?.chains.length && (onChain || onFollowUp)) &&
                    <p className="text-xs text-fg-muted">To request a different fix, comment on the current file and mention <span className="font-mono">{short(result.from)}</span>.</p>}
                </div>
                {result.files.length > 1 && <ChangedFiles history={result} disabled={saving} onChange={file => select({ ...query, file })} />}
                {diff ? (
                  <div key={key} className="min-h-0 flex-auto overflow-auto border-t border-border bg-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    data-viewer-body data-history-body role="region" aria-label={view.mode === "blocked" ? "Original change in reverse" : "Historical comparison"} tabIndex={0}>
                    <FullFile path={diff.path} text={diff.text} objects={diff.objects} metadata={diff.metadata} from={endpoints.from} to={endpoints.to}
                      item={null} layout={layout} positions={positions} positionKey={key} wrap change={view.change} />
                  </div>
                ) : <p className="p-4 text-sm text-fg-muted" role="status">No differences between these versions.</p>}
                {result.reverse && selected && (
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border p-3 text-sm">
                    {view.confirmation ? <p className="mr-auto text-fg-muted">Undo {result.files.length === 1 ? "this file" : "all " + result.files.length + " files"} in a new local commit on <span className="font-mono">{short(result.head)}</span>.</p>
                      : <p className="mr-auto text-warning">Read only · No changes will be applied.</p>}
                    <Button variant="outline" disabled={saving} onClick={() => select(switchDirection(result))} aria-label="Back to commit">Back to commit</Button>
                    {view.confirmation ? <Button variant="destructive" disabled={saving} onClick={() => void apply()} data-history-revert>
                      <RotateCcw aria-hidden />{saving ? "Reverting…" : "Commit revert"}
                    </Button> : <Button variant="ghost" onClick={() => select({ ...query })}>Check again</Button>}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {scope && !query.reverse && <RevisitFiles scope={scope} path={path} disabled={saving} original={original}
          onChange={path => select({ path, since: scope.since })}
          onReview={!moved && onReview && result && result.from === scope.since && result.to === scope.head
            ? () => { onClose(); onReview(); } : undefined} />}
      </DialogContent>
    </Dialog>
  );
}
