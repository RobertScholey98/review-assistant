import type { ReviewView, WorkspaceMark } from "../../core/types";
import { readiness } from "../../core/verification/readiness";
import type { Blocker, Completion, Revision, RouteCheck, ServiceView, StaleReason, TestRun, TestStanding, VerificationView } from "../../core/verification/types";

export function revisionName(head: string, compared?: string) {
  if (!compared || head === compared || head.slice(0, 8) !== compared.slice(0, 8)) return head.slice(0, 8);
  return head;
}

/** The service compares a run to the checkout. The checkout itself can be ahead of the review. */
export function staleReasons(run: { revision: Revision; stale: readonly StaleReason[] }, data: VerificationView) {
  const { revision } = run;
  const stale = new Set(run.stale);
  if (revision.head !== data.target.head) stale.add("commit");
  if (revision.branch !== data.target.branch) stale.add("branch");
  if (data.checkout.kind === "unavailable") stale.add("unreadable");
  else {
    const current = data.checkout.revision;
    if (revision.head !== current.head) stale.add("commit");
    if (revision.branch !== current.branch) stale.add("branch");
    if (revision.folder !== current.folder) stale.add("checkout");
    if (revision.inputs !== current.inputs || revision.uncommitted !== current.uncommitted) stale.add("files");
  }
  return [...stale];
}

export const outcomeLabel = (outcome: TestRun["outcome"]) => ({
  passed: "Passed", failed: "Failed", empty: "No tests found", stopped: "Stopped",
  interrupted: "Interrupted", timed_out: "Timed out", running: "Running",
})[outcome];

export function testReasons(t: TestStanding, data: VerificationView) {
  if (!t.run) return t.stale;
  const reasons = staleReasons({ revision: t.run.revision, stale: t.stale }, data);
  if (t.run.changedDuringRun && !reasons.includes("changed_during_run")) reasons.push("changed_during_run");
  return reasons;
}

export function testLabel(t: TestStanding, data?: VerificationView) {
  const stale = data ? testReasons(t, data) : t.stale;
  if (stale.includes("unreadable") || data?.planProblem || data?.checkout.kind === "unavailable") return "Unknown";
  if (!t.offered && t.run?.outcome !== "running") return "Missing";
  if (t.run && (stale.length || t.run.changedDuringRun || data?.checkout.reason)) return "Out of date";
  if (!t.run) return "Not run";
  if (t.run.outcome === "passed" && t.run.revision.uncommitted) return "Local pass";
  return outcomeLabel(t.run.outcome);
}

function needsRerun(t: TestStanding, data?: VerificationView) {
  return !!t.failure || !!(t.offered && t.run && t.run.outcome !== "passed" && t.run.outcome !== "running" &&
    testLabel(t, data) === outcomeLabel(t.run.outcome));
}

/** A blocker can name an optional or removed suite. Don't default to the primary in its place. */
export function selectedTest(tests: readonly TestStanding[], plan?: string, data?: VerificationView) {
  return tests.find((t) => t.plan === plan) ?? tests.find((t) => t.run?.outcome === "running")
    ?? tests.find((t) => needsRerun(t, data)) ?? tests.find((t) => t.required && testLabel(t, data) !== "Passed")
    ?? tests.find((t) => t.required) ?? tests[0];
}

/** Follow suite order, wrapping once and skipping blockers that have no selectable row. */
export function nextBlockedSuite(tests: readonly TestStanding[], blockers: readonly Blocker[], selected: string) {
  const blocked = new Set(blockers.filter(b => b.code.startsWith("tests_")).map(b => b.plan));
  const at = tests.findIndex(t => t.plan === selected);
  for (let step = 1; step < tests.length; step++) {
    const suite = tests[(at + step) % tests.length];
    if (suite && blocked.has(suite.plan)) return suite.plan;
  }
}

/** Fail closed if a ready response and its evidence disagree, including during a clipboard recheck. */
export function confirmedTests({ verification, head }: Completion) {
  if (!verification || !head || verification.target.head !== head) return false;
  const { tests } = verification;
  return tests.some(t => t.required) && tests.every(t => !needsRerun(t, verification) && t.run?.outcome !== "running" &&
    (!t.required || testLabel(t, verification) === "Passed"));
}

/** Review reads can repeat after a command. Track the inputs that can change verification,
 * independently of the periodic checkout check (uncommitted edits may have no review event). */
export function verificationInputs(review: ReviewView) {
  return JSON.stringify([
    review.git, review.tipCheckout, review.ownership, review.completedAt, review.pr,
    review.items.map(i => [i.id, i.decisionToken, i.approval, i.freshness, i.reviewCheck?.token]),
    review.files.map(f => [f.path, f.fingerprint, f.coverage]),
    readiness({ review, marks: [], verification: null }).blockers,
    review.coordination, review.sessions?.map(s => [s.key, s.status, s.pending, s.agent?.access, s.thread]),
    review.tests, review.service,
  ]);
}

export function readyDraft(state: Completion) {
  const { head, ownership, draft, completedAt, token, outdatedDescription } = state;
  if (!head || !draft || !token || !state.verification || !state.readiness.ready || state.readiness.blockers.length ||
      state.testHold || !confirmedTests(state)) return;
  return { review: state.verification.target.id, head, ownership, draft, completedAt, token, outdatedDescription };
}

export type DraftSource = NonNullable<ReturnType<typeof readyDraft>>;

/** Retained text and receipts are historical. Only the fresh response can permit a copy. */
export function canCopy(source: DraftSource, fresh: Completion) {
  const current = readyDraft(fresh);
  return !!current && current.review === source.review && current.ownership === source.ownership &&
    current.head === source.head && current.token === source.token;
}

export function groupOf(blocker: Blocker) {
  if (blocker.code.startsWith("tests_")) return "Tests";
  if (blocker.code === "item_parked") return "Parked";
  if (blocker.code.startsWith("conversation_")) return "Open comments";
  if (blocker.code.startsWith("item_")) return "Item approvals";
  if (blocker.code === "dependency_check") return "Related approvals";
  if (blocker.path) return "File approvals";
  return "Outstanding work";
}

export function destination(b: Blocker) {
  if (b.code.startsWith("tests_")) return "Tests";
  if (b.chain) return "Conversation";
  if (b.target?.kind === "agent") return "Writer settings";
  if (b.target?.kind === "assignment") return "Assignment";
  if (b.target || b.code === "thread_open" || b.code === "work_open" || b.code === "round_open") return "Writer details";
  if (b.code === "attention" || b.code === "dependency_check") return "Status";
  return b.item ? "Item" : b.path ? "Diff" : "Status";
}

/** The workspace only has a snapshot. Only a fresh Completion can say the review is ready. */
export function verifySummary(review: ReviewView, marks: readonly WorkspaceMark[]) {
  const { service, git, tests = [] } = review;
  const head = git.kind === "ok" ? git.tipSha : null;
  const current = (t: TestStanding) => head && t.run?.revision.head === head && !t.stale.length && !t.run.changedDuringRun;
  const running = tests.find((t) => t.run?.outcome === "running");
  const failed = tests.find(t => current(t) && (t.run?.outcome === "failed" || t.run?.outcome === "timed_out"));
  const unresolved = tests.find(t => t.failure)?.failure;
  const required = tests.filter((t) => t.required);
  const pending = required.some((t) => !current(t) || testLabel(t) !== "Passed")
    || tests.some(t => current(t) && needsRerun(t));
  const unhealthy = service?.problems.length || (service?.state.kind === "ready" && (service.revision.head !== head ||
    service.stale.length || service.checks.some((c) => c.outcome !== "working" || c.stale.length)));
  const groups = new Set<string>(readiness({ review, marks, verification: null }).blockers
    .filter((b) => b.code !== "tests_unavailable").map(groupOf));
  if (review.coordination?.assignments.some((a) => a.state !== "done" && a.state !== "cancelled")) groups.add("Assignments");
  const concerns = [...groups];
  if (running) concerns.push(current(running) ? "Tests running" : "Tests running on other or unverified code");
  if (failed) concerns.push(failed.plan + " · " + testLabel(failed) + (failed.run?.revision.uncommitted ? " with local edits" : ""));
  else if (unresolved) concerns.push("Unresolved failure at " + revisionName(unresolved.head, head ?? undefined));
  else if (pending && !running) concerns.push("Tests needed");
  if (!tests.length || !head) concerns.push("Tests unknown");
  else if (!required.length) concerns.push("Missing required suite");
  else if (!running && !pending && !unresolved) concerns.push("Required tests passed");
  if (unhealthy) concerns.push("Check application");
  const checkTests = failed || unresolved || pending || (tests.length > 0 && !required.length);
  const tab = running || checkTests ? "tests" : unhealthy || (!tests.length && groups.size) ? "application" : "finish";
  const hint = tab === "finish" && head && required.length && review.completedAt && !groups.size
    ? "View decision in Finish · Rechecks this revision"
    : ["Tests, Application and Finish", ...concerns].join(" · ");
  return { tab, label: "Verify", hint,
    running: !!running, warning: !!(failed || unresolved || unhealthy) } as const;
}

/** Where the review's copy runs when it isn't on the project's usual port. */
export function movedWords({ port, moved }: Extract<ServiceView["state"], { kind: "ready" }>): string | null {
  if (!moved) return null;
  return (moved.taken ? `Port ${moved.from} is in use by another program, so this review's copy runs on port ${port}.`
    : `The project setup names port ${moved.from}, but this copy listens on ${port}.`) + " Links in this review open this copy.";
}

export function routeLabel(check: RouteCheck, service: ServiceView) {
  const label = { working: "Responded", redirected: "Redirected", not_found: "Page not found",
    rejected: "Request rejected", error: "Server error", unreachable: "Unreachable" }[check.outcome];
  const status = check.status === null ? label : label + " · HTTP " + check.status;
  return service.stale.length || check.stale.length ? "Out of date · " + status : status;
}
