import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AssignmentView, Recovery, RequestRef } from "../../src/core/coordination/types";
import type { ReviewSession, ReviewView } from "../../src/core/types";
import { Activity } from "../../src/renderer/progress/Activity";
import { Assignment } from "../../src/renderer/progress/Assignment";
import type { Progress } from "../../src/renderer/progress/Changes";
import { sessionHeading, sessionTitle } from "../../src/renderer/progress/labels";

const original = { review: "r_abc123", chain: 4, seq: 1 } as RequestRef;
const followUp = { ...original, seq: 3 };
const commit = "f".repeat(40);
const request = {
  ...original, text: "Keep **the timer**", commits: [commit], commitFiles: { [commit]: ["timer.ts"] },
  outcome: "committed", replySeq: null, requestedAt: "2026-10-01T10:00:00Z",
};
const progress = {
  api: {}, journal: { effects: [], events: [] },
  review: { review: { id: original.review, settledAt: null }, privateRuntime: true,
    items: [], chains: [], itemChains: [], threads: [], git: { kind: "ok" }, tipCheckout: "/demo",
    coordination: { assignments: [], leases: [], writers: {} } },
} as unknown as Progress;

function assignment(requests: unknown[], recovery: Recovery, itemChains: unknown[] = []) {
  const work = {
    id: 1, review: original.review, state: "attention", round: 1, head: commit, requests, attempts: [],
    problem: "Committed with no reply for chain 4.",
  } as unknown as AssignmentView;
  const review = { ...progress.review, itemChains, coordination: { ...progress.review.coordination,
    assignments: [work], recovery: { 1: recovery } } } as ReviewView;
  return renderToStaticMarkup(createElement(Assignment, {
    progress: { ...progress, review }, assignment: work, sessions: [], busy: false, submit: vi.fn(),
  }));
}

const local: Recovery = { writer: "stopped", attempt: null, retry: "reply", work: [], replies: [original] };

it("puts the exact original in the decision and the full commit and path in the folded record", () => {
  const html = assignment([request], local);
  const [decision, record] = html.split(/<details><summary[^>]*>Requested fixes/);
  expect(decision).toContain("No writer will run or change code.");
  expect(decision).toContain('data-request-ref="4.1"');
  expect(decision?.match(/Keep \*\*the timer\*\*/g)).toHaveLength(1);
  expect(decision).not.toContain("Committed with no reply for the request.");
  expect(record).toContain(commit);
  expect(record).toContain("timer.ts");
});

it("distinguishes recovery and a new send in one conversation, keeping prior attribution visible", () => {
  const html = assignment([request, { ...request, ...followUp, commits: [], text: "Also update tests", outcome: "unanswered" },
    { ...request, chain: 9, recovered: true, replySeq: 2, outcome: "changed" }],
    { ...local, retry: "reply_and_send", work: [followUp] },
    [{ n: 9, entries: [{ kind: "reply", seq: 2, text: "Recovered from the original commit" }] }]);
  expect(html).toContain("Comment 4 · Inspect commit without a report");
  expect(html).toContain("Comment 4 · entry 3 · Send to writer");
  expect(html).toContain("Reply recovered by revdoc");
  expect(html).toContain("Open recovered reply");
  expect(html).toContain("Recovered from the original commit");
});

it("keeps the journal and agent route without an empty list and distinguishes a failed read", () => {
  const render = (error?: string) => renderToStaticMarkup(createElement(Activity, {
    progress: { ...progress, journal: { ...progress.journal, error }, changeAgent: vi.fn() }, turn: 0,
  }));
  expect(render()).toContain("No file changes recorded yet.");
  expect(render()).toContain("data-change-agent");
  expect(render()).not.toContain("data-activity-filter");
  expect(render("Couldn’t read changes")).not.toContain("No file changes recorded yet.");
  expect(render("Couldn’t read changes")).toContain("Couldn’t read changes");
});

it("keeps the full reviewer-facing title available beyond the list preview", () => {
  const title = "Check the reporting interval ".repeat(5) + "for inactive vehicles";
  const session = { title, role: "writer" } as ReviewSession;
  expect(sessionTitle(progress.review, session)).not.toContain("inactive vehicles");
  expect(sessionHeading(progress.review, session)).toBe(title);
});
