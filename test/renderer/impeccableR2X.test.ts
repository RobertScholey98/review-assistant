import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { SessionLast } from "../../src/core/bridge/record";
import type { ReviewSession } from "../../src/core/types";
import { Overview } from "../../src/renderer/Overview";
import { SavedRun } from "../../src/renderer/SessionActivity";
import { appearsActive, sessionProblem, sessionSummary } from "../../src/renderer/progress/session";

const at = "2026-12-18T10:00:00Z";
const last: SessionLast = {
  at, connection: "connected", state: "working", activity: "unsupported", status: "running", pending: 0,
  run: { id: "current", status: "running", outcome: "open", answered: false }, error: null, events: [],
};
const writer: ReviewSession = {
  at, last, status: "running", key: "writer", role: "writer", title: "Update reports", pending: 0,
  agent: { provider: "codex", model: "fixture", effort: "low", access: "ask" },
};

function overview(session: ReviewSession) {
  const review = {
    review: { id: "demo", title: "Reports", base: "main", tip: "feature", settledAt: null }, project: { name: "Reports" }, privateRuntime: true,
    git: { kind: "ok" }, sessions: [session], items: [], threads: [], chapters: [], chains: [], itemChains: [],
    files: [{ path: "reports.ts", items: [] }], tally: { total: 0, approved: 0 }, pr: null, path: null,
  };
  return renderToStaticMarkup(createElement(Overview, { review, onActivity: vi.fn(), onChangeAgent: vi.fn() } as unknown as ComponentProps<typeof Overview>));
}

it("keeps a requested start distinct from a connected writer across Overview and Activity", () => {
  const start = { ...last, status: "starting", connection: "unread" } as const;
  const session = { ...writer, status: "starting", last: start };
  const html = overview(session);
  expect(html).not.toMatch(/spinner|Writing the review|data-change-agent/);
  expect(html).toMatch(/Ask first.*Check the provider.*data-writer-activity.*data-first-file/);
  expect(sessionSummary(session)).toBe("Start requested · Check provider");
  expect(renderToStaticMarkup(createElement(SavedRun, { last: start }))).toContain("Start requested");
  expect(overview(writer)).toMatch(/spinner.*Writing the review/);
  expect(sessionSummary(writer)).toBe("In progress · Status only");
  expect(renderToStaticMarkup(createElement(SavedRun, { last }))).toContain("In progress");
});

it("does not animate stale, interrupted or finished work or treat a missing end receipt as a release", () => {
  for (const saved of [{ ...last, connection: "offline" }, { ...last, status: "idle" },
    { ...last, state: "unconfirmed" }, { ...last, state: "finished" }] as const)
    expect(overview({ ...writer, last: saved })).not.toMatch(/spinner|Writing the review|data-change-agent/);
  const stop = { action: "interrupt", outcome: "stopping", run: "current", kind: null, at } as const;
  const session = { ...writer, controls: [stop] };
  expect(overview(session)).toContain("Stop requested");
  expect(sessionSummary(session)).toContain("Stop requested");
  expect(appearsActive(session)).toBe(true);
  expect(overview({ ...writer, controls: [{ ...stop, run: "older" }] })).toContain("Writing the review");
});

it("directs a current request without live controls to the provider", () => {
  const waiting = { ...last, state: "waiting", pending: 1 } as const;
  const session = { ...writer, last: waiting, pending: 1 };
  expect(overview(session)).toMatch(/needs your input.*Check the provider/);
  expect(renderToStaticMarkup(createElement(SavedRun, { last: waiting }))).toContain("Input requested");
  expect(sessionSummary(session)).toContain("Controls unavailable");
  expect(sessionProblem(waiting)).toContain("review it and respond");
});
