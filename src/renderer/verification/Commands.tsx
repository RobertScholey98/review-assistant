import { ArrowRight, Check, CircleAlert, CircleDashed, CircleX, LockKeyhole, Play, RefreshCw, RotateCw, Square, Terminal } from "lucide-react";
import type { ItemListing } from "../../core/types";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { Blocker, RunPlan, ServiceView, VerificationAction, VerificationView } from "../../core/verification/types";
import { staleWords } from "../../core/verification/readiness";
import { localTimestamp } from "../time";
import { failureLine, failureOffset, testReport } from "./diagnostic";
import { Commit } from "./Revision";
import { RouteChecks } from "./RouteLink";
import { movedWords, nextBlockedSuite, outcomeLabel, selectedTest, staleReasons, testLabel, testReasons } from "./status";
import "./output.css";

type Execute = (action: VerificationAction) => void;

function Command({ plan }: { plan: RunPlan }) {
  return (
    <div className="grid min-w-0 gap-2">
      {plan.source.kind === "manifest" && plan.source.state !== "committed" && (
        <div role="alert" className="text-warning">The script in package.json is {plan.source.state}. This runs your local copy.</div>
      )}
      {"previewUrl" in plan.source && <p className="text-sm text-fg-muted wrap-anywhere" data-project-source>
        {plan.source.kind === "t3" ? "t3.json · " + plan.source.state : "Local project setup"} · <span className="font-mono">{plan.source.previewUrl}</span>
      </p>}
      <Steps steps={plan.steps} />
      <details className="text-xs text-fg-muted">
        <summary className="cursor-pointer focus-visible:outline-2 focus-visible:outline-ring">Folder and environment</summary>
        <div className="mt-2 grid gap-1">
          <p className="font-mono wrap-anywhere">{plan.folder}</p>
          <p>Runs these commands directly in your shell. Only run scripts from a project you trust.</p>
          <p className="wrap-anywhere">Inherits {plan.inherits.join(", ") || "no environment variables"}.</p>
          {Object.keys(plan.sets).length > 0 && <p className="font-mono wrap-anywhere">{Object.entries(plan.sets).map(([k, v]) => k + "=" + v).join(" · ")}</p>}
        </div>
      </details>
    </div>
  );
}

function Steps({ steps }: Pick<RunPlan, "steps">) {
  return (
    <ol className="grid gap-1.5 rounded-md bg-canvas px-3 py-2">
      {steps.map((s) => (
        <li className="grid min-w-0 gap-0.5" key={s.name}>
          <span className="text-xs text-fg-muted wrap-anywhere">{s.name}</span>
          <span className="font-mono text-sm whitespace-pre-wrap wrap-anywhere select-text">{s.command}</span>
        </li>
      ))}
    </ol>
  );
}

function Log({ text, active, diagnostic, steps, plan, report, previous }: {
  text: string; active: boolean; diagnostic?: string; steps?: RunPlan["steps"]; plan?: RunPlan; report?: string; previous?: boolean;
}) {
  const scroll = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const line = useRef<HTMLSpanElement>(null);
  const at = text && diagnostic ? failureOffset(text, diagnostic) : -1;
  const different = steps && (steps.length !== plan?.steps.length ||
    steps.some((s, i) => s.command !== plan.steps[i]?.command || s.name !== plan.steps[i]?.name));
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const log = scroll.current;
    if (!open || !follow.current || !log) return;
    const height = parseFloat(getComputedStyle(log).lineHeight);
    log.scrollTop = line.current ? Math.round(line.current.offsetTop / height) * height : log.scrollHeight;
  }, [open, text, diagnostic]);
  if (!text?.trim() && !different) return active
    ? <p data-run-log className="flex items-center gap-2 text-xs text-fg-muted"><Terminal aria-hidden className="size-3.5" />No command output.</p>
    : null;
  return (
    <details className="min-w-0 border-t border-border pt-2" onToggle={({ currentTarget }) => {
      setOpen(currentTarget.open);
      if (currentTarget.open) currentTarget.scrollIntoView({ block: "nearest" });
    }}>
      <summary className="cursor-pointer py-1 font-medium">
        <Terminal aria-hidden className="mr-1.5 inline size-3.5 text-fg-muted" />
        {different ? "Previous command and output" : previous ? "Previous output" : "Output"}
        {report && <span className="ml-2 text-xs font-normal text-fg-muted tabular-nums">{report}</span>}
      </summary>
      {different && <Steps steps={steps} />}
      <div className="mt-2 rounded-md bg-app p-3">
        <pre className="relative overflow-auto font-mono text-xs/relaxed whitespace-pre-wrap wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
          data-run-log tabIndex={0} ref={scroll} aria-label="Command output"
          onScroll={({ currentTarget }) => { follow.current = currentTarget.scrollTop + currentTarget.clientHeight >= currentTarget.scrollHeight - 12; }}>
          {diagnostic && at >= 0 ? <>{text.slice(0, at)}<span ref={line} className="text-danger">{diagnostic}</span>{text.slice(at + diagnostic.length)}</> : text || "No command output."}
        </pre>
      </div>
    </details>
  );
}

type CommandProps = { data: VerificationView; busy: boolean; execute: Execute };
type TestsProps = CommandProps & {
  selected?: string; fromBlocker: boolean; select: (plan: string) => void; blockers: readonly Blocker[]; held?: boolean; decision: boolean;
  refresh: () => void; finish: () => void;
};

function SuiteIcon({ state }: { state: string }) {
  if (state === "Running") return <Spinner />;
  if (state === "Passed") return <Check className="size-4 text-success" aria-hidden />;
  if (state === "Not run") return <CircleDashed className="size-3.5 text-fg-muted" aria-hidden />;
  if (state === "Failed" || state === "Timed out") return <CircleX className="size-3.5 text-danger" aria-hidden />;
  return <CircleAlert className="size-3.5 text-warning" aria-hidden />;
}

export function TestCommands({ data, busy, execute, selected, fromBlocker, select, blockers, held, refresh, finish, decision }: TestsProps) {
  const test = selectedTest(data.tests, selected, data);
  const chosen = useRef<HTMLButtonElement>(null);
  const focusSuite = useRef(fromBlocker);
  useLayoutEffect(() => {
    // A Finish blocker replaces the focused button with a new panel.
    if (focusSuite.current) chosen.current?.focus({ preventScroll: true });
    focusSuite.current = false;
  }, [test?.plan]);
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest" });
  }, [test?.plan]);
  const unknown = data.checkout.kind !== "ok" || data.planProblem !== null;
  if (!test) return (
    <section className="grid justify-items-start gap-3" data-test-state={unknown ? "Unknown" : "Missing"}>
      <h3 className="flex items-center gap-2 text-lg font-semibold">
        <CircleAlert aria-hidden className="size-5 text-warning" />
        {data.checkout.reason ? "Test status unknown" : "No test command available"}
      </h3>
      {data.planProblem && <p>{data.planProblem}</p>}
      <p className="text-fg-muted">{data.checkout.reason
        ? "Check out the reviewed branch locally, then check again."
        : "Add or restore a test script in package.json. Once it’s committed, check again and run the suite to finish."}</p>
      {data.checkout.kind === "ok" && !!data.checkout.revision.uncommitted &&
        <p className="text-warning">This checkout also has local edits. Only a clean run counts for approval.</p>}
      <Button disabled={busy} onClick={refresh}><RefreshCw aria-hidden />Check again</Button>
    </section>
  );
  const plan = data.plans.find((p) => p.purpose === "test" && p.id === test.plan);
  const { run, failure } = test;
  const running = run?.outcome === "running";
  const current = testLabel(test, data);
  const stale = testReasons(test, data);
  const head = data.target.head;
  const required = data.tests.filter(t => t.required);
  const passed = required.filter(t => testLabel(t, data) === "Passed").length;
  const blocked = blockers.some(b => b.code === "tests_failed" && b.plan === test.plan);
  const failed = run?.outcome === "failed" || run?.outcome === "timed_out";
  const previousRun = !!run && !running && current !== "Local pass" && current !== outcomeLabel(run.outcome);
  const diagnostic = failed ? failureLine(run.log) : undefined;
  const next = nextBlockedSuite(data.tests, blockers, test.plan);
  const another = data.tests.find((t) => t.run?.outcome === "running" && t !== test);
  const unavailable = blockers.find((b) => b.code === "tests_missing" && !b.plan);
  const jump = (plan: string) => {
    focusSuite.current = true;
    select(plan);
  };
  const continueToFinish = required.length > 0 && passed === required.length && current === "Passed" && !held && !another && !blockers.some(b => b.code.startsWith("tests_"));
  const canChoose = !data.checkout.reason && !unknown;
  const localEdits = data.checkout.kind === "ok" && !!data.checkout.revision.uncommitted;
  return (
    <>
      <section className="grid min-w-0 gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h3 className="text-base font-semibold">Test suites</h3>
          <span role="status" className="flex items-center gap-1.5 text-sm text-fg-muted tabular-nums" data-suite-count>
            {busy ? <><Spinner />Updating suites…</> : unknown ? "Status unknown" :
              required.length ? `Required · ${passed} of ${required.length} passed` : "No required suites"}
          </span>
        </div>
        <p className="text-xs text-fg-muted">Select a suite to inspect its command. Checked suites must pass to finish.</p>
        {unavailable && <p className="text-warning">{unavailable.message}</p>}
        <ul aria-label="Test suites" className="grid max-h-menu gap-1 overflow-y-auto">
          {data.tests.map((t) => {
            const primary = t.requiredBy === "project";
            const locked = !canChoose || primary || !t.offered;
            const label = testLabel(t, data);
            const previous = t.failure && (t.failure.run !== t.run?.id || (label !== "Failed" && label !== "Timed out"));
            return (
              <li key={t.plan} className="flex min-h-8 min-w-0 items-center gap-3 pl-3" data-current={t === test || undefined}>
                <Checkbox checked={t.required} data-require-tests={t.plan} className="data-disabled:opacity-50 data-disabled:cursor-not-allowed"
                  aria-label={"Require " + t.plan + (primary ? " (project default)" : "")}
                  disabled={locked} readOnly={busy} aria-disabled={busy || locked}
                  onCheckedChange={(required) => {
                    if (busy || locked) return;
                    select(t.plan);
                    execute({ kind: "require_tests", plan: t.plan, required });
                  }} />
                <Button variant="ghost" size="choice" className="min-w-0 flex-1" aria-pressed={t === test} data-select-tests={t.plan}
                  ref={t === test ? chosen : undefined} onClick={() => select(t.plan)}>
                  <span className="flex min-w-0 flex-1 items-center gap-x-1.5 gap-y-1 @max-md:flex-wrap">
                    <span className="min-w-0 flex-1 font-mono wrap-anywhere @max-md:basis-full">{t.plan}</span>
                    <span className="w-meter shrink-0 text-xs text-fg-muted @max-md:w-auto">{primary ? "Project default" : t.required ? "Required" : "Optional"}</span>
                    <span className="ml-auto grid w-menu shrink-0 justify-items-end text-xs @max-md:w-auto">
                      <span className="flex items-center gap-1.5">
                        <SuiteIcon state={label} />{label}{!!t.run?.revision.uncommitted && label !== "Local pass" && " + edits"}
                      </span>
                      {previous && <span className="text-danger">Unresolved failure</span>}
                    </span>
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="grid min-w-0 gap-2 border-t border-border pt-3" data-test-plan={test.plan}>
        <div className="flex flex-wrap items-center gap-2" role="status" data-test-state={current}>
          <SuiteIcon state={running ? "Running" : current} />
          <h3 className="text-base font-semibold">{busy && !running && "Last check · "}{current}</h3>
          {run && !previousRun && <>
            {running && current !== "Running" && <span className="text-xs text-fg-muted">Running</span>}
            {run.revision.head !== head && <Commit head={run.revision.head} label="Run commit" compared={head} />}
            {!!run.revision.uncommitted && <span className="text-xs text-fg-muted">With local edits</span>}
            {run.detail && <span className="text-xs text-fg-muted wrap-anywhere">{run.detail}</span>}
            {!running && <time className="ml-auto text-xs text-fg-muted tabular-nums" dateTime={run.finishedAt ?? run.startedAt}>{localTimestamp(run.finishedAt ?? run.startedAt)}</time>}
          </>}
        </div>
        {!previousRun && diagnostic && <p data-test-diagnostic className="line-clamp-3 font-mono text-sm text-danger wrap-anywhere">{diagnostic}</p>}
        {another && <p className="text-fg-muted wrap-anywhere">Wait for {another.plan} to finish or select it to stop the run.</p>}
        {!!stale.length && run && !unknown && <p className="text-warning">
          This run used {staleWords(stale)}. {plan?.token && !running && !failure && !localEdits && "Rerun on the reviewed commit."}
        </p>}
        {current === "Local pass" && <p className="text-warning">This pass includes uncommitted files. Rerun on the clean commit for approval.</p>}
        {failure && <p className="text-danger wrap-anywhere" data-test-failure>
          {failure.run !== run?.id && <>{outcomeLabel(failure.outcome)} on <Commit head={failure.head} label="Unresolved failure commit" compared={head} />. {failure.detail}{" "}</>}
          {!plan ? "The failure is unresolved." : test.requiredBy === "project"
            ? "A clean pass on the reviewed commit is required to finish."
            : "A clean pass is still needed, even if this suite is optional."}
        </p>}
        {!failure && blocked && plan && <p className="text-warning">Run this suite again to finish.{test.requiredBy !== "project" && " Deselecting it keeps this result."}</p>}
        {previousRun && <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
          <span>Previous result · {outcomeLabel(run.outcome)}{!!run.revision.uncommitted && " with local edits"}</span>
          {run.revision.head !== head && <Commit head={run.revision.head} label="Run commit" compared={head} />}
          <time className="ml-auto tabular-nums" dateTime={run.finishedAt ?? run.startedAt}>{localTimestamp(run.finishedAt ?? run.startedAt)}</time>
          {run.detail && <p className="w-full wrap-anywhere">{run.detail}</p>}
          {diagnostic && <p data-test-diagnostic className="line-clamp-3 w-full font-mono wrap-anywhere">{diagnostic}</p>}
        </div>}
        {plan ? <Command plan={plan} /> : <>
          <p className="wrap-anywhere">{test.plan} · {unknown ? "The command can’t be checked." : "The project no longer offers this suite."}</p>
          {!unknown && (test.required || failure) && <>
            <p className="text-fg-muted">Restore the script to rerun it, or release this suite{failure && " and set aside its failure"} for this review.</p>
            <Button className="justify-self-start" disabled={busy || !canChoose || running} data-release-tests={test.plan}
              onClick={() => execute({ kind: "require_tests", plan: test.plan, required: false })}>Release removed suite</Button>
          </>}
        </>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {another ? <Button size="xs" variant="ghost" className="mr-auto" onClick={() => jump(another.plan)}>View running suite <ArrowRight aria-hidden /></Button>
            : next ? <Button size="xs" variant="ghost" className="mr-auto" aria-description={next} onClick={() => jump(next)}>Next blocked suite <ArrowRight aria-hidden /></Button>
            : null}
          {running ? (
            <Button disabled={busy} focusableWhenDisabled data-stop-tests onClick={() => execute({ kind: "stop_tests", run: run.id })}><Square aria-hidden />Stop tests</Button>
          ) : plan && (
            <Button key={plan.token} variant={continueToFinish || localEdits ? "outline" : "accent"} disabled={!plan.token || busy || held || !!another} focusableWhenDisabled={busy} data-run-tests onClick={() => {
              if (!plan.token) return;
              select(test.plan);
              // The command's last run as this dialog shows it, so a click made again after it started runs nothing more.
              execute({ kind: "run_tests", plan: plan.id, token: plan.token, previous: test.last });
            }}>
              {held || another || !plan.token ? <LockKeyhole aria-hidden /> : <Play aria-hidden />}{run ? "Rerun tests" : "Run tests"}{localEdits && " with edits"}
            </Button>
          )}
          {continueToFinish && <Button variant="accent" disabled={busy} focusableWhenDisabled onClick={finish}>{decision ? "View decision" : "Go to Finish"} <ArrowRight aria-hidden /></Button>}
        </div>
      </section>
      {run && <Log key={run.id} text={run.log} active={running} previous={previousRun} diagnostic={diagnostic} steps={run.steps} plan={plan}
        report={!running && run.log ? testReport(run.log) : undefined} />}
    </>
  );
}

function ServiceHealth({ service }: { service: ServiceView }) {
  const { state, earlierFailure: earlier, problems, cause } = service;
  return (
    <>
      {state.kind === "failed" && <p data-service-problem="failed" role="alert" className="text-danger wrap-anywhere">{state.reason}</p>}
      {problems.filter((p) => p.code !== "route" && !(p.code === "failed" && state.kind === "failed")).map((p) => (
        <p key={p.code} data-service-problem={p.code} role="status" className="text-warning wrap-anywhere">{p.message}</p>
      ))}
      {cause && !problems.some((p) => state.kind === "starting" && p.code === "failed" && p.message.includes(cause)) &&
        <div className="grid gap-1 wrap-anywhere" data-service-cause>
          <h4 className="text-xs font-medium text-danger">First error</h4>
          <p className="font-mono">{cause}</p>
        </div>}
      {earlier && <div className="grid gap-1 text-sm wrap-anywhere" data-earlier-failure>
        <h4 className="flex flex-wrap items-center gap-1.5 font-medium">Earlier failure <Commit head={earlier.head} label="Earlier failure commit" />
          <time className="text-xs text-fg-muted" dateTime={earlier.at}>{localTimestamp(earlier.at)}</time>
        </h4>
        <p>{earlier.reason}</p>
        {earlier.cause && <p className="font-mono">{earlier.cause}</p>}
      </div>}
    </>
  );
}

export function ServiceCommands({ data, busy, execute, route, setup, items }: CommandProps & {
  route?: string; setup?: ReactNode; items?: readonly ItemListing[];
}) {
  const plans = data.plans.filter((p) => p.purpose === "service");
  const [selected, set] = useState<string>();
  const service = data.service && { ...data.service, stale: staleReasons(data.service, data) };
  const state = service?.state;
  const active = state && ["starting", "ready", "stopping"].includes(state.kind);
  const last = plans.find((p) => p.id === service?.plan);
  const moved = state?.kind === "ready" ? movedWords(state) : null;
  const plan = active ? last : plans.find((p) => p.id === selected) ?? plans.find(p => p.source.kind === "project") ?? last ?? plans.find((p) => p.primary) ?? plans[0];
  const phase = state ? { starting: "Starting…", ready: "Running", stopped: "Stopped", stopping: "Stopping…", failed: "Failed to run" }[state.kind] : "Not running";
  const launch = () => {
    if (!plan?.token) return;
    execute(active && service ? { kind: "restart_service", run: service.run, plan: plan.id, token: plan.token } :
      { kind: "start_service", plan: plan.id, token: plan.token });
  };
  return (
    <>
      <section className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">{active ? "Restart command" : "Start command"}</h3>
          {plans.length > 1 && plan && (
            <Select value={plan.id} disabled={!!active || busy} items={plans.map((p) => ({ value: p.id, label: p.id }))} onValueChange={(p) => set(p ?? undefined)}>
              <SelectTrigger className="max-w-full" aria-label="Service command"><SelectValue /></SelectTrigger>
              <SelectContent>{plans.map((p) => <SelectItem key={p.id} value={p.id}>{p.id}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {setup && <div className="ml-auto">{setup}</div>}
        </div>
        {data.projectProblem && <p role="alert" className="text-sm text-warning">{data.projectProblem}</p>}
        {plan ? <>
          <Command plan={plan} />
          {!active && <p className="text-xs text-fg-muted">Runs local project code. Startup checks the preview page or site root.</p>}
        </> : <p className="text-fg-muted">{active ? "The running script is missing. Stop the app to choose another command." : setup ? "Set a start command in Project setup or add a preview script to t3.json." : data.planProblem ?? "Add a dev, start or serve script to package.json to run the application."}</p>}
      </section>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <div role="status" className="mr-auto flex flex-wrap items-center gap-1.5 font-medium" data-service-state={state?.kind ?? "idle"}>
          {state?.kind === "starting" || state?.kind === "stopping" ? <Spinner /> :
            state?.kind === "ready" ? <Check className="size-4 text-success" aria-hidden /> :
            state?.kind === "failed" ? <CircleX className="size-4 text-danger" aria-hidden /> : null}
          {phase}
          {service && <span className="font-mono text-xs text-fg-muted wrap-anywhere">{service.plan}{!!service.revision.uncommitted && " + local edits"}</span>}
          {service && service.revision.head !== data.target.head && <Commit head={service.revision.head} label="Application commit" compared={data.target.head} />}
          {state?.kind === "ready" && <span className="font-mono text-xs text-fg-muted">{state.origin}</span>}
        </div>
        {active && service && <Button disabled={busy || state?.kind === "stopping"} data-stop-service
          onClick={() => execute({ kind: "stop_service", run: service.run })}><Square aria-hidden />Stop</Button>}
        {plan && <Button key={plan.token} variant={active ? "outline" : "accent"} disabled={busy || !plan.token || state?.kind === "stopping"} onClick={launch}
          data-run-service={active ? "restart" : "start"}>{active ? <RotateCw aria-hidden /> : <Play aria-hidden />}{active ? "Restart" : state?.kind === "failed" ? "Try again" : "Run application"}</Button>}
      </div>
      {moved && <p data-service-moved role="status" className="text-sm text-fg-muted wrap-anywhere">{moved}</p>}
      {service && <ServiceHealth service={service} />}
      {active && service && !!service.stale.length && !service.problems.some(p => p.code === "outdated") &&
        <p role="status" className="text-warning">Application out of date. It started on {staleWords(service.stale)}. Restart to check this revision.</p>}
      {service && state?.kind === "ready" && !data.checkout.reason && <RouteChecks key={service.run} service={service} busy={busy} execute={execute}
        items={items} route={route ?? (state.printed?.slice(state.origin.length) || "/")} />}
      {service && <Log key={"log/" + service.run} text={service.log} active={!!active} diagnostic={service.cause ?? undefined}
        steps={service.steps} plan={plan} />}
    </>
  );
}
