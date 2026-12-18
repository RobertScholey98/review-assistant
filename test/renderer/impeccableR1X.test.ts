import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { FileEffect } from "../../src/core/coordination/types";
import { Activity } from "../../src/renderer/progress/Activity";
import { Effects, type Progress } from "../../src/renderer/progress/Changes";

const ref = { review: "demo", chain: 7, seq: 1 };
const first = { ...ref, text: "Adjust the delay", requestedAt: "2026-12-01", commits: [], outcome: "changed", recovered: true };
const followUp = { ...first, seq: 3, text: "Cover the edge case" };

function fixture(recovered: boolean) {
  const requests = [first, { ...followUp, recovered }];
  return {
    api: {}, journal: { effects: [], events: [] },
    review: {
      review: { id: ref.review, settledAt: null }, privateRuntime: true, threads: [], files: [], chains: [], itemChains: [],
      sessions: [{ key: "writer", pending: 1, at: "", role: "fix", title: "Update the delay", status: "blocked" }],
      coordination: { assignments: [{ id: 1, round: 1, state: "done", attempts: [], requests }], leases: [], writers: {} },
    },
  } as unknown as Progress;
}

it("gives the journal one search and a direct route to decisions without mounting the history lists", () => {
  const html = renderToStaticMarkup(createElement(Activity, { progress: fixture(true), selected: { kind: "journal" }, turn: 0 }));
  expect(html.match(/type="search"/g)).toHaveLength(1);
  expect(html).toContain("Decisions · 1");
  expect(html).not.toMatch(/data-activity-filter|data-activity-session|data-activity-assignment/);
  expect(html).toContain('data-journal-request="7.1"');
  expect(html).toContain('data-journal-request="7.3"');
});

it("shares only matching outcomes and retains both entry links when one file changed", () => {
  const effects = [{ id: 1, source: { kind: "assignment", id: 1 }, path: "delay.ts", attempt: null,
    at: "2026-12-01", requests: [first, followUp] }] as unknown as FileEffect[];
  const render = (same: boolean) => renderToStaticMarkup(createElement(Effects, { progress: fixture(same), effects }));
  const shared = render(true);
  expect(shared.match(/Reply recovered by Review Assistant/g)).toHaveLength(1);
  expect(shared).toContain('data-request-ref="7.1"');
  expect(shared).toContain('data-request-ref="7.3"');
  const mixed = render(false);
  expect(mixed).toContain("Comment 7 · Committed locally · Reply recovered by Review Assistant");
  expect(mixed).toContain("Comment 7 · entry 3 · Committed locally");
});
