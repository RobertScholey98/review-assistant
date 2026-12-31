import { displayModel } from "../planning/modelCatalog";
import { localTimestamp } from "../time";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, FileClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Hint } from "@/components/ui/tooltip";
import { requestKey, type FileEffect } from "../../core/coordination/types";
import type { LearnN } from "../../core/learning/types";
import type { ChainN, ItemId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { HistoryButton } from "../history/History";
import type { Notice } from "../notice";
import type { Target } from "./model";
import { FilteredList } from "./FileList";
import { commentLabel, matchesRequest, requestOutcome, workSummary, workTitle } from "./work";
import { agentLabel, progressLabel, providerName } from "./labels";
import { earlierEvents, eventTitle, refreshEvents, requestHistory, type EventPage, type RequestHistory } from "./journal";

type Journal = EventPage & {
  loading?: boolean; effects: FileEffect[]; error?: string;
  earlier?: () => void; readingEarlier?: boolean; earlierError?: string;
};
export type Progress = {
  api?: Api;
  review: ReviewView;
  /** The review's notices, for what is answered once the part of the page that asked has gone. */
  showNotice?: (notice: Notice) => void;
  journal: Journal;
  refresh: () => void;
  learn?: (n: LearnN) => void;
  overview: () => void;
  changeAgent?: () => void;
  item: (item: ItemId) => void;
  file: (path: string) => void;
  chain: (chain: ChainN, seq?: number) => void;
  activity: (target: Target) => void;
};

export function useJournal(api: Api | undefined, review: ReviewView, turn: number): Journal {
  const [journal, setJournal] = useState<Journal>({ loading: true, effects: [], events: [] });
  useEffect(() => {
    if (!api?.journal) return;
    let current = true;
    const fail = (error: string) => { if (current) setJournal({ effects: [], events: [], error }); };
    void api.journal(review.review.id).then((result) => {
      if (!result.ok) return fail(progressLabel(result.error.message));
      if (current) setJournal(saved => ({
        ...refreshEvents(saved, { events: result.data.events.toSorted((a, b) => b.seq - a.seq), older: result.data.older }),
        effects: result.data.effects.toSorted((a, b) => b.id - a.id),
      }));
    }).catch(() => fail("Couldn’t read the change journal."));
    return () => { current = false; };
  }, [api, review, turn]);
  const [readingEarlier, pending] = useState(false);
  const [earlierError, report] = useState("");
  const before = journal.older;
  async function earlier() {
    if (!before || readingEarlier || !api?.journal) return;
    pending(true);
    report("");
    try {
      const page = await api.journal(review.review.id, before);
      if (!page.ok) return report(progressLabel(page.error.message));
      setJournal(saved => ({ ...saved, ...earlierEvents(saved, before, page.data) }));
    } catch {
      report("Couldn’t read earlier events. Try again.");
    } finally {
      pending(false);
    }
  }
  return { ...journal, earlier, readingEarlier, earlierError };
}

export function FileHistory({ progress: p, path, commit }: { progress: Progress; path: string; commit?: string }) {
  return p.api && <HistoryButton api={p.api} review={p.review.review.id} path={path} commit={commit}
    label={commit ? "View diff" : "History"} onSaved={p.refresh} onChain={p.chain} />;
}

export function Effects({ progress: p, effects, preview = false, inWork = false }: { progress: Progress; effects: FileEffect[]; preview?: boolean; inWork?: boolean }) {
  const work = new Map(p.review.coordination?.assignments.map((a) => [a.id, a]));
  const requests = new Map([...work.values()].flatMap(a => a.requests.map(r => [requestKey(r), r] as const)));
  return <FilteredList name="file changes" rows={effects} label="path, commit or request" threshold={preview ? 3 : 1}
    match={(e, filter) => e.path.toLowerCase().includes(filter) || !!e.commit?.toLowerCase().includes(filter)
      || e.requests.some(r => commentLabel(r).toLowerCase().includes(filter) || requests.get(requestKey(r))?.text.toLowerCase().includes(filter))}>{(effect) => {
    const { path, commit, source } = effect;
    const current = p.review.files.some((f) => f.path === path);
    const task = source.kind === "assignment" ? work.get(source.id) : undefined;
    const linked = effect.requests.filter(r => r.review === p.review.review.id).map(ref => {
      const request = requests.get(requestKey(ref));
      return { ref, request, outcome: request && requestOutcome(request) };
    });
    const shared = linked.length > 1 && linked.every(r => r.outcome === linked[0]?.outcome) ? linked[0]?.outcome : undefined;
    return (
      <article key={effect.id} className="grid min-w-0 gap-1 border-b border-border py-2 last:border-b-0" data-file-effect={effect.id}>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <code className="min-w-0 grow basis-path font-medium wrap-anywhere">{path}</code>
          <div className="flex flex-wrap items-center gap-1">
            {task && !inWork && <Button size="xs" variant="ghost"
              onClick={() => p.activity({ kind: "assignment", id: task.id })}>View work</Button>}
            {commit && <FileHistory progress={p} path={path} commit={commit} />}
            {current && <Button size="xs" variant="ghost" onClick={() => p.file(path)} aria-label={"Current comparison for " + path}>
              Current <ArrowRight aria-hidden />
            </Button>}
          </div>
        </div>
        <details className="min-w-0 text-xs text-fg-muted">
          <summary className="cursor-pointer py-0.5">
            {task && "Round " + task.round + " · "}{effect.change} · {commit ? <code>{commit.slice(0, 8)}</code> : "Uncommitted"}
          </summary>
          {commit && <p className="wrap-anywhere">Commit <code>{commit}</code></p>}
          <p>{effect.attempt !== null && "Attempt " + effect.attempt + " · "}<When at={effect.at} /></p>
        </details>
        {shared && <p className="text-xs text-fg-muted">{linked.length} requests · {shared}</p>}
        {linked.map(({ ref: r, request, outcome }) => {
          return <Button key={requestKey(r)} size="choice" variant="ghost" onClick={() => p.chain(r.chain, r.seq)} data-request-ref={r.chain + "." + r.seq}>
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="line-clamp-2">{request?.text ?? "Open request"}</span>
              <span className="block text-xs font-normal text-fg-muted">{commentLabel(r)}{!shared && outcome && " · " + outcome}</span>
            </span>
            <ArrowRight aria-hidden />
          </Button>;
        })}
      </article>
    );
  }}</FilteredList>;
}

function When({ at }: { at: string }) {
  return <time dateTime={at} className="tabular-nums">{localTimestamp(at, "second")}</time>;
}

function ChangeLink({ commit, progress: p }: { commit: RequestHistory["commits"][number]; progress: Progress }) {
  const { sha, paths, writer } = commit;
  const path = paths[0];
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-journal-commit={sha}>
    {!path && <code>{sha.slice(0, 8)}</code>}
    {writer && <Hint side="top" label={writer.agent ? agentLabel(writer.agent) + " · " + writer.agent.model : "View session"}><button className="min-w-0 rounded-sm text-left wrap-anywhere text-fg underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => p.activity({ kind: "session", key: writer.key })}
      data-journal-writer={writer.key}>
      {writer.agent ? providerName(writer.agent.provider) + " · " + displayModel(writer.agent.model) : "View writer"}
    </button></Hint>}
    {path && <span className="min-w-0 font-mono wrap-anywhere">{path}{paths.length > 1 && " +" + (paths.length - 1)}</span>}
    {path && <FileHistory progress={p} path={path} commit={sha} />}
  </div>;
}

function RequestRow({ row, progress: p }: { row: RequestHistory; progress: Progress }) {
  const { assignment, request: r, reply, commits, responder } = row;
  const status = r.outcome || r.replySeq != null ? requestOutcome(r) : workTitle(p.review, assignment);
  return <article className="grid min-w-0 gap-1 border-t border-border py-2" data-journal-request={r.chain + "." + r.seq}>
    <div className="flex items-start justify-between gap-2">
      <button className="min-w-0 rounded-sm text-left font-medium wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => p.chain(r.chain, r.seq)} data-request-ref={r.chain + "." + r.seq}>
        <span className="flex items-center gap-1 text-xs font-normal text-fg-muted">{commentLabel(r)} · Round {assignment.round} <ArrowRight aria-hidden className="size-3 shrink-0" /></span>
        <span className="line-clamp-2">{r.text}</span>
      </button>
      <Button size="xs" variant="ghost" onClick={() => p.activity({ kind: "assignment", id: assignment.id })}>View work</Button>
    </div>
    <p className="text-xs text-fg-muted" data-request-outcome={r.outcome ?? "pending"}>
      {r.duplicateOf && "Repeated request · "}{status}
    </p>
    {commits[0] && <ChangeLink commit={commits[0]} progress={p} />}
    {commits.length > 1 && <details>
      <summary className="cursor-pointer text-xs">Other commits · {commits.length - 1}</summary>
      {commits.slice(1).map(c => <ChangeLink key={c.sha} commit={c} progress={p} />)}
    </details>}
    {reply && <button className="min-w-0 justify-self-start rounded-sm text-left text-xs text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => p.chain(r.chain, reply.seq)} data-journal-reply={reply.seq}>
      <span className="line-clamp-2 min-w-0 wrap-anywhere">
        {r.recovered ? "Open recovered reply" : responder?.agent ? providerName(responder.agent.provider) + " replied" : "Reply"}
        {!r.recovered && <> · {progressLabel(reply.text)}</>} <ArrowRight aria-hidden className="inline size-3" />
      </span>
    </button>}
    <details className="min-w-0 text-xs text-fg-muted">
      <summary className="cursor-pointer py-0.5">Request details</summary>
      <p>Requested · <When at={r.requestedAt} /></p>
      {r.basis && <p>{r.basis.exact ? "Requested on " : "Likely requested on "}<code>{r.basis.head}</code></p>}
      {commits.map(({ sha, paths, attempt, at }) => <div key={sha} className="mt-1">
        <p>Commit <code>{sha}</code></p>
        {attempt && <p>Attempt {attempt.n}{at && <> · <When at={at} /></>}</p>}
        {paths.map(path => <code className="block" key={path}>{path}</code>)}
      </div>)}
      {reply && <p>Reply · <When at={reply.at} /></p>}
    </details>
  </article>;
}

function Events({ progress: p }: { progress: Progress }) {
  const { events, older, earlier, readingEarlier, earlierError } = p.journal;
  const work = new Map(p.review.coordination?.assignments.map(a => [a.id, a]));
  return <>
    <FilteredList rows={events} name="events" label="event or request" match={(event, filter) => {
      const group = event.assignment === null ? undefined : work.get(event.assignment);
      return eventTitle(event).toLowerCase().includes(filter) || !!group?.requests.some(r => matchesRequest(r, filter));
    }}>{(event) => {
      const assignment = event.assignment === null ? undefined : work.get(event.assignment);
      return <details key={event.seq} className="min-w-0 border-t border-border py-2 text-xs" data-journal-event={event.seq}>
        <summary className="cursor-pointer rounded-sm text-sm focus-visible:outline-2 focus-visible:outline-ring">
          <span className="font-medium">{eventTitle(event)}</span>
          {assignment && <span className="text-xs text-fg-muted"> · Round {assignment.round}</span>}
          {assignment && <span className="line-clamp-2 pt-0.5 text-xs text-fg-muted">{workSummary(p.review, assignment)}</span>}
        </summary>
        <div className="flex flex-wrap items-center justify-between gap-1 py-1">
          <span className="text-fg-muted"><When at={event.at} />{event.attempt !== null && " · Attempt " + event.attempt}</span>
          {assignment && <Button size="xs" variant="ghost" onClick={() => p.activity({ kind: "assignment", id: assignment.id })}>View work</Button>}
        </div>
        <pre className="min-w-0 rounded-md bg-canvas p-2 whitespace-pre-wrap wrap-anywhere">{"Event " + event.seq + " · " + event.kind + "\n" + JSON.stringify(event.detail, null, 2)}</pre>
      </details>;
    }}</FilteredList>
    {older && <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-fg-muted">Showing the latest {events.length} events</span>
      <Button size="xs" onClick={earlier} disabled={readingEarlier} data-older-events>{readingEarlier ? "Loading…" : "Load earlier events"}</Button>
      {earlierError && <span className="text-danger" role="alert">{earlierError}</span>}
    </div>}
  </>;
}

const emptyJournal = {
  requests: ["No requests have been sent yet.", "Sent requests appear here with their replies and any linked commits."],
  files: ["No file changes recorded yet.", "For the current comparison, open Files in the guide."],
  events: ["No events recorded yet.", "When work starts, you can follow each attempt here."],
};

export function JournalView({ progress: p }: { progress: Progress }) {
  const { effects, error, loading } = p.journal;
  const requests = useMemo(() => requestHistory(p.review, effects), [p.review, effects]);
  const [section, choose] = useState<"requests" | "files" | "events">(requests.length ? "requests" : "files");
  const header = useRef<HTMLDivElement>(null);
  function focusSection() {
    header.current?.querySelector<HTMLButtonElement>('[data-journal-group][aria-pressed="true"]')?.focus();
  }
  const empty = section === "requests" ? !requests.length : !loading && !error &&
    (section === "files" ? !effects.length : !p.journal.events.length && !p.journal.older);
  return <section className="flex min-h-full min-w-0 flex-col gap-2 wrap-anywhere" data-journal>
    <div ref={header} className="flex flex-wrap items-center justify-between gap-2">
      <nav aria-label="Review work" data-activity-list>
        <h3 className="text-lg font-semibold tracking-tight">
          <button className="flex items-center gap-2 rounded-sm hover:text-accent focus-visible:outline-2 focus-visible:outline-ring"
            data-open-journal aria-pressed="true" onClick={focusSection}
            onKeyDown={e => { if (e.key === "ArrowRight") { e.preventDefault(); focusSection(); } }}>
            <FileClock aria-hidden className="size-4 text-fg-muted" />Change journal
          </button>
        </h3>
      </nav>
      <Segmented aria-label="Change journal" fit="content" value={section} onValueChange={choose} itemData="journal-group"
        options={[{ value: "requests", label: "Requests" }, { value: "files", label: "Files" }, { value: "events", label: "Events" }]} />
    </div>
    {loading ? <p role="status">Reading changes…</p> : error && <p role="alert" className="text-danger">{error}</p>}
    {empty && <div className="mx-auto flex max-w-popover-md flex-1 flex-col items-center justify-center gap-1 py-6 text-center">
      <p className="text-base font-medium">{emptyJournal[section][0]}</p>
      <p className="text-fg-muted">{emptyJournal[section][1]}</p>
    </div>}
    {section === "requests" && requests.length > 0 && <FilteredList name="requests" rows={requests} label="request, file, reply or commit" match={({ request, reply, commits }, filter) =>
      matchesRequest(request, filter) || !!reply?.text.toLowerCase().includes(filter) ||
      commits.some(c => c.paths.some(path => path.toLowerCase().includes(filter)) ||
        (c.writer?.agent && [agentLabel(c.writer.agent), c.writer.agent.model].some(text => text.toLowerCase().includes(filter))))}>
      {row => <RequestRow key={row.key} row={row} progress={p} />}
    </FilteredList>}
    {section === "files" && !!effects.length && <Effects progress={p} effects={effects} />}
    {section === "events" && !loading && !error && <Events progress={p} />}
  </section>;
}
