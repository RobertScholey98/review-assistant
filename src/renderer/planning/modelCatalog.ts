import type { AgentChoice, Result } from "../../core/types";

type Model = {
  readonly id: string;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly isDefault: boolean;
  readonly legacy: boolean;
};

type ProviderModels = {
  readonly provider: AgentChoice["provider"];
  readonly source: "live" | "saved" | "none";
  readonly checkedAt: string | null;
  readonly problem: "not_installed" | "signed_out" | "disabled" | "check_failed" | null;
  readonly complete: boolean;
  readonly models: readonly Model[];
};

export type ModelCatalog = { readonly providers: readonly ProviderModels[]; readonly problem: string | null };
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
  const match = models.find(m => m.id === typed) ?? models.find(m => m.aliases.includes(typed));
  const checked = entry?.checkedAt && Date.parse(entry.checkedAt);
  const date = typeof checked === "number" && Number.isFinite(checked)
    ? new Date(checked).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : null;
  const source = entry?.source === "saved" ? "Saved list" : entry?.source === "live" ? "Live list" : null;
  const status = [
    source && [source, date, !entry?.complete && "partial"].filter(Boolean).join(" · ") + ".",
    entry?.problem && problems[entry.problem],
    catalog.problem,
    !models.length ? "No models listed. Enter a model ID." :
      typed && !match ? "This ID isn’t listed. You can still use it." :
      match && typed !== match.id ? "Alias for " + match.id + "." : null,
  ].filter(Boolean).join(" ");
  return { models, status, match };
}

export function modelLabel(model: Model) {
  return [model.title !== model.id && model.title, model.id, model.isDefault && "Default", model.legacy && "Legacy"].filter(Boolean).join(" · ");
}
