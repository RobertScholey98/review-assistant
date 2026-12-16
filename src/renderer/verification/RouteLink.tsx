import { useState } from "react";
import { ArrowUpRight, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveRoute } from "../../core/verification/routes";
import type { ServiceView } from "../../core/verification/types";

/** Only make a target from the currently reported loopback listener. A path supplied by a writer never sets an origin. */
export function RouteLink({ service, route, onRun }: { service?: ServiceView | null; route: string; onRun?: () => void }) {
  const [params, set] = useState<Record<string, string>>({});
  if (!service || service.state.kind !== "ready" || service.stale.length) {
    if (!onRun) return null;
    const pending = service?.state.kind === "starting";
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted" data-no-dive>
        <Button onClick={onRun} variant="outline" size="xs" data-item-run><Play aria-hidden />
          {pending ? "Starting…" : service?.stale.length ? "Review running version" : "Run application"}
        </Button>
        <span className="font-mono text-xs wrap-anywhere">{route}</span>
      </div>
    );
  }
  const { origin } = service.state;
  const pattern = resolveRoute(origin, route);
  const resolved = resolveRoute(origin, route, params);
  if (resolved.kind === "refused") return <p className="text-xs text-warning">{resolved.reason}</p>;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-no-dive data-route>
      {pattern.kind === "needs" && pattern.params.map((name) => (
        <label className="grid gap-1 text-xs text-fg-muted" key={name}>
          {name}
          <Input value={params[name] ?? ""} onChange={(e) => set({ ...params, [name]: e.currentTarget.value })} />
        </label>
      ))}
      {resolved.kind === "ok" ? (
        <a className="inline-flex min-h-7 items-center gap-1 rounded-sm text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          data-service-link href={resolved.url} target="_blank" rel="noopener noreferrer">
          <ArrowUpRight className="size-4 shrink-0" aria-hidden />
          <span className="font-mono text-xs wrap-anywhere">{resolved.url.slice("http://".length)}</span>
        </a>
      ) : <span className="font-mono text-xs text-fg-muted wrap-anywhere">{route}</span>}
      <span className="text-xs text-fg-muted">Local · {service.revision.head.slice(0, 8)}</span>
    </div>
  );
}
