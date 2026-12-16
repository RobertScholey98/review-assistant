import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { CircleAlert, ListChecks, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Tabs } from "@/components/ui/tabs";
import { Hint } from "@/components/ui/tooltip";
import type { ReviewView } from "../../core/types";
import type { Blocker, Completion, VerificationAction } from "../../core/verification/types";
import type { Api } from "../api";
import { ServiceCommands, TestCommands } from "./Commands";
import { Finish } from "./Finish";
import { ReadingContext } from "../readingState";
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
      <Button variant="ghost" onClick={() => onOpen(tab)} aria-label="Run and verify" aria-description={hint} data-verification>
        {running || review.service?.state.kind === "starting" ? <Spinner /> : warning ? <CircleAlert aria-hidden className="text-warning" /> : <ListChecks aria-hidden />}
        <span className="hidden xl:inline">{label}</span>
      </Button>
    </Hint>
  );
}

type Action = VerificationAction | { kind: "finish"; token: string } | { kind: "suggest"; token: string };
type VerifyProps = {
  review: ReviewView; api: Api; initial: RunTab; route?: string; onClose: () => void;
  onVisit: (blocker: Blocker) => void; onRefresh: () => void;
};

export function Verify(props: VerifyProps) {
  return <ReviewChecks key={props.review.review.id} {...props} />;
}

/** A passive refresh cannot mask a command result. Multiple updates only queue one fresh read. */
function ReviewChecks({ review, api, initial, route, onClose, onVisit, onRefresh }: VerifyProps) {
  const id = review.review.id;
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
  }, [api, id, onRefresh]);

  useEffect(() => {
    void load();
  }, [load, review]);
  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      ++serial.current;
      request.current = null;
    };
  }, [load]);
  // Most updates are delivered by the review event stream. If the provider's status arrives
  // before its final message, read again without starting another session.
  useEffect(() => {
    if (state?.suggestion?.kind !== "writing") return;
    const timer = setTimeout(() => void load(), 3000);
    return () => clearTimeout(timer);
  }, [load, state]);
  const data = state?.verification;
  const issue = data?.checkout.reason;
  const changed = !!state?.head && (review.git.kind !== "ok" || review.git.tipSha !== state.head);
  useEffect(() => {
    if (changed) onRefresh();
  }, [changed, onRefresh]);
  const execute = (action: VerificationAction) => void load(action);
  const inspect = (b: Blocker) => {
    if (b.code.startsWith("tests_")) { select(b.plan); setTab("tests"); }
    else { onClose(); onVisit(b); }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="form" data-verify data-no-dive>
        <DialogHeader heading="Run and verify">
          <Hint side="bottom" label="Check the latest revision">
            <Button aria-label="Refresh checks" size="icon" variant="ghost" disabled={busy} data-refresh-checks
              onClick={() => { setError(""); if (changed) onRefresh(); void load(); }}>{checking ? <Spinner /> : <RefreshCw aria-hidden />}</Button>
          </Hint>
        </DialogHeader>
        <DialogDescription className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3 text-xs text-fg-muted">
          <span className="font-medium text-fg wrap-anywhere">{review.project.name}</span>
          <span className="font-mono wrap-anywhere">{review.review.tip}</span>
          {state?.head && <span className="font-mono">{state.head.slice(0, 8)}</span>}
        </DialogDescription>
        <div className="flex h-10 shrink-0 items-center border-b border-border px-3">
          <Tabs<RunTab> value={tab} onValueChange={(next) => {
            select(undefined);
            setTab(next);
            if (next === "finish") void load();
          }} itemData="verify-tab" aria-label="Run and verify"
            tabs={[{ value: "application", label: "Application" }, { value: "tests", label: "Tests" }, { value: "finish", label: "Finish" }]} />
        </div>
        <DialogBody key={tab} data-verify-page={tab} className="min-w-0 gap-3">
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
          {changed && <p role="status" className="text-warning">The comparison changed. Refresh checks to verify the current revision.</p>}
          {!state ? (!error && <p className="flex items-center gap-2 text-fg-muted"><Spinner />Checking this revision…</p>) :
            changed ? null :
            tab === "finish" ? <Finish api={api} review={id} state={state} visit={inspect} busy={checking}
              recheck={() => { setError("Couldn’t confirm this revision. Nothing was copied."); void load(); }}
              suggest={() => state.token && void load({ kind: "suggest", token: state.token })}
              finish={() => state.token && void load({ kind: "finish", token: state.token })} /> :
            !data ? <p className="text-fg-muted" data-test-state={tab === "tests" ? "Unknown" : undefined}>
              {tab === "tests" && "Test status unknown. "}Check out the reviewed branch locally to run commands on it.
            </p> : (
              <>
                {issue && <p role="alert" className="text-warning wrap-anywhere">{issue}</p>}
                {data.checkout.kind === "ok" && !!data.checkout.revision.uncommitted && (
                  <p className="text-warning">Local edits will be included. A clean run is required to finish this review.</p>
                )}
                {tab === "tests" ? <TestCommands initial={plan} blockers={state.readiness.blockers} data={data} execute={execute} busy={busy} />
                  : <ServiceCommands data={data} route={route} execute={execute} busy={busy} />}
              </>
            )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
