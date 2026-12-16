import { useCallback, useEffect, useRef, useState } from "react";
import { CircleCheck, Play, RefreshCw } from "lucide-react";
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

export type RunTab = "application" | "tests" | "finish";

export function VerifyTrigger({ review, onOpen }: { review: ReviewView; onOpen: (tab: RunTab) => void }) {
  if (review.review.settledAt) return null;
  const service = review.service?.state;
  const running = review.tests?.some((t) => t.run?.outcome === "running");
  const problem = review.tests?.some((t) => t.required && t.run && t.run.outcome !== "running" && (t.run.outcome !== "passed" || t.stale.length));
  const approved = review.items.length && review.items.every((i) => i.approval.state === "approved") && review.files.every((file) => file.coverage?.approved);
  const tab = running || problem ? "tests" : approved ? "finish" : "application";
  const label = running ? "Testing…" : problem ? "Check tests" : approved ? "Finish" : service?.kind === "ready" ? "Running" : "Run";
  return (
    <Hint label="Run the application, check tests and finish the review" side="left">
      <Button variant="ghost" onClick={() => onOpen(tab)} aria-label="Run and verify" data-verification>
        {running || service?.kind === "starting" ? <Spinner /> : approved ? <CircleCheck aria-hidden /> : <Play aria-hidden />}
        <span className="hidden xl:inline">{label}</span>
      </Button>
    </Hint>
  );
}

/** Each response is bound to the open review. A passive refresh cannot mask a command result. */
export function Verify({ review, api, initial, route, onClose, onVisit, onRefresh }: {
  review: ReviewView; api: Api; initial: RunTab; route?: string; onClose: () => void;
  onVisit: (blocker: Blocker) => void; onRefresh: () => void;
}) {
  const id = review.review.id;
  const [tab, setTab] = useState(initial);
  const [state, setState] = useState<Completion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  const active = useRef(false);
  const waiting = useRef(false);
  const updated = useRef(false);
  const load = useCallback(async (action?: VerificationAction | { kind: "finish"; token: string }) => {
    if (active.current || (!action && waiting.current)) { updated.current = true; return; }
    const turn = ++serial.current;
    if (action) { active.current = true; setBusy(true); }
    else waiting.current = true;
    try {
      const r = action?.kind === "finish" ? await api.finish(id, action.token) : await api.verify(id, action);
      if (serial.current !== turn) return;
      if (!r.ok) {
        setError(r.error.message);
        if (action) updated.current = true;
        else setState(undefined);
        return;
      }
      setState(r.data);
      if (action) { setError(""); onRefresh(); }
    } catch {
      if (serial.current === turn) setError("Couldn’t verify this revision. Refresh before running anything again.");
    } finally {
      if (!action) waiting.current = false;
      else {
        active.current = false;
        if (serial.current === turn) setBusy(false);
      }
      if (serial.current === turn && updated.current) {
        updated.current = false;
        void load();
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
      waiting.current = false;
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
  const changed = state?.head && review.git.kind === "ok" && review.git.tipSha !== state.head;
  const inspect = (b: Blocker) => {
    if (b.code.startsWith("tests_")) setTab("tests");
    else { onClose(); onVisit(b); }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="form" data-verify data-no-dive>
        <DialogHeader heading="Run and verify">
          <Hint side="bottom" label="Check the latest revision">
            <Button aria-label="Refresh checks" size="icon" variant="ghost" disabled={busy} data-refresh-checks
              onClick={() => { setError(""); void load(); }}><RefreshCw aria-hidden /></Button>
          </Hint>
        </DialogHeader>
        <DialogDescription className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3 text-xs text-fg-muted">
          <span className="font-medium text-fg wrap-anywhere">{review.project.name}</span>
          <span className="font-mono wrap-anywhere">{review.review.tip}</span>
          {state?.head && <span className="font-mono">{state.head.slice(0, 8)}</span>}
        </DialogDescription>
        <div className="flex h-10 shrink-0 items-center border-b border-border px-3">
          <Tabs<RunTab> value={tab} onValueChange={setTab} itemData="verify-tab" aria-label="Run and verify"
            tabs={[{ value: "application", label: "Application" }, { value: "tests", label: "Tests" }, { value: "finish", label: "Finish" }]} />
        </div>
        <DialogBody key={tab} data-verify-page={tab} className="gap-4">
          {error && <p role="alert" className="text-danger wrap-anywhere">{error}</p>}
          {changed && <p role="status" className="text-warning">The branch has moved. Checking the new revision…</p>}
          {!state ? (!error && <p className="flex items-center gap-2 text-fg-muted"><Spinner />Checking this revision…</p>) :
            tab === "finish" ? <Finish api={api} review={id} state={state} visit={inspect} busy={busy || !!changed} onStale={setState}
              finish={() => state.token && void load({ kind: "finish", token: state.token })} /> :
            !data ? <p className="text-fg-muted">Check out the reviewed branch locally to run commands on it.</p> : (
              <>
                {issue && <p role="alert" className="text-warning wrap-anywhere">{issue}</p>}
                {data.checkout.kind === "ok" && !!data.checkout.revision.uncommitted && (
                  <p className="text-warning">Local edits will be included. A clean run is required to finish this review.</p>
                )}
                {tab === "tests" ? <TestCommands data={data} execute={(action) => void load(action)} busy={busy} />
                  : <ServiceCommands data={data} route={route} execute={(action) => void load(action)} busy={busy} />}
              </>
            )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
