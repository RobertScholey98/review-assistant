import { Check, CircleAlert, Pause, Play, RotateCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { Blocker, RunPlan, ServiceView, VerificationAction, VerificationView } from "../../core/verification/types";
import { staleWords } from "../../core/verification/readiness";
import { RouteChecks } from "./RouteLink";
import { outcomeLabel, revisionName, selectedTest, staleReasons, testLabel, testReasons } from "./status";

const short = (sha: string) => sha.slice(0, 8);
type Execute = (action: VerificationAction) => void;

function Command({ plan }: { plan: RunPlan }) {
  return (
    <div className="grid min-w-0 gap-2">
      {plan.source.kind === "manifest" && plan.source.state !== "committed" && (
        <div role="alert" className="text-warning">The script in package.json is {plan.source.state}. This runs your local copy.</div>
      )}
      <ol className="grid gap-1.5 border-l-2 border-border-strong pl-3">
        {plan.steps.map((s) => (
          <li className="grid min-w-0 gap-0.5" key={s.name}>
            <span className="text-xs text-fg-muted wrap-anywhere">{s.name}</span>
            <span className="font-mono text-sm whitespace-pre-wrap wrap-anywhere">{s.command}</span>
          </li>
        ))}
      </ol>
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

function Log({ text, active }: { text: string; active: boolean }) {
  const scroll = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [text]);
  if (!text && !active) return null;
  return (
    <section className="grid min-w-0 gap-2">
      <h3 className="font-medium">Output</h3>
      <pre className="max-h-picker overflow-auto rounded-md bg-app p-3 font-mono text-xs/relaxed whitespace-pre-wrap wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
        data-run-log tabIndex={0} ref={scroll} aria-label="Command output"
        onScroll={({ currentTarget }) => { follow.current = currentTarget.scrollTop + currentTarget.clientHeight >= currentTarget.scrollHeight - 12; }}>
        {text || "Waiting for output…"}
      </pre>
    </section>
  );
}

type CommandProps = { data: VerificationView; busy: boolean; execute: Execute };

export function TestCommands({ data, busy, execute, initial, blockers, held }: CommandProps & { initial?: string; blockers: readonly Blocker[]; held?: boolean }) {
  const [selected, set] = useState(() => selectedTest(data.tests, initial, data)?.plan);
  const test = selectedTest(data.tests, selected, data);
  const chosen = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // A Finish blocker replaces the focused button with a new panel.
    if (initial) chosen.current?.focus();
  }, [initial]);
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest" });
  }, [test?.plan]);
  const unknown = data.checkout.kind !== "ok" || data.planProblem !== null;
  if (!test) return <p className="text-fg-muted" data-test-state={unknown ? "Unknown" : "Missing"}>
    {data.planProblem ?? (unknown ? "Test status unknown." : "No known test command. Add a test script to package.json.")}
  </p>;
  const plan = data.plans.find((p) => p.purpose === "test" && p.id === test.plan);
  const { run, failure } = test;
  const running = run?.outcome === "running";
  const current = testLabel(test, data);
  const stale = testReasons(test, data);
  const head = data.target.head;
  const required = data.tests.filter(t => t.required);
  const passed = required.filter(t => testLabel(t, data) === "Passed").length;
  const blocked = blockers.some(b => b.code === "tests_failed" && b.plan === test.plan);
  const another = data.tests.find((t) => t.run?.outcome === "running" && t !== test);
  const unavailable = blockers.find((b) => b.code === "tests_missing" && !b.plan);
  const canChoose = !busy && !data.checkout.reason && !unknown;
  return (
    <>
      <section className="grid min-w-0 gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h3 className="font-semibold">Test suites</h3>
          {!!required.length && !unknown && <span className="text-xs text-fg-muted" data-suite-count>
            Required · {passed}/{required.length} passed on <span className="font-mono">{short(head)}</span>
          </span>}
        </div>
        <p className="text-xs text-fg-muted">Check a box to require a suite. Select its name to review and run the command.</p>
        {unavailable && <p className="text-warning">{unavailable.message}</p>}
        <ul aria-label="Test suites" className="max-h-menu overflow-y-auto">
          {data.tests.map((t) => {
            const primary = t.requiredBy === "project";
            const label = testLabel(t, data);
            const previous = t.failure && (t.failure.run !== t.run?.id || (label !== "Failed" && label !== "Timed out"));
            return (
              <li key={t.plan} className="flex min-w-0 items-center gap-3 rounded-md px-3" data-current={t === test || undefined}>
                <Checkbox checked={t.required} data-require-tests={t.plan} aria-label={"Require " + t.plan + (primary ? " (project default)" : "")}
                  disabled={!canChoose || primary || !t.offered}
                  onCheckedChange={(required) => {
                    set(t.plan);
                    execute({ kind: "require_tests", plan: t.plan, required });
                  }} />
                <Button variant="ghost" size="choice" className="min-w-0 flex-1" aria-pressed={t === test} data-select-tests={t.plan}
                  ref={t === test ? chosen : undefined} onClick={() => set(t.plan)}>
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                    <span className="font-mono wrap-anywhere">{t.plan}</span>
                    <span className="text-xs text-fg-muted">{primary ? "Project default" : t.required ? "Required" : "Optional"}</span>
                  </span>
                  <span className="grid min-w-0 max-w-picker text-right text-xs">
                    <span className={label === "Failed" || label === "Timed out" ? "text-danger" : undefined}>
                      {label}{t.run && <> · <span className="font-mono">{revisionName(t.run.revision.head, head)}</span>
                        {!!t.run.revision.uncommitted && " + edits"}</>}
                    </span>
                    {previous && t.failure && <span className="text-danger">Unresolved failure · {revisionName(t.failure.head, head)}</span>}
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="grid min-w-0 gap-2 border-t border-border pt-3" data-test-plan={test.plan}>
        {plan ? <Command plan={plan} /> : <>
          <p className="wrap-anywhere">{test.plan} · {unknown ? "The command can’t be checked." : "The project no longer offers this suite."}</p>
          {!unknown && (test.required || failure) && <>
            <p className="text-fg-muted">Restore the script to rerun it, or release this suite{failure && " and set aside its failure"} for this review.</p>
            <Button className="justify-self-start" disabled={!canChoose || running} data-release-tests={test.plan}
              onClick={() => execute({ kind: "require_tests", plan: test.plan, required: false })}>Release removed suite</Button>
          </>}
        </>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="grid gap-0.5" role="status" data-test-state={current}>
            <span className="flex flex-wrap items-center gap-1.5 font-medium">
              {running ? <Spinner /> : current === "Passed" ? <Check className="size-4 text-success" aria-hidden /> : run ? <CircleAlert className="size-4 text-warning" aria-hidden /> : <Pause className="size-4 text-fg-muted" aria-hidden />}
              {current}
              {run && <span className="text-xs text-fg-muted">
                {current !== outcomeLabel(run.outcome) && current !== "Local pass" && "· " + outcomeLabel(run.outcome) + " · "}
                <span className="font-mono">{revisionName(run.revision.head, head)}</span>
                {!!run.revision.uncommitted && " + local edits"}
              </span>}
            </span>
            {run && !running && <span className="text-xs text-fg-muted">{new Date(run.finishedAt ?? run.startedAt).toLocaleString()}</span>}
          </div>
          {running ? (
            <Button disabled={busy} data-stop-tests onClick={() => execute({ kind: "stop_tests", run: run.id })}><Square aria-hidden />Stop tests</Button>
          ) : plan && (
            <Button key={plan.token} variant="accent" disabled={!plan.token || busy || held || !!another} data-run-tests onClick={() => plan.token && execute({ kind: "run_tests", plan: plan.id, token: plan.token })}>
              <Play aria-hidden />{run ? "Rerun tests" : "Run tests"}
            </Button>
          )}
        </div>
        {another && <p className="text-fg-muted wrap-anywhere">Wait for {another.plan} to finish or select it to stop the run.</p>}
        {!!stale.length && run && !unknown && <p className="text-warning">
          This run used {staleWords(stale)}. {plan?.token && !running && "Rerun to check " + short(head) + "."}
        </p>}
        {current === "Local pass" && <p className="text-warning">This pass includes uncommitted files. Rerun on the clean commit for approval.</p>}
        {run?.detail && <p className="wrap-anywhere">{run.detail}</p>}
        {failure && <p className="text-danger wrap-anywhere" data-test-failure>
          {failure.run !== run?.id && <>{outcomeLabel(failure.outcome)} on {revisionName(failure.head, head)}. {failure.detail}{" "}</>}
          {!plan ? "The failure is unresolved." : test.requiredBy === "project"
            ? "A clean pass on the reviewed commit is required to finish."
            : "A clean pass is still needed, even if this suite is optional."}
        </p>}
        {!failure && blocked && plan && <p className="text-warning">Run this suite again to finish.{test.requiredBy !== "project" && " Deselecting it keeps this result."}</p>}
      </section>
      {run && <Log key={run.id} text={run.log} active={running} />}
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
      {cause && !problems.some((p) => state.kind === "starting" && p.code === "failed" && p.message.includes(cause)) && <p className="wrap-anywhere" data-service-cause><strong>First error</strong> <span className="font-mono">{cause}</span></p>}
      {earlier && <div className="grid gap-1 border-l-2 border-warning pl-3 text-sm wrap-anywhere" data-earlier-failure>
        <h4 className="font-medium">Earlier failure on {short(earlier.head)} · {new Date(earlier.at).toLocaleString()}</h4>
        <p>{earlier.reason}</p>
        {earlier.cause && <p className="font-mono">{earlier.cause}</p>}
      </div>}
    </>
  );
}

export function ServiceCommands({ data, busy, execute, route }: CommandProps & { route?: string }) {
  const plans = data.plans.filter((p) => p.purpose === "service");
  const [selected, set] = useState<string>();
  const service = data.service && { ...data.service, stale: staleReasons(data.service, data) };
  const state = service?.state;
  const active = state && ["starting", "ready", "stopping"].includes(state.kind);
  const last = plans.find((p) => p.id === service?.plan);
  const plan = active ? last : plans.find((p) => p.id === selected) ?? last ?? plans.find((p) => p.primary) ?? plans[0];
  const phase = state ? { starting: "Starting…", ready: "Running", stopped: "Stopped", stopping: "Stopping…", failed: "Failed to run" }[state.kind] : "Not running";
  const launch = () => {
    if (!plan?.token) return;
    execute(active && service ? { kind: "restart_service", run: service.run, plan: plan.id, token: plan.token } :
      { kind: "start_service", plan: plan.id, token: plan.token });
  };
  return (
    <>
      <section className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{active ? "Restart command" : "Run application"}</h3>
          {plans.length > 1 && plan && (
            <Select value={plan.id} disabled={!!active || busy} items={plans.map((p) => ({ value: p.id, label: p.id }))} onValueChange={(p) => set(p ?? undefined)}>
              <SelectTrigger className="max-w-full" aria-label="Service command"><SelectValue /></SelectTrigger>
              <SelectContent>{plans.map((p) => <SelectItem key={p.id} value={p.id}>{p.id}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
        {plan ? <>
          <Command plan={plan} />
          {!active && <p className="text-xs text-fg-muted">Runs local project code. Startup checks only the reported address or site root.</p>}
        </> : <p className="text-fg-muted">{data.planProblem ?? (active ? "The running script is missing. Stop the app to choose another command." : "Add a dev, start or serve script to package.json to run the application.")}</p>}
      </section>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <div role="status" className="mr-auto flex flex-wrap items-center gap-1.5 font-medium" data-service-state={state?.kind ?? "idle"}>
          {state?.kind === "starting" || state?.kind === "stopping" ? <Spinner /> : null}
          {phase}
          {service && <span className="font-mono text-xs text-fg-muted wrap-anywhere">{service.plan} · {revisionName(service.revision.head, data.target.head)}{!!service.revision.uncommitted && " + local edits"}</span>}
          {state?.kind === "ready" && <span className="font-mono text-xs text-fg-muted">{state.origin}</span>}
        </div>
        {active && service && <Button disabled={busy || state?.kind === "stopping"} data-stop-service
          onClick={() => execute({ kind: "stop_service", run: service.run })}><Square aria-hidden />Stop</Button>}
        {plan && <Button key={plan.token} variant={active ? "outline" : "accent"} disabled={busy || !plan.token || state?.kind === "stopping"} onClick={launch}
          data-run-service={active ? "restart" : "start"}>{active ? <RotateCw aria-hidden /> : <Play aria-hidden />}{active ? "Restart" : state?.kind === "failed" ? "Try again" : "Run application"}</Button>}
      </div>
      {service && <ServiceHealth service={service} />}
      {active && service && !!service.stale.length && !service.problems.some(p => p.code === "outdated") &&
        <p role="status" className="text-warning">Application out of date. It started on {staleWords(service.stale)}. Restart to check this revision.</p>}
      {service && state?.kind === "ready" && !data.checkout.reason && <RouteChecks key={service.run} service={service} busy={busy} execute={execute}
        route={route ?? (state.printed?.slice(state.origin.length) || "/")} />}
      {service && <Log key={"log/" + service.run} text={service.log} active={!!active} />}
    </>
  );
}
