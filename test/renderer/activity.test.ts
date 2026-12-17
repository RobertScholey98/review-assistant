import { describe, expect, it } from "vitest";
import type { SessionLast } from "../../src/core/bridge/record";
import type { SessionRequest } from "../../src/core/bridge/session";
import type { ReviewSession, ReviewView, SessionActivity } from "../../src/core/types";
import { attentionRows } from "../../src/renderer/progress/attention";
import { sessionsOf } from "../../src/renderer/progress/model";
import { appearsActive, liveControls, pendingNow, recentEvent, receiptText, sessionStatus } from "../../src/renderer/progress/session";

const at = "2026-12-10T15:00:00Z";
const saved: SessionLast = {
  state: "finished", status: "idle", at, activity: "full", connection: "offline", pending: 0, events: [], error: null,
  run: { id: "latest", status: "completed", outcome: "completed", answered: true },
};
const writer: ReviewSession = { key: "writer", title: "Update intervals", role: "writer", at, status: "unreachable", last: saved, pending: 0 };
function review(...sessions: ReviewSession[]) {
  return {
    sessions, review: { id: "example" }, threads: [], files: [], items: [], chains: [], itemChains: [],
    attention: [{ id: "session/writer/" + at, kind: "request", title: "Check this session", detail: "Unavailable", at }],
  } as unknown as ReviewView;
}

describe("saved outcomes and session reachability", () => {
  it("keeps an offline finish and ignores stale attention, even if an older poll reported input", () => {
    const stale = { ...writer, pending: 1 };
    expect(sessionStatus(stale)).toBe("Finished · Offline");
    expect(appearsActive(stale)).toBe(false);
    expect(attentionRows(review(stale))).toEqual([]);
    expect(sessionStatus({ ...writer, last: { ...saved, run: null } })).toContain("Outcome unavailable");
    expect(sessionStatus({ ...writer, last: { ...saved, run: { ...saved.run!, outcome: "failed" } } })).toContain("failed");
  });

  it("does not revive a request on restore or prioritise it over a live request", () => {
    const last = { ...saved, state: "waiting", pending: 1, connection: "unread" } as const;
    const restored = { ...writer, status: "blocked", last, pending: 1 };
    const live = { ...restored, key: "live", at: "earlier", last: { ...last, connection: "connected" } } as const;
    expect(sessionStatus(restored)).toBe("Was waiting for input · Not checked yet");
    expect(pendingNow(restored)).toBe(0);
    expect(sessionsOf(review(restored, live))[0]?.key).toBe("live");
    expect(attentionRows(review(restored, live)).map(r => r.to)).toEqual([{ kind: "session", key: "live" }]);
  });

  it("separates missing support, limited messages and an uncertain end", () => {
    const session = { ...writer, status: "idle", last: { ...saved, connection: "connected" } } as const;
    expect(sessionStatus({ ...session, last: { ...session.last, activity: "unsupported" } })).toMatch(/No activity support/);
    expect(sessionStatus({ ...session, last: { ...session.last, activity: "limited" } })).toMatch(/Messages only/);
    const uncertain = { ...session, last: { ...session.last, state: "unconfirmed" } } as const;
    expect(sessionStatus(uncertain)).toMatch(/unconfirmed/);
    expect(attentionRows(review(uncertain))[0]?.to).toEqual({ kind: "session", key: session.key });
  });
});

const request: SessionRequest = {
  id: "question", run: "latest", at, answerable: true, kind: "question", questions: [], summary: null, reason: null,
};
const activity: SessionActivity = {
  thread: { pendingRequestCount: 1, status: "running", model: "fixture", providerInstanceId: "codex" }, messages: [], error: null,
  session: {
    agent: { access: "ask", runtimeMode: "approval-required", provider: "codex", model: "fixture", effort: "low" },
    requests: [request], events: [], activeRun: "latest", runs: [{ id: "latest", status: "running", answer: null, reroutedTo: null }],
  },
};

describe("live controls", () => {
  it("offers nothing on a failed, pending or limited read, or after interruption", () => {
    for (const read of [undefined, { ...activity, session: undefined }]) {
      expect(liveControls(read, new Set(), null)).toEqual({ run: undefined, requests: [] });
    }
    expect(liveControls(activity, new Set(), "latest")).toEqual({ run: undefined, requests: [] });
  });

  it("rejects expired, replaced and already answered requests", () => {
    const requests = [request, { ...request, id: "previous", run: "older" }, { ...request, id: "expired", answerable: false }];
    const read = { ...activity, session: { ...activity.session!, requests } };
    expect(liveControls(read, new Set(), null)).toEqual({ run: "latest", requests: [request] });
    expect(liveControls(read, new Set([request.id]), null).requests).toEqual([]);
    expect(liveControls({ ...read, thread: { ...read.thread, pendingRequestCount: 0 } }, new Set(), null).requests).toEqual([]);
  });

  it("allows a current asynchronous question when the provider explicitly accepts an answer after the run ends", () => {
    const session = { ...activity.session!, activeRun: null, runs: [{ ...activity.session!.runs[0]!, status: "completed" }] };
    expect(liveControls({ ...activity, session }, new Set(), null)).toEqual({ run: undefined, requests: [request] });
  });
});

describe("progress and responses", () => {
  it("follows only the active run and gives pending controls precedence over events", () => {
    const session = { ...activity.session!, events: [
      { at, id: "four", run: "latest", kind: "file_change" as const, status: "in_progress" },
      { at, id: "five", run: "older", kind: "command" as const, status: "completed" },
    ] };
    expect(recentEvent({ ...activity, session })).toBeNull();
    const reading = { ...activity, thread: { ...activity.thread, pendingRequestCount: 0 } };
    expect(recentEvent({ ...reading, session })).toEqual({ at, label: "File change · in progress" });
    expect(recentEvent({ ...reading, session: { ...session, activeRun: "newer" } })).toBeNull();
    expect(recentEvent({ ...reading, session: { ...session, activeRun: null } })).toBeNull();
    expect(recentEvent(undefined)).toBeNull();
  });

  it("never presents an attempted grant or interruption as a confirmed one", () => {
    const decision = { at, run: "r1", kind: "command", action: "approve_once" } as const;
    expect(receiptText({ ...decision, outcome: "recorded" })).toBe("Approved once");
    expect(receiptText({ ...decision, outcome: "unconfirmed" })).toBe("Approval unconfirmed");
    expect(receiptText({ ...decision, outcome: "refused" })).toContain("refused");
    expect(receiptText({ ...decision, action: "interrupt", outcome: "stopping" })).toBe("Stop requested");
  });
});
