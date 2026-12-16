import { useState } from "react";
import { ArrowUpRight, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveRoute } from "../../core/verification/routes";
import type { ServiceView, VerificationAction } from "../../core/verification/types";
import { routeLabel } from "./status";

type CheckProps = { service: ServiceView; route: string; busy: boolean; execute: (action: VerificationAction) => void };

/** Only a reported loopback listener can supply an origin. Changing a field never makes a request. */
function PageTarget({ service, route, busy, execute, onRun }: Pick<CheckProps, "service" | "route"> & Partial<Pick<CheckProps, "execute" | "busy">> & { onRun?: () => void }) {
  const [params, set] = useState<Record<string, string>>({});
  if (service.state.kind !== "ready" || service.stale.length) return null;
  const { origin } = service.state;
  const pattern = resolveRoute(origin, route);
  const resolved = resolveRoute(origin, route, params);
  if (resolved.kind === "refused") return <p className="text-xs text-warning" role="status">{resolved.reason}</p>;
  const result = resolved.kind === "ok" ? service.checks.find((c) => c.url === resolved.url) : undefined;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm" data-no-dive data-route>
      {pattern.kind === "needs" && pattern.params.map((name) => (
        <label className="grid min-w-0 basis-meter grow gap-1 text-xs text-fg-muted wrap-anywhere" key={name}>
          {name}
          <Input data-route-param={name} maxLength={4096} disabled={busy} value={Object.hasOwn(params, name) ? params[name] : ""}
            onChange={(e) => set({ ...params, [name]: e.currentTarget.value })} />
        </label>
      ))}
      {resolved.kind === "ok" ? (
        <a className="inline-flex min-h-7 min-w-0 items-center gap-1 rounded-sm text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          data-service-link href={resolved.url} target="_blank" rel="noopener noreferrer">
          <ArrowUpRight className="size-4 shrink-0" aria-hidden />
          <span className="font-mono text-xs wrap-anywhere">{resolved.url.slice("http://".length)}</span>
        </a>
      ) : <span className="text-xs text-fg-muted wrap-anywhere">{execute ? "Enter a value for " + resolved.params.join(", ") + "." : route}</span>}
      {execute ? <Button data-check-route className="ml-auto" disabled={busy || resolved.kind !== "ok"}
        onClick={() => execute({ kind: "check_route", run: service.run, route, params })}>
        {result ? "Recheck page" : "Check page"}
      </Button> : <span className="text-xs text-fg-muted">Local · {service.revision.head.slice(0, 8)}</span>}
      {execute && route.includes("#") && <p className="w-full text-xs text-fg-muted">The browser handles the fragment after #. The check only requests the page.</p>}
      {resolved.kind === "ok" && <div className={execute ? "grid w-full gap-1" : "text-xs"} role="status"
        data-route-outcome={result?.outcome ?? "unchecked"}>
        <span className={!result ? "text-fg-muted" : result.outcome === "working" && !result.stale.length ? "text-success" : "text-warning"}>
          {result ? routeLabel(result, service) : "Page not checked"}
          {execute && result && <span className="text-xs text-fg-muted"> · {new Date(result.checkedAt).toLocaleTimeString()}</span>}
        </span>
        {execute && result && result.outcome !== "working" && <p className="wrap-anywhere">{result.detail} {result.outcome === "redirected" && "The check stopped at the redirect."}</p>}
      </div>}
      {onRun && <Button onClick={onRun} variant="ghost" size="xs" data-item-run>Page checks…</Button>}
    </div>
  );
}

export function RouteLink({ service, route, onRun }: { service?: ServiceView | null; route: string; onRun?: () => void }) {
  if (service?.state.kind === "ready" && !service.stale.length) {
    return <PageTarget key={service.run + route} service={service} route={route} onRun={onRun} />;
  }
  if (!onRun) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted" data-no-dive>
      <Button onClick={onRun} size="xs" data-item-run><Play aria-hidden />
        {service?.state.kind === "starting" ? "Starting…" : service?.state.kind === "ready" ? "Review outdated app" : service?.state.kind === "failed" ? "Check failed start" : "Run application"}
      </Button>
      <span className="font-mono text-xs wrap-anywhere">{route}</span>
    </div>
  );
}

export function RouteChecks({ service, route, busy, execute }: CheckProps) {
  const [path, edit] = useState(route);
  const stale = service.stale.length > 0;
  return (
    <section className="grid min-w-0 gap-2">
      {!stale && <>
        <label className="grid min-w-0 gap-1">
          <span className="font-medium">Page path <span className="text-xs font-normal text-fg-muted">· GET on this app only</span></span>
          <Input data-route-path className="font-mono" value={path} maxLength={4096} disabled={busy}
            placeholder="/vehicles/:id" onChange={(e) => edit(e.currentTarget.value)} />
        </label>
        <PageTarget key={path} service={service} route={path} execute={execute} busy={busy} />
      </>}
      {!!service.checks.length && <div className="grid min-w-0 gap-1">
        <h4 className="text-xs text-fg-muted">{stale ? "Previous page checks" : "Recent checks"}</h4>
        <ul className="max-h-meter overflow-y-auto">
          {service.checks.map((c) => (
            <li key={c.path} className="flex items-center gap-2 text-xs" data-checked-path={c.path}>
              <span className="min-w-0 flex-1 font-mono wrap-anywhere">{c.path}</span>
              <span className={stale || c.stale.length || c.outcome !== "working" ? "text-warning" : "text-fg-muted"}>{routeLabel(c, service)}</span>
              {!stale && <Button variant="ghost" size="xs" disabled={busy} aria-label={"Select path " + c.path} onClick={() => edit(c.path)}>Select</Button>}
            </li>
          ))}
        </ul>
      </div>}
    </section>
  );
}
