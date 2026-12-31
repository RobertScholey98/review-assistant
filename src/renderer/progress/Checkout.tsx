import { localTimestamp } from "../time";
import { useId, useRef, useState } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { DecisionHeading, decisionSurface } from "./Decision";
import type { Lease } from "../../core/coordination/types";
import type { ReviewSession } from "../../core/types";
import { Button } from "@/components/ui/button";
import type { Progress } from "./Changes";
import { SavedRun } from "../SessionActivity";
import { appearsActive } from "./session";
import { progressLabel, sessionTitle } from "./labels";
import { leaseText, mayRelease } from "./model";
import { notMade } from "../closing";
import { madeNotice } from "../notice";

type Props = { progress: Progress; lease: Lease };

export function CheckoutStatus({ progress: p, lease }: Props) {
  const target = p.review.attention?.find(e => e.target?.kind === "release" && e.target.operation === lease.holder.id)?.target;
  const session = target?.kind === "release" && target.sessionKey ? p.review.sessions?.find(s => s.key === target.sessionKey) : undefined;
  const identity = JSON.stringify([lease, session?.key, session?.status, session?.pending, session?.last?.run, session?.last?.connection, session?.last?.state]);
  return <Confirmation key={identity} progress={p} lease={lease} session={session} />;
}

function Confirmation({ progress: p, lease, session }: Props & { session?: ReviewSession }) {
  const [confirmed, confirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const id = p.review.review.id;
  const consequence = useId();
  const active = session && appearsActive(session);
  const canRelease = mayRelease(p.review, lease) && !!p.api;

  async function release() {
    if (!p.api || !canRelease || active || !confirmed || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await p.api.coordinate(id, { kind: "release_session", operation: lease.holder.id, confirmedStopped: true });
      const refused = notMade(result);
      if (refused) setError(progressLabel(refused.message));
      // Released all the same. The refresh below takes this lease off the page, so the review's notice says it.
      else if (!result.ok) p.showNotice?.(madeNotice(result.error, id));
    } catch {
      setError("Couldn’t confirm the checkout was released. Check its status before trying again.");
    } finally {
      submitting.current = false;
      setBusy(false);
      confirm(false);
      p.refresh();
    }
  }

  if (!canRelease) return <p className="wrap-anywhere text-xs text-fg-muted">
    {leaseText(lease, p.review)} · <code>{lease.checkout}</code>
  </p>;
  return <div className={decisionSurface}>
    <div className="grid min-w-0 gap-1">
      <DecisionHeading icon={LockKeyhole}>{leaseText(lease, p.review)}</DecisionHeading>
      <code className="text-xs">{lease.checkout}</code>
      <details className="text-xs text-fg-muted">
        <summary className="cursor-pointer py-1">Checkout details</summary>
        <p>Reserved since {localTimestamp(lease.since, "second")} · {progressLabel(lease.reason)}</p>
      </details>
    </div>
    {session ? <>
      <Button size="choice" data-status-latest={session.last && p.review.sessions?.[0]?.key === session.key || undefined}
        onClick={() => p.activity({ kind: "session", key: session.key })}>
        <span className="min-w-0 flex-1 wrap-anywhere">Inspect session · {sessionTitle(p.review, session)}</span><ArrowRight aria-hidden />
      </Button>
      {session.last && <SavedRun last={session.last} controls={session.controls} />}
    </> : <p>No linked session was recorded for this checkout.</p>}
    <div id={consequence} className="grid gap-1 border-t border-border pt-2">
      <p>{active ? "The session still appears active. Inspect the session before releasing this checkout." :
        "Check the provider and the files to make sure the session has stopped writing."}</p>
      <p className="font-medium">Release can start queued work immediately. It won’t stop a running session.</p>
    </div>
    {!active && <div className="flex flex-wrap items-center gap-2" data-release-checkout>
      <label className="flex min-h-7 cursor-pointer items-center gap-2">
        <input type="checkbox" className="size-4 shrink-0 cursor-pointer accent-accent focus-visible:outline-2 focus-visible:outline-ring"
          aria-describedby={consequence} disabled={busy} checked={confirmed} onChange={(event) => confirm(event.target.checked)} />
        I’ve checked that the session stopped writing.
      </label>
      <Button className="ml-auto" variant={confirmed ? "accent" : "outline"} aria-describedby={consequence}
        disabled={!confirmed || busy} onClick={release}>{busy ? "Checking session…" : "Release checkout"}</Button>
    </div>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </div>;
}
