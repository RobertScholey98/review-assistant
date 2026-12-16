import { Check, CircleAlert, Pause, Play, RotateCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { RunPlan, ServiceView, TestStanding, VerificationAction, VerificationView } from "../../core/verification/types";
import { RouteLink } from "./RouteLink";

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
          <li className="grid gap-1" key={s.name}>
            <span className="text-xs text-fg-muted">{s.name}</span>
            <span className="font-mono text-sm whitespace-pre-wrap wrap-anywhere">{s.command}</span>
          </li>
        ))}
      </ol>
      <details className="text-xs text-fg-muted">
        <summary className="cursor-pointer">Folder and environment</summary>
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

const testLabel = (t: TestStanding) => {
  if (!t.run) return "Not run";
  if (t.stale.length) return "Out of date";
  return { running: "Running", passed: "Passed", failed: "Failed", empty: "No tests found",
    stopped: "Stopped", interrupted: "Interrupted", timed_out: "Timed out" }[t.run.outcome];
};

export function TestCommands({ data, busy, execute }: { data: VerificationView; busy: boolean; execute: Execute }) {
  const [selected, set] = useState<string>();
  const test = data.tests.find((t) => t.plan === selected) ?? data.tests.find((t) => t.run?.outcome === "running")
    ?? data.tests.find((t) => t.required) ?? data.tests[0];
  if (!test) return <p className="text-fg-muted">{data.planProblem ?? "This project has no recognised test command. Add a test script to package.json."}</p>;
  const plan = data.plans.find((p) => p.purpose === "test" && p.id === test.plan);
  const run = test.run;
  const running = run?.outcome === "running";
  const stale = test.stale.length > 0;
  const current = testLabel(test);
  const passed = current === "Passed";
  const another = data.tests.some((t) => t.run?.outcome === "running" && t !== test);
  return (
    <>
      <section className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">{test.required ? "Required tests" : "Other tests"}</h3>
          {data.tests.length > 1 && (
            <Select value={test.plan} items={data.tests.map((t) => ({ label: t.plan, value: t.plan }))} onValueChange={(p) => set(p ?? undefined)}>
              <SelectTrigger aria-label="Test command"><SelectValue /></SelectTrigger>
              <SelectContent>{data.tests.map((t) => <SelectItem value={t.plan} key={t.plan}>{t.plan} · {testLabel(t)}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
        {plan ? <Command plan={plan} /> : <p>The project no longer offers this command.</p>}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="grid gap-1" role="status" data-test-state={current}>
          <span className="flex items-center gap-1.5 font-medium">
            {running ? <Spinner /> : passed ? <Check className="size-4 text-success" aria-hidden /> : run ? <CircleAlert className="size-4 text-warning" aria-hidden /> : <Pause className="size-4 text-fg-muted" aria-hidden />}
            {current}
            {run && <span className="font-mono text-xs text-fg-muted">{short(run.revision.head)}</span>}
          </span>
          {run && !running && <span className="text-xs text-fg-muted">{new Date(run.finishedAt ?? run.startedAt).toLocaleString()}</span>}
        </div>
        {running ? (
          <Button variant="outline" disabled={busy} data-stop-tests onClick={() => execute({ kind: "stop_tests", run: run.id })}><Square aria-hidden />Stop tests</Button>
        ) : plan && (
          <Button variant="accent" disabled={!plan.token || busy || another} data-run-tests onClick={() => plan.token && execute({ kind: "run_tests", plan: plan.id, token: plan.token })}>
            <Play aria-hidden />{run ? "Rerun tests" : "Run tests"}
          </Button>
        )}
      </div>
      {another && <p className="text-fg-muted">Another test command is running.</p>}
      {stale && <p role="status" className="text-warning">These results were recorded {test.stale.includes("commit") ? "on another commit" : "with different files or settings"}. Rerun tests for this revision.</p>}
      {run?.detail && <p className="wrap-anywhere">{run.detail}</p>}
      {run && <Log key={run.id} text={run.log} active={running} />}
    </>
  );
}

function serviceLabel(service: ServiceView | null) {
  const phase = service?.state.kind;
  return phase ? { starting: "Starting…", ready: "Running", stopped: "Stopped", stopping: "Stopping…", failed: "Failed to run" }[phase] : "Ready to start";
}

export function ServiceCommands({ data, busy, execute, route }: { data: VerificationView; busy: boolean; execute: Execute; route?: string }) {
  const plans = data.plans.filter((p) => p.purpose === "service");
  const [selected, set] = useState<string>();
  const service = data.service;
  const state = service?.state;
  const active = state && ["starting", "ready", "stopping"].includes(state.kind);
  const plan = plans.find((p) => p.id === (active ? service?.plan : selected)) ?? plans.find((p) => p.primary) ?? plans[0];
  if (!plan && !service) return <p className="text-fg-muted">{data.planProblem ?? "Add a dev, start or serve script to package.json to run the application from this review."}</p>;
  const launch = () => {
    if (!plan?.token) return;
    execute(active && service ? { kind: "restart_service", run: service.run, plan: plan.id, token: plan.token } :
      { kind: "start_service", plan: plan.id, token: plan.token });
  };
  return (
    <>
      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">Run application</h3>
          {plans.length > 1 && plan && (
            <Select value={plan.id} disabled={!!active} items={plans.map((p) => ({ value: p.id, label: p.id }))} onValueChange={(p) => set(p ?? undefined)}>
              <SelectTrigger aria-label="Service command"><SelectValue /></SelectTrigger>
              <SelectContent>{plans.map((p) => <SelectItem key={p.id} value={p.id}>{p.id}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
        {plan && <Command plan={plan} />}
      </section>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <div role="status" className="mr-auto flex items-center gap-1.5 font-medium" data-service-state={state?.kind ?? "idle"}>
          {state?.kind === "ready" ? <Check className="size-4 text-success" aria-hidden /> : active ? <Spinner /> : null}
          {serviceLabel(service)}
          {service && <span className="font-mono text-xs text-fg-muted">{short(service.revision.head)}</span>}
        </div>
        {active && service && <Button variant="outline" disabled={busy || state?.kind === "stopping"} data-stop-service
          onClick={() => execute({ kind: "stop_service", run: service.run })}><Square aria-hidden />Stop</Button>}
        {plan && <Button variant={active ? "outline" : "accent"} disabled={busy || !plan.token || state?.kind === "stopping"} onClick={launch}
          data-run-service={active ? "restart" : "start"}>{active ? <RotateCw aria-hidden /> : <Play aria-hidden />}{active ? "Restart" : "Run application"}</Button>}
      </div>
      {state?.kind === "failed" && <p role="alert" className="text-danger wrap-anywhere">{state.reason}</p>}
      {!!service?.stale.length && active && <p role="alert" className="text-warning">The running service may use older code. Restart it to inspect the current revision.</p>}
      {state?.kind === "ready" && <>
        {state.exposure !== "loopback" && <p className="text-warning">{state.exposure === "network" ? "This app is also listening on your network." : "Couldn’t verify that this app is only listening locally."}</p>}
        <RouteLink service={service} route={route ?? (state.printed?.slice(state.origin.length) || "/")} />
      </>}
      {service && <Log key={service.run} text={service.log} active={!!active} />}
    </>
  );
}
