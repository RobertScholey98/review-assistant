import { Fragment, useRef, useState } from "react";
import { ArrowUpRight, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveRoute } from "../../core/verification/routes";
import type { ServiceView, VerificationAction } from "../../core/verification/types";
import { routeLabel } from "./status";
import { localTimestamp } from "../time";

type CheckProps = { service: ServiceView; route: string; busy: boolean; execute: (action: VerificationAction) => void };

/** Only a reported loopback listener can supply an origin. Changing a field never makes a request. */
function PageTarget({ service, route, busy, execute, onRun }: Pick<CheckProps, "service" | "route"> & Partial<Pick<CheckProps, "execute" | "busy">> & { onRun?: () => void }) {
  const [params, set] = useState<Record<string, string>>({});
  if (service.state.kind !== "ready" || service.stale.length) return null;
  const { origin } = service.state;
  const pattern = resolveRoute(origin, route);
  const resolved = resolveRoute(origin, route, params);
  if (resolved.kind === "refused") return <div className="flex flex-wrap items-center gap-2 text-xs text-warning" role="status">
    {resolved.reason}
    {onRun && <Button onClick={onRun} variant="ghost" size="xs" data-item-run>Check another path</Button>}
  </div>;
  const result = resolved.kind === "ok" ? service.checks.find((c) => c.url === resolved.url) : undefined;
  const stale = !!result?.stale.length;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-no-dive data-route>
      {pattern.kind === "needs" && <div className="flex w-full min-w-0 flex-wrap gap-2">{pattern.params.map((name) => (
        <label className="grid min-w-0 basis-meter grow gap-1 text-xs text-fg-muted wrap-anywhere" key={name}>
          {name}
          <Input data-route-param={name} maxLength={4096} disabled={busy} value={Object.hasOwn(params, name) ? params[name] : ""}
            onChange={(e) => set({ ...params, [name]: e.currentTarget.value })} />
        </label>
      ))}</div>}
      {resolved.kind === "ok" ? (
        <a className="inline-flex min-h-7 min-w-0 max-w-full items-center gap-1 rounded-sm text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={"Open application in browser at " + resolved.url} data-service-link href={resolved.url} target="_blank" rel="noopener noreferrer">
          <ArrowUpRight className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 font-mono text-xs wrap-anywhere">
            {resolved.url.slice("http://".length).split("/").map((part, i) =>
              <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>)}
          </span>
        </a>
      ) : <span className="text-xs text-fg-muted wrap-anywhere">{execute ? "Enter a value for " + resolved.params.join(", ") + "." : route}</span>}
      {execute && <Button data-check-route className="ml-auto" disabled={busy || resolved.kind !== "ok"}
        onClick={() => execute({ kind: "check_route", run: service.run, route, params })}>
        {result ? "Recheck page" : "Check page"}
      </Button>}
      {execute && route.includes("#") && <p className="w-full text-xs text-fg-muted">The browser handles the fragment after #. The check only requests the page.</p>}
      <div className={execute ? "contents" : "flex min-w-0 flex-auto flex-wrap items-center justify-between gap-x-2 gap-y-1"}>
        {resolved.kind === "ok" && <div className={execute ? "grid w-full gap-1" : "text-xs"} role="status"
          data-route-outcome={result?.outcome ?? "unchecked"}>
          {!execute && <span className="text-fg-muted">Local{!!service.revision.uncommitted && " + edits"} · </span>}
          <span className={stale || (result && result.outcome !== "working") ? "text-warning" : "text-fg-muted"}>
            {result ? routeLabel(result, service) : "Page not checked"}
            {execute && result && <time dateTime={result.checkedAt} className="text-xs text-fg-muted"> · {localTimestamp(result.checkedAt)}</time>}
          </span>
          {stale ? <p className="text-warning">This response is out of date. Recheck the page.</p>
            : result?.outcome === "working" ? <p className="text-xs text-fg-muted">
              {execute ? "A single-page app can return its shell even for an unknown path. Open the link and test the behaviour in your browser." : "HTTP only. Test the behaviour in your browser."}
            </p>
            : result?.outcome === "redirected" ? <p className="wrap-anywhere">{execute && result.detail} Redirect not followed.</p>
            : execute && result && <p className="wrap-anywhere">{result.detail}</p>}
        </div>}
        {onRun && <Button onClick={onRun} size="xs" data-item-run>Check page…</Button>}
      </div>
    </div>
  );
}

export function RouteLink({ service, route, onRun, head }: { service?: ServiceView | null; route: string; onRun?: () => void; head?: string | null }) {
  if (service?.state.kind === "ready" && !service.stale.length && (head === undefined || head === service.revision.head)) {
    return <PageTarget key={service.run + route} service={service} route={route} onRun={onRun} />;
  }
  if (!onRun) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted" data-no-dive>
      <Button onClick={onRun} size="xs" data-item-run><Play aria-hidden />
        {service?.state.kind === "starting" ? "Starting…" : service?.state.kind === "ready" ? "Application out of date" : service?.state.kind === "failed" ? "Check failed start" : "Run application"}
      </Button>
      <span className="font-mono text-xs wrap-anywhere">{route}</span>
    </div>
  );
}

export function RouteChecks({ service, route, busy, execute }: CheckProps) {
  const [path, edit] = useState(route);
  const input = useRef<HTMLInputElement>(null);
  const stale = service.stale.length > 0;
  return (
    <section className="grid min-w-0 gap-2">
      {!stale && <>
        <label className="grid min-w-0 gap-1">
          <span className="font-medium">Page path <span className="text-xs font-normal text-fg-muted">· Check page sends a GET without browser cookies</span></span>
          <Input ref={input} data-route-path className="font-mono" value={path} maxLength={4096} disabled={busy}
            placeholder="/vehicles/:id" onChange={(e) => edit(e.currentTarget.value)} />
        </label>
        <PageTarget key={path} service={service} route={path} execute={execute} busy={busy} />
      </>}
      {!!service.checks.length && <div className="grid min-w-0 gap-1">
        <h4 className="text-xs text-fg-muted">{stale ? "Previous page checks" : "Recent checks"}</h4>
        <ul className="max-h-meter overflow-y-auto">
          {service.checks.map((c) => (
            <li key={c.path} className="flex flex-wrap items-center gap-2 text-xs" data-checked-path={c.path}>
              <span className="min-w-0 flex-1 font-mono wrap-anywhere">{c.path}</span>
              <span className={stale || c.stale.length || c.outcome !== "working" ? "text-warning" : "text-fg-muted"}>{routeLabel(c, service)}</span>
              {!stale && <Button variant="ghost" size="xs" disabled={busy} aria-label={"Select path " + c.path} onClick={() => {
                edit(c.path);
                input.current?.focus();
              }}>Select</Button>}
            </li>
          ))}
        </ul>
      </div>}
    </section>
  );
}
