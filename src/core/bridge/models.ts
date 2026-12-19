import type { Provider } from "./session";

/** The models the providers say they offer. Nothing here needs Node, so the window can check a typed model itself. */

// Passed as its own command-line argument, so a model id cannot start like a flag.
export const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
// Option ids are opaque provider values. Labels are for display only.
export const EFFORT = /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/;
export const EFFORT_OPTION = { codex: "reasoningEffort", claudeAgent: "effort" } as const;
/** A delegated model never controls access to the checkout. */
export type WriterModel = { readonly provider: Provider; readonly model: string; readonly effort: string };
export const writerKey = ({ provider, model, effort }: WriterModel) => JSON.stringify([provider, model, effort]);
export type EffortOption = { readonly id: string; readonly label: string; readonly isDefault: boolean };

/** Keep old settings working when the runtime has not reported a model's capabilities yet. */
export function supportsEffort(levels: readonly EffortOption[] | undefined, effort: string) {
  if (!levels) return ["low", "medium", "high"].includes(effort);
  if (!levels.length) return effort === "default" || effort === "low";
  return levels.some(level => level.id === effort);
}

/** Low or medium for a short task: the saved level if it is one of them, then medium, then low, then whatever the model has. */
export function lightEffort(levels: readonly EffortOption[] | undefined, saved: string): string {
  const offered = [saved, "medium", "low"].find(level => (level === "low" || level === "medium") && supportsEffort(levels, level));
  return offered ?? levels?.find(level => level.isDefault)?.id ?? levels?.[0]?.id ?? "low";
}

export type ModelOption = {
  readonly id: string;
  readonly title: string;
  /** Other names the runtime takes for this model. */
  readonly aliases: readonly string[];
  readonly isDefault: boolean;
  readonly legacy: boolean;
  /** Missing when capabilities are unknown. An empty list means no effort control. */
  readonly efforts?: readonly EffortOption[];
};

export function findModel(list: ProviderModels | undefined, id: string) {
  return list?.models.find(m => m.id === id)
    ?? list?.models.find(m => m.aliases.some(alias => alias.toLowerCase() === id.toLowerCase()));
}

export type ProviderModels = {
  readonly provider: Provider;
  /** `live` was checked by the runtime that is open now. `saved` is from an earlier one, and `none` means no list was ever saved. */
  readonly source: "live" | "saved" | "none";
  readonly checkedAt: string | null;
  readonly problem: "not_installed" | "signed_out" | "disabled" | "check_failed" | null;
  /** False when the provider's own list couldn't be read in full, so a model that isn't on it may well exist. */
  readonly complete: boolean;
  readonly models: readonly ModelOption[];
};

export type ModelCatalog = {
  readonly providers: readonly ProviderModels[];
  /** Why the lists couldn't be checked now. What was saved earlier is still given. */
  readonly problem: string | null;
};

/** Failed checks can return a built-in list without the account's models or effort settings. */
export function refreshedCatalog(previous: ModelCatalog | undefined, next: ModelCatalog): ModelCatalog {
  if (!previous) return next;
  const providers = next.providers.map(entry => {
    if (!entry.problem && (entry.models.length || (entry.complete && !next.problem))) return entry;
    const saved = previous.providers.find(old => old.provider === entry.provider);
    return saved?.models.length ? { ...saved, source: "saved" as const, complete: false, problem: entry.problem } : entry;
  });
  for (const old of previous.providers) {
    if (old.models.length && !providers.some(row => row.provider === old.provider)) {
      providers.push({ ...old, source: "saved", complete: false });
    }
  }
  return { ...next, providers };
}

// The bundled T3 manifest's chat defaults, used only until a provider reports its own list.
export const fallbackModels = { codex: "gpt-6.3-astra", claudeAgent: "claude-opus-5-5" } as const;

export function providerChoice(provider: Provider, list?: ProviderModels, model?: string, effort?: string) {
  const available = list?.provider === provider ? list : undefined;
  const models = available?.models ?? [];
  const option = model ? findModel(available, model)
    : models.find(m => m.isDefault) ?? models.find(m => !m.legacy) ?? models[0];
  const levels = option?.efforts;
  return {
    provider,
    model: model || option?.id || fallbackModels[provider],
    effort: effort || levels?.find(level => level.isDefault)?.id || levels?.[0]?.id || (levels ? "default" : "low"),
  };
}

export type ModelCheck =
  | { readonly kind: "listed" }
  /** A warning. The user may still use the name, though the runtime refuses to start a model its provider doesn't list. */
  | { readonly kind: "unlisted"; readonly suggestions: readonly string[] }
  /** There is nothing to check it against. */
  | { readonly kind: "unknown" };

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** Whether `id` is on the provider's list, with the closest names when it isn't. It matches as the runtime does: an id exactly, an alias in any case. */
export function checkModel(list: ProviderModels | undefined, id: string): ModelCheck {
  const typed = id.trim();
  if (list === undefined || list.models.length === 0 || typed === "") return { kind: "unknown" };
  if (findModel(list, typed)) return { kind: "listed" };
  const lower = typed.toLowerCase();
  const near = list.models
    .map((m) => ({ id: m.id, off: Math.min(...[m.id, m.title, ...m.aliases].map((name) => distance(lower, name.toLowerCase()))), legacy: m.legacy }))
    .filter(({ off }) => off <= Math.max(1, Math.min(3, Math.floor(typed.length / 4))))
    .sort((a, b) => a.off - b.off || Number(a.legacy) - Number(b.legacy));
  if (near.length === 0 && !list.complete) return { kind: "unknown" };
  return { kind: "unlisted", suggestions: near.slice(0, 3).map((m) => m.id) };
}
