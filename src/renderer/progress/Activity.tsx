import { useLayoutEffect, useRef, useState } from "react";
import { FileClock, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CoordinationAction } from "../../core/coordination/types";
import type { ReviewSession, ReviewView } from "../../core/types";
import { SessionPanel } from "../SessionActivity";
import { JournalView, type Progress } from "./Changes";
import { Assignment } from "./Assignment";
import { CheckoutStatus } from "./Checkout";
import { mayRelease, needsInput, sessionsOf, type Target } from "./model";
import { agentLabel, progressLabel, roles, sessionStatus, sessionTitle } from "./labels";
import { workSummary, workTitle } from "./work";

function firstTarget(review: ReviewView): Target {
  const first = sessionsOf(review)[0];
  const assignments = review.coordination?.assignments ?? [];
  const urgent = assignments.find((a) => needsInput(a, review.coordination?.writers[a.id]));
  if (first?.pending) return { kind: "session", key: first.key };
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
  return <div className="flex flex-wrap gap-1">
    {session.status === "unknown" && <p className="w-full text-warning">{session.role === "question"
      ? "The answer couldn’t be retrieved. Check recent messages and the conversation before asking again."
      : "The run’s outcome is unconfirmed. Refresh to check before retrying."}</p>}
    {session.status === "unreachable" && <p className="w-full text-warning">Connection lost. Refresh to reconnect. The run may still be active.</p>}
    {session.chain !== undefined && <Button variant="ghost" size="xs" onClick={() => p.chain(session.chain!)}>Open conversation</Button>}
    {doc && p.learn && <Button variant="ghost" size="xs" onClick={() => p.learn?.(doc.n)}>Open Learn document</Button>}
    {anchor?.kind === "review" && <Button variant="ghost" size="xs" onClick={p.overview}>Open overview</Button>}
    {item && <Button variant="ghost" size="xs" onClick={() => p.item(item)}>Open item</Button>}
    {assignment && <Button size="choice" onClick={() => p.activity({ kind: "assignment", id: assignment.id })} data-session-work>
      <span className="min-w-0 wrap-anywhere">{session.pending ? "Open requested work" : workTitle(p.review, assignment)}
        <span className="block text-xs font-normal text-fg-muted">{assignment.state === "working" && !session.pending
          ? "After the run ends, Review Assistant checks commits and replies before releasing the checkout. Open work to check again."
          : "Review requests, changes and next steps"}</span>
      </span>
    </Button>}
  </div>;
}

export function Activity({ progress: p, selected, turn }: { progress: Progress; selected?: Target; turn: number }) {
  const { review, api } = p;
  const [initial] = useState(() => firstTarget(review));
  const target = selected ?? initial;
  const sessions = sessionsOf(review);
  const releases = review.coordination?.leases.filter((l) => mayRelease(review, l)) ?? [];
  const release = target.kind === "release" ? releases.find((l) => l.holder.id === target.operation) : undefined;
  const assignments = review.coordination?.assignments.toReversed() ?? [];
  const session = target.kind === "session" ? sessions.find((s) => s.key === target.key) : undefined;
  const assignment = target.kind === "assignment" ? assignments.find((a) => a.id === target.id) : undefined;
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
    const current = nav.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    current?.scrollIntoView({ block: "nearest" });
    if (document.activeElement === document.body || nav.current?.contains(document.activeElement)) details.current?.focus();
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm" data-review-activity>
      {p.changeAgent && review.privateRuntime && review.review.settledAt === null && <div className="flex min-w-0 items-center justify-end gap-2 border-b border-border px-4 py-2">
        <p className="line-clamp-1 min-w-0 grow text-xs wrap-anywhere @pair:hidden">New sessions{review.agent && " · " + review.agent.model}</p>
        <div className="min-w-0 grow text-xs wrap-anywhere @max-pair:hidden">
          <p className="line-clamp-1">New sessions · {review.agent ? agentLabel(review.agent) : "Check agent settings"}</p>
          {review.agentSetup?.retry && <p className="line-clamp-2 text-warning">{progressLabel(review, review.agentSetup.retry.blocked ?? review.agentSetup.retry.reason)}</p>}
          {review.agentSetup?.blocked && <p className="line-clamp-1 text-fg-muted">{progressLabel(review, review.agentSetup.blocked)}</p>}
        </div>
        <Button onClick={p.changeAgent} data-change-agent><SlidersHorizontal aria-hidden />{review.agentSetup?.retry ? "Review agent settings" : "Change agent"}</Button>
      </div>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @pair:flex-row">
        <nav ref={nav} aria-label="Review activity" onKeyDown={(e) => {
          const rows = Array.from(e.currentTarget.querySelectorAll("button"));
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
        }} className="flex min-h-0 max-h-meter min-w-0 shrink-0 flex-col gap-1 overflow-auto border-b border-border bg-app p-2 @pair:max-h-none @pair:w-1/3 @pair:max-w-inspector @pair:border-r @pair:border-b-0">
          <Button variant="ghost" size="choice" aria-pressed={target.kind === "journal"} data-open-journal
            onClick={() => p.activity({ kind: "journal" })}><FileClock aria-hidden />Change journal</Button>
          {releases.map((lease) => <Button key={lease.holder.id} variant="ghost" size="choice" aria-pressed={release === lease}
            data-activity-release={lease.holder.id} onClick={() => p.activity({ kind: "release", operation: lease.holder.id })}>
            <span className="min-w-0 text-warning wrap-anywhere">Check session
              <code className="block text-xs text-fg-muted">{lease.checkout}</code>
            </span>
          </Button>)}
          {!!sessions.length && <h3 className="px-2 pt-3 text-xs font-semibold text-fg-muted">Sessions · {sessions.length}</h3>}
          {sessions.map((s) => (
            <Button key={s.key} variant="ghost" size="choice" aria-pressed={session?.key === s.key}
              onClick={() => p.activity({ kind: "session", key: s.key })} data-activity-session={s.key}>
              <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                <span className="line-clamp-2">{sessionTitle(review, s)}</span>
                <span className={s.pending || s.error || s.status === "unknown" || s.status === "unreachable" ? "text-xs text-warning" : "text-xs font-normal text-fg-muted"}>
                  {roles[s.role]} · {sessionStatus(s)}
                </span>
              </span>
            </Button>
          ))}
          {!sessions.length && review.privateRuntime && <p className="px-2 py-1 text-xs text-fg-muted">No sessions yet.</p>}
          {!!assignments.length && <h3 className="px-2 pt-3 text-xs font-semibold text-fg-muted">Requested work · {assignments.length}</h3>}
          {assignments.map((a) => <Button key={a.id} variant="ghost" size="choice" aria-pressed={assignment?.id === a.id}
            onClick={() => p.activity({ kind: "assignment", id: a.id })} data-activity-assignment={a.id}>
            <span className="grid min-w-0 gap-0.5 wrap-anywhere">
              <span className={needsInput(a, review.coordination?.writers[a.id]) ? "text-warning" : undefined}>
                {workTitle(review, a)}
              </span>
              <span className="line-clamp-2 text-xs font-normal text-fg-muted">{workSummary(review, a)}</span>
            </span>
          </Button>)}
        </nav>
        <div ref={details} key={key} role="region" className="min-h-0 min-w-0 flex-1 overflow-auto p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" tabIndex={0} aria-label="Activity details">
          {error && <p role="alert" className="mb-3 text-danger wrap-anywhere">{error}</p>}
          {(busy || notice) && <p role="status" className="mb-3 text-fg-muted">{busy ? "Updating work…" : notice}</p>}
          {target.kind === "journal" ? <JournalView progress={p} /> : target.kind === "release" ? (
            <div className="grid min-w-0 gap-3 wrap-anywhere">
              <h3 className="text-lg font-semibold">Check the session holding the checkout</h3>
              {release ? <CheckoutStatus key={release.since} lease={release} progress={p} />
                : <p role="status">This session no longer needs confirmation. Check Status for current work.</p>}
            </div>
          ) : assignment ?
            <Assignment progress={p} assignment={assignment} sessions={sessions} busy={busy} submit={submit} /> :
            session && api ? <>
              {session.error && <p className="mb-2 text-warning wrap-anywhere">{progressLabel(review, session.error)}</p>}
              <SessionPanel requested={session.agent} title={sessionTitle(review, session)} roleName={roles[session.role]} privateRuntime={review.privateRuntime} api={api} review={review.review.id} target={session.thread ?? session.key}
                stamp={JSON.stringify([turn, session.at, session.status, session.pending])}
                onRefresh={p.refresh} origin={<Origin progress={p} session={session} />} />
            </> : <p role="status">This activity is unavailable. Refresh to check again.</p>}
        </div>
      </div>
    </div>
  );
}
