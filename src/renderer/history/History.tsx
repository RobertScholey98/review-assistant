import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileClock, GitCompareArrows, Maximize2, MessageSquareReply, Minimize2, PanelLeftClose, PanelLeftOpen, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, WritingPanel } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { Hint } from "@/components/ui/tooltip";
import type { ChangeHistory, HistoryCommit, HistoryQuery, ItemChanges } from "../../core/history/types";
import type { ChainN, ReviewId } from "../../core/types";
import { notMade } from "../closing";
import { madeLine } from "../notice";
import type { Api } from "../api";
import { FullFile } from "../FullFile";
import { LearnContext } from "../learning/Learning";
import { commentLabel } from "../progress/work";
import { patchReply } from "./reply";
import { Markdown } from "../Markdown";
import { Lines, Prose } from "../page";
import { FileName } from "../inspection/FileName";
import { wrapAnchor } from "../inspection/position";
import { useWiderThan } from "../hooks/use-mobile";
import { useOwnerWindow } from "../hooks/use-owner-window";
import { useCardDialog } from "../feedback/MarginDialogs";
import { isHTMLElement } from "../panes/windows";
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
  /** The new commit, or null for a revert the server made and could not answer with. */
  onSaved?: (sha: string | null) => void;
  onChain?: (n: ChainN) => void;
  onFollowUp?: (n: ChainN, sha: string) => void;
};

export function HistoryButton({ label, ...props }: Props & { label?: string }) {
  const { show, dialog } = useCardDialog(close => <HistoryDialog {...props} onClose={close} />);
  return (
    <>
      <Hint side="bottom" label="Compare with an approval or inspect a single commit">
        <Button aria-label={label ?? "File history"} size={label ? "xs" : "icon-xs"} variant="ghost" onClick={show} data-file-history>
          <FileClock aria-hidden />{label}
        </Button>
      </Hint>
      {dialog}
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
  return <nav aria-label="Changes to this file" className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto p-2 text-sm">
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
  // Take the same snapshot of the reading position as the other side panels.
  // Nested dialogs leave the outer panel and its return target alone.
  const mount = useContext(WritingPanel);
  const tools = useContext(LearnContext);
  const { view: shownIn, document } = useOwnerWindow();
  const [trigger] = useState(() => {
    const opener = document.activeElement;
    return opener?.closest("[data-workspace-layout]") && !opener.closest('[role=dialog]:not([data-chain-card])') ? opener : null;
  });
  // A margin card may be replaced by a marker while History is open.
  // Keep its exact exchange in the sheet, independent of the live rail.
  const [origin] = useState(() => {
    const card = trigger?.closest<HTMLElement>("[data-chain-margin] [data-chain-card], [data-chain-card][role=dialog]");
    const layer = card?.closest("[data-chain-layer]");
    const entry = trigger?.closest<HTMLElement>("[data-chain-seq]")?.dataset.chainSeq;
    const pane = layer?.closest<HTMLElement>("[data-page-scroll]");
    if (!layer || !card || !pane || !trigger) return;
    const offset = trigger.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    const reply = entry && commit && tools?.review.review.id === review ? patchReply(tools.review, entry, commit) : undefined;
    return { layer, pane, offset, entry, chain: card.dataset.chainCard!, reply };
  });
  const room = useWiderThan(1200, shownIn);
  const docked = !!mount && room && !!trigger && !origin;
  useLayoutEffect(() => {
    if (docked) return mount(trigger, document);
  }, [docked, mount, trigger, document]);
  const returnToReply = () => {
    if (!origin) return true;
    const { layer, pane, offset, entry, chain } = origin;
    const patch = entry && commit ? layer.querySelector<HTMLElement>(
      `[data-chain-seq="${CSS.escape(entry)}"] [data-changed-in="${CSS.escape(commit)}"] [data-file-history]`
    ) : null;
    const target = isHTMLElement(trigger) && trigger.isConnected ? trigger : patch ??
      layer.querySelector<HTMLElement>(`[data-chain-marker="${CSS.escape(chain)}"]`);
    if (target && target === patch) {
      const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      pane.scrollTop += top - offset;
    }
    target?.scrollIntoView({ block: "nearest" });
    return target ?? pane;
  };
  const [wide, setWide] = useState(false);
  const restore = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [wide]);
  const [scope] = useState(current);
  const [layout, setLayout] = useState(initial);
  const [since, setSince] = useState(scope?.since);
  const [query, choose] = useState<HistoryQuery>({ path: first, commit, since, full: initial === "file" });
  const path = query.path;
  const [loaded, setLoaded] = useState<{ query: HistoryQuery; data: ChangeHistory }>();
  const [error, setError] = useState("");
  // What is no failure: a revert the server made and could not answer with.
  const [made, setMade] = useState("");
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
  const body = useRef<HTMLDivElement>(null);
  // While history loads the panel holds focus. Leave it alone if the reader
  // has already moved to the log, a layout control or the linked reply.
  useLayoutEffect(() => {
    if (panel.current === document.activeElement) body.current?.focus({ preventScroll: true });
  }, [diff]);
  const select = (next: HistoryQuery) => {
    if (writing.current) return;
    // Preserve a keyboard user's place when the preview or file picker that had focus disappears.
    if (panel.current?.contains(document.activeElement)) panel.current.focus();
    if (!next.commit) setSince(next.since);
    setMade("");
    choose({ ...next, full: layout === "file" });
  };
  const apply = async () => {
    if (writing.current || !view?.confirmation) return;
    writing.current = true;
    setSaving(true);
    try {
      const response = await api.revert(review, view.confirmation);
      const refused = notMade(response);
      if (refused) return setError(refused.message);
      if (!response.ok) {
        // Reverted all the same, with no commit to name. The dialog stays to say so, over the file's history read
        // again, which lists the revert. The preview goes with that, so nothing offers the same revert twice.
        setMade(madeLine(response.error));
        onSaved?.(null);
        choose({ path, since, full: layout === "file" });
        return;
      }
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
  const reply = query.commit === commit ? origin?.reply : undefined;
  const linked = !wide && reply && !onFollowUp && !onChain
    ? selected?.chains.filter(n => !reply.requests.some(r => r.chain === n)) : selected?.chains;
  const expandLabel = origin ? (wide ? "Show history sidebar" : "Hide history sidebar") : (wide ? "Restore history size" : "Expand history");
  const SizeIcon = origin ? (wide ? PanelLeftOpen : PanelLeftClose) : (wide ? Minimize2 : Maximize2);
  return (
    <Dialog open onOpenChange={(open, details) => {
      if (details.reason === "escape-key" && details.event.repeat) return details.cancel();
      if (!open && !writing.current) onClose();
    }}>
      <DialogContent size="page" data-history data-history-mode={view?.mode} data-no-dive data-history-margin={!!origin || undefined}
        initialFocus={() => body.current ?? panel.current}
        finalFocus={origin ? returnToReply : undefined}
        className={docked || origin ? "review-sheet" : undefined} data-history-docked={docked || undefined} data-history-wide={wide || undefined}>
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
          <Hint side="bottom" label={expandLabel} hoverOnly>
            <Button variant="ghost" size="icon" aria-label={expandLabel} aria-expanded={origin ? !wide : undefined} data-history-expand
              onClick={() => {
                restore.current = wrapAnchor(panel.current?.querySelector("[data-history-body]") ?? null);
                setWide(!wide);
              }}>
              <SizeIcon aria-hidden />
            </Button>
          </Hint>
        </DialogHeader>
        {moved && <p className="border-b border-border px-4 py-2 text-sm text-warning" role="alert" data-history-moved>
          {query.reverse
            ? "The item’s file list is from a different revision. Git will check this preview again before committing."
            : "The item’s file list is from a different revision. Reopen history to refresh it before reviewing the item."}
        </p>}
        <div className="flex min-h-0 flex-auto">
          <div className="flex min-h-0 w-1/4 shrink-0 flex-col border-r border-border bg-app" data-history-sidebar>
            {reply && <section aria-label="Linked request and reply" tabIndex={0} data-history-reply
              className="grid shrink-0 gap-3 overflow-auto border-b border-border bg-canvas p-4 text-sm wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
              {reply.requests.map(request => <div key={request.seq} className="grid min-w-0 gap-1">
                <h3 className="text-xs font-medium text-fg-muted">{commentLabel(request)}</h3>
                <p className="mine-wash rounded-xl rounded-tr-sm px-3 py-2 whitespace-pre-line"><Prose text={request.text} /></p>
              </div>)}
              <div className="grid min-w-0 gap-1">
                <h3 className="text-xs font-medium text-fg-muted">{reply.label}</h3>
                <Markdown source={reply.text} className="text-sm/relaxed" />
              </div>
            </section>}
            <HistoryNav result={loaded?.data.path === path ? loaded.data : undefined} since={since} query={query} saving={saving} select={select} />
          </div>
          <div ref={panel} tabIndex={-1} role="region" aria-label="Comparison" className="flex min-w-0 flex-1 flex-col focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            aria-busy={(!error && !result) || saving}>
            {made && <p role="status" className="shrink-0 px-3 pt-2 text-sm text-fg-muted wrap-anywhere" data-history-made>{made}</p>}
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
                  {!!linked?.length && <div className="flex flex-wrap items-center gap-1">
                    {linked.map(n => onFollowUp || onChain ?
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
                  <div ref={body} key={key} className="min-h-0 flex-auto overflow-auto border-t border-border bg-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    data-viewer-body data-history-body role="region" aria-label={view.mode === "blocked" ? "Original change in reverse" : "Historical comparison"} tabIndex={0}>
                    <FullFile path={diff.path} text={diff.text} objects={diff.objects} metadata={diff.metadata} from={endpoints.from} to={endpoints.to}
                      item={null} layout={layout} positions={positions} positionKey={key} wrap change={view.change} />
                  </div>
                ) : <p className="p-4 text-sm text-fg-muted" role="status">No differences between these versions.</p>}
                {result.reverse && selected && (
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border p-3 text-sm">
                    {view.confirmation ? <p className="min-w-0 flex-1 basis-menu text-fg-muted">Undo {result.files.length === 1 ? "this file" : "all " + result.files.length + " files"} in a new local commit on <span className="font-mono">{short(result.head)}</span>.</p>
                      : <p className="min-w-0 flex-1 basis-menu text-warning">Read only · No changes will be applied.</p>}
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
