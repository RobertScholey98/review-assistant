import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { AssignmentView } from "../../src/core/coordination/types";
import type { ReviewSession, ReviewView, ThreadN } from "../../src/core/types";
import { Activity } from "../../src/renderer/progress/Activity";
import type { Progress } from "../../src/renderer/progress/Changes";
import { activityWaiting } from "../../src/renderer/progress/model";
import { interruption } from "../../src/renderer/progress/session";
import { requestTargets, workFocus } from "../../src/renderer/progress/work";

const at = "2026-12-18T10:00:00Z";
const session: ReviewSession = { role: "fix", thread: 1 as ThreadN, key: "fix", title: "Update reports", at, status: "blocked", pending: 1 };
const first = { review: "r_demo", chain: 3, seq: 1, text: "Keep the limit" };
const followUp = { ...first, seq: 4, text: "Cover the boundary too" };
const work = {
  id: 1, state: "working", round: 2, attempts: [{ thread: session.thread }], requests: [first, followUp],
} as unknown as AssignmentView;

it("shows both decisions before history and counts the blocked writer once", () => {
  const review = {
    privateRuntime: true, review: { id: first.review, settledAt: null }, threads: [],
    sessions: [session, { ...session, key: "old", thread: 2, pending: 0, last: { state: "finished" } }],
    coordination: { leases: [], writers: { 1: "blocked" }, assignments: [work,
      { ...work, id: 2, state: "held", attempts: [], hold: { kind: "conflict" } },
      { ...work, id: 3, state: "done", attempts: [] }] },
  } as unknown as ReviewView;
  const progress = { api: {}, review, journal: { effects: [] } } as unknown as Progress;
  const html = renderToStaticMarkup(createElement(Activity, { progress, turn: 0 }));
  expect(activityWaiting(review)).toBe(2);
  expect(html).toContain("Needs your attention · 2");
  expect(html).toContain('data-activity-session="fix"');
  expect(html).toContain('data-activity-assignment="2"');
  expect(html).not.toMatch(/data-activity-assignment="[13]"|data-activity-session="old"/);
  expect(html).toContain("All sessions &amp; work");
  expect(html).toContain("Comment 3 · entry 1 and Comment 3 · entry 4");
});

it("keeps the actual unfinished follow-up next to its summary in a long batch", () => {
  const group = { ...work, requests: [...work.requests, { ...first, chain: 8 }] } as AssignmentView;
  const review = { coordination: { recovery: { 1: { work: [followUp], replies: [first] } } } } as unknown as ReviewView;
  expect(requestTargets(group, workFocus(review, group))).toBe("Comment 3 · entry 4 and 2 more");
});

it("matches a stop to its own run and distinguishes a request from confirmation", () => {
  const receipt = { action: "interrupt", kind: null, run: "original", at, outcome: "stopped" } as const;
  const stopped = { ...session, controls: [receipt] };
  expect(interruption(stopped, "original")).toBe("Run interrupted");
  expect(interruption(stopped, "new")).toBeUndefined();
  expect(interruption(stopped, null)).toBeUndefined();
  expect(interruption({ ...session, controls: [{ ...receipt, outcome: "stopping" }] }, "original")).toBe("Stop requested");
  expect(interruption({ ...session, controls: [{ ...receipt, outcome: "unconfirmed" }] }, "original")).toBe("Stop request unconfirmed");
});
