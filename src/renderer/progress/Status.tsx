import { useRef, useState } from "react";
import type { Lease } from "../../core/coordination/types";
import { ArrowRight, Bookmark, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ItemListing } from "../../core/types";
import { plainProse } from "../../core/voice";
import { reminderStatus } from "../Reminder";
import { useReading } from "../readingState";
import { ImpactButton } from "../history/Impacts";
import { Effects, FileHistory, type Progress } from "./Changes";
import { fileApproved, leaseText, needsInput, sessionsOf } from "./model";

export type Verify = (tab: "application" | "tests" | "finish") => void;

export function Attention({ progress: p, verify }: { progress: Progress; verify?: Verify }) {
  const { review } = p;
  const rows = [];
  for (const s of sessionsOf(review)) {
    if (!s.pending && !s.error) continue;
    rows.push({ key: "s/" + s.key, title: s.pending ? "Waiting for input" : "Session problem", detail: s.title,
      open: () => p.activity({ kind: "session", key: s.key }) });
  }
  for (const a of review.coordination?.assignments ?? []) {
    if (!needsInput(a, review.coordination?.writers[a.id])) continue;
    const event = review.attention?.find((e) => e.id.startsWith("assignment/" + a.id + "/"));
    rows.push({ key: "a/" + a.id, title: event?.title ?? "Assignment " + a.id + " · " + a.state,
      detail: a.hold?.message ?? a.problem ?? event?.detail ?? a.grouping, open: () => p.activity({ kind: "assignment", id: a.id }) });
  }
  for (const event of review.attention ?? []) {
    if (event.kind === "changed" && review.files.some((f) => f.path === event.detail && f.coverage?.changed)) continue;
    if (event.kind === "assignment" && rows.some((r) => r.key === "a/" + event.id.split("/")[1])) continue;
    const { item } = event;
    rows.push({ key: event.id, title: event.title, detail: event.detail,
      open: () => {
        if (event.kind === "test" && verify) verify(event.id.startsWith("service/") ? "application" : "tests");
        else if (item) p.item(item);
        else if (event.kind === "changed") p.file(event.detail);
        else p.activity({ kind: "journal" });
      },
    });
  }
  for (const i of review.items) {
    if (i.dive) rows.push({ key: "d/" + i.id, title: i.dive === "asking" ? "Learn has a question" : "Learn needs attention", detail: plainProse(i.title), open: () => p.item(i.id) });
  }
  if (!rows.length) return null;
  return <section className="grid min-w-0 gap-1 border-l-2 border-warning pl-3" data-status-attention>
    <h3 className="font-semibold text-warning">Needs your attention · {rows.length}</h3>
    {rows.map((row) => <Button key={row.key} variant="ghost" size="choice" onClick={row.open}>
      <span className="min-w-0 flex-1 wrap-anywhere">{row.title}<span className="block font-normal text-fg-muted">{row.detail}</span></span>
      <ArrowRight aria-hidden />
    </Button>)}
  </section>;
}

function CheckoutStatus({ progress: p, lease }: { progress: Progress; lease: Lease }) {
  const [confirmed, confirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const id = p.review.review.id;
  const canRelease = lease.session === id && lease.state === "unknown" && lease.holder.kind === "operation" && !!p.api;

  async function release() {
    if (!p.api || !canRelease || !confirmed || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await p.api.coordinate(id, { kind: "release_session", operation: lease.holder.id, confirmedStopped: true });
      if (!result.ok) setError(result.error.message);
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
    <p className="wrap-anywhere">{leaseText(lease)} · <code>{lease.checkout}</code></p>
    {canRelease && <div className="grid justify-items-start gap-2 border-l-2 border-warning pl-3" data-release-checkout>
      <p className="text-fg">The provider lost contact with this session. Releasing the checkout lets queued changes start immediately.</p>
      <label className="flex items-center gap-2 text-fg">
        <input type="checkbox" disabled={busy} checked={confirmed} onChange={(event) => confirm(event.target.checked)} />
        I’ve checked that the session stopped writing.
      </label>
      <Button disabled={!confirmed || busy} onClick={release}>{busy ? "Checking session…" : "Release checkout"}</Button>
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>}
  </div>;
}

export function ReviewWork({ progress: p }: { progress: Progress }) {
  const { review } = p;
  const active = review.coordination?.assignments.filter((a) => !["done", "cancelled"].includes(a.state)) ?? [];
  const leases = review.coordination?.leases ?? [];
  if (!active.length && !leases.length) return null;
  return <section className="grid gap-1 border-t border-border pt-3">
    <h3 className="font-semibold">Implementation{active.length ? " · " + active.length + " outstanding" : ""}</h3>
    {leases.map((lease) => <CheckoutStatus key={lease.checkout + "/" + lease.holder.id + "/" + lease.state} progress={p} lease={lease} />)}
    {active.map((a) => <Button key={a.id} size="choice" variant="ghost" onClick={() => p.activity({ kind: "assignment", id: a.id })}>
      <span className="min-w-0 flex-1 wrap-anywhere">Assignment {a.id} · {a.state}
        <span className="line-clamp-2 font-normal text-fg-muted">{a.requests[0]?.text ?? a.grouping}</span>
      </span><ArrowRight aria-hidden />
    </Button>)}
  </section>;
}

export function ReadingList({ progress: p, items }: { progress: Progress; items: readonly ItemListing[] }) {
  const { read, parked, reminders, notes } = useReading();
  const remaining = items.filter((i) => i.approval.state !== "approved");
  const flagged = items.filter((i) => parked.has(i.id) || notes.has(i.id) || i.approval.state === "stale");
  return <>
    {flagged.length > 0 && <section className="grid min-w-0 gap-1 border-t border-border pt-3">
      <h3 className="font-semibold">Revisit · {flagged.length}</h3>
      {flagged.map((i) => <Button variant="ghost" size="choice" key={i.id} onClick={() => p.item(i.id)}>
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span className="flex flex-wrap items-center gap-1 text-xs">
            {parked.has(i.id) && <><Bookmark aria-hidden className="text-warning" />Parked</>}
            {notes.has(i.id) && <><StickyNote aria-hidden className="text-fg-muted" />Private note</>}
            {i.approval.state === "stale" && <span className="text-warning">Changed since approval</span>}
          </span>
          {plainProse(i.title)}
          {reminders.has(i.id) && <span className="block font-normal whitespace-pre-wrap text-fg-muted" data-status-reminder>
            {reminderStatus(reminders.get(i.id)!, p.review)}{reminders.get(i.id)!.text && " · " + reminders.get(i.id)!.text}
          </span>}
          {notes.has(i.id) && <span className="block font-normal whitespace-pre-wrap text-fg-muted">{notes.get(i.id)}</span>}
        </span>
        <ArrowRight aria-hidden />
      </Button>)}
    </section>}
    {remaining.length > 0 && <details className="border-t border-border pt-3">
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Still to approve · {remaining.length}</summary>
      {remaining.map((i) => <Button variant="ghost" size="choice" key={i.id} onClick={() => p.item(i.id)}>
        <span className="min-w-0 flex-1 wrap-anywhere">{plainProse(i.title)}</span>
        <span className="text-xs text-fg-muted">{read.has(i.id) ? "Read" : "Unread"}</span>
      </Button>)}
    </details>}
  </>;
}

export function FileStatus({ progress: p }: { progress: Progress }) {
  const { decisions } = useReading();
  const { review, api } = p;
  const changed = review.files.filter((f) => f.coverage?.changed || (decisions.has(f.path) && decisions.get(f.path)?.fingerprint !== f.fingerprint));
  const other = review.files.filter((f) => !fileApproved(f, decisions.get(f.path)) && !changed.includes(f));
  const impacts = review.impacts ?? [];
  return <>
    {review.git.kind === "unavailable" && <p className="text-warning">Comparison unavailable · {review.git.reason}</p>}
    {changed.length > 0 && <section className="grid min-w-0 gap-1 border-t border-border pt-3">
      <h3 className="font-semibold text-warning">Files changed since approval · {changed.length}</h3>
      {changed.map(({ path }) => <div key={path} className="flex min-w-0 items-center gap-2">
        <Button variant="ghost" size="choice" className="min-w-0 flex-1" onClick={() => p.file(path)}>
          <code className="min-w-0 flex-1 wrap-anywhere">{path}</code><ArrowRight aria-hidden />
        </Button>
        <FileHistory progress={p} path={path} />
      </div>)}
    </section>}
    {impacts.length > 0 && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <h3 className="font-semibold">Possible indirect impact · {impacts.length}</h3>
      {impacts.map((impact) => <div key={impact.token} className="flex min-w-0 flex-wrap items-center gap-2">
        <code className="min-w-0 grow basis-picker wrap-anywhere">{impact.path}</code>
        <FileHistory progress={p} path={impact.path} />
        {api && <ImpactButton api={api} review={review.review.id} impact={impact} onSaved={p.refresh} onItem={p.item} />}
      </div>)}
    </section>}
    {(p.journal.effects.length > 0 || p.journal.error) && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Recent edits</h3>
        <Button size="xs" variant="ghost" onClick={() => p.activity({ kind: "journal" })}>Change journal <ArrowRight aria-hidden /></Button>
      </div>
      {p.journal.error && <p className="text-warning">{p.journal.error}</p>}
      <Effects effects={p.journal.effects.slice(0, 3)} progress={p} />
    </section>}
    {other.length > 0 && <details className="border-t border-border pt-3">
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Files still to check · {other.length}</summary>
      {other.map(({ path, coverage, items }) => <Button key={path} variant="ghost" size="choice" onClick={() => p.file(path)}>
        <code className="min-w-0 flex-1 wrap-anywhere">{path}</code>
        <span className="text-xs text-fg-muted">{!items.length ? "No item" : coverage?.unmapped ? "Unmapped" :
          coverage?.total != null ? coverage.covered + " of " + coverage.total + " covered" : "Unchecked"}</span>
      </Button>)}
    </details>}
  </>;
}
