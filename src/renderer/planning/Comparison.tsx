import { useRef, type ReactNode, type RefObject, type ToggleEvent } from "react";
import { ChevronDown, ChevronRight, CircleCheck, GitCompareArrows, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Truncate } from "@/components/ui/truncate";
import { ScrollPane } from "@/components/ui/scroll-pane";
import { Spinner } from "@/components/ui/spinner";
import type { Plan, PlanCheckout } from "../../core/planning/types";
import { Lines } from "../page";

export function PlanSummary({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <summary className="flex min-w-0 cursor-pointer list-none items-start gap-1.5 rounded-sm py-1 text-sm font-medium outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring">
      <ChevronRight aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted transition-transform [details[open]>summary>&]:rotate-90" />
      <span className="min-w-0">{children}</span>
      {aside}
    </summary>
  );
}

function Checkout({ checkout, label }: { checkout: PlanCheckout; label: string }) {
  const { uncommitted: work } = checkout;
  return (
    <div className="grid min-w-0 gap-1 text-xs" data-checkout={checkout.path}>
      <details>
        <PlanSummary aside={work.clean && (
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-fg-muted">
            <CircleCheck aria-hidden className="size-3.5 text-success" />Clean
          </span>
        )}>
          {label} <span className="ml-1 font-mono text-xs font-normal text-fg-muted">{checkout.branch ?? checkout.head?.slice(0, 8) ?? "Detached"}</span>
        </PlanSummary>
        <p className="py-1 font-mono select-text">{checkout.path}</p>
      </details>
      {!work.clean && (
        <div className="grid gap-1 border-l-2 border-warning pl-3" data-plan-excluded>
          <p className="font-medium text-warning">Excluded from review</p>
          <p>Only commits are reviewed. Agents can still see local edits.</p>
          <p>{work.staged} staged · {work.unstaged} unstaged · {work.untracked} untracked{work.conflicted > 0 && ` · ${work.conflicted} conflicted`}</p>
          {work.overlapping.length > 0 && (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span>Different on disk</span>
              {work.overlapping.map((path) => <span key={path} className="font-mono">{path}</span>)}
            </div>
          )}
          {work.paths.some((p) => !work.overlapping.includes(p)) && (
            <details>
              <PlanSummary>Tracked edits</PlanSummary>
              {work.paths.map((p) => <p key={p} className="font-mono">{p}</p>)}
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export function PlanIdentity({ plan }: { plan: Plan }) {
  const { source, project, base, tip, totals } = plan;
  const excluded = !plan.checkout.uncommitted.clean || plan.tipCheckout?.uncommitted.clean === false;
  const subject = source.kind === "pull-request" ? source.repository + " #" + source.number
    : project.name + " · " + (tip.kind === "branch" ? tip.ref : tip.sha.slice(0, 8)) +
      " against " + (base.kind === "branch" ? base.ref : base.sha.slice(0, 8));
  return (
    <div className="flex min-w-0 max-w-dialog items-center gap-2 text-xs text-fg-muted">
      <GitCompareArrows aria-hidden className="size-4 shrink-0" />
      <Truncate>{subject}</Truncate>
      <span className="shrink-0">· {totals.files} changed {totals.files === 1 ? "file" : "files"}</span>
      {excluded && plan.questions.length > 0 && <span className="shrink-0 text-warning">Local edits excluded</span>}
    </div>
  );
}

// Keep the comparison above the scroller. Bring a newly opened section to the
// top only when there isn't room to read it where the reviewer opened it.
function revealDetails({ target, currentTarget: panel }: ToggleEvent<HTMLDivElement>) {
  if (!(target instanceof HTMLDetailsElement)) return;
  if (!target.open) {
    if (!panel.querySelector(":scope > details[open], [data-plan-checks][open], [data-plan-facts][open], [data-plan-claims][open]")) panel.scrollTop = 0;
    return;
  }
  const bounds = panel.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (rect.bottom > bounds.bottom && rect.top > bounds.top) {
    panel.scrollTop += rect.top - bounds.top;
  }
}

function Preview({ plan, panel }: { plan: Plan; panel: RefObject<HTMLDivElement | null> }) {
  const { source, tip, base, totals, checkout, tipCheckout } = plan;
  const pr = source.kind === "pull-request" ? source : null;
  const sameBranches = pr && tip.kind === "branch" && tip.ref === pr.tipBranch && base.kind === "branch" && base.ref === pr.baseBranch;
  const showFiles = !pr && totals.files <= 4 && checkout.uncommitted.clean && tipCheckout?.uncommitted.clean;
  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm wrap-anywhere" data-plan-preview>
      <div className="grid max-h-1/2 min-w-0 shrink-0 gap-1 overflow-y-auto px-5 pb-1 text-xs text-fg-muted">
        {pr && (
          <div className="grid gap-1" data-plan-pr>
            <p className="text-sm font-medium text-fg">{pr.provider === "github" ? "GitHub" : "Azure DevOps"} · {pr.repository} #{pr.number} · {pr.state}
              <span className="text-xs font-normal text-fg-muted">{pr.author && ` · ${pr.author}`}{pr.fork && " · fork"}</span>
            </p>
            {!sameBranches && <p>{pr.tipBranch} into {pr.baseBranch}</p>}
          </div>
        )}
        <p className="flex flex-wrap items-baseline gap-1.5">
          <span>{plan.commits} {plan.commits === 1 ? "commit" : "commits"} on</span>
          <bdi className="font-mono text-fg">{tip.kind === "branch" ? tip.ref : tip.sha.slice(0, 8)}</bdi>
          <span>against</span>
          <bdi className="font-mono text-fg">{base.kind === "branch" ? base.ref : base.sha.slice(0, 8)}</bdi>
        </p>
        {plan.notes.filter((note) => note.code !== "uncommitted" && (note.code !== "tip_not_checked_out" || tipCheckout)).map((note, i) => <p key={i} className="text-warning">{note.text}</p>)}
      </div>
      <ScrollPane ref={panel} tabIndex={-1} role="region" aria-label="Comparison details" onToggle={revealDetails} inset="none"
        className="mb-0 overscroll-contain px-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <details data-plan-files open={showFiles}>
          <PlanSummary>
            {totals.files} changed {totals.files === 1 ? "file" : "files"}<span className="ml-3 text-success">+{totals.added}</span> <span className="text-danger">−{totals.removed}</span>
            {totals.binary > 0 && ` · ${totals.binary} binary`}
          </PlanSummary>
          <ul className="grid max-h-picker gap-2 overflow-y-auto py-1 pl-4">
            {plan.files.map((file) => (
              <li key={file.path} className="flex flex-wrap items-baseline justify-between gap-1 text-xs">
                <span className="font-mono">{file.from && `${file.from} → `}{file.path}</span>
                <span className="flex items-center gap-1 text-fg-muted">{file.status} <Lines change={file} /></span>
              </li>
            ))}
          </ul>
        </details>
        <div className="my-1.5 grid min-w-0 gap-2 border-y border-border py-1.5">
          <Checkout checkout={checkout} label={plan.project.path !== plan.project.root ? "Selected worktree" : "Selected checkout"} />
          {tipCheckout && tipCheckout.path !== checkout.path && <Checkout checkout={tipCheckout} label="Checkout with the tip" />}
          {!tipCheckout && <p className="text-warning">No checkout has the tip. The review uses the committed comparison.</p>}
        </div>
        {plan.sameEdits?.length ? (
          <details data-plan-repeats>
            <PlanSummary>Repeated edits · {plan.sameEdits.reduce((n, group) => n + group.files.length, 0)} files</PlanSummary>
            <p className="text-xs text-fg-muted">The changed lines match after accounting for names taken from each path. Each file still needs its own evidence. Check for differences in how callers use it.</p>
            {plan.sameEdits.map(group => (
              <details key={group.typical} className="ml-3 py-1" data-repeat-example={group.typical}>
                <PlanSummary>
                  {group.files.length} files like <bdi className="font-mono text-xs wrap-anywhere">{group.typical}</bdi>
                </PlanSummary>
                <ul tabIndex={0} aria-label="Files with matching edits" className="grid max-h-picker min-w-0 gap-1 overflow-auto rounded-sm py-1 font-mono text-xs wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring">
                  {group.files.map(path => <li key={path}><bdi>{path}</bdi></li>)}
                </ul>
              </details>
            ))}
          </details>
        ) : null}
        {/* Give an expanded checks section room to align on its own summary.
            The preceding excluded paths can then scroll away as whole lines. */}
        <div className="pb-3 has-[[data-plan-checks][open]]:min-h-full">
          {pr && (
            <details data-plan-checks>
              <PlanSummary>PR checks and linked work</PlanSummary>
              <div className="grid gap-1 py-2">
                <p className="text-xs text-fg-muted">Provider checks at <span className="font-mono select-text">{tip.sha.slice(0, 12)}</span></p>
                {pr.checks === null ? "Checks unavailable" : pr.checks.length === 0 ? "No checks reported" : pr.checks.map((c, i) => <p key={i}>{c.name} · {c.state}</p>)}
                <p className="text-xs text-fg-muted">Local test runs are tracked separately.</p>
                {pr.linkedWork.map((w) => <p key={w.id}>Linked work · {w.id}{w.title && ` · ${w.title}`}</p>)}
                <p>{pr.conversations === null ? "Conversations unavailable" : `Conversations · ${pr.conversations}`}</p>
                {!!pr.verdicts?.length && (
                  <div className="mt-2 grid gap-1 text-xs text-fg-muted" data-pr-verdicts>
                    <p className="font-medium text-fg">Reviews on the pull request</p>
                    {pr.verdicts.map((v, i) => (
                      <p key={i}>{v.who} · {v.verdict.replaceAll("-", " ")} · {v.current === null ? "revision unknown" :
                        v.current ? "this revision" : "earlier revision"}</p>
                    ))}
                  </div>
                )}
              </div>
            </details>
          )}
          <div className="flex min-w-0 flex-wrap gap-x-4">
            <details data-plan-facts className="min-w-0 open:basis-full">
              <PlanSummary>Git facts and revisions</PlanSummary>
              <div className="grid min-w-0 gap-2 py-2">
                <div className="font-mono text-xs text-fg-muted select-text"><p>Base {base.sha}</p><p>Merge base {plan.mergeBase}</p><p>Tip {tip.sha}</p></div>
                {plan.facts.map((fact) => (
                  <div key={fact.id}>
                    <p>{fact.text}</p>
                    <p className="font-mono text-xs text-fg-muted">{fact.evidence.sha.slice(0, 8)} · {fact.evidence.paths.join(", ")}{fact.evidence.total > fact.evidence.paths.length && ` and ${fact.evidence.total - fact.evidence.paths.length} more`}</p>
                  </div>
                ))}
              </div>
            </details>
            {plan.claims.length > 0 && (
              <details data-plan-claims className="min-w-0 open:basis-full">
                <PlanSummary>{pr ? "PR and commit claims" : "Commit claims"} <span className="text-xs font-normal text-fg-muted">· unverified</span></PlanSummary>
                {plan.claims.map((claim, i) => (
                  <blockquote className="grid gap-1 py-2" key={i}>
                    <p className="text-xs font-medium text-fg-muted">
                      {{ description: "PR description", conversation: "PR comment", "linked-work": "Linked work", commit: "Commit message" }[claim.from]}
                      {claim.sha && <bdi className="font-mono" data-claim-commit={claim.sha}> · {claim.sha.slice(0, 12)}</bdi>}
                      {claim.who ? " · " + claim.who : " · Author unknown"}{claim.byAuthor && " · PR author"}
                      {claim.thread && " · " + (claim.thread === "wont-fix" ? "won’t fix" : claim.thread.replace("-", " "))}
                      {claim.truncated && " · excerpt"}
                    </p>
                    {claim.at && <p className="text-xs text-fg-muted" data-claim-location>
                      <span className="font-mono">{claim.at.path}{claim.at.line != null && "#" + claim.at.line}</span> · at time of comment · revision unknown
                    </p>}
                    <p className="whitespace-pre-wrap">{claim.text}</p>
                  </blockquote>
                ))}
              </details>
            )}
          </div>
        </div>
      </ScrollPane>
    </div>
  );
}

export type Inspection = { kind: "idle" | "loading" } | { kind: "failed"; message: string } | { kind: "ready"; plan: Plan };

export function Comparison({ inspection, refresh }: { inspection: Inspection; refresh: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  return (
    <section aria-label="Git comparison" className="group/comparison flex min-h-0 min-w-0 flex-1 flex-col" data-inspection={inspection.kind}>
      <div className="flex shrink-0 items-center gap-2 px-5 pt-5 pb-2">
        <GitCompareArrows aria-hidden className="size-4 text-fg-muted" />
        <h3 className="mr-auto text-base font-semibold">Git comparison</h3>
        {/* Overflow must not change the height of the pane we just measured. */}
        <div className="hidden group-has-[[data-more]]/comparison:flex">
          <Button size="xs" variant="ghost" onClick={() => {
            const el = panel.current;
            if (!el) return;
            el.focus({ preventScroll: true });
            el.scrollTop += Math.max(1, el.clientHeight - 32);
          }}>More <span className="in-data-[text-size=large]:sr-only">comparison </span>details<ChevronDown aria-hidden /></Button>
        </div>
        {inspection.kind !== "idle" && <Button variant="ghost" size="xs" aria-disabled={inspection.kind === "loading"}
          onClick={() => { if (inspection.kind !== "loading") refresh(); }} data-plan-refresh>
          <RefreshCw aria-hidden />{inspection.kind === "failed" ? "Try again" : "Refresh"}
        </Button>}
      </div>
      <div role="status" className="px-5 text-sm text-fg-muted">
        {inspection.kind === "idle" && "Choose a checkout and two branches or a pull request to see the commits, files and excluded edits."}
        {inspection.kind === "loading" && <span className="flex items-center gap-2"><Spinner aria-hidden /> Checking the comparison…</span>}
        {inspection.kind === "ready" && <span className="sr-only">{inspection.plan.totals.files} files changed. Comparison ready.</span>}
      </div>
      {inspection.kind === "failed" && <div className="overflow-y-auto px-5 pb-5">
        <Callout tone="danger" heading="Couldn't compare these revisions" role="alert"><p className="wrap-anywhere">{inspection.message}</p></Callout>
      </div>}
      {inspection.kind === "ready" && <Preview plan={inspection.plan} panel={panel} />}
    </section>
  );
}
