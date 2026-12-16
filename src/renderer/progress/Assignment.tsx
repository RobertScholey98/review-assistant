import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { requestKey, type AssignmentView, type CoordinationAction, type Hold, type Outcome, type RequestRef } from "../../core/coordination/types";
import type { ReviewSession } from "../../core/types";
import { Effects, type Progress } from "./Changes";
import { FileList } from "./FileList";
import { progressLabel } from "./labels";
import { forThread, leaseText } from "./model";
import { conflictChoices, recoveredResponse, replyCount, retryAction, retryDescription, retryPlan, workTitle } from "./work";

type Actions = { busy: boolean; submit: (action: CoordinationAction) => void };
type WorkProps = Actions & { progress: Progress; assignment: AssignmentView };
const ref = (r: RequestRef) => r.chain + "." + r.seq;

function Resolve({ progress: p, assignment, hold, busy, submit }: WorkProps & { hold: Hold }) {
  const [note, setNote] = useState("");
  const [choice, select] = useState<string>();
  const files = hold.detail.files ?? [];
  const touches = files.some((file) => file.touches);
  if (hold.kind === "edits") return (
    <div className="grid min-w-0 gap-2">
      <FileList rows={files} name="uncommitted files">{(file) => <p key={file.path} className="text-xs"><code>{file.path}</code>
        {file.touches && " · Overlaps a request"}{file.reason && " · " + progressLabel(p.review, file.reason)}
      </p>}</FileList>
      {touches ? <p>Commit or set aside the overlapping edits before retrying.</p> : <>
        <label>Who made these edits and why?
          <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="text-xs text-fg-muted">These versions will be left in place. Work can resume.</p>
        <Button className="justify-self-start" disabled={busy || !note.trim()} data-account-edits
          onClick={() => submit({ kind: "account_for_edits", hold: hold.id, note: note.trim() })}>Keep edits and resume</Button>
      </>}
    </div>
  );
  if (hold.kind !== "conflict") return null;
  const choices = conflictChoices(p.review, assignment, hold);
  const keep = choices.find((c) => c.key === choice && c.words);
  const both = choice === "both";
  return (
    <fieldset className="grid min-w-0 gap-2" data-conflict={hold.id}>
      <legend className="pb-2 font-medium">Which change should the writer make?</legend>
      {choices.map(({ key, request, origin, words }) => (
        <Button key={key} size="choice" disabled={busy || !words} aria-pressed={choice === key}
          data-conflict-keep={ref(request)} data-conflict-review={request.review} onClick={() => select(key)}>
          <span className="min-w-0 wrap-anywhere">
            <span className="block text-xs text-fg-muted">{words ? "Keep this request" : "Request unavailable"} · {origin}</span>
            <span className="whitespace-pre-wrap">{words}</span>
          </span>
        </Button>
      ))}
      <Button size="choice" disabled={busy || choices.length < 2 || choices.some((c) => !c.words)} aria-pressed={both}
        onClick={() => select("both")}>{choices.length > 2 ? "Keep all with guidance" : "Keep both with guidance"}</Button>
      {both ? <label>Tell the writer how to reconcile the requests
        <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} /></label>
        : <p>Choosing one sets aside the other conflicting requests still waiting, including those in other groups.</p>}
      <p className="text-xs text-fg-muted">Work already running continues. Remaining requests wait for the checkout to be free.</p>
      <Button className="justify-self-start" variant="accent" disabled={busy || !(keep || (both && note.trim()))} data-resolve-conflict
        onClick={() => {
          if (keep || (both && note.trim())) submit({ kind: "resolve_conflict", hold: hold.id,
            resolution: keep ? { kind: "keep", request: keep.request } : { kind: "both", guidance: note.trim() } });
        }}>Resolve and resume</Button>
    </fieldset>
  );
}

function Controls({ progress: p, assignment: a, busy, submit }: WorkProps) {
  const [confirmed, confirm] = useState(false);
  const [note, setNote] = useState("");
  const [cancel, setCancel] = useState(false);
  if (!p.api || a.state === "done" || a.state === "cancelled") return null;
  const readOnly = p.review.ownership === "peer" || p.review.review.settledAt !== null;
  const assignment = a.id;
  const attempt = a.attempts.at(-1);
  const plan = retryPlan(p.review, a);
  const replies = plan ? replyCount(plan.recovery.replies) : 0;
  const retryLabel = plan?.send ? "Retry" : replies === 0 ? "Confirm and check" : replies === 1 ? "Recover reply" : "Recover replies";
  const mayCancel = ["held", "queued", "unsent", "attention"].includes(a.state);
  const check = p.review.review.settledAt === null && ["working", "unknown", "attention"].includes(a.state);
  function send(kind: "retry" | "restart") {
    const action = retryAction(plan, kind, confirmed);
    confirm(false);
    if (action) submit(action);
  }
  return (
    <div className="grid min-w-0 gap-2">
      {a.hold && !readOnly && <Resolve progress={p} assignment={a} hold={a.hold} busy={busy} submit={submit} />}
      {!plan && !a.hold && (mayCancel || a.state === "unknown") && <p>Refresh to check which requests can resume.</p>}
      {plan?.available && <>
        <p>{retryDescription(plan.recovery)}</p>
        {plan.blocked && <p className="text-warning">{plan.blocked}</p>}
        {plan.confirm && !plan.blocked && attempt && <>
          {attempt.run && <details className="min-w-0 text-xs text-fg-muted">
            <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Run identifier for this attempt</summary>
            <code>{attempt.run}</code>
          </details>}
          <label className="flex min-w-0 items-start gap-2">
            <Checkbox checked={confirmed} disabled={busy} onCheckedChange={confirm} data-confirm-stopped />
            <span>I checked that the writer stopped for attempt {attempt.n}, started {new Date(attempt.startedAt).toLocaleString()} on <code>{a.branch}</code>.</span>
          </label>
        </>}
      </>}
      {a.state === "attention" && !readOnly && plan?.recovery.retry === "none" && <p>No requests remain to send. Check the checkout again or acknowledge the result below.</p>}
      <div className="flex flex-wrap gap-2">
        {check && <Button disabled={busy} onClick={() => { confirm(false); submit({ kind: "check", assignment }); }} data-assignment-check>Check again</Button>}
        {plan?.available && <>
          <Button variant="accent" disabled={busy || !retryAction(plan, "retry", confirmed)}
            data-assignment-action="retry" onClick={() => send("retry")}>
            {retryLabel}
          </Button>
          {plan.send && <Button disabled={busy || !retryAction(plan, "restart", confirmed)}
            data-assignment-action="restart" onClick={() => send("restart")}>Restart</Button>}
        </>}
        {mayCancel && !readOnly && <Button variant="ghost" disabled={busy} onClick={() => setCancel(!cancel)} aria-expanded={cancel}>Cancel work</Button>}
      </div>
      {cancel && mayCancel && !readOnly && <div className="grid gap-2">
        <p>Close the outstanding requests in this group? Existing changes will remain.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="destructive" disabled={busy} onClick={() => submit({ kind: "cancel", assignment })} data-assignment-cancel>Confirm cancellation</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setCancel(false)}>Keep working</Button>
        </div>
      </div>}
      {a.state === "attention" && !readOnly && <details>
        <summary className="cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">Acknowledge the result</summary>
        <label>Why close the remaining requests without another attempt?
          <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} /></label>
        <Button className="mt-2" disabled={busy || !note.trim()} data-assignment-acknowledge
          onClick={() => submit({ kind: "acknowledge", assignment, note: note.trim() })}>Acknowledge and close</Button>
      </details>}
    </div>
  );
}

const outcomes: Record<Outcome, string> = {
  changed: "Changed", unchanged: "No change", asked: "Writer asked a question", resolved: "Resolved",
  superseded: "Set aside", cancelled: "Cancelled", acknowledged: "Acknowledged", committed: "Committed · missing reply",
  unverified: "Reply reports a change · no matching commit", unanswered: "No reply or commit",
};

export function Assignment({ progress: p, assignment: a, sessions, busy, submit }: WorkProps & { sessions: ReviewSession[] }) {
  const writer = p.review.coordination?.writers[a.id];
  const lease = p.review.coordination?.leases.find((l) => l.checkout === a.checkout);
  const effects = p.journal.effects.filter((e) => e.source.kind === "assignment" && e.source.id === a.id);
  const latest = a.attempts.at(-1);
  const active = forThread(sessions, latest?.thread);
  const problem = a.hold?.message ?? a.problem;
  const description = problem && progressLabel(p.review, problem);
  const reason = description && p.review.privateRuntime ? description.replace(/^T3 /, "The runtime ").replace(/\bT3 /g, "the runtime ") : description;
  const title = workTitle(p.review, a);
  const recovery = p.review.coordination?.recovery?.[a.id];
  const identity = JSON.stringify([a.id, a.state, a.hold?.id, latest?.n, latest?.thread, latest?.run, latest?.startedAt, writer,
    a.branch, a.checkout, p.review.tipCheckout, recovery]);
  return (
    <section className="grid min-w-0 gap-4 wrap-anywhere" data-assignment-detail={a.id}>
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-lg font-semibold">{title}</h3>
          {active && <Button size="xs" onClick={() => p.activity(active)}>{writer === "blocked" ? "Respond in session" : "View session"}</Button>}
        </div>
        <p className="text-xs text-fg-muted">Round {a.round} · <code>{a.branch}</code> · <code>{a.head.slice(0, 8)}</code> · {new Date(a.createdAt).toLocaleString()}</p>
        <p className="font-mono text-xs text-fg-muted">{a.checkout}</p>
        {a.state === "queued" && <p>The next attempt will start automatically when the checkout is free.</p>}
        {a.state === "working" && writer !== "blocked" && <p>Review Assistant keeps the checkout reserved until it confirms the run ended and checks commits, replies and uncommitted edits. Choose Check again to update the result.</p>}
        {lease && !(lease.holder.kind === "assignment" && lease.holder.id === a.id) && a.state !== "done" && a.state !== "cancelled" &&
          <p className="text-fg-muted">{leaseText(lease, p.review)}</p>}
        {reason && <p className="font-medium text-warning">{reason}</p>}
        {a.guidance && <p>Guidance · {progressLabel(p.review, a.guidance)}</p>}
      </div>
      <Controls key={identity} progress={p} assignment={a} busy={busy} submit={submit} />
      <section className="grid min-w-0 gap-1 border-t border-border pt-3">
        <h4 className="font-semibold">Requested fixes · {a.requests.length}</h4>
        {a.requests.map((r) => {
          const response = recoveredResponse(p.review, r);
          const resend = recovery?.retry === "reply_and_send" && recovery.work.some((work) => requestKey(work) === requestKey(r));
          return <Button key={requestKey(r)} size="choice" variant="ghost" onClick={() => p.chain(r.chain)} data-request-ref={ref(r)}>
            <span className="min-w-0 wrap-anywhere">{progressLabel(p.review, r.text)}
              <span className="block text-xs font-normal text-fg-muted">
                {r.recovered ? "Reply recovered from the commit" : r.outcome ? outcomes[r.outcome] : "Outstanding"}
                {resend && " · Retry sends this to the writer"}
                {r.duplicateOf && " · Repeats an earlier request"}
                {r.basis && " · " + (r.basis.exact ? "Requested at " : "Estimated at ") + r.basis.head.slice(0, 8)}
                {r.commits.map((sha) => " · " + sha.slice(0, 8))}
              </span>
              {response && <span className="mt-1 block font-normal whitespace-pre-wrap" data-recovered-reply>{response}</span>}
            </span>
          </Button>;
        })}
      </section>
      {effects.length > 0 && <Effects progress={p} effects={effects} />}
      {p.journal.error && <p role="alert" className="text-danger">{p.journal.error}</p>}
      {a.attempts.length > 0 && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
        <h4 className="font-semibold">Attempts · {a.attempts.length}</h4>
        {a.attempts.toReversed().map((attempt) => {
          const session = forThread(sessions, attempt.thread);
          return <div className="flex flex-wrap items-start gap-2" key={attempt.n}>
            <details className="min-w-0 grow basis-picker">
              <summary className="cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">
                Attempt {attempt.n} · {attempt.result ?? (a.state === "unknown" ? "End unconfirmed" : "In progress")} · <code>{attempt.head.slice(0, 8)}</code> · {new Date(attempt.startedAt).toLocaleString()}
              </summary>
              <p>Run <code>{attempt.run ?? "unknown"}</code>{attempt.endedAt && " · Ended " + new Date(attempt.endedAt).toLocaleString()}</p>
              {attempt.sinceRequest.length > 0 && <p>Since the request · {attempt.sinceRequest.join(", ")}</p>}
              {attempt.sinceAssignment.length > 0 && <p>Since assignment · {attempt.sinceAssignment.join(", ")}</p>}
              {!!Object.keys(attempt.leftovers).length && <p>Uncommitted · {Object.keys(attempt.leftovers).join(", ")}</p>}
              <p className="mt-2 whitespace-pre-wrap text-fg-muted">{attempt.prompt}</p>
            </details>
            {session && <Button size="xs" variant="ghost" onClick={() => p.activity(session)}>View session</Button>}
          </div>;
        })}
      </section>}
    </section>
  );
}
