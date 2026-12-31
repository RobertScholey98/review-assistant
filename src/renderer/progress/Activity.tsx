import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUp, CircleAlert, FileClock, Search, SlidersHorizontal } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { Segmented } from "@/components/ui/segmented";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { CoordinationAction } from "../../core/coordination/types";
import type { ReviewSession, ReviewView } from "../../core/types";
import { SessionPanel } from "../SessionActivity";
import { JournalView, type Progress } from "./Changes";
import { Assignment } from "./Assignment";
import { CheckoutStatus } from "./Checkout";
import { activityGroups, activityWaiting, mayRelease, needsInput, sessionsOf, type Target } from "./model";
import { agentLabel, progressLabel, roles, matchesSession, sessionHeading, sessionTitle, sessionWork } from "./labels";
import { pendingNow, sessionSummary } from "./session";
import { matchesWork, requestTargets, workFocus, workSummary, workTitle } from "./work";
import { notMade } from "../closing";
import { madeLine } from "../notice";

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

function RowMark({ current }: { current: boolean }) {
  return current ? <ArrowUp className="size-3.5 text-accent" aria-hidden /> : <ArrowRight className="size-3.5 text-fg-muted" aria-hidden />;
}

function Origin({ progress: p, session }: { progress: Progress; session: ReviewSession }) {
  const doc = p.review.learning?.find((doc) => doc.n === session.learn);
  const anchor = doc?.source.about;
  const scope = p.review.threads.find((t) => t.n === session.thread)?.scope;
  const item = anchor && anchor.kind !== "review" ? anchor.item : scope?.kind === "item" ? scope.item : undefined;
  const assignment = sessionWork(p.review, session);
  const workLabel = assignment && workTitle(p.review, assignment);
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
      <span className="min-w-0 wrap-anywhere">{pendingNow(session) || workLabel === "Finished" ? "Open requested work" : workLabel}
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

  if (!p.changeAgent || review.review.settledAt !== null) return standalone && <p className="p-4 text-xs text-fg-muted">No sessions yet.</p>;
  const { agent, agentSetup } = review;
  const problem = agentSetup?.retry?.blocked ?? agentSetup?.blocked ?? agentSetup?.retry?.reason;
  const adjustable = review.sessions?.some(s => s.approvals);
  const action = adjustable ? "Writer settings" : agentSetup?.blocked ? "View settings" : agentSetup?.retry ? "Review agent settings" : "Change agent";
  const label = agent ? agentLabel(agent) : "Check agent settings";
  return <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs wrap-anywhere">
    {standalone && <p className="min-w-0 grow basis-path text-fg-muted">No sessions yet. {agent && label}</p>}
    <Hint side="top" label={adjustable ? "Change permissions for this run" : ["For new sessions", label, agent?.model, problem && progressLabel(problem)].filter(Boolean).join(" · ")}>
      <Button variant="ghost" onClick={p.changeAgent} data-change-agent aria-description={adjustable ? "For this run" : "For new sessions"}>
        <SlidersHorizontal aria-hidden />{action}
      </Button>
    </Hint>
  </div>;
}

export function Activity({ progress: p, selected, turn, refreshView, children }: {
  progress: Progress; selected?: Target; turn: number; refreshView?: () => void; children?: ReactNode;
}) {
  const { review, api } = p;
  // Writer details can open during launch, before there is a session to select.
  // Wait for that initial destination without moving a later manual selection.
  const [initial, setInitial] = useState(() => firstTarget(review));
  const awaitingWriter = !selected && initial.kind === "journal" && !review.items.length;
  const target = selected ?? (awaitingWriter ? firstTarget(review) : initial);
  useLayoutEffect(() => {
    if (awaitingWriter && target.kind !== "journal") setInitial(target);
  }, [awaitingWriter, target]);
  const sessions = sessionsOf(review);
  const releases = review.coordination?.leases.filter((l) => mayRelease(review, l)) ?? [];
  const release = target.kind === "release" ? releases.find((l) => l.holder.id === target.operation) : undefined;
  const assignments = review.coordination?.assignments.toReversed() ?? [];
  const session = target.kind === "session" ? sessions.find((s) => s.key === target.key) : undefined;
  const assignment = target.kind === "assignment" ? assignments.find((a) => a.id === target.id) : undefined;
  const journal = target.kind === "journal";
  const journalOnly = journal && !sessions.length && !assignments.length && !releases.length;
  const [unavailable, setUnavailable] = useState<string>();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"sessions" | "work">("sessions");
  const [browsing, setBrowsing] = useState<"search" | "decisions" | null>(null);
  const all = activityGroups(review, sessions, assignments);
  const waiting = activityWaiting(review, all);
  // Keep the query when returning from search, but never leave a decision hidden
  // by that search once the filter is out of sight.
  const compact = browsing !== "search";
  const filter = compact ? "" : query.trim().toLowerCase();
  const workOnly = !compact && assignments.length > 0 && (!sessions.length || scope === "work");
  const groups = compact ? all : activityGroups(review,
    workOnly ? [] : sessions.filter(s => {
      const work = sessionWork(review, s);
      return matchesSession(review, s, filter) || (work && matchesWork(review, work, filter));
    }),
    workOnly ? assignments.filter(a => matchesWork(review, a, filter)) : []);
  const urgent = groups.waiting.length + releases.length + groups.urgent.length;
  const showScope = !compact && !!sessions.length && !!assignments.length;
  // In the detail view, keep other active sessions and the selected destination
  // reachable. Completed work and its runs share one history browser.
  const otherSessions = groups.sessions.filter(s => !compact || session === s ||
    s.last?.state !== "finished" || (!waiting && !sessionWork(review, s)));
  const otherWork = groups.work.filter(a => !compact || assignment === a || (
    a.state !== "done" && a.state !== "cancelled" && !groups.waiting.some(s =>
      s.thread != null && a.attempts.at(-1)?.thread === s.thread)));
  const viewport = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const key = JSON.stringify(target);
  const activeKey = useRef(key);
  const returnScroll = useRef<number | null>(null);

  function browse(mode: "search" | "decisions") {
    if (!browsing) returnScroll.current = viewport.current?.scrollTop ?? 0;
    setBrowsing(mode);
  }

  function focusDetails(top: number) {
    viewport.current?.scrollTo(0, top);
    details.current?.focus({ preventScroll: true });
  }

  function showDetails() {
    if (!browsing) return focusDetails(0);
    returnScroll.current = 0;
    setBrowsing(null);
  }

  // Keep the detail mounted so an unsent answer or journal filter survives
  // browsing. A refresh can resolve the last decision while the list is open.
  useLayoutEffect(() => {
    if (browsing === "decisions" && !waiting) setBrowsing("search");
  }, [browsing, waiting]);

  useLayoutEffect(() => {
    if (!browsing) {
      if (returnScroll.current !== null) {
        focusDetails(returnScroll.current);
        returnScroll.current = null;
      }
      return;
    }
    const first = browsing === "search" ? nav.current?.querySelector<HTMLInputElement>("[data-activity-filter]") :
      nav.current?.querySelector<HTMLButtonElement>('[data-activity-decision][aria-pressed="false"]') ??
      nav.current?.querySelector<HTMLButtonElement>("[data-activity-decision]");
    viewport.current?.scrollTo(0, 0);
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "nearest" });
  }, [browsing]);

  useLayoutEffect(() => {
    if (activeKey.current === key) return;
    activeKey.current = key;
    showDetails();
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
      const refused = notMade(r);
      if (refused) setError(progressLabel(refused.message));
      // Made all the same when there is no answer to show. The refresh below reads the review again.
      else setNotice(!r.ok ? madeLine(r.error) : action.kind === "check" ? "Checked the writer and checkout." : "Work updated.");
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
    const work = sessionWork(review, s);
    const pending = pendingNow(s) > 0;
    const current = !browsing && session === s;
    const showOrigins = !current || groups.waiting.length > 1 || work?.requests.some(r => r.seq > 1);
    const warning = s.last ? s.last.state === "unconfirmed" : s.error || s.status === "unknown" || s.status === "unreachable";
    return <Button key={s.key} variant="ghost" size="choice" aria-pressed={session?.key === s.key}
      onClick={() => choose({ kind: "session", key: s.key })} data-activity-session={s.key} data-activity-decision={pending || undefined}>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="line-clamp-2">{s.chain && "Comment " + s.chain + " · "}{sessionTitle(review, s)}</span>
        {work && showOrigins && <span className="block text-xs font-normal text-fg-muted">Round {work.round} · {requestTargets(work)}</span>}
      </span>
      {(!current || pending || warning || s.last?.connection !== "connected") && <span className={warning ? "max-w-1/2 text-right text-xs text-warning" : "max-w-1/2 text-right text-xs font-normal text-fg-muted"}>
        {roles[s.role]} · {unavailable === s.key && pending && s.last?.activity !== "unsupported" ? "Input unconfirmed" : sessionSummary(s)}
      </span>}
      {(pending || current) && <RowMark current={current} />}
    </Button>;
  }

  function workRow(a: typeof assignments[number], decision: boolean) {
    const conflict = a.hold?.kind === "conflict";
    const focus = workFocus(review, a);
    const refs = "Round " + a.round + " · " + requestTargets(a, focus);
    return <Button key={a.id} variant="ghost" size="choice" aria-pressed={assignment?.id === a.id}
      onClick={() => choose({ kind: "assignment", id: a.id })} data-activity-assignment={a.id} data-activity-decision={decision || undefined}>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="line-clamp-2">{conflict ? "Resolve conflicting requests" : workSummary(review, a, focus)}</span>
        {!conflict && <span className="block text-xs font-normal text-fg-muted">{refs}</span>}
      </span>
      {(conflict || browsing || assignment !== a) &&
        <span className="max-w-1/2 text-right text-xs font-normal text-fg-muted">{conflict ? refs : workTitle(review, a)}</span>}
      {decision && <RowMark current={!browsing && assignment === a} />}
    </Button>;
  }

  const tools = (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-fg-muted last:border-t last:border-border last:pt-2">
      {compact ? waiting > 0 && <Button variant="ghost" className="mr-auto" onClick={() => browse("search")}>
        <Search aria-hidden />All sessions &amp; work
      </Button> : <>
        <Input className="min-w-0 grow basis-path text-fg" type="search" placeholder={workOnly ? "Filter work" : "Filter activity or model"}
          aria-label={workOnly ? "Filter requested work" : "Filter sessions and work"} value={query} onChange={e => setQuery(e.target.value)} data-activity-filter />
        {showScope && <Segmented aria-label="Browse activity" fit="content" value={scope}
          onValueChange={setScope} options={[{ value: "sessions", label: "Sessions" }, { value: "work", label: "Work" }]} />}
      </>}
      {!journal && <Button variant="ghost" data-open-journal
        onClick={() => choose({ kind: "journal" })}><FileClock aria-hidden />Change journal</Button>}
      <AgentSettings progress={p} />
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm" data-review-activity>
      <div ref={viewport} className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-canvas/50">
        <div ref={details} key={key} hidden={!!browsing} role="region" className="min-w-0 bg-card p-4 only:min-h-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} aria-label="Writer details">
          {error && <p role="alert" className="mb-3 text-danger wrap-anywhere">{error}</p>}
          {(busy || notice) && <p role="status" className="mb-3 text-fg-muted">{busy ? "Updating work…" : notice}</p>}
          {journal ? <JournalView progress={p} /> : target.kind === "release" ? (
            <div className="grid min-w-0 gap-3 wrap-anywhere">
              <h3 className="text-lg font-semibold tracking-tight">Check the session holding the checkout</h3>
              {release ? <CheckoutStatus key={release.since} lease={release} progress={p} />
                : <p role="status">This session no longer needs confirmation. Choose another session to see current work.</p>}
            </div>
          ) : assignment ?
            <Assignment progress={p} assignment={assignment} sessions={sessions} busy={busy} submit={submit} /> :
            session && api ? <>
              {session.error && !session.last && <p className="mb-2 text-warning wrap-anywhere">{progressLabel(session.error)}</p>}
              <SessionPanel approvals={session.approvals} last={session.last} controls={session.controls} requested={session.agent} title={sessionHeading(review, session)} roleName={roles[session.role]}  api={api} review={review.review.id} target={session.thread ?? session.key}
                stamp={JSON.stringify([turn, session.approvals?.token, session.at, session.status, session.pending, session.last?.connection, session.last?.activity, session.last?.state, session.last?.run?.id, session.last?.run?.status, session.last?.pending])}
                onRead={(ok) => {
                  setUnavailable(ok ? undefined : session.key);
                  // Connection-only changes need a view read, not another activity refresh.
                  if (session.last && (!ok || session.last.connection !== "connected")) refreshView?.();
                }}
                onRefresh={p.refresh} origin={<Origin progress={p} session={session} />} />
            </> : <p role="status">This activity is unavailable. Refresh to check again.</p>}
        </div>
        {(!journal || browsing) && <nav ref={nav} data-browsing={browsing ? true : undefined} aria-label="Review work" onKeyDown={(e) => {
          const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-activity-list] button[aria-pressed]"));
          const target = e.target as HTMLElement;
          if (target.matches("[data-activity-filter], [data-open-journal]") && e.key === "ArrowDown" && rows[0]) {
            e.preventDefault();
            rows[0].focus();
            return;
          }
          if (target.matches("[data-open-journal]") && e.key === "ArrowRight") {
            e.preventDefault();
            choose({ kind: "journal" });
            return;
          }
          const index = rows.indexOf(target as HTMLButtonElement);
          if (index < 0) return;
          const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 :
            e.key === "ArrowDown" ? index + 1 : e.key === "ArrowUp" ? index - 1 : undefined;
          if (next !== undefined) {
            e.preventDefault();
            rows[next]?.focus();
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            rows[index]?.click();
          }
        }} className="flex min-w-0 flex-col gap-2 border-t border-border p-4 data-browsing:border-t-0">
          {!compact && tools}
          <div className="flex min-w-0 flex-col gap-0.5" data-activity-list>
            {waiting > 0 && <h3 className="flex items-center gap-1.5 px-2 pb-1 font-semibold text-warning">
              <CircleAlert aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0">Needs your attention · {waiting}</span>
              {urgent !== waiting && <Button variant="ghost" size="xs" onClick={() => browse("decisions")}>Show all decisions</Button>}
            </h3>}
            {groups.waiting.map(sessionRow)}
            {releases.map((lease) => <Button key={lease.holder.id} variant="ghost" size="choice" aria-pressed={release === lease}
              data-activity-release={lease.holder.id} data-activity-decision onClick={() => choose({ kind: "release", operation: lease.holder.id })}>
              <span className="min-w-0 flex-1 wrap-anywhere">Check session
                <code className="line-clamp-2 text-xs text-fg-muted group-aria-pressed/button:text-fg">{lease.checkout}</code>
              </span>
              <RowMark current={!browsing && release === lease} />
            </Button>)}
            {groups.urgent.map(a => workRow(a, true))}
            {!groups.waiting.length && !groups.urgent.length && !otherSessions.length && !otherWork.length && filter && <p role="status" className="px-2 text-xs text-fg-muted">No matches</p>}
            {!!otherSessions.length && (!showScope || waiting > 0) && <h3 className="px-2 pt-1 text-xs font-semibold text-fg-muted">Sessions{otherSessions.length === groups.sessions.length && " · " + otherSessions.length}</h3>}
            {otherSessions.map(sessionRow)}
            {!sessions.length && !workOnly && <p className="px-2 py-1 text-xs text-fg-muted">No sessions yet.</p>}
            {!!otherWork.length && (!showScope || waiting > 0) && <h3 className="px-2 pt-1 text-xs font-semibold text-fg-muted">Requested work{otherWork.length === groups.work.length && " · " + otherWork.length}</h3>}
            {otherWork.map(a => workRow(a, false))}
          </div>
          {compact && tools}
        </nav>}
      </div>
      {journalOnly && !browsing && <div className="px-4 pb-3"><AgentSettings progress={p} standalone /></div>}
      <div data-slot="dialog-footer" className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border px-3 py-1.5 text-fg-muted">
        {(!journalOnly || browsing) && <Button variant="ghost" onClick={browsing ? () => setBrowsing(null) : () => browse(waiting ? "decisions" : "search")}>
          {browsing ? <><ArrowLeft aria-hidden />{journal ? "Back to journal" : "Back to details"}</> :
            waiting ? <><CircleAlert className="text-warning" aria-hidden />Decisions · {waiting}</> :
              <><Search aria-hidden />Sessions &amp; work</>}
        </Button>}
        <div className="ml-auto min-w-0">{children}</div>
      </div>
    </div>
  );
}
