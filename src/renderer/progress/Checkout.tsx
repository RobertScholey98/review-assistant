import { useRef, useState } from "react";
import type { Lease } from "../../core/coordination/types";
import { Button } from "@/components/ui/button";
import type { Progress } from "./Changes";
import { progressLabel } from "./labels";
import { leaseText, mayRelease } from "./model";

export function CheckoutStatus({ progress: p, lease }: { progress: Progress; lease: Lease }) {
  const [confirmed, confirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const id = p.review.review.id;
  const canRelease = mayRelease(p.review, lease) && !!p.api;

  async function release() {
    if (!p.api || !canRelease || !confirmed || submitting.current) return;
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
    {canRelease && <div className="grid justify-items-start gap-2 border-l-2 border-warning pl-3" data-release-checkout>
      <p>Reserved since {new Date(lease.since).toLocaleString()} · {progressLabel(p.review, lease.reason)}</p>
      <p className="text-fg">Review Assistant couldn’t confirm whether this session is still writing. Check the provider and checkout first, even if no session appears in Activity.</p>
      <p className="text-fg">Releasing the checkout can start queued work immediately. It won’t stop a running session.</p>
      <label className="flex items-center gap-2 text-fg">
        <input type="checkbox" disabled={busy} checked={confirmed} onChange={(event) => confirm(event.target.checked)} />
        I’ve checked that the session stopped writing.
      </label>
      <Button disabled={!confirmed || busy} onClick={release}>{busy ? "Checking session…" : "Release checkout"}</Button>
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>}
  </div>;
}
