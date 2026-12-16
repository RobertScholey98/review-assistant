import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ProviderModels } from "./models";
import { MODEL, safeText, type Provider } from "./session";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_MODELS = 200;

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
    }));
    return {
      provider, source: openedAt !== null && Date.parse(saved.checkedAt) >= openedAt ? "live" : "saved", checkedAt: saved.checkedAt, problem,
      complete: problem === null && !saved.modelsRetained && !saved.modelsIncomplete, models,
    };
  } catch {
    return none;
  }
}
