import { useEffect, useState } from "react";
import type { AgentChoice, Result } from "../../core/types";
import type { PlanInput } from "../../core/planning/types";
import type { Api } from "../api";
import type { Inspection } from "./Comparison";
import { writer } from "./choices";
import { useProviders } from "./providerCache";

type PlanningApi = Api & { agentDefaults?(): Promise<Result<AgentChoice>> };

export function useWriter(api: PlanningApi, enabled: boolean) {
  const { catalog } = useProviders(enabled ? api.models : undefined);
  const [defaults, setDefaults] = useState<AgentChoice>();
  const [chosen, choose] = useState<AgentChoice>();
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled || !api.agentDefaults || chosen) return;
    let active = true;
    setLoading(true);
    void api.agentDefaults().then((result) => {
      if (active && result.ok) setDefaults(result.data);
    }).catch(() => {
      // Keep the last visible choice if the optional defaults endpoint is unavailable.
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, enabled, catalog, chosen]);
  return { agent: chosen ?? writer(defaults?.provider ?? "codex", defaults), choose, defaults, loading: loading && !defaults && !chosen };
}

/** Match by request identity during render too. A previous success must never enable Start on new input. */
export function useInspection(api: Api, input: PlanInput | null, manualRefs: boolean) {
  const [attempt, retry] = useState(0);
  const [last, setLast] = useState<{ input: PlanInput; attempt: number; inspection: Inspection }>();
  useEffect(() => {
    if (!input) return;
    let active = true;
    const timer = setTimeout(async () => {
      let inspection: Inspection;
      try {
        const result = await api.inspectPlan(input);
        inspection = result.ok ? { kind: "ready", plan: result.data } : { kind: "failed", message: result.error.message };
      } catch (error) {
        inspection = { kind: "failed", message: error instanceof Error ? error.message : "Couldn't inspect this comparison." };
      }
      if (active) setLast({ input, attempt, inspection });
    }, input.url ? 500 : manualRefs ? 300 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, input, attempt, manualRefs]);
  const inspection: Inspection = !input ? { kind: "idle" } : last?.input === input && last.attempt === attempt ? last.inspection : { kind: "loading" };
  return { inspection, refresh: () => retry((n) => n + 1) };
}
