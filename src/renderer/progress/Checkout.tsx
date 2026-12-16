import { useRef, useState } from "react";
import type { Lease } from "../../core/coordination/types";
import type { ReviewSession } from "../../core/types";
import { Button } from "@/components/ui/button";
import type { Progress } from "./Changes";
import { SavedRun } from "../SessionActivity";
import { appearsActive } from "./session";
import { progressLabel, sessionTitle } from "./labels";
import { leaseText, mayRelease } from "./model";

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
  const active = session && appearsActive(session);
  const canRelease = mayRelease(p.review, lease) && !!p.api;

  async function release() {
    if (!p.api || !canRelease || active || !confirmed || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await p.api.coordinate(id, { kind: "release_session", operation: lease.holder.id, confirmedStopped: true });
      if (!result.ok) setError(progressLabel(p.review, result.error.message));
    } catch {
      setError("Couldn’t confirm the checkout was released. Check its status before trying again.");
    } finally {
      submitting.current = false;
      setBusy(false);
      confirm(false);
      p.refresh();
    }
  }

  return <div className="grid gap-2 text-xs text-fg-muted">
    <p className="wrap-anywhere">{leaseText(lease, p.review)} · <code>{lease.checkout}</code></p>
    {canRelease && <div className="grid justify-items-start gap-2 border-l-2 border-warning pl-3">
      <p>Reserved since {new Date(lease.since).toLocaleString()} · {progressLabel(p.review, lease.reason)}</p>
      {session ? <>
        <Button size="choice" onClick={() => p.activity({ kind: "session", key: session.key })}>
          <span className="min-w-0 wrap-anywhere">Inspect session · {sessionTitle(p.review, session)}</span>
        </Button>
        {session.last && <SavedRun last={session.last} />}
      </> : <p>No linked session was recorded for this checkout.</p>}
      <p className="text-fg">{active ? "The session still appears active. Check it before releasing the checkout." :
        "Review Assistant hasn’t released this checkout. Check the provider and the files for ongoing writes first."}</p>
      <p className="text-fg">Releasing the checkout can start queued work immediately. It won’t stop a running session.</p>
      {!active && <div className="grid justify-items-start gap-2" data-release-checkout>
        <label className="flex items-center gap-2 text-fg">
          <input type="checkbox" disabled={busy} checked={confirmed} onChange={(event) => confirm(event.target.checked)} />
          I’ve checked that the session stopped writing.
        </label>
        <Button disabled={!confirmed || busy} onClick={release}>{busy ? "Checking session…" : "Release checkout"}</Button>
      </div>}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>}
  </div>;
}
