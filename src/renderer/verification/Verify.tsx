import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { MADE_TITLE, madeLine, type Notice } from "../notice";
import { useRefusal } from "../workspace/outcomes";
import { Commit } from "./Revision";
import { ProjectSetup } from "../Projects";
import { ServiceCommands, TestCommands } from "./Commands";
import { Finish } from "./Finish";
import { ReadingContext } from "../readingState";
import { WindowControls } from "../navigation/Controls";
import { plainLabel } from "../navigation/copy";
import { readyDraft, selectedTest, verificationInputs, verifySummary, type DraftSource } from "./status";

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
type Destination = Pick<Blocker, "chain" | "thread" | "target" | "item" | "path"> & {
  code: Blocker["code"] | "current_file";
};
type VerifyProps = {
  review: ReviewView; api: Api; initial: RunTab; route?: string; onClose: () => void;
  onVisit: (destination: Destination, returnToTests?: boolean) => void; onRefresh: () => void;
  checkoutCheck?: number;
  onFinished?: (id: ReviewView["review"]["id"]) => void;
  showNotice?: (notice: Notice) => void;
};

/** What the user tried, for a refusal that comes once the dialog has gone. A check of a page only reads, so it has none. */
const TRIED: Partial<Record<Action["kind"], string>> = {
  run_tests: "Couldn't run the tests", stop_tests: "Couldn't stop the tests", require_tests: "Couldn't change the required tests",
  start_service: "Couldn't start the application", stop_service: "Couldn't stop the application", restart_service: "Couldn't restart the application",
  finish: "Couldn't finish the review", suggest: "Couldn't ask for a PR draft",
};

export function Verify(props: VerifyProps) {
  return <ReviewChecks key={props.review.review.id} {...props} />;
}

/** A passive refresh cannot mask a command result. Multiple updates only queue one fresh read. */
function ReviewChecks({ review, checkoutCheck, api, initial, route, onClose, onVisit, onRefresh, onFinished, showNotice }: VerifyProps) {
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
  // `made` marks what is no failure: a command the server ran and could not answer with. It reads as news, not as an alert.
  const [error, setError] = useState<{ message: string; action: boolean; made?: true }>();
  const refusal = useRefusal(id, showNotice);
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected || document.activeElement !== document.body) return;
    if (tab === "tests") {
      // A completed command can replace Run or Stop. Focus the selected suite,
      // never a new command or a changed consent token.
      dialog.current?.querySelector<HTMLElement>('[data-select-tests][aria-pressed="true"]')?.focus();
    } else if (tab !== "finish") return;
    // A successful retry, or changed evidence, can remove a recovery or
    // suggestion button. Never override a deliberate move to another control.
    if (tab === "finish") {
      // Finish can be reached with the heading scrolled away. Return to the
      // receipt, without transferring focus to the exit that replaces Finish.
      if (focused.current.hasAttribute("data-finish-review")) {
        const receipt = dialog.current?.querySelector<HTMLElement>('[data-completion="finished"] h3');
        receipt?.focus({ preventScroll: true });
        receipt?.scrollIntoView({ block: "nearest" });
      }
      if (document.activeElement === document.body) dialog.current?.querySelector<HTMLElement>("[data-pr-body], [data-finish-home]")?.focus();
    }
    if (document.activeElement === document.body) dialog.current?.querySelector<HTMLElement>("[data-refresh-checks]")?.focus();
  }, [state, tab]);
  const serial = useRef(0);
  const request = useRef<"read" | "action" | null>(null);
  const updated = useRef(false);
  // Keep the identity of an open draft through a failed read. Drop all commands,
  // suggestions and authority to finish until verification succeeds again.
  const invalidate = () => setState(previous => previous && ({
    head: previous.head, ownership: previous.ownership, verification: null,
    readiness: { ready: false, blockers: [] }, draft: null, completedAt: null, token: null,
  }));
  const load = useCallback(async (intent?: Action | "refresh" | "copy"): Promise<Completion | undefined> => {
    const action = typeof intent === "string" ? undefined : intent;
    if (request.current === "action" || (!intent && request.current)) { updated.current = true; return; }
    const turn = ++serial.current;
    request.current = action || intent === "copy" ? "action" : "read";
    updated.current = false;
    setBusy(!!action);
    setChecking(!!intent);
    const lost = (why: string) => {
      const tried = action && TRIED[action.kind];
      if (tried) refusal(tried, why);
    };
    try {
      const r = action?.kind === "finish" ? await api.finish(id, action.token)
        : action?.kind === "suggest" ? await api.suggestDraft(id, action.token)
        : await api.verify(id, action);
      const unread = action && !r.ok && r.error.code === "applied" ? r.error : null;
      if (serial.current !== turn) {
        if (unread) {
          refusal(MADE_TITLE, unread.message, undefined, "info");
          onRefresh();
        } else if (!r.ok) lost(r.error.message);
        return;
      }
      if (unread) {
        // Done all the same, with no state to show for it. The checks are read again once this request has ended, and
        // the review with them. Until then nobody knows how they stand, so the earlier results go: a run that has just
        // failed must not show its last pass, with Finish beside it.
        setError({ message: madeLine(unread), action: true, made: true });
        invalidate();
        updated.current = true;
        onRefresh();
        return;
      }
      if (!r.ok) {
        setError({ message: r.error.message, action: !!action });
        invalidate();
        if (action) updated.current = true;
        return;
      }
      if (updated.current && intent === "copy") {
        // An intervening change requires another check. Do not apply a late
        // success or transfer the user's clipboard request to the queued read.
        invalidate();
        return;
      }
      setState(r.data);
      if (r.data.completedAt) onFinished?.(id);
      setError(previous => !intent && previous?.action ? previous : undefined);
      if (action) onRefresh();
      return r.data;
    } catch {
      const message = action?.kind === "suggest" ? "Couldn’t confirm the request. Check Writer details before trying again."
        : "Couldn’t verify this revision. Refresh checks to try again.";
      if (serial.current !== turn) return void lost(message);
      invalidate();
      setError({ action: !!action, message });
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
  }, [api, id, onRefresh, onFinished, refusal]);

  // If a sibling review has a writer, the app-wide list hears about it
  // before this review's files change. Recheck the actual checkout on the server.
  const otherWriters = controls?.reviews?.filter(r => r.id !== id && r.projectId === review.review.projectId && r.activity?.active)
    .map(r => r.id + "/" + r.activity?.active).sort().join(",");
  const parked = JSON.stringify(Array.from(useContext(ReadingContext)?.parked ?? []));
  const inputs = useMemo(() => verificationInputs(review), [review]);
  const periodic = checkoutCheck ?? review;
  useEffect(() => {
    void load();
  }, [load, inputs, parked, periodic, otherWriters]);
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
    (review.ownership ?? "mine") !== state.ownership ||
    (data && (data.target.id !== id || data.target.head !== state.head)));
  useEffect(() => {
    if (changed) onRefresh();
  }, [changed, onRefresh]);
  // The Application tab holds words: a page path, and the project's setup in a dialog of its own. A check that fails, as
  // every one does while the server is away, would drop them with the page, so the last page stays mounted behind it.
  // It is hidden and busy then, so no command on it can be run until a check succeeds.
  const kept = useRef<typeof data>(undefined);
  if (data) kept.current = data;
  const application = tab === "application" ? kept.current : undefined;
  const shown = !!data && !changed;
  // A visit to Tests unmounts Finish. Remember the draft the reviewer saw,
  // never a draft from an unseen check or from another comparison.
  const current = useMemo(() => state && readyDraft(state), [state]);
  const [previous, remember] = useState<DraftSource>();
  useLayoutEffect(() => {
    if (changed || !state?.head) remember(undefined);
    else if (tab === "finish" && current) remember(current);
    else remember(last => last?.head === state.head && last?.ownership === state.ownership ? last : undefined);
  }, [tab, changed, state, current]);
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
  const refresh = () => { setError(undefined); if (changed) onRefresh(); void load("refresh"); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent ref={dialog} onFocusCapture={e => { focused.current = e.target; }} initialFocus={activeTab} size="page" className="@container max-w-sheet" data-verify data-no-dive>
        <DialogHeader heading={<span className="@max-md:sr-only">Run and verify</span>}>
          <div className="flex min-w-0 flex-1 items-center gap-1 pl-1">
            <DialogDescription className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
              <Truncate className="font-medium text-fg @max-pair:sr-only">{review.project.name}</Truncate>
              <span className="@max-pair:hidden" aria-hidden>·</span>
              <Truncate className="font-mono">{review.review.tip}</Truncate>
            </DialogDescription>
            {state?.head && !changed && (tab !== "finish" || !current) && <Commit head={state.head} label="Reviewed commit" project={review.project.name} branch={review.review.tip} />}
          </div>
          <Tabs<RunTab> value={tab} onValueChange={(next) => {
            setFromBlocker(false);
            setTab(next);
            void load("refresh");
          }} itemData="verify-tab" aria-label="Run and verify"
            tabs={[{ value: "application", label: "Application" }, { value: "tests", label: "Tests" }, { value: "finish", label: "Finish" }]} />
          <Hint side="left" label="Check the latest revision" hoverOnly>
            <Button aria-label="Refresh checks" aria-description="Check the latest revision" size="icon" variant="ghost" disabled={busy} data-refresh-checks
              onClick={refresh}>{checking ? <Spinner /> : <RefreshCw aria-hidden />}</Button>
          </Hint>
        </DialogHeader>
        <DialogBody key={tab} data-verify-page={tab} className="min-w-0 content-start gap-3 wrap-anywhere">
          {error && (error.made ? <p role="status" className="text-fg-muted wrap-anywhere" data-verify-made>{error.message}</p>
            : <p role="alert" className="text-danger wrap-anywhere">{error.message}</p>)}
          {changed && <p role="status" className="text-warning">The comparison changed. Use Refresh checks to load the new revision.</p>}
          {!state ? (!error && <p className="flex items-center gap-2 text-fg-muted"><Spinner />Checking this revision…</p>) :
            changed ? null :
            tab === "finish" ? <Finish key={state.ownership + "/" + state.head} api={api} review={id} state={state} previous={previous} visit={inspect} busy={checking}
              comparison={review} openFile={path => {
                onClose();
                onVisit({ code: "current_file", path });
              }}
              home={controls ? () => { onClose(); controls.onHome(); } : undefined}
              recheck={() => load("copy")} refresh={refresh}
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
                      <p className="font-semibold">Checkout in use{other && " · " + plainLabel(other.title)}</p>
                      <p className="text-fg-muted wrap-anywhere">{held.title}</p>
                      {suite && blocker && (other || (!held.otherReview && held.target)) &&
                        <p className="mt-1 text-xs text-fg-muted"><span className="font-medium text-fg">Back to Tests</span> returns here without running a command.</p>}
                    </div>
                    {blocker && (held.otherReview ? other : held.target) && (
                      <Button onClick={() => inspect(blocker)}>{other ? "Open review" : "View activity"}</Button>
                    )}
                  </div>
                )}
                {tab === "tests" && <TestCommands held={!!held} selected={plan} select={select} fromBlocker={fromBlocker}
                    refresh={refresh} finish={() => dialog.current?.querySelector<HTMLButtonElement>('[data-verify-tab="finish"]')?.focus()}
                    decision={!!current?.completedAt} blockers={state.readiness.blockers} data={data} execute={execute} busy={checking} />}
              </>
            )}
          {application && <div hidden={!shown} className="grid min-w-0 content-start gap-3" data-application>
            <ServiceCommands data={application} route={route} execute={execute} busy={busy || !shown}
              items={review.items} setup={<ProjectSetup api={api} onSaved={refresh} showNotice={showNotice}
                project={{ id: review.project.id, name: review.project.name, path: review.project.repoPath, environment: application.environment ?? null }} />} />
          </div>}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
