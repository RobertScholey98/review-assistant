import { useEffect, useRef, useState } from "react";
import { FileClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CoordinationAction } from "../../core/coordination/types";
import type { ReviewSession, ReviewView } from "../../core/types";
import { SessionPanel } from "../SessionActivity";
import { JournalView, type Progress } from "./Changes";
import { Assignment } from "./Assignment";
import { needsInput, sessionsOf, type Target } from "./model";

const roles: Record<ReviewSession["role"], string> = {
  writer: "Writer", fix: "Fix", question: "Question", learn: "Learn", suggest: "Suggestions", summary: "Summary", other: "Session",
};

function firstTarget(review: ReviewView): Target {
  const first = sessionsOf(review)[0];
  const assignments = review.coordination?.assignments ?? [];
  const urgent = assignments.find((a) => needsInput(a, review.coordination?.writers[a.id]));
  if (first?.pending) return { kind: "session", key: first.key };
  if (urgent) return { kind: "assignment", id: urgent.id };
  if (first) return { kind: "session", key: first.key };
  const last = assignments.at(-1);
  return last ? { kind: "assignment", id: last.id } : { kind: "journal" };
}

function Origin({ progress: p, session }: { progress: Progress; session: ReviewSession }) {
  const doc = p.review.learning?.find((doc) => doc.n === session.learn);
  const anchor = doc?.source.about;
  const scope = p.review.threads.find((t) => t.n === session.thread)?.scope;
  const item = anchor && anchor.kind !== "review" ? anchor.item : scope?.kind === "item" ? scope.item : undefined;
  const assignment = p.review.coordination?.assignments.findLast((a) => a.attempts.some((t) => t.thread === session.thread));
  return <div className="flex flex-wrap gap-1">
    {session.chain !== undefined && <Button variant="ghost" size="xs" onClick={() => p.chain(session.chain!)}>Open conversation {session.chain}</Button>}
    {doc && p.learn && <Button variant="ghost" size="xs" onClick={() => p.learn?.(doc.n)}>Open Learn document</Button>}
    {anchor?.kind === "review" && <Button variant="ghost" size="xs" onClick={p.overview}>Open overview</Button>}
    {item && <Button variant="ghost" size="xs" onClick={() => p.item(item)}>Open item</Button>}
    {assignment && <Button variant="ghost" size="xs" onClick={() => p.activity({ kind: "assignment", id: assignment.id })}>Assignment {assignment.id}</Button>}
  </div>;
}

export function Activity({ progress: p, selected, turn }: { progress: Progress; selected?: Target; turn: number }) {
  const { review, api } = p;
  const [initial] = useState(() => firstTarget(review));
  const target = selected ?? initial;
  const sessions = sessionsOf(review);
  const assignments = review.coordination?.assignments.toReversed() ?? [];
  const session = target.kind === "session" ? sessions.find((s) => s.key === target.key) : undefined;
  const assignment = target.kind === "assignment" ? assignments.find((a) => a.id === target.id) : undefined;
  const nav = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const key = JSON.stringify(target);
  useEffect(() => {
    const current = nav.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    current?.scrollIntoView({ block: "nearest" });
    if (document.activeElement === document.body) current?.focus();
    setError("");
    setNotice("");
  }, [key]);

  async function submit(action: CoordinationAction) {
    if (!api || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const r = await api.coordinate(review.review.id, action);
      if (r.ok) setNotice(action.kind === "check" ? "Checked the writer and checkout." : "Assignment updated.");
      else setError(r.error.message);
    } catch {
      setError("Couldn’t confirm the change. Check the assignment before trying again.");
    } finally {
      pending.current = false;
      setBusy(false);
      p.refresh();
    }
  }

  return (
    <div className="flex min-h-0 flex-1 text-sm" data-review-activity>
      <nav ref={nav} aria-label="Review activity" className="flex w-1/3 max-w-inspector shrink-0 flex-col gap-1 overflow-auto border-r border-border bg-app p-2">
        <Button variant="ghost" size="choice" aria-pressed={target.kind === "journal"} data-open-journal
          onClick={() => p.activity({ kind: "journal" })}><FileClock aria-hidden />Change journal</Button>
        {!!sessions.length && <h3 className="px-2 pt-3 text-xs font-semibold text-fg-muted">Sessions · {sessions.length}</h3>}
        {sessions.map((s) => (
          <Button key={s.key} variant="ghost" size="choice" aria-pressed={session?.key === s.key}
            onClick={() => p.activity({ kind: "session", key: s.key })} data-activity-session={s.key}>
            <span className="grid min-w-0 gap-0.5 wrap-anywhere">
              <span className="line-clamp-2">{s.title}</span>
              <span className={s.pending || s.error ? "text-xs text-warning" : "text-xs font-normal text-fg-muted"}>
                {roles[s.role]} · {s.pending ? s.pending + " waiting for input" : s.status}
              </span>
            </span>
          </Button>
        ))}
        {!sessions.length && review.privateRuntime && <p className="px-2 py-1 text-xs text-fg-muted">No sessions yet.</p>}
        {!!assignments.length && <h3 className="px-2 pt-3 text-xs font-semibold text-fg-muted">Assignments · {assignments.length}</h3>}
        {assignments.map((a) => <Button key={a.id} variant="ghost" size="choice" aria-pressed={assignment?.id === a.id}
          onClick={() => p.activity({ kind: "assignment", id: a.id })} data-activity-assignment={a.id}>
          <span className="grid min-w-0 gap-0.5 wrap-anywhere">
            <span className={needsInput(a, review.coordination?.writers[a.id]) ? "text-warning" : undefined}>
              Assignment {a.id} · {a.hold?.kind ?? a.state}
            </span>
            <span className="line-clamp-2 text-xs font-normal text-fg-muted">{a.requests[0]?.text ?? a.grouping}</span>
          </span>
        </Button>)}
      </nav>
      <div key={key} className="min-w-0 flex-1 overflow-auto p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} aria-label="Activity details">
        {error && <p role="alert" className="mb-3 text-danger wrap-anywhere">{error}</p>}
        {(busy || notice) && <p role="status" className="mb-3 text-fg-muted">{busy ? "Updating assignment…" : notice}</p>}
        {target.kind === "journal" ? <JournalView progress={p} /> : assignment ?
          <Assignment progress={p} assignment={assignment} sessions={sessions} busy={busy} submit={submit} /> :
          session && api ? <>
            {session.error && <p className="mb-2 text-warning wrap-anywhere">{session.error}</p>}
            <SessionPanel requested={session.agent} title={session.title} api={api} review={review.review.id} target={session.thread ?? session.key}
              stamp={JSON.stringify([turn, session.at, session.status, session.pending])}
              onRefresh={p.refresh} origin={<Origin progress={p} session={session} />} />
          </> : <p role="status">This activity is unavailable. Refresh to check again.</p>}
      </div>
    </div>
  );
}
