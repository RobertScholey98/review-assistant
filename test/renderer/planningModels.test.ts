import { describe, expect, it } from "vitest";
import { writer } from "../../src/renderer/planning/choices";
import { modelLabel, modelOptions, type ModelCatalog } from "../../src/renderer/planning/modelCatalog";

const entry = {
  provider: "codex", source: "saved", problem: null, complete: false, checkedAt: "2026-01-01T11:00:00Z",
  models: [{ id: "alpha-1", title: "Alpha", aliases: ["latest"], isDefault: true, legacy: true }],
} as const;
const catalog: ModelCatalog = { providers: [entry], problem: null };

describe("writer model options", () => {
  it("suggests a listed ID for near misses and stays quiet about unknowns on a partial list", () => {
    const options = (model: string) => modelOptions(catalog, { ...writer("codex"), model });
    expect(options("LATEST").match?.id).toBe("alpha-1");
    expect(options("alpha-2").status).toContain("Did you mean alpha-1?");
    expect(options("another-provider-id").status).not.toContain("isn’t listed");
  });

  it("recognises aliases without silently replacing the entered model", () => {
    const agent = { ...writer("codex"), model: "latest" };
    const options = modelOptions(catalog, agent);
    expect(agent.model).toBe("latest");
    expect(options.match?.id).toBe("alpha-1");
    expect(options.status).toMatch(/Saved list .*partial.*Alias for alpha-1/);
    expect(modelLabel(options.match!)).toBe("Alpha · alpha-1 · Default · Legacy");
  });

  it("allows a custom ID on a complete live list and keeps providers separate", () => {
    const live = { providers: [{ ...entry, source: "live" as const, complete: true }], problem: null };
    const custom = modelOptions(live, { ...writer("codex"), model: "manual" });
    expect(custom.status).toMatch(/Live list .*You can still use it/);
    expect(custom.match).toBeUndefined();
    expect(modelOptions(live, writer("claudeAgent")).models).toEqual([]);
  });

  it("keeps saved options and reports a failed or unavailable check", () => {
    for (const problem of ["not_installed", "signed_out", "disabled", "check_failed"] as const) {
      const result = modelOptions({ providers: [{ ...entry, problem }], problem: "Check unavailable" }, writer("codex"));
      expect(result.status).toContain("Check unavailable");
      expect(result.models).toHaveLength(1);
    }
  });
});
