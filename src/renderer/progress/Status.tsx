import { CheckoutStatus } from "./Checkout";
import { ArrowRight, Bookmark, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ItemListing } from "../../core/types";
import { progressLabel, roles, sessionStatus, sessionTitle } from "./labels";
import { attentionRows } from "./attention";
import { requestOutcome, workSummary, workTitle } from "./work";
import { FileList } from "./FileList";
import { reminderLink, reminderStatus } from "../feedback/reminders";
import { savedNotes } from "../feedback/notes";
import { targetName } from "../feedback/conversation";
import { comparisonLabel } from "../feedback/evidence";
import { useReading } from "../readingState";
import { ImpactButton, ScanLimits } from "../history/Impacts";
import { Effects, FileHistory, type Progress } from "./Changes";
import { fileApproved, needsInput } from "./model";

export type Verify = (tab: "application" | "tests" | "finish") => void;

export function Attention({ progress: p, verify }: { progress: Progress; verify?: Verify }) {
  const rows = attentionRows(p.review);
  function open(to: typeof rows[number]["to"]) {
    switch (to.kind) {
      case "agent": return (p.changeAgent ?? p.overview)();
      case "application":
      case "tests": return verify ? verify(to.kind) : p.overview();
      case "chain": return p.chain(to.chain);
      case "file": return p.file(to.path);
      case "item": return p.item(to.id);
      case "overview": return p.overview();
      default: return p.activity(to);
    }
  }
  const latest = p.review.sessions?.[0];
  return <>
    {rows.length > 0 && <section className="grid min-w-0 gap-1 border-l-2 border-warning pl-3" data-status-attention>
      <h3 className="font-semibold text-warning">Needs your attention · {rows.length}</h3>
      {rows.map((row) => <Button key={row.key} variant="ghost" size="choice" onClick={() => open(row.to)} data-attention-chain={row.to.kind === "chain" ? row.to.chain : undefined} data-repair-agent={row.to.kind === "agent" || undefined}>
        <span className="min-w-0 flex-1 wrap-anywhere">{row.title}<span className="line-clamp-2 font-normal text-fg-muted">{row.detail}</span></span>
        <ArrowRight aria-hidden />
      </Button>)}
    </section>}
    {latest?.last && !rows.some(row => row.to.kind === "session" && row.to.key === latest.key) &&
      <Button size="choice" variant="ghost" onClick={() => p.activity({ kind: "session", key: latest.key })} data-status-latest>
        <span className="min-w-0 flex-1 wrap-anywhere">
          Latest session · {roles[latest.role]} · {sessionStatus(latest)}
          <span className="line-clamp-1 text-xs font-normal text-fg-muted">{sessionTitle(p.review, latest)} · {new Date(latest.last.at).toLocaleString()}</span>
        </span>
        <ArrowRight aria-hidden />
      </Button>}
  </>;
}

export function ReviewWork({ progress: p }: { progress: Progress }) {
  const { review } = p;
  const active = review.coordination?.assignments.filter((a) =>
    !["done", "cancelled"].includes(a.state) && !needsInput(a, review.coordination?.writers[a.id])) ?? [];
  const queued = active.filter((a) => a.state === "queued").length;
  const leases = review.coordination?.leases ?? [];
  if (!active.length && !leases.length) return null;
  return <section className="grid min-w-0 gap-1 border-t border-border pt-3">
    <h3 className="font-semibold">Implementation</h3>
    {queued > 0 && <p className="text-xs text-fg-muted">{queued} queued · One writer can use a checkout at a time. Waiting work starts automatically when it’s free.</p>}
    {leases.map((lease) => <CheckoutStatus key={lease.checkout + "/" + lease.holder.kind + "/" + lease.holder.id + "/" + lease.state + "/" + lease.since} progress={p} lease={lease} />)}
    {active.map((a) => <Button key={a.id} size="choice" variant="ghost" onClick={() => p.activity({ kind: "assignment", id: a.id })}>
      <span className="min-w-0 flex-1 wrap-anywhere">{workTitle(review, a)}
        <span className="line-clamp-2 font-normal text-fg-muted">{workSummary(review, a)}</span>
      </span><ArrowRight aria-hidden />
    </Button>)}
  </section>;
}

export function ReadingList({ progress: p, items }: { progress: Progress; items: readonly ItemListing[] }) {
  const { read, parked, reminders, notes, noteSources } = useReading();
  const remaining = items.filter((i) => i.approval.state !== "approved");
  const flagged = items.filter((i) => parked.has(i.id) || notes.has(i.id) || i.approval.state === "stale");
  return <>
    {flagged.length > 0 && <section className="grid min-w-0 gap-1 border-t border-border pt-3">
      <h3 className="font-semibold">Revisit · {flagged.length}</h3>
      {flagged.map((i) => {
        const reminder = reminders.get(i.id);
        const linked = reminder && reminderLink(reminder, p.review);
        const request = linked?.question.kind === "request" && p.review.coordination?.assignments.flatMap(a => a.requests)
          .find(r => r.review === p.review.review.id && r.chain === linked.chain.n && r.seq === linked.question.seq);
        const sources = savedNotes(i.id, notes.get(i.id) ?? "", noteSources.get(i.id));
        return <div key={i.id} className="grid min-w-0 gap-1">
          <Button variant="ghost" size="choice" onClick={() => p.item(i.id)}>
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="flex flex-wrap items-center gap-1 text-xs">
                {parked.has(i.id) && <><Bookmark aria-hidden className="text-warning" />Parked</>}
                {notes.has(i.id) && <><StickyNote aria-hidden className="text-fg-muted" />Private note</>}
                {i.approval.state === "stale" && <span className="text-warning">Changed since approval</span>}
              </span>
              {progressLabel(p.review, i.title)}
              {reminder && <span className="block font-normal whitespace-pre-wrap text-fg-muted" data-status-reminder>
                {request && request.outcome ? requestOutcome(request) + " · " + request.text : reminderStatus(reminder, p.review)}
                {reminder.text && " · " + reminder.text}
              </span>}
              {sources.map(({ about, seen, text }, index) => <span key={index} className="mt-2 grid min-w-0 gap-0.5 font-normal" data-status-note>
                <span className="text-xs text-fg-muted">
                  {about.kind !== "item" ? targetName(about, p.review) : seen ? "Whole item" : "Original selection unknown"}
                  {seen && <> · <code>{seen.tip.slice(0, 8)}</code> · {comparisonLabel(seen, p.review.git)}</>}
                </span>
                {"quote" in about && <span className="line-clamp-2 border-l-2 border-border-strong pl-2 text-xs whitespace-pre-wrap text-fg-muted">{about.quote}</span>}
                <span className="whitespace-pre-wrap">{text}</span>
              </span>)}
            </span>
            <ArrowRight aria-hidden />
          </Button>
          {linked && <Button size="xs" className="justify-self-start" onClick={() => p.chain(linked.chain.n)} data-status-reminder-link>
            {linked.chain.ask?.clarification?.question === linked.question.seq ? "Reply to clarification" : linked.reply ? "Open linked reply" : "Open linked conversation"} <ArrowRight aria-hidden />
          </Button>}
        </div>;
      })}
    </section>}
    {remaining.length > 0 && <details className="border-t border-border pt-3">
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Still to approve · {remaining.length}</summary>
      {remaining.map((i) => <Button variant="ghost" size="choice" key={i.id} onClick={() => p.item(i.id)}>
        <span className="min-w-0 flex-1 wrap-anywhere">{progressLabel(p.review, i.title)}</span>
        <span className="text-xs text-fg-muted">{read.has(i.id) ? "Read" : "Unread"}</span>
      </Button>)}
    </details>}
  </>;
}

export function FileStatus({ progress: p }: { progress: Progress }) {
  const { decisions } = useReading();
  const { review, api } = p;
  const changed = review.files.filter((f) => f.coverage?.changed || (decisions.has(f.path) && decisions.get(f.path)?.fingerprint !== f.fingerprint));
  const changedPaths = new Set(changed.map((file) => file.path));
  const other = review.files.filter((f) => !fileApproved(f, decisions.get(f.path)) && !changedPaths.has(f.path));
  const impacts = review.impacts ?? [];
  return <>
    {review.git.kind === "unavailable" && <p className="text-warning">Comparison unavailable · {review.git.reason}</p>}
    {changed.length > 0 && <section className="grid min-w-0 gap-1 border-t border-border pt-3">
      <h3 className="font-semibold text-warning">Files changed since approval · {changed.length}</h3>
      <FileList rows={changed} name="changed files">{({ path }) => <div key={path} className="flex min-w-0 items-center gap-2">
        <Button variant="ghost" size="choice" className="min-w-0 flex-1" onClick={() => p.file(path)}>
          <code className="min-w-0 flex-1 wrap-anywhere">{path}</code><ArrowRight aria-hidden />
        </Button>
        <FileHistory progress={p} path={path} />
      </div>}</FileList>
    </section>}
    <ScanLimits notes={review.impactNotes} />
    {impacts.length > 0 && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <h3 className="font-semibold">Possible indirect impact · {impacts.length}</h3>
      <FileList rows={impacts} name="possible impacts">{(impact) => <div key={impact.token} className="flex min-w-0 flex-wrap items-center gap-2">
        <code className="min-w-0 grow basis-picker wrap-anywhere">{impact.path}</code>
        <FileHistory progress={p} path={impact.path} />
        {api && <ImpactButton api={api} review={review.review.id} impact={impact} onSaved={p.refresh} onItem={p.item} />}
      </div>}</FileList>
    </section>}
    {(p.journal.effects.length > 0 || p.journal.error) && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Recent edits</h3>
        <Button size="xs" variant="ghost" onClick={() => p.activity({ kind: "journal" })}>Change journal <ArrowRight aria-hidden /></Button>
      </div>
      {p.journal.error && <p className="text-warning">{p.journal.error}</p>}
      <Effects effects={p.journal.effects.slice(0, 3)} progress={p} preview />
    </section>}
    {other.length > 0 && <details className="border-t border-border pt-3">
      <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Files still to check · {other.length}</summary>
      <FileList rows={other} name="unchecked files">{({ path, coverage, items }) => <Button key={path} variant="ghost" size="choice" onClick={() => p.file(path)}>
        <code className="min-w-0 flex-1 wrap-anywhere">{path}</code>
        <span className="text-xs text-fg-muted">{!items.length ? "No item" : coverage?.unmapped ? "Unmapped" :
          coverage?.total != null ? coverage.covered + " of " + coverage.total + " covered" : "Unchecked"}</span>
      </Button>}</FileList>
    </details>}
  </>;
}
