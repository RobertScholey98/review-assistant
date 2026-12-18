import { describe, expect, it } from "vitest";
import { writer } from "../../src/renderer/planning/choices";
import { modelOptions, pickerRows, refreshedCatalog } from "../../src/renderer/planning/modelCatalog";

const terra = { id: "gpt-6.1-terra", title: "Terra 6.1", isDefault: true, legacy: false, aliases: ["latest"] };
const saved = { provider: "codex", models: [terra], checkedAt: null, source: "saved", complete: true, problem: null } as const;
const catalog = { providers: [saved], problem: null };
const stale = { ...writer("codex"), model: "gpt-6.0-terra", access: "ask" } as const;

describe("Choosing a review writer", () => {
  it("offers a correction from the selected provider without replacing the saved choice", () => {
    expect(modelOptions(catalog, stale)).toMatchObject({ unlisted: true, suggestion: terra });
    expect(modelOptions(catalog, { ...stale, provider: "claudeAgent" }).suggestion).toBeUndefined();
    const selected = pickerRows(catalog, stale, [], "codex", "").filter(row => row.selected);
    expect(selected).toMatchObject([{ model: "gpt-6.0-terra", detail: "Unlisted" }]);
  });

  it("leaves aliases and unknown IDs on partial lists free of unavailable warnings", () => {
    const partial = { ...catalog, providers: [{ ...saved, complete: false }] };
    for (const [model, detail] of [["LATEST", "Alias"], ["experimental-88", "Custom"]] as const) {
      const agent = { ...stale, model };
      expect(modelOptions(partial, agent).unlisted).toBe(false);
      expect(pickerRows(partial, agent, [], "codex", "").find(row => row.selected)).toMatchObject({ model, detail });
    }
  });

  it("retains usable choices on a failed provider check while accepting another provider’s live list", () => {
    const failed = { ...saved, models: [], problem: "check_failed" } as const;
    const live = { ...saved, provider: "claudeAgent", source: "live", models: [{ ...terra, id: "sonnet" }] } as const;
    const combined = refreshedCatalog(catalog, { providers: [failed, live], problem: null });
    expect(modelOptions(combined, stale)).toMatchObject({ suggestion: terra, problem: expect.stringContaining("couldn’t list") });
    expect(pickerRows(combined, stale, [], "claudeAgent", "")).toMatchObject([{ model: "sonnet" }]);
    const recovered = refreshedCatalog(combined, catalog);
    expect(modelOptions(recovered, stale).problem).toBeNull();
    expect(refreshedCatalog(recovered, { providers: [{ ...saved, models: [] }], problem: null }).providers[0]?.models).toEqual([]);
  });
});
