import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EffortOption } from "../../src/core/bridge/models";
import { ReasoningColumn } from "../../src/renderer/planning/ReasoningColumn";

function reasoning(levels: readonly EffortOption[] | undefined, value: string, unlisted = false) {
  return renderToStaticMarkup(createElement(ReasoningColumn, {
    writer: true, provider: "codex", model: "My model", levels, value, unlisted,
    checking: false, choose: () => {}, back: () => {},
  }));
}

describe("The selected writer's reasoning", () => {
  it("formats raw level IDs without overriding provider wording", () => {
    const output = reasoning([
      { id: "low", label: "low", isDefault: true },
      { id: "xhigh", label: "xhigh", isDefault: false },
      { id: "custom", label: "Q4 deep", isDefault: false },
    ], "xhigh");
    expect(output).toContain(">Low<");
    expect(output).toContain(">Extra High<");
    expect(output).toContain(">Q4 deep<");
  });

  it("labels a saved preference separately when the provider has not reported levels", () => {
    const output = reasoning(undefined, "low", true);
    expect(output).toContain("Current writer");
    expect(output).toContain("Codex · My model");
    expect(output).toContain("Unlisted model");
    expect(output).toContain("Saved effort · Low");
    expect(output).toContain("No levels reported");
    expect(output).not.toContain('role="radio"');
  });

  it("distinguishes a fixed model from a missing list and flags retired preferences", () => {
    const fixed = reasoning([], "low");
    expect(fixed).toContain("no adjustable reasoning levels");
    expect(fixed).not.toContain("Saved effort");
    expect(fixed).not.toContain('role="radio"');
    expect(reasoning([], "xhigh")).toContain("Extra High is unavailable");
  });

  it("shows provider labels and the actual default without selecting it for a retired level", () => {
    const levels = [{ id: "deep", label: "Thorough", isDefault: true }];
    const stale = reasoning(levels, "medium");
    expect(stale).toContain("Medium is unavailable");
    expect(stale).toContain("Thorough");
    expect(stale).toContain("Default");
    expect(stale).not.toContain('aria-checked="true"');
    const selected = reasoning(levels, "deep");
    expect(selected).toContain('aria-checked="true"');
    expect(selected).toContain("Default");
    expect(selected).not.toContain("unavailable");
  });
});
