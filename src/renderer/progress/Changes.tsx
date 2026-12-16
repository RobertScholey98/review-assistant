import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { requestKey, type FileEffect, type JournalEntry } from "../../core/coordination/types";
import type { LearnN } from "../../core/learning/types";
import type { ChainN, ItemId, ReviewView } from "../../core/types";
import type { Api } from "../api";
import { HistoryButton } from "../history/History";
import type { Target } from "./model";
import { FilteredList } from "./FileList";
import { requestOutcome, workSummary } from "./work";
import { progressLabel } from "./labels";

type Journal = { loading?: boolean; effects: FileEffect[]; events: JournalEntry[]; error?: string };
export type Progress = {
  api?: Api;
  review: ReviewView;
  journal: Journal;
  refresh: () => void;
  learn?: (n: LearnN) => void;
  overview: () => void;
  changeAgent?: () => void;
  item: (item: ItemId) => void;
  file: (path: string) => void;
  chain: (chain: ChainN) => void;
  activity: (target: Target) => void;
};

export function useJournal(api: Api | undefined, review: ReviewView, turn: number): Journal {
  const [journal, setJournal] = useState<Journal>({ loading: true, effects: [], events: [] });
  useEffect(() => {
    if (!api?.journal) return;
    let current = true;
    const fail = (error: string) => { if (current) setJournal({ effects: [], events: [], error }); };
    void api.journal(review.review.id).then((result) => {
      if (!result.ok) return fail(progressLabel(review, result.error.message));
      if (current) setJournal({
        effects: result.data.effects.toSorted((a, b) => b.id - a.id),
        events: result.data.events.toSorted((a, b) => b.seq - a.seq),
      });
    }).catch(() => fail("Couldn’t read the change journal."));
    return () => { current = false; };
  }, [api, review, turn]);
  return journal;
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
      || e.requests.some(r => requests.get(requestKey(r))?.text.toLowerCase().includes(filter))}>{(effect) => {
    const { path, commit, source } = effect;
    const current = p.review.files.some((f) => f.path === path);
    const task = source.kind === "assignment" ? work.get(source.id) : undefined;
    return (
      <div key={effect.id} className="flex min-w-0 flex-wrap items-center gap-2" data-file-effect={effect.id}>
        <div className="min-w-0 grow basis-picker">
          <code className="wrap-anywhere">{path}</code>
          <p className="text-xs text-fg-muted">
            {task && "Round " + task.round + " · "}{effect.attempt !== null && "Attempt " + effect.attempt + " · "}{effect.change} · {commit ? <code>{commit.slice(0, 8)}</code> : "Uncommitted"} · {new Date(effect.at).toLocaleString()}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {task && !inWork && <Button size="xs" variant="ghost"
            onClick={() => p.activity({ kind: "assignment", id: task.id })}>View work</Button>}
          {effect.requests.filter((r) => r.review === p.review.review.id).map((r) => {
            const request = requests.get(requestKey(r));
            return <Button key={r.chain + "/" + r.seq} size="choice" variant="ghost" onClick={() => p.chain(r.chain)} data-request-ref={r.chain + "." + r.seq}>
              <span className="line-clamp-2 min-w-0 wrap-anywhere">{request ? request.text + " · " + requestOutcome(request) : "Open request"}</span>
              <ArrowRight aria-hidden />
            </Button>;
          })}
          {commit && <FileHistory progress={p} path={path} commit={commit} />}
          {current && <Button size="xs" variant="ghost" onClick={() => p.file(path)} aria-label={"Current comparison for " + path}>
            Current <ArrowRight aria-hidden />
          </Button>}
        </div>
      </div>
    );
  }}</FilteredList>;
}

export function JournalView({ progress: p }: { progress: Progress }) {
  const { events, effects, error, loading } = p.journal;
  const work = new Map(p.review.coordination?.assignments.map(a => [a.id, a]));
  return <section className="grid min-w-0 gap-4 wrap-anywhere" data-journal>
    <h3 className="text-lg font-semibold">Change journal</h3>
    {loading ? <p role="status">Reading changes…</p> : error ? <p role="alert" className="text-danger">{error}</p> :
      !effects.length && !events.length && <p className="text-fg-muted">No changes recorded yet.</p>}
    {!!effects.length && <section className="grid min-w-0 gap-1">
      <h4 className="font-semibold">File changes · {effects.length}</h4>
      <Effects progress={p} effects={effects} />
    </section>}
    {events.length > 0 && <section className="grid min-w-0 gap-2">
      <h4 className="font-semibold">Coordinator events · {events.length}</h4>
      <FilteredList rows={events} name="events" label="event or detail" match={(event, filter) =>
        (event.kind.replaceAll("_", " ") + " " + JSON.stringify(event.detail)).toLowerCase().includes(filter)}>{(event) => {
        const assignment = event.assignment === null ? undefined : work.get(event.assignment);
        return (
          <details key={event.seq} className="min-w-0 border-t border-border pt-2 text-xs">
            <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
              {event.kind.replaceAll("_", " ")}{event.attempt !== null && " · Attempt " + event.attempt}
              <span className="text-fg-muted"> · {new Date(event.at).toLocaleString()}</span>
            </summary>
            {assignment ? <Button variant="ghost" size="choice" onClick={() => p.activity({ kind: "assignment", id: assignment.id })}>
              <span className="line-clamp-2 min-w-0 wrap-anywhere">Round {assignment.round} · {workSummary(p.review, assignment)}</span><ArrowRight aria-hidden />
            </Button> : event.assignment !== null && <p>Assignment {event.assignment}</p>}
            {event.operation !== null && <p>Operation {event.operation}</p>}
            <pre className="pt-2 whitespace-pre-wrap">{JSON.stringify(event.detail, null, 2)}</pre>
          </details>
        );
      }}</FilteredList>
    </section>}
  </section>;
}
