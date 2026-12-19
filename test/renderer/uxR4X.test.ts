import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { SessionRequest } from "../../src/core/bridge/session";
import type { ReviewSession, ReviewView } from "../../src/core/types";
import { agentLabel, matchesSession } from "../../src/renderer/progress/labels";
import { Request } from "../../src/renderer/progress/Requests";

const review = { privateRuntime: true } as ReviewView;
const at = "2026-12-18T10:00:00Z";

it("matches both the model name and exact identifier without changing the requested model", () => {
  const agent = { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask" } as const;
  const session: ReviewSession = { key: "fix", title: "Update the limit", role: "fix", status: "blocked", at, pending: 1, agent };
  expect(agentLabel(agent)).toBe("Codex · Terra 6.1 · low effort · Ask first");
  for (const filter of ["terra 6.1", "gpt-6.1-terra", "fix writer", "waiting for input", "codex"]) {
    expect(matchesSession(review, session, filter)).toBe(true);
  }
  expect(matchesSession(review, session, "sonnet")).toBe(false);
  expect(agent.model).toBe("gpt-6.1-terra");
  const custom = { ...session, agent: { ...agent, model: "Custom/ABC-3" } };
  expect(matchesSession(review, custom, "custom/abc-3")).toBe(true);
  expect(agentLabel(custom.agent)).toContain("Custom/ABC-3");
});

it("keeps a shortened file permission explicit and limited to the available actions", () => {
  const request: SessionRequest = { id: "file", run: "run", kind: "file_change", at,
    summary: "src/interval.ts…", reason: "Update reporting", questions: [], answerable: true };
  const props = { request, visible: true, disabled: false, actor: "Codex", control: vi.fn() };
  const html = renderToStaticMarkup(createElement(Request, props));
  expect(html).toContain("src/interval.ts…");
  expect(html).toContain("Some details are hidden or shortened.");
  expect(html).toContain("Session access stays the same.");
  expect(html.match(/<button\b/g)).toHaveLength(2);
  expect(html).toContain("Approve once");
  expect(html).toContain("Deny");
  expect(renderToStaticMarkup(createElement(Request, { ...props, request: { ...request, answerable: false } }))).toBe("");
  expect(props.control).not.toHaveBeenCalled();
});
