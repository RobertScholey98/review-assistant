import { useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, CircleAlert, FileClock, SlidersHorizontal } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { CoordinationAction } from "../../core/coordination/types";
import type { ReviewSession, ReviewView } from "../../core/types";
import { SessionPanel } from "../SessionActivity";
import { JournalView, type Progress } from "./Changes";
import { Assignment } from "./Assignment";
import { CheckoutStatus } from "./Checkout";
import { activityGroups, mayRelease, needsInput, sessionsOf, type Target } from "./model";
import { agentLabel, progressLabel, roles, sessionHeading, sessionStatus, sessionTitle } from "./labels";
import { pendingNow, sessionSummary } from "./session";
import { matchesWork, workSummary, workTitle } from "./work";

function firstTarget(review: ReviewView): Target {
  const first = sessionsOf(review)[0];
  const assignments = review.coordination?.assignments ?? [];
  const urgent = assignments.find((a) => needsInput(a, review.coordination?.writers[a.id]));
  if (first && pendingNow(first)) return { kind: "session", key: first.key };
  const release = review.coordination?.leases.find((l) => mayRelease(review, l));
  if (release) return { kind: "release", operation: release.holder.id };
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
  const assignment = session.thread == null ? undefined : p.review.coordination?.assignments.findLast((a) => a.attempts.some((t) => t.thread === session.thread));
  const lease = p.review.attention?.find(e => e.target?.kind === "release" && e.target.sessionKey === session.key)?.target;
  return <div className="flex min-w-0 flex-wrap gap-1 empty:hidden">
    {session.status === "unknown" && session.last?.state !== "finished" && <p className="w-full text-warning">{session.role === "question"
      ? "The answer couldn’t be retrieved. Check recent messages and the conversation before asking again."
      : "The run’s outcome is unconfirmed. Refresh to check before retrying."}</p>}
    {lease?.kind === "release" && <Button size="choice" onClick={() => p.activity({ kind: "release", operation: lease.operation })}>
      Check whether this checkout can be released
    </Button>}
    {session.chain !== undefined && <Button onClick={() => p.chain(session.chain!)}>Open conversation<ArrowRight aria-hidden /></Button>}
    {doc && p.learn && <Button variant="ghost" size="xs" onClick={() => p.learn?.(doc.n)}>Open Learn document</Button>}
    {anchor?.kind === "review" && <Button variant="ghost" size="xs" onClick={p.overview}>Open overview</Button>}
    {item && <Button variant="ghost" size="xs" onClick={() => p.item(item)}>Open item</Button>}
    {assignment && <Button variant="ghost" size="choice" onClick={() => p.activity({ kind: "assignment", id: assignment.id })} data-session-work>
      <span className="min-w-0 wrap-anywhere">{pendingNow(session) ? "Open requested work" : workTitle(p.review, assignment)}
        {assignment.state === "working" && !pendingNow(session) && <span className="block text-xs font-normal text-fg-muted">
          Open work to check commits and replies before the checkout is released.
        </span>}
      </span><ArrowRight aria-hidden />
    </Button>}
  </div>;
}

function AgentSettings({ progress: p, standalone = false }: { progress: Progress; standalone?: boolean }) {
  const { review } = p;
  if (!review.privateRuntime) return null;
  if (!p.changeAgent || review.review.settledAt !== null) return standalone && <p className="p-4 text-xs text-fg-muted">No sessions yet.</p>;
  return <div className="grid max-h-meter min-w-0 shrink-0 gap-1 overflow-auto border-t border-border bg-canvas px-3 py-2 text-xs wrap-anywhere @pair:max-h-1/3">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <div className={standalone ? "grid min-w-0 flex-1 basis-path gap-0.5" : "min-w-0"}>
        <p className="font-medium">{standalone ? "No sessions yet." : "New sessions"}</p>
        {standalone && <p className="text-fg-muted">{review.agent ? "New sessions · " + agentLabel(review.agent) : "Check agent settings"}</p>}
      </div>
      <Button size="xs" onClick={p.changeAgent} data-change-agent><SlidersHorizontal aria-hidden />{review.agentSetup?.blocked ? "View settings" : review.agentSetup?.retry ? "Review agent settings" : "Change agent"}</Button>
    </div>
    {!standalone && <p className="text-fg-muted">{review.agent ? agentLabel(review.agent) : "Check agent settings"}</p>}
    {review.agentSetup?.retry && <p className="text-warning">{progressLabel(review, review.agentSetup.retry.blocked ?? review.agentSetup.retry.reason)}</p>}
    {review.agentSetup?.blocked && <p className="text-fg-muted">{progressLabel(review, review.agentSetup.blocked)}</p>}
  </div>;
}

export function Activity({ progress: p, selected, turn, refreshView }: { progress: Progress; selected?: Target; turn: number; refreshView?: () => void }) {
  const { review, api } = p;
  const [initial] = useState(() => firstTarget(review));
  const target = selected ?? initial;
  const sessions = sessionsOf(review);
  const releases = review.coordination?.leases.filter((l) => mayRelease(review, l)) ?? [];
  const release = target.kind === "release" ? releases.find((l) => l.holder.id === target.operation) : undefined;
  const assignments = review.coordination?.assignments.toReversed() ?? [];
  const session = target.kind === "session" ? sessions.find((s) => s.key === target.key) : undefined;
  const assignment = target.kind === "assignment" ? assignments.find((a) => a.id === target.id) : undefined;
  // With only one destination the journal can use the full panel. Filtering
  // the list down to zero must never remove the filter or its keyboard focus.
  const journalOnly = target.kind === "journal" && !sessions.length && !assignments.length && !releases.length;
  const [unavailable, setUnavailable] = useState<string>();
  const [query, setQuery] = useState("");
  const [workOnly, setWorkOnly] = useState(false);
  const filter = query.trim().toLowerCase();
  const visibleSessions = workOnly ? [] : sessions.filter(s => !filter ||
    [sessionHeading(review, s), sessionSummary(s), sessionStatus(s), roles[s.role], s.agent?.model, s.last?.run?.id].some(v => v?.toLowerCase().includes(filter)));
  const visibleWork = assignments.filter(a => matchesWork(review, a, filter));
  const groups = activityGroups(review, visibleSessions, visibleWork);
  const urgent = groups.waiting.length + releases.length + groups.urgent.length;
  const nav = useRef<HTMLElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const key = JSON.stringify(target);
  const activeKey = useRef(key);
  useLayoutEffect(() => {
    activeKey.current = key;
    const current = nav.current?.querySelector<HTMLElement>('[data-activity-list] [aria-pressed="true"]');
    if (!current) {
      setQuery("");
      setWorkOnly(false);
    }
    current?.scrollIntoView({ block: "nearest" });
    if (document.activeElement === document.body || nav.current?.contains(document.activeElement)) details.current?.focus();
    setError("");
    setNotice("");
  }, [key]);

  // The list moves above the details when space is tight. Keep the current row in view
  // without pulling a keyboard user away from the row they are browsing.
  useLayoutEffect(() => {
    const list = nav.current?.querySelector<HTMLElement>("[data-activity-list]");
    if (!list) return;
    const observer = new ResizeObserver(() => {
      if (!nav.current?.contains(document.activeElement)) {
        list.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
      }
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [journalOnly]);

  async function submit(action: CoordinationAction) {
    if (!api || pending.current) return;
    details.current?.focus({ preventScroll: true });
    pending.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const r = await api.coordinate(review.review.id, action);
      if (key !== activeKey.current) return;
      if (r.ok) setNotice(action.kind === "check" ? "Checked the writer and checkout." : "Work updated.");
      else setError(progressLabel(review, r.error.message));
    } catch {
      if (key === activeKey.current) setError("Couldn’t confirm the change. Refresh before trying again.");
    } finally {
      pending.current = false;
      setBusy(false);
      p.refresh();
    }
  }

  function sessionRow(s: ReviewSession) {
    const warning = s.last ? s.last.state === "unconfirmed" : s.error || s.status === "unknown" || s.status === "unreachable";
    return <Button key={s.key} variant="ghost" size="choice" aria-pressed={session?.key === s.key}
      onClick={() => p.activity({ kind: "session", key: s.key })} data-activity-session={s.key}>
      <span className="grid min-w-0 gap-0.5 wrap-anywhere">
        <span className="line-clamp-2">{sessionTitle(review, s)}</span>
        <span className={warning ? "text-xs text-warning group-aria-pressed/button:text-fg" : "text-xs font-normal text-fg-muted group-aria-pressed/button:text-fg"}>
          {roles[s.role]} · {unavailable === s.key && pendingNow(s) ? "Input unconfirmed" : sessionSummary(s)}
        </span>
      </span>
    </Button>;
  }

  function workRow(a: typeof assignments[number]) {
    return <Button key={a.id} variant="ghost" size="choice" aria-pressed={assignment?.id === a.id}
      onClick={() => p.activity({ kind: "assignment", id: a.id })} data-activity-assignment={a.id}>
      <span className="grid min-w-0 gap-0.5 wrap-anywhere">
        <span>{workTitle(review, a)}</span>
        <span className="line-clamp-2 text-xs font-normal text-fg-muted group-aria-pressed/button:text-fg">Round {a.round} · {workSummary(review, a)}</span>
      </span>
    </Button>;
  }

  return (
    <div className={journalOnly ? "flex min-h-0 min-w-0 flex-1 flex-col text-sm" : "flex min-h-0 min-w-0 flex-1 flex-col text-sm @pair:flex-row"} data-review-activity>
      {!journalOnly && <div className="flex min-h-0 min-w-0 shrink-0 flex-col border-b border-border bg-canvas @pair:w-1/3 @pair:max-w-inspector @pair:border-r @pair:border-b-0">
        <nav ref={nav} aria-label="Review activity" onKeyDown={(e) => {
          const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-activity-list] button"));
          const index = rows.indexOf(e.target as HTMLButtonElement);
          if (index < 0) return;
          const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 :
            e.key === "ArrowDown" ? index + 1 : e.key === "ArrowUp" ? index - 1 : undefined;
          if (next !== undefined) {
            e.preventDefault();
            rows[next]?.focus();
          } else if (e.key === "ArrowRight" || (e.key === "Enter" && rows[index]?.getAttribute("aria-pressed") === "true")) {
            e.preventDefault();
            details.current?.focus();
          }
        }} className="flex min-h-0 max-h-meter min-w-0 grow flex-col @pair:max-h-none">
          {(assignments.length > 0 || sessions.length > 5) && <div className="flex min-w-0 items-center gap-1 p-2 pb-1">
            <Input type="search" placeholder={workOnly ? "Filter work" : "Filter activity"} aria-label="Filter sessions and work" value={query}
              onChange={e => setQuery(e.target.value)} data-activity-filter />
            {!!assignments.length && <Button size="xs" aria-label="Show requested work only" aria-pressed={workOnly} onClick={() => setWorkOnly(!workOnly)}>Work</Button>}
          </div>}
          <div className="flex min-h-0 flex-col gap-0.5 overflow-auto overscroll-contain scroll-py-1 p-2" data-activity-list>
            {urgent > 0 && <h3 className="flex items-center gap-1 px-1.5 pb-1 text-xs font-semibold text-warning">
              <CircleAlert aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0">Needs your attention</span><span className="ml-auto tabular-nums">{urgent}</span>
            </h3>}
            {groups.waiting.map(sessionRow)}
            {releases.map((lease) => <Button key={lease.holder.id} variant="ghost" size="choice" aria-pressed={release === lease}
              data-activity-release={lease.holder.id} onClick={() => p.activity({ kind: "release", operation: lease.holder.id })}>
              <span className="min-w-0 wrap-anywhere">Check session
                <code className="line-clamp-2 text-xs text-fg-muted group-aria-pressed/button:text-fg">{lease.checkout}</code>
              </span>
            </Button>)}
            {groups.urgent.map(workRow)}
            {urgent > 0 && <hr className="my-1.5 border-border" />}
            <Button variant="ghost" size="choice" aria-pressed={target.kind === "journal"} data-open-journal
              onClick={() => p.activity({ kind: "journal" })}><FileClock aria-hidden />Change journal</Button>
            {!visibleSessions.length && !visibleWork.length && filter && <p role="status" className="px-2 text-xs text-fg-muted">No matches</p>}
            {!!groups.sessions.length && <h3 className="px-2 pt-3 text-xs font-semibold text-fg-muted">Sessions · {groups.sessions.length}</h3>}
            {groups.sessions.map(sessionRow)}
            {!sessions.length && !workOnly && review.privateRuntime && <p className="px-2 py-1 text-xs text-fg-muted">No sessions yet.</p>}
            {!!groups.work.length && <h3 className="px-2 pt-3 text-xs font-semibold text-fg-muted">Requested work · {groups.work.length}</h3>}
            {groups.work.map(workRow)}
          </div>
        </nav>
        <AgentSettings progress={p} />
      </div>}
      <div ref={details} key={key} role="region" className="min-h-0 min-w-0 flex-1 overflow-auto p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} aria-label="Activity details">
        {error && <p role="alert" className="mb-3 text-danger wrap-anywhere">{error}</p>}
        {(busy || notice) && <p role="status" className="mb-3 text-fg-muted">{busy ? "Updating work…" : notice}</p>}
        {target.kind === "journal" ? <JournalView progress={p} standalone={journalOnly} /> : target.kind === "release" ? (
          <div className="grid min-w-0 gap-3 wrap-anywhere">
            <h3 className="text-lg font-semibold tracking-tight">Check the session holding the checkout</h3>
            {release ? <CheckoutStatus key={release.since} lease={release} progress={p} />
              : <p role="status">This session no longer needs confirmation. Check Status for current work.</p>}
          </div>
        ) : assignment ?
          <Assignment progress={p} assignment={assignment} sessions={sessions} busy={busy} submit={submit} /> :
          session && api ? <>
            {session.error && !session.last && <p className="mb-2 text-warning wrap-anywhere">{progressLabel(review, session.error)}</p>}
            <SessionPanel last={session.last} controls={session.controls} requested={session.agent} title={sessionHeading(review, session)} roleName={roles[session.role]} privateRuntime={review.privateRuntime} api={api} review={review.review.id} target={session.thread ?? session.key}
              stamp={JSON.stringify([turn, session.at, session.status, session.pending, session.last?.connection, session.last?.activity, session.last?.state, session.last?.run?.id, session.last?.run?.status, session.last?.pending])}
              onRead={(ok) => {
                setUnavailable(ok ? undefined : session.key);
                // Connection-only changes need a view read, not another activity refresh.
                if (session.last && (!ok || session.last.connection !== "connected")) refreshView?.();
              }}
              onRefresh={p.refresh} origin={<Origin progress={p} session={session} />} />
          </> : <p role="status">This activity is unavailable. Refresh to check again.</p>}
      </div>
      {journalOnly && <AgentSettings progress={p} standalone />}
    </div>
  );
}
