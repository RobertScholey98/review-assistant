/** What an answer of the running application means to someone about to open it. Pure. */
import type { Answer } from "./listen";
import { staleWords } from "./readiness";
import type { RouteCheck, RouteOutcome, ServiceProblem, ServiceView, StaleReason } from "./types";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function outcomeOf(status: number | null): RouteOutcome {
  if (status === null) return "unreachable";
  if (status >= 500) return "error";
  if (status === 404 || status === 410) return "not_found";
  if (status >= 400) return "rejected";
  return status >= 300 && status !== 304 ? "redirected" : "working";
}

/** Where a redirect leads, without its query, which may hold what a sign-in passes on. */
function destination(location: string | null, from: URL): string {
  if (location === null || !URL.canParse(location, from.href)) return "It redirects without a usable address.";
  const to = new URL(location, from);
  const same = to.protocol === from.protocol && to.port === from.port && LOOPBACK.has(to.hostname);
  return same ? `It redirects to ${to.pathname}.` : `It redirects to ${to.host || to.protocol}, outside the application.`;
}

/** `url` is one `resolveRoute` made, so it is on the application's own address. */
export function routeCheck(url: string, answer: Answer, checkedAt: string, stale: readonly StaleReason[]): RouteCheck {
  const at = new URL(url);
  const outcome = outcomeOf(answer.status);
  const http = `It answered with HTTP ${answer.status}`;
  const detail =
    outcome === "working" ? `${http}.`
    : outcome === "redirected" ? destination(answer.location, at)
    : outcome === "not_found" ? `${http}: the application runs, but has no page here.`
    : outcome === "rejected" ? `${http}: the application runs, but refused the page. It may need a signed-in user or other state.`
    : outcome === "error" ? `${http}: the application failed to make the page. Its output may say why.`
    : answer.timedOut ? "It didn't answer in time."
    : "The application didn't answer.";
  return { path: at.pathname + at.search + at.hash, url, outcome, status: answer.status, detail, checkedAt, stale };
}

export function problemsOf({ state, stale, cause, checks, revision }: Omit<ServiceView, "problems">, lost: string | null): ServiceProblem[] {
  const named = cause === null ? "" : ` First error: ${cause}`;
  if (state.kind === "failed") return [{ code: "failed", message: state.reason + named, fix: "start" }];
  if (state.kind === "stopped" || state.kind === "stopping") return [];
  return [
    ...(state.kind === "starting" && lost !== null ? [{ code: "failed", message: `${lost} It may be starting again.${named}`, fix: "restart" } as const] : []),
    ...(stale.length === 0 ? [] : [{ code: "outdated", message: `The application started on ${staleWords(stale)} (${revision.head.slice(0, 10)}). Restart it to see the code as it is now.`, fix: "restart" } as const]),
    ...checks.filter((c) => c.outcome !== "working" && c.outcome !== "redirected").map((c): ServiceProblem => ({ code: "route", message: `${c.path}: ${c.detail}`, fix: "check_route", path: c.path })),
    ...(state.kind !== "ready" || state.exposure === "loopback" ? []
      : [{ code: "exposed", message: state.exposure === "network" ? "Other machines on your network can reach the application too." : "It isn't known whether other machines can reach the application.", fix: null } as const]),
  ];
}
