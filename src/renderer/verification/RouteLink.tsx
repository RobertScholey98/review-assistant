import { Fragment, useRef, useState } from "react";
import { ArrowUpRight, Globe, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ItemListing } from "../../core/types";
import { resolveRoute } from "../../core/verification/routes";
import type { ServiceView, VerificationAction } from "../../core/verification/types";
import { routeLabel } from "./status";
import { localTimestamp } from "../time";
import { PageLink, SystemBrowserLink, usePageLinks } from "../browser/links";
import { useUnsaved } from "../closing";

type CheckProps = { service: ServiceView; route: string; busy: boolean; execute: (action: VerificationAction) => void };

/**
 * Only a reported loopback listener can supply an origin. Changing a field never makes a request. `typed` says that the
 * route itself is the user's words, which the form above this one holds.
 */
function PageTarget({ service, route, busy, execute, onRun, typed = false }: Pick<CheckProps, "service" | "route"> & Partial<Pick<CheckProps, "execute" | "busy">> & { onRun?: () => void; typed?: boolean }) {
  const [params, set] = useState<Record<string, string>>({});
  const pane = usePageLinks();
  const ready = service.state.kind === "ready" ? service.state : null;
  const resolved = ready && resolveRoute(ready.origin, route, params);
  const result = resolved?.kind === "ok" ? service.checks.find((c) => c.url === resolved.url) : undefined;
  // The fields stay filled in after a check. A page that was checked is in the list of checks with its values, so only
  // words no check has used yet would be lost. On an item's page they only complete a link, and nothing ever takes them.
  useUnsaved(!!execute && !result && (typed || Object.values(params).some((value) => value !== "")));
  if (!ready || !resolved || service.stale.length) return null;
  const { origin } = ready;
  const pattern = resolveRoute(origin, route);
  if (resolved.kind === "refused") return <div className="flex flex-wrap items-center gap-2 text-xs text-warning" role="status">
    {resolved.reason}
    {onRun && <Button onClick={onRun} variant="ghost" size="xs" data-item-run>Check another path</Button>}
  </div>;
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
        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
          <PageLink className="inline-flex min-h-7 min-w-0 max-w-full items-center gap-1 rounded-sm text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={(pane ? "Open application in the Browser pane at " : "Open application in browser at ") + resolved.url} data-service-link href={resolved.url}>
            {pane ? <Globe className="size-4 shrink-0" aria-hidden /> : <ArrowUpRight className="size-4 shrink-0" aria-hidden />}
            <span className="min-w-0 font-mono text-xs wrap-anywhere">
              {resolved.url.slice("http://".length).split("/").map((part, i) =>
                <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>)}
            </span>
          </PageLink>
          <SystemBrowserLink href={resolved.url} />
        </span>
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
              {execute ? "A single-page app can return its shell even for an unknown path. Open the link and test the behaviour " + (pane ? "in the Browser pane." : "in your browser.")
                : pane ? "HTTP only. Open the link to test the behaviour." : "HTTP only. Test the behaviour in your browser."}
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

export function RouteChecks({ service, route, busy, execute, items }: CheckProps & { items?: readonly ItemListing[] }) {
  const pages = items?.flatMap(item => item.route ? [{ id: item.id, title: item.title, route: item.route }] : []) ?? [];
  const origin = service.state.kind === "ready" ? service.state.origin : null;
  const [path, edit] = useState(route);
  // The route it opened with and the routes of the review's pages are not the user's words. An emptied box has none.
  const typed = path.trim() !== "" && path !== route && !pages.some((page) => page.route === path);
  const input = useRef<HTMLInputElement>(null);
  const stale = service.stale.length > 0;
  const pane = usePageLinks();
  return (
    <section className="grid min-w-0 gap-2">
      {!stale && <>
        {!!pages.length && origin && <details data-project-routes className="border-b border-border pb-2">
          <summary className="cursor-pointer text-sm font-medium">Pages in this review · {pages.length}</summary>
          <div className="mt-1 grid max-h-meter gap-1 overflow-y-auto">
            {pages.map(item => {
              const page = resolveRoute(origin, item.route);
              const label = <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 text-left wrap-anywhere">
                <span>{item.title}</span><span className="font-mono text-xs text-fg-muted">{item.route}</span>
              </span>;
              return page.kind === "ok"
                ? <div key={item.id} className="flex min-w-0 items-center gap-1" data-project-route>
                    <PageLink href={page.url} className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-sm text-accent no-underline hover:bg-hover">
                      {pane ? <Globe aria-hidden className="size-4 shrink-0" /> : <ArrowUpRight aria-hidden className="size-4 shrink-0" />}{label}
                    </PageLink>
                    <SystemBrowserLink href={page.url} />
                  </div>
                : <Button key={item.id} variant="ghost" size="choice" onClick={() => { edit(item.route); input.current?.focus(); }}>{label}</Button>;
            })}
          </div>
        </details>}
        <label className="grid min-w-0 gap-1">
          <span className="font-medium">Page path <span className="text-xs font-normal text-fg-muted">· Check page sends a GET without browser cookies</span></span>
          <Input ref={input} data-route-path className="font-mono" value={path} maxLength={4096} disabled={busy}
            placeholder="/vehicles/:id" onChange={(e) => edit(e.currentTarget.value)} />
        </label>
      </>}
      {/* Shows nothing while the application is out of date, and stays mounted then, since the route above is still held. */}
      <PageTarget key={path} service={service} route={path} execute={execute} busy={busy} typed={typed} />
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
