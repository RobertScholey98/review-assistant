import { localTimestamp } from "../time";
import { useId, useState, type ReactNode } from "react";
import { ArrowRight, GitFork, RefreshCw } from "lucide-react";
import { ChoiceMark, DecisionHeading, decisionSurface } from "./Decision";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { requestKey, type AssignmentView, type CoordinatedRequest, type CoordinationAction, type Hold, type RequestRef } from "../../core/coordination/types";
import type { ReviewSession } from "../../core/types";
import { Effects, type Progress } from "./Changes";
import { useUnsaved } from "../closing";
import { FileList, FilteredList } from "./FileList";
import { interruption, pendingNow } from "./session";
import { agentLabel, progressLabel, sessionStatus } from "./labels";
import { forThread, leaseText } from "./model";
import { commentLabel, conflictChoices, conflictImpact, conflictLabel, conflictOrder, matchesRequest, recoveredResponse, replyCount, requestOutcome, requestReply, retryAction, retryDescription, retryPlan, retryStep, workTitle } from "./work";

type Actions = { busy: boolean; submit: (action: CoordinationAction) => void };
type WorkProps = Actions & { progress: Progress; assignment: AssignmentView };
const ref = (r: RequestRef) => r.chain + "." + r.seq;

function Resolve({ progress: p, assignment, hold, busy, submit, cancel }: WorkProps & { hold: Hold; cancel?: ReactNode }) {
  const [note, setNote] = useState("");
  const [choice, select] = useState<string>();
  const consequence = useId();
  const files = hold.detail.files ?? [];
  const touches = files.some((file) => file.touches);
  // One note serves two fields. The guidance for a conflict comes back with "Keep both", so it counts under any choice.
  useUnsaved(note.trim() !== "" && (hold.kind === "edits" ? !touches : hold.kind === "conflict"));
  if (hold.kind === "edits") return (
    <div className="grid min-w-0 gap-2">
      {hold.detail.fileCount && <p>Showing {files.length} of {hold.detail.fileCount} paths, with overlaps first. Check <code>git status</code> for the full checkout. This decision covers all {hold.detail.fileCount} paths.</p>}
      <FileList rows={files} name="uncommitted files">{(file) => <p key={file.path} className="text-xs"><code>{file.path}</code>
        {file.touches && " · Overlaps a request"}{file.reason && " · " + progressLabel(file.reason)}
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
  const order = conflictOrder(assignment);
  const choices = conflictChoices(p.review, assignment, hold).sort((a, b) => order(a.request, b.request));
  const keep = choices.find((c) => c.key === choice && c.words);
  const both = choice === "both";
  const impact = keep && conflictImpact(hold, keep.request);
  const label = (r: RequestRef) => conflictLabel(hold, r);
  const pair = ({ a, b }: { a: RequestRef; b: RequestRef }) =>
    [a, b].sort(order).map(label).join(" and ");
  const ready = !!keep || (both && !!note.trim());
  return (
    <div className={decisionSurface}>
      <fieldset className="grid min-w-0 gap-1.5" data-conflict={hold.id}>
        <legend className="pb-1"><DecisionHeading icon={GitFork}>Which change should the writer make?</DecisionHeading></legend>
        {hold.detail.pairs?.map(({ a, b, why }) => <p key={requestKey(a) + "/" + requestKey(b)} className="text-xs text-fg-muted">
          {pair({ a, b })} · {progressLabel(why)}
        </p>)}
        {choices.map(({ key, request, origin, words, original }) => (
          <Button key={key} size="choice" disabled={busy || !words} aria-pressed={choice === key}
            data-conflict-keep={ref(request)} data-conflict-review={request.review} onClick={() => select(key)}>
            <ChoiceMark selected={choice === key} />
            <span className="min-w-0 wrap-anywhere">
              <span className="block text-xs font-normal text-fg-muted group-aria-pressed/button:text-fg">
                {words && "Keep "}{label(request)}{request.review === assignment.review && origin !== "This group" && " · " + origin}{!words && " · Request unavailable"}
              </span>
              <span className="whitespace-pre-wrap">{original}</span>
            </span>
          </Button>
        ))}
        <Button size="choice" disabled={busy || choices.length < 2 || choices.some((c) => !c.words)} aria-pressed={both}
          onClick={() => select("both")}><ChoiceMark selected={both} />{choices.length > 2 ? "Keep all with guidance" : "Keep both with guidance"}</Button>
        {both && <label className="grid min-w-0 gap-1">Tell the writer how to reconcile the requests
          <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} /></label>}
        <div id={consequence} className="grid gap-1 pt-1" data-conflict-impact aria-live="polite">
          {both ? <p>Saving adds your guidance without setting any requests aside.</p>
            : impact ? <>
              <p className="font-medium">{impact.aside.length
                ? "Saving sets aside " + impact.aside.toSorted(order).map(label).join(", ") + " if unfinished."
                : "No other requests will be set aside."}</p>
              {!!impact.remaining.length && <p className="text-warning">Still held · {impact.remaining.map(pair).join(", ")}</p>}
            </> : <p>Keeping one sets aside conflicting requests, even in other groups.</p>}
          <p className="text-xs text-fg-muted">Work already running continues. Other conflicts may still need a decision.</p>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {cancel}
          <Button className="ml-auto" variant={ready ? "accent" : "outline"} disabled={busy || !ready} aria-describedby={consequence} data-resolve-conflict
            onClick={() => {
              if (keep || (both && note.trim())) submit({ kind: "resolve_conflict", hold: hold.id,
                resolution: keep ? { kind: "keep", request: keep.request } : { kind: "both", guidance: note.trim() } });
            }}>Save decision</Button>
        </div>
      </fieldset>
    </div>
  );
}

function Original({ progress: p, request: r, step, outcome }: { progress: Progress; request: CoordinatedRequest; step?: string; outcome?: string }) {
  return <Button size="choice" variant="ghost" onClick={() => p.chain(r.chain, r.seq)}
    data-request-ref={ref(r)} data-request-outcome={r.outcome ?? "pending"}>
    <span className="min-w-0 flex-1 wrap-anywhere">
      <span className="block text-xs font-normal text-fg-muted">
        {commentLabel(r)}{step && " · " + step}
        {r.duplicateOf && " · Repeats " + commentLabel(r.duplicateOf)}
      </span>
      <span className="whitespace-pre-wrap">{r.text}</span>
      {outcome && <span className="block text-xs font-normal text-fg-muted" data-recovered-reply={r.recovered || undefined}>{outcome}</span>}
    </span>
    <ArrowRight aria-hidden className="size-3.5 text-fg-muted" />
  </Button>;
}

function RequestRecord({ progress: p, request: r }: { progress: Progress; request: CoordinatedRequest }) {
  const reply = r.replySeq;
  const response = r.recovered ? recoveredResponse(p.review, r) : requestReply(p.review, r);
  return <div className="grid min-w-0 gap-1">
    <Original progress={p} request={r} outcome={requestOutcome(r)} />
    {response && reply != null && <Button size="choice" variant="ghost" onClick={() => p.chain(r.chain, reply)}>
      <span className="min-w-0 flex-1 font-normal whitespace-pre-wrap wrap-anywhere">{r.recovered ? "Open recovered reply" : response}</span>
      <ArrowRight aria-hidden className="size-3.5 text-fg-muted" />
    </Button>}
    <details className="min-w-0 px-2 text-xs text-fg-muted">
      <summary className="cursor-pointer py-1">Request details</summary>
      <p>Requested · {localTimestamp(r.requestedAt, "second")}</p>
      {r.recovered && response && <p className="my-1 whitespace-pre-wrap">{response}</p>}
      {r.basis && <p>{r.basis.exact ? "Requested at " : "Estimated at "}<code>{r.basis.head}</code></p>}
      {r.commits.map(sha => <div key={sha} className="mt-1">
        <p>Commit <code>{sha}</code></p>
        {r.commitFiles?.[sha]?.map(file => <code className="block" key={file}>{file}</code>)}
      </div>)}
    </details>
  </div>;
}

function Controls({ progress: p, assignment: a, busy, submit, plan }: WorkProps & { plan: ReturnType<typeof retryPlan> }) {
  const [confirmed, confirm] = useState(false);
  const [note, setNote] = useState("");
  const [cancel, setCancel] = useState(false);
  const over = !p.api || a.state === "done" || a.state === "cancelled";
  // The note stays here once it has closed the requests, and has gone with that.
  useUnsaved(!over && note.trim() !== "");
  if (over) return null;
  const readOnly = p.review.ownership === "peer" || p.review.review.settledAt !== null;
  const assignment = a.id;
  const attempt = a.attempts.at(-1);
  const evidence = attempt && attempt.thread != null ? p.review.sessions?.find(s => s.thread === attempt.thread) : undefined;
  const replies = plan ? replyCount(plan.recovery.replies) : 0;
  const retryLabel = plan?.destination ? "Retry at new destination" : plan?.scope ? "Continue with updated scope" : plan?.send ? "Retry" : replies === 0 ? "Confirm and check" : "Check commits";
  const mayCancel = ["held", "queued", "unsent", "attention"].includes(a.state);
  const check = p.review.review.settledAt === null && ["working", "unknown", "attention"].includes(a.state);
  const cancelButton = mayCancel && !readOnly && <Button variant="ghost" disabled={busy} onClick={() => setCancel(!cancel)} aria-expanded={cancel}>
    Cancel work
  </Button>;
  const canRetry = !!retryAction(plan, "retry", confirmed);
  function send(kind: "retry" | "restart") {
    const action = retryAction(plan, kind, confirmed);
    confirm(false);
    if (action) submit(action);
  }
  return (
    <div className={plan?.available ? decisionSurface : "grid min-w-0 gap-2"}>
      {a.hold && !readOnly && <Resolve progress={p} assignment={a} hold={a.hold} busy={busy} submit={submit} cancel={cancelButton} />}
      {!plan && !a.hold && (mayCancel || a.state === "unknown") && <p>Refresh to check which requests can resume.</p>}
      {plan?.available && <>
        {!plan.blocked && plan.destination && <p>Retry will move work from <code>{a.branch}</code> in <code>{a.checkout}</code> to <code>{plan.destination.branch}</code> in <code>{plan.destination.checkout}</code>.</p>}
        {!plan.blocked && plan.scope && <div className="grid min-w-0 gap-1">
          <p>Check the updated targets before sending.</p>
          {plan.scope.items.map(({ item, revision }) => <Button key={item} size="choice" variant="ghost" onClick={() => p.item(item)}>
            {p.review.items.find(i => i.id === item)?.title ?? item} · revision {revision}<ArrowRight aria-hidden />
          </Button>)}
        </div>}
        {!plan.blocked && <p>{retryDescription(plan.recovery)}</p>}
        {!plan.blocked && <ul className="grid min-w-0 divide-y divide-border empty:hidden" data-recovery-plan>
          {a.requests.map(r => {
            const step = retryStep(plan.recovery, r);
            return step && <li key={requestKey(r)} className="min-w-0">
              <Original progress={p} request={r} step={plan.recovery.work.length && plan.recovery.replies.length ? step : undefined} />
            </li>;
          })}
        </ul>}
        {plan.blocked && <p className="text-warning">{plan.blocked}</p>}
        {plan.confirm && !plan.blocked && attempt && <>
          <div className="grid gap-1 text-xs" data-attempt-evidence>
            <p>Check the writer and the files first. A commit alone can’t show that writing stopped.</p>
            {evidence?.last?.run && evidence.last.run.id !== attempt.run && <p className="text-warning">
              {attempt.run ? "The latest session check is for a different run." : "The latest run couldn’t be matched to this attempt."}
            </p>}
            {Object.keys(attempt.leftovers).length > 0 && <p>Uncommitted files · {Object.keys(attempt.leftovers).join(", ")}</p>}
            <details className="text-fg-muted">
              <summary className="cursor-pointer py-1">Attempt {attempt.n} details</summary>
              <p>Started {localTimestamp(attempt.startedAt, "second")} at <code>{attempt.head}</code> · Run <code>{attempt.run ?? "not recorded"}</code></p>
              {evidence?.last && <p>Last session check · {localTimestamp(evidence.last.at, "second")} · {sessionStatus(evidence)}
                {evidence.last.run && evidence.last.run.id !== attempt.run && " · Latest run " + evidence.last.run.id}</p>}
            </details>
          </div>
          <label className="flex min-w-0 cursor-pointer items-start gap-2 border-t border-border pt-2">
            <Checkbox checked={confirmed} disabled={busy} onCheckedChange={confirm} data-confirm-stopped />
            <span>I checked that the writer stopped for attempt {attempt.n} on <code>{a.branch}</code>.
              <span className="block text-xs text-fg-muted">Started {localTimestamp(attempt.startedAt)}</span>
            </span>
          </label>
        </>}
      </>}
      {a.state === "attention" && !readOnly && plan?.recovery.retry === "none" && <p>No requests remain to send. Check the checkout again or acknowledge the result below.</p>}
      {(check || plan?.available || (cancelButton && a.hold?.kind !== "conflict")) && <div className="flex flex-wrap items-center gap-2">
        {a.hold?.kind !== "conflict" && cancelButton}
        <div className="ml-auto flex flex-wrap justify-end gap-1.5 empty:hidden">
          {check && <Button variant={a.state === "working" && p.review.coordination?.writers[a.id] !== "blocked" ? "accent" : "outline"}
            disabled={busy} onClick={() => { confirm(false); submit({ kind: "check", assignment }); }} data-assignment-check>
            <RefreshCw aria-hidden />Check again
          </Button>}
          {plan?.available && <>
            {plan.send && !plan.scope && !plan.destination && <Button disabled={busy || !retryAction(plan, "restart", confirmed)}
              data-assignment-action="restart" onClick={() => send("restart")}>Restart</Button>}
            <Button variant={canRetry ? "accent" : "outline"} disabled={busy || !canRetry}
              data-assignment-action="retry" onClick={() => send("retry")}>{retryLabel}</Button>
          </>}
        </div>
      </div>}
      {cancel && mayCancel && !readOnly && <div className="grid gap-2">
        <p>Close the outstanding requests in this group? Existing changes will remain.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="destructive" disabled={busy} onClick={() => submit({ kind: "cancel", assignment, expected: a.expected! })} data-assignment-cancel>Confirm cancellation</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setCancel(false)}>Keep working</Button>
        </div>
      </div>}
      {a.state === "attention" && !readOnly && <details>
        <summary className="cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">Acknowledge the result</summary>
        <label>Why close the remaining requests without another attempt?
          <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} /></label>
        <Button className="mt-2" disabled={busy || !note.trim()} data-assignment-acknowledge
          onClick={() => submit({ kind: "acknowledge", assignment, expected: a.expected!, note: note.trim() })}>Acknowledge and close</Button>
      </details>}
    </div>
  );
}

export function Assignment({ progress: p, assignment: a, sessions, busy, submit }: WorkProps & { sessions: ReviewSession[] }) {
  const writer = p.review.coordination?.writers[a.id];
  const lease = p.review.coordination?.leases.find((l) => l.checkout === a.checkout);
  const effects = p.journal.effects.filter((e) => e.source.kind === "assignment" && e.source.id === a.id);
  const latest = a.attempts.at(-1);
  const active = forThread(sessions, latest?.thread);
  const linked = active?.kind === "session" ? sessions.find(s => s.key === active.key) : undefined;
  const stopped = interruption(linked, latest?.run);
  const problem = a.hold?.detail.pairs?.length ? null : a.hold?.message ?? a.problem;
  const description = problem && progressLabel(problem);
  const reason = description ? description
    .replace(/^T3 no longer has the writer's session, so the app can't tell whether it stopped\./, "We lost contact with the writer. It may still be running.")
    .replace("Every request is accounted for, which doesn't show that the writer stopped.", "All requests are accounted for.")
    .replace(/^T3 /, "The runtime ").replace(/\bT3 /g, "the runtime ") : description;
  const title = workTitle(p.review, a);
  const recovery = p.review.coordination?.recovery?.[a.id];
  const plan = retryPlan(p.review, a);
  // Only fold originals that can already be read in the decision. In particular a
  // recovered reply still needs its attribution during a partial retry.
  const choices = p.api && a.hold?.kind === "conflict" && p.review.ownership !== "peer" && p.review.review.settledAt === null
    ? conflictChoices(p.review, a, a.hold) : [];
  const inPlan = p.api && plan?.available && !plan.blocked ? plan.recovery : undefined;
  const visible = a.requests.filter(r => r.replySeq != null || r.recovered ||
    (!retryStep(inPlan, r) && !choices.some(c => c.key === requestKey(r) && c.original === r.text)));
  const fixes = (rows: AssignmentView["requests"]) => <FilteredList rows={rows} name="requested fixes" label="request, outcome or file" match={matchesRequest} threshold={4}>
    {r => <RequestRecord key={requestKey(r)} progress={p} request={r} />}
  </FilteredList>;
  const identity = JSON.stringify([a.id, a.expected, p.review.review.tip, a.state, a.hold?.id, latest?.n, latest?.thread, latest?.run, latest?.startedAt, writer,
    a.branch, a.checkout, p.review.tipCheckout, recovery, latest?.head, latest?.leftovers,
    linked?.key, linked?.pending, linked?.last?.state, linked?.last?.run, linked?.last?.connection,
    a.requests.map(r => [requestKey(r), r.outcome, r.commits, r.replySeq])]);
  return (
    <section className="grid min-w-0 gap-3 wrap-anywhere" data-assignment-detail={a.id}>
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 grow basis-picker text-lg font-semibold tracking-tight">{title}</h3>
          {active && <Button variant={linked && pendingNow(linked) ? "accent" : "outline"} onClick={() => p.activity(active)}>{linked && pendingNow(linked) ? "Respond in session" : "View session"}</Button>}
        </div>
        {a.writerModel && <p className="text-xs text-fg-muted" data-assigned-writer>
          Assigned writer · {agentLabel({ ...a.writerModel, access: linked?.agent?.access ?? p.review.agent?.access })}
        </p>}
        {stopped && <p className="text-fg-muted" data-attempt-interruption>{stopped} · Attempt {latest?.n}</p>}
        {reason && !(inPlan?.retry === "reply" && reason === "Committed with no reply for the request.") && <p className="font-medium text-warning">{reason}</p>}
        {a.state === "queued" && <p>The next attempt will start automatically when the checkout is free.</p>}
        {a.state === "working" && writer !== "blocked" && <p>The checkout stays reserved until revdoc confirms the writer stopped and checks commits, replies and uncommitted edits.</p>}
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <details className="min-w-0 text-xs text-fg-muted open:w-full">
            <summary className="cursor-pointer rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-ring">
              Round {a.round} · <code>{a.branch}</code> · Checkout details
            </summary>
            <p className="mt-1"><code>{a.checkout}</code> · <code>{a.head}</code> · {localTimestamp(a.createdAt, "second")}</p>
          </details>
          {lease && !(lease.holder.kind === "assignment" && lease.holder.id === a.id) && a.state !== "done" && a.state !== "cancelled" &&
            <p className="text-xs text-fg-muted">{leaseText(lease, p.review)}</p>}
        </div>
        {a.guidance && <details className="min-w-0 text-xs text-fg-muted">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Guidance for the writer</summary>
          <p className="whitespace-pre-wrap">{a.guidance}</p>
        </details>}
      </div>
      <Controls key={identity} plan={plan} progress={p} assignment={a} busy={busy} submit={submit} />
      {visible.length > 0 && <section className="grid min-w-0 gap-1 border-t border-border pt-3">
        <h4 className="font-medium">{visible.length === a.requests.length ? "Requested fixes" : "Other requests"} · {visible.length}</h4>
        {fixes(visible)}
      </section>}
      {p.journal.error && <p role="alert" className="text-danger">{p.journal.error}</p>}
      <div className="flex min-w-0 flex-wrap gap-x-4 border-t border-border empty:hidden *:min-w-0 *:open:w-full">
        {visible.length < a.requests.length && <details>
          <summary className="cursor-pointer py-1 text-xs font-medium text-fg-muted">Requested fixes · {a.requests.length}</summary>
          {fixes(a.requests)}
        </details>}
        {effects.length > 0 && <details>
          <summary className="cursor-pointer py-1 text-xs font-medium text-fg-muted">Recorded changes · {effects.length}</summary>
          <Effects progress={p} effects={effects} inWork />
          <Button size="xs" variant="ghost" onClick={() => p.activity({ kind: "journal" })}>Change journal <ArrowRight aria-hidden /></Button>
        </details>}
        {a.attempts.length > 0 && <details>
          <summary className="cursor-pointer py-1 text-xs font-medium text-fg-muted">Attempts · {a.attempts.length}</summary>
          {a.attempts.toReversed().map((attempt) => {
            const session = forThread(sessions, attempt.thread);
            return <div className="flex flex-wrap items-start gap-2" key={attempt.n}>
              <details className="min-w-0 grow basis-picker">
                <summary className="cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">
                  Attempt {attempt.n} · {attempt.result ?? (a.state === "unknown" ? "End unconfirmed" : "In progress")}
                </summary>
                <p>Started {localTimestamp(attempt.startedAt, "second")} at <code>{attempt.head}</code></p>
                <p>Run <code>{attempt.run ?? "unknown"}</code>{attempt.endedAt && " · Ended " + localTimestamp(attempt.endedAt, "second")}</p>
                {attempt.sinceRequest.length > 0 && <p>Since the request · {attempt.sinceRequest.join(", ")}</p>}
                {attempt.sinceAssignment.length > 0 && <p>Since assignment · {attempt.sinceAssignment.join(", ")}</p>}
                {!!Object.keys(attempt.leftovers).length && <p>Uncommitted · {Object.keys(attempt.leftovers).join(", ")}</p>}
                <p className="mt-2 whitespace-pre-wrap text-fg-muted">{attempt.prompt}</p>
              </details>
              {session && (a.attempts.length > 1 || !linked) && <Button size="xs" variant="ghost" onClick={() => p.activity(session)}>View session</Button>}
            </div>;
          })}
        </details>}
      </div>
    </section>
  );
}
