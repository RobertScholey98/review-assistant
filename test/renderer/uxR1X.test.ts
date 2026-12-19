import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { SessionLast } from "../../src/core/bridge/record";
import type { SessionRequest } from "../../src/core/bridge/session";
import type { AssignmentView, Lease } from "../../src/core/coordination/types";
import type { ReviewSession, ReviewView, ThreadN } from "../../src/core/types";
import { Assignment } from "../../src/renderer/progress/Assignment";
import type { Progress } from "../../src/renderer/progress/Changes";
import { CheckoutStatus } from "../../src/renderer/progress/Checkout";
import { Request } from "../../src/renderer/progress/Requests";
import { activityGroups } from "../../src/renderer/progress/model";
import { sessionProblem } from "../../src/renderer/progress/session";

const at = "2026-12-01T09:00:00Z";
const session: ReviewSession = { key: "writer", title: "Set the interval", role: "fix", thread: 1 as ThreadN, status: "blocked", pending: 1, at };
const saved: SessionLast = { at, connection: "connected", activity: "unsupported", state: "finished", status: "idle",
  run: null, events: [], pending: 0, error: null };
const review = {
  privateRuntime: true, review: { id: "example", settledAt: null }, sessions: [session],
  attention: [{ target: { kind: "release", operation: 4, sessionKey: session.key } }],
  coordination: { assignments: [], leases: [], writers: { 1: "blocked" } },
} as unknown as ReviewView;
const progress = { review, api: {}, journal: { effects: [] } } as unknown as Progress;

it("counts one live decision and keeps the work reachable when filtering", () => {
  const work = { id: 1, state: "working", attempts: [{ thread: session.thread }] } as unknown as AssignmentView;
  const held = { id: 2, state: "held", attempts: [] } as unknown as AssignmentView;
  const past = { ...session, key: "past", last: saved };
  const groups = activityGroups(review, [past, session], [work, held]);
  expect(groups).toEqual({ waiting: [session], urgent: [held], sessions: [past], work: [work] });
  expect(activityGroups(review, [], [work]).urgent).toEqual([work]);
});

it("keeps the exact command and approval scope together, with no controls on a stale request", () => {
  const request: SessionRequest = { id: "ask", run: "r", at, kind: "command", summary: "npm test -- interval.test.ts",
    reason: null, answerable: true, questions: [] };
  const props = { actor: "Writer", request, disabled: false, visible: true, control: vi.fn() };
  const html = renderToStaticMarkup(createElement(Request, props));
  expect(html).toContain(request.summary);
  expect(html).toContain("Approval covers this command only.");
  expect(html).toContain("data-session-approve");
  expect(html).toContain("data-session-deny");
  expect(renderToStaticMarkup(createElement(Request, { ...props, visible: false }))).toBe("");
});

it("starts a conflict without a resolution and requires an explicit decision", () => {
  const requests = ["Keep the constant", "Remove the constant"].map((text, i) =>
    ({ review: review.review.id, text, chain: i + 1, seq: 1, commits: [], replySeq: null }));
  const assignment = { id: 2, state: "held", review: review.review.id, requests, attempts: [], createdAt: at,
    head: "abcdef12", hold: { id: 3, kind: "conflict", detail: { requests } } } as unknown as AssignmentView;
  const html = renderToStaticMarkup(createElement(Assignment, { progress, assignment, sessions: [], busy: false, submit: vi.fn() }));
  expect(html.match(/aria-pressed="false"/g)).toHaveLength(3);
  expect(html).not.toContain('aria-pressed="true"');
  expect(html).toMatch(/<button(?=[^>]*data-resolve-conflict)(?=[^>]*disabled="")/);
});

it("distinguishes a saved finish from lost contact and keeps release guarded", () => {
  expect(sessionProblem(saved)).toContain("saved result");
  expect(sessionProblem({ ...saved, state: "working", connection: "offline" })).toContain("may still be running");
  const lease: Lease = { checkout: "/example", holder: { kind: "operation", id: 4 }, since: at,
    session: review.review.id, state: "unknown", reason: "Writer" };
  expect(renderToStaticMarkup(createElement(CheckoutStatus, { progress, lease }))).not.toContain("data-release-checkout");
  const stopped = { ...progress, review: { ...review, sessions: [{ ...session, last: saved }] } };
  const html = renderToStaticMarkup(createElement(CheckoutStatus, { progress: stopped, lease }));
  expect(html).toContain("queued work immediately");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Release checkout/);
});
