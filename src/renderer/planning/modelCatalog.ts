import { models } from "./choices";
import type { AgentChoice, Result } from "../../core/types";
import { checkModel, type ModelCatalog, type ModelOption } from "../../core/bridge/models";

export type { ModelCatalog };
export type ReadModels = (start?: boolean) => Promise<Result<ModelCatalog>>;

const problems = {
  not_installed: "The provider isn’t installed.",
  signed_out: "Sign in to the provider to check models.",
  disabled: "Model checks are disabled.",
  check_failed: "The provider couldn’t list its models.",
};

export function modelOptions(catalog: ModelCatalog, agent: AgentChoice) {
  const entry = catalog.providers.find(p => p.provider === agent.provider);
  const models = entry?.models ?? [];
  const typed = agent.model.trim();
  const match = models.find(m => m.id === typed) ?? models.find(m => m.aliases.some(alias => alias.toLowerCase() === typed.toLowerCase()));
  const advice = !match && typed.length <= 160 ? checkModel(entry, typed) : null;
  const suggestion = advice?.kind === "unlisted" ? advice.suggestions[0] : undefined;
  const checked = entry?.checkedAt && Date.parse(entry.checkedAt);
  const date = typeof checked === "number" && Number.isFinite(checked)
    ? new Date(checked).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : null;
  const source = entry?.source === "saved" ? "Saved list" : entry?.source === "live" ? "Live list" : null;
  const status = [
    source && [source, date, !entry?.complete && "partial"].filter(Boolean).join(" · ") + ".",
    entry?.problem && problems[entry.problem],
    catalog.problem,
    !models.length ? "No provider list available. Use a preset or a custom ID." :
      suggestion ? "This ID isn’t listed. Did you mean " + suggestion + "? You can still use a custom ID." :
      typed && !match && entry?.complete ? "This ID isn’t listed. You can still use it." :
      match && typed !== match.id ? "Alias for " + match.id + "." : null,
  ].filter(Boolean).join(" ");
  return { models, status, match };
}

export function modelLabel(model: ModelOption) {
  return [model.title !== model.id && model.title, model.id, model.isDefault && "Default", model.legacy && "Legacy"].filter(Boolean).join(" · ");
}

export type Choice = Pick<AgentChoice, "provider" | "model">;
export type Source = Choice["provider"] | "favorites";
export const providerName = { codex: "Codex", claudeAgent: "Claude" };
export const sameModel = (a: Choice, b: Choice) => a.provider === b.provider && a.model === b.model;

export function displayModel(id: string, title = id) {
  if (title && title !== id) return title;
  const claude = /^claude-(sonnet|opus|haiku|fable)-(\d+)-(\d+)$/i.exec(id);
  if (claude) return claude[1]![0]!.toUpperCase() + claude[1]!.slice(1) + " " + claude[2] + "." + claude[3];
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/i.exec(id);
  if (gpt) return gpt[2]![0]!.toUpperCase() + gpt[2]!.slice(1) + " " + gpt[1];
  return id;
}

export type ModelRow = Choice & { label: string; detail: string; favorite: boolean; selected: boolean };

/** Browsing a provider never selects it. A search spans both providers, including their aliases. */
export function pickerRows(catalog: ModelCatalog | undefined, agent: AgentChoice, favorites: readonly Choice[], source: Source, query: string) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const result: ModelRow[] = [];
  for (const provider of ["codex", "claudeAgent"] as const) {
    if (!words.length && source !== "favorites" && provider !== source) continue;
    const list = catalog?.providers.find(entry => entry.provider === provider)?.models ?? [];
    const current = agent.provider === provider ? agent.model.trim() : null;
    const byId = new Map<string, ModelOption | undefined>(list.map(m => [m.id, m]));
    if (!list.length) byId.set(models[provider], undefined);
    for (const item of favorites) if (item.provider === provider && !byId.has(item.model)) byId.set(item.model, undefined);
    if (current && !byId.has(current)) byId.set(current, undefined);
    for (const [model, option] of byId) {
      const favorite = favorites.some(f => sameModel(f, { provider, model }));
      if (source === "favorites" && !words.length && !favorite) continue;
      const label = displayModel(model, option?.title);
      const searchable = [providerName[provider], label, model, ...(option?.aliases ?? [])].join(" ").toLowerCase();
      if (!words.every(w => searchable.includes(w))) continue;
      const detail = option ? option.legacy ? "Legacy" : option.isDefault ? "Default" : ""
        : list.length ? "Unlisted" : model === models[provider] ? "Preset" : "Custom";
      result.push({ provider, model, label, detail, favorite, selected: model === current });
    }
  }
  return result.sort((a, b) => Number(b.favorite) - Number(a.favorite) || Number(a.detail === "Legacy") - Number(b.detail === "Legacy"));
}
