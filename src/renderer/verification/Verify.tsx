import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { CircleAlert, ListChecks, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Tabs } from "@/components/ui/tabs";
import { Truncate } from "@/components/ui/truncate";
import { Hint } from "@/components/ui/tooltip";
import type { ReviewView } from "../../core/types";
import type { Blocker, Completion, VerificationAction } from "../../core/verification/types";
import type { Api } from "../api";
import { ServiceCommands, TestCommands } from "./Commands";
import { Finish } from "./Finish";
import { ReadingContext } from "../readingState";
import { WindowControls } from "../navigation/Controls";
import { plainLabel } from "../navigation/copy";
import { verifySummary } from "./status";

export type RunTab = "application" | "tests" | "finish";

export function VerifyTrigger({ review, onOpen }: { review: ReviewView; onOpen: (tab: RunTab) => void }) {
  const reading = useContext(ReadingContext);
  if (review.review.settledAt) return null;
  const { tab, label, hint, running, warning } = verifySummary(review, [
    ...Array.from(reading?.parked ?? [], (item) => ({ kind: "park" as const, item, value: true })),
    ...Array.from(reading?.decisions.values() ?? []),
  ]);
  return (
    <Hint label={hint} side="left">
      <Button variant="ghost" onClick={() => onOpen(tab)} aria-label="Run and verify" aria-description={hint} aria-haspopup="dialog" data-verification>
        {running || review.service?.state.kind === "starting" ? <Spinner /> : warning ? <CircleAlert aria-hidden className="text-warning" /> : <ListChecks aria-hidden />}
        {label}
      </Button>
    </Hint>
  );
}

type Action = VerificationAction | { kind: "finish"; token: string } | { kind: "suggest"; token: string };
type VerifyProps = {
  review: ReviewView; api: Api; initial: RunTab; route?: string; onClose: () => void;
  onVisit: (blocker: Blocker) => void; onRefresh: () => void;
  onFinished?: (id: ReviewView["review"]["id"]) => void;
};

export function Verify(props: VerifyProps) {
  return <ReviewChecks key={props.review.review.id} {...props} />;
}

/** A passive refresh cannot mask a command result. Multiple updates only queue one fresh read. */
function ReviewChecks({ review, api, initial, route, onClose, onVisit, onRefresh, onFinished }: VerifyProps) {
  const id = review.review.id;
  const controls = useContext(WindowControls);
  const [tab, setTab] = useState(initial);
  const [plan, select] = useState<string>();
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
  const inspect = (b: Blocker) => {
    if (b.code.startsWith("tests_")) { select(b.plan); setTab("tests"); }
    else if (b.key === blocker?.key && held?.otherReview) {
      if (!other || !controls) { setTab("tests"); void load(); return; }
      onClose();
      controls.onReview(other.id, { page: { kind: "overview" }, work: held.target, status: !held.target });
    } else { onClose(); onVisit(b); }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="page" className="max-w-sheet" data-verify data-no-dive>
        <DialogHeader heading="Run and verify">
          <Hint side="bottom" label="Check the latest revision">
            <Button aria-label="Refresh checks" size="icon" variant="ghost" disabled={busy} data-refresh-checks
              onClick={() => { setError(""); if (changed) onRefresh(); void load(); }}>{checking ? <Spinner /> : <RefreshCw aria-hidden />}</Button>
          </Hint>
        </DialogHeader>
        <DialogDescription className="flex shrink-0 items-center gap-2 px-4 pt-3 text-xs text-fg-muted">
          <Truncate className="font-medium text-fg">{review.project.name}</Truncate>
          <span aria-hidden>·</span>
          <Truncate className="font-mono">{review.review.tip}</Truncate>
          {state?.head && !changed && <Hint label={state.head} side="bottom">
            <span tabIndex={0} className="shrink-0 font-mono focus-visible:outline-2 focus-visible:outline-ring" aria-label={"Reviewed commit " + state.head}>@ {state.head.slice(0, 8)}</span>
          </Hint>}
        </DialogDescription>
        <div className="flex h-10 shrink-0 items-center border-b border-border px-3">
          <Tabs<RunTab> value={tab} onValueChange={(next) => {
            select(undefined);
            setTab(next);
            void load();
          }} itemData="verify-tab" aria-label="Run and verify"
            tabs={[{ value: "application", label: "Application" }, { value: "tests", label: "Tests" }, { value: "finish", label: "Finish" }]} />
        </div>
        <DialogBody key={tab} data-verify-page={tab} className="min-w-0 content-start gap-3 wrap-anywhere">
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
          {changed && <p role="status" className="text-warning">The comparison changed. Use Refresh checks to load the new revision.</p>}
          {!state ? (!error && <p className="flex items-center gap-2 text-fg-muted"><Spinner />Checking this revision…</p>) :
            changed ? null :
            tab === "finish" ? <Finish api={api} review={id} state={state} visit={inspect} busy={checking}
              recheck={() => { setError("Couldn’t confirm this revision. Nothing was copied."); void load(); }}
              suggest={() => state.token && void load({ kind: "suggest", token: state.token })}
              finish={() => state.token && void load({ kind: "finish", token: state.token })} /> :
            !data ? <p className="text-fg-muted" data-test-state={tab === "tests" ? "Unknown" : undefined}>
              {tab === "tests" && "Test status unknown. "}Check out {review.review.tip} locally, then use Refresh checks.
            </p> : (
              <>
                {issue && <p role="alert" className="text-warning wrap-anywhere">{issue}</p>}
                {data.checkout.kind === "ok" && !!data.checkout.revision.uncommitted && (
                  <p className="text-warning">Commands include local edits. Run tests from a clean checkout to finish.</p>
                )}
                {tab === "tests" && held && (
                  <div role="status" data-test-hold className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">Tests can run when the checkout is free</p>
                      <p className="text-fg-muted wrap-anywhere">{held.title}{other && " · " + plainLabel(other.title)}</p>
                    </div>
                    {blocker && (held.otherReview ? other : held.target) && (
                      <Button variant="ghost" onClick={() => inspect(blocker)}>{other ? "Open review" : "View activity"}</Button>
                    )}
                  </div>
                )}
                {tab === "tests" ? <TestCommands held={!!held} initial={plan} blockers={state.readiness.blockers} data={data} execute={execute} busy={busy} />
                  : <ServiceCommands data={data} route={route} execute={execute} busy={busy} />}
              </>
            )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
