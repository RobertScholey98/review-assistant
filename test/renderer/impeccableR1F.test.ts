import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ReviewId } from "../../src/core/types";
import type { Completion, VerificationView } from "../../src/core/verification/types";
import type { Api } from "../../src/renderer/api";
import { TestCommands } from "../../src/renderer/verification/Commands";
import { Finish } from "../../src/renderer/verification/Finish";
import { canCopy, readyDraft } from "../../src/renderer/verification/status";

const id = "r_example" as ReviewId;
const head = "a".repeat(40);
const revision = { folder: "/test", branch: "feature", head, inputs: "clean", uncommitted: 0 };
const steps = [{ name: "test", command: "node --test", role: "main" as const }];
const verification: VerificationView = {
  target: { id, ...revision }, checkout: { kind: "ok", revision, reason: null }, planProblem: null, service: null,
  plans: [{ id: "test", purpose: "test", primary: true, steps, folder: revision.folder, inherits: [], sets: {},
    token: "consent", source: { kind: "built-in", testFiles: 1 } }],
  tests: [{ plan: "test", required: true, requiredBy: "project", offered: true, stale: [], failure: null, last: "run", run: {
    plan: "test", id: "run", steps, revision, outcome: "passed", startedAt: "", finishedAt: "",
    changedDuringRun: false, detail: null, exitCode: 0, log: "ok 1 - passed",
  } }],
};
const ready: Completion = {
  verification, head, ownership: "mine", token: "decision", readiness: { ready: true, blockers: [] },
  completedAt: "2026-12-01T12:00:00Z", draft: { title: "Title", body: "Private draft" },
};
const changed: VerificationView = {
  ...verification, checkout: { kind: "ok", reason: null, revision: { ...revision, inputs: "edited", uncommitted: 1 } },
};

it("identifies the last result and output as historical before and during a refresh", () => {
  for (const busy of [false, true]) {
    const html = renderToStaticMarkup(createElement(TestCommands, {
      data: changed, busy, blockers: [], execute: vi.fn(), select: vi.fn(), fromBlocker: false,
      decision: false, refresh: vi.fn(), finish: vi.fn(),
    }));
    expect(html).toContain('data-test-state="Out of date"');
    expect(html).toContain("Previous result · Passed");
    expect(html).toContain("Previous output");
    expect(html).not.toContain("Go to Finish");
    if (busy) expect(html).toContain("Updating suites");
  }
  expect(canCopy(readyDraft(ready)!, { ...ready, verification: changed })).toBe(false);
});

it("returns from Tests with blockers ahead of draft recovery, for this review, commit and audience only", () => {
  const previous = readyDraft(ready)!;
  const state: Completion = { ...ready, verification: changed, draft: null, completedAt: null, token: null,
    readiness: { ready: false, blockers: [{ key: "test", code: "tests_stale", plan: "test", message: "Files changed." }] } };
  const render = (state: Completion, review = id) => renderToStaticMarkup(createElement(Finish, {
    review, state, previous, api: {} as Api, busy: false, visit: vi.fn(), finish: vi.fn(),
    suggest: vi.fn(), recheck: vi.fn(), refresh: vi.fn(),
  }));
  expect(render(state)).toMatch(/data-blocker-plan="test".*Restoring your private draft/s);
  for (const html of [render(state, "r_other" as ReviewId), render({ ...state, ownership: "peer" }),
    render({ ...state, head: head.slice(0, -1) + "b" })]) {
    expect(html).toContain('data-completion="blocked"');
    expect(html).not.toMatch(/Restoring|Private draft|data-copy-draft/);
  }
});
