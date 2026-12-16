import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import type { AssignmentView, CoordinationAction, Hold, RequestRef } from "../../core/coordination/types";
import type { ReviewSession } from "../../core/types";
import { Effects, type Progress } from "./Changes";
import { forThread, leaseText, writeBlocked } from "./model";

type Actions = { busy: boolean; submit: (action: CoordinationAction) => void };
const ref = (r: RequestRef) => r.chain + "." + r.seq;

function Resolve({ assignment, hold, busy, submit }: Actions & { assignment: AssignmentView; hold: Hold }) {
  const [note, setNote] = useState("");
  const [choice, select] = useState<RequestRef | "both">();
  const files = hold.detail.files ?? [];
  const touches = files.some((file) => file.touches);
  if (hold.kind === "edits") return (
    <div className="grid gap-2">
      {files.map((file) => <p key={file.path} className="text-xs"><code>{file.path}</code>
        {file.touches && " · Overlaps a request"}{file.reason && " · " + file.reason}
      </p>)}
      {touches ? <p>Commit or set aside the overlapping edits before retrying.</p> : <>
        <label>Who made these edits and why?
          <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="text-xs text-fg-muted">These versions will be left in place. Work can resume.</p>
        <Button className="justify-self-start" disabled={busy || !note.trim()} data-account-edits
          onClick={() => submit({ kind: "account_for_edits", hold: hold.id, note: note.trim() })}>Account for edits and resume</Button>
      </>}
    </div>
  );
  if (hold.kind !== "conflict") return null;
  return (
    <fieldset className="grid min-w-0 gap-2" data-conflict={hold.id}>
      <legend className="pb-2">Choose which request to follow. The other conflicting conversations will be superseded.</legend>
      {hold.detail.requests?.map(({ review, chain, seq }) => {
        const request = assignment.requests.find((r) => r.review === review && r.chain === chain && r.seq === seq);
        return <Button key={chain + "." + seq} size="choice" disabled={busy || !request}
          aria-pressed={choice !== "both" && choice?.chain === chain && choice.seq === seq}
          onClick={() => select({ review, chain, seq })}>
          <span className="min-w-0 wrap-anywhere">Keep {chain}.{seq} · {request?.text ?? "Request unavailable"}</span>
        </Button>;
      })}
      <Button size="choice" disabled={busy} aria-pressed={choice === "both"} onClick={() => select("both")}>Keep both with guidance</Button>
      {choice === "both" && <label>Tell the writer how to reconcile the requests
        <Textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} /></label>}
      <Button className="justify-self-start" disabled={busy || !choice || (choice === "both" && !note.trim())} data-resolve-conflict
        onClick={() => choice && submit({ kind: "resolve_conflict", hold: hold.id,
          resolution: choice === "both" ? { kind: "both", guidance: note.trim() } : { kind: "keep", request: choice },
        })}>Resolve and resume</Button>
    </fieldset>
  );
}

function Controls({ progress: p, assignment: a, busy, submit }: Actions & { progress: Progress; assignment: AssignmentView }) {
  const [confirmed, confirm] = useState(false);
  const [note, setNote] = useState("");
  const [cancel, setCancel] = useState(false);
  const writer = p.review.coordination?.writers[a.id];
  const uncertain = a.state === "unknown";
  const assignment = a.id;
  const blocked = writeBlocked(p.review, assignment) ?? (p.review.tipCheckout === null ? "Check out the review branch to retry." : null);
  const mayRetry = ["held", "attention", "unsent", "unknown"].includes(a.state) && a.hold?.kind !== "conflict";
  const mayCancel = ["held", "queued", "unsent", "attention"].includes(a.state);
  const canConfirm = uncertain && writer !== "working" && writer !== "blocked";
  const off = busy || !!blocked || (uncertain && (!confirmed || !canConfirm));
  if (!p.api || a.state === "done" || a.state === "cancelled") return null;
  const readOnly = p.review.ownership === "peer" || p.review.review.settledAt !== null;
  return (
    <div className="grid min-w-0 gap-2">
      {a.hold && !readOnly && <Resolve key={a.hold.id} assignment={a} hold={a.hold} busy={busy || !!blocked} submit={submit} />}
      {(mayRetry || a.hold) && blocked && <p className="text-warning">{blocked}</p>}
      {canConfirm && !blocked && <label className="flex items-center gap-2">
        <Checkbox checked={confirmed} disabled={busy} onCheckedChange={confirm} data-confirm-stopped />
        I checked this checkout and confirmed the writer has stopped.
      </label>}
      {mayRetry && !blocked && <p className="text-xs text-fg-muted">Retry checks what’s still outstanding. Restart uses a new session.</p>}
      <div className="flex flex-wrap gap-2">
        {["working", "unknown", "attention"].includes(a.state) &&
          <Button disabled={busy} onClick={() => submit({ kind: "check", assignment })} data-assignment-check>Check again</Button>}
        {mayRetry && (["retry", "restart"] as const).map((kind) =>
          <Button key={kind} disabled={off} data-assignment-action={kind}
            onClick={() => submit({ kind, assignment, ...(uncertain ? { confirmedStopped: true } : {}) })}>
            {kind === "retry" ? "Retry" : "Restart"}
          </Button>)}
        {mayCancel && !readOnly && <Button variant="ghost" disabled={busy} onClick={() => setCancel(!cancel)} aria-expanded={cancel}>Cancel assignment</Button>}
      </div>
      {cancel && mayCancel && !readOnly && <div className="grid gap-2">
        <p>Close the outstanding requests in this assignment? Existing changes will remain.</p>
        <div className="flex gap-2">
          <Button variant="destructive" disabled={busy} onClick={() => submit({ kind: "cancel", assignment })} data-assignment-cancel>Confirm cancellation</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setCancel(false)}>Keep assignment</Button>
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

export function Assignment({ progress: p, assignment: a, sessions, busy, submit }: Actions & {
  progress: Progress; assignment: AssignmentView; sessions: ReviewSession[];
}) {
  const writer = p.review.coordination?.writers[a.id];
  const lease = p.review.coordination?.leases.find((l) => l.checkout === a.checkout);
  const effects = p.journal.effects.filter((e) => e.source.kind === "assignment" && e.source.id === a.id);
  const active = forThread(sessions, a.attempts.at(-1)?.thread);
  return (
    <section className="grid min-w-0 gap-4 wrap-anywhere" data-assignment-detail={a.id}>
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-lg font-semibold">Assignment {a.id} · {a.state}</h3>
          {active && <Button size="xs" onClick={() => p.activity(active)}>{writer === "blocked" ? "Respond in session" : "View session"}</Button>}
        </div>
        <p className="text-xs text-fg-muted">Round {a.round} · <code>{a.branch}</code> · <code>{a.head.slice(0, 8)}</code> · {new Date(a.createdAt).toLocaleString()}</p>
        <p className="font-mono text-xs text-fg-muted">{a.checkout}</p>
        {writer && <p>Writer · {writer === "blocked" ? "Waiting for input" : writer}</p>}
        {lease && <p className="text-warning">{leaseText(lease)}</p>}
        {a.problem && a.problem !== a.hold?.message && <p className="text-warning">{a.problem}</p>}
        {a.hold && <p className="font-medium text-warning">{a.hold.message}</p>}
        {a.guidance && <p>Guidance · {a.guidance}</p>}
      </div>
      <Controls key={[a.id, a.state, a.hold?.id, a.attempts.length, writer, lease?.since].join("/")} progress={p} assignment={a} busy={busy} submit={submit} />
      <section className="grid min-w-0 gap-1 border-t border-border pt-3">
        <h4 className="font-semibold">Requested fixes · {a.requests.length}</h4>
        <p className="text-xs text-fg-muted">{a.grouping}</p>
        {a.requests.map((r) => <Button key={ref(r)} size="choice" variant="ghost" onClick={() => p.chain(r.chain)} data-request-ref={ref(r)}>
          <span className="min-w-0 wrap-anywhere">{ref(r)} · {r.text}
            <span className="block text-xs font-normal text-fg-muted">
              {r.outcome === "committed" ? "Committed, awaiting reply" : r.outcome ?? "Outstanding"}
              {r.duplicateOf && " · Duplicate of " + ref(r.duplicateOf)}
              {r.basis && " · " + (r.basis.exact ? "At " : "Estimated at ") + r.basis.head.slice(0, 8)}
              {r.commits.map((sha) => " · " + sha.slice(0, 8))}
            </span>
          </span>
        </Button>)}
      </section>
      {effects.length > 0 && <Effects progress={p} effects={effects} />}
      {p.journal.error && <p role="alert" className="text-danger">{p.journal.error}</p>}
      {a.attempts.length > 0 && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
        <h4 className="font-semibold">Attempts · {a.attempts.length}</h4>
        {a.attempts.toReversed().map((attempt) => {
          const session = forThread(sessions, attempt.thread);
          return <div className="flex flex-wrap items-start gap-2" key={attempt.n}>
            <details className="min-w-0 flex-1">
              <summary className="cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">
                {attempt.n} · {attempt.result ?? "In progress"} · <code>{attempt.head.slice(0, 8)}</code> · {new Date(attempt.startedAt).toLocaleString()}
              </summary>
              <p>Thread {attempt.thread ?? "not assigned"}{attempt.endedAt && " · Ended " + new Date(attempt.endedAt).toLocaleString()}</p>
              {attempt.sinceRequest.length > 0 && <p>Since the request · {attempt.sinceRequest.join(", ")}</p>}
              {attempt.sinceAssignment.length > 0 && <p>Since assignment · {attempt.sinceAssignment.join(", ")}</p>}
              {!!Object.keys(attempt.leftovers).length && <p>Uncommitted · {Object.keys(attempt.leftovers).join(", ")}</p>}
              <p className="mt-2 whitespace-pre-wrap text-fg-muted">{attempt.prompt}</p>
            </details>
            {session && <Button size="xs" variant="ghost" onClick={() => p.activity(session)}>Session {attempt.thread}</Button>}
          </div>;
        })}
      </section>}
    </section>
  );
}
