import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { CircleAlert, ListChecks, LockKeyhole, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Tabs } from "@/components/ui/tabs";
import { Truncate } from "@/components/ui/truncate";
import { Hint } from "@/components/ui/tooltip";
import type { ReviewView } from "../../core/types";
import type { Blocker, Completion, VerificationAction } from "../../core/verification/types";
import type { Api } from "../api";
import { Commit } from "./Revision";
import { ServiceCommands, TestCommands } from "./Commands";
import { Finish } from "./Finish";
import { ReadingContext } from "../readingState";
import { WindowControls } from "../navigation/Controls";
import { plainLabel } from "../navigation/copy";
import { selectedTest, verifySummary } from "./status";

export type RunTab = "application" | "tests" | "finish";

// One detour per window. Carry only the suite name through a visit to the
// writer, never the command, consent token, or readiness from before the trip.
let interrupted: { id: ReviewView["review"]["id"]; plan: string } | undefined;

export function VerifyTrigger({ review, onOpen }: { review: ReviewView; onOpen: (tab: RunTab) => void }) {
  const reading = useContext(ReadingContext);
  if (review.review.settledAt) return null;
  const { tab, label, hint, running, warning } = verifySummary(review, [
    ...Array.from(reading?.parked ?? [], (item) => ({ kind: "park" as const, item, value: true })),
    ...Array.from(reading?.decisions.values() ?? []),
  ]);
  const resume = interrupted?.id === review.review.id ? interrupted.plan : undefined;
  const description = resume ? "Return to Tests · " + resume + " · " + hint : hint;
  return (
    <Hint label={description} side="left">
      <Button variant="ghost" onClick={() => onOpen(resume ? "tests" : tab)} aria-label="Run and verify" aria-description={description} aria-haspopup="dialog" data-verification>
        {running || review.service?.state.kind === "starting" ? <Spinner /> : warning ? <CircleAlert aria-hidden className="text-warning" /> : <ListChecks aria-hidden />}
        {label}
      </Button>
    </Hint>
  );
}

type Action = VerificationAction | { kind: "finish"; token: string } | { kind: "suggest"; token: string };
type VerifyProps = {
  review: ReviewView; api: Api; initial: RunTab; route?: string; onClose: () => void;
  onVisit: (blocker: Blocker, returnToTests?: boolean) => void; onRefresh: () => void;
  onFinished?: (id: ReviewView["review"]["id"]) => void;
};

export function Verify(props: VerifyProps) {
  return <ReviewChecks key={props.review.review.id} {...props} />;
}

/** A passive refresh cannot mask a command result. Multiple updates only queue one fresh read. */
function ReviewChecks({ review, api, initial, route, onClose, onVisit, onRefresh, onFinished }: VerifyProps) {
  const id = review.review.id;
  const controls = useContext(WindowControls);
  const dialog = useRef<HTMLDivElement>(null);
  const activeTab = () => dialog.current?.querySelector<HTMLElement>('[data-verify-tab][aria-selected="true"]') ?? true;
  const [tab, setTab] = useState(initial);
  const [fromBlocker, setFromBlocker] = useState(false);
  const [plan, select] = useState(() => interrupted?.id === id ? interrupted.plan : undefined);
  useEffect(() => {
    if (interrupted?.id === id) interrupted = undefined;
  }, [id]);
  const [state, setState] = useState<Completion>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  const request = useRef<"read" | "action" | null>(null);
  const updated = useRef(false);
  const load = useCallback(async (action?: Action) => {
    if (request.current === "action" || (!action && request.current)) { updated.current = true; return; }
    const turn = ++serial.current;
    request.current = action ? "action" : "read";
    setBusy(!!action);
    setChecking(true);
    try {
      const r = action?.kind === "finish" ? await api.finish(id, action.token)
        : action?.kind === "suggest" ? await api.suggestDraft(id, action.token)
        : await api.verify(id, action);
      if (serial.current !== turn) return;
      if (!r.ok) {
        setError(r.error.message);
        setState(undefined);
        if (action) updated.current = true;
        return;
      }
      setState(r.data);
      if (r.data.completedAt) onFinished?.(id);
      if (action) { setError(""); onRefresh(); }
    } catch {
      if (serial.current !== turn) return;
      setState(undefined);
      setError(action?.kind === "suggest" ? "Couldn’t confirm the request. Check Activity before trying again." : "Couldn’t verify this revision. Refresh checks to try again.");
    } finally {
      if (serial.current === turn) {
        request.current = null;
        setBusy(false);
        setChecking(false);
        if (updated.current) {
          updated.current = false;
          void load();
        }
      }
    }
  }, [api, id, onRefresh, onFinished]);

  // If a sibling review has a writer, the app-wide list hears about it
  // before this review's files change. Recheck the actual checkout on the server.
  const otherWriters = controls?.reviews?.filter(r => r.id !== id && r.projectId === review.review.projectId && r.activity?.active)
    .map(r => r.id + "/" + r.activity?.active).sort().join(",");
  useEffect(() => {
    void load();
  }, [load, review, otherWriters]);
  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      ++serial.current;
      request.current = null;
    };
  }, [load]);
  // A writer in another review can release our checkout without a local event.
  // Refresh the decision only. A test always needs an explicit click.
  useEffect(() => {
    if (state?.suggestion?.kind !== "writing" && !state?.testHold) return;
    const timer = setTimeout(() => void load(), 3000);
    return () => clearTimeout(timer);
  }, [load, state]);
  const data = state?.verification;
  const issue = data?.checkout.reason;
  const changed = !!state?.head && (review.git.kind !== "ok" || review.git.tipSha !== state.head ||
    (data && data.target.head !== state.head));
  useEffect(() => {
    if (changed) onRefresh();
  }, [changed, onRefresh]);
  const execute = (action: VerificationAction) => void load(action);
  const held = state?.testHold;
  const blocker = held && state?.readiness.blockers.find(b => b.key === "work:" + held.id);
  const other = held?.otherReview && controls?.reviews?.find(r => r.id === held.otherReview);
  const suite = data && selectedTest(data.tests, plan, data);
  const inspect = (b: Blocker) => {
    if (b.code.startsWith("tests_")) {
      if (!suite) {
        dialog.current?.querySelector<HTMLButtonElement>('[data-verify-tab="tests"]')?.focus();
        return;
      }
      select(b.plan);
      setFromBlocker(true);
      setTab("tests");
      return;
    }
    const writer = blocker?.key === b.key ? held : undefined;
    if (writer?.otherReview && (!other || !controls)) { setTab("tests"); void load(); return; }
    if (writer && suite) interrupted = { id, plan: suite.plan };
    onClose();
    if (writer && other && controls) {
      controls.onReview(other.id, { page: { kind: "overview" }, work: writer.target, status: !writer.target, returnToTests: !!suite });
    } else if (writer && suite) onVisit(b, true);
    else onVisit(b);
  };
  const hasCommands = data && (tab === "tests" ? data.tests.length > 0 : data.service || data.plans.some(p => p.purpose === "service"));
  const refresh = () => { setError(""); if (changed) onRefresh(); void load(); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent ref={dialog} initialFocus={activeTab} size="page" className="max-w-sheet" data-verify data-no-dive>
        <DialogHeader heading="Run and verify">
          <Hint side="left" label="Check the latest revision">
            <Button aria-label="Refresh checks" size="icon" variant="ghost" disabled={busy} data-refresh-checks
              onClick={refresh}>{checking ? <Spinner /> : <RefreshCw aria-hidden />}</Button>
          </Hint>
        </DialogHeader>
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-3">
          <div className="flex shrink-0 self-stretch">
            <Tabs<RunTab> value={tab} onValueChange={(next) => {
              setFromBlocker(false);
              setTab(next);
              void load();
            }} itemData="verify-tab" aria-label="Run and verify"
              tabs={[{ value: "application", label: "Application" }, { value: "tests", label: "Tests" }, { value: "finish", label: "Finish" }]} />
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <DialogDescription className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
              <Truncate className="font-medium text-fg">{review.project.name}</Truncate>
              <span aria-hidden>·</span>
              <Truncate className="font-mono">{review.review.tip}</Truncate>
            </DialogDescription>
            {state?.head && !changed && <Commit head={state.head} label="Reviewed commit" />}
          </div>
        </div>
        <DialogBody key={tab} data-verify-page={tab} className="min-w-0 content-start gap-3 wrap-anywhere">
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
          {changed && <p role="status" className="text-warning">The comparison changed. Use Refresh checks to load the new revision.</p>}
          {!state ? (!error && <p className="flex items-center gap-2 text-fg-muted"><Spinner />Checking this revision…</p>) :
            changed ? null :
            tab === "finish" ? <Finish api={api} review={id} state={state} visit={inspect} busy={checking}
              home={controls ? () => { onClose(); controls.onHome(); } : undefined}
              recheck={() => { setError("Couldn’t confirm this revision. Nothing was copied."); void load(); }}
              suggest={() => state.token && void load({ kind: "suggest", token: state.token })}
              finish={() => state.token && void load({ kind: "finish", token: state.token })} /> :
            !data ? <section className="grid gap-2" data-test-state={tab === "tests" ? "Unknown" : undefined}>
              <h3 className="text-lg font-semibold">{tab === "tests" ? "Test status unknown" : "Checkout unavailable"}</h3>
              <p className="text-fg-muted">Check out <span className="font-mono">{review.review.tip}</span> locally, then use Refresh checks.</p>
              <Button className="justify-self-start" disabled={checking} onClick={refresh}><RefreshCw aria-hidden />Check again</Button>
            </section> : (
              <>
                {issue && <p role="alert" className="text-warning wrap-anywhere">{issue}</p>}
                {data.checkout.kind === "ok" && !!data.checkout.revision.uncommitted && hasCommands && (
                  <p className="text-warning">Commands include local edits. Run tests from a clean checkout to finish.</p>
                )}
                {tab === "tests" && held && (
                  <div role="status" data-test-hold className="flex flex-wrap items-center gap-3 rounded-md bg-canvas px-3 py-3">
                    <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0 self-start text-warning" />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">Tests can run when the checkout is free</p>
                      <p className="text-fg-muted wrap-anywhere">{held.title}{other && " · " + plainLabel(other.title)}</p>
                      {suite && blocker && (other || (!held.otherReview && held.target)) &&
                        <p className="mt-1 text-xs text-fg-muted">Back to Tests in Activity returns to <span className="font-mono">{suite.plan}</span> without running it.</p>}
                    </div>
                    {blocker && (held.otherReview ? other : held.target) && (
                      <Button onClick={() => inspect(blocker)}>{other ? "Open review" : "View activity"}</Button>
                    )}
                  </div>
                )}
                {tab === "tests" ? <TestCommands held={!!held} selected={plan} select={select} fromBlocker={fromBlocker}
                    refresh={refresh} finish={() => dialog.current?.querySelector<HTMLButtonElement>('[data-verify-tab="finish"]')?.focus()}
                    blockers={state.readiness.blockers} data={data} execute={execute} busy={busy} />
                  : <ServiceCommands data={data} route={route} execute={execute} busy={busy} />}
              </>
            )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
