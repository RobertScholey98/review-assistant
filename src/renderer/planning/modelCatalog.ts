import { localTimestamp } from "../time";
import { models } from "./choices";
import type { AgentChoice, Result } from "../../core/types";
import { checkModel, findModel, supportsEffort, type EffortOption, type ModelCatalog, type ModelOption } from "../../core/bridge/models";

export type { ModelCatalog };
export type ReadModels = (start?: boolean) => Promise<Result<ModelCatalog>>;

/** A failed provider can return an empty list alongside another provider's successful refresh. */
export function refreshedCatalog(previous: ModelCatalog | undefined, next: ModelCatalog): ModelCatalog {
  if (!previous) return next;
  return {
    ...next,
    providers: next.providers.map(entry => {
      if (entry.models.length || !(entry.problem || next.problem)) return entry;
      const saved = previous.providers.find(old => old.provider === entry.provider);
      return saved?.models.length ? { ...saved, problem: entry.problem } : entry;
    }),
  };
}

const problems = {
  not_installed: "The provider isn’t installed.",
  signed_out: "Sign in to the provider to check models.",
  disabled: "Model checks are disabled.",
  check_failed: "The provider couldn’t list its models.",
};

export function modelOptions(catalog: ModelCatalog, agent: Choice) {
  const entry = catalog.providers.find(p => p.provider === agent.provider);
  const models = entry?.models ?? [];
  const typed = agent.model.trim();
  const match = findModel(entry, typed);
  const advice = !match && typed.length <= 160 ? checkModel(entry, typed) : null;
  const suggestion = advice?.kind === "unlisted" ? advice.suggestions[0] : undefined;
  const date = entry?.checkedAt && Number.isFinite(Date.parse(entry.checkedAt)) ? localTimestamp(entry.checkedAt) : null;
  const source = entry?.source === "saved" ? "Saved list" : entry?.source === "live" ? "Live list" : null;
  const provenance = source && [source, date, !entry?.complete && "partial"].filter(Boolean).join(" · ");
  const guidance = [
    entry?.problem && problems[entry.problem],
    catalog.problem,
    !models.length ? "No provider list available. Use a preset or a custom ID." :
      suggestion ? "This ID isn’t listed. Did you mean " + suggestion + "?" :
      typed && !match && entry?.complete ? "This ID isn’t listed. You can still use it." :
      match && typed !== match.id ? "Alias for " + match.id + "." : null,
  ].filter(Boolean).join(" ");
  return {
    models, match, provenance, guidance,
    status: [provenance && provenance + ".", guidance].filter(Boolean).join(" "),
    problem: entry?.problem ? problems[entry.problem] : catalog.problem,
    unlisted: advice?.kind === "unlisted",
    suggestion: suggestion ? models.find(model => model.id === suggestion) : undefined,
  };
}

export function modelLabel(model: ModelOption) {
  return [model.title !== model.id && model.title, model.id, model.isDefault && "Default", model.legacy && "Legacy"].filter(Boolean).join(" · ");
}

export type Choice = Pick<AgentChoice, "provider" | "model">;
export type Source = Choice["provider"] | "favorites";
export const providerName = { codex: "Codex", claudeAgent: "Claude" };
export const sameModel = (a: Choice, b: Choice) => a.provider === b.provider && a.model === b.model;

/** Retain a compatible choice. Never carry a model-specific level to an unknown model. */
export function effortForModel(levels: readonly EffortOption[] | undefined, previous: string) {
  if (!levels) return supportsEffort(levels, previous) ? previous : "low";
  return levels.find(level => level.id === previous)?.id
    ?? levels.find(level => level.isDefault)?.id ?? levels[0]?.id ?? "default";
}

export function effortLabel(value: string, label?: string) {
  // Some provider catalogues use the raw ID as their display text.
  if (label && label !== value) return label;
  return value === "xhigh" ? "Extra High" : value.charAt(0).toUpperCase() + value.slice(1).replace(/[-_]/g, " ");
}

export function displayModel(id: string, title = id) {
  if (title && title !== id) return title;
  const claude = /^claude-(sonnet|opus|haiku|fable)-(\d+)-(\d+)$/i.exec(id);
  if (claude) return claude[1]![0]!.toUpperCase() + claude[1]!.slice(1) + " " + claude[2] + "." + claude[3];
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/i.exec(id);
  if (gpt) return gpt[2]![0]!.toUpperCase() + gpt[2]!.slice(1) + " " + gpt[1];
  return id;
}

/** Fit whole rows above or below the trigger. A short list still has room for
 * the custom ID warning, suggested correction and explicit use action. */
export function pickerHeight(count: number, row: number, controls: number, available: number) {
  const capacity = Math.floor((available - controls) / row);
  const rows = Math.min(8, Math.max(3, count), Math.max(1, capacity));
  return Math.ceil(controls + rows * row);
}

/** Prefer to leave the repository visible when there's still a useful list.
 * Short results need only their own height. Round the stack once, so the
 * search field doesn't drift on odd counts with fractional line heights. */
export function modelListHeight(count: number, row: number, controls: number, available: number, clearOfRepo = available) {
  const room = clearOfRepo >= controls + 5 * row ? Math.min(available, clearOfRepo) : available;
  return Math.min(available, pickerHeight(count, row, controls, room), Math.ceil(controls + count * row));
}

export type ModelRow = Choice & { label: string; detail: string; favorite: boolean; selected: boolean };

/** Browsing a provider never selects it. A search spans both providers, including their aliases. */
export function pickerRows(catalog: ModelCatalog | undefined, agent: Choice | null, favorites: readonly Choice[], source: Source, query: string, suggestion?: ModelOption) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const result: ModelRow[] = [];
  for (const provider of ["codex", "claudeAgent"] as const) {
    if (!words.length && source !== "favorites" && provider !== source) continue;
    const entry = catalog?.providers.find(entry => entry.provider === provider);
    const list = entry?.models ?? [];
    const current = agent?.provider === provider ? agent.model.trim() : null;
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
      const alias = !option && list.some(item => item.aliases.some(name => name.toLowerCase() === model.toLowerCase()));
      const detail = option ? option.legacy ? "Legacy" : option.isDefault ? "Default" : ""
        : alias ? "Alias" : list.length && entry?.complete ? "Unlisted" : model === models[provider] ? "Preset" : "Custom";
      result.push({ provider, model, label, detail, favorite, selected: model === current });
    }
  }
  result.sort((a, b) => Number(b.favorite) - Number(a.favorite) || Number(a.detail === "Legacy") - Number(b.detail === "Legacy"));
  // In the provider list, keep an unlisted choice next to the correction even
  // in a short popup. Search ranking and starred rows stay independent.
  if (suggestion && !words.length && source === agent?.provider) {
    const current = result.findIndex(row => row.selected && !row.favorite);
    const replacement = result.findIndex(row => row.model === suggestion.id && !row.favorite);
    if (replacement >= 0 && current > replacement + 1) {
      result.splice(replacement + 1, 0, ...result.splice(current, 1));
    }
  }
  return result;
}
