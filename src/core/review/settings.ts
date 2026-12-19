import type { AgentRuntime } from "../agentRuntime";
import { findModel, lightEffort } from "../bridge/models";
import { textAgent } from "../verification/drafts";
import type { SetupModel } from "../verification/suggest";
import {
  applyPrefs,
  modelDefaultKey,
  prefRows,
  readPrefs,
  writerSettings,
  type AppSettings,
  type UiPrefs,
  type UiPrefsPatch,
} from "../prefs";
import { fail, reason, ok, type Result, type ReviewId, type PlanningState } from "../types";
import type { ReviewContext } from "./context";

/** Resolves preferences and provider choices for every review and setup request. */
export class ReviewSettings {
  readonly #ctx: ReviewContext;
  readonly #bridge: AgentRuntime;

  constructor(ctx: ReviewContext, bridge: AgentRuntime) {
    this.#ctx = ctx;
    this.#bridge = bridge;
  }

  current(): UiPrefs {
    return readPrefs(this.#ctx.store.prefRows());
  }
  prefs(): Result<UiPrefs> {
    return ok(this.current());
  }
  setPrefs(patch: UiPrefsPatch): Result<UiPrefs> {
    const { allowedWriters, modelGuidance } = patch.settings ?? {};
    if (allowedWriters !== undefined && !writerSettings.allowedWriters.safeParse(allowedWriters).success)
      return fail("invalid_action", "Choose distinct writer models and reasoning levels or use the review writer.");
    if (modelGuidance !== undefined && !writerSettings.modelGuidance.safeParse(modelGuidance).success)
      return fail("invalid_action", "Shorten the model guidance before saving.");
    return this.#ctx.store.transaction(() => {
      const current = this.current();
      if (patch.settings?.insights && JSON.stringify(patch.previousInsights) !== JSON.stringify(current.settings.insights ?? [])) {
        return fail("invalid_action", "Your saved preferences have changed. Review the latest entries and try again.");
      }
      for (const [key, value] of prefRows(patch)) this.#ctx.store.setPref(key, value);
      return ok(applyPrefs(current, patch));
    });
  }

  agent(id: ReviewId) {
    const selected = this.#ctx.store.local<import("../types").AgentChoice>(id, "settings", "agent");
    return selected ? ok(selected) : this.agentDefaults();
  }

  orchestrator(id: ReviewId): Result<PlanningState["agent"]> {
    const pinned = this.current().settings.orchestratorModel;
    if (pinned) return ok(textAgent(pinned));
    const writer = this.agent(id);
    return writer.ok ? ok({ ...writer.data, access: "read-only" }) : writer;
  }

  providerModel(settings: AppSettings, provider: keyof typeof modelDefaultKey, model?: string, effort?: string) {
    const pinned = settings[modelDefaultKey[provider]];
    if (!model && pinned) return { provider, model: pinned.model, effort: effort ?? pinned.effort };
    return this.#bridge.providerChoice(provider, model, effort);
  }

  textAgent(id: ReviewId) {
    const settings = this.current().settings;
    const choice = settings.textProvider;
    if (choice && typeof choice !== "string") return textAgent(choice);
    const writer = this.agent(id);
    const provider = choice && choice !== "review" ? choice : writer.ok ? writer.data.provider : "codex";
    return textAgent(this.providerModel(settings, provider));
  }

  async models(start = false): Promise<Result<import("../bridge/models").ModelCatalog>> {
    try {
      return ok(await this.#bridge.models({ start }));
    } catch {
      return fail("unavailable", "The provider list could not be read. You can still type a model ID.");
    }
  }

  agentDefaults(): Result<import("../types").AgentChoice> {
    const settings = this.current().settings;
    const selected = settings.defaultProvider;
    if (selected && selected !== "auto") return ok({ ...this.providerModel(settings, selected), access: "ask" });
    try {
      const agent = this.#bridge.defaultAgent();
      return ok({ ...agent, ...settings[modelDefaultKey[agent.provider]], access: "ask" });
    } catch (e) {
      return fail("invalid_action", reason(e));
    }
  }

  /** The model a suggested setup would come from, or why there can be none. The text model if one is set, else the app's default. */
  async setupModel(): Promise<Result<SetupModel>> {
    const settings = this.current().settings;
    const saved = settings.textProvider;
    let chosen: SetupModel;
    if (saved && typeof saved !== "string") chosen = { ...saved, effort: saved.effort ?? "low" };
    else if (saved && saved !== "review") chosen = this.providerModel(settings, saved);
    else {
      const standard = this.agentDefaults();
      if (!standard.ok) return standard;
      chosen = standard.data;
    }
    const { provider, model } = chosen;
    const catalog = await this.#bridge.models().catch(() => null);
    const levels = findModel(catalog?.providers.find((p) => p.provider === provider), model)?.efforts;
    return ok({ provider, model, effort: lightEffort(levels, chosen.effort) });
  }
}
