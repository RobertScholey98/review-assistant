import { describe, expect, it } from "vitest";
import { writer } from "../../src/renderer/planning/choices";
import { prefRows, readPrefs, uiPrefsPatch } from "../../src/core/prefs";
import { effortForModel, pickerRows, modelLabel, modelOptions, type ModelCatalog } from "../../src/renderer/planning/modelCatalog";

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

describe("model picker", () => {
  const agent = { ...writer("codex"), model: "alpha-1" };
  const star = { provider: "claudeAgent", model: "alpha-1" } as const;
  const both: ModelCatalog = { ...catalog, providers: [...catalog.providers, { ...entry, provider: star.provider }] };

  it("keeps provider-specific search and favourites within the selected provider", () => {
    expect(pickerRows(both, agent, [star], "codex", "Claude alpha", undefined, "codex")).toEqual([]);
    expect(pickerRows(both, agent, [star], "codex", "alpha", undefined, "codex")).toMatchObject([{ provider: "codex" }]);
  });

  it("only accepts a model and a reasoning level as a provider default", () => {
    const value = { model: "personal/model", effort: "high" };
    for (const codexDefault of [{ ...value, access: "write" }, { ...value, model: "--bad" },
      { ...value, effort: "--bad" }, { ...value, provider: "claudeAgent" }]) {
      expect(uiPrefsPatch.safeParse({ settings: { codexDefault } }).success).toBe(false);
    }
    expect(uiPrefsPatch.safeParse({ settings: { defaultProvider: "unknown" } }).success).toBe(false);
  });

  it("keeps compatible levels and uses the newly selected model's default for incompatible levels", () => {
    const levels = [
      { id: "xhigh", label: "Extra High", isDefault: false },
      { id: "auto", label: "Automatic", isDefault: true },
    ];
    expect(effortForModel(levels, "xhigh")).toBe("xhigh");
    expect(effortForModel(levels, "ultra")).toBe("auto");
    expect(effortForModel([], "xhigh")).toBe("default");
    expect(effortForModel(undefined, "xhigh")).toBe("low");
  });

  it("leaves every model unselected while following the review", () => {
    expect(pickerRows(both, null, [star], "codex", "alpha")).toMatchObject([
      { ...star, selected: false }, { provider: "codex", selected: false },
    ]);
  });

  it("stores the short writing model independently of favourites and rejects invalid IDs or extra permissions", () => {
    const patch = uiPrefsPatch.parse({ settings: { textProvider: { ...star, effort: "xhigh" }, favoriteModels: [] } });
    const rows = prefRows(patch).map(([key, value]) => ({ key, json: JSON.stringify(value) }));
    expect(readPrefs(rows).settings.textProvider).toEqual({ ...star, effort: "xhigh" });
    for (const textProvider of [{ ...star, model: "--bad" }, { ...star, access: "write" }, { ...star, effort: "--bad" }, { ...star, provider: "unknown" }]) {
      expect(uiPrefsPatch.safeParse({ settings: { textProvider } }).success).toBe(false);
    }
  });

  it("scopes a blank search and matches provider, alias and title across providers when typing", () => {
    expect(pickerRows(both, agent, [], "claudeAgent", " ")).toMatchObject([{ provider: "claudeAgent", selected: false }]);
    expect(pickerRows(both, agent, [], "codex", "  LATEST Claude alpha ")).toMatchObject([{ ...star, selected: false }]);
    expect(pickerRows(both, agent, [], "favorites", "missing")).toEqual([]);
  });

  it("distinguishes the same ID on different providers and ranks favourites first", () => {
    expect(pickerRows(both, agent, [star], "favorites", "")).toMatchObject([{ ...star, favorite: true, selected: false }]);
    expect(pickerRows(both, agent, [star], "codex", "alpha")).toMatchObject([
      { ...star, selected: false, favorite: true },
      { provider: "codex", selected: true, favorite: false },
    ]);
  });

  it("keeps presets and custom selections available without a provider connection", () => {
    expect(pickerRows(undefined, agent, [star], "codex", "")).toMatchObject([
      { label: "Astra 6.3", detail: "Preset" }, { model: "alpha-1", detail: "Custom", selected: true },
    ]);
    expect(pickerRows(undefined, agent, [], "codex", "opus 5.5")).toMatchObject([{ label: "Opus 5.5" }]);
    expect(pickerRows(catalog, agent, [star], "favorites", "")).toMatchObject([star]);
  });

  it("round-trips favourites separately from the selected writer and refuses invalid IDs", () => {
    const patch = uiPrefsPatch.parse({ settings: { favoriteModels: [star] } });
    const rows = prefRows(patch).map(([key, value]) => ({ key, json: JSON.stringify(value) }));
    expect(readPrefs(rows).settings.favoriteModels).toEqual([star]);
    for (const model of ["--model", "a b", "", "a".repeat(101)]) {
      expect(uiPrefsPatch.safeParse({ settings: { favoriteModels: [{ ...star, model }] } }).success).toBe(false);
    }
  });
});
