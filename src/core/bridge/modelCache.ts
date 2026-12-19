import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { EFFORT, EFFORT_OPTION, type EffortOption, type ProviderModels } from "./models";
import { MODEL, safeText, type Provider } from "./session";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_MODELS = 200;

// Project just the selectable reasoning descriptor. Other runtime options, prompt-only
// levels, and free-form descriptions must not leak into a model choice.
const capabilities = z.object({ optionDescriptors: z.array(z.unknown()) });
const select = z.object({
  type: z.literal("select"), id: z.string(), currentValue: z.string().nullish(),
  promptInjectedValues: z.array(z.string()).optional(), options: z.array(z.unknown()),
});
const level = z.object({ id: z.string().regex(EFFORT), label: z.string(), isDefault: z.boolean().optional() });

function reasoning(provider: Provider, raw: unknown): EffortOption[] | undefined {
  const parsed = capabilities.safeParse(raw);
  if (!parsed.success) return undefined;
  for (const descriptor of parsed.data.optionDescriptors) {
    const result = select.safeParse(descriptor);
    if (!result.success || result.data.id !== EFFORT_OPTION[provider]) continue;
    const { options, currentValue, promptInjectedValues } = result.data;
    const levels = new Map<string, EffortOption>();
    for (const item of options) {
      const choice = level.safeParse(item);
      if (!choice.success) continue;
      const { id, label, isDefault } = choice.data;
      if (levels.has(id) || promptInjectedValues?.includes(id)) continue;
      levels.set(id, { id, label: safeText(label, 48) || id, isDefault: !!isDefault });
      if (levels.size === 32) break;
    }
    const values = [...levels.values()];
    const fallback = values.find(o => o.isDefault)?.id ?? currentValue;
    return values.map(o => ({ ...o, isDefault: o.id === fallback }));
  }
  return [];
}

/**
 * The part of the runtime's saved provider check that the app reads. The file also names the account and its usage, which
 * are never parsed. The runtime has no command that prints this, and it is built and shipped with the app.
 */
const savedShape = z.object({
  instanceId: z.string(),
  driver: z.string(),
  enabled: z.boolean(),
  installed: z.boolean(),
  status: z.string(),
  auth: z.object({ status: z.string() }),
  checkedAt: z.iso.datetime(),
  modelsRetained: z.boolean().optional(),
  modelsIncomplete: z.boolean().optional(),
  models: z.array(z.object({
    slug: z.string(), name: z.string(), aliases: z.array(z.string()).optional(), isDefault: z.boolean().optional(), isLegacy: z.boolean().optional(),
    capabilities: z.unknown().optional(),
  })),
});

/** A provider's list as the runtime last saved it under `runtimeHome`. It is live when the runtime opened at `openedAt`, in ms, has checked it since. */
export function savedModels(runtimeHome: string, provider: Provider, openedAt: number | null): ProviderModels {
  const none: ProviderModels = { provider, source: "none", checkedAt: null, problem: null, complete: false, models: [] };
  try {
    const file = join(runtimeHome, "caches", `${provider}.json`);
    if (statSync(file).size > MAX_BYTES) return none;
    const saved = savedShape.parse(JSON.parse(readFileSync(file, "utf8")));
    if (saved.instanceId !== provider || saved.driver !== provider) return none;
    const problem = !saved.enabled ? "disabled" : !saved.installed ? "not_installed" : saved.auth.status === "unauthenticated" ? "signed_out" : saved.status === "error" ? "check_failed" : null;
    // Without the provider's CLI the runtime falls back on a list of its own, which nobody advertised.
    const models = !saved.installed ? [] : saved.models.filter((m) => MODEL.test(m.slug)).slice(0, MAX_MODELS).map((m) => ({
      id: m.slug, title: safeText(m.name, 100) || m.slug, aliases: (m.aliases ?? []).filter((alias) => MODEL.test(alias)).slice(0, 10),
      isDefault: m.isDefault === true, legacy: m.isLegacy === true,
      efforts: reasoning(provider, m.capabilities),
    }));
    return {
      provider, source: openedAt !== null && Date.parse(saved.checkedAt) >= openedAt ? "live" : "saved", checkedAt: saved.checkedAt, problem,
      complete: problem === null && !saved.modelsRetained && !saved.modelsIncomplete, models,
    };
  } catch {
    return none;
  }
}
