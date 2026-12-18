import { CommitDetails } from "../inspection/CommitDetails";
import { localTimestamp } from "../time";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import type { ChangeHistory, HistoryPoint, ItemChanges } from "../../core/history/types";
import { approval, fileChoices, revisions, short } from "./comparison";

const summary = "cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring";
const date = (point: HistoryPoint) => localTimestamp(point.at, "second");

/** Step across the affected files without changing any file or item decisions. */
export function RevisitFiles({ scope, path, disabled, original, onChange, onReview }: {
  scope: ItemChanges; path: string; disabled: boolean; original: boolean;
  onChange: (path: string) => void; onReview?: () => void;
}) {
  const choices = scope.files.map(({ path, change }) => ({
    value: path,
    label: (change.from ? change.from + " → " : "") + change.path +
      (change.binary ? " · binary" : change.status === "deleted" ? " · deleted" : " · +" + change.added + " −" + change.removed),
  }));
  const index = choices.findIndex(c => c.value === path);
  const previous = choices[index - 1];
  const next = choices[index + 1];
  return <nav data-revisit-files aria-label="Files changed since item approval"
    className="flex shrink-0 items-center gap-2 border-t border-border bg-app px-3 py-2 text-sm">
    <span className="shrink-0 tabular-nums" role="status">File {index + 1} of {choices.length}</span>
    <div className="min-w-0 flex-1">
      {choices.length > 1 ? <Select value={path} items={choices} disabled={disabled} onValueChange={v => { if (v) onChange(v); }}>
        <SelectTrigger aria-label="Changed file in this item" className="w-full min-w-0">
          <SelectValue className="min-w-0 font-mono"><Truncate>{choices[index]?.label ?? path}</Truncate></SelectValue>
        </SelectTrigger>
        <SelectContent>{choices.map(c => <SelectItem key={c.value} value={c.value}>
          <bdi className="font-mono whitespace-normal wrap-anywhere">{c.label}</bdi>
        </SelectItem>)}</SelectContent>
      </Select> : <CommitDetails label="Item approval" entries={[["Item approval", scope.since]]} />}
    </div>
    {previous && <Hint label={previous.label} side="top"><Button variant="ghost" disabled={disabled} onClick={() => onChange(previous.value)} data-history-previous>
      <ArrowLeft aria-hidden />Previous file
    </Button></Hint>}
    {!original && <Button variant="outline" disabled={disabled} onClick={() => onChange(path)} data-history-original>
      Since item approval
    </Button>}
    {next ? <Hint label={next.label} side="top"><Button variant="outline" disabled={disabled} onClick={() => onChange(next.value)} data-history-next>
      Next file <ArrowRight aria-hidden />
    </Button></Hint> : original && onReview && <Button variant="outline" aria-label="Review decision" disabled={disabled} onClick={onReview} data-history-decision>
      Review decision for this item <ArrowRight aria-hidden />
    </Button>}
  </nav>;
}

export function ChangedFiles({ history, onChange, disabled }: {
  history: ChangeHistory; onChange: (file: string) => void; disabled: boolean;
}) {
  const choices = fileChoices(history);
  const path = history.diff?.path;
  return <div className="shrink-0 px-3 pb-2">
    <Select value={path ?? null} items={choices} disabled={disabled} onValueChange={file => { if (file) onChange(file); }}>
      <SelectTrigger className="w-full min-w-0" aria-label={history.selected ? "Files changed by this commit" : "Files in this comparison"}>
        <SelectValue className="min-w-0 font-mono"><Truncate>{choices.find(c => c.value === path)?.label ?? ""}</Truncate></SelectValue>
      </SelectTrigger>
      <SelectContent>{choices.map(c => <SelectItem key={c.value} value={c.value}>
        <bdi className="font-mono whitespace-normal wrap-anywhere">{c.label}</bdi>
      </SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

export function CompareFrom({ history, onChange }: { history: ChangeHistory; onChange: (sha: string) => void }) {
  if (!history.points.length) return <span className="text-xs text-fg-muted">No recorded approval</span>;
  const choices = history.points.map(point => ({
    value: point.sha,
    label: [approval(point), point.item, short(point.sha), date(point), point.sha === history.base && "Comparison base"]
      .filter(Boolean).join(" · "),
  }));
  if (!choices.some(c => c.value === history.base)) choices.push({ value: history.base, label: "Comparison base" });
  // The revision row below always names the exact two commits.
  const current = history.points.find(point => point.sha === history.from);
  return <Select value={history.from} items={choices} onValueChange={v => { if (v) onChange(v); }}>
    <SelectTrigger aria-label="Compare from" className="min-w-0 max-w-full flex-1">
      <SelectValue className="min-w-0"><Truncate>{current ? [approval(current), current.item, date(current)].filter(Boolean).join(" · ") : choices.find(c => c.value === history.from)?.label ?? ""}</Truncate></SelectValue>
    </SelectTrigger>
    <SelectContent>{choices.map(c => <SelectItem value={c.value} key={c.value}>
      <span className="whitespace-normal wrap-anywhere">{c.label}</span>
    </SelectItem>)}</SelectContent>
  </Select>;
}

export function Revisions({ history, onCompare, disabled }: {
  history: ChangeHistory; onCompare: (sha: string) => void; disabled: boolean;
}) {
  const { from, to, head, selected } = history;
  const labels = revisions(history);
  const sides = [{ label: labels.from, sha: from }, { label: labels.to, sha: to }];
  if (selected && head !== from && head !== to) sides.push({ label: "Current", sha: head });
  return <details className="min-w-0 text-xs wrap-anywhere" data-history-revisions>
    <summary className={summary}>
      <span data-history-from={from} data-history-head={selected && from === head ? head : undefined}>{labels.from}{selected && from === head && " (current)"}</span>
      <ArrowRight className="mx-1 inline size-3" aria-label="compared to" />
      <span data-history-to={to} data-history-head={!selected || to === head ? head : undefined}>{labels.to}{selected && to === head && " (current)"}</span>
      {selected && head !== from && head !== to && <span data-history-head={head} className="text-fg-muted"> · Excludes current commit</span>}
      {selected && labels.points.length > 0 && <span className="text-fg-muted"> · {labels.points.length} {labels.points.length === 1 ? "approval" : "approvals"}</span>}
      <span className="sr-only"> · Show full revisions and approvals</span>
    </summary>
    <div className="grid gap-1 py-2 pl-3">
      {sides.map(({ label, sha }) => {
        const subject = history.commits.find(c => c.sha === sha)?.subject;
        return <p key={label}><span className="font-medium">{label}</span>{subject && <> · <bdi>{subject}</bdi></>}
          <bdi className="block font-mono text-fg-muted select-all">{sha}</bdi>
        </p>;
      })}
      {labels.points.length > 0 && history.diff?.path && history.diff.path !== history.path &&
        <p>Approvals for <bdi className="font-mono">{history.path}</bdi></p>}
      {labels.points.map(p => <p key={p.sha} className="text-fg-muted">
        {approval(p)}{p.item && <> for <bdi className="font-mono">{p.item}</bdi></>} at <bdi className="font-mono">{short(p.sha)}</bdi> · {date(p)}
        {selected && <Button size="xs" variant="ghost" disabled={disabled} aria-label={"Compare " + short(p.sha) + " to current"} onClick={() => onCompare(p.sha)}>
          Compare to current <ArrowRight aria-hidden />
        </Button>}
      </p>)}
    </div>
  </details>;
}

/** The file log can omit dependent changes and include commits from unrelated branches. */
export function Subsequent({ history, onSelect, disabled }: {
  history: ChangeHistory; onSelect: (sha: string) => void; disabled: boolean;
}) {
  const kept = history.revert && "token" in history.revert ? history.revert.later : undefined;
  const later = history.subsequent ?? kept?.map(c => ({ ...c, overlap: [] }));
  if (!later?.length) return null;
  const shared = later.filter(c => c.overlap.length);
  const links = new Set(history.commits.map(c => c.sha));
  return <details className="min-w-0 text-xs wrap-anywhere" data-history-subsequent data-revert-keeps={kept?.length ? "" : undefined}>
    <summary className={summary}>
      {kept?.length ? "Keeps " : ""}{later.length} later {later.length === 1 ? "commit" : "commits"}
      {shared.length ? <span className="text-warning"> · {shared.length} with shared paths</span> :
        <span className="text-fg-muted"> · No shared paths</span>}
    </summary>
    <ol className="mt-1 grid gap-1 pl-3">
      {later.map(c => {
        const link = links.has(c.sha);
        return <li key={c.sha}>
          <span className="font-mono text-fg-muted">{short(c.sha)}</span>{" "}<bdi>{c.subject}</bdi>
          {link && <Button size="xs" variant="ghost" disabled={disabled} aria-label={"Inspect " + short(c.sha)}
            onClick={() => onSelect(c.sha)}>Inspect <ArrowRight aria-hidden /></Button>}
          {c.overlap.map(path => <p key={path} data-history-overlap={path}>Also changed <bdi className="font-mono">{path}</bdi></p>)}
        </li>;
      })}
    </ol>
    {!shared.length && <p className="mt-1 pl-3 text-fg-muted">Changes in different files can still depend on each other.</p>}
  </details>;
}
