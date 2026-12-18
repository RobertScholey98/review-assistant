import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, CircleAlert, FileClock, SlidersHorizontal } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { AssignmentView, CoordinationAction } from "../../core/coordination/types";
import type { ReviewSession, ReviewView } from "../../core/types";
import { SessionPanel } from "../SessionActivity";
import { JournalView, type Progress } from "./Changes";
import { Assignment } from "./Assignment";
import { CheckoutStatus } from "./Checkout";
import { activityGroups, mayRelease, needsInput, sessionsOf, type Target } from "./model";
import { agentLabel, progressLabel, roles, matchesSession, sessionHeading, sessionTitle } from "./labels";
import { pendingNow, sessionSummary } from "./session";
import { commentLabel, matchesWork, workSummary, workTitle } from "./work";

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

function requestTargets({ requests }: AssignmentView) {
  return requests.length > 2 ? requests.length + " requests" : requests.map(commentLabel).join(" and ");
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
    {session.chain !== undefined && <Button onClick={() => p.chain(session.chain!)}>Open conversation · Comment {session.chain}<ArrowRight aria-hidden /></Button>}
    {doc && p.learn && <Button variant="ghost" size="xs" onClick={() => p.learn?.(doc.n)}>Open Learn document</Button>}
    {anchor?.kind === "review" && <Button variant="ghost" size="xs" onClick={p.overview}>Open overview</Button>}
    {item && <Button variant="ghost" size="xs" onClick={() => p.item(item)}>Open item</Button>}
    {assignment && <Button variant="ghost" size="choice" onClick={() => p.activity({ kind: "assignment", id: assignment.id })} data-session-work>
      <span className="min-w-0 wrap-anywhere">{pendingNow(session) ? "Open requested work" : workTitle(p.review, assignment)}
        <span className="font-normal text-fg-muted"> · Round {assignment.round} · {requestTargets(assignment)}</span>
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
  const { agent, agentSetup } = review;
  const problem = agentSetup?.retry?.blocked ?? agentSetup?.blocked ?? agentSetup?.retry?.reason;
  const action = agentSetup?.blocked ? "View settings" : agentSetup?.retry ? "Review agent settings" : "Change agent";
  const label = agent ? agentLabel(agent) : "Check agent settings";
  return <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs wrap-anywhere">
    {standalone && <p className="min-w-0 grow basis-path text-fg-muted">No sessions yet. {agent && label}</p>}
    <Hint side="top" label={["For new sessions", label, agent?.model, problem && progressLabel(review, problem)].filter(Boolean).join(" · ")}>
      <Button variant="ghost" onClick={p.changeAgent} data-change-agent aria-description="For new sessions">
        <SlidersHorizontal aria-hidden />{action}
      </Button>
    </Hint>
  </div>;
}

export function Activity({ progress: p, selected, turn, refreshView, children }: {
  progress: Progress; selected?: Target; turn: number; refreshView?: () => void; children?: ReactNode;
}) {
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
  const [browsing, setBrowsing] = useState(false);
  const filter = query.trim().toLowerCase();
  const visibleSessions = workOnly ? [] : sessions.filter(s => matchesSession(review, s, filter));
  const visibleWork = assignments.filter(a => matchesWork(review, a, filter));
  const groups = activityGroups(review, visibleSessions, visibleWork);
  const urgent = groups.waiting.length + releases.length + groups.urgent.length;
  const all = filter || workOnly ? activityGroups(review, sessions, assignments) : groups;
  const waiting = all.waiting.length + all.urgent.length + releases.length;
  const viewport = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const key = JSON.stringify(target);
  const activeKey = useRef(key);

  function showDetails() {
    setBrowsing(false);
    viewport.current?.scrollTo(0, 0);
    details.current?.focus({ preventScroll: true });
  }

  // Give the list a full viewport when explicitly browsing. Narrowing a search
  // then leaves the input in place, even with only one matching session.
  useLayoutEffect(() => {
    if (!browsing) return;
    nav.current?.querySelector<HTMLInputElement>("[data-activity-filter]")?.focus({ preventScroll: true });
    nav.current?.scrollIntoView({ block: "start" });
  }, [browsing]);

  useLayoutEffect(() => {
    activeKey.current = key;
    setBrowsing(false);
    const current = nav.current?.querySelector('[data-activity-list] [aria-pressed="true"]');
    if (!current) {
      setQuery("");
      setWorkOnly(false);
    }
    viewport.current?.scrollTo(0, 0);
    if (nav.current?.contains(document.activeElement) || (selected && document.activeElement === document.body))
      details.current?.focus({ preventScroll: true });
    setError("");
    setNotice("");
  }, [key]);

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

  function choose(next: Target) {
    if (JSON.stringify(next) === key) showDetails();
    else p.activity(next);
  }

  function sessionRow(s: ReviewSession) {
    const warning = s.last ? s.last.state === "unconfirmed" : s.error || s.status === "unknown" || s.status === "unreachable";
    return <Button key={s.key} variant="ghost" size="choice" aria-pressed={session?.key === s.key}
      onClick={() => choose({ kind: "session", key: s.key })} data-activity-session={s.key}>
      <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{s.chain && "Comment " + s.chain + " · "}{sessionTitle(review, s)}</span>
      <span className={warning ? "max-w-1/2 text-right text-xs text-warning" : "max-w-1/2 text-right text-xs font-normal text-fg-muted"}>
        {roles[s.role]} · {unavailable === s.key && pendingNow(s) ? "Input unconfirmed" : sessionSummary(s)}
      </span>
    </Button>;
  }

  function workRow(a: typeof assignments[number]) {
    const conflict = a.hold?.kind === "conflict";
    return <Button key={a.id} variant="ghost" size="choice" aria-pressed={assignment?.id === a.id}
      onClick={() => choose({ kind: "assignment", id: a.id })} data-activity-assignment={a.id}>
      <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{conflict ? workTitle(review, a) : workSummary(review, a)}</span>
      <span className="max-w-1/2 text-right text-xs font-normal text-fg-muted">
        Round {a.round} · {conflict ? requestTargets(a) : workTitle(review, a)}
      </span>
    </Button>;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm" data-review-activity>
      <div ref={viewport} className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-canvas/50">
        <div ref={details} key={key} role="region" className="min-w-0 bg-card p-4 only:h-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} aria-label="Activity details">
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
        {!journalOnly && <nav ref={nav} data-browsing={browsing || undefined} aria-label="Review activity" onKeyDown={(e) => {
          const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-activity-list] button"));
          const target = e.target as HTMLElement;
          if (target.matches("[data-activity-filter], [data-open-journal]") && e.key === "ArrowDown" && rows[0]) {
            e.preventDefault();
            rows[0].focus();
            return;
          }
          if (target.matches("[data-open-journal]") && e.key === "ArrowRight") {
            e.preventDefault();
            showDetails();
            return;
          }
          const index = rows.indexOf(target as HTMLButtonElement);
          if (index < 0) return;
          const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 :
            e.key === "ArrowDown" ? index + 1 : e.key === "ArrowUp" ? index - 1 : undefined;
          if (next !== undefined) {
            e.preventDefault();
            rows[next]?.focus();
          } else if (e.key === "ArrowRight" || (e.key === "Enter" && rows[index]?.getAttribute("aria-pressed") === "true")) {
            e.preventDefault();
            showDetails();
          }
        }} className="flex min-w-0 flex-col gap-2 border-t border-border p-4 focus-within:min-h-full data-browsing:min-h-full">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-fg-muted">
            <Input className="min-w-0 grow basis-path text-fg" type="search" placeholder={workOnly ? "Filter work" : "Filter activity or model"}
              aria-label="Filter sessions and work" value={query} onChange={e => setQuery(e.target.value)} data-activity-filter />
            {!!assignments.length && <Button aria-label="Show requested work only" aria-pressed={workOnly} onClick={() => setWorkOnly(!workOnly)}>Work</Button>}
            <Button variant="ghost" data-open-journal aria-pressed={target.kind === "journal"}
              onClick={() => choose({ kind: "journal" })}><FileClock aria-hidden />Change journal</Button>
            <AgentSettings progress={p} />
          </div>
          <div className="flex min-w-0 flex-col gap-0.5" data-activity-list>
            {urgent > 0 && <h3 className="flex items-center gap-1 px-1.5 pb-1 text-xs font-semibold text-warning">
              <CircleAlert aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0">Needs your attention</span><span className="ml-auto tabular-nums">{urgent}</span>
            </h3>}
            {groups.waiting.map(sessionRow)}
            {releases.map((lease) => <Button key={lease.holder.id} variant="ghost" size="choice" aria-pressed={release === lease}
              data-activity-release={lease.holder.id} onClick={() => choose({ kind: "release", operation: lease.holder.id })}>
              <span className="min-w-0 wrap-anywhere">Check session
                <code className="line-clamp-2 text-xs text-fg-muted group-aria-pressed/button:text-fg">{lease.checkout}</code>
              </span>
            </Button>)}
            {groups.urgent.map(workRow)}
            {!visibleSessions.length && !visibleWork.length && filter && <p role="status" className="px-2 text-xs text-fg-muted">No matches</p>}
            {!!groups.sessions.length && <h3 className="px-2 pt-1 text-xs font-semibold text-fg-muted">Sessions · {groups.sessions.length}</h3>}
            {groups.sessions.map(sessionRow)}
            {!sessions.length && !workOnly && review.privateRuntime && <p className="px-2 py-1 text-xs text-fg-muted">No sessions yet.</p>}
            {!!groups.work.length && <h3 className="px-2 pt-1 text-xs font-semibold text-fg-muted">Requested work · {groups.work.length}</h3>}
            {groups.work.map(workRow)}
          </div>
        </nav>}
      </div>
      {journalOnly && <div className="px-4 pb-3"><AgentSettings progress={p} standalone /></div>}
      <div data-slot="dialog-footer" className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border px-3 py-1.5 text-fg-muted">
        {!journalOnly && <Button variant="ghost" onClick={browsing ? showDetails : () => setBrowsing(true)}>
          {browsing ? <><ArrowUp aria-hidden />Back to details</> : <>
            Sessions &amp; work {waiting > 0 && <span className="text-warning">· {waiting} waiting</span>} <ArrowDown aria-hidden />
          </>}
        </Button>}
        <div className="ml-auto min-w-0">{children}</div>
      </div>
    </div>
  );
}
