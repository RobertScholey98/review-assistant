import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AssignmentView, Hold, RequestRef } from "../../src/core/coordination/types";
import type { ReviewSession, ReviewView } from "../../src/core/types";
import { Assignment } from "../../src/renderer/progress/Assignment";
import type { Progress } from "../../src/renderer/progress/Changes";
import { sessionSummary } from "../../src/renderer/progress/session";
import { conflictImpact, conflictLabel } from "../../src/renderer/progress/work";

const first = { review: "r_abcdef", chain: 7, seq: 1 } as RequestRef;
const second = { ...first, chain: 9 } as RequestRef;
const later = { ...first, seq: 4 };
const elsewhere = { ...first, review: "r_123456" } as RequestRef;

it("pairs each choice with its original comment, in the order shown in Requested fixes", () => {
  const requests = [first, second].map((r, i) => ({
    ...r, text: i ? "Remove the limit" : "Keep the limit", commits: [], replySeq: null,
  }));
  const assignment = {
    id: 1, review: first.review, state: "held", requests, attempts: [], head: "12345678",
    hold: { id: 2, review: first.review, kind: "conflict", detail: {
      requests: [second, first], pairs: [{ a: second, b: first, why: "Opposite changes" }],
    } },
  } as unknown as AssignmentView;
  const review = {
    privateRuntime: true, review: { id: first.review, settledAt: null },
    coordination: { assignments: [assignment], writers: {}, leases: [] },
  } as unknown as ReviewView;
  const progress = { review, api: {}, journal: { effects: [] } } as unknown as Progress;
  const html = renderToStaticMarkup(createElement(Assignment, { progress, assignment, sessions: [], busy: false, submit: vi.fn() }));
  expect(html).toContain("Comment 7 and Comment 9");
  const choices = html.split("data-conflict-keep=").slice(1).map(s => s.split("</button>")[0]);
  expect(choices).toEqual([expect.stringMatching(/^"7.1".*Keep Comment 7.*Keep the limit/),
    expect.stringMatching(/^"9.1".*Keep Comment 9.*Remove the limit/)]);
  expect(html).toMatch(/<button(?=[^>]*data-resolve-conflict)(?=[^>]*disabled="")/);
});

it("labels unique direct consequences across follow-ups, foreign reviews and older holds", () => {
  const requests = [first, later, elsewhere, second];
  const hold = { review: first.review, detail: { requests, pairs: [
    { a: later, b: first }, { a: first, b: later }, { a: elsewhere, b: first },
  ] } } as unknown as Hold;
  const label = (r: RequestRef) => conflictLabel(hold, r);
  expect(label(first)).toBe("Comment 7 · entry 1");
  expect(conflictImpact(hold, first).aside.map(label)).toEqual(["Comment 7 · entry 4", "Comment 7 in review 123456"]);
  expect(conflictImpact({ ...hold, detail: { requests } }, first).aside.map(label)).toEqual(["Comment 7 in review 123456", "Comment 9"]);
});

it("distinguishes a saved result from an older bridge with potentially live work", () => {
  const saved = { role: "fix", status: "idle", pending: 0, last: {
    state: "finished", activity: "unsupported", connection: "unread", run: { outcome: "completed" },
  } } as ReviewSession;
  expect(sessionSummary(saved)).toBe("Finished · Saved result");
  expect(sessionSummary({ ...saved, last: { ...saved.last!, state: "unconfirmed" } })).toBe("May still be running · Check provider");
});
