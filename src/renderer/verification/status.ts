import type { ReviewView, WorkspaceMark } from "../../core/types";
import { readiness } from "../../core/verification/readiness";
import type { Blocker, RouteCheck, ServiceView, TestStanding, VerificationView } from "../../core/verification/types";

export function testLabel(t: TestStanding, data?: VerificationView) {
  if (t.run?.outcome === "running") return "Running";
  if (t.stale.includes("unreadable") || data?.planProblem || data?.checkout.kind === "unavailable") return "Unknown";
  if (!t.offered) return "Missing";
  if (!t.run) return "Not run";
  if (t.stale.length || data?.checkout.reason) return "Out of date";
  if (t.run.outcome === "passed" && t.run.revision.uncommitted) return "Local pass";
  return { passed: "Passed", failed: "Failed", empty: "No tests found",
    stopped: "Stopped", interrupted: "Interrupted", timed_out: "Timed out" }[t.run.outcome];
}

function needsRerun(t: TestStanding) {
  return !!t.failure || !!(t.offered && t.run && !t.stale.length && t.run.outcome !== "passed" && t.run.outcome !== "running");
}

/** A blocker can name an optional or removed suite. Don't default to the primary in its place. */
export function selectedTest(tests: readonly TestStanding[], plan?: string) {
  return tests.find((t) => t.plan === plan) ?? tests.find((t) => t.run?.outcome === "running")
    ?? tests.find(needsRerun) ?? tests.find((t) => t.required && testLabel(t) !== "Passed")
    ?? tests.find((t) => t.required) ?? tests[0];
}

export function groupOf(blocker: Blocker) {
  if (blocker.code.startsWith("tests_")) return "Tests";
  if (blocker.code === "item_parked") return "Parked";
  if (blocker.code.startsWith("conversation_")) return "Open comments";
  if (blocker.code.startsWith("item_")) return "Item approvals";
  if (blocker.path) return "File approvals";
  return "Outstanding work";
}

/** The workspace only has a snapshot. Only a fresh Completion can say the review is ready. */
export function verifySummary(review: ReviewView, marks: readonly WorkspaceMark[]) {
  const { service, git, tests = [] } = review;
  const running = tests.some((t) => t.run?.outcome === "running");
  const failed = tests.some(needsRerun);
  const required = tests.filter((t) => t.required);
  const pending = required.some((t) => testLabel(t) !== "Passed" || git.kind !== "ok" || git.tipSha !== t.run?.revision.head);
  const unhealthy = service?.problems.length || service?.checks.some((c) => c.outcome !== "working" || c.stale.length);
  const groups = new Set<string>(readiness({ review, marks, verification: null }).blockers
    .filter((b) => b.code !== "tests_unavailable").map(groupOf));
  if (review.coordination?.assignments.some((a) => a.state !== "done" && a.state !== "cancelled")) groups.add("Assignments");
  const concerns = [...groups];
  if (running) concerns.push("Tests running");
  if (failed) concerns.push("Tests failed");
  else if (pending && !running) concerns.push("Tests needed");
  if (!tests.length) concerns.push("Tests unknown");
  else if (!required.length) concerns.push("Missing required suite");
  else if (!running && !pending && !failed) concerns.push("Required tests passed");
  if (unhealthy) concerns.push("Check application");
  const checkTests = failed || pending || (tests.length > 0 && !required.length);
  const tab = running || checkTests ? "tests" : unhealthy || (!tests.length && groups.size) ? "application" : "finish";
  const label = running ? "Testing…" : checkTests ? "Check tests" : unhealthy ? "Check app" : "Verify";
  return { tab, label, hint: ["Run and verify", ...concerns].join(" · "), running, warning: !!(failed || unhealthy) } as const;
}

export function routeLabel(check: RouteCheck, service: ServiceView) {
  const label = { working: "Working", redirected: "Redirected", not_found: "Page not found",
    rejected: "Request rejected", error: "Server error", unreachable: "Unreachable" }[check.outcome];
  const status = check.status === null ? label : label + " · HTTP " + check.status;
  return service.stale.length || check.stale.length ? "Out of date · " + status : status;
}
