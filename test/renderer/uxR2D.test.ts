import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AgentChoice, ChainN, ReviewId, ReviewView } from "../../src/core/types";
import type { Api } from "../../src/renderer/api";
import { CommentActions } from "../../src/renderer/feedback/Composer";
import { opinionFor, opinionKey, requestOpinion } from "../../src/renderer/feedback/opinion";

it("keeps the selected reply local and polls an independent reader only by handle", async () => {
  const id = "review-one" as ReviewId;
  const n = 3 as ChainN;
  const key = opinionKey(id, n, 2, "then");
  const agent: AgentChoice = { provider: "claudeAgent", model: "chosen", effort: "xhigh", access: "read-only" };
  const comparison = { agent, question: "Should a blank become zero?", quote: "An exact private selection." };
  const advice = vi.fn<NonNullable<Api["advice"]>>()
    .mockResolvedValueOnce({ ok: true, data: { key: "handle", model: "chosen" } })
    .mockResolvedValueOnce({ ok: true, data: { key: "handle", model: "actual", text: "No." } });
  vi.useFakeTimers();
  try {
    const result = requestOpinion({ advice }, id, key, comparison, "load.ts");
    expect(opinionFor(key)?.state).toBe("reading");
    await requestOpinion({ advice }, id, key, comparison);
    await vi.advanceTimersByTimeAsync(1600);
    await result;
    expect(advice.mock.calls).toEqual([
      [id, { kind: "opinion", text: comparison.question, provider: agent.provider, model: agent.model, effort: agent.effort, file: "load.ts" }],
      [id, { key: "handle" }],
    ]);
    expect(opinionFor(key)).toMatchObject({ state: "ready", quote: comparison.quote, question: comparison.question, text: "No.", agent: { model: "actual" } });
    expect(opinionFor(opinionKey("other" as ReviewId, n, 2, "then"))).toBeUndefined();
    expect(opinionFor(opinionKey(id, 4 as ChainN, 2, "then"))).toBeUndefined();
    expect(opinionFor(opinionKey(id, n, 3, "then"))).toBeUndefined();
    expect(opinionFor(opinionKey(id, n, 2, "later"))).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("names the action and keeps the shortcut on the safe default for a new request", () => {
  const review = { agent: { provider: "codex", access: "ask" }, rounds: { open: [] } } as unknown as ReviewView;
  const render = (access: "change" | "read-only") => renderToStaticMarkup(createElement(CommentActions, {
    id: "who", review, access, select: vi.fn(), sending: false, send: vi.fn(), shortcuts: true, text: "Change the limit to 5.",
  }));
  const change = render("change");
  expect(change).toMatch(/<button(?=[^>]*aria-keyshortcuts="Control\+Enter Meta\+Enter")(?=[^>]*data-add-pending)[^>]*>Add to pending/);
  expect(change).toMatch(/data-send-now[^>]*>Start work/);
  const question = render("read-only");
  expect(question).toContain("Ask Codex");
  expect(question).not.toContain("Start work");
  expect(question).not.toContain("data-add-pending");
});
