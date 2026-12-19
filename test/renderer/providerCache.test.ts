import { afterEach, describe, expect, it, vi } from "vitest";
import { providerChoice, type ModelCatalog, type ProviderModels } from "../../src/core/bridge/models";
import { ok } from "../../src/core/types";
import { createProviderCache, providerCache } from "../../src/renderer/planning/providerCache";

const codex: ProviderModels = {
  provider: "codex", source: "saved", checkedAt: null, problem: null, complete: true,
  models: [
    { id: "first", title: "First", aliases: [], legacy: false, isDefault: false, efforts: [] },
    { id: "recommended", title: "Recommended", aliases: ["latest"], legacy: false, isDefault: true,
      efforts: [{ id: "low", label: "Low", isDefault: false }, { id: "deep", label: "Deep", isDefault: true }] },
  ],
};
const claude: ProviderModels = { ...codex, provider: "claudeAgent" };
const saved: ModelCatalog = { providers: [codex, claude], problem: null };
afterEach(() => { vi.useRealTimers(); });

describe("shared provider discovery", () => {
  it("shows saved lists during a single in-flight startup check, then refreshes every five minutes until closed", async () => {
    vi.useFakeTimers();
    let release!: (data: ModelCatalog) => void;
    const live = new Promise<ModelCatalog>(resolve => { release = resolve; });
    const read = vi.fn(async (start?: boolean) => ok(start ? await live : saved));
    const cache = providerCache(read);
    expect(providerCache(read)).toBe(cache);
    expect(providerCache(async () => ok(saved))).not.toBe(cache);
    const close = cache.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(cache.snapshot()).toMatchObject({ catalog: saved, checking: true });
    const checks = [cache.refresh(), cache.refresh()];
    expect(read.mock.calls).toEqual([[], [true]]);
    release({ ...saved, providers: [{ ...codex, source: "live" }, claude] });
    await Promise.all(checks);
    expect(cache.snapshot().catalog?.providers[0]?.source).toBe("live");
    expect(cache.snapshot().checking).toBe(false);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(read.mock.calls).toEqual([[], [true], [true]]);
    close();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("shows the first client's models on a cold start without launching another check", async () => {
    vi.useFakeTimers();
    const missing = { ...claude, source: "none" as const, complete: false, models: [] };
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const read = vi.fn()
      .mockResolvedValueOnce(ok({ providers: [{ ...missing, provider: "codex" }, missing], problem: null }))
      .mockImplementationOnce(async () => { await waiting; return ok(saved); })
      .mockResolvedValueOnce(ok({ providers: [codex, missing], problem: null }));
    const cache = createProviderCache(read);
    const request = cache.refresh();
    await vi.advanceTimersByTimeAsync(1000);
    expect(cache.snapshot()).toMatchObject({ checking: true, catalog: { providers: [codex, missing] } });
    finish();
    await request;
    await vi.advanceTimersByTimeAsync(5000);
    expect(read.mock.calls).toEqual([[], [true], []]);
    expect(cache.snapshot().catalog).toEqual(saved);
  });

  it("retains missing and failed lists independently, including across a network failure", async () => {
    const read = vi.fn()
      .mockResolvedValueOnce(ok(saved))
      .mockResolvedValueOnce(ok({ providers: [{ ...codex, models: [], complete: false, problem: "signed_out" }], problem: null }))
      .mockResolvedValueOnce(ok({ providers: [{ ...claude, models: [claude.models[0]], complete: false, problem: "check_failed" }], problem: null }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(ok({ ...saved, providers: [{ ...codex, models: [], source: "live" }, claude] }));
    const cache = createProviderCache(read);
    await cache.refresh();
    expect(cache.snapshot().catalog?.providers).toMatchObject([
      { models: codex.models, source: "saved", complete: false, problem: "signed_out" },
      { models: claude.models, source: "saved", complete: false },
    ]);
    await cache.refresh();
    const retained = cache.snapshot().catalog;
    expect(retained?.providers[0]).toMatchObject({ provider: "claudeAgent", models: claude.models, source: "saved", problem: "check_failed" });
    await cache.refresh();
    expect(cache.snapshot()).toMatchObject({ failed: true, checking: false, catalog: retained });
    await cache.refresh();
    expect(cache.snapshot().catalog?.providers[0]?.models).toEqual([]);
    expect(cache.snapshot().failed).toBe(false);
  });

  it("uses the advertised defaults, preserving explicit model and effort choices", () => {
    expect(providerChoice("codex", codex)).toMatchObject({ model: "recommended", effort: "deep" });
    expect(providerChoice("codex", codex, "latest")).toMatchObject({ model: "latest", effort: "deep" });
    expect(providerChoice("codex", codex, "first")).toMatchObject({ model: "first", effort: "default" });
    expect(providerChoice("codex", codex, "custom", "high")).toMatchObject({ model: "custom", effort: "high" });
    expect(providerChoice("claudeAgent", codex).model).toBe("claude-opus-5-5");
  });
});
